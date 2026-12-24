import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { Execution, SimulatedGateway } from '../helpers/compiled.js';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(() => local?.close());

async function call(
  key: string,
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
  path: string,
  payload?: object,
  intent?: string,
) {
  const r = await local.app.inject({
    method,
    url: '/v1/' + path,
    headers: {
      authorization: 'Bearer ' + key,
      ...(intent ? { 'idempotency-key': intent } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  return { status: r.statusCode, body: r.body ? r.json() : undefined };
}
const code = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
async function create(key: string, path: string, body: object) {
  const r = await call(key, 'POST', path, body);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; secret: string };
}
type Page = { data: { id: string }[]; nextCursor: string | null };
async function walk(key: string, path: string, limit: number) {
  const ids: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const r = await call(
      key,
      'GET',
      `${path}${path.includes('?') ? '&' : '?'}limit=${limit}` +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const page = r.body as Page;
    ids.push(...page.data.map((item) => item.id));
    sizes.push(page.data.length);
    cursor = page.nextCursor;
  } while (cursor);
  return { ids, sizes };
}
async function connect(key: string) {
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  return client;
}

it('pagina las listas de administración y contexto sin repetir ni perder elementos', async () => {
  const email = randomUUID() + '@example.test';
  const owner = await local.bootstrap('Davion', email);
  const key = owner.test.secret;
  const brands: string[] = [];
  const agents: string[] = [];
  for (let i = 0; i < 5; i++) {
    brands.push((await create(key, 'brands', { name: 'Marca ' + i })).id);
    agents.push((await create(key, 'agents', { name: 'Agente ' + i })).id);
  }
  const [agentId, brandId] = [agents[0]!, brands[0]!];
  const grants: string[] = [];
  const accounts: string[] = [];
  const keys: string[] = [owner.test.id];
  for (const action of ['brands:read', 'accounts:read', 'posts:read'])
    grants.push((await create(key, 'grants', { agentId, brandId, action })).id);
  for (const network of ['x', 'bluesky', 'linkedin'])
    accounts.push(
      (
        await create(key, 'test/accounts', {
          brandId,
          network,
          behavior: 'success',
        })
      ).id,
    );
  for (let i = 0; i < 2; i++)
    keys.push((await create(key, 'api-keys', { name: 'k' + i, agentId })).id);
  // Los empates de fecha se resuelven por ID.
  await local.database.db.execute(
    sql`update agents set created_at='2026-01-01' where home_workspace_id=${owner.workspaceId}`,
  );
  const cases: [string, string[]][] = [
    ['brands', brands.toReversed()],
    ['agents', agents.toSorted().toReversed()],
    ['grants', grants.toReversed()],
    ['accounts', accounts.toReversed()],
    ['api-keys', keys.toReversed()],
  ];
  for (const [path, expected] of cases) {
    const { ids, sizes } = await walk(key, path, 2);
    expect(ids, path).toEqual(expected);
    expect(Math.max(...sizes), path).toBe(2);
    // Una página exacta no anuncia otra vacía.
    const exact = await call(
      key,
      'GET',
      path + '?limit=' + String(expected.length),
    );
    expect(exact.body.nextCursor, path).toBeNull();
    for (const bad of ['limit=0', 'limit=101', 'limit=x', 'otro=1'])
      expect((await call(key, 'GET', path + '?' + bad)).status, bad).toBe(422);
    for (const cursor of ['x', randomUUID() + '.falso'])
      expect(
        code(await call(key, 'GET', path + '?cursor=' + cursor)),
        path,
      ).toBe('invalid_cursor');
  }

  // Un agente con permiso en dos espacios los recorre también por MCP.
  const other = await local.bootstrap('Personal', email, true);
  await create(other.test.secret, 'grants', {
    agentId,
    allBrands: true,
    action: 'brands:read',
  });
  const foreign = await create(other.test.secret, 'brands', { name: 'Blog' });
  const { secret } = await create(key, 'api-keys', { name: 'lector', agentId });
  expect((await walk(secret, 'workspaces', 1)).ids).toEqual([
    other.workspaceId,
    owner.workspaceId,
  ]);
  const client = await connect(secret);
  try {
    const page = async (name: string, args: object) =>
      (await client.callTool({ name, arguments: { ...args } }))
        .structuredContent as Page & { error?: { code: string } };
    const first = await page('list_brands', { limit: 1 });
    expect(first.data.map((b) => b.id)).toEqual([foreign.id]);
    const next = await page('list_brands', {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(next.data.map((b) => b.id)).toEqual([brandId]);
    expect(next.nextCursor).toBeNull();
    // El mismo cursor vale por REST, pero no con otro filtro ni tras cambiar los permisos.
    const cursor = encodeURIComponent(first.nextCursor!);
    const replay = await call(secret, 'GET', 'brands?cursor=' + cursor);
    expect(replay.body.data).toHaveLength(1);
    const visible = await page('list_accounts', { limit: 1 });
    expect(
      (
        await page('list_accounts', {
          limit: 1,
          network: 'x',
          cursor: visible.nextCursor,
        })
      ).error?.code,
    ).toBe('invalid_cursor');
    await call(key, 'DELETE', 'grants/' + grants[2]!);
    expect(code(await call(secret, 'GET', 'brands?cursor=' + cursor))).toBe(
      'invalid_cursor',
    );
  } finally {
    await client.close();
  }
});

it('devuelve 20 elementos si no se indica un límite', async () => {
  const owner = await local.bootstrap('Lista', randomUUID() + '@example.test');
  await local.database.db.execute(
    sql`insert into brands(workspace_id,environment,name) select ${owner.workspaceId},'test','Marca '||n from generate_series(1,21) n`,
  );
  const first = await call(owner.test.secret, 'GET', 'brands');
  expect(first.body.data).toHaveLength(20);
  expect(first.body.nextCursor).toEqual(expect.any(String));
});

it('repetir un alta con la misma clave no crea otra marca, agente ni permiso', async () => {
  const owner = await local.bootstrap('Altas', randomUUID() + '@example.test');
  const key = owner.test.secret;
  const intent = randomUUID();
  const pair = await Promise.all([
    call(key, 'POST', 'brands', { name: 'Mamiro' }, intent),
    call(key, 'POST', 'brands', { name: 'Mamiro' }, intent),
  ]);
  expect(pair.map((r) => r.status)).toEqual([201, 201]);
  expect(pair[0]!.body).toEqual(pair[1]!.body);
  const brandId = pair[0]!.body.id as string;
  expect((await call(key, 'GET', 'brands')).body.data).toHaveLength(1);
  expect(
    code(await call(key, 'POST', 'brands', { name: 'Otra' }, intent)),
  ).toBe('idempotency_key_reused');
  expect(
    code(await call(key, 'POST', 'agents', { name: 'Mamiro' }, intent)),
  ).toBe('idempotency_key_reused');
  // Las operaciones de contenido comparten las claves del espacio.
  expect(
    code(
      await call(
        key,
        'POST',
        'posts',
        { brandId, content: { text: 'Hola' } },
        intent,
      ),
    ),
  ).toBe('idempotency_key_reused');
  expect(code(await call(key, 'POST', 'brands', { name: 'X' }, 'corta'))).toBe(
    'idempotency_key_invalid',
  );

  const agentIntent = randomUUID();
  const agent = await call(key, 'POST', 'agents', { name: 'a' }, agentIntent);
  const again = await call(key, 'POST', 'agents', { name: 'a' }, agentIntent);
  expect(again).toEqual(agent);
  const grant = {
    agentId: agent.body.id,
    brandId,
    action: 'posts:read',
    expiresAt: '2099-01-01T00:00:00Z',
  };
  const grantIntent = randomUUID();
  const given = await call(key, 'POST', 'grants', grant, grantIntent);
  expect(given.status, JSON.stringify(given.body)).toBe(201);
  expect(await call(key, 'POST', 'grants', grant, grantIntent)).toEqual(given);
  expect((await call(key, 'GET', 'grants')).body.data).toHaveLength(1);
  const { rows } = await local.database.db.execute(
    sql`select action,count(*)::int total from audit_events where workspace_id=${owner.workspaceId} and action in ('createBrand','createAgent','grant') group by action order by action`,
  );
  expect(rows).toEqual([
    { action: 'createAgent', total: 1 },
    { action: 'createBrand', total: 1 },
    { action: 'grant', total: 1 },
  ]);
  // Un fallo no consume la clave.
  const failed = randomUUID();
  const wrong = { ...grant, brandId: randomUUID() };
  expect((await call(key, 'POST', 'grants', wrong, failed)).status).toBe(404);
  expect((await call(key, 'POST', 'grants', grant, failed)).status).toBe(201);
  // El secreto de una clave nueva nunca queda guardado.
  const issued = await call(
    key,
    'POST',
    'api-keys',
    { name: 'k', agentId: agent.body.id },
    randomUUID(),
  );
  const stored = await local.database.db.execute(
    sql`select response_json from idempotency_records where workspace_id=${owner.workspaceId}`,
  );
  expect(JSON.stringify(stored.rows)).not.toContain(issued.body.secret);
});

it('explica el error de cada intento y si un resultado incierto se puede comprobar', async () => {
  const owner = await local.bootstrap('Envíos', randomUUID() + '@example.test');
  const invited = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in invited)) throw new Error('invitation');
  const { brandId } = invited;
  const key = invited.key.secret;
  const run = async (behavior: string) => {
    const account = await create(owner.test.secret, 'test/accounts', {
      brandId,
      network: 'bluesky',
      behavior,
    });
    const sent = await call(
      key,
      'POST',
      'publish',
      {
        brandId,
        content: { text: 'Hola' },
        targets: [{ accountId: account.id }],
      },
      randomUUID(),
    );
    const id = sent.body.publications[0].id as string;
    await new Execution(local.database, new SimulatedGateway(), {
      grace: 900,
      late: 60,
      perMinute: 600,
    }).run({
      id,
      workspaceId: owner.workspaceId,
      version: 1,
      environment: 'test',
    });
    return (await call(key, 'GET', 'publications/' + id)).body;
  };
  expect(await run('fail_permanent')).toMatchObject({
    status: 'failed',
    reconciliation: null,
    attempts: [
      {
        outcome: 'failed',
        error: {
          code: 'provider_rejected',
          message: 'La red rechazó la publicación.',
          attribution: 'provider',
          retryable: false,
          occurredAt: expect.any(String),
        },
      },
    ],
  });
  expect(await run('timeout_unknown')).toMatchObject({
    status: 'unknown',
    reconciliation: { status: 'unsupported' },
    attempts: [
      {
        outcome: 'unknown',
        error: { code: 'outcome_unknown', attribution: null, retryable: false },
      },
    ],
  });
  expect(await run('success')).toMatchObject({
    status: 'published',
    lastError: null,
    reconciliation: null,
    attempts: [{ outcome: 'published', error: null }],
  });

  const link = (accountType?: string) =>
    call(owner.test.secret, 'POST', 'accounts/connect', {
      brandId,
      network: 'linkedin',
      ...(accountType ? { accountType } : {}),
    });
  expect((await link('personal')).status).toBe(201);
  const company = await link('organization');
  expect(company.status).toBe(409);
  expect(code(company)).toBe('account_type_unavailable');
});
