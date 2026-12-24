import { expect, it } from 'vite-plus/test';
import { createRailwayContext, project } from 'railway/iac';
import configure from '../../.railway/railway.js';

function plan(environmentName = 'staging', projectName = '2post') {
  return configure(
    createRailwayContext({ projectName, environmentName }),
    project,
  );
}

it('C2.2 rechaza proyectos y entornos ajenos al ensayo', () => {
  expect(() => plan('production')).toThrow('Expected 2post / staging');
  expect(() => plan('staging', 'another')).toThrow('Expected 2post / staging');
});

it('declara PostgreSQL, el migrador y los dos procesos sin origen que despliegue solo', async () => {
  const resources = (await plan()).resources?.flat() ?? [];
  expect(resources).toMatchObject([
    { kind: 'database', engine: 'postgres', name: 'postgres' },
    { kind: 'empty', name: 'migrator' },
    { kind: 'empty', name: 'worker' },
    { kind: 'empty', name: 'api' },
  ]);
  for (const resource of resources) {
    // La entrada pública se activa a mano tras comprobar los servicios.
    expect(resource).not.toHaveProperty('networking');
    expect(resource).not.toHaveProperty('variables.SOCIAL_CREDENTIAL_KEY');
    expect(resource).not.toHaveProperty('variables.OPERATOR_DATABASE_URL');
    if (resource.type !== 'database')
      expect(resource).toMatchObject({
        build: { builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile' },
        variables: { DATABASE_URL: { type: 'preserve' } },
      });
  }
});

it('concede el cierre ordenado y recupera los procesos', async () => {
  const resources = (await plan()).resources?.flat() ?? [];
  for (const [name, healthcheckPath, seconds, memoryMiB] of [
    ['worker', '/health/live', 60, 256],
    ['api', '/health/ready', 35, 512],
  ] as const)
    expect(resources.find((r) => r.name === name)).toMatchObject({
      deploy: {
        startCommand: `node dist/entrypoints/${name}.js`,
        healthcheckPath,
        drainingSeconds: seconds,
        restartPolicyType: 'ALWAYS',
        limitOverride: { containers: { memoryBytes: memoryMiB * 1024 * 1024 } },
      },
      variables: {
        TWOPOST_STAGE: { value: 'staging' },
        BLUESKY_ENABLED: { value: 'false' },
        API_KEY_PEPPER: { type: 'preserve' },
        PUBLIC_ORIGIN: { type: 'preserve' },
        SENTRY_DSN: { type: 'preserve' },
      },
    });
});

it('ejecuta el migrador una vez y solo con su credencial', async () => {
  const migrator = (await plan()).resources
    ?.flat()
    .find((r) => r.name === 'migrator');
  expect(migrator).toMatchObject({
    deploy: {
      startCommand: 'node dist/entrypoints/migrate.js',
      restartPolicyType: 'NEVER',
    },
  });
  expect(
    Object.keys((migrator as { variables: object }).variables).sort(),
  ).toEqual(['DATABASE_URL', 'NODE_ENV']);
});
