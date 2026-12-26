import { inbox, verify } from '../../scripts/examples/receiver.mjs';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import sharp from 'sharp';
import { connections } from '../../scripts/examples/saas.mjs';
import { noisyPhoto, sourcePhoto } from '../helpers/photo.js';
import {
  createApiApplication,
  loadConfig,
  WebhookWorker,
  webhookTransport,
  collectImages,
  operateTransfer,
  operateErasure,
  recordCommercial,
  commercialCommand,
} from '../helpers/compiled.js';
import {
  createHash,
  createPublicKey,
  type JsonWebKey,
  randomBytes,
  randomUUID,
  verify as verifySignature,
} from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { sql } from 'drizzle-orm';
import { pilot } from '../helpers/pilot.js';
import {
  BlueskyClient,
  DIRECT_SDK,
  SocialClients,
  RequestNotSent,
  TokenStore,
  Execution,
  SimulatedGateway,
} from '../helpers/compiled.js';
let local: Awaited<ReturnType<typeof pilot>>;
const pilotOrigin = 'http://127.0.0.1:3456';
beforeAll(async () => {
  local = await pilot({
    origin: pilotOrigin,
    key: randomBytes(32).toString('hex'),
  });
});
afterAll(async () => {
  await local?.close();
});
const rest = (
  key: string,
  path: string,
  body?: object,
  method: 'POST' | 'DELETE' | 'GET' | 'PUT' = body ? 'POST' : 'GET',
) =>
  local.app.inject({
    method,
    url: '/v1/' + path,
    headers: {
      authorization: 'Bearer ' + key,
      ...(method === 'PUT' ? { 'if-none-match': '*' } : {}),
      ...(path === 'publish' ? { 'idempotency-key': randomUUID() } : {}),
    },
    payload: body,
  });
async function create(key: string, path: string, body: object) {
  const r = await rest(key, path, body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ id: string; secret: string }>();
}
async function fixture(env: 'test' | 'live' = 'test') {
  const owner = await local.bootstrap(
    'Davion Software',
    randomUUID() + '@example.test',
  );
  const key = owner[env].secret;
  const brand = await create(key, 'brands', { name: 'Mamiro <test>' });
  return { key, owner, brandId: brand.id };
}
async function link(key: string, brandId: string, reconnectAccountId?: string) {
  const r = await rest(key, 'accounts/connect', {
    brandId,
    network: 'bluesky',
    reconnectAccountId,
  });
  expect(r.statusCode, r.body).toBe(201);
  const { id, connectUrl } = r.json<{ id: string; connectUrl: string }>();
  return browserLink(key, id, connectUrl);
}
async function browserLink(key: string, id: string, connectUrl: string) {
  const url = new URL(connectUrl);
  const headers = { host: url.host, origin: url.origin };
  const open = () => local.app.inject({ url: url.pathname, headers });
  const screen = await open();
  expect(screen.statusCode, screen.body).toBe(200);
  expect(screen.body).toMatch(/Marca · (Mamiro &lt;test&gt;|Otra|Demo)/);
  const csrf = /csrf:'([a-f0-9]+)'/.exec(screen.body)![1]!;
  const cookie = String(screen.headers['set-cookie']).split(';')[0]!;
  const confirm = (profile = 'first', proof = csrf) =>
    local.app.inject({
      url: url.pathname,
      method: 'POST',
      headers: { ...headers, cookie },
      payload: { csrf: proof, profile },
    });
  const callback = (redirect: string, browser = cookie) => {
    const dest = new URL(redirect);
    return local.app.inject({
      url: dest.pathname + dest.search,
      headers: { host: url.host, cookie: browser },
    });
  };
  const status = () => rest(key, 'connect-sessions/' + id);
  return { id, url, open, confirm, callback, status, cookie };
}
async function finish(l: Awaited<ReturnType<typeof link>>, profile = 'first') {
  const r = await l.confirm(profile);
  expect(r.statusCode, r.body).toBe(200);
  const { redirect } = r.json<{ redirect: string }>();
  return l.callback(redirect);
}
it('dos GET no consumen la URL, un POST la gana y el callback solo sirve en el mismo navegador', async () => {
  const d = await fixture();
  const l = await link(d.key, d.brandId);
  expect((await l.open()).statusCode).toBe(200);
  expect((await l.confirm('first', '0'.repeat(64))).statusCode).toBe(400);
  const results = await Promise.all([l.confirm(), l.confirm()]);
  expect(results.map((r) => r.statusCode).sort((a, b) => a - b)).toEqual([
    200, 400,
  ]);
  const url = results
    .find((r) => r.statusCode === 200)!
    .json<{ redirect: string }>().redirect;
  expect((await l.callback(url, '')).statusCode).toBe(400);
  expect((await l.callback(url)).statusCode).toBe(200);
  expect((await l.callback(url)).statusCode).toBe(200);
  expect((await l.open()).statusCode).toBe(404);
  expect((await l.status()).json()).toMatchObject({
    status: 'completed',
    accountId: expect.any(String),
  });
  expect(
    (await rest(d.owner.live.secret, 'connect-sessions/' + l.id)).statusCode,
  ).toBe(404);
  expect(
    (
      await rest(
        d.key,
        'accounts?network=bluesky&status=active&accountType=personal',
      )
    ).json().data,
  ).toHaveLength(1);
});
it('caduca, rechaza otra identidad en la reconexión y mantiene los IDs aislados por espacio', async () => {
  const d = await fixture();
  const other = await fixture();
  const l = await link(d.key, d.brandId);
  await finish(l);
  const id = (await l.status()).json<{ accountId: string }>().accountId;
  const bad = await link(d.key, d.brandId, id);
  expect((await finish(bad, 'second')).statusCode).toBe(409);
  expect((await bad.status()).json()).toMatchObject({
    error: 'account_mismatch',
  });
  const b = await create(d.key, 'brands', { name: 'Otra' });
  const taken = await link(d.key, b.id);
  await finish(taken);
  expect((await taken.status()).json()).toMatchObject({
    error: 'account_unavailable',
  });
  const second = await link(other.key, other.brandId);
  await finish(second);
  expect((await second.status()).json().accountId).not.toBe(id);
  const stale = await link(d.key, d.brandId);
  const url = (await stale.confirm()).json<{ redirect: string }>().redirect;
  await local.database.db.execute(
    sql`update connect_sessions set expires_at=now()-interval '1 second',version=version+1,updated_at=now() where id=${stale.id}`,
  );
  expect((await stale.callback(url)).statusCode).toBe(400);
  expect((await stale.status()).json()).toMatchObject({ status: 'expired' });
  expect(
    (await rest(d.key, 'accounts/' + id, undefined, 'DELETE')).json(),
  ).toMatchObject({ status: 'disconnected' });
  expect((await rest(d.key, 'accounts/' + id)).json()).toMatchObject({
    status: 'disconnected',
    isDefault: false,
  });
  const again = await link(d.key, d.brandId, id);
  await finish(again);
  expect((await again.status()).json()).toMatchObject({ accountId: id });
});
const issuer = 'https://bsky.social',
  pds = 'https://test.host.bsky.network',
  did = 'did:plc:abcdefghijklmnopqrstuvwx';
