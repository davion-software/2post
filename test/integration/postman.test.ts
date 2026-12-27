import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { sql } from 'drizzle-orm';
import newman, { type NewmanRunSummary } from 'newman';
import { expect, it } from 'vite-plus/test';
import { z } from 'zod';
import { document } from '../../scripts/openapi.mjs';
import { pilot } from '../helpers/pilot.js';

type Local = Awaited<ReturnType<typeof pilot>>;
const collection = 'postman/2post.postman_collection.json';
const environment = 'postman/2post-test.postman_environment.json';
const folders = [
  '01 · Publicar desde el backend',
  '02 · Conectar un cliente SaaS',
  '03 · Confirmar la conexión SaaS',
] as const;
type Variables = Record<string, string>;

function run(folder: 0 | 1 | 2, variables: Variables) {
  return new Promise<NewmanRunSummary>((resolve, reject) => {
    newman.run(
      {
        collection,
        environment,
        folder: folders[folder],
        envVar: Object.entries(variables).map(([key, value]) => ({
          key,
          value,
        })),
        reporters: [],
        ignoreRedirects: true,
        insecureFileRead: false,
        timeout: 25000,
      },
      (err, summary) => (err ? reject(err) : resolve(summary)),
    );
  });
}

type Operation = {
  responses: Record<
    string,
    {
      content: { 'application/json': { schema: z.core.JSONSchema.JSONSchema } };
    }
  >;
};
const routes = Object.entries(document.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([verb, operation]) => ({
    verb: verb.toUpperCase(),
    pattern: new RegExp('^' + path.replace(/\{\w+\}/g, '[^/]+') + '$'),
    operation: operation as Operation,
  })),
);
function verify(result: NewmanRunSummary, statuses: number[]) {
  // Los informes completos incluyen cabeceras y enlaces de un solo uso.
  expect(
    result.run.failures.map((f) => [
      f.at,
      f.source?.name,
      f.error.name,
      f.error.test,
    ]),
  ).toEqual([]);
  expect(result.run.executions.map((e) => e.response?.code)).toEqual(statuses);
  expect(result.run.stats.assertions.total).toBe(statuses.length);
  for (const { request, response, item } of result.run.executions) {
    const route = routes.find(
      (r) => r.verb === request.method && r.pattern.test(request.url.getPath()),
    );
    const schema =
      route?.operation.responses[response.code]?.content['application/json']
        .schema;
    if (!schema) throw Error('Falta el contrato de ' + item.name);
    const parsed = z.fromJSONSchema(schema).safeParse(response.json());
    expect(
      parsed.error?.issues.map((i) => [i.path, i.code]),
      item.name,
    ).toBeUndefined();
  }
}

async function demo(local: Local) {
  const { workspaceId } = await local.bootstrap(
    'Demo',
    randomUUID() + '@example.test',
  );
  const d = await local.provisionInput({
    operation: 'invite',
    workspaceId,
    reference: randomUUID(),
    integration: true,
  });
  if (!('key' in d) || !d.integration) throw Error('Falta invitación');
  return {
    baseUrl: local.origin,
    apiKey: d.key.secret,
    integrationKey: d.integration.secret,
    workspaceId,
    brandId: d.brandId,
  };
}

async function authorize(local: Local, link: string) {
  // Solo el simulador local puede completar el consentimiento en este ensayo.
  const url = new URL(link);
  expect(url.origin).toBe('http://localhost:' + new URL(local.origin).port);
  const headers = { host: url.host, origin: url.origin };
  const screen = await local.app.inject({ url: url.pathname, headers });
  const cookie = String(screen.headers['set-cookie']).split(';')[0]!;
  const csrf = /csrf:'([a-f0-9]+)'/.exec(screen.body)![1]!;
  const consent = await local.app.inject({
    method: 'POST',
    url: url.pathname,
    headers: { ...headers, cookie },
    payload: { csrf, profile: 'first' },
  });
  const callback = new URL(consent.json().redirect);
  expect(callback.origin).toBe(url.origin);
  const result = await local.app.inject({
    url: callback.pathname + callback.search,
    headers: { host: url.host, cookie },
  });
  expect(result.statusCode).toBe(200);
}

