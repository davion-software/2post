import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import timers from 'node:timers/promises';
import { TwoPost, TwoPostError } from '../../dist/sdk/index.js';

// El oráculo lee OpenAPI por separado. El cliente usa el routes.json empaquetado.
type Contract = {
  operationId: string;
  parameters: { name: string; required?: boolean }[];
  requestBody?: object;
};
const { paths } = JSON.parse(readFileSync('dist/openapi.json', 'utf8')) as {
  paths: Record<string, Record<string, Contract>>;
};
const origin = 'https://sdk.example.test';
const apiKey = '2p_test_' + 'a'.repeat(16);
const workspaceId = '10000000-0000-4000-8000-000000000001';
const key = 'k'.repeat(16);
const oneTime = new Set([
  'create_webhook',
  'rotate_webhook',
  'issueKey',
  'create_connect_link',
]);
const stops = ['ok', 'denied', 'tooLong', 'cancel', 'lost', 'limited'] as const;
type Outcome = (typeof stops)[number];

// Toda traza acaba al primer resultado definitivo o al agotar el presupuesto.
// Los únicos prefijos que pueden continuar son pérdida y 429 con espera breve.
function* traces(left: number, prefix: Outcome[] = []): Generator<Outcome[]> {
  for (const end of stops) {
    const next = [...prefix, end];
    if (left && ['lost', 'limited'].includes(end))
      yield* traces(left - 1, next);
    else yield next;
  }
}

const delays: number[] = [];
mock.method(timers, 'setTimeout', async (ms: number) => {
  delays.push(ms);
});
let cases = 0;
let operations = 0;
const statuses = {
  ok: 200,
  denied: 403,
  tooLong: 503,
  cancel: 0,
  lost: 0,
  limited: 429,
};

// El consumidor puede reutilizar su propio objeto tras iniciar request.
function sample(op: Contract) {
  if (op.operationId === 'upload_image') {
    const body = Uint8Array.of(1, 2, 255);
    return {
      body,
      contentType: 'image/png',
      mime: 'image/png',
      encoded: [1, 2, 255],
      mutate: () => body.fill(0),
    };
  }
  const body = op.requestBody ? { text: 'prueba' } : undefined;
  return {
    body,
    contentType: undefined,
    mime: body ? 'application/json' : null,
    encoded: JSON.stringify(body),
    mutate: () => {
      if (body) body.text = 'cambio';
    },
  };
}

function scenario(
  path: string,
  method: string,
  op: Contract,
  intent: string | undefined,
  signal: AbortSignal,
) {
  const labels = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  const { body, contentType, mime, encoded, mutate } = sample(op);
  const version = op.parameters.some((p) => p.name === 'If-Match')
    ? '"7"'
    : undefined;
  const input = {
    path: Object.fromEntries(labels.map((k) => [k, k + ' /?'])),
    workspaceId,
    idempotencyKey: intent,
    ifMatch: version,
    body,
    contentType,
    signal,
  };
  const url =
    origin +
    path.replace(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent(input.path[name]!),
    );
  const expected = {
    url,
    method,
    redirect: 'error',
    workspaceId,
    key: intent ?? null,
    version: version ?? null,
    authorization: 'Bearer ' + apiKey,
    body: encoded,
    mime,
  };
  return { input, expected, mutate };
}

function observe(target: Parameters<typeof fetch>[0], init: RequestInit) {
  const h = new Headers(init.headers);
  const bytes = init.body;
  return {
    url: target instanceof Request ? target.url : String(target),
    method: init.method,
    redirect: init.redirect,
    workspaceId: h.get('X-Workspace-Id'),
    key: h.get('Idempotency-Key'),
    authorization: h.get('Authorization'),
    version: h.get('If-Match'),
    body: bytes instanceof Uint8Array ? Array.from(bytes) : bytes,
    mime: h.get('Content-Type'),
  };
}

function assertOutcome(
  end: Outcome,
  result: unknown,
  signal: AbortSignal,
  label: string,
) {
  if (end === 'cancel') assert.equal(result, signal.reason, label);
  else if (end === 'ok') {
    assert.ok(!(result instanceof Error), label);
    assert.equal((result as { status: number }).status, 200, label);
  } else {
    assert.ok(result instanceof TwoPostError, label);
    assert.equal(result.status, statuses[end], label);
  }
}

