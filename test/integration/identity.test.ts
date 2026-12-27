import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { sql } from 'drizzle-orm';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(async () => {
  await local?.close();
});

async function request(
  key: string,
  path: string,
  body?: Record<string, unknown>,
  method = body ? 'POST' : 'GET',
  headers: Record<string, string> = {},
) {
  return local.app.inject({
    method: method as 'GET' | 'PATCH' | 'POST' | 'DELETE',
    url: '/v1/' + path,
    headers: { authorization: 'Bearer ' + key, ...headers },
    payload: body,
  });
}
async function create(
  key: string,
  path: string,
  body: Record<string, unknown>,
) {
  const r = await request(key, path, body);
  expect(r.statusCode).toBe(201);
  return r.json<{ id: string; secret: string; version: number }>();
}
async function reader(admin: string) {
  const agent = await create(admin, 'agents', { name: 'a' });
  const key = await create(admin, 'api-keys', {
    agentId: agent.id,
    name: 'First',
  });
  return { agentId: agent.id, key: key.secret, id: key.id };
}
async function connection(key: string) {
  const client = new Client(
    { name: 'probe', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  return client;
}
it('creates one owner, two administrative credentials, scoped brands and optimistic versions', async () => {
  const owner = await local.bootstrap('Davion Software');
  await expect(local.bootstrap('duplicate')).rejects.toThrow('owner_conflict');
  const key = owner.test.secret;
  for (const environment of ['test', 'live'] as const) {
    const result = await request(owner[environment].secret, 'me');
    expect(result.json()).toMatchObject({
      environment,
      agentId: null,
      workspaces: [
        {
          id: owner.workspaceId,
          ...(environment === 'live'
            ? { billing: { plan: 'Sandbox', accounts: { limit: 3 } } }
            : {}),
        },
      ],
    });
    if (environment === 'test')
      expect(result.body).not.toContain('subscriptionId');
    expect(result.body).not.toContain(owner[environment].secret);
  }
  const brand = await create(key, 'brands', { name: 'Mamiro' });
  expect(
    (await request(owner.live.secret, 'brands/' + brand.id)).statusCode,
  ).toBe(404);
  const path = 'brands/' + brand.id;
  expect((await request(key, path, { name: 'new' }, 'PATCH')).statusCode).toBe(
    428,
  );
  const rename = () =>
    request(key, path, { name: 'new' }, 'PATCH', { 'if-match': '"1"' });
  expect(
    (await Promise.all([rename(), rename()]))
      .map((r) => r.statusCode)
      .sort((a, b) => a - b),
  ).toEqual([200, 412]);
  const detail = await request(key, path);
  expect(detail.headers.etag).toBe('"2"');
  expect(detail.headers['cache-control']).toContain('no-transform');
  const other = await local.bootstrap('Other', 'other@example.test');
  expect((await request(other.test.secret, path)).statusCode).toBe(404);
  expect(
    (
      await request(key, 'brands', {
        name: 'Injected',
        workspaceId: other.workspaceId,
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await request(key, 'brands', { name: 'Injected' }, 'POST', {
        'x-workspace-id': other.workspaceId,
      })
    ).statusCode,
  ).toBe(404);
  const keys = await request(key, 'api-keys');
  expect(keys.body).not.toMatch(/secret|digest|pepper/i);
  const stored = await local.database.db.execute(
    sql`select row_to_json(k) as stored from api_keys k where id=${owner.test.id}`,
  );
  expect(JSON.stringify(stored.rows)).not.toContain(key);
  expect(
    (await request(key.replace('2p_test_', '2p_live_'), 'me')).statusCode,
  ).toBe(401);
});

it('revokes Davion alone on the same MCP connection while preserving Personal', async () => {
  const d = await local.bootstrap('Davion Software', 'two@example.test');
  const p = await local.bootstrap('Personal', 'two@example.test', true);
  expect(d.subscriptionId).toBe(p.subscriptionId);
  const { key, agentId } = await reader(d.test.secret);
  expect((await request(key, 'me')).json()).toMatchObject({ workspaces: [] });
  expect((await request(key, 'brands')).statusCode).toBe(403);
  expect(
    (await request(key, 'api-keys', { name: 'Escalate' })).statusCode,
  ).toBe(403);
  const permission = { agentId, action: 'brands:read', allBrands: true };
  const grant = await create(d.test.secret, 'grants', permission);
  await create(p.test.secret, 'grants', permission);
  await create(d.test.secret, 'brands', { name: 'Mamiro' });
  await create(p.test.secret, 'brands', { name: 'davosdo.dev' });
  const client = await connection(key);
  try {
    const list = async () =>
      (await client.callTool({ name: 'list_brands', arguments: {} }))
        .structuredContent;
    const before = await request(key, 'brands');
    expect(before.json().data).toHaveLength(2);
    expect(await list()).toEqual(before.json());
    expect((await request(key, 'me')).body).not.toContain('billing');
    expect(
      (await request(d.test.secret, 'grants/' + grant.id, undefined, 'DELETE'))
        .statusCode,
    ).toBe(200);
    expect(await list()).toMatchObject({ data: [{ name: 'davosdo.dev' }] });
    expect(
      (
        await request(key, 'brands', undefined, 'GET', {
          'x-workspace-id': d.workspaceId,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await client.callTool({ name: 'whoami', arguments: {} }))
        .structuredContent,
    ).toEqual((await request(key, 'me')).json());
  } finally {
    await client.close();
  }
});

it('requires a live parent grant with the same brand, action and agency', async () => {
  const a = await local.bootstrap('Agency', 'agency@example.test');
  const b = await local.bootstrap('Client', 'client@example.test');
  const brand = await create(b.test.secret, 'brands', { name: 'Owned' });
  const { key, agentId } = await reader(a.test.secret);
  const parent = await create(b.test.secret, 'grants', {
    agencyWorkspaceId: a.workspaceId,
    brandId: brand.id,
    action: 'brands:read',
  });
  const assignment = {
    agentId,
    parentGrantId: parent.id,
    action: 'brands:read',
    brandId: brand.id,
  };
  for (const invalid of [
    { action: 'posts:write' },
    { autonomy: 'direct' },
    { brandId: randomUUID() },
  ]) {
    expect(
      (await request(a.test.secret, 'grants', { ...assignment, ...invalid }))
        .statusCode,
    ).toBe(403);
  }
  await create(a.test.secret, 'grants', assignment);
  expect((await request(key, 'brands')).json()).toMatchObject({
    data: [{ id: brand.id }],
  });
  await request(b.test.secret, 'grants/' + parent.id, undefined, 'DELETE');
  expect((await request(key, 'brands')).statusCode).toBe(403);
});

it('protects the last admin under concurrency and invalidates revoked, expired and disabled keys', async () => {
  const d = await local.bootstrap('Rotation', 'rotate@example.test');
  const first = d.test;
  const second = await create(first.secret, 'api-keys', { name: 'second' });
  const { key, agentId, id } = await reader(first.secret);
  const replacement = await create(first.secret, 'api-keys', {
    name: 'replacement',
    agentId,
  });
  await request(first.secret, 'api-keys/' + id, undefined, 'DELETE');
  expect((await request(key, 'me')).statusCode).toBe(401);
  expect((await request(replacement.secret, 'me')).statusCode).toBe(200);
  await request(
    first.secret,
    'agents/' + agentId,
    { status: 'disabled' },
    'PATCH',
  );
  expect((await request(replacement.secret, 'me')).statusCode).toBe(401);
  const expired = await reader(first.secret);
  await local.database.db.execute(
    sql`update api_keys set expires_at=now(),updated_at=now(),version=version+1 where id=${expired.id}`,
  );
  expect((await request(expired.key, 'me')).json()).toMatchObject({
    error: { code: 'api_key_expired' },
  });
  const results = await Promise.all(
    [first, second].map((k) =>
      request(k.secret, 'api-keys/' + k.id, undefined, 'DELETE'),
    ),
  );
  expect(results.map((r) => r.statusCode).sort((a, b) => a - b)).toEqual([
    200, 409,
  ]);
});

it('issues a demo once and restricts a second agent to one account', async () => {
  const d = await local.bootstrap('Invite', 'invitation@example.test');
  const input = {
    operation: 'invite',
    reference: randomUUID(),
    workspaceId: d.workspaceId,
  };
  const demo = await local.provisionInput(input);
  if (!('key' in demo)) throw new Error('Expected invitation');
  expect(await local.provisionInput(input)).toEqual({
    alreadyIssued: true,
    apiKeyId: demo.key.id,
  });
  const accounts = (
    await request(demo.key.secret, 'accounts?brandId=' + demo.brandId)
  ).json<{ data: { id: string }[] }>();
  expect(accounts.data).toHaveLength(3);
  for (const account of accounts.data)
    expect(account).toMatchObject({ accountType: 'personal' });
  expect((await request(d.live.secret, 'accounts')).json().data).toEqual([]);
  const accountId = accounts.data[0]?.id;
  const { agentId, key } = await reader(d.test.secret);
  for (const action of ['accounts:read', 'publish']) {
    await create(d.test.secret, 'grants', {
      action,
      accountId,
      brandId: demo.brandId,
      agentId,
      autonomy: 'direct',
    });
  }
  expect((await request(key, 'accounts')).json()).toMatchObject({
    data: [{ id: accountId }],
  });
  expect((await request(key, 'brands')).statusCode).toBe(403);
  expect(
    (
      await request(key, 'grants', {
        agentId,
        action: 'accounts:read',
        allBrands: true,
      })
    ).statusCode,
  ).toBe(403);
  const client = await connection(key);
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
      'list_accounts',
      'list_workspaces',
      'whoami',
      'list_networks',
      'get_connect_session',
      'withdraw_approval',
    ]);
  } finally {
    await client.close();
  }
});

it('provisions through the private CLI and never replays the invitation secret', async () => {
  function run(input: object, operatorUrl?: string) {
    return spawnSync(process.execPath, ['dist/entrypoints/operator.js'], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: {
        NODE_ENV: 'test',
        OPERATOR_DATABASE_URL: operatorUrl,
        DATABASE_URL: local.url,
        API_KEY_PEPPER: local.pepper,
      },
    });
  }
  const owner = {
    operation: 'bootstrap',
    workspaceName: 'CLI',
    email: 'cli@example.test',
  };
  expect(run(owner).status).toBe(1);
  const setup = run(owner, local.url);
  expect(setup.status).toBe(0);
  expect(setup.stderr).toBe('');
  const { workspaceId } = JSON.parse(setup.stdout) as { workspaceId: string };
  const invite = { operation: 'invite', workspaceId, reference: randomUUID() };
  const first = run(invite, local.url);
  expect(first.status).toBe(0);
  expect(first.stderr).toBe('');
  const { key } = JSON.parse(first.stdout) as {
    key: { secret: string; id: string };
  };
  expect((await request(key.secret, 'accounts')).statusCode).toBe(200);
  const repeat = run(invite, local.url);
  expect(repeat.status).toBe(0);
  expect(repeat.stderr).toBe('');
  expect(JSON.parse(repeat.stdout)).toEqual({
    alreadyIssued: true,
    apiKeyId: key.id,
  });
});

it('shares the commercial view only after an explicit live grant, including on an open MCP connection', async () => {
  const owner = await local.bootstrap('Commercial', 'commercial@example.test');
  const admin = owner.live.secret;
  const { agentId, key } = await reader(admin);
  await create(admin, 'grants', {
    agentId,
    allBrands: true,
    action: 'brands:read',
  });
  const client = await connection(key);
  try {
    const read = async () => {
      const rest = await request(key, 'me');
      const mcp = await client.callTool({ name: 'whoami', arguments: {} });
      expect(mcp.structuredContent).toEqual(rest.json());
      return rest.body;
    };
    expect(await read()).not.toContain('billing');
    const grant = await create(admin, 'grants', {
      agentId,
      allBrands: true,
      action: 'billing:read',
    });
    for (const name of [
      'Davion Software',
      'Mamiro',
      '2post',
      'Kaseis',
      'Gachia',
      'Futrob',
      'davosdo.dev',
    ])
      await create(admin, 'brands', { name });
    expect(JSON.parse(await read())).toMatchObject({
      workspaces: [
        {
          billing: {
            accounts: { limit: 3, available: 3 },
            publications: { available: 30 },
          },
        },
      ],
    });
    expect((await request(key, 'brands')).json().data).toHaveLength(7);
    await request(admin, 'grants/' + grant.id, undefined, 'DELETE');
    expect(await read()).not.toContain('billing');
  } finally {
    await client.close();
  }
});
