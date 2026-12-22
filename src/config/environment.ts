import { z } from 'zod';

const publicOrigin = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    url.origin === value &&
    url.hostname.length <= 253 &&
    !url.hostname.endsWith('.localhost') &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
      url.hostname,
    )
  );
});

export const databaseUrl = z.url().refine((value) => {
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
  TWOPOST_STAGE: z.enum(['preview', 'production']).optional(),
  BLUESKY_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  BLUESKY_PILOT_ORIGIN: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
    .optional(),
  SOCIAL_CREDENTIAL_KEY: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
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

export function loadConfig(
  environment: Record<string, string | undefined> = process.env,
): AppConfig {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    // No incluir valores: DATABASE_URL puede contener credenciales.
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join('.'))),
    ];
    throw new Error(`Invalid configuration: ${fields.join(', ')}`);
  }
  if (environment.RAILWAY_PROJECT_NAME === 'two-post-lab') {
    const database = new URL(result.data.DATABASE_URL);
    if (
      result.data.TWOPOST_STAGE !== 'preview' ||
      database.hostname !== 'postgres.railway.internal' ||
      !['api', 'worker', 'operator'].includes(database.username) ||
      [...database.searchParams.keys()].some(
        (name) => !['sslmode', 'sslrootcert'].includes(name),
      )
    )
      throw new Error('Invalid configuration: TWOPOST_STAGE, DATABASE_URL');
  }
  if (environment.P0_TEST_KEY_SHA256 !== undefined)
    throw new Error('P0_TEST_KEY_SHA256 retired. Configure API_KEY_PEPPER.');
  if (result.data.NODE_ENV === 'production' && !result.data.API_KEY_PEPPER)
    throw new Error('Invalid configuration: API_KEY_PEPPER');
  const {
    PUBLIC_ORIGIN,
    BLUESKY_ENABLED,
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
    throw new Error('Invalid configuration: NODE_ENV');
  if (PUBLIC_ORIGIN && NODE_ENV !== 'production')
    throw new Error('Invalid configuration: PUBLIC_ORIGIN');
  if (
    BLUESKY_ENABLED &&
    (!PUBLIC_ORIGIN ||
      !key ||
      key === API_KEY_PEPPER ||
      result.data.TWOPOST_STAGE !== 'production')
  )
    throw new Error(
      'Invalid configuration: BLUESKY_ENABLED, PUBLIC_ORIGIN, SOCIAL_CREDENTIAL_KEY, TWOPOST_STAGE',
    );

  if (
    origin &&
    (!URL.canParse(origin) ||
      !key ||
      !result.data.API_KEY_PEPPER ||
      key === result.data.API_KEY_PEPPER ||
      result.data.NODE_ENV === 'production')
  )
    throw new Error(
      'Invalid configuration: BLUESKY_PILOT_ORIGIN, SOCIAL_CREDENTIAL_KEY',
    );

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
    throw new Error('Invalid configuration: HOST');
  return new AppConfig(Object.freeze(result.data));
}
