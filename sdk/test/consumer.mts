import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TwoPost, TwoPostError, verifyWebhook, type Input } from '@2post/sdk';

type Tenant = {
  workspaceId: string;
  brandId: string;
  key: string;
  integration: string;
};
const origin = process.env.API!;
const tenants = JSON.parse(process.env.TENANTS!) as [Tenant, Tenant];
const [first, second] = tenants;
assert.equal(new URL(origin).hostname, '127.0.0.1');
for (const t of tenants) {
  for (const apiKey of [t.key, t.integration]) {
    assert.ok(apiKey.startsWith('2p_test_'));
    const me = await new TwoPost({ origin, apiKey }).request(
      'getCurrentContext',
    );
    assert.equal(me.data.environment, 'test');
  }
}
const { workspaceId, brandId, key: apiKey } = first;
const body: Input<'publish'>['body'] = {
  brandId,
  content: { text: 'Mi primera publicación' },
  targets: [{ network: 'bluesky' }],
};
const intent = randomUUID();
let acceptedId: string | undefined;
let attempts = 0;
const client = new TwoPost({
  origin,
  apiKey,
  fetch: async (url, init) => {
    const response = await fetch(url, init);
    if (
      new URL(url instanceof Request ? url.url : url).pathname === '/v1/publish'
    ) {
      assert.equal(new Headers(init?.headers).get('Idempotency-Key'), intent);
      assert.equal(
        new Headers(init?.headers).get('X-Workspace-Id'),
        workspaceId,
      );
      if (++attempts === 1) {
        acceptedId = (await response.json()).publications[0].id;
        throw new Error('Simular pérdida de la primera respuesta');
      }
    }
    return response;
  },
});
const check = await client.request('validate_direct', { body, workspaceId });
assert.equal(check.data.decision, 'direct');
assert.equal(check.data.includedUnitsTotal, 0);
const receipt = await client.request('publish', {
  body,
  workspaceId,
  idempotencyKey: intent,
});
if (receipt.kind === 'pending')
  throw Error(
    'Se esperaba envío directo, pendiente ' + receipt.data.approvalId,
  );
const id = receipt.data.publications[0]!.id;
assert.equal(acceptedId, id);
assert.equal(attempts, 2);
const status = await client.request('get_publication', {
  path: { publicationId: id },
});
assert.equal(status.data.id, id);
const draft = await client.request('create_post', {
  body: { brandId, content: body.content },
});
const path = { postId: draft.data.id };
const detail = await client.request('get_post', { path });
assert.ok(detail.etag);
const update = {
  path,
  ifMatch: detail.etag,
  body: { content: { text: 'Otra versión' } },
};
await client.request('update_post', update);
await assert.rejects(
  client.request('update_post', update),
  (e) =>
    e instanceof TwoPostError &&
    e.status === 412 &&
    e.code === 'precondition_failed' &&
    !!e.requestId,
);
const page = await client.request('list_posts', {
  query: { brandId, limit: 1 },
});
assert.ok(page.data.nextCursor);
const more = await client.request('list_posts', {
  query: { brandId, limit: 1, cursor: page.data.nextCursor },
});
assert.notEqual(more.data.data[0]!.id, page.data.data[0]!.id);

const waiting = await new TwoPost({ origin, apiKey: second.key }).request(
  'publish',
  {
    workspaceId: second.workspaceId,
    idempotencyKey: randomUUID(),
    body: { ...body, brandId: second.brandId },
  },
);
assert.equal(waiting.kind, 'pending');
assert.ok(waiting.data.approvalId);

const manager = (t: Tenant) => new TwoPost({ origin, apiKey: t.integration });
const start = async (t: Tenant, reconnectAccountId?: string) =>
  (
    await manager(t).request('create_connect_link', {
      workspaceId: t.workspaceId,
      body: { brandId: t.brandId, network: 'bluesky', reconnectAccountId },
    })
  ).data;