async function check(
  path: string,
  method: string,
  op: Contract,
  intent: string | undefined,
  budget: number,
  trace: Outcome[],
) {
  const operation = op.operationId;
  const controller = new AbortController();
  const { input, expected, mutate } = scenario(
    path,
    method,
    op,
    intent,
    controller.signal,
  );
  const calls: unknown[] = [];
  delays.length = 0;
  const client = new TwoPost({
    origin,
    apiKey,
    maxRetries: budget,
    timeoutMs: 10000,
    fetch: async (target, init = {}) => {
      calls.push(observe(target, init));
      mutate();
      const event = trace[calls.length - 1];
      if (event === 'cancel') controller.abort();
      assert.ok(event, 'El SDK agotó la traza');
      if (!statuses[event]) throw Error('sin respuesta');
      return Response.json(
        { publications: [{ id: 'p' }] },
        {
          status: statuses[event],
          headers: { 'Retry-After': event === 'tooLong' ? '11' : '1' },
        },
      );
    },
  });
  // Se comprueba el transporte sin depender de los tipos de cada fixture HTTP.
  const request = client.request.bind(client) as (
    id: string,
    options: unknown,
  ) => Promise<{ status: number }>;
  const result = await request(operation, input).catch(
    (error: unknown) => error,
  );
  const label = [
    operation,
    intent ? 'con clave' : 'sin clave',
    budget,
    ...trace,
  ].join(' ');
  assert.equal(calls.length, trace.length, label);
  for (const call of calls) assert.deepEqual(call, expected, label);
  assert.deepEqual(
    delays,
    trace.slice(0, -1).map((e, i) => (e === 'limited' ? 1000 : 250 * 2 ** i)),
    label,
  );
  assertOutcome(trace.at(-1)!, result, controller.signal, label);
  cases++;
}

try {
  for (const [path, methods] of Object.entries(paths)) {
    if (!path.startsWith('/v1/')) continue;
    for (const [verb, op] of Object.entries(methods)) {
      operations++;
      const header = op.parameters.find((p) => p.name === 'Idempotency-Key');
      const intents = !header
        ? [undefined]
        : header.required
          ? [key]
          : [undefined, key];
      for (const intent of intents) {
        const repeatable =
          verb === 'get' || (intent && !oneTime.has(op.operationId));
        for (let budget = 0; budget <= 5; budget++) {
          for (const trace of traces(repeatable ? budget : 0))
            await check(path, verb.toUpperCase(), op, intent, budget, trace);
        }
      }
    }
  }
  assert.ok(operations > 0);
  console.log(`SDK verificado en ${operations} operaciones y ${cases} trazas`);
} finally {
  mock.restoreAll();
}

// Un segundo envío de escritura solo puede salir mientras el recibo está vigente.
// Variamos por separado el transporte inicial, Retry-After y el retraso al despertar.
const week = 7 * 86400;
const times = [0, 1, week / 2, week - 1, week, week + 1];
let seconds = 0;
let oversleep = 0;
let schedules = 0;
mock.method(Date, 'now', () => seconds * 1000);
mock.method(timers, 'setTimeout', async (ms: number) => {
  delays.push(ms);
  seconds += ms / 1000 + oversleep;
});

function expectedSchedule(
  write: boolean,
  transport: number,
  delay: number,
  late: number,
) {
  const deadline = write ? week : Infinity;
  const planned = transport + delay;
  if (planned >= deadline) return { delays: [], sent: [0], status: 503 };
  const wake = planned + late;
  const waits = [delay * 1000];
  if (wake >= deadline) return { delays: waits, sent: [0], status: 503 };
  return { delays: waits, sent: [0, wake], status: 200 };
}

async function checkSchedule(write: boolean, transport: number, delay: number) {
  seconds = 0;
  delays.length = 0;
  const sent: number[] = [];
  const client = new TwoPost({
    origin,
    apiKey,
    maxRetries: 1,
    timeoutMs: (week + 2) * 1000,
    fetch: async () => {
      sent.push(seconds);
      if (sent.length === 1) {
        seconds += transport;
        return new Response(null, {
          status: 503,
          headers: { 'Retry-After': String(delay) },
        });
      }
      return Response.json({ publications: [{ id: 'p' }] });
    },
  });
  const request = write
    ? client.request('publish', {
        workspaceId,
        idempotencyKey: key,
        body: {
          brandId: workspaceId,
          content: { text: 'Prueba' },
          targets: [{ network: 'bluesky' }],
        },
      })
    : client.request('getCurrentContext');
  const status = await request.then(
    (r) => r.status,
    (error: unknown) => {
      assert.ok(error instanceof TwoPostError);
      return error.status;
    },
  );
  const label = JSON.stringify({ write, transport, delay, oversleep });
  assert.deepEqual(
    { delays, sent, status },
    expectedSchedule(write, transport, delay, oversleep),
    label,
  );
  schedules++;
}
try {
  for (const write of [true, false])
    for (const transport of times)
      for (const delay of times)
        for (oversleep of [0, 1, week])
          await checkSchedule(write, transport, delay);
  console.log(`Caducidad verificada en ${schedules} combinaciones de tiempos`);
} finally {
  mock.restoreAll();
}