const uri = 'at://' + did + '/app.bsky.feed.post/3nxyh34twkv2a';
function provider(app = local.app) {
  const calls = {
    state: '',
    clientId: '',
    redirectUri: '',
    parTimeouts: 0,
    nonceChallenges: 0,
    tokens: 0,
    creates: 0,
    uploads: [] as { mime: string | null; sha: string }[],
    alt: undefined as string | undefined,
    rejection: 0,
    retryAfter: '20',
    serverDate: '',
    imageScope: true,
    lose: false,
    rotateLost: false,
    cut: '' as '' | 'discovery' | 'token',
    moved: false,
    denied: false,
    paths: [] as string[],
    assertions: [] as string[],
  };
  function createRecord(text: string, response: (v: object) => Response) {
    calls.creates++;
    calls.alt = JSON.parse(text).record.embed?.images?.[0]?.alt;
    if (calls.rejection)
      return Response.json(
        { error: 'Rejected' },
        {
          status: calls.rejection,
          headers: {
            'DPoP-Nonce': 'nonce',
            'Retry-After': calls.retryAfter,
            ...(calls.serverDate ? { Date: calls.serverDate } : {}),
          },
        },
      );
    if (calls.denied)
      return Response.json(
        { error: 'InvalidToken' },
        { status: 401, headers: { 'DPoP-Nonce': 'nonce' } },
      );
    if (calls.lose) throw new Error('Lost after create');
    return response({
      uri,
      cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    });
  }
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const { pathname, origin } = new URL(req.url);
    calls.paths.push(pathname);
    const response = (v: object) =>
      Response.json(v, { headers: { 'DPoP-Nonce': 'nonce' } });
    if (calls.cut === 'discovery') throw new TypeError('Network cut');
    if (calls.cut === 'token' && pathname === '/oauth/token')
      throw new RequestNotSent('Connection failed');
    if (calls.moved && origin === 'https://plc.directory')
      return response({ id: 'did:plc:another', service: [] });
    const metadata = discovery(pathname, origin, response);
    if (metadata) return metadata;
    if (!req.headers.has('dpop')) throw new Error('Expected DPoP');
    if (req.url === pds + '/xrpc/com.atproto.repo.uploadBlob') {
      const bytes = Buffer.from(await req.arrayBuffer());
      const mime = req.headers.get('content-type');
      calls.uploads.push({
        mime,
        sha: createHash('sha256').update(bytes).digest('hex'),
      });
      return response({
        blob: {
          $type: 'blob',
          ref: {
            $link:
              'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
          },
          mimeType: mime,
          size: bytes.length,
        },
      });
    }
    const text = await req.text();
    const params = new URLSearchParams(text);
    const assertion = params.get('client_assertion');
    if (assertion) calls.assertions.push(assertion);
    if (pathname === '/oauth/par') {
      calls.clientId = params.get('client_id') ?? '';
      calls.redirectUri = params.get('redirect_uri') ?? '';
      if (calls.parTimeouts > 0) {
        calls.parTimeouts--;
        throw new DOMException('Timeout', 'AbortError');
      }
      return parReply(calls, params, response);
    }
    if (pathname === '/oauth/token') {
      return tokenReply(calls, params, response);
    }
    if (req.url === pds + '/xrpc/com.atproto.repo.createRecord') {
      return createRecord(text, response);
    }
    throw new Error('Unexpected origin');
  };
  const client = app.get(BlueskyClient);
  vi.spyOn(client, 'transport').mockImplementation(transport);
  return { calls, client };
}
async function live() {
  const d = await fixture('live');
  const { client, calls } = provider();
  const l = await link(d.key, d.brandId);
  const r = await l.confirm();
  expect(r.statusCode, JSON.stringify(calls.paths)).toBe(200);
  const callback =
    pilotOrigin +
    '/connect/callback?code=sample&iss=' +
    encodeURIComponent(issuer) +
    '&state=' +
    calls.state;
  const result = await l.callback(callback);
  const status = await l.status();
  expect(result.statusCode, status.body + JSON.stringify(calls.paths)).toBe(
    200,
  );
  expect((await l.callback(callback)).statusCode).toBe(200);
  expect(calls.tokens).toBe(1);
  const { accountId } = status.json<{ accountId: string }>();
  const scope = {
    brandId: d.brandId,
    workspaceId: d.owner.workspaceId,
    environment: 'live' as const,
  };
  return { ...d, scope, accountId, calls, client };
}
it('cifra el grant, serializa dos renovaciones y descarta una respuesta perdida sin reutilizar el token', async () => {
  const { scope, key, accountId, calls, client } = await live();
  const store = new TokenStore(local.database, new SocialClients([client]));
  const deadline = async () =>
    (await rest(key, 'accounts/' + accountId)).json().accessExpiresAt as string;
  const before = await deadline();
  // Sin clave propia, la sesión completa dura dos semanas aunque se renueven los tokens.
  expect(
    Math.abs(Date.parse(before) - Date.now() - 14 * 86400000),
  ).toBeLessThan(300000);
  const [one, two] = await Promise.all([
    store.get(scope, accountId),
    store.get(scope, accountId),
  ]);
  expect(one.id).toBe(two.id);
  expect(calls.tokens).toBe(2);
  const db = local.database.db;
  const row = (
    await db.execute<{ sealed_session: string }>(
      sql`select sealed_session from social_credentials where social_account_id=${accountId}`,
    )
  ).rows[0]!;
  expect(row.sealed_session).not.toContain('demo-');
  expect(() => client.open(row.sealed_session, 'different-account')).toThrow();
  const renewed = await Promise.all([
    store.get(scope, accountId, one),
    store.get(scope, accountId, two),
  ]);
  expect(renewed.map((ticket) => ticket.version)).toEqual([
    one.version + 2,
    one.version + 2,
  ]);
  expect((await store.get(scope, accountId, one)).version).toBe(
    renewed[0].version,
  );
  expect(calls.tokens).toBe(3);
  expect(await deadline()).toBe(before);
  calls.rotateLost = true;
  await expect(store.get(scope, accountId, renewed[0])).rejects.toThrow();
  await expect(store.get(scope, accountId)).rejects.toThrow();
  await expect(store.get(scope, accountId)).rejects.toThrow();
  expect(calls.tokens).toBe(4);
  expect((await rest(key, 'accounts/' + accountId)).json()).toMatchObject({
    status: 'reconnect_required',
  });
});
async function publisher(admin: string, brandId: string) {
  const { id: agentId } = await create(admin, 'agents', { name: 'publisher' });
  const { secret } = await create(admin, 'api-keys', {
    agentId,
    name: 'pilot',
  });
  for (const action of [
    'accounts:read',
    'posts:write',
    'publications:read',
    'publish',
    'schedule',
  ])
    await create(admin, 'grants', {
      brandId,
      agentId,
      action,
      autonomy: 'direct',
    });
  const rule = await rest(
    admin,
    'brands/' + brandId + '/autonomy/' + agentId,
    { default: 'direct' },
    'PUT',
  );
  expect(rule.statusCode, rule.body).toBeLessThan(300);
  return secret;
}
it('aplica cuota por destino, confirma el URI y conserva unknown sin reenvío ni simulador', async () => {
  const { scope, key, accountId, calls, client, brandId } = await live();
  const agent = await publisher(key, brandId);
  const gateway = new SimulatedGateway();
  const fake = vi.spyOn(gateway, 'create');
  const worker = new Execution(
    local.database,
    gateway,
    { grace: 900, late: 60, perMinute: 600 },
    new SocialClients([client]),
  );
  const usage = async () =>
    (
      await local.database.db.execute(
        sql`select used,reserved,active_accounts from subscription_allocations where workspace_id=${scope.workspaceId}`,
      )
    ).rows[0];
  async function run() {
    const r = await rest(agent, 'publish', {
      brandId,
      content: { text: 'Café' },
      targets: [{ accountId }],
    });
    expect(r.statusCode, r.body).toBe(202);
    const [{ id }] = r.json<{ publications: [{ id: string }] }>().publications;
    const job = { ...scope, id, version: 1 };
    await worker.run({ ...job, environment: 'test' });
    await Promise.all([worker.run(job), worker.run(job)]);
    return (await rest(key, 'publications/' + id)).json();
  }
  expect(await run(), JSON.stringify(calls.paths)).toMatchObject({
    status: 'published',
    externalId: uri,
    externalUrl: 'https://bsky.app/profile/' + did + '/post/3nxyh34twkv2a',
  });
  expect(await usage()).toMatchObject({
    used: 1,
    reserved: 0,
    active_accounts: 1,
  });
  calls.lose = true;
  expect(await run()).toMatchObject({ status: 'unknown' });
  expect(calls.creates).toBe(2);
  calls.lose = false;
  calls.denied = true;
  expect(await run()).toMatchObject({ status: 'failed' });
  expect((await rest(key, 'accounts/' + accountId)).json()).toMatchObject({
    status: 'reconnect_required',
  });
  expect(fake).not.toHaveBeenCalled();
  expect(await usage()).toMatchObject({ used: 1, reserved: 1 });
  await rest(key, 'accounts/' + accountId, undefined, 'DELETE');
  expect(await usage()).toMatchObject({
    used: 1,
    reserved: 1,
    active_accounts: 0,
  });
});
async function mcp(key: string) {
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
it('conecta por MCP, programa por MCP y desconecta por REST sin afectar la misma identidad de otro espacio', async () => {
  const first = await live();
  const d = await fixture('live');
  const { calls } = provider();
  const admin = await mcp(d.key);
  try {
    const initial = await admin.callTool({
      name: 'list_events',
      arguments: { brandId: d.brandId },
    });
    expect(initial.structuredContent).toMatchObject({
      data: [],
      checkpoint: expect.any(String),
    });
    const result = await admin.callTool({
      name: 'create_connect_link',
      arguments: { brandId: d.brandId, network: 'bluesky' },
    });
    expect(result.isError).not.toBe(true);
    const { id, connectUrl } = result.structuredContent as {
      id: string;
      connectUrl: string;
    };
    const l = await browserLink(d.key, id, connectUrl);
    expect((await l.confirm()).statusCode).toBe(200);
    const callback =
      pilotOrigin +
      '/connect/callback?code=sample&iss=' +
      encodeURIComponent(issuer) +
      '&state=' +
      calls.state;
    expect((await l.callback(callback)).statusCode).toBe(200);
    const status = await admin.callTool({
      name: 'get_connect_session',
      arguments: { sessionId: id },
    });
    const { accountId } = status.structuredContent as { accountId: string };
    expect(accountId).not.toBe(first.accountId);
    expect((await rest(first.key, 'accounts/' + accountId)).statusCode).toBe(
      404,
    );
    const agent = await mcp(await publisher(d.key, d.brandId));
    try {
      const submitted = await agent.callTool({
        name: 'publish',
        arguments: {
          brandId: d.brandId,
          idempotencyKey: randomUUID(),
          content: { text: 'Texto programado' },
          targets: [{ accountId }],
          scheduledAt: new Date(Date.now() + 3600000).toISOString(),
          timeZone: 'UTC',
        },
      });
      expect(submitted.isError, JSON.stringify(submitted.content)).not.toBe(
        true,
      );
      const { publications } = submitted.structuredContent as {
        publications: [{ id: string }];
      };
      const publicationId = publications[0].id;
      const feed = await agent.callTool({
        name: 'list_events',
        arguments: { brandId: d.brandId, type: 'publication.scheduled' },
      });
      const [event] = (feed.structuredContent as { data: { id: string }[] })
        .data;
      expect(event).toMatchObject({
        data: { object: { id: publicationId, status: 'scheduled' } },
      });
      const detail = await agent.callTool({
        name: 'get_event',
        arguments: { eventId: event!.id },
      });
      expect(detail.structuredContent).toEqual(
        (await rest(d.key, 'events/' + event!.id)).json(),
      );
      expect(detail.structuredContent).toEqual(event);
      expect(
        (
          await rest(d.key, 'accounts/' + accountId, undefined, 'DELETE')
        ).json(),
      ).toMatchObject({ cancelled: 1 });
      expect(
        (
          await agent.callTool({
            name: 'get_publication',
            arguments: { publicationId },
          })
        ).structuredContent,
      ).toMatchObject({
        status: 'cancelled',
        cancelReason: 'account_disconnected',
      });
      expect(
        (await rest(first.key, 'accounts/' + first.accountId)).json(),
      ).toMatchObject({ status: 'active' });
      expect(calls.creates).toBe(0);
    } finally {
      await agent.close();
    }
  } finally {
    await admin.close();
  }
});

function tokenReply(
  calls: {
    tokens: number;
    rotateLost: boolean;
    nonceChallenges: number;
    imageScope: boolean;
  },
  params: URLSearchParams,
  response: (value: object) => Response,
) {
  const refresh = params.get('grant_type') === 'refresh_token';
  if (refresh && calls.nonceChallenges > 0) {
    calls.nonceChallenges--;
    return Response.json(
      { error: 'use_dpop_nonce' },
      { status: 400, headers: { 'DPoP-Nonce': 'fresh-nonce' } },
    );
  }
  calls.tokens++;
  if (refresh && calls.rotateLost) throw new Error('Lost rotation');
  if (!refresh && !params.has('code_verifier'))
    throw new Error('Expected verifier');
  return response({
    access_token: 'demo-access-' + calls.tokens,
    refresh_token: 'demo-refresh-' + calls.tokens,
    scope:
      'atproto repo:app.bsky.feed.post?action=create' +
      (calls.imageScope ? ' blob:image/*' : ''),
    expires_in: refresh ? 3600 : 20,
    sub: did,
    token_type: 'DPoP',
  });
}

function parReply(
  calls: { state: string },
  params: URLSearchParams,
  response: (value: object) => Response,
) {
  calls.state = params.get('state')!;
  if (
    params.get('code_challenge_method') !== 'S256' ||
    !params.has('code_challenge')
  )
    throw new Error('Expected PKCE');
  return response({
    request_uri: 'urn:ietf:params:oauth:request_uri:demo',
    expires_in: 90,
  });
}
it('rechaza redes apagadas y vuelve a verificar la clave al recibir el consentimiento', async () => {
  const d = await fixture('live');
  expect(
    (
      await rest(d.key, 'accounts/connect', {
        brandId: d.brandId,
        network: 'x',
      })
    ).json(),
  ).toMatchObject({ error: { code: 'network_unavailable' } });
  const { calls } = provider();
  const temporary = await create(d.key, 'api-keys', { name: 'Temporal' });
  const pending = await link(temporary.secret, d.brandId);
  expect((await pending.confirm()).statusCode).toBe(200);
  expect(
    (await rest(d.key, 'api-keys/' + temporary.id, undefined, 'DELETE'))
      .statusCode,
  ).toBeLessThan(300);
  const callback =
    pilotOrigin +
    '/connect/callback?code=sample&iss=' +
    encodeURIComponent(issuer) +
    '&state=' +
    calls.state;
  expect((await pending.callback(callback)).statusCode).toBe(400);
  expect(calls.tokens).toBe(0);
  expect((await rest(d.key, 'accounts')).json().data).toEqual([]);
});
it('rechazar o fallar una reconexión conserva la cuenta y sus credenciales hasta el nuevo consentimiento', async () => {
  const { scope, brandId, key, accountId, client, calls } = await live();
  const store = new TokenStore(local.database, new SocialClients([client]));
  const initial = await store.get(scope, accountId);
  for (const [query, error] of [
    ['error=access_denied', 'consent_denied'],
    ['error=server_error', 'oauth_failed'],
    ['error=access_denied&code=unexpected', 'oauth_failed'],
  ] as const) {
    const session = await link(key, brandId, accountId);
    expect((await session.confirm()).statusCode).toBe(200);
    const url =
      pilotOrigin +
      '/connect/callback?state=' +
      calls.state +
      '&iss=' +
      encodeURIComponent(issuer) +
      '&' +
      query;
    expect((await session.callback(url)).statusCode).toBe(409);
    expect((await session.status()).json()).toMatchObject({
      status: 'failed',
      error,
    });
    expect((await session.callback(url)).statusCode).toBe(400);
    const remaining = await store.get(scope, accountId);
    expect(remaining.id).toBe(initial.id);
    expect(remaining.version).toBe(initial.version);
  }
  expect(calls.tokens).toBe(2);
  const accepted = await link(key, brandId, accountId);
  await accepted.confirm();
  const url =
    pilotOrigin +
    '/connect/callback?state=' +
    calls.state +
    '&code=valid&iss=' +
    encodeURIComponent(issuer);
  expect((await accepted.callback(url)).statusCode).toBe(200);
  expect((await accepted.status()).json()).toMatchObject({
    status: 'completed',
    accountId,
  });
  const current = await store.get(scope, accountId);
  expect(current.id).not.toBe(initial.id);
  const before = calls.tokens;
  expect(
    (
      await store.get(scope, accountId, {
        id: initial.id,
        version: current.version,
      })
    ).id,
  ).toBe(current.id);
  expect(calls.tokens).toBe(before);
  expect((await rest(key, 'accounts/' + accountId)).json()).toMatchObject({
    status: 'active',
    isDefault: true,
  });
});
it('tolera un timeout al preparar el consentimiento y limita el segundo intento al inicio de OAuth', async () => {
  const { key, brandId } = await fixture('live');
  const { calls } = provider();
  const parCount = () =>
    calls.paths.filter((path) => path === '/oauth/par').length;
  const first = await link(key, brandId);
  calls.parTimeouts = 1;
  expect((await first.confirm()).statusCode).toBe(200);
  expect(parCount()).toBe(2);
  expect((await first.confirm()).statusCode).toBe(400);
  const second = await link(key, brandId);
  calls.parTimeouts = 3;
  expect((await second.confirm()).statusCode).toBe(400);
  expect(parCount()).toBe(4);
  expect((await second.status()).json()).toMatchObject({
    status: 'failed',
    error: 'authorization_failed',
  });
  expect(calls.tokens).toBe(0);
  expect(calls.creates).toBe(0);
});

function discovery(
  pathname: string,
  origin: string,
  response: (v: object) => Response,
) {
  if (pathname === '/.well-known/oauth-protected-resource')
    return response({ resource: origin, authorization_servers: [issuer] });
  if (pathname === '/.well-known/oauth-authorization-server')
    return response({
      issuer,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      dpop_signing_alg_values_supported: ['ES256'],
      code_challenge_methods_supported: ['S256'],
      authorization_endpoint: issuer + '/oauth/authorize',
      token_endpoint: issuer + '/oauth/token',
      pushed_authorization_request_endpoint: issuer + '/oauth/par',
      require_pushed_authorization_requests: true,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      scopes_supported: ['atproto'],
    });
  if (origin === 'https://plc.directory')
    return response({
      id: did,
      service: [
        {
          id: '#atproto_pds',
          type: 'AtprotoPersonalDataServer',
          serviceEndpoint: pds,
        },
      ],
    });
}
it('el desafío DPoP de Bluesky permite una rotación y no autoriza otro canje al perder la respuesta', async () => {
  const { client, calls, accountId, scope } = await live();
  const store = new TokenStore(local.database, new SocialClients([client]));
  calls.nonceChallenges = 1;
  const tickets = await Promise.all([
    store.get(scope, accountId),
    store.get(scope, accountId),
  ]);
  expect(tickets[0].version).toBe(tickets[1].version);
  expect(calls.tokens).toBe(2);
  const tokenRequests = () =>
    calls.paths.filter((p) => p === '/oauth/token').length;
  expect(tokenRequests()).toBe(3);
  calls.rotateLost = true;
  await expect(store.get(scope, accountId, tickets[0])).rejects.toThrow();
  expect(tokenRequests()).toBe(4);
  expect(calls.creates).toBe(0);
});
function upload(
  key: string,
  brandId: string,
  payload: Buffer,
  type = 'image/jpeg',
  intent?: string,
) {
  return local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + brandId,
    headers: {
      authorization: 'Bearer ' + key,
      'content-type': type,
      ...(intent ? { 'idempotency-key': intent } : {}),
    },
    payload,
  });
}
async function photo(key: string, brandId: string, large = false) {
  const input = large ? await noisyPhoto(2100, 1500) : await sourcePhoto();
  const r = await upload(key, brandId, input);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{
    mediaId: string;
    bytes: number;
    sha256: string;
    reduced?: { bytes: number; sha256: string };
  }>();
}
it('prepara una sola vez la foto orientada, hereda imagen y alt por cuenta y publica los mismos bytes', async () => {
  const { key, accountId, brandId, scope, client, calls } = await live();
  const agent = await publisher(key, brandId);
  const image = await photo(agent, brandId);
  expect(image).toMatchObject({
    width: 130,
    height: 160,
    metadataStripped: true,
    saved: false,
    status: 'ready',
  });
  const { rows } = await local.database.db.execute<{ payload: Buffer }>(
    sql`select payload from media_assets where id=${image.mediaId}`,
  );
  const bytes = rows[0]!.payload;
  const info = await sharp(bytes).metadata();
  expect(info.orientation).toBeUndefined();
  expect(info.exif).toBeUndefined();
  const original = await sourcePhoto();
  expect(info.icc?.equals((await sharp(original).metadata()).icc!)).toBe(true);
  const rotated = await sharp(original)
    .rotate(90)
    .keepIccProfile()
    .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
    .toBuffer();
  expect(bytes.equals(rotated)).toBe(true);
  expect(info.xmp).toBeUndefined();
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(image.sha256);
  const content = {
    text: 'Tierra',
    media: [{ mediaId: image.mediaId, altText: 'El planeta' }],
  };
  const input = {
    brandId,
    content,
    targets: [{ accountId, content: { text: 'Planeta' } }],
  };
  const report = await rest(agent, 'publish/validate', input);
  expect(report.json()).toMatchObject({
    targets: [
      {
        content: { ...content, text: 'Planeta' },
        image: { sha256: image.sha256 },
      },
    ],
  });
  const none = await rest(agent, 'publish/validate', {
    brandId,
    content,
    targets: [{ accountId, content: { media: [] } }],
  });
  expect(none.json().targets[0].image).toBeUndefined();
  const accepted = await rest(agent, 'publish', input);
  expect(accepted.statusCode, accepted.body).toBe(202);
  expect(calls.uploads).toHaveLength(0);
  const job = {
    ...scope,
    id: accepted.json().publications[0].id as string,
    version: 1,
  };
  const worker = new Execution(
    local.database,
    new SimulatedGateway(),
    { grace: 900, late: 60, perMinute: 600 },
    new SocialClients([client]),
  );
  await Promise.all([worker.run(job), worker.run(job)]);
  expect(calls.uploads).toEqual([{ mime: 'image/jpeg', sha: image.sha256 }]);
  expect(calls.alt).toBe('El planeta');
  expect(calls.creates).toBe(1);
  expect((await rest(key, 'publications/' + job.id)).json()).toMatchObject({
    status: 'published',
    externalId: uri,
  });
});
it('rechaza MIME falso, corrupción, exceso y referencias fuera de marca o entorno', async () => {
  const { key, owner, brandId } = await fixture();
  const original = await sourcePhoto();
  for (const r of [
    await upload(key, brandId, original, 'image/png'),
    await upload(key, brandId, original.subarray(0, 100)),
    await upload(key, brandId, Buffer.from('<svg/>'), 'image/svg+xml'),
  ])
    expect(r.statusCode, r.body).toBeGreaterThanOrEqual(400);
  expect((await upload(key, brandId, Buffer.alloc(5242881))).statusCode).toBe(
    413,
  );
  const huge = await sharp({
    create: { width: 5001, height: 5000, channels: 3, background: '#000' },
  })
    .jpeg()
    .toBuffer();
  const refused = await upload(key, brandId, huge);
  expect(refused.statusCode).toBe(413);
  expect(refused.json().error).toMatchObject({
    code: 'media_too_large',
    retryable: false,
    details: { pixels: 25005000, limit: 25000000 },
  });
  const { mediaId } = await photo(key, brandId);
  expect((await rest(owner.live.secret, 'media/' + mediaId)).statusCode).toBe(
    404,
  );
  const other = await create(key, 'brands', { name: 'Otra' });
  const foreign = await rest(key, 'posts', {
    brandId: other.id,
    content: { text: 'Hola', media: [{ mediaId }] },
  });
  expect(foreign.statusCode, foreign.body).toBe(422);
  const outside = await fixture();
  expect((await rest(outside.key, 'media/' + mediaId)).statusCode).toBe(404);
});
it('admite multipart PNG y WebP por MCP y devuelve metadatos sin el fichero privado', async () => {
  const { key, brandId } = await fixture();
  const form = new FormData();
  const png = await sharp(await sourcePhoto())
    .png()
    .toBuffer();
  form.set(
    'file',
    new Blob([new Uint8Array(png)], { type: 'image/png' }),
    'foto.png',
  );
  form.set('altText', 'Esfera');
  const req = new Request('http://localhost/', { method: 'POST', body: form });
  const idempotencyKey = randomUUID();
  const res = await upload(
    key,
    brandId,
    Buffer.from(await req.arrayBuffer()),
    req.headers.get('content-type')!,
    idempotencyKey,
  );
  expect(res.statusCode, res.body).toBe(201);
  expect(res.json()).toMatchObject({
    altText: 'Esfera',
    mimeType: 'image/png',
  });
  const client = await mcp(key);
  try {
    const result = await client.callTool({
      name: 'get_media',
      arguments: { mediaId: res.json().mediaId },
    });
    expect(result.structuredContent).toEqual(res.json());
    const replay = await client.callTool({
      name: 'upload_image',
      arguments: {
        brandId,
        mimeType: 'image/png',
        dataBase64: png.toString('base64'),
        altText: 'Esfera',
        idempotencyKey,
      },
    });
    expect(replay.structuredContent).toEqual(res.json());
    const webp = await sharp(await sourcePhoto())
      .webp({ lossless: true })
      .toBuffer();
    const added = await client.callTool({
      name: 'upload_image',
      arguments: {
        brandId,
        mimeType: 'image/webp',
        dataBase64: webp.toString('base64'),
      },
    });
    expect(added.structuredContent).toMatchObject({
      mimeType: 'image/webp',
      status: 'ready',
    });
    expect(added.structuredContent).not.toHaveProperty('payload');
  } finally {
    await client.close();
  }
});
const day = 86400000;
const collect = (days: number) =>
  local.database.db.transaction((tx) =>
    collectImages(tx, 'live', new Date(Date.now() + days * day)),
  );
