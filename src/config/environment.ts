import { z } from 'zod';

const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const publicOrigin = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    url.origin === value &&
    url.hostname.length <= 253 &&
    !url.hostname.endsWith('.localhost') &&
    publicHost.test(url.hostname)
  );
});

// Los DSN antiguos incluían una clave secreta como contraseña. No se admiten.
const sentryDsn = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    /^https:\/\/[a-zA-Z0-9]+@[a-z0-9.-]+\/\d+$/.test(value) &&
    publicHost.test(url.hostname) &&
    !url.hostname.endsWith('.localhost')
  );
});

const databaseUrl = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
    url.pathname.length > 1
  );
});

const environmentSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_KEY_PEPPER: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  PUBLIC_ORIGIN: publicOrigin.optional(),
  TWOPOST_STAGE: z.enum(['staging', 'production']).optional(),
  BLUESKY_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  // Clave privada P-256 que identifica a 2post ante Bluesky. Su parte pública se publica.
  BLUESKY_CLIENT_KEY: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  BLUESKY_PILOT_ORIGIN: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
    .optional(),
  LINKEDIN_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  // LinkedIn registra la dirección de retorno exacta. Admite también localhost.
  LINKEDIN_PILOT_ORIGIN: z
    .string()
    .regex(/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/)
    .optional(),
  LINKEDIN_CLIENT_ID: z
    .string()
    .regex(/^[A-Za-z0-9]{8,64}$/)
    .optional(),
  LINKEDIN_CLIENT_SECRET: z
    .string()
    .regex(/^[\x21-\x7e]{8,256}$/)
    .optional(),
  X_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  X_PILOT_ORIGIN: z
    .string()
    .regex(/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/)
    .optional(),
  X_CLIENT_ID: z
    .string()
    .regex(/^[\w-]{8,128}$/)
    .optional(),
  X_CLIENT_SECRET: z
    .string()
    .regex(/^[\x21-\x7e]{8,256}$/)
    .optional(),
  SOCIAL_CREDENTIAL_KEY: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  SENTRY_DSN: sentryDsn.optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: databaseUrl,
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(30000)
    .default(3000),
  DATABASE_QUERY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(30000)
    .default(2000),
  WORKER_INTERVAL_MS: z.coerce.number().int().min(100).max(5000).default(2000),
  SCHEDULE_GRACE_SECONDS: z.coerce.number().int().positive().default(900),
  SCHEDULE_LATE_SECONDS: z.coerce.number().int().nonnegative().default(60),
  PROVIDER_CREATES_PER_MINUTE: z.coerce.number().int().positive().default(600),
  WORKER_HEALTH_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300000)
    .default(30000),
});

export type Environment = z.infer<typeof environmentSchema>;

export class AppConfig {
  constructor(readonly values: Readonly<Environment>) {}
}

// El mensaje solo nombra variables. Nunca contiene sus valores.
export class ConfigurationError extends Error {}
const invalid = (...fields: string[]) =>
  new ConfigurationError(`Invalid configuration: ${fields.join(', ')}`);

const railwayHost = 'postgres.railway.internal';
type Variables = Record<string, string | undefined>;
function onRailway(environment: Variables) {
  return !!(
    environment.RAILWAY_PROJECT_ID ??
    environment.RAILWAY_ENVIRONMENT_ID ??
    environment.RAILWAY_PROJECT_NAME
  );
}
// En Railway cada proceso entra por la red privada con su propio rol, nunca con el administrador.
function privateDatabase(value: string, roles: string[]) {
  const url = new URL(value);
  return (
    url.hostname === railwayHost &&
    roles.includes(url.username) &&
    [...url.searchParams.keys()].every((name) =>
      ['sslmode', 'sslrootcert'].includes(name),
    )
  );
}
export function migrationDatabase(environment: Variables = process.env) {
  const result = databaseUrl.safeParse(environment.DATABASE_URL);
  if (
    !result.success ||
    (onRailway(environment) && !privateDatabase(result.data, ['migrator']))
  )
    throw invalid('DATABASE_URL');
  return result.data;
}