it('Postman se importa sin datos y rechaza claves live antes de enviar', async () => {
  const template = JSON.parse(readFileSync(environment, 'utf8'));
  expect(template.values.every((v: { value: string }) => v.value === '')).toBe(
    true,
  );
  const serialized = readFileSync(collection, 'utf8');
  expect(
    /2p_(test|live)_[a-zA-Z0-9_-]{10,}|whsec_|\/connect\/[a-z0-9]{20,}/i.test(
      serialized,
    ),
  ).toBe(false);
  for (const folder of [0, 1, 2] as const) {
    const key = '2p_live_' + randomUUID();
    const rejected = await run(folder, {
      baseUrl: 'http://127.0.0.1:1',
      apiKey: key,
      integrationKey: key,
    });
    expect(rejected.run.stats.requests.total).toBe(0);
    expect(rejected.run.failures.length).toBeGreaterThan(0);
  }
}, 30000);

it('Postman se detiene si el servidor indica live aunque la clave parezca de prueba', async () => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        environment: 'live',
        workspaces: [
          {
            id: randomUUID(),
            permissions: [{ action: 'publish', brandId: randomUUID() }],
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw Error('Falta el puerto local');
    const runResult = await run(0, {
      baseUrl: 'http://127.0.0.1:' + address.port,
      apiKey: '2p_test_' + randomUUID(),
    });
    expect(calls).toEqual(['GET /v1/me']);
    expect(runResult.run.failures.length).toBeGreaterThan(0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30000);

it('Postman valida el contrato, recupera la intención, pagina y trata 412 y 429', async () => {
  const local = await pilot();
  try {
    const tenant = await demo(local);
    // El primer emisor pierde el comprobante tras la aceptación. Solo conserva
    // la intención y el contenido que usará el cliente al recuperar el envío.
    const intentId = randomUUID();
    const accepted = await local.app.inject({
      method: 'POST',
      url: '/v1/publish',
      headers: {
        authorization: 'Bearer ' + tenant.apiKey,
        'idempotency-key': intentId,
        'x-workspace-id': tenant.workspaceId,
      },
      payload: {
        brandId: tenant.brandId,
        content: { text: 'Mi primera publicación desde Postman' },
        targets: [{ network: 'bluesky' }],
      },
    });
    expect(accepted.statusCode).toBe(202);
    const result = await run(0, {
      intentId,
      baseUrl: local.origin,
      apiKey: tenant.apiKey,
    });
    verify(result, [200, 200, 200, 200, 202, 202, 200, 201, 200, 200, 412]);
    const detail = result.run.executions[8]!;
    expect(detail.request.headers.get('Accept-Encoding')).toBe('identity');
    expect(detail.response.headers.get('Cache-Control')).toContain(
      'no-transform',
    );
    expect(result.run.executions[9]!.request.headers.get('If-Match')).toBe(
      detail.response.headers.get('ETag'),
    );
    const publicationId =
      result.run.executions[4]!.response.json().publications[0].id;
    const rows = await local.database.db.execute(
      sql`select id from publications where workspace_id=${tenant.workspaceId}`,
    );
    expect(rows.rows).toEqual([{ id: publicationId }]);
    await local.database.db.execute(
      sql`update rate_limit_buckets set window_start=now()+interval '1 minute',used=300,version=version+1,updated_at=now() where bucket=${'test:workspace:' + tenant.workspaceId}`,
    );
    verify(await run(0, tenant), [429]);
  } finally {
    await local.close();
  }
}, 60000);

it('Postman separa el consentimiento y las sesiones de dos clientes', async () => {
  const local = await pilot();
  try {
    const a = await demo(local),
      b = await demo(local);
    const accounts = new Set<string>();
    for (const tenant of [a, b]) {
      const start = await run(1, tenant);
      verify(start, [200, 201]);
      const { connectUrl, id } = start.run.executions[1]!.response.json();
      const vars = {
        ...tenant,
        sessionId: start.environment.get('sessionId'),
        sessionWorkspaceId: start.environment.get('sessionWorkspaceId'),
        sessionBrandId: start.environment.get('sessionBrandId'),
      };
      expect(vars.sessionId).toBe(id);
      expect(
        JSON.stringify(start.environment.toJSON()).includes(connectUrl),
      ).toBe(false);
      const pending = await run(2, vars);
      expect(pending.run.stats.requests.total).toBe(2);
      expect(pending.run.executions[1]!.response.json().status).toBe('pending');
      expect(pending.run.failures.length).toBeGreaterThan(0);
      const other = await run(2, { ...vars, ...(tenant === a ? b : a) });
      expect(other.run.stats.requests.total).toBe(1);
      expect(other.run.failures.length).toBeGreaterThan(0);
      await authorize(local, connectUrl);
      const done = await run(2, vars);
      verify(done, [200, 200, 200]);
      accounts.add(done.run.executions[2]!.response.json().id);
    }
    expect(accounts.size).toBe(2);
  } finally {
    await local.close();
  }
}, 90000);
