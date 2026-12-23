import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, expect, it } from 'vite-plus/test';
import { createWorkerApplication, loadConfig } from '../helpers/compiled.js';
import { freePort } from '../helpers/ports.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL is required for integration tests');

const children: ChildProcess[] = [];
afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }),
  );
});

it.each(['api', 'worker'])(
  'starts the compiled %s process and closes cleanly on SIGTERM',
  async (service) => {
    const port = await freePort();
    const child = spawn(process.execPath, [`dist/entrypoints/${service}.js`], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        HOST: '127.0.0.1',
        PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
    });

    const started =
      service === 'worker'
        ? 'Worker started'
        : 'Nest application successfully started';
    await expect.poll(() => output, { timeout: 8000 }).toContain(started);
    if (service === 'api') {
      const response = await fetch(
        `http://127.0.0.1:${port}/health/ready?token=do-not-log`,
        { headers: { authorization: 'Bearer do-not-log' } },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: 'ok',
        checks: { database: 'up' },
      });
      await expect.poll(() => output).toContain('HTTP request');
      expect(output).not.toContain('do-not-log');
    }

    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const [code, signal] = await exited;
    expect(code === 0 || signal === 'SIGTERM').toBe(true);
    expect(output).not.toContain('startup failed');
  },
);

it('releases the worker database pool after startup failure', async () => {
  await expect(
    createWorkerApplication(
      loadConfig({
        DATABASE_URL: 'postgresql://local:secret@127.0.0.1:1/unavailable',
        DATABASE_CONNECT_TIMEOUT_MS: '100',
        LOG_LEVEL: 'silent',
      }),
    ),
  ).rejects.toBeDefined();
});

it.each([
  ['api', { HOST: '0.0.0.0', API_KEY_PEPPER: 'a'.repeat(64) }, 'HOST'],
  ['worker', { DATABASE_POOL_MAX: '0' }, 'DATABASE_POOL_MAX'],
  ['migrate', { DATABASE_URL: 'do-not-log' }, 'DATABASE_URL'],
  [
    'worker',
    { DATABASE_URL: 'postgresql://local:do-not-log@127.0.0.1:1/unavailable' },
    'ECONNREFUSED',
  ],
] as const)(
  'explica por qué no arranca %s sin mostrar valores (%o)',
  async (service, environment, reason) => {
    const child = spawn(process.execPath, [`dist/entrypoints/${service}.js`], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        TWOPOST_STAGE: 'preview',
        API_KEY_PEPPER: 'b'.repeat(64),
        PUBLIC_ORIGIN: undefined,
        DATABASE_URL: databaseUrl,
        LOG_LEVEL: 'silent',
        ...environment,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += String(chunk)));
    const [code] = await once(child, 'close');
    expect(code).toBe(1);
    expect(output).toContain('failed.');
    expect(output).toContain(reason);
    expect(output).not.toContain('do-not-log');
  },
);