it('compiten dos cargas por la última plaza y una limpieza interrumpida recupera solo una vez los bytes', async () => {
  const { key, brandId, owner } = await fixture('live');
  const db = local.database.db;
  const sample = await sourcePhoto();
  const testBrand = await create(owner.test.secret, 'brands', {
    name: 'Piloto',
  });
  const { bytes } = await photo(owner.test.secret, testBrand.id);
  const usage = async () =>
    (
      await db.execute(
        sql`select occupied_bytes::int as occupied,reserved_bytes::int as reserved from subscription_allocations where workspace_id=${owner.workspaceId}`,
      )
    ).rows[0];
  expect(await usage()).toEqual({ occupied: 0, reserved: 0 });
  await db.execute(
    sql`update subscription_allocations set storage_bytes=${bytes},version=version+1,updated_at=now() where workspace_id=${owner.workspaceId}`,
  );
  const results = await Promise.all([
    upload(key, brandId, sample),
    upload(key, brandId, sample),
  ]);
  expect(results.map((r) => r.statusCode).sort((a, b) => a - b)).toEqual([
    201, 409,
  ]);
  expect(await usage()).toEqual({ occupied: bytes, reserved: 0 });
  const id = results.find((r) => r.statusCode === 201)!.json()
    .mediaId as string;
  await collect(6);
  expect((await rest(key, 'media/' + id)).statusCode).toBe(200);
  await expect(
    db.transaction(async (tx) => {
      await collectImages(tx, 'live', new Date(Date.now() + 8 * day));
      throw new Error('interrumpida');
    }),
  ).rejects.toThrow('interrumpida');
  expect(await usage()).toEqual({ occupied: bytes, reserved: 0 });
  await Promise.all([collect(8), collect(8)]);
  expect(await usage()).toEqual({ occupied: 0, reserved: 0 });
  expect((await rest(key, 'media/' + id)).statusCode).toBe(404);
  await db.execute(
    sql`insert into media_assets(workspace_id,environment,brand_id,status,mime_type,bytes,width,height,sha256,expires_at) values (${owner.workspaceId},'live',${brandId},'reserved','image/jpeg',10,1,1,repeat('0',64),now()+interval '24 hours')`,
  );
  await db.execute(
    sql`update subscription_allocations set reserved_bytes=10,version=version+1,updated_at=now() where workspace_id=${owner.workspaceId}`,
  );
  await collect(0.99);
  expect(await usage()).toEqual({ occupied: 0, reserved: 10 });
  await collect(1.01);
  expect(await usage()).toEqual({ occupied: 0, reserved: 0 });
});
it.each(['published', 'unknown', 'scheduled'])(
  'conserva una revisión %s aunque el borrador ya no use la foto',
  async (status) => {
    const { key, accountId, brandId, scope, client, calls } = await live();
    const agent = await publisher(key, brandId);
    const { mediaId } = await photo(key, brandId);
    const scheduledAt =
      status === 'scheduled'
        ? new Date(Date.now() + 120 * day).toISOString()
        : undefined;
    const result = await rest(agent, 'publish', {
      brandId,
      content: { text: 'Foto', media: [{ mediaId }] },
      targets: [{ accountId }],
      ...(scheduledAt ? { scheduledAt, timeZone: 'UTC' } : {}),
    });
    expect(result.statusCode, result.body).toBe(202);
    const { postId, publications } = result.json<{
      postId: string;
      publications: [{ id: string }];
    }>();
    const r = await local.app.inject({
      url: '/v1/posts/' + postId,
      method: 'PATCH',
      headers: { authorization: 'Bearer ' + agent, 'if-match': '"1"' },
      payload: { content: { text: 'Ahora sin imagen', media: [] } },
    });
    expect(r.statusCode, r.body).toBe(200);
    calls.lose = status === 'unknown';
    const worker = new Execution(
      local.database,
      new SimulatedGateway(),
      { grace: 900, late: 60, perMinute: 600 },
      new SocialClients([client]),
    );
    if (!scheduledAt)
      await worker.run({ ...scope, id: publications[0].id, version: 1 });
    expect(
      (await rest(key, 'publications/' + publications[0].id)).json().status,
    ).toBe(status);
    await collect(89);
    expect((await rest(key, 'media/' + mediaId)).statusCode).toBe(200);
    await collect(91);
    expect((await rest(key, 'media/' + mediaId)).statusCode).toBe(
      status === 'published' ? 404 : 200,
    );
  },
);
it.each([
  [400, 'failed'],
  [429, 'retry_scheduled'],
] as const)(
  'clasifica HTTP %i después del upload sin repetir la creación',
  async (code, status) => {
    const { key, accountId, brandId, scope, client, calls } = await live();
    const agent = await publisher(key, brandId);
    const { mediaId } = await photo(key, brandId);
    const r = await rest(agent, 'publish', {
      brandId,
      content: { text: 'Foto', media: [{ mediaId }] },
      targets: [{ accountId }],
    });
    expect(r.statusCode, r.body).toBe(202);
    const id = r.json().publications[0].id as string;
    calls.rejection = code;
    const worker = new Execution(
      local.database,
      new SimulatedGateway(),
      { grace: 900, late: 60, perMinute: 600 },
      new SocialClients([client]),
    );
    await worker.run({ ...scope, id, version: 1 });
    expect((await rest(key, 'publications/' + id)).json().status).toBe(status);
    expect(calls.creates).toBe(1);
  },
);
it('una referencia concurrente impide borrar el archivo y reutilizarlo no multiplica la ocupación', async () => {
  const { key, brandId, owner } = await fixture('live');
  const { mediaId, bytes } = await photo(key, brandId);
  const db = local.database.db;
  const refs = { brandId, content: { text: 'Foto', media: [{ mediaId }] } };
  const first = await create(key, 'posts', refs);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from media_assets where id=${mediaId} for share`,
    );
    await collect(10);
    expect((await rest(key, 'media/' + mediaId)).statusCode).toBe(200);
  });
  await create(key, 'posts', refs);
  await collect(11);
  const info = await rest(key, 'media/' + mediaId);
  expect(info.json()).toMatchObject({
    expiresAt: null,
    retentionReasons: ['post'],
  });
  const usage = await db.execute(
    sql`select occupied_bytes::int as occupied from subscription_allocations where workspace_id=${owner.workspaceId}`,
  );
  expect(usage.rows[0]).toEqual({ occupied: bytes });
  expect((await rest(key, 'posts/' + first.id)).statusCode).toBe(200);
});
it('MCP aplica 2 MiB al archivo decodificado y REST acepta 5 MiB', async () => {
  const { brandId, key } = await fixture();
  const client = await mcp(key);
  const photo = await sourcePhoto();
  function exact(length: number) {
    const chunks = [photo.subarray(0, 2)];
    let rest = length - photo.length;
    while (rest > 0) {
      const n = Math.min(64000, rest);
      const part = Buffer.alloc(n, 65);
      part.writeUInt16BE(0xfffe);
      part.writeUInt16BE(n - 2, 2);
      chunks.push(part);
      rest -= n;
    }
    return Buffer.concat([...chunks, photo.subarray(2)]);
  }
  try {
    const send = (size: number) =>
      client.callTool({
        name: 'upload_image',
        arguments: {
          brandId,
          mimeType: 'image/jpeg',
          dataBase64: exact(size).toString('base64'),
        },
      });
    const response = await send(2097152);
    expect(response.structuredContent).toMatchObject({ status: 'ready' });
    const large = await send(2097153);
    expect(large.isError).toBe(true);
    const binary = await upload(key, brandId, exact(5242880));
    expect(binary.statusCode, binary.body).toBe(201);
    expect(response.structuredContent).toMatchObject({
      sha256: binary.json().sha256,
    });
  } finally {
    await client.close();
  }
});
it('REST y MCP comparten el catálogo y avisan de la foto reducida para Bluesky', async () => {
  const { brandId, key, accountId, calls } = await live();
  const agent = await publisher(key, brandId);
  const client = await mcp(agent);
  try {
    const catalog = (await rest(agent, 'networks')).json();
    expect(
      (await client.callTool({ name: 'list_networks', arguments: {} }))
        .structuredContent,
    ).toEqual(catalog);
    expect(catalog.data).toContainEqual(
      expect.objectContaining({
        network: 'bluesky',
        availability: 'available',
        verifiedAt: expect.any(String),
        media: expect.objectContaining({ maxImages: 1, maxBytes: 2000000 }),
      }),
    );
    const png = await sharp(randomBytes(900 * 900 * 3), {
      raw: { width: 900, height: 900, channels: 3 },
    })
      .png()
      .toBuffer();
    const asset = await upload(agent, brandId, png, 'image/png');
    expect(asset.statusCode, asset.body).toBe(201);
    const { bytes, mediaId } = asset.json<{ bytes: number; mediaId: string }>();
    const payload = {
      brandId,
      content: { text: '', media: [{ mediaId }] },
      targets: [{ accountId }],
    };
    const adapted = await client.callTool({
      name: 'publish',
      arguments: { ...payload, idempotencyKey: randomUUID() },
    });
    expect(adapted.structuredContent).toMatchObject({
      publications: [{ status: 'queued' }],
    });
    await local.database.db.execute(
      sql`update media_assets set reduced_payload=null,reduced_bytes=null,reduced_width=null,reduced_height=null,reduced_sha256=null,updated_at=now(),version=version+1 where id=${mediaId}`,
    );
    const report = await rest(agent, 'publish/validate', payload);
    expect(report.json()).toMatchObject({
      decision: 'blocked',
      targets: [
        {
          errors: [
            { code: 'media_invalid_for_network', value: bytes, limit: 2000000 },
          ],
        },
      ],
    });
    expect((await rest(agent, 'publish', payload)).statusCode).toBe(422);
    expect(calls.uploads).toHaveLength(0);
  } finally {
    await client.close();
  }
});
it('un SaaS vincula dos clientes autenticados y rechaza intercambiar enlaces y cuentas', async () => {
  async function tenant() {
    const owner = await local.bootstrap(
      'Cliente',
      randomUUID() + '@example.test',
    );
    const invite = await local.provisionInput({
      operation: 'invite',
      workspaceId: owner.workspaceId,
      reference: randomUUID(),
      integration: true,
    });
    if (!('key' in invite) || !invite.integration)
      throw Error('missing invitation');
    return {
      workspaceId: owner.workspaceId,
      brandId: invite.brandId,
      integrationKey: invite.integration.secret,
      key: invite.key.secret,
    };
  }
  const first = await tenant(),
    second = await tenant();
  const app = connections(
    local.origin,
    new Map([
      ['one', first],
      ['two', second],
    ]),
  );
  const a = await app.start('one', 'bluesky'),
    b = await app.start('two', 'bluesky');
  await expect(app.finish('one', b.sessionId)).rejects.toThrow('cliente');
  expect(
    (await rest(second.integrationKey, 'connect-sessions/' + a.sessionId))
      .statusCode,
  ).toBe(404);
  const l1 = await browserLink(first.integrationKey, a.sessionId, a.connectUrl),
    l2 = await browserLink(second.integrationKey, b.sessionId, b.connectUrl);
  await finish(l1);
  await finish(l2);
  const id = await app.finish('one', a.sessionId);
  expect(await app.finish('two', b.sessionId)).not.toBe(id);
  expect((await rest(second.integrationKey, 'accounts/' + id)).statusCode).toBe(
    404,
  );
  expect(
    (
      await rest(first.key, 'accounts/connect', {
        brandId: first.brandId,
        network: 'bluesky',
      })
    ).statusCode,
  ).toBe(403);
  const stale = await app.start('one', 'bluesky');
  await local.database.db.execute(
    sql`update connect_sessions set expires_at=now()-interval '1 second',updated_at=now(),version=version+1 where id=${stale.sessionId}`,
  );
  await expect(app.finish('one', stale.sessionId)).rejects.toThrow('expired');
});
it('transfiere el almacenamiento tras reservarlo y conserva el consumo del origen con Bluesky simulado', async () => {
  const { scope, key, brandId, accountId, client, calls } = await live();
  const target = await fixture('live');
  const to = target.owner.workspaceId;
  const db = local.database.db;
  const agent = await publisher(key, brandId);
  const image = await photo(agent, brandId, true);
  const send = async () => {
    const r = await rest(agent, 'publish', {
      brandId,
      content: { text: 'Prueba', media: [{ mediaId: image.mediaId }] },
      targets: [{ accountId }],
    });
    expect(r.statusCode, r.body).toBe(202);
    return { ...scope, id: r.json().publications[0].id as string, version: 1 };
  };
  const worker = new Execution(
    local.database,
    new SimulatedGateway(),
    { grace: 900, late: 60, perMinute: 600 },
    new SocialClients([client]),
  );
  await worker.run(await send());
  const pending = await send();
  const usage = async (workspaceId: string) =>
    (
      await db.execute(
        sql`select used,reserved,active_accounts,occupied_bytes::int as occupied,reserved_bytes::int as held from subscription_allocations where workspace_id=${workspaceId}`,
      )
    ).rows[0];
  expect(await usage(scope.workspaceId)).toMatchObject({
    used: 1,
    reserved: 1,
    occupied: image.bytes,
  });
  const transferId = randomUUID();
  const r = await rest(key, 'brand-transfers', {
    operationId: transferId,
    brandId,
    destinationWorkspaceId: to,
  });
  expect(r.statusCode, r.body).toBe(201);
  const { digest } = r.json<{ digest: string }>();
  expect(
    (
      await rest(target.key, 'brand-transfers/' + transferId + '/accept', {
        digest,
      })
    ).json().status,
  ).toBe('accepted');
  const prepare = () =>
    operateTransfer(local.database, {
      operation: 'prepare_transfer',
      transferId,
      digest,
    });
  const capacity = (bytes: number) =>
    db.execute(
      sql`update subscription_allocations set storage_bytes=${bytes},version=version+1,updated_at=now() where workspace_id=${to}`,
    );
  await capacity(image.bytes - 1);
  await expect(prepare()).rejects.toMatchObject({
    code: 'storage_limit_exceeded',
    details: { deficitBytes: 1 },
  });
  expect(await usage(to)).toMatchObject({ held: 0, occupied: 0 });
  await capacity(image.bytes);
  await prepare();
  expect(await usage(to)).toMatchObject({ held: image.bytes, occupied: 0 });
  await operateTransfer(local.database, {
    operation: 'complete_transfer',
    transferId,
    digest,
  });
  await worker.run(pending);
  expect(calls.creates).toBe(1);
  expect(calls.uploads.map((u) => u.sha)).toEqual([image.reduced!.sha256]);
  const copies = await db.execute(
    sql`select status,sha256,reduced_sha256,reduced_payload is not null as kept from media_assets where workspace_id in (${scope.workspaceId},${to}) order by status`,
  );
  expect(copies.rows).toEqual([
    {
      status: 'deleted',
      sha256: image.sha256,
      reduced_sha256: null,
      kept: false,
    },
    {
      status: 'ready',
      sha256: image.sha256,
      reduced_sha256: image.reduced!.sha256,
      kept: true,
    },
  ]);
  expect(await usage(to)).toEqual({
    used: 0,
    reserved: 0,
    active_accounts: 0,
    occupied: image.bytes,
    held: 0,
  });
  expect(await usage(scope.workspaceId)).toEqual({
    used: 1,
    reserved: 0,
    active_accounts: 0,
    occupied: 0,
    held: 0,
  });
});

async function failedDestination({
  withImage = false,
  reviewRetry = false,
}: { withImage?: boolean | 'large'; reviewRetry?: boolean } = {}) {
  const { key, accountId, brandId, scope, client, calls } = await live();
  const agent = await publisher(key, brandId);
  const { agentId } = (await rest(agent, 'me')).json<{ agentId: string }>();
  for (const action of ['posts:read', 'retry'])
    await create(key, 'grants', {
      brandId,
      agentId,
      action,
      autonomy:
        action === 'retry' && reviewRetry ? 'approval_required' : 'direct',
    });
  const image = withImage
    ? await photo(agent, brandId, withImage === 'large')
    : undefined;
  const targets = [{ accountId }];
  const r = await rest(agent, 'publish', {
    brandId,
    content: {
      text: 'Original',
      media: image ? [{ mediaId: image.mediaId }] : [],
    },
    targets,
  });
  expect(r.statusCode, r.body).toBe(202);
  const { postId, publications } = r.json<{
    postId: string;
    publications: [{ id: string }];
  }>();
  const id = publications[0].id;
  const worker = new Execution(
    local.database,
    new SimulatedGateway(),
    { grace: 900, late: 60, perMinute: 600 },
    new SocialClients([client]),
  );
  const run = (publicationId: string, version: number) =>
    worker.run({ ...scope, id: publicationId, version });
  calls.rejection = 400;
  await run(id, 1);
  calls.rejection = 0;
  const path = 'publications/' + id;
  const detail = async () => (await rest(key, path)).json();
  expect(await detail()).toMatchObject({ status: 'failed' });
  const submit = (url: string, payload: object, token = agent) =>
    local.app.inject({
      method: 'POST',
      url: '/v1/' + url,
      headers: {
        authorization: 'Bearer ' + token,
        'idempotency-key': randomUUID(),
      },
      payload,
    });
  const usage = async () =>
    (
      await local.database.db.execute(
        sql`select used,reserved from subscription_allocations where workspace_id=${scope.workspaceId}`,
      )
    ).rows[0];
  return {
    agent,
    client,
    scope,
    accountId,
    id,
    postId,
    image,
    run,
    send: (allowRepublish = false) =>
      submit('posts/' + postId + '/publish', {
        targets,
        postVersion: 1,
        allowRepublish,
      }),
    approval: async (approvalId: string) =>
      (await rest(key, 'approvals/' + approvalId)).json(),
    detail,
    calls,
    usage,
    retry: () => submit(path + '/retry', {}),
    retryUnknown: () =>
      submit(
        path + '/retry',
        {
          acknowledgeDuplicateRisk: true,
          reason: 'Reintento autorizado tras perder la respuesta',
        },
        key,
      ),
  };
}

async function expectMcpRetryError(
  d: Awaited<ReturnType<typeof failedDestination>>,
  code: string,
) {
  const client = await mcp(d.agent);
  try {
    const result = await client.callTool({
      name: 'retry_publication',
      arguments: { publicationId: d.id, idempotencyKey: randomUUID() },
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code } },
    });
  } finally {
    await client.close();
  }
}

it.each(['queued', 'published'])(
  'impide reintentar un fallo con otro destino %s del mismo post y cuenta',
  async (status) => {
    const d = await failedDestination();
    const response = await d.send();
    expect(response.statusCode).toBe(202);
    const next = response.json<{ publications: [{ id: string }] }>()
      .publications[0];
    if (status === 'published') await d.run(next.id, 1);
    const code =
      status === 'published'
        ? 'already_published_to_account'
        : 'publication_already_active';
    const retry = await d.retry();
    expect(retry.statusCode).toBe(409);
    expect(retry.json()).toMatchObject({ error: { code } });
    if (status === 'queued')
      expect(retry.json()).toMatchObject({
        error: { details: { publicationId: next.id } },
      });
    await expectMcpRetryError(d, code);
    expect(await d.detail()).toMatchObject({
      status: 'failed',
      submissionGeneration: 1,
    });
    expect(await d.usage()).toEqual(
      status === 'published'
        ? { used: 1, reserved: 0 }
        : { used: 0, reserved: 1 },
    );
    expect(d.calls.creates).toBe(status === 'published' ? 2 : 1);
    if (status === 'published')
      expect((await d.send(true)).statusCode).toBe(202);
  },
);

it('acepta un solo destino si otro envío compite con el reintento', async () => {
  const d = await failedDestination();
  const [retry, send] = await Promise.all([d.retry(), d.send()]);
  expect([
    [200, 409],
    [409, 202],
  ]).toContainEqual([retry.statusCode, send.statusCode]);
  const conflict = retry.statusCode === 409 ? retry : send;
  expect(conflict.json()).toMatchObject({
    error: { code: 'publication_already_active' },
  });
  expect(await d.usage()).toEqual({ used: 0, reserved: 1 });
});

it('invalida el reintento pendiente de aprobación si otro envío se confirma', async () => {
  const d = await failedDestination({ reviewRetry: true });
  const pending = await d.retry();
  expect(pending.statusCode).toBe(202);
  const { approvalId } = pending.json<{ approvalId: string }>();
  expect(await d.approval(approvalId)).toMatchObject({ status: 'pending' });
  const other = await d.send();
  expect(other.statusCode).toBe(202);
  const next = other.json<{ publications: [{ id: string }] }>().publications[0];
  await d.run(next.id, 1);
  expect(await d.approval(approvalId)).toMatchObject({
    status: 'invalidated',
    decision: { reason: 'already_published_to_account' },
  });
  expect(await d.usage()).toEqual({ used: 1, reserved: 0 });
  expect(d.calls.creates).toBe(2);
});

async function losePhoto(mediaId: string) {
  await local.database.db.execute(
    sql`update media_assets set status='deleted', payload=null, updated_at=now(), version=version+1 where id=${mediaId}`,
  );
}

it('conserva la reserva anterior si la foto desaparece tras reintentar un resultado incierto', async () => {
  const d = await failedDestination({ withImage: true });
  const retry = await d.retry();
  expect(retry.statusCode).toBe(200);
  d.calls.lose = true;
  await d.run(d.id, retry.json().version);
  expect(await d.detail()).toMatchObject({ status: 'unknown' });
  d.calls.lose = false;
  const acknowledged = await d.retryUnknown();
  expect(acknowledged.statusCode, acknowledged.body).toBe(200);
  await losePhoto(d.image!.mediaId);
  await d.run(d.id, acknowledged.json().version);
  expect(await d.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'media_not_found',
    attempts: [{ outcome: 'failed' }, { outcome: 'unknown' }],
  });
  expect(d.calls.creates).toBe(2);
  expect(await d.usage()).toEqual({ used: 0, reserved: 1 });
});

async function removeDraftPhoto() {
  const d = await failedDestination({ withImage: true });
  const edit = await local.app.inject({
    method: 'PATCH',
    url: '/v1/posts/' + d.postId,
    headers: { authorization: 'Bearer ' + d.agent, 'if-match': '"1"' },
    payload: { content: { text: 'Nuevo', media: [] } },
  });
  expect(edit.statusCode).toBe(200);
  return d;
}

it.each(['expired', 'replaced'])(
  'rechaza por REST y MCP una foto distinta o ausente antes de reservar (%s)',
  async (reason) => {
    const d = await removeDraftPhoto();
    if (reason === 'expired') await collect(91);
    else {
      const changed = sql`set_byte(payload,0,255-get_byte(payload,0))`;
      await local.database.db.execute(
        sql`update media_assets set payload=${changed}, sha256=encode(sha256(${changed}),'hex'),
            updated_at=now(), version=version+1 where id=${d.image!.mediaId}`,
      );
    }
    const retry = await d.retry();
    expect(retry.statusCode).toBe(422);
    expect(retry.json()).toMatchObject({ error: { code: 'media_not_found' } });
    await expectMcpRetryError(d, 'media_not_found');
    expect(await d.detail()).toMatchObject({
      status: 'failed',
      submissionGeneration: 1,
    });
    expect(d.calls.creates).toBe(1);
    expect(await d.usage()).toEqual({ used: 0, reserved: 0 });
  },
);

it('reintenta con la misma copia reducida que se aceptó', async () => {
  const d = await failedDestination({ withImage: 'large' });
  const retry = await d.retry();
  expect(retry.statusCode, retry.body).toBe(200);
  await d.run(d.id, retry.json().version);
  expect(await d.detail()).toMatchObject({ status: 'published' });
  const { sha256 } = d.image!.reduced!;
  expect(d.calls.uploads.map((u) => u.sha)).toEqual([sha256, sha256]);
});

it('conserva la foto original del día 89 al ejecutar el reintento tras la limpieza', async () => {
  const d = await removeDraftPhoto();
  await collect(89);
  const retry = await d.retry();
  expect(retry.statusCode).toBe(200);
  await collect(91);
  await d.run(d.id, retry.json().version);
  expect(await d.detail()).toMatchObject({
    status: 'published',
    submissionGeneration: 2,
  });
  expect(d.calls.uploads.map((u) => u.sha)).toEqual([
    d.image!.sha256,
    d.image!.sha256,
  ]);
  expect(await d.usage()).toEqual({ used: 1, reserved: 0 });
});

it('cierra una sola vez el trabajo aceptado que pierde la foto antes del despacho', async () => {
  const d = await removeDraftPhoto();
  const retry = await d.retry();
  expect(retry.statusCode).toBe(200);
  await losePhoto(d.image!.mediaId);
  const { version } = retry.json<{ version: number }>();
  await d.run(d.id, version);
  await d.run(d.id, version);
  expect(await d.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'media_not_found',
    submissionGeneration: 2,
    attempts: [{ outcome: 'failed' }],
  });
  expect(d.calls.creates).toBe(1);
  expect(d.calls.uploads).toHaveLength(1);
  expect(await d.usage()).toEqual({ used: 0, reserved: 0 });
});

it('la limpieza concurrente solo puede eliminar la foto si el reintento se rechaza', async () => {
  const d = await removeDraftPhoto();
  const [retry] = await Promise.all([d.retry(), collect(91)]);
  if (retry.statusCode === 422) {
    expect(retry.json()).toMatchObject({ error: { code: 'media_not_found' } });
    expect(await d.usage()).toEqual({ used: 0, reserved: 0 });
    expect(d.calls.creates).toBe(1);
    return;
  }
  expect(retry.statusCode).toBe(200);
  await d.run(d.id, retry.json().version);
  expect(await d.detail()).toMatchObject({ status: 'published' });
  expect(await d.usage()).toEqual({ used: 1, reserved: 0 });
});

async function liveJob(withImage = false) {
  const d = await live();
  const agent = await publisher(d.key, d.brandId);
  const media = withImage
    ? [{ mediaId: (await photo(agent, d.brandId)).mediaId }]
    : [];
  const payload = {
    brandId: d.brandId,
    content: { text: 'Prueba', media },
    targets: [{ accountId: d.accountId }],
  };
  const worker = new Execution(
    local.database,
    new SimulatedGateway(),
    { grace: 900, late: 60, perMinute: 600 },
    new SocialClients([d.client]),
  );
  const enqueue = async () => {
    const r = await rest(agent, 'publish', payload);
    expect(r.statusCode, r.body).toBe(202);
    const id = r.json<{ publications: [{ id: string }] }>().publications[0].id;
    const detail = async () => (await rest(d.key, 'publications/' + id)).json();
    const run = (version = 1) => worker.run({ ...d.scope, id, version });
    const resume = async () => {
      await local.database.db.execute(
        sql`update publications set next_attempt_at=now() where id=${id}`,
      );
      await run((await detail()).version);
    };
    return { id, detail, run, resume };
  };
  return {
    ...d,
    agent,
    payload,
    enqueue,
    worker,
    validate: () => rest(agent, 'publish/validate', payload),
  };
}
it('valida y acepta imágenes sin abrir la sesión OAuth en la API', async () => {
  const d = await liveJob(true);
  const open = vi.spyOn(d.client, 'session');
  try {
    expect((await d.validate()).json().targets[0].errors).toEqual([]);
    const client = await mcp(d.agent);
    try {
      const view = await client.callTool({
        name: 'validate_post',
        arguments: d.payload,
      });
      expect(view.structuredContent).toMatchObject({
        targets: [{ errors: [] }],
      });
    } finally {
      await client.close();
    }
    await d.enqueue();
    expect(open.mock.calls.length).toBe(0);
  } finally {
    open.mockRestore();
  }
});
it('respeta Retry-After en fecha HTTP y segundos con el mismo presupuesto', async () => {
  const d = await liveJob();
  d.calls.rejection = 429;
  const origin = Date.UTC(2026, 0, 1);
  d.calls.serverDate = new Date(origin).toUTCString();
  for (const seconds of [7200, 3600, 20, 0]) {
    for (const value of [
      String(seconds),
      new Date(origin + seconds * 1000).toUTCString(),
      ...(seconds === 0
        ? ['malformed', '-5', new Date(origin - 20000).toUTCString()]
        : []),
    ]) {
      d.calls.retryAfter = value;
      const job = await d.enqueue();
      await job.run();
      const result = await job.detail();
      if (seconds > 3600) {
        expect(result).toMatchObject({
          status: 'failed',
          errorCode: 'retries_exhausted',
          nextAttemptAt: null,
        });
      } else {
        expect(result.status).toBe('retry_scheduled');
        const delay =
          Date.parse(result.nextAttemptAt) -
          Date.parse(result.attempts[0].finishedAt);
        expect(delay).toBeGreaterThanOrEqual(seconds ? seconds * 1000 : 4000);
        expect(delay).toBeLessThanOrEqual(seconds ? seconds * 1000 : 6000);
      }
    }
  }
  d.calls.serverDate = '';
  d.calls.retryAfter = new Date(Date.now() + 7200000).toUTCString();
  const job = await d.enqueue();
  await job.run();
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'retries_exhausted',
    nextAttemptAt: null,
  });
});
function interruptCredentialRead(client: InstanceType<typeof BlueskyClient>) {
  const store = new TokenStore(local.database, new SocialClients([client]));
  const get = store.get.bind(store);
  return vi
    .spyOn(TokenStore.prototype, 'get')
    .mockImplementation(async (...args) => {
      const read = vi
        .spyOn(local.database.db, 'transaction')
        .mockRejectedValueOnce(new Error('interrupted'));
      try {
        return await get(...args);
      } finally {
        read.mockRestore();
      }
    });
}
it('recupera un fallo de lectura anterior al canje sin pedir reconexión', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  const spy = interruptCredentialRead(d.client);
  try {
    await job.run();
  } finally {
    spy.mockRestore();
  }
  expect(await job.detail()).toMatchObject({
    status: 'retry_scheduled',
    errorCode: 'credential_read_failed',
    attempts: [{ outcome: 'failed', dispatchStartedAt: null }],
  });
  expect(d.calls.tokens).toBe(1);
  expect(d.calls.creates).toBe(0);
  await job.resume();
  expect(await job.detail()).toMatchObject({ status: 'published' });
  expect(d.calls.tokens).toBe(2);
  expect(d.calls.creates).toBe(1);
});
it('detiene la foto antes del despacho si la rotación pierde el permiso de imagen', async () => {
  const d = await liveJob(true);
  const job = await d.enqueue();
  d.calls.imageScope = false;
  await job.run();
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'media_reconnect_required',
    attempts: [{ dispatchStartedAt: null }],
  });
  expect(d.calls.creates).toBe(0);
  expect(d.calls.uploads).toHaveLength(0);
  expect((await d.validate()).json()).toMatchObject({
    decision: 'blocked',
    targets: [{ errors: [{ code: 'media_reconnect_required' }] }],
  });
});
it('limita los fallos temporales de credencial y devuelve la unidad tras cinco intentos', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  const spy = interruptCredentialRead(d.client);
  try {
    await job.run();
    for (let i = 0; i < 4; i++) await job.resume();
  } finally {
    spy.mockRestore();
  }
  const result = await job.detail();
  expect(result).toMatchObject({
    status: 'failed',
    errorCode: 'retries_exhausted',
    nextAttemptAt: null,
  });
  expect(result.attempts).toHaveLength(5);
  expect(d.calls.tokens).toBe(1);
  expect(d.calls.creates).toBe(0);
  const usage = await local.database.db.execute(
    sql`select used,reserved from subscription_allocations where workspace_id=${d.scope.workspaceId}`,
  );
  expect(usage.rows[0]).toEqual({ used: 0, reserved: 0 });
});
it('una rotación incierta no permite reusar el secreto ni enviar', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  d.calls.rotateLost = true;
  await job.run();
  await job.run();
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'account_reconnect_required',
    attempts: [
      {
        dispatchStartedAt: null,
        outcome: 'failed',
        errorCode: 'refresh_uncertain',
      },
    ],
  });
  expect((await rest(d.key, 'accounts/' + d.accountId)).json().status).toBe(
    'reconnect_required',
  );
  expect(d.calls.tokens).toBe(2);
  expect(d.calls.creates).toBe(0);
});
it.each(['discovery', 'token'] as const)(
  'un corte de red en %s antes de entregar el token conserva la cuenta y publica al volver',
  async (cut) => {
    const d = await liveJob();
    const job = await d.enqueue();
    d.calls.cut = cut;
    await job.run();
    expect(await job.detail()).toMatchObject({
      status: 'retry_scheduled',
      errorCode: 'refresh_postponed',
      attempts: [{ outcome: 'failed', dispatchStartedAt: null }],
    });
    expect((await rest(d.key, 'accounts/' + d.accountId)).json().status).toBe(
      'active',
    );
    expect(d.calls.tokens).toBe(1);
    d.calls.cut = '';
    await job.resume();
    expect(await job.detail()).toMatchObject({ status: 'published' });
    expect(d.calls.tokens).toBe(2);
    expect(d.calls.creates).toBe(1);
  },
);
it('una identidad que ya no coincide pide reconectar aunque no se haya entregado el token', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  d.calls.moved = true;
  await job.run();
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'account_reconnect_required',
  });
  expect(d.calls.tokens).toBe(1);
});
it('reconstruye la capacidad de imagen de una sesión antigua una sola vez sin canjear', async () => {
  const d = await liveJob(true);
  await local.database.db.execute(
    sql`update social_credentials set can_upload_images=null,version=version+1,updated_at=now() where social_account_id=${d.accountId}`,
  );
  const store = new TokenStore(local.database, new SocialClients([d.client]));
  const report = vi.fn();
  const open = vi.spyOn(d.client, 'session');
  try {
    expect((await d.validate()).json()).toMatchObject({
      decision: 'blocked',
      targets: [{ errors: [{ code: 'media_permission_pending' }] }],
    });
    await store.restorePermissions(report);
    await store.restorePermissions(report);
    expect((await d.validate()).json().targets[0].errors).toEqual([]);
    expect(open.mock.calls.length).toBe(1);
    expect(report).not.toHaveBeenCalled();
    expect(d.calls.tokens).toBe(1);
  } finally {
    open.mockRestore();
  }
});
it('revalida el permiso durante la aprobación de un reintento con imagen', async () => {
  const d = await failedDestination({ withImage: true, reviewRetry: true });
  const pending = await d.retry();
  const id = pending.json().approvalId;
  expect(await d.approval(id)).toMatchObject({ status: 'pending' });
  const store = new TokenStore(local.database, new SocialClients([d.client]));
  const before = await store.get(d.scope, d.accountId);
  d.calls.imageScope = false;
  await store.get(d.scope, d.accountId, before);
  expect(await d.approval(id)).toMatchObject({
    status: 'invalidated',
    decision: { reason: 'media_reconnect_required' },
  });
  expect(await d.usage()).toEqual({ used: 0, reserved: 0 });
});
it('la reconexión reemplaza la capacidad de imagen sin heredar el permiso anterior', async () => {
  const d = await liveJob(true);
  for (const allowed of [false, true]) {
    d.calls.imageScope = allowed;
    const l = await link(d.key, d.brandId, d.accountId);
    await l.confirm();
    const callback =
      pilotOrigin +
      '/connect/callback?code=sample&iss=' +
      encodeURIComponent(issuer) +
      '&state=' +
      d.calls.state;
    expect((await l.callback(callback)).statusCode).toBe(200);
    const view = await d.validate();
    expect(view.json().targets[0].errors).toEqual(
      allowed ? [] : [{ code: 'media_reconnect_required' }],
    );
  }
});
it.each(['rotate', 'disconnect'])(
  'impide despachar una credencial sustituida durante la preparación (%s)',
  async (change) => {
    const d = await liveJob();
    const job = await d.enqueue();
    const claim = await d.worker.claim({ ...d.scope, id: job.id, version: 1 });
    const store = new TokenStore(local.database, new SocialClients([d.client]));
    const revision = await store.get(d.scope, d.accountId);
    if (change === 'rotate') await store.get(d.scope, d.accountId, revision);
    else await rest(d.key, 'accounts/' + d.accountId, undefined, 'DELETE');
    expect(await d.worker.dispatch(claim!, revision)).toBe(false);
    expect(await job.detail()).toMatchObject({
      status: 'failed',
      attempts: [{ dispatchStartedAt: null }],
    });
    expect((await rest(d.key, 'accounts/' + d.accountId)).json().status).toBe(
      change === 'rotate' ? 'active' : 'disconnected',
    );
    expect(d.calls.creates).toBe(0);
  },
);
it('un 401 de una credencial anterior no revoca la versión renovada', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  const claim = await d.worker.claim({ ...d.scope, id: job.id, version: 1 });
  const store = new TokenStore(local.database, new SocialClients([d.client]));
  const before = await store.get(d.scope, d.accountId);
  expect(await d.worker.dispatch(claim!, before)).toBe(true);
  const fresh = await store.get(d.scope, d.accountId, before);
  await d.worker.save(
    claim!.attempt,
    { kind: 'failed', code: 'reconnect_required', safeToRetry: false },
    before,
  );
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'credential_changed',
  });
  expect((await store.get(d.scope, d.accountId)).version).toBe(fresh.version);
  expect((await rest(d.key, 'accounts/' + d.accountId)).json().status).toBe(
    'active',
  );
});
it('una credencial ilegible detiene la ejecución sin revocar la cuenta ni intentar canjear', async () => {
  const d = await liveJob();
  const job = await d.enqueue();
  await local.database.db.execute(
    sql`update social_credentials set sealed_session='unreadable',version=version+1,updated_at=now() where social_account_id=${d.accountId}`,
  );
  await job.run();
  expect(await job.detail()).toMatchObject({
    status: 'failed',
    errorCode: 'credential_unreadable',
    attempts: [{ outcome: 'failed', dispatchStartedAt: null }],
  });
  expect((await rest(d.key, 'accounts/' + d.accountId)).json().status).toBe(
    'active',
  );
  expect(d.calls.tokens).toBe(1);
  expect(d.calls.creates).toBe(0);
});

it('repite una carga por REST y MCP sin duplicar la ocupación ni guardar los bytes en el recibo', async () => {
  const { key, brandId, owner } = await fixture('live');
  const input = await sourcePhoto();
  const intent = randomUUID();
  const send = (id = intent) => upload(key, brandId, input, 'image/jpeg', id);
  const original = await send();
  expect(original.statusCode, original.body).toBe(201);
  const replay = await send();
  expect(replay.statusCode).toBe(201);
  expect(replay.json()).toEqual(original.json());
  const client = await mcp(key);
  try {
    const args = {
      brandId,
      mimeType: 'image/jpeg',
      dataBase64: input.toString('base64'),
      idempotencyKey: intent,
    };
    const again = await client.callTool({
      name: 'upload_image',
      arguments: args,
    });
    expect(again.structuredContent).toEqual(original.json());
    const changed = await client.callTool({
      name: 'upload_image',
      arguments: { ...args, altText: 'Nueva descripción' },
    });
    expect(changed).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'idempotency_key_reused' } },
    });
    const other = randomUUID();
    const copy = await client.callTool({
      name: 'upload_image',
      arguments: { ...args, idempotencyKey: other },
    });
    const repeated = await send(other);
    expect(repeated.statusCode).toBe(201);
    expect(repeated.json().mediaId).not.toBe(original.json().mediaId);
    expect(repeated.json()).toEqual(copy.structuredContent);
  } finally {
    await client.close();
  }
  const { rows } = await local.database.db.execute(
    sql`select occupied_bytes::int occupied,reserved_bytes::int reserved from subscription_allocations where workspace_id=${owner.workspaceId}`,
  );
  expect(rows).toEqual([{ occupied: original.json().bytes * 2, reserved: 0 }]);
  const records = await local.database.db.execute(
    sql`select * from idempotency_records where brand_id=${brandId}`,
  );
  expect(records.rows).toHaveLength(2);
  for (const row of records.rows) {
    expect(row).toMatchObject({ operation: 'upload_image', http_status: 201 });
    expect(JSON.stringify(row)).not.toContain(intent);
    expect(JSON.stringify(row)).not.toContain(
      input.toString('base64').slice(0, 64),
    );
    expect(Object.keys(row.response_json as object).sort()).toEqual(
      Object.keys(original.json()).sort(),
    );
  }
});
it('la clave de carga distingue marca, bytes de entrada, MIME e intención nueva', async () => {
  const { key, brandId } = await fixture();
  const other = await create(key, 'brands', { name: 'Otra' });
  const input = await sourcePhoto();
  const id = randomUUID();
  const first = await upload(key, brandId, input, 'image/jpeg', id);
  expect(first.statusCode).toBe(201);
  for (const attempt of [
    await upload(key, other.id, input, 'image/jpeg', id),
    await upload(
      key,
      brandId,
      Buffer.concat([input, Buffer.of(1)]),
      'image/jpeg',
      id,
    ),
    await upload(key, brandId, input, 'image/png', id),
  ]) {
    expect(attempt.statusCode).toBe(422);
    expect(attempt.json().error.code).toBe('idempotency_key_reused');
  }
  const copy = await upload(key, brandId, input, 'image/jpeg', randomUUID());
  expect(copy.statusCode).toBe(201);
  expect(copy.json().mediaId).not.toBe(first.json().mediaId);
});
it('la carga simultánea con la misma clave ocupa una sola plaza y el replay funciona sin capacidad libre', async () => {
  const { key, brandId, owner } = await fixture('live');
  const test = await create(owner.test.secret, 'brands', { name: 'Medir' });
  const { bytes } = await photo(owner.test.secret, test.id);
  const db = local.database.db;
  await db.execute(
    sql`update subscription_allocations set storage_bytes=${bytes},updated_at=now(),version=version+1 where workspace_id=${owner.workspaceId}`,
  );
  const intent = randomUUID(),
    input = await sourcePhoto();
  const send = () => upload(key, brandId, input, 'image/jpeg', intent);
  const pair = await Promise.all([send(), send()]);
  const accepted = pair.find((r) => r.statusCode === 201);
  expect(accepted).toBeDefined();
  for (const r of pair) {
    if (r.statusCode === 409)
      expect(r.json().error.code).toBe('idempotency_request_in_progress');
    else expect(r.json()).toEqual(accepted!.json());
  }
  expect((await send()).json()).toEqual(accepted!.json());
  const receipts =
    await db.execute(sql`select occupied_bytes::int occupied,reserved_bytes::int reserved,
    (select count(*)::int from media_assets where brand_id=${brandId}) assets,
    (select count(*)::int from idempotency_records where brand_id=${brandId}) receipts
    from subscription_allocations where workspace_id=${owner.workspaceId}`);
  expect(receipts.rows).toEqual([
    { occupied: bytes, reserved: 0, assets: 1, receipts: 1 },
  ]);
});
it('revalida el permiso del agente antes de devolver un recibo de carga', async () => {
  const { key, brandId } = await fixture();
  const { id: agentId } = await create(key, 'agents', { name: 'Editor' });
  const { secret } = await create(key, 'api-keys', { name: 'Fotos', agentId });
  const grant = await create(key, 'grants', {
    agentId,
    brandId,
    action: 'posts:write',
    autonomy: 'direct',
  });
  await create(key, 'grants', {
    agentId,
    brandId,
    action: 'posts:read',
    autonomy: 'draft_only',
  });
  const input = await sourcePhoto(),
    intent = randomUUID();
  const send = () => upload(secret, brandId, input, 'image/jpeg', intent);
  const first = await send();
  expect(first.statusCode, first.body).toBe(201);
  expect(
    (await rest(key, 'grants/' + grant.id, undefined, 'DELETE')).statusCode,
  ).toBe(200);
  const denied = await send();
  expect(denied.statusCode).toBe(403);
  expect(denied.body).not.toContain(first.json().mediaId);
});
it('aísla la clave de la imagen por entorno y espacio y rechaza claves inválidas', async () => {
  const a = await fixture(),
    b = await fixture();
  const liveBrand = await create(a.owner.live.secret, 'brands', {
    name: 'Producción',
  });
  const input = await sourcePhoto(),
    intent = randomUUID();
  const invalid = await upload(a.key, a.brandId, input, 'image/jpeg', 'short');
  expect(invalid.json().error.code).toBe('idempotency_key_invalid');
  const ids = new Set<string>();
  for (const { key, brandId } of [
    a,
    b,
    { key: a.owner.live.secret, brandId: liveBrand.id },
  ]) {
    const res = await upload(key, brandId, input, 'image/jpeg', intent);
    expect(res.statusCode, res.body).toBe(201);
    ids.add(res.json().mediaId);
  }
  expect(ids.size).toBe(3);
});
it('una carga interrumpida al guardar el recibo revierte la ocupación y permite repetir la intención', async () => {
  const { key, brandId, owner } = await fixture('live');
  const input = await sourcePhoto(),
    intent = randomUUID();
  const send = () => upload(key, brandId, input, 'image/jpeg', intent);
  const db = local.database.db;
  await db.execute(
    sql`alter table idempotency_records add constraint reject_upload check (operation <> 'upload_image') not valid`,
  );
  try {
    expect((await send()).statusCode).toBe(503);
  } finally {
    await db.execute(
      sql`alter table idempotency_records drop constraint reject_upload`,
    );
  }
  const { rows } =
    await db.execute(sql`select occupied_bytes::int occupied,reserved_bytes::int held,
   (select count(*)::int from media_assets where brand_id=${brandId}) assets,
   (select count(*)::int from idempotency_records where brand_id=${brandId}) receipts
   from subscription_allocations where workspace_id=${owner.workspaceId}`);
  expect(rows).toEqual([{ occupied: 0, held: 0, assets: 0, receipts: 0 }]);
  expect((await send()).statusCode).toBe(201);
});
it('una carga en curso devuelve 409 mientras la primera espera capacidad y después recupera su recibo', async () => {
  const { key, brandId, owner } = await fixture('live');
  const input = await sourcePhoto(),
    intent = randomUUID();
  const send = () => upload(key, brandId, input, 'image/jpeg', intent);
  const db = local.database.db;
  const { pending } = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from subscription_allocations where workspace_id=${owner.workspaceId} for update`,
    );
    const pending = Promise.resolve(send());
    await vi.waitFor(
      async () => {
        const { rows } = await tx.execute(
          sql`select 1 from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))`,
        );
        expect(rows.length).toBeGreaterThan(0);
      },
      { timeout: 3000 },
    );
    const conflict = await send();
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatchObject({
      code: 'idempotency_request_in_progress',
      retryable: true,
    });
    return { pending };
  });
  const original = await pending;
  expect(original.statusCode).toBe(201);
  expect((await send()).json()).toEqual(original.json());
});
async function brandStatus(id: string) {
  const { rows } = await local.database.db.execute(
    sql`select status from brands where id=${id}`,
  );
  return rows[0]?.status;
}
async function transferTo(
  source: { key: string; brandId: string },
  destinationWorkspaceId: string,
) {
  return rest(source.key, 'brand-transfers', {
    brandId: source.brandId,
    operationId: randomUUID(),
    destinationWorkspaceId,
  });
}
async function proposeBrand(
  source: { key: string; brandId: string },
  destination: Awaited<ReturnType<typeof fixture>>,
) {
  const r = await transferTo(source, destination.owner.workspaceId);
  expect(r.statusCode, r.body).toBe(201);
  const {
    id: transferId,
    destinationId,
    digest,
  } = r.json<{ id: string; destinationId: string; digest: string }>();
  const accept = () =>
    rest(destination.key, 'brand-transfers/' + transferId + '/accept', {
      digest,
    });
  return {
    accept,
    destinationId,
    transferId,
    prepare: () =>
      operateTransfer(local.database, {
        operation: 'prepare_transfer',
        transferId,
        digest,
      }),
    complete: () =>
      operateTransfer(local.database, {
        operation: 'complete_transfer',
        transferId,
        digest,
      }),
  };
}
it('detecta el conflicto de identidad al devolver una marca antes de congelarla', async () => {
  const from = await live(),
    to = await fixture('live');
  const t = await proposeBrand(from, to);
  expect((await t.accept()).json()).toMatchObject({ status: 'accepted' });
  await t.prepare();
  await t.complete();
  const back = await transferTo(
    { key: to.key, brandId: t.destinationId },
    from.owner.workspaceId,
  );
  expect(back.statusCode).toBe(409);
  expect(back.json().error.code).toBe('transfer_identity_conflict');
  expect(back.body).not.toContain(did);
  expect(back.body).not.toContain(from.brandId);
  expect(await brandStatus(t.destinationId)).toBe('active');
  expect(await brandStatus(from.brandId)).toBe('transferred');
});
it('detecta el conflicto de identidad con una cuenta activa del destino sin exponerla', async () => {
  const from = await live(),
    to = await live();
  const r = await transferTo(from, to.owner.workspaceId);
  expect(r.statusCode).toBe(409);
  expect(r.json().error.code).toBe('transfer_identity_conflict');
  expect(r.body).not.toContain(to.accountId);
  expect(r.body).not.toContain(did);
  expect(await brandStatus(from.brandId)).toBe('active');
  expect((await rest(to.key, 'accounts/' + to.accountId)).json().status).toBe(
    'active',
  );
});
it.each(['proponer', 'aceptar'])(
  'detecta el conflicto de identidad tras %s y permite abortar sin reservar ni copiar',
  async (step) => {
    const from = await live(),
      to = await fixture('live');
    await photo(from.key, from.brandId);
    const t = await proposeBrand(from, to);
    if (step === 'aceptar')
      expect((await t.accept()).json()).toMatchObject({ status: 'accepted' });
    const l = await link(to.key, to.brandId);
    await l.confirm();
    const callback =
      pilotOrigin +
      '/connect/callback?code=sample&iss=' +
      encodeURIComponent(issuer) +
      '&state=' +
      from.calls.state;
    expect((await l.callback(callback)).statusCode).toBe(200);
    if (step === 'proponer') {
      const conflict = await t.accept();
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('transfer_identity_conflict');
      expect(conflict.body).not.toContain(did);
    } else
      await expect(t.prepare()).rejects.toMatchObject({
        code: 'transfer_identity_conflict',
        status: 409,
      });
    expect(await brandStatus(from.brandId)).toBe('frozen');
    const { rows } = await local.database.db.execute(
      sql`select reserved_bytes::int held,(select count(*)::int from social_accounts where brand_id=${t.destinationId}) copied from subscription_allocations where workspace_id=${to.owner.workspaceId}`,
    );
    expect(rows).toEqual([{ held: 0, copied: 0 }]);
    const abort = await rest(
      from.key,
      'brand-transfers/' + t.transferId + '/abort',
      {},
    );
    expect(abort.json()).toMatchObject({ status: 'aborted' });
    expect(await brandStatus(from.brandId)).toBe('active');
    expect(
      (await rest(from.key, 'accounts/' + from.accountId)).json().status,
    ).toBe('active');
  },
);