// Redes con una aplicación registrada por el operador.
function checkApp(values: Environment, network: 'LINKEDIN' | 'X') {
  const {
    [`${network}_ENABLED` as const]: enabled,
    [`${network}_PILOT_ORIGIN` as const]: origin,
    [`${network}_CLIENT_ID` as const]: id,
    [`${network}_CLIENT_SECRET` as const]: secret,
    SOCIAL_CREDENTIAL_KEY: key,
    API_KEY_PEPPER: pepper,
    NODE_ENV,
    PUBLIC_ORIGIN,
    TWOPOST_STAGE,
  } = values;
  if (!enabled && !origin) return;
  if (!id || !secret)
    throw invalid(network + '_CLIENT_ID', network + '_CLIENT_SECRET');
  if (!key || !pepper || key === pepper) throw invalid('SOCIAL_CREDENTIAL_KEY');
  if (enabled && (!PUBLIC_ORIGIN || TWOPOST_STAGE !== 'production'))
    throw invalid(network + '_ENABLED', 'PUBLIC_ORIGIN', 'TWOPOST_STAGE');
  if (origin && (!URL.canParse(String(origin)) || NODE_ENV === 'production'))
    throw invalid(network + '_PILOT_ORIGIN');
}

export function loadConfig(environment: Variables = process.env): AppConfig {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    // No incluir valores: DATABASE_URL puede contener credenciales.
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join('.'))),
    ];
    throw invalid(...fields);
  }
  if (onRailway(environment)) {
    const { NODE_ENV, TWOPOST_STAGE, DATABASE_URL } = result.data;
    if (NODE_ENV !== 'production') throw invalid('NODE_ENV');
    if (
      !TWOPOST_STAGE ||
      (TWOPOST_STAGE === 'production' &&
        environment.RAILWAY_ENVIRONMENT_NAME !== 'production')
    )
      throw invalid('TWOPOST_STAGE');
    if (!privateDatabase(DATABASE_URL, ['api', 'worker', 'operator']))
      throw invalid('DATABASE_URL');
  }
  if (environment.P0_TEST_KEY_SHA256 !== undefined)
    throw new ConfigurationError(
      'P0_TEST_KEY_SHA256 retired. Configure API_KEY_PEPPER.',
    );
  if (result.data.NODE_ENV === 'production' && !result.data.API_KEY_PEPPER)
    throw invalid('API_KEY_PEPPER');
  const {
    PUBLIC_ORIGIN,
    BLUESKY_ENABLED,
    BLUESKY_CLIENT_KEY: clientKey,
    BLUESKY_PILOT_ORIGIN: origin,
    SOCIAL_CREDENTIAL_KEY: key,
    HOST,
    NODE_ENV,
    API_KEY_PEPPER,
  } = result.data;
  if (
    (environment.AWS_EXECUTION_ENV?.startsWith('AWS_ECS_') ||
      result.data.TWOPOST_STAGE) &&
    NODE_ENV !== 'production'
  )
    throw invalid('NODE_ENV');
  if (PUBLIC_ORIGIN && NODE_ENV !== 'production')
    throw invalid('PUBLIC_ORIGIN');
  if (
    BLUESKY_ENABLED &&
    (!PUBLIC_ORIGIN ||
      !key ||
      key === API_KEY_PEPPER ||
      !clientKey ||
      [key, API_KEY_PEPPER].includes(clientKey) ||
      result.data.TWOPOST_STAGE !== 'production')
  )
    throw invalid(
      'BLUESKY_ENABLED',
      'BLUESKY_CLIENT_KEY',
      'PUBLIC_ORIGIN',
      'SOCIAL_CREDENTIAL_KEY',
      'TWOPOST_STAGE',
    );

  if (
    origin &&
    (!URL.canParse(origin) ||
      !key ||
      !result.data.API_KEY_PEPPER ||
      key === result.data.API_KEY_PEPPER ||
      result.data.NODE_ENV === 'production')
  )
    throw invalid('BLUESKY_PILOT_ORIGIN', 'SOCIAL_CREDENTIAL_KEY');

  checkApp(result.data, 'LINKEDIN');
  checkApp(result.data, 'X');

  if (
    API_KEY_PEPPER &&
    !['127.0.0.1', 'localhost', '::1'].includes(HOST) &&
    !(PUBLIC_ORIGIN && HOST === '0.0.0.0') &&
    !(
      environment.TWOPOST_DEV_CONTAINER === '1' &&
      NODE_ENV !== 'production' &&
      HOST === '0.0.0.0'
    )
  )
    throw invalid('HOST');
  return new AppConfig(Object.freeze(result.data));
}
