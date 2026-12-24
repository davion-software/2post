import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import {
  AccessError,
  AppLogger,
  captureAlert,
  captureFailure,
  createApiApplication,
  flushSentry,
  initSentry,
  loadConfig,
} from '../helpers/compiled.js';
import {
  parseEnvelope,
  printedEvents,
  sentryEnvironment,
} from '../helpers/sentry-events.js';

const environment = {
  ...sentryEnvironment,
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://api:SENTINEL_PASSWORD@127.0.0.1:1/unavailable',
  DATABASE_CONNECT_TIMEOUT_MS: '100',
};
const inactive = loadConfig({ ...environment, SENTRY_DSN: undefined });
let bodies: string[] = [];
const network = vi.fn<typeof fetch>();
beforeEach(() => {
  bodies = [];
  network.mockReset().mockImplementation(async (_url, init) => {
    if (typeof init?.body === 'string') bodies.push(init.body);
    return new Response('{}');
  });
  vi.stubGlobal('fetch', network);
  initSentry(loadConfig(environment), 'api');
});
afterEach(() => {
  initSentry(inactive, 'api');
  vi.unstubAllGlobals();
});
const events = () => bodies.map(parseEnvelope);

it('no envía mensajes, propiedades ni texto de la pila', async () => {
  const text = 'SENTINEL_POST\n    at SENTINEL_FAKE (/tmp/SENTINEL_FILE:1:1)';
  const driver = Object.assign(new Error('detalle SENTINEL_CAUSE'), {
    code: '23505',
    detail: 'SENTINEL_DETAIL',
    query: 'select SENTINEL_SQL',
    parameters: ['SENTINEL_PARAMETER'],
  });
  const error = Object.assign(new TypeError(text, { cause: driver }), {
    code: 'Bearer 2p_live_SENTINEL_KEY',
    response: { headers: { cookie: 'SENTINEL_COOKIE' }, body: 'SENTINEL_BODY' },
    config: { url: 'https://example.test/callback?code=SENTINEL_OAUTH' },
  });
  // pg-boss añade texto al mensaje después de crear la pila.
  error.message += ' (Queue: SENTINEL_QUEUE)';
  captureFailure('Request failure', error, {
    requestId: 'request-1',
    route: '/v1/brands/:id',
    method: 'GET',
  });
  await flushSentry();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toContain('SENTINEL');
  // Usuario, raíz del proyecto y máquina.
  expect(bodies[0]).not.toContain(process.cwd());
  const [event] = events();
  expect(Object.keys(event!).sort()).toEqual([
    'contexts',
    'environment',
    'event_id',
    'exception',
    'fingerprint',
    'level',
    'platform',
    'sdk',
    'tags',
    'timestamp',
  ]);
  expect(event).toMatchObject({
    environment: 'staging',
    tags: {
      service: 'api',
      operation: 'Request failure',
      'error.code': '23505',
      'http.route': '/v1/brands/:id',
      'http.method': 'GET',
      'request.id': 'request-1',
    },
    exception: {
      values: [
        { type: 'Error', value: 'Request failure · Error · 23505' },
        { type: 'TypeError', value: 'Request failure · TypeError' },
      ],
    },
  });
  const frames = event!.exception!.values!.at(-1)!.stacktrace!.frames!;
  expect(frames.at(-1)).toMatchObject({
    filename: 'test/unit/sentry.test.ts',
    // Sentry solo aplica el sourcemap a rutas absolutas.
    abs_path: 'app:///test/unit/sentry.test.ts',
    in_app: true,
  });
});

it('no envía nada sin DSN ni fuera de una etapa desplegada', async () => {
  const { TWOPOST_STAGE: _stage, ...local } = environment;
  for (const config of [
    inactive,
    loadConfig(local),
    loadConfig({ ...local, NODE_ENV: 'test' }),
  ]) {
    const listeners = process.listenerCount('uncaughtException');
    initSentry(config, 'api');
    expect(process.listenerCount('uncaughtException')).toBeLessThanOrEqual(
      listeners,
    );
    new AppLogger(config, 'api').failure('Retention failure', new Error('x'));
    captureAlert('early_dispatch', 'live');
    await flushSentry();
  }
  expect(network).not.toHaveBeenCalled();
});

it('un error que pasa por varios registros produce un evento', async () => {
  const logger = new AppLogger(loadConfig(environment), 'worker');
  const error = new Error('x');
  logger.failure('Publication worker failure', error);
  logger.failure('Credential refresh failure', error);
  logger.error(new Error('envoltorio', { cause: error }));
  // Así reenvía pg-boss los errores de su cola.
  logger.failure('Publication worker failure', {
    message: error.message + ' (Queue: publication)',
    stack: error.stack,
  });
  await flushSentry();
  expect(bodies).toHaveLength(1);
});

