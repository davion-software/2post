import {
  defineRailway,
  postgres,
  preserve,
  project,
  service,
} from 'railway/iac';

type Process = {
  health: string;
  // Debe superar el cierre ordenado del proceso. Railway concede cero segundos por defecto.
  drainingSeconds: number;
  memoryMiB: number;
};

export default defineRailway((context) => {
  if (context.projectName !== '2post' || context.environmentName !== 'staging')
    throw new Error('Expected 2post / staging');

  const build = {
    builder: 'DOCKERFILE',
    dockerfilePath: 'Dockerfile',
  } as const;

  // Sin origen: `railway up` sube un commit elegido y ningún push despliega por su cuenta.
  function processService(
    name: 'api' | 'worker',
    { health, drainingSeconds, memoryMiB }: Process,
  ) {
    return service(name, {
      build,
      start: `node dist/entrypoints/${name}.js`,
      healthcheck: health,
      healthcheckTimeout: 180,
      deploy: {
        drainingSeconds,
        restartPolicyType: 'ALWAYS',
        limitOverride: { containers: { memoryBytes: memoryMiB * 1024 * 1024 } },
      },
      env: {
        NODE_ENV: 'production',
        TWOPOST_STAGE: 'staging',
        BLUESKY_ENABLED: 'false',
        HOST: '0.0.0.0',
        PORT: '8080',
        DATABASE_POOL_MAX: '4',
        DATABASE_URL: preserve(),
        API_KEY_PEPPER: preserve(),
        PUBLIC_ORIGIN: preserve(),
        SENTRY_DSN: preserve(),
      },
    });
  }

  return project('2post', {
    resources: [
      postgres('postgres'),
      // Termina al aplicar las migraciones. Ningún otro proceso recibe su credencial.
      service('migrator', {
        build,
        start: 'node dist/entrypoints/migrate.js',
        deploy: { restartPolicyType: 'NEVER' },
        env: { NODE_ENV: 'production', DATABASE_URL: preserve() },
      }),
      processService('worker', {
        health: '/health/live',
        drainingSeconds: 60,
        // Enviar fotos de 5 MB llega a 168 MB con un límite de 160 MiB.
        memoryMiB: 256,
      }),
      // Preparar las imágenes más costosas llega a 395 MB en Docker.
      processService('api', {
        health: '/health/ready',
        drainingSeconds: 35,
        memoryMiB: 512,
      }),
    ],
  });
});
