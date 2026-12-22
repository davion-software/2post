import {
  defineRailway,
  image,
  postgres,
  preserve,
  project,
  service,
} from 'railway/iac';

export default defineRailway((context) => {
  if (
    context.projectName !== 'two-post-lab' ||
    context.environmentName !== 'preview'
  )
    throw new Error('Expected two-post-lab / preview');

  const digest = process.env.TWOPOST_LAB_IMAGE;
  if (
    digest &&
    !/^[a-z0-9.-]+\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(digest)
  )
    throw new Error('Expected an immutable TWOPOST_LAB_IMAGE');

  function processService(name: 'api' | 'worker') {
    return service(name, {
      ...(digest ? { source: image(digest) } : {}),
      start: `node dist/entrypoints/${name}.js`,
      healthcheck: name === 'api' ? '/health/ready' : '/health/live',
      healthcheckTimeout: 180,
      env: {
        NODE_ENV: 'production',
        TWOPOST_STAGE: 'preview',
        BLUESKY_ENABLED: 'false',
        HOST: '0.0.0.0',
        PORT: '8080',
        DATABASE_POOL_MAX: '4',
        DATABASE_URL: preserve(),
        API_KEY_PEPPER: preserve(),
        PUBLIC_ORIGIN: preserve(),
      },
    });
  }

  return project('two-post-lab', {
    resources: [
      postgres('postgres'),
      processService('api'),
      processService('worker'),
    ],
  });
});