it('muestra los bloques contratados solo con lectura completa en REST y MCP al prorratear, renovar y revocar', async () => {
  const email = randomUUID() + '@example.test';
  const a = await local.bootstrap('Principal', email),
    b = await local.bootstrap('Personal', email, true);
  const { subscriptionId } = a;
  const admin = a.live.secret;
  const { id: agentId } = await create(admin, 'agents', {
    name: 'Contabilidad',
  });
  const { secret } = await create(admin, 'api-keys', {
    agentId,
    name: 'Lectura',
  });
  const grant = (key: string) =>
    create(key, 'grants', { agentId, action: 'billing:read', allBrands: true });
  await grant(admin);
  const client = await mcp(secret);
  const read = async () => {
    const r = await rest(secret, 'me');
    expect(r.statusCode).toBe(200);
    expect(
      (await client.callTool({ name: 'whoami', arguments: {} }))
        .structuredContent,
    ).toEqual(r.json());
    return r.json().workspaces;
  };
  const execute = (input: object, now?: Date) =>
    recordCommercial(
      local.database,
      commercialCommand.parse({ reference: randomUUID(), ...input }),
      now,
    );
  const share = (
    workspaceId: string,
    accounts: number,
    publications: number,
    gib: number,
  ) => ({
    workspaceId,
    accounts,
    publications,
    storageBytes: gib * 1024 ** 3,
    bonusMicros: 0,
  });
  const distribution = [
    share(a.workspaceId, 4, 250, 9),
    share(b.workspaceId, 1, 50, 1),
  ];
  const base = {
    operation: 'payment',
    subscriptionId,
    plan: 'Builder',
    distribution,
    amountCents: 900,
  };
  try {
    await execute({ operation: 'fundWelcome', amountCents: 1000 });
    await execute({ operation: 'reserveWelcome', subscriptionId });
    await execute(
      { ...base, mode: 'activate' },
      new Date('2027-01-31T15:00:00Z'),
    );
    const blocks = { accountBlocks: 1, publicationBlocks: 1, storageBlocks: 1 };
    await execute(
      { ...base, ...blocks, mode: 'change', amountCents: 750 },
      new Date('2027-02-14T15:00:00Z'),
    );
    expect((await read())[0].billing).not.toHaveProperty('contracted');
    expect(
      (await rest(admin, 'me')).json().workspaces[0].billing,
    ).not.toHaveProperty('contracted');
    const other = await grant(b.live.secret);
    const full = await read();
    expect(full).toHaveLength(2);
    for (const w of full) {
      expect(w.billing.contracted).toEqual({
        ...blocks,
        basePerCycle: {
          accounts: 5,
          publications: 300,
          storageBytes: 10 * 1024 ** 3,
        },
        unallocated: {
          accounts: 5,
          publications: 250,
          storageBytes: 50 * 1024 ** 3,
        },
        accounts: 10,
        publications: 550,
        storageBytes: 60 * 1024 ** 3,
      });
      expect(w.billing.accounts.limit).toBe(w.id === a.workspaceId ? 4 : 1);
    }
    await execute({ ...base, mode: 'renew' }, new Date('2027-02-28T15:00:00Z'));
    for (const w of await read()) {
      expect(w.billing.contracted).toEqual({
        basePerCycle: {
          accounts: 5,
          publications: 300,
          storageBytes: 10 * 1024 ** 3,
        },
        unallocated: { accounts: 0, publications: 0, storageBytes: 0 },
        accountBlocks: 0,
        publicationBlocks: 0,
        storageBlocks: 0,
        accounts: 5,
        publications: 300,
        storageBytes: 10 * 1024 ** 3,
      });
      expect(w.billing.cycleEnd).toBe('2027-03-31T15:00:00.000Z');
    }
    await rest(b.live.secret, 'grants/' + other.id, undefined, 'DELETE');
    const restricted = await read();
    expect(restricted).toHaveLength(1);
    expect(restricted[0].billing).not.toHaveProperty('contracted');
    expect(restricted[0].billing.publications.limit).toBe(250);
    await grant(b.live.secret);
    expect((await read())[0].billing.contracted.accounts).toBe(5);
    const empty = await local.bootstrap('Sin reparto', email, true);
    for (const w of await read())
      expect(w.billing).not.toHaveProperty('contracted');
    await grant(empty.live.secret);
    const restored = await read();
    expect(restored).toHaveLength(3);
    for (const w of restored) expect(w.billing.contracted.accounts).toBe(5);
  } finally {
    await client.close();
  }
});

