import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import {
  createWorkerApplication,
  Execution,
  initSentry,
  loadConfig,
  prepareQueueSchema,
} from '../helpers/compiled.js';
import { pilot } from '../helpers/pilot.js';
import {
  parseEnvelope,
  printedEvents,
  sentryEnvironment,
} from '../helpers/sentry-events.js';

// Una base propia y migrada. Sin tablas, cada ciclo del worker produciría eventos.
let database: Awaited<ReturnType<typeof pilot>>;
let databaseUrl: string;
beforeAll(async () => {
  database = await pilot();
  databaseUrl = database.url;
  await prepareQueueSchema(databaseUrl);
});
afterAll(() => database?.close());
afterEach(() => {
  vi.unstubAllGlobals();
  initSentry(loadConfig({ DATABASE_URL: databaseUrl }), 'worker');
});

function start(service: 'api' | 'worker', extra: Record<string, string>) {
  const child = spawn(
    process.execPath,
    [
      '--import',
      './test/helpers/sentry-stub.mts',
      `dist/entrypoints/${service}.js`,
    ],
    {
      env: {
        PATH: process.env.PATH,
        ...sentryEnvironment,
        DATABASE_URL: databaseUrl,
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const run = { child, output: '' };
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => (run.output += String(chunk)));
  return run;
}

it.each(['reply', 'hang'])(
  'envía los errores de cierre de la cola y de PostgreSQL antes de salir (%s)',
  async (mode) => {
    const run = start('worker', { SENTRY_STUB: mode, STUB_CLOSE_FAILS: '1' });
    try {
      await expect
        .poll(() => run.output, { timeout: 8000 })
        .toContain('Worker started');
      const begin = performance.now();
      const closed = once(run.child, 'close');
      run.child.kill('SIGTERM');
      const [code, signal] = await closed;
      expect(code === 0 || signal === 'SIGTERM').toBe(true);
      expect(performance.now() - begin).toBeLessThan(5000);
      expect(
        printedEvents(run.output).map((event) => event.tags?.['error.code']),
      ).toEqual(['QUEUE_CLOSE', 'POOL_CLOSE']);
      expect(run.output).not.toContain('SENTINEL');
    } finally {
      run.child.kill('SIGKILL');
    }
  },
);

it.each([
  ['api', 'reply'],
  ['worker', 'reply'],
  ['worker', 'hang'],
] as const)(
  'envía el fallo de arranque de %s y sale con código 1 (%s)',
  async (service, mode) => {
    // La API no consulta PostgreSQL al arrancar. Un puerto ocupado la detiene.
    const busy = createServer().listen(0, '127.0.0.1');
    await once(busy, 'listening');
    const { port } = busy.address() as AddressInfo;
    const begin = performance.now();
    const run = start(service, {
      SENTRY_STUB: mode,
      ...(service === 'api'
        ? { PORT: String(port) }
        : { DATABASE_URL: 'postgresql://local:SENTINEL@127.0.0.1:1/none' }),
    });
    const [code] = await once(run.child, 'close');
    busy.close();
    expect(code).toBe(1);
    expect(performance.now() - begin).toBeLessThan(8000);
    expect(run.output).toContain('startup failed.');
    expect(run.output).not.toContain('SENTINEL');
    expect(printedEvents(run.output)).toMatchObject([{ tags: { service } }]);
  },
);

it('un trabajo que falla produce un evento y pg-boss lo reintenta igual', async () => {
  const bodies: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    bodies.push(init.body);
    return new Response('{}');
  });
  const id = randomUUID();
  const failure = new Error('SENTINEL_JOB');
  const run = vi
    .spyOn(Execution.prototype, 'run')
    .mockImplementation(async (job) => {
      if (job.id === id) throw failure;
      return undefined;
    });
  const boss = new PgBoss({
    connectionString: databaseUrl,
    schedule: false,
    supervise: false,
  });
  boss.on('error', () => undefined);
  await boss.start();
  const app = await createWorkerApplication(
    loadConfig({
      ...sentryEnvironment,
      LOG_LEVEL: 'silent',
      DATABASE_URL: databaseUrl,
    }),
  );
  try {
    const jobId = await boss.send(
      'test-publication',
      { id, environment: 'test', workspaceId: randomUUID() },
      { retryLimit: 1, retryDelay: 0 },
    );
    const calls = () => run.mock.calls.filter(([job]) => job.id === id).length;
    await expect.poll(calls, { timeout: 10000 }).toBe(2);
    await expect
      .poll(
        async () =>
          (await boss.findJobs('test-publication', { id: jobId! }))[0]?.state,
      )
      .toBe('failed');
    const sent = bodies.map(parseEnvelope);
    expect(sent).toMatchObject([
      { tags: { service: 'worker', operation: 'Publication worker failure' } },
    ]);
    expect(bodies.join()).not.toContain('SENTINEL');
  } finally {
    await app.close();
    await boss.stop({ graceful: false });
  }
});
