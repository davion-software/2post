import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { developmentDatabases } from '../../scripts/lib/development.mjs';
import {
  createApiApplication,
  loadConfig,
  runMigrations,
  DatabaseService,
  KeyMaterial,
  provision,
  provisioning,
} from './compiled.js';

export async function pilot(
  bluesky?: { origin: string; key: string },
  settings?: Record<string, string>,
) {
  developmentDatabases(process.env);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  const pool = new Pool({ connectionString: url.href, max: 1 });
  const name = 'p1_' + randomUUID().replaceAll('-', '');
  const pepper = randomBytes(32).toString('hex');
  await pool.query('CREATE DATABASE ' + name + ' TEMPLATE template0');
  url.pathname = '/' + name;
  let app: Awaited<ReturnType<typeof createApiApplication>> | undefined;
  async function close() {
    try {
      await app?.close();
      await pool.query('DROP DATABASE ' + name);
    } finally {
      await pool.end();
    }
  }
  try {
    await runMigrations(url.href);
    await runMigrations(url.href);
    app = await createApiApplication(
      loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: url.href,
        LOG_LEVEL: 'silent',
        API_KEY_PEPPER: pepper,
        BLUESKY_PILOT_ORIGIN: bluesky?.origin,
        SOCIAL_CREDENTIAL_KEY: bluesky?.key,
        ...settings,
      }),
    );
    await app.listen(0, '127.0.0.1');
    const database = app.get(DatabaseService);
    const materials = new KeyMaterial(pepper);
    const provisionInput = (input: unknown) =>
      provision(database, materials, provisioning.parse(input));
    async function bootstrap(
      workspaceName: string,
      email = 'user@example.test',
      additional = false,
    ) {
      const result = await provisionInput({
        operation: 'bootstrap',
        workspaceName,
        email,
        additional,
      });
      if (!('test' in result)) throw new Error('Missing initial credentials');
      return result;
    }
    const origin = await app.getUrl();
    return {
      url: url.href,
      pepper,
      bootstrap,
      provisionInput,
      app,
      origin,
      close,
      database,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