it('un fallo repetido espera 15 minutos y no oculta otro distinto', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  const fail = (code: string) =>
    captureFailure(
      'Webhook worker failure',
      Object.assign(new Error('x'), { code }),
    );
  for (const code of ['57P01', '57P01', '57P01', '53300']) fail(code);
  captureAlert('early_dispatch', 'live');
  captureAlert('early_dispatch', 'live');
  captureAlert('early_dispatch', 'test');
  expect(bodies).toHaveLength(4);
  now.mockReturnValue(15 * 60000);
  fail('57P01');
  captureAlert('early_dispatch', 'live');
  await flushSentry();
  expect(bodies).toHaveLength(6);
  expect(events().at(-1)).toMatchObject({
    message: 'Reliability alert: early_dispatch',
    tags: { alert: 'early_dispatch', data: 'live' },
  });
});

it('omite respuestas normales y estados esperados de una cuenta', async () => {
  class CredentialError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  }
  const refresh = 'Credential refresh failure';
  captureFailure('Request failure', new AccessError(503, 'x'));
  captureFailure('Request failure', z.string().safeParse(1).error);
  captureFailure(
    'Application error',
    Object.assign(new Error('x'), { statusCode: 413 }),
  );
  for (const code of [
    'account_reconnect_required',
    'credential_changed',
    'refresh_in_progress',
    'refresh_postponed',
  ])
    captureFailure(refresh, new CredentialError(code));
  await flushSentry();
  expect(bodies).toEqual([]);
  captureFailure(refresh, new CredentialError('credential_unreadable'));
  expect(bodies).toHaveLength(1);
});

it('no lanza ni espera cuando Sentry falla o no responde', async () => {
  network.mockRejectedValueOnce(new Error('sin red'));
  captureFailure('Retention failure', new Error('x'));
  await flushSentry();
  network.mockReturnValueOnce(new Promise(() => undefined));
  const start = performance.now();
  captureFailure('Media cleanup failure', new Error('y'));
  expect(performance.now() - start).toBeLessThan(200);
  await flushSentry();
  expect(performance.now() - start).toBeLessThan(2000);
  // Un valor hostil tampoco interrumpe al llamante.
  const hostile = new Error('z');
  Object.defineProperty(hostile, 'stack', {
    get() {
      throw new Error('stack');
    },
  });
  captureFailure('Retention failure', hostile);
  captureFailure('Retention failure', undefined);
});

it('la API informa una vez de un fallo inesperado y conserva sus respuestas', async () => {
  const app = await createApiApplication(loadConfig(environment));
  try {
    app
      .getHttpAdapter()
      .getInstance()
      .get('/boom/:id', async () => {
        throw new Error('SENTINEL_BOOM');
      });
    await app.init();
    const headers = { authorization: `Bearer 2p_test_${'a'.repeat(43)}` };
    const get = (url: string) => app.inject({ method: 'GET', url, headers });
    expect((await get('/health/ready')).statusCode).toBe(503);
    expect((await get('/v1/unknown')).statusCode).toBe(404);
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/brands',
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{',
    });
    expect(invalid.statusCode).toBe(400);
    expect(bodies).toEqual([]);

    const failed = await get('/v1/me');
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toMatchObject({
      error: { code: 'service_unavailable' },
    });
    expect(events()).toMatchObject([
      {
        tags: {
          operation: 'Request failure',
          'http.route': '/v1/me',
          'error.code': 'ECONNREFUSED',
          'request.id': failed.headers['x-request-id'],
        },
      },
    ]);
    const boom = await get('/boom/SENTINEL_ID');
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(events()).toHaveLength(2);
    expect(events()[1]!.tags).toMatchObject({ 'http.route': '/boom/:id' });
    expect(bodies.join()).not.toContain('SENTINEL');
  } finally {
    await app.close();
  }
});

it.each([
  ['throw', 'setTimeout(() => { throw failure; })', 'reply'],
  ['reject', 'Promise.reject(failure)', 'reply'],
  ['reject sin error', 'Promise.reject("SENTINEL")', 'reply'],
  [
    'throw con Sentry bloqueado',
    'setTimeout(() => { throw failure; })',
    'hang',
  ],
])(
  'un error sin gestionar termina el proceso con código 1 (%s)',
  async (_name, code, mode) => {
    const start = performance.now();
    const child = spawn(
      process.execPath,
      [
        '--import',
        './test/helpers/sentry-stub.mts',
        '--eval',
        `const { initSentry } = require('./dist/observability/sentry.js');
         const { loadConfig } = require('./dist/config/environment.js');
         initSentry(loadConfig(), 'worker');
         setInterval(() => {}, 1000);
         const failure = new Error('SENTINEL');
         ${code};`,
      ],
      {
        env: { PATH: process.env.PATH, ...environment, SENTRY_STUB: mode },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += String(chunk)));
    const [exitCode] = await once(child, 'close');
    expect(exitCode).toBe(1);
    expect(performance.now() - start).toBeLessThan(5000);
    expect(output).toContain('Uncaught exception. {"type":');
    expect(output).not.toContain('SENTINEL');
    expect(printedEvents(output)).toMatchObject([
      { level: 'fatal', tags: { service: 'worker' } },
    ]);
  },
);