it.each(['allocate', 'reserve', 'parallel'])(
  'conserva la reserva del ciclo anterior al competir con un reparto y un envío (%s)',
  async (first) => {
    const d = await liveJob();
    const db = local.database.db;
    await create(d.key, 'grants', {
      agentId: (await rest(d.agent, 'me')).json().agentId,
      action: 'cancel',
      brandId: d.brandId,
      autonomy: 'direct',
    });
    const old = await d.enqueue();
    const { workspaceId, subscriptionId } = d.owner;
    await db.execute(
      sql`update subscriptions set anchor=date_trunc('month',now())-interval '1 month',cycle_start=date_trunc('month',now())-interval '1 month',cycle_end=date_trunc('month',now()),version=version+1,updated_at=now() where id=${subscriptionId}`,
    );
    await db.execute(
      sql`update publication_usage set cycle_start=date_trunc('month',now())-interval '1 month',updated_at=now(),version=version+1 where publication_id=${old.id}`,
    );
    await db.execute(
      sql`update subscription_allocations set used=29,version=version+1,updated_at=now() where workspace_id=${workspaceId}`,
    );
    expect(
      (await rest(d.key, 'me')).json().workspaces[0].billing.publications
        .available,
    ).toBe(30);
    const allocate = () =>
      recordCommercial(
        local.database,
        commercialCommand.parse({
          operation: 'allocate',
          subscriptionId,
          reference: randomUUID(),
          distribution: [
            {
              workspaceId,
              accounts: 3,
              publications: 1,
              storageBytes: 1024 ** 3,
              bonusMicros: 0,
            },
          ],
        }),
      );
    const cancel = async () => {
      const r = await local.app.inject({
        method: 'POST',
        url: '/v1/publications/' + old.id + '/cancel',
        headers: {
          authorization: 'Bearer ' + d.agent,
          'idempotency-key': randomUUID(),
        },
        payload: {},
      });
      expect(r.statusCode, r.body).toBe(200);
    };
    if (first === 'allocate') await allocate();
    if (first === 'reserve') await d.enqueue();
    await Promise.all([
      allocate(),
      cancel(),
      ...(first === 'reserve' ? [] : [d.enqueue()]),
    ]);
    expect(
      (await rest(d.key, 'me')).json().workspaces[0].billing.publications,
    ).toEqual({ limit: 1, used: 0, reserved: 1, available: 0 });
    const { rows } = await db.execute(
      sql`select u.status, u.cycle_start=s.cycle_start as current_cycle from publication_usage u join subscriptions s on s.id=${subscriptionId} where workspace_id=${workspaceId} order by u.cycle_start`,
    );
    expect(rows).toEqual([
      { status: 'released', current_cycle: false },
      { status: 'reserved', current_cycle: true },
    ]);
    expect(d.calls.creates).toBe(0);
  },
);

