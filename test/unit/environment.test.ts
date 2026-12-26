import { describe, expect, it } from 'vite-plus/test';
import { loadConfig, migrationDatabase } from '../helpers/compiled.js';

const databaseUrl = 'postgresql://local:local@localhost:5432/two_post_test';

describe('configuration', () => {
  it('parses environment variables and applies bounded defaults', () => {
    const config = loadConfig({ DATABASE_URL: databaseUrl, PORT: '3100' });
    expect(config.values.PORT).toBe(3100);
    expect(config.values.DATABASE_POOL_MAX).toBe(10);
    expect(Object.isFrozen(config.values)).toBe(true);
  });

  it.each([
    {},
    { DATABASE_URL: 'https://localhost/database' },
    { DATABASE_URL: databaseUrl, PORT: '0' },
    { DATABASE_URL: databaseUrl, PORT: '65536' },
    { DATABASE_URL: databaseUrl, DATABASE_POOL_MAX: '0' },
    { DATABASE_URL: databaseUrl, NODE_ENV: 'staging' },
    { DATABASE_URL: databaseUrl, DATABASE_QUERY_TIMEOUT_MS: '0' },
    { DATABASE_URL: databaseUrl, WORKER_HEALTH_INTERVAL_MS: '10' },
  ])(
    'rejects invalid configuration without starting services: %j',
    (environment) => {
      expect(() => loadConfig(environment)).toThrow('Invalid configuration');
    },
  );

  it('does not include secret values in validation errors', () => {
    expect(() =>
      loadConfig({ DATABASE_URL: 'secret-value-invalid-url' }),
    ).toThrow('DATABASE_URL');
    try {
      loadConfig({ DATABASE_URL: 'secret-value-invalid-url' });
    } catch (error) {
      expect(String(error)).not.toContain('secret-value');
    }
  });
});
it('requires opt-in, an independent encryption key and a local callback for the pilot', () => {
  const env = {
    DATABASE_URL: databaseUrl,
    API_KEY_PEPPER: 'b'.repeat(64),
    BLUESKY_PILOT_ORIGIN: 'http://127.0.0.1:3000',
    SOCIAL_CREDENTIAL_KEY: 'a'.repeat(64),
  };
  expect(loadConfig(env).values.BLUESKY_PILOT_ORIGIN).toBe(
    env.BLUESKY_PILOT_ORIGIN,
  );
  for (const invalid of [
    { NODE_ENV: 'production' },
    { SOCIAL_CREDENTIAL_KEY: undefined },
    { SOCIAL_CREDENTIAL_KEY: env.API_KEY_PEPPER },
    { BLUESKY_PILOT_ORIGIN: 'https://example.test' },
    { BLUESKY_PILOT_ORIGIN: 'http://127.0.0.1:65536' },
  ])
    expect(() => loadConfig({ ...env, ...invalid })).toThrow(
      'Invalid configuration',
    );
});

it.each(['LINKEDIN', 'X'] as const)(
  'activa %s solo con su aplicación, una clave de cifrado y un origen propio',
  (name) => {
    const app = {
      [name + '_CLIENT_ID']: 'app1234567',
      [name + '_CLIENT_SECRET']: 'secret-for-tests',
      SOCIAL_CREDENTIAL_KEY: 'a'.repeat(64),
      API_KEY_PEPPER: 'b'.repeat(64),
      DATABASE_URL: databaseUrl,
    };
    const local = { ...app, [name + '_PILOT_ORIGIN']: 'http://localhost:3000' };
    const hosted = {
      ...app,
      [name + '_ENABLED']: 'true',
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PUBLIC_ORIGIN: 'https://api.example.test',
      TWOPOST_STAGE: 'production',
    };
    expect(loadConfig(app).values[`${name}_ENABLED`]).toBe(false);
    expect(loadConfig(local).values[`${name}_PILOT_ORIGIN`]).toBeDefined();
    expect(loadConfig(hosted).values[`${name}_ENABLED`]).toBe(true);
    for (const missing of [
      { [name + '_CLIENT_ID']: undefined },
      { [name + '_CLIENT_SECRET']: undefined },
      { SOCIAL_CREDENTIAL_KEY: undefined },
      { SOCIAL_CREDENTIAL_KEY: app.API_KEY_PEPPER },
    ])
      for (const env of [local, hosted])
        expect(() => loadConfig({ ...env, ...missing })).toThrow(
          'Invalid configuration',
        );
    for (const env of [
      { ...local, NODE_ENV: 'production' },
      { ...local, [name + '_PILOT_ORIGIN']: 'http://example.test:3000' },
      { ...local, [name + '_PILOT_ORIGIN']: 'http://localhost:65536' },
      { ...hosted, TWOPOST_STAGE: 'staging' },
      { ...hosted, PUBLIC_ORIGIN: undefined },
    ])
      expect(() => loadConfig(env)).toThrow('Invalid configuration');
  },
);