const [one, two] = await Promise.all(tenants.map((t) => start(t)));
assert.ok(one && two);
await assert.rejects(
  manager(second).request('get_connect_session', {
    path: { sessionId: one.id },
  }),
  (e) => e instanceof TwoPostError && e.status === 404,
);
async function authorize(
  link: Awaited<ReturnType<typeof start>>,
  profile: 'first' | 'second',
) {
  // El consentimiento simulado ocurre en el navegador, fuera del SDK y sin la API key.
  const url = new URL(link.connectUrl);
  const browserOrigin = 'http://localhost:' + new URL(origin).port;
  assert.equal(url.origin, browserOrigin);
  const screen = await fetch(url, { redirect: 'error' });
  const csrf = /csrf:'([a-f0-9]+)'/.exec(await screen.text())![1]!;
  const cookie = screen.headers.get('set-cookie')!.split(';')[0]!;
  const confirmation = await fetch(url, {
    method: 'POST',
    headers: {
      origin: browserOrigin,
      cookie,
      'content-type': 'application/json',
    },
    redirect: 'error',
    body: JSON.stringify({ csrf, profile }),
  });
  const callback = new URL((await confirmation.json()).redirect);
  assert.equal(callback.origin, browserOrigin);
  return fetch(callback, { headers: { cookie }, redirect: 'error' });
}
async function consent(t: Tenant, link: Awaited<ReturnType<typeof start>>) {
  assert.ok((await authorize(link, 'first')).ok);
  const api = manager(t);
  const session = await api.request('get_connect_session', {
    path: { sessionId: link.id },
    workspaceId: t.workspaceId,
  });
  assert.equal(session.data.status, 'completed');
  const accountId = session.data.accountId!;
  const { data } = await api.request('get_account', {
    path: { accountId },
    workspaceId: t.workspaceId,
  });
  assert.equal(data.id, accountId);
  assert.equal(data.workspaceId, t.workspaceId);
  assert.equal(data.brandId, t.brandId);
  assert.equal(data.environment, 'test');
  assert.equal(data.network, 'bluesky');
  assert.equal(data.status, 'active');
  return accountId;
}
const original = await consent(first, one);
assert.notEqual(original, await consent(second, two));
const reconnect = await start(first, original);
assert.equal((await authorize(reconnect, 'second')).status, 409);
const failed = await manager(first).request('get_connect_session', {
  workspaceId: first.workspaceId,
  path: { sessionId: reconnect.id },
});
assert.equal(failed.data.status, 'failed');
assert.equal(failed.data.error, 'account_mismatch');
assert.equal(failed.data.accountId, undefined);

let calls = 0;
const limited = new TwoPost({
  origin,
  apiKey,
  fetch: async () => {
    calls++;
    return Response.json(
      {
        error: {
          code: 'new_code',
          requestId: 'req',
          details: { limit: 1 },
          retryable: true,
          message: 'Límite',
        },
      },
      { status: 429, headers: { 'retry-after': '65' } },
    );
  },
});
await assert.rejects(
  limited.request('getCurrentContext'),
  (e) =>
    e instanceof TwoPostError &&
    e.retryAfter === 65 &&
    e.code === 'new_code' &&
    e.details?.limit === 1 &&
    e.retryable,
);
assert.equal(calls, 1);
let throttled = 0;
const bounded = new TwoPost({
  origin,
  apiKey,
  maxRetries: 1,
  fetch: async () => {
    throttled++;
    return new Response(null, { status: 429, headers: { 'retry-after': '0' } });
  },
});
await assert.rejects(bounded.request('getCurrentContext'), TwoPostError);
assert.equal(throttled, 2);
assert.throws(
  () => new TwoPost({ origin: 'http://example.org', apiKey }),
  TypeError,
);
let lost = 0;
const secrets = new TwoPost({
  origin,
  apiKey,
  fetch: async () => {
    lost++;
    throw Error('Sin respuesta');
  },
});
await assert.rejects(
  secrets.request('create_webhook', {
    idempotencyKey: randomUUID(),
    body: {
      brandId,
      url: 'https://example.org/inbox',
      events: ['publication.published'],
    },
  }),
  TwoPostError,
);
assert.equal(lost, 1);
const hook = JSON.parse(process.env.WEBHOOK!) as {
  body: string;
  signature: string;
  eventId: string;
  previous: string;
  current: string;
  now: number;
};
const raw = Buffer.from(hook.body);
const { signature, eventId, current, previous, now } = hook;
for (const offset of [-300, 300]) {
  assert.equal(
    verifyWebhook(raw, signature, eventId, [current], now + offset * 1000).id,
    eventId,
  );
}
for (const offset of [-301, 301]) {
  assert.throws(() =>
    verifyWebhook(raw, signature, eventId, [current], now + offset * 1000),
  );
}
assert.throws(() => verifyWebhook(raw, signature, eventId, []));
assert.throws(() =>
  verifyWebhook(raw, signature, eventId, [current], Number.NaN),
);
for (const valid of [[current], [previous], [previous, current]]) {
  const event = verifyWebhook(raw, signature, eventId, valid);
  assert.equal(event.workspaceId, workspaceId);
  assert.equal(event.brandId, brandId);
}
assert.throws(() =>
  verifyWebhook(Buffer.concat([raw, Buffer.from(' ')]), signature, eventId, [
    current,
  ]),
);
assert.throws(() => verifyWebhook(raw, signature, randomUUID(), [current]));
assert.throws(() =>
  verifyWebhook(raw, signature, eventId, ['whsec_' + randomUUID()]),
);
// Contratos negativos comprobados por tsc, sin ejecutarlos.
export async function invalidCalls() {
  // @ts-expect-error Publicar exige una intención persistente.
  await client.request('publish', { body });
  // @ts-expect-error Una edición exige If-Match.
  await client.request('update_post', { path, body: update.body });
  // @ts-expect-error El selector de ruta es obligatorio.
  await client.request('get_post');
}

console.log(id);