it('B5 programa con Bluesky simulado, firma la primera entrega y concilia feed, MCP y cuota', async () => {
  const d = await liveJob(true);
  const resolve = vi
    .spyOn(webhookTransport, 'resolve')
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  const hook = await create(d.key, 'webhook-endpoints', {
    brandId: d.brandId,
    url: 'https://receiver.example.org/receive',
    events: ['publication.published'],
  }).finally(() => resolve.mockRestore());
  const payload = {
    ...d.payload,
    scheduledAt: new Date(Date.now() + 120000).toISOString(),
  };
  const key = randomUUID();
  const schedule = () =>
    local.app.inject({
      method: 'POST',
      url: '/v1/publish',
      headers: { authorization: 'Bearer ' + d.agent, 'idempotency-key': key },
      payload,
    });
  const first = await schedule();
  expect(first.statusCode, first.body).toBe(202);
  expect((await schedule()).json()).toEqual(first.json());
  const [{ id }] = first.json<{ publications: [{ id: string }] }>()
    .publications;
  const usage = async () =>
    (
      await local.database.db.execute(
        sql`select used,reserved from subscription_allocations where workspace_id=${d.scope.workspaceId}`,
      )
    ).rows[0];
  await d.worker.run({ ...d.scope, id, version: 1 });
  expect(d.calls.creates).toBe(0);
  expect(await usage()).toEqual({ used: 0, reserved: 1 });
  const due = await local.database.db.execute<{ version: number }>(
    sql`update publications set scheduled_at=now()-interval '1 second',updated_at=now(),version=version+1 where id=${id} and status='scheduled' returning version::int`,
  );
  const run = () =>
    d.worker.run({ ...d.scope, id, version: due.rows[0]!.version });
  await Promise.all([run(), run()]);
  expect((await rest(d.key, 'publications/' + id)).json()).toMatchObject({
    status: 'published',
    externalId: uri,
  });
  const box = inbox(':memory:', hook.id, 'live', d.brandId);
  const accepted: string[] = [];
  const receiver = new WebhookWorker(local.database, local.pepper, {
    post: async (r, active) => {
      if (!(await active())) throw Error('revoked');
      const event = verify(Buffer.from(r.body), r.signature, r.eventId, [
        hook.secret,
      ]);
      if (box.apply(event)) accepted.push(event.id);
      return 204;
    },
  });
  const client = await mcp(d.agent);
  try {
    await receiver.deliver();
    await receiver.deliver();
    expect(accepted).toHaveLength(1);
    const eventId = accepted[0]!;
    const log = await rest(
      d.key,
      'webhook-endpoints/' + hook.id + '/deliveries',
    );
    expect(log.json().data).toMatchObject([
      { status: 'delivered', attemptCount: 1, eventId },
    ]);
    const feed = await rest(
      d.agent,
      'events?type=publication.published&brandId=' + d.brandId,
    );
    expect(feed.json().data).toMatchObject([
      { id: eventId, data: { object: { id } } },
    ]);
    expect(box.apply(feed.json().data[0])).toBe(false);
    const detail = await client.callTool({
      name: 'get_event',
      arguments: { eventId },
    });
    expect(detail.structuredContent).toEqual(feed.json().data[0]);
    expect(d.calls.creates).toBe(1);
    expect(await usage()).toEqual({ used: 1, reserved: 0 });
  } finally {
    box.close();
    await client.close();
  }
});

