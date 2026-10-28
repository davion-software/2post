import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vite-plus/test';
import { readEnvironment } from '../../scripts/lib/runtime.mjs';
import { developmentDatabases } from '../../scripts/lib/development.mjs';
import { secretScanCommand } from '../../scripts/lib/secret-scanner.mjs';
import {
  ensureEnvironmentFile,
  ensureTestDatabase,
} from '../../scripts/setup.mjs';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

it('creates .env once and preserves local edits on repeated setup', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), '2post-setup-test-'));
  directories.push(directory);
  await writeFile(resolve(directory, '.env.example'), 'PORT=3000\n');
  expect(await ensureEnvironmentFile(directory)).toBe('created');
  await writeFile(resolve(directory, '.env'), 'PORT=4100\n');
  expect(await ensureEnvironmentFile(directory)).toBe('preserved');
  expect(await readFile(resolve(directory, '.env'), 'utf8')).toBe(
    'PORT=4100\n',
  );
});

it('respects exported values when reading a local .env', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), '2post-env-test-'));
  directories.push(directory);
  await writeFile(resolve(directory, '.env'), 'PORT=3000\nHOST=127.0.0.1\n');
  expect(await readEnvironment(directory, { PORT: '4100' })).toEqual({
    PORT: '4100',
    HOST: '127.0.0.1',
  });
});

it.each([
  { NODE_ENV: 'production' },
  {
    DATABASE_URL: 'postgresql://localhost/app',
    TEST_DATABASE_URL: 'postgresql://localhost/app',
  },
  {
    DATABASE_URL: 'postgresql://remote.example/app',
    TEST_DATABASE_URL: 'postgresql://remote.example/test',
  },
  {
    DATABASE_URL: 'postgresql://localhost/app',
    TEST_DATABASE_URL: 'postgresql://localhost/%61pp',
  },
  {
    TWOPOST_DEV_CONTAINER: '1',
    DATABASE_URL: 'postgresql://remote.example/app',
    TEST_DATABASE_URL: 'postgresql://remote.example/test',
  },
  {
    DATABASE_URL: 'https://localhost/app',
    TEST_DATABASE_URL: 'https://localhost/test',
  },
])(
  'rejects unsafe development database setup before connecting: %j',
  async (env) => {
    await expect(ensureTestDatabase(env)).rejects.toThrow();
  },
);

it('accepts the Compose database hostname only in the Dev Container', () => {
  const env = {
    DATABASE_URL: 'postgresql://local:local@postgres:5432/app',
    TEST_DATABASE_URL: 'postgresql://local:local@postgres:5432/test',
  };
  expect(() => developmentDatabases(env)).toThrow();
  expect(developmentDatabases({ ...env, TWOPOST_DEV_CONTAINER: '1' })).toEqual({
    connectionString: env.DATABASE_URL,
    testDatabase: 'test',
  });
});

it('scans container-local temporary paths directly without a Docker bind mount', () => {
  const scan = secretScanCommand('/tmp/2post test', {
    TWOPOST_DEV_CONTAINER: '1',
  });
  expect(scan.command).toBe('gitleaks');
  expect(scan.args).toContain('/tmp/2post test');
  expect(scan.args).toContain('--config=/tmp/2post test/.gitleaks.toml');
  expect(scan.args).not.toContain('-v');
});

it('keeps the pinned Docker scanner for host development', () => {
  const scan = secretScanCommand('/tmp/2post-test', {});
  expect(scan.command).toBe('docker');
  expect(scan.args).toContain('/tmp/2post-test:/repo:ro');
  expect(scan.args).toContain('ghcr.io/gitleaks/gitleaks:v8.30.1');
});