it('C1 exige origen HTTPS canónico y activación separada para Bluesky en producción', () => {
  const hosted = {
    NODE_ENV: 'production',
    HOST: '0.0.0.0',
    DATABASE_URL: databaseUrl,
    API_KEY_PEPPER: 'a'.repeat(64),
    PUBLIC_ORIGIN: 'https://api.example.test',
  };
  expect(loadConfig(hosted).values.BLUESKY_ENABLED).toBe(false);
  expect(() =>
    loadConfig({
      NODE_ENV: 'development',
      AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
      DATABASE_URL: databaseUrl,
    }),
  ).toThrow('Invalid configuration: NODE_ENV');
  const live = {
    ...hosted,
    BLUESKY_ENABLED: 'true',
    BLUESKY_CLIENT_KEY: 'c'.repeat(64),
    SOCIAL_CREDENTIAL_KEY: 'b'.repeat(64),
    TWOPOST_STAGE: 'production',
  };
  expect(loadConfig(live).values.BLUESKY_ENABLED).toBe(true);
  for (const PUBLIC_ORIGIN of [
    undefined,
    'http://api.example.test',
    'https://example.test/',
    'https://localhost',
    'https://foo.localhost',
    'https://127.0.0.1',
    'https://api.example.test:443',
    'https://user@example.test',
    'https://api.example.test?x',
    'https://api.example.test/path',
    'https://*.test',
  ])
    expect(() => loadConfig({ ...hosted, PUBLIC_ORIGIN })).toThrow(
      'Invalid configuration',
    );
  for (const override of [
    { TWOPOST_STAGE: 'staging' },
    { TWOPOST_STAGE: undefined },
    { NODE_ENV: 'test' },
    { SOCIAL_CREDENTIAL_KEY: undefined },
    { SOCIAL_CREDENTIAL_KEY: hosted.API_KEY_PEPPER },
    { BLUESKY_CLIENT_KEY: undefined },
    { BLUESKY_CLIENT_KEY: 'b'.repeat(64) },
    { BLUESKY_CLIENT_KEY: 'x' },
    { BLUESKY_ENABLED: '1' },
    { BLUESKY_PILOT_ORIGIN: 'http://127.0.0.1:3000' },
  ])
    expect(() => loadConfig({ ...live, ...override })).toThrow(
      'Invalid configuration',
    );
});

it('C2.2 limita staging en Railway a PostgreSQL interno', () => {
  const base = {
    NODE_ENV: 'production',
    API_KEY_PEPPER: 'a'.repeat(64),
    TWOPOST_STAGE: 'staging',
    RAILWAY_PROJECT_NAME: '2post',
    RAILWAY_ENVIRONMENT_NAME: 'staging',
    RAILWAY_PROJECT_ID: 'sample',
    DATABASE_URL: 'postgresql://api@postgres.railway.internal:5432/pilot',
  };
  expect(loadConfig(base).values.BLUESKY_ENABLED).toBe(false);
  for (const override of [
    { TWOPOST_STAGE: 'production' },
    { DATABASE_URL: 'postgresql://api@public.example.test:5432/pilot' },
    { DATABASE_URL: base.DATABASE_URL + '?host=public.example.test' },
    { DATABASE_URL: base.DATABASE_URL.replace('api@', 'postgres@') },
    { DATABASE_URL: base.DATABASE_URL.replace('api@', 'migrator@') },
  ])
    expect(() => loadConfig({ ...base, ...override })).toThrow(
      'Invalid configuration',
    );
});

it('aplica los límites de Railway a cualquier proyecto y separa al migrador', () => {
  const production = {
    NODE_ENV: 'production',
    API_KEY_PEPPER: 'a'.repeat(64),
    TWOPOST_STAGE: 'production',
    RAILWAY_ENVIRONMENT_ID: 'sample',
    RAILWAY_ENVIRONMENT_NAME: 'production',
    DATABASE_URL: 'postgresql://worker@postgres.railway.internal:5432/pilot',
  };
  expect(loadConfig(production).values.TWOPOST_STAGE).toBe('production');
  for (const [field, value] of [
    ['DATABASE_URL', 'postgresql://postgres@postgres.railway.internal/pilot'],
    ['DATABASE_URL', 'postgresql://worker@public.example.test/pilot'],
    ['TWOPOST_STAGE', undefined],
    ['TWOPOST_STAGE', 'preview'],
    ['NODE_ENV', 'development'],
  ] as const)
    expect(() => loadConfig({ ...production, [field]: value })).toThrow(
      'Invalid configuration: ' + field,
    );
  for (const RAILWAY_ENVIRONMENT_NAME of ['staging', undefined])
    expect(() =>
      loadConfig({ ...production, RAILWAY_ENVIRONMENT_NAME }),
    ).toThrow('Invalid configuration: TWOPOST_STAGE');
  const migrator = 'postgresql://migrator@postgres.railway.internal/pilot';
  expect(migrationDatabase({ ...production, DATABASE_URL: migrator })).toBe(
    migrator,
  );
  expect(() => migrationDatabase(production)).toThrow('DATABASE_URL');
  expect(migrationDatabase({ DATABASE_URL: databaseUrl })).toBe(databaseUrl);
});

it('admite solo un DSN público de Sentry y no muestra el rechazado', () => {
  const dsn = 'https://abc123@o1.ingest.us.sentry.io/456';
  expect(
    loadConfig({ DATABASE_URL: databaseUrl, SENTRY_DSN: dsn }).values,
  ).toMatchObject({ SENTRY_DSN: dsn });
  for (const value of [
    '',
    'http://abc123@o1.ingest.us.sentry.io/456',
    'https://abc123:clave@o1.ingest.us.sentry.io/456',
    'https://o1.ingest.us.sentry.io/456',
    'https://abc123@o1.ingest.us.sentry.io/proyecto',
    'https://abc123@o1.ingest.us.sentry.io/456?clave=1',
    'https://abc123@localhost/456',
    'https://abc123@127.0.0.1/456',
  ])
    expect(() =>
      loadConfig({ DATABASE_URL: databaseUrl, SENTRY_DSN: value }),
    ).toThrow(/^Invalid configuration: SENTRY_DSN$/);
});