it('C1 valida el gateway, los metadatos y el callback HTTPS de Bluesky sin exponer la invitación en la ruta', async () => {
  const host = 'api.example.test',
    origin = 'https://' + host;
  const d = await fixture('live');
  const clientKey = randomBytes(32).toString('hex');
  const credentialKey = randomBytes(32).toString('hex');
  const app = await createApiApplication(
    loadConfig({
      NODE_ENV: 'production',
      PUBLIC_ORIGIN: origin,
      BLUESKY_ENABLED: 'true',
      TWOPOST_STAGE: 'production',
      API_KEY_PEPPER: local.pepper,
      DATABASE_URL: local.url,
      SOCIAL_CREDENTIAL_KEY: credentialKey,
      BLUESKY_CLIENT_KEY: clientKey,
      LOG_LEVEL: 'silent',
    }),
  );
  const headers = {
    host,
    'x-forwarded-proto': 'https',
  };
  const auth = { ...headers, authorization: 'Bearer ' + d.key };
  try {
    await app.init();
    const { calls } = provider(app);
    const path = '/oauth-client-metadata.json';
    expect(
      (await app.inject({ url: path, headers: { host } })).statusCode,
    ).toBe(403);
    const metadata = await app.inject({ url: path, headers });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json()).toMatchObject({
      client_id: origin + path,
      redirect_uris: [origin + '/connect/callback'],
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      application_type: 'web',
    });
    const { keys } = metadata.json<{ jwks: { keys: JsonWebKey[] } }>().jwks;
    expect(keys).toEqual([
      expect.objectContaining({ kty: 'EC', crv: 'P-256', use: 'sig' }),
    ]);
    expect(keys[0]).not.toHaveProperty('d');
    const secret = Buffer.from(clientKey, 'hex').toString('base64url');
    expect(metadata.body).not.toContain(secret);
    for (const change of [
      { host: 'other.example.test' },
      { 'x-forwarded-host': 'other.example.test' },
      { 'x-forwarded-proto': 'http' },
      { 'x-forwarded-proto': 'https, http' },
      { origin: 'https://other.example.test' },
      { origin: 'null' },
    ]) {
      for (const url of [
        '/v1/me',
        '/mcp',
        '/connect',
        '/connect/callback',
        path,
      ]) {
        expect(
          (
            await app.inject({
              url,
              method: url === '/mcp' ? 'POST' : 'GET',
              headers: { ...auth, ...change },
            })
          ).statusCode,
        ).toBe(403);
      }
    }
    expect(
      (await app.inject({ url: '/v1/me', headers: auth })).statusCode,
    ).toBe(200);
    const client = new Client(
      { name: 'production-test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
          fetch: async (input, init) => {
            const request = new Request(input, init);
            const response = await app.inject({
              url: '/mcp',
              method: 'POST',
              headers: {
                ...Object.fromEntries(request.headers),
                ...auth,
                origin,
              },
              payload: await request.text(),
            });
            return new Response(response.body, {
              status: response.statusCode,
              headers: {
                'content-type': String(response.headers['content-type']),
              },
            });
          },
        }),
      );
      const mcp = await client.callTool({ name: 'whoami', arguments: {} });
      expect(mcp.structuredContent).toMatchObject({ environment: 'live' });
    } finally {
      await client.close();
    }
    const link = await app.inject({
      url: '/v1/accounts/connect',
      method: 'POST',
      headers: auth,
      payload: { brandId: d.brandId, network: 'bluesky' },
    });
    const url = new URL(link.json().connectUrl);
    expect(url.origin + url.pathname + url.search).toBe(origin + '/connect');
    const token = url.hash.slice(1);
    expect(token).toHaveLength(43);
    const page = await app.inject({ url: '/connect', headers });
    expect(page.body).toContain('location.hash');
    expect(page.body).not.toContain(token);
    expect(
      (await app.inject({ url: '/connect/' + token, headers })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: '/connect',
          method: 'POST',
          headers,
          payload: { token },
        })
      ).statusCode,
    ).toBe(403);
    const open = await app.inject({
      url: '/connect',
      method: 'POST',
      headers: { ...headers, origin },
      payload: { token },
    });
    expect(open.statusCode).toBe(200);
    expect(open.headers['set-cookie']).toContain(
      'HttpOnly; SameSite=Lax; Secure',
    );
    expect(open.json()).not.toHaveProperty('cookie');
    const cookie = String(open.headers['set-cookie']).split(';')[0]!;
    const payload = { token, csrf: open.json().csrf };
    const begin = await app.inject({
      url: '/connect',
      method: 'POST',
      headers: { ...headers, origin, cookie },
      payload,
    });
    expect(begin.statusCode, begin.body).toBe(200);
    expect(calls.clientId).toBe(metadata.json().client_id);
    expect(calls.redirectUri).toBe(origin + '/connect/callback');
    const callback =
      '/connect/callback?code=demo&iss=' +
      encodeURIComponent(issuer) +
      '&state=' +
      calls.state;
    expect((await app.inject({ url: callback, headers })).statusCode).toBe(400);
    expect(
      (await app.inject({ url: callback, headers: { ...headers, cookie } }))
        .statusCode,
    ).toBe(200);
    expect(calls.tokens).toBe(1);
    expect(calls.creates).toBe(0);
    const signed = () => {
      const token = calls.assertions.at(-1)!;
      const [head, body, signature] = token.split('.') as [
        string,
        string,
        string,
      ];
      const valid = verifySignature(
        'sha256',
        Buffer.from(head + '.' + body),
        {
          key: createPublicKey({ key: keys[0] as JsonWebKey, format: 'jwk' }),
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(signature, 'base64url'),
      );
      return {
        valid,
        ...JSON.parse(Buffer.from(body, 'base64url').toString('utf8')),
      };
    };
    // La red comprueba esta firma con la clave publicada.
    expect(calls.assertions).toHaveLength(2);
    expect(signed()).toMatchObject({
      valid: true,
      iss: metadata.json().client_id,
      aud: issuer,
    });

    const [account] = (
      await app.inject({ url: '/v1/accounts', headers: auth })
    ).json().data;
    expect(account).toMatchObject({ status: 'active' });
    expect(account).not.toHaveProperty('accessExpiresAt');
    const scope = {
      brandId: d.brandId,
      workspaceId: d.owner.workspaceId,
      environment: 'live' as const,
    };
    const age = (days: number) =>
      local.database.db.execute(
        sql`update social_credentials set updated_at=now()-${days}*interval '1 day' where social_account_id=${account.id}`,
      );
    const failures: unknown[] = [];
    const store = new TokenStore(local.database, app.get(SocialClients));
    const keep = () => store.keepAlive((error) => failures.push(error));
    await age(29);
    await keep();
    expect(calls.tokens).toBe(1);
    await age(31);
    await keep();
    await keep();
    expect(calls.tokens).toBe(2);
    expect(calls.assertions).toHaveLength(3);
    expect(signed().valid).toBe(true);
    expect(failures).toEqual([]);

    // Cambiar la clave no se puede reintentar: la cuenta pide otro consentimiento sin llamar a la red.
    const rotated = new BlueskyClient(
      app.get(DIRECT_SDK),
      origin,
      credentialKey,
      randomBytes(32).toString('hex'),
    );
    const outside = vi.spyOn(rotated, 'transport');
    const later = new TokenStore(local.database, new SocialClients([rotated]));
    const ticket = await later.get(scope, account.id);
    await expect(later.get(scope, account.id, ticket)).rejects.toThrow();
    expect(outside).not.toHaveBeenCalled();
    expect(
      (
        await app.inject({ url: '/v1/accounts/' + account.id, headers: auth })
      ).json().status,
    ).toBe('reconnect_required');
  } finally {
    await app.close();
  }
});

