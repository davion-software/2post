import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { developmentDatabases, isDevContainer } from './lib/development.mjs';
import { assertNativeGitleaks } from './lib/secret-scanner.mjs';
import {
  assertRuntime,
  hasCode,
  isMain,
  readEnvironment,
  reportFailure,
  root,
  run,
} from './lib/runtime.mjs';

/** @param {string} directory */
export async function ensureEnvironmentFile(directory = root) {
  try {
    await copyFile(
      resolve(directory, '.env.example'),
      resolve(directory, '.env'),
      constants.COPYFILE_EXCL,
    );
    return 'created';
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return 'preserved';
    throw error;
  }
}

/** @param {NodeJS.ProcessEnv} env */
export async function ensureTestDatabase(env) {
  const { connectionString, testDatabase: name } = developmentDatabases(env);
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 3000,
  });
  try {
    const found = await pool.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name],
    );
    if (found.rowCount === 0) {
      try {
        await pool.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`);
      } catch (error) {
        if (!hasCode(error, '42P04'))
          throw new Error(
            'No se pudo crear la base de pruebas local. Comprueba los permisos.',
            { cause: error },
          );
      }
    }
  } finally {
    await pool.end();
  }
}

export async function setup() {
  await assertRuntime();
  console.log(`.env: ${await ensureEnvironmentFile()}`);
  const env = await readEnvironment();
  developmentDatabases(env);
  await run('pnpm', ['install', '--frozen-lockfile']);
  if (isDevContainer(env)) assertNativeGitleaks();
  else
    await run('docker', ['compose', 'up', '-d', '--wait', 'postgres'], { env });
  await ensureTestDatabase(env);
  await run('pnpm', ['db:migrate'], { env });
  console.log('Entorno preparado. Ejecuta pnpm dev:doctor y pnpm dev.');
}

if (isMain(import.meta.url)) setup().catch(reportFailure);