it('el borrado de cuenta purga el consentimiento cifrado y permite conectar la misma identidad con otro ID', async () => {
  const { scope, accountId, key, brandId, calls } = await live();
  const target = { scope: 'account' as const, id: accountId };
  const preview = await operateErasure(local.database, {
    ...target,
    operation: 'planErasure',
  });
  if (!('confirmation' in preview)) throw Error('missing plan');
  await operateErasure(local.database, {
    ...target,
    operation: 'erase',
    confirmation: preview.confirmation,
    reference: randomUUID(),
    acceptUnknown: false,
  });
  const db = local.database.db;
  expect(
    (
      await db.execute(
        sql`select id from social_credentials where social_account_id=${accountId}`,
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (
      await db.execute(
        sql`select id from connect_sessions where social_account_id=${accountId}`,
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (
      await db.execute(
        sql`select active_accounts from subscription_allocations where workspace_id=${scope.workspaceId}`,
      )
    ).rows[0],
  ).toMatchObject({ active_accounts: 0 });
  const reconnect = await link(key, brandId);
  await reconnect.confirm();
  await reconnect.callback(
    pilotOrigin +
      '/connect/callback?code=sample&iss=' +
      encodeURIComponent(issuer) +
      '&state=' +
      calls.state,
  );
  const next = (await reconnect.status()).json();
  expect(next.accountId).toBeTruthy();
  expect(next.accountId).not.toBe(accountId);
});

it('vacía el espacio live con una entrega pendiente y conserva el pago y el consumo confirmado', async () => {
  const d = await liveJob(true);
  const { workspaceId, subscriptionId } = d.owner;
  const commercial = (body: object) =>
    recordCommercial(
      local.database,
      commercialCommand.parse({ ...body, reference: randomUUID() }),
    );
  await commercial({ operation: 'fundWelcome', amountCents: 1000 });
  await commercial({ operation: 'reserveWelcome', subscriptionId });
  await commercial({
    operation: 'payment',
    subscriptionId,
    mode: 'activate',
    plan: 'Builder',
    amountCents: 900,
    distribution: [
      {
        workspaceId,
        accounts: 5,
        publications: 300,
        storageBytes: 10 * 1024 ** 3,
        bonusMicros: 0,
      },
    ],
  });
  const resolver = vi
    .spyOn(webhookTransport, 'resolve')
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  const hook = await create(d.key, 'webhook-endpoints', {
    brandId: d.brandId,
    url: 'https://receiver.example.org/private',
    events: ['publication.published'],
  }).finally(() => resolver.mockRestore());
  const published = await d.enqueue();
  await published.run();
  expect((await published.detail()).status).toBe('published');
  const queued = await d.enqueue();
  const db = local.database.db;
  const payments = async () =>
    (
      await db.execute(
        sql`select * from commercial_ledger where subscription_id=${subscriptionId} order by id`,
      )
    ).rows;
  const before = await payments();
  expect(before.length).toBeGreaterThan(0);
  const target = { scope: 'workspace' as const, id: workspaceId };
  const preview = await operateErasure(local.database, {
    ...target,
    operation: 'planErasure',
  });
  if (!('confirmation' in preview)) throw Error('missing plan');
  expect(preview.found).toMatchObject({
    images: 1,
    stillOnNetworks: 1,
    toCancel: 1,
    webhooks: 1,
  });
  await operateErasure(local.database, {
    ...target,
    operation: 'erase',
    reference: randomUUID(),
    confirmation: preview.confirmation,
    acceptUnknown: false,
  });
  await queued.run();
  expect(d.calls.creates).toBe(1);
  expect(
    (
      await db.execute(
        sql`select status,url,secret_ciphertext from webhook_endpoints where id=${hook.id}`,
      )
    ).rows[0],
  ).toEqual({
    status: 'revoked',
    url: 'https://erased.invalid/',
    secret_ciphertext: null,
  });
  expect(
    (
      await db.execute(
        sql`select id from webhook_deliveries where workspace_id=${workspaceId}`,
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (
      await db.execute(
        sql`select used,reserved,active_accounts,occupied_bytes::int from subscription_allocations where workspace_id=${workspaceId}`,
      )
    ).rows[0],
  ).toEqual({ used: 1, reserved: 0, active_accounts: 0, occupied_bytes: 0 });
  expect(await payments()).toEqual(before);
});

it('una transferencia abierta impide el borrado y la copia entregada queda en el espacio de destino', async () => {
  const origin = await liveJob(true);
  const destination = await fixture('live');
  const transfer = await proposeBrand(origin, destination);
  const target = { scope: 'workspace' as const, id: origin.owner.workspaceId };
  const preview = await operateErasure(local.database, {
    ...target,
    operation: 'planErasure',
  });
  if (!('confirmation' in preview)) throw Error('missing plan');
  const erase = (confirmation: string) =>
    operateErasure(local.database, {
      ...target,
      operation: 'erase',
      confirmation,
      reference: randomUUID(),
      acceptUnknown: false,
    });
  await expect(erase(preview.confirmation)).rejects.toMatchObject({
    code: 'erasure_transfer_open',
  });
  expect((await transfer.accept()).json().status).toBe('accepted');
  await transfer.prepare();
  await transfer.complete();
  const next = await operateErasure(local.database, {
    ...target,
    operation: 'planErasure',
  });
  if (!('confirmation' in next)) throw Error('missing plan');
  await erase(next.confirmation);
  expect(await brandStatus(transfer.destinationId)).toBe('active');
  const copies = await local.database.db.execute(
    sql`select id from media_assets where brand_id=${transfer.destinationId} and status='ready' and payload is not null`,
  );
  expect(copies.rowCount).toBe(1);
});
