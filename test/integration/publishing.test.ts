import { Client as PgClient } from 'pg';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import {
  AppLogger,
  Execution,
  Scheduler,
  SimulatedGateway,
  expireReviews,
  createApiApplication,
  loadConfig,
} from '../helpers/compiled.js';
import type { PgBoss } from 'pg-boss';
import type { Job } from '../../src/adapters/postgres/publishing/execution.js';
import { noisyPhoto, sourcePhoto } from '../helpers/photo.js';
import { passkey } from '../helpers/passkey.js';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(async () => {
  await local?.close();
});
type Body = Record<string, unknown>;
async function rest(
  key: string,
  path: string,
  body?: Body,
  intent?: string,
  method = body ? 'POST' : 'GET',
  headers: Record<string, string> = {},
) {
  return local.app.inject({
    method: method as 'POST' | 'GET' | 'PATCH' | 'DELETE' | 'PUT',
    url: '/v1/' + path,
    headers: {
      authorization: 'Bearer ' + key,
      ...(intent ? { 'idempotency-key': intent } : {}),
      ...headers,
    },
    payload: body,
  });
}
async function demo() {
  const owner = await local.bootstrap('Davion', randomUUID() + '@example.test');
  const d = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in d)) throw new Error('invitation');
  const key = d.key.secret,
    admin = owner.test.secret;
  const accounts = (await rest(key, 'accounts')).json<{
    data: { id: string; network: string }[];
  }>().data;
  const id = (network: string) =>
    accounts.find((a) => a.network === network)!.id;
  const brandId = d.brandId;
  return {
    owner,
    admin,
    key,
    agentId: d.key.agentId!,
    brandId,
    x: id('x'),
    blue: id('bluesky'),
    body: {
      brandId,
      content: { text: '  Café ☕️  ' },
      targets: [{ network: 'x' }, { network: 'bluesky' }],
    },
  };
}
async function connect(key: string) {
  const client = new Client(
    { name: 'pilot', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  return client;
}
async function counts(brandId: string) {
  const result = await local.database.db.execute(sql`select
 (select count(*)::int from posts where brand_id=${brandId}) posts,
 (select count(*)::int from approval_requests where brand_id=${brandId}) approvals,
 (select count(*)::int from publications where brand_id=${brandId}) publications,
 (select count(*)::int from publication_revisions where brand_id=${brandId}) revisions,
 (select count(*)::int from outbox where brand_id=${brandId}) jobs,
 (select count(*)::int from idempotency_records where brand_id=${brandId}) receipts`);
  return result.rows[0];
}
it('previews without effects, commits once and replays the exact API response via MCP', async () => {
  const { key, body, brandId, owner } = await demo();
  const before = await counts(brandId);
  const check = await rest(key, 'publish/validate', body);
  expect(check.json()).toMatchObject({
    decision: 'direct',
    includedUnitsTotal: 0,
    xTotalMicros: 0,
    simulatedXTotalMicros: 20000,
  });
  expect((await rest(key, 'publish', body)).statusCode).toBe(400);
  const invalid = await rest(
    key,
    'publish',
    { ...body, overrides: { bluesky: { text: 'a'.repeat(301) } } },
    randomUUID(),
  );
  expect(invalid.json()).toMatchObject({
    error: {
      code: 'content_invalid_for_network',
      details: { index: 1, length: 301 },
    },
  });
  expect(await counts(brandId)).toEqual(before);
  const idempotencyKey = randomUUID();
  const first = await rest(key, 'publish', body, idempotencyKey);
  expect(first.statusCode, first.body).toBe(202);
  const result = first.json<{
    postId: string;
    publications: { id: string }[];
  }>();
  expect(result.publications).toHaveLength(2);
  const client = await connect(key);
  try {
    const replay = await client.callTool({
      name: 'publish',
      arguments: { ...body, idempotencyKey },
    });
    expect(replay.structuredContent).toEqual(result);
  } finally {
    await client.close();
  }
  expect(
    (
      await rest(
        key,
        'publish',
        { ...body, content: { text: 'new' } },
        idempotencyKey,
      )
    ).json().error.code,
  ).toBe('idempotency_key_reused');
  expect(
    (
      await rest(
        key,
        'posts/' + result.postId + '/publish',
        { targets: body.targets, postVersion: 1 },
        idempotencyKey,
      )
    ).json().error.code,
  ).toBe('idempotency_key_reused');
  expect(await counts(brandId)).toMatchObject({
    posts: 1,
    publications: 2,
    revisions: 2,
    jobs: 2,
    receipts: 1,
  });
  const path = 'publications/' + result.publications[0]!.id;
  expect((await rest(key, path)).json()).toMatchObject({
    status: 'queued',
    snapshot: { content: body.content },
  });
  expect((await rest(owner.live.secret, path)).statusCode).toBe(404);
  const other = await demo();
  expect((await rest(other.key, path)).statusCode).toBe(404);
  expect((await rest(other.key, 'posts/' + result.postId)).statusCode).toBe(
    404,
  );
});
it('resolves saved content by field, freezes mixed schedules and protects edits by version', async () => {
  const { key, brandId, x, blue } = await demo();
  const draft = await rest(key, 'posts', {
    brandId,
    content: { text: 'base' },
    overrides: { x: { text: 'X' } },
    targets: [
      { accountId: x, content: { media: [] } },
      { accountId: blue, content: { text: 'cuenta' } },
    ],
  });
  expect(draft.statusCode, draft.body).toBe(201);
  const { id: postId } = draft.json<{ id: string }>();
  const path = 'posts/' + postId;
  const client = await connect(key);
  const scheduledAt = new Date(Date.now() + 86400000).toISOString();
  const plan = {
    postVersion: 1,
    scheduledAt,
    timeZone: 'UTC',
    targets: [
      { accountId: x },
      { accountId: blue, scheduledAt: null, content: { text: 'Temporal' } },
    ],
  };
  try {
    const view = await client.callTool({
      name: 'validate_post',
      arguments: { postId, ...plan },
    });
    expect(view.structuredContent).toMatchObject({
      targets: [
        {
          content: { text: 'X' },
          contentSource: { text: 'network', media: 'account' },
          scheduledAt,
        },
        {
          content: { text: 'Temporal' },
          contentSource: { text: 'request' },
          scheduledAt: null,
        },
      ],
    });
    const idempotencyKey = randomUUID();
    const accepted = await client.callTool({
      name: 'schedule_post',
      arguments: { postId, ...plan, idempotencyKey },
    });
    expect(accepted.structuredContent).toMatchObject({
      publications: [{ status: 'scheduled' }, { status: 'queued' }],
    });
    const edit = await rest(
      key,
      path,
      { content: { text: 'new' }, targets: [], overrides: {} },
      undefined,
      'PATCH',
      { 'if-match': '"1"' },
    );
    expect(edit.json()).toMatchObject({
      version: 2,
      status: 'publishing',
      warnings: ['existing_publications_unchanged'],
    });
    expect(
      (await rest(key, path + '/schedule', plan, idempotencyKey)).json(),
    ).toEqual(accepted.structuredContent);
    expect(
      (await rest(key, path + '/schedule', plan, randomUUID())).json().error
        .code,
    ).toBe('post_version_conflict');
    expect(
      (
        await rest(
          key,
          path + '/schedule',
          { ...plan, postVersion: 2 },
          randomUUID(),
        )
      ).json().error.code,
    ).toBe('publication_already_active');
    expect(
      (await rest(key, path, undefined, undefined, 'DELETE')).statusCode,
    ).toBe(409);
  } finally {
    await client.close();
  }
});

function human(id: string, payload: Body) {
  return local.app.inject({
    method: 'POST',
    url: '/review/' + id,
    headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    payload,
  });
}
async function challenge(id: string, input: Body) {
  const r = await human(id, input);
  expect(r.statusCode, r.body).toBe(200);
  return r.json<{ options: { challenge: string } }>().options.challenge;
}
function issueTicket(brandId: string) {
  const result = spawnSync(process.execPath, ['dist/entrypoints/operator.js'], {
    input: JSON.stringify({ operation: 'enrollReviewer', brandId }),
    env: {
      NODE_ENV: 'test',
      API_KEY_PEPPER: local.pepper,
      OPERATOR_DATABASE_URL: local.url,
    },
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as {
    reviewerId: string;
    ticket: string;
  };
}
async function enrollment(brandId: string) {
  const user = passkey();
  const { reviewerId, ticket } = issueTicket(brandId);
  const input = { purpose: 'enroll', ticket };
  const nonce = await challenge(reviewerId, input);
  const registration = await human(reviewerId, {
    ...input,
    challenge: nonce,
    proof: user.register(nonce),
  });
  expect(registration.json()).toEqual({ registered: true });
  expect((await human(reviewerId, input)).statusCode).toBe(403);
  return user;
}
async function policyFixture() {
  const d = await demo();
  const path = 'brands/' + d.brandId + '/autonomy/' + d.agentId;
  const update = await rest(
    d.admin,
    path,
    { default: 'approval_required', accounts: { [d.x]: 'direct' } },
    undefined,
    'PUT',
    { 'if-match': '"1"' },
  );
  expect(update.statusCode, update.body).toBe(200);
  for (const action of ['approvals:read', 'approvals:review']) {
    const r = await rest(d.admin, 'grants', {
      action,
      brandId: d.brandId,
      agentId: d.agentId,
    });
    expect(r.statusCode).toBe(201);
  }
  return { ...d, path };
}

it('migra invitaciones de P1 una vez y respeta revocaciones y políticas editadas', async () => {
  const existing = await demo();
  const revoked = await demo();
  const edited = await policyFixture();
  const { db } = local.database;
  await db.execute(
    sql`delete from agent_brand_policies where brand_id in (${existing.brandId},${revoked.brandId})`,
  );
  await db.execute(sql`update access_grants set revoked_at=now(), updated_at=now(), version=version+1
    where brand_id=${revoked.brandId} and action in ('publish','schedule')`);
  const migration = sql.raw(
    readFileSync('db/migrations/0004_demo_invitation_policy.sql', 'utf8'),
  );
  await db.execute(migration);
  await db.execute(migration);
  expect(
    (await rest(existing.key, 'publish/validate', existing.body)).json()
      .decision,
  ).toBe('direct');
  expect(
    (await rest(edited.key, 'publish/validate', edited.body)).json().decision,
  ).toBe('approval_required');
  const events =
    await db.execute(sql`select p.brand_id from audit_events a join agent_brand_policies p on p.id=a.resource_id
    where a.action='demo_policy_initialized' and p.brand_id in (${existing.brandId},${revoked.brandId},${edited.brandId})`);
  expect(events.rows).toEqual([{ brand_id: existing.brandId }]);
});

function sha256(dataUrl: string) {
  const [type, data] = dataUrl.split(';base64,');
  expect(type).toBe('data:image/jpeg');
  return createHash('sha256')
    .update(Buffer.from(data!, 'base64'))
    .digest('hex');
}
async function proof(
  user: ReturnType<typeof passkey>,
  approvalId: string,
  decision: string,
  mediaId?: string,
) {
  const read = { purpose: 'view' };
  const nonce = await challenge(approvalId, read);
  expect(
    (
      await human(approvalId, {
        ...read,
        challenge: nonce,
        proof: user.verify(nonce, false),
      })
    ).statusCode,
  ).toBe(403);
  const view = await human(approvalId, {
    ...read,
    challenge: nonce,
    proof: user.verify(nonce),
  });
  expect(view.json()).toMatchObject({
    brand: 'Demo',
    targets: [{ autonomy: 'direct' }, { autonomy: 'approval_required' }],
  });
  if (mediaId) {
    for (const { image } of view.json().targets)
      expect(sha256(view.json().images[image.sha256])).toBe(image.sha256);
    expect(view.json().targets[1].content.media).toEqual([
      { mediaId, altText: 'Tierra' },
    ]);
  }
  const body = {
    ticket: view.json<{ ticket: string }>().ticket,
    purpose: decision,
    ...(decision === 'rejected' ? { reason: 'Editar el texto' } : {}),
  };
  const next = await challenge(approvalId, body);
  return { ...body, challenge: next, proof: user.verify(next) };
}
it('requires human user verification for the exact mixed batch and accepts only once', async () => {
  const { key, brandId, body, x, blue } = await policyFixture();
  const user = await enrollment(brandId);
  const scheduledAt = new Date(Date.now() + 3600000).toISOString();
  const mediaId = await uploadPhoto(key, brandId);
  const payload = {
    ...body,
    content: { ...body.content, media: [{ mediaId, altText: 'Tierra' }] },
    targets: [
      { accountId: x, scheduledAt: null },
      { accountId: blue, scheduledAt },
    ],
  };
  const intent = randomUUID();
  const result = await rest(key, 'publish', payload, intent);
  expect(result.json()).toMatchObject({ status: 'pending' });
  const { approvalId } = result.json<{ approvalId: string }>();
  expect(await counts(brandId)).toMatchObject({
    jobs: 0,
    publications: 0,
    approvals: 1,
  });
  const client = await connect(key);
  try {
    const review = await client.callTool({
      name: 'review_approval',
      arguments: { approvalId, idempotencyKey: randomUUID() },
    });
    expect(review.structuredContent).toMatchObject({
      reviewUrl: expect.stringContaining('/review/' + approvalId),
    });
  } finally {
    await client.close();
  }
  expect(
    (
      await rest(
        key,
        'approvals/' + approvalId + '/review',
        { decision: 'approved' },
        randomUUID(),
      )
    ).statusCode,
  ).toBe(422);
  const choice = await proof(user, approvalId, 'approved', mediaId);
  expect(
    (await human(approvalId, { ...choice, purpose: 'rejected', reason: 'no' }))
      .statusCode,
  ).toBe(403);
  const calls = await Promise.all([
    human(approvalId, choice),
    human(approvalId, choice),
  ]);
  expect(calls.map((r) => r.statusCode).sort((a, b) => a - b)).toEqual([
    200, 403,
  ]);
  expect((await rest(key, 'approvals/' + approvalId)).json()).toMatchObject({
    status: 'approved',
    publications: expect.arrayContaining([
      { id: expect.any(String), accountId: blue },
    ]),
  });
  const approved = (await rest(key, 'approvals?status=approved')).json().data;
  expect(approved).toMatchObject([
    { id: approvalId, decision: { status: 'approved' } },
  ]);
  expect(approved[0].publications).toHaveLength(2);
  expect((await rest(key, 'publish', payload, intent)).json()).toEqual(
    result.json(),
  );
  expect(await counts(brandId)).toMatchObject({
    jobs: 2,
    revisions: 2,
    publications: 2,
  });
});
it('requests from MCP and starts a human rejection via REST without dispatch', async () => {
  const { key, brandId, body } = await policyFixture();
  const user = await enrollment(brandId);
  const client = await connect(key);
  try {
    const request = await client.callTool({
      name: 'publish',
      arguments: { ...body, idempotencyKey: randomUUID() },
    });
    const id = (request.structuredContent as { approvalId: string }).approvalId;
    expect(
      (await rest(key, 'approvals/' + id + '/review', {}, randomUUID())).json()
        .status,
    ).toBe('pending');
    const choice = await proof(user, id, 'rejected');
    expect((await human(id, choice)).json()).toMatchObject({
      status: 'rejected',
    });
    expect((await rest(key, 'approvals/' + id)).json().decision.reason).toBe(
      'Editar el texto',
    );
    expect(await counts(brandId)).toMatchObject({
      jobs: 0,
      publications: 0,
      posts: 1,
    });
  } finally {
    await client.close();
  }
});
it('blocks draft-only accounts, rejects stale policies and invalidates edits and revocations', async () => {
  const { admin, key, path, brandId, body, agentId, blue } =
    await policyFixture();
  const first = await rest(key, 'publish', body, randomUUID());
  const { postId, approvalId } = first.json<{
    postId: string;
    approvalId: string;
  }>();
  const version = { 'if-match': '"1"' };
  await rest(
    key,
    'posts/' + postId,
    { content: { text: 'edited' } },
    undefined,
    'PATCH',
    version,
  );
  expect((await rest(key, 'approvals/' + approvalId)).json().status).toBe(
    'invalidated',
  );
  const restrict = { default: 'direct', accounts: { [blue]: 'draft_only' } };
  expect(
    (await rest(admin, path, restrict, undefined, 'PUT', version)).statusCode,
  ).toBe(412);
  expect(
    (await rest(admin, path, restrict, undefined, 'PUT', { 'if-match': '"2"' }))
      .statusCode,
  ).toBe(200);
  expect(
    (await rest(key, 'publish/validate', body, randomUUID())).json().decision,
  ).toBe('blocked');
  expect(
    (await rest(key, 'publish', body, randomUUID())).json().error.code,
  ).toBe('draft_only');
  expect(
    (
      await rest(
        admin,
        path,
        { default: 'approval_required' },
        undefined,
        'PUT',
        { 'if-match': '"3"' },
      )
    ).statusCode,
  ).toBe(200);
  const next = (await rest(key, 'publish', body, randomUUID())).json<{
    approvalId: string;
  }>();
  const grants = (await rest(admin, 'grants')).json<{
    data: { action: string; id: string; agentId: string }[];
  }>();
  const grant = grants.data.find(
    (g) => g.action === 'publish' && g.agentId === agentId,
  )!;
  await rest(admin, 'grants/' + grant.id, undefined, undefined, 'DELETE');
  expect(
    (await rest(key, 'approvals/' + next.approvalId)).json(),
  ).toMatchObject({ status: 'invalidated' });
  expect(await counts(brandId)).toMatchObject({
    publications: 0,
    jobs: 0,
    receipts: 2,
  });
});
it('expires the entire batch at the earliest cutoff and supports withdrawal', async () => {
  const { key, body, brandId } = await policyFixture();
  const request = async () =>
    (
      await rest(
        key,
        'publish',
        {
          ...body,
          scheduledAt: new Date(Date.now() + 7200000).toISOString(),
          targets: [
            { network: 'x', scheduledAt: null },
            { network: 'bluesky' },
          ],
        },
        randomUUID(),
      )
    ).json<{ approvalId: string; expiresAt: string }>();
  const a = await request();
  expect(Date.parse(a.expiresAt) - Date.now()).toBeGreaterThan(7100000);
  await local.database.db.execute(
    sql`update approval_requests set expires_at=clock_timestamp()-interval '1 ms',version=version+1,updated_at=clock_timestamp() where id=${a.approvalId}`,
  );
  expect((await rest(key, 'approvals/' + a.approvalId)).json().status).toBe(
    'expired',
  );
  const b = await request();
  expect(
    (
      await rest(
        key,
        'approvals/' + b.approvalId + '/withdraw',
        {},
        randomUUID(),
      )
    ).json().status,
  ).toBe('withdrawn');
  expect(await counts(brandId)).toMatchObject({ jobs: 0, publications: 0 });
});
it('serializes concurrent requests, hides drafts with withheld targets and filters before paging', async () => {
  const { key, admin, agentId, body, brandId, x, blue } = await demo();
  const token = randomUUID();
  const responses = await Promise.all([
    rest(key, 'publish', body, token),
    rest(key, 'publish', body, token),
  ]);
  expect(responses.some((r) => r.statusCode === 202)).toBe(true);
  for (const r of responses) expect([202, 409]).toContain(r.statusCode);
  const replay = await rest(key, 'publish', body, token);
  expect(replay.statusCode).toBe(202);
  expect(await counts(brandId)).toMatchObject({ publications: 2, posts: 1 });
  const grants = (await rest(admin, 'grants')).json<{
    data: { action: string; id: string; agentId: string }[];
  }>();
  const read = grants.data.find(
    (g) => g.agentId === agentId && g.action === 'accounts:read',
  )!;
  for (const text of ['uno', 'dos', 'tres'])
    await rest(key, 'posts', { brandId, content: { text } });
  const first = (await rest(key, 'posts?limit=2')).json<{
    nextCursor: string;
    data: { id: string }[];
  }>();
  expect(first.data).toHaveLength(2);
  expect(
    (await rest(key, 'posts?limit=2&cursor=' + first.nextCursor)).json().data,
  ).toHaveLength(2);
  expect(
    (await rest(key, 'posts?status=draft&cursor=' + first.nextCursor)).json()
      .error.code,
  ).toBe('invalid_cursor');
  await rest(admin, 'grants/' + read.id, undefined, undefined, 'DELETE');
  await rest(admin, 'grants', {
    brandId,
    agentId,
    action: 'accounts:read',
    accountId: x,
  });
  expect(
    (await rest(key, 'posts?cursor=' + first.nextCursor)).json().error.code,
  ).toBe('invalid_cursor');
  expect((await rest(key, 'posts')).json().data).toHaveLength(3);
  expect((await rest(key, 'publications')).json().data).toHaveLength(1);
  expect((await rest(key, 'publish', body, token)).statusCode).toBe(403);
  expect(
    (
      await rest(
        key,
        'publish',
        { ...body, targets: [{ accountId: blue }] },
        randomUUID(),
      )
    ).statusCode,
  ).toBe(403);
});
it('keeps account IDs across default changes, rejects duplicate targets and never substitutes a hidden default', async () => {
  const { admin, key, body, brandId, x, agentId } = await demo();
  const first = await rest(key, 'posts', {
    brandId,
    content: body.content,
    targets: [{ accountId: x }],
  });
  const draft = first.json<{ id: string }>();
  const created = await rest(admin, 'test/accounts', {
    brandId,
    network: 'x',
    behavior: 'timeout_unknown',
  });
  expect(created.json()).toMatchObject({ isDefault: false });
  const second = created.json<{ id: string }>().id;
  const mark = await rest(
    admin,
    'accounts/' + second,
    { isDefault: true },
    undefined,
    'PATCH',
    { 'if-match': '"1"' },
  );
  expect(mark.json()).toMatchObject({ isDefault: true });
  expect((await rest(key, 'posts/' + draft.id)).json().targets).toEqual([
    { accountId: x },
  ]);
  const duplicate = {
    ...body,
    targets: [{ network: 'x' }, { accountId: second }],
  };
  expect(
    (await rest(key, 'publish', duplicate, randomUUID())).json().error.code,
  ).toBe('duplicate_target');
  const both = {
    ...body,
    targets: [
      { network: 'x' },
      { accountId: x, content: { text: 'otra cuenta' } },
    ],
  };
  expect(
    (await rest(key, 'publish/validate', both)).json().targets,
  ).toMatchObject([{ accountId: second }, { accountId: x }]);
  const grants = (await rest(admin, 'grants')).json<{
    data: { id: string; action: string }[];
  }>();
  await rest(
    admin,
    'grants/' + grants.data.find((g) => g.action === 'accounts:read')!.id,
    undefined,
    undefined,
    'DELETE',
  );
  await rest(admin, 'grants', {
    agentId,
    brandId,
    action: 'accounts:read',
    accountId: x,
  });
  const hidden = await rest(key, 'publish', both, randomUUID());
  expect(hidden.json()).toMatchObject({
    error: {
      code: 'account_selection_required',
      details: { candidates: [{ id: x }] },
    },
  });
  expect(hidden.body).not.toContain(second);
  expect(await counts(brandId)).toMatchObject({
    posts: 1,
    publications: 0,
    jobs: 0,
  });
});
it('reprograma por MCP, cancela por REST y protege el resto de destinos y sus revisiones', async () => {
  const d = await demo();
  const at = new Date(Date.now() + 3600000).toISOString();
  const later = new Date(Date.now() + 7200000).toISOString();
  const r = await rest(
    d.key,
    'publish',
    { ...d.body, scheduledAt: at, timeZone: 'UTC' },
    randomUUID(),
  );
  const { publications, postId } = r.json<{
    publications: { id: string }[];
    postId: string;
  }>();
  const id = publications[0]!.id;
  const other = publications[1]!.id;
  const client = await connect(d.key);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain('resolve_publication');
    const key = randomUUID();
    const body = { scheduledAt: later, content: { text: 'Nuevo texto' } };
    const changed = await client.callTool({
      name: 'update_scheduled_publication',
      arguments: {
        publicationId: id,
        expectedVersion: 1,
        idempotencyKey: key,
        ...body,
      },
    });
    expect(changed.structuredContent).toMatchObject({
      id,
      status: 'scheduled',
      version: 2,
      contentVersion: 2,
      scheduledAt: later,
      snapshot: { timeZone: 'UTC', content: { text: 'Nuevo texto' } },
    });
    const patch = (token: string) =>
      rest(d.key, 'publications/' + id, body, token, 'PATCH', {
        'if-match': '"1"',
      });
    expect((await patch(key)).json()).toEqual(changed.structuredContent);
    expect((await patch(randomUUID())).statusCode).toBe(412);
    expect((await counts(d.brandId))?.revisions).toBe(3);
    const cancelKey = randomUUID();
    const cancelled = await rest(
      d.key,
      'publications/' + other + '/cancel',
      {},
      cancelKey,
    );
    expect(cancelled.json()).toMatchObject({
      id: other,
      status: 'cancelled',
      cancelReason: 'user_requested',
    });
    const replay = await client.callTool({
      name: 'cancel_publication',
      arguments: { publicationId: other, idempotencyKey: cancelKey },
    });
    expect(replay.structuredContent).toEqual(cancelled.json());
    expect((await rest(d.key, 'publications/' + id)).json()).toMatchObject({
      status: 'scheduled',
      version: 2,
    });
    const all = await client.callTool({
      name: 'cancel_post',
      arguments: { postId, idempotencyKey: randomUUID() },
    });
    expect(all.structuredContent).toMatchObject({
      results: expect.arrayContaining([
        expect.objectContaining({ publicationId: id, status: 'cancelled' }),
        expect.objectContaining({
          publicationId: other,
          status: 'not_cancellable',
        }),
      ]),
    });
  } finally {
    await client.close();
  }
});

it('mantiene el envío previo hasta aprobar el cambio e invalida la cancelación que pierde la carrera', async () => {
  const d = await demo();
  const user = await enrollment(d.brandId);
  const at = new Date(Date.now() + 3600000).toISOString();
  const later = new Date(Date.now() + 7200000).toISOString();
  const r = await rest(
    d.key,
    'publish',
    { ...d.body, scheduledAt: at },
    randomUUID(),
  );
  const id = r.json<{ publications: { id: string }[] }>().publications[0]!.id;
  const path = 'publications/' + id;
  const policy = await rest(
    d.admin,
    'brands/' + d.brandId + '/autonomy/' + d.agentId,
    { default: 'approval_required' },
    undefined,
    'PUT',
    { 'if-match': '"1"' },
  );
  expect(policy.statusCode).toBe(200);
  const cancel = await rest(d.key, path + '/cancel', {}, randomUUID());
  const edit = await rest(
    d.key,
    path,
    { scheduledAt: later },
    randomUUID(),
    'PATCH',
    { 'if-match': '"1"' },
  );
  expect(cancel.statusCode).toBe(202);
  expect(edit.statusCode).toBe(202);
  expect((await rest(d.key, path)).json()).toMatchObject({
    scheduledAt: at,
    version: 1,
  });
  const approvalId = edit.json<{ approvalId: string }>().approvalId;
  const nonce = await challenge(approvalId, { purpose: 'view' });
  const view = await human(approvalId, {
    purpose: 'view',
    challenge: nonce,
    proof: user.verify(nonce),
  });
  expect(view.json()).toMatchObject({
    operation: 'update_scheduled_publication',
    publicationId: id,
    targets: [{ scheduledAt: later }],
  });
  const approve = {
    purpose: 'approved',
    ticket: view.json<{ ticket: string }>().ticket,
  };
  const next = await challenge(approvalId, approve);
  const result = await human(approvalId, {
    ...approve,
    challenge: next,
    proof: user.verify(next),
  });
  expect(result.json()).toMatchObject({ status: 'approved' });
  expect((await rest(d.key, path)).json()).toMatchObject({
    scheduledAt: later,
    version: 2,
  });
  const stale = cancel.json<{ approvalId: string }>().approvalId;
  const page = (await rest(d.admin, 'approvals')).json().data;
  expect(page).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: approvalId,
        status: 'approved',
        publications: [{ id, accountId: expect.any(String) }],
      }),
      expect.objectContaining({
        id: stale,
        status: 'invalidated',
        publications: [],
      }),
    ]),
  );
  expect((await rest(d.admin, 'approvals/' + stale)).json()).toMatchObject({
    status: 'invalidated',
  });
});
it('reproduce durante la actualización una respuesta de P2 sin añadir campos de ejecución', async () => {
  const d = await demo();
  const key = randomUUID();
  const first = await rest(d.key, 'publish', d.body, key);
  const legacy = first.json<{ publications: Record<string, unknown>[] }>();
  for (const p of legacy.publications) {
    for (const field of [
      'submissionGeneration',
      'contentVersion',
      'late',
      'lateBySeconds',
      'duplicateRiskAcknowledged',
      'generation',
      'errorCode',
      'externalId',
      'cancelReason',
    ])
      delete p[field];
    p.executionPhase = 'pending';
  }
  await local.database.db.execute(
    sql`update idempotency_records set response_json=${JSON.stringify(legacy)}::jsonb,version=version+1,updated_at=now() where brand_id=${d.brandId}`,
  );
  const replay = await rest(d.key, 'publish', d.body, key);
  expect(replay.statusCode).toBe(202);
  expect(replay.json()).toEqual(legacy);
  expect(await counts(d.brandId)).toMatchObject({
    publications: 2,
    jobs: 2,
    receipts: 1,
  });
});
async function uploadPhoto(key: string, brandId: string, payload?: Buffer) {
  const r = await local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + brandId,
    headers: { authorization: 'Bearer ' + key, 'content-type': 'image/jpeg' },
    payload: payload ?? (await sourcePhoto()),
  });
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ mediaId: string }>().mediaId;
}
async function lastRequest(keyId: string) {
  await local.database.db
    .execute(sql`insert into rate_limit_buckets(bucket,window_start,used)
  values(${'test:key:' + keyId},now()+interval '1 minute',119)
  on conflict(bucket) do update set used=119,window_start=excluded.window_start,updated_at=now(),version=rate_limit_buckets.version+1`);
}
async function expectKeyExhausted(key: string, keyId: string) {
  await local.database.db.execute(
    sql`update rate_limit_buckets set window_start=now()+interval '1 minute',updated_at=now(),version=version+1 where bucket=${'test:key:' + keyId}`,
  );
  const r = await rest(key, 'me');
  expect(r.statusCode).toBe(429);
  expect(r.headers['ratelimit-limit']).toBe('120');
}
it('permite la última subida REST del minuto y cuenta una sola solicitud', async () => {
  const { owner, brandId, admin } = await demo();
  await lastRequest(owner.test.id);
  await uploadPhoto(admin, brandId);
  await expectKeyExhausted(admin, owner.test.id);
});
it('cuenta la petición administrativa fallida aunque se revierta la operación', async () => {
  const { owner, admin } = await demo();
  await lastRequest(owner.test.id);
  const r = await rest(
    admin,
    'api-keys/' + randomUUID(),
    undefined,
    undefined,
    'DELETE',
  );
  expect(r.statusCode).toBe(404);
  await expectKeyExhausted(admin, owner.test.id);
});

it('reutiliza una única foto por tres redes y permite quitarla en una sin afectar al resto', async () => {
  const { key, brandId, body } = await demo();
  const mediaId = await uploadPhoto(key, brandId);
  const media = [{ mediaId, altText: 'Nuestro planeta' }];
  const payload = {
    ...body,
    content: { ...body.content, media },
    targets: [...body.targets, { network: 'linkedin' }],
    overrides: { x: { text: 'A' }, linkedin: { text: 'B' } },
  };
  const report = await rest(key, 'publish/validate', payload);
  expect(report.json()).toMatchObject({
    decision: 'direct',
    targets: ['A', body.content.text, 'B'].map((text) => ({
      content: { text, media },
      image: { mediaId },
    })),
  });
  const client = await connect(key);
  try {
    const accepted = await client.callTool({
      name: 'publish',
      arguments: {
        ...payload,
        idempotencyKey: randomUUID(),
        overrides: { ...payload.overrides, bluesky: { media: [] } },
      },
    });
    expect(accepted.structuredContent).toMatchObject({
      publications: [
        { status: 'queued' },
        { status: 'queued' },
        { status: 'queued' },
      ],
    });
    const result = await local.database.db.execute(
      sql`select p.network from media_uses u join publications p on p.id=u.publication_id where u.media_id=${mediaId} order by p.network`,
    );
    expect(result.rows).toEqual([{ network: 'linkedin' }, { network: 'x' }]);
  } finally {
    await client.close();
  }
});
it('el worker entrega los mismos bytes y el mismo alt en las tres cuentas simuladas hasta publicar el lote', async () => {
  const { key, owner, brandId, body } = await demo();
  const mediaId = await uploadPhoto(key, brandId);
  const altText = 'El planeta Tierra';
  const r = await rest(
    key,
    'publish',
    {
      ...body,
      content: { ...body.content, media: [{ mediaId, altText }] },
      targets: [...body.targets, { network: 'linkedin' }],
    },
    randomUUID(),
  );
  expect(r.statusCode, r.body).toBe(202);
  const { postId, publications } = r.json<{
    postId: string;
    publications: { id: string }[];
  }>();
  const gateway = new SimulatedGateway();
  const create = vi.spyOn(gateway, 'create');
  const worker = new Execution(local.database, gateway, {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  await Promise.all(
    publications.map(({ id }) =>
      worker.run({
        id,
        workspaceId: owner.workspaceId,
        version: 1,
        environment: 'test',
      }),
    ),
  );
  expect(create).toHaveBeenCalledTimes(3);
  const images = create.mock.calls.map(([input]) => input.image);
  expect(images[0]?.altText).toBe(altText);
  expect(images[0]?.payload.length).toBeGreaterThan(0);
  expect(images).toEqual([images[0], images[0], images[0]]);
  expect((await rest(key, 'posts/' + postId)).json()).toMatchObject({
    status: 'published',
    publications: Array.from({ length: 3 }, () => ({ status: 'published' })),
  });
});

it('la persona aprueba y el worker envía la foto completa a X y la reducida a Bluesky', async () => {
  const { key, owner, brandId, body, x, blue } = await policyFixture();
  const user = await enrollment(brandId);
  const photo = await noisyPhoto(2100, 1500);
  const mediaId = await uploadPhoto(key, brandId, photo);
  const asset = (await rest(key, 'media/' + mediaId)).json();
  expect(asset.bytes).toBeGreaterThan(2000000);
  expect(asset).not.toHaveProperty('resizedFrom');
  const payload = {
    ...body,
    content: { ...body.content, media: [{ mediaId, altText: 'Tierra' }] },
    targets: [{ accountId: x }, { accountId: blue }],
  };
  const report = (await rest(key, 'publish/validate', payload)).json();
  expect(report).toMatchObject({
    decision: 'approval_required',
    targets: [
      { image: { mediaId, sha256: asset.sha256 }, warnings: [] },
      {
        image: { mediaId, ...asset.reduced },
        errors: [],
        warnings: [{ code: 'media_resized', limit: 2000000 }],
      },
    ],
  });
  const pending = await rest(key, 'publish', payload, randomUUID());
  const { approvalId } = pending.json<{ approvalId: string }>();
  const choice = await proof(user, approvalId, 'approved', mediaId);
  expect((await human(approvalId, choice)).statusCode).toBe(200);
  const { publications } = (await rest(key, 'approvals/' + approvalId)).json<{
    publications: { id: string }[];
  }>();
  const gateway = new SimulatedGateway();
  const create = vi.spyOn(gateway, 'create');
  const worker = new Execution(local.database, gateway, {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  for (const { id } of publications)
    await worker.run({
      id,
      workspaceId: owner.workspaceId,
      version: 1,
      environment: 'test',
    });
  const sent = Object.fromEntries(
    create.mock.calls.map(([{ network, image }]) => [
      network,
      createHash('sha256').update(image!.payload).digest('hex'),
    ]),
  );
  expect(sent).toEqual({ x: asset.sha256, bluesky: asset.reduced.sha256 });
});

async function photoJobs(times: number) {
  const { key, owner, brandId, body } = await demo();
  const mediaId = await uploadPhoto(key, brandId);
  const jobs = [];
  for (let i = 0; i < times; i++) {
    const sent = await rest(
      key,
      'publish',
      {
        ...body,
        content: { text: 'Foto ' + i, media: [{ mediaId, altText: 'Tierra' }] },
      },
      randomUUID(),
    );
    expect(sent.statusCode, sent.body).toBe(202);
    for (const { id } of sent.json<{ publications: { id: string }[] }>()
      .publications)
      jobs.push({
        id,
        workspaceId: owner.workspaceId,
        version: 1,
        environment: 'test' as const,
        image: true,
      });
  }
  return jobs;
}
const limits = { grace: 900, late: 60, perMinute: 600 };

it('envía como mucho dos fotos a la vez, sin retener el texto, y al cerrar deja el resto en cola', async () => {
  const photos = [...(await photoJobs(1)), ...(await photoJobs(1))];
  const { key, owner, body } = await demo();
  const text = (await rest(key, 'publish', body, randomUUID())).json<{
    publications: { id: string }[];
  }>().publications[0]!;
  const gateway = new SimulatedGateway();
  let release!: () => void;
  const open = new Promise<void>((resolve) => (release = resolve));
  let sending = 0;
  vi.spyOn(gateway, 'create').mockImplementation(async (input) => {
    if (input.image) {
      sending++;
      await open;
    }
    return { kind: 'published', externalId: 'sim-' + input.id };
  });
  const worker = new Execution(local.database, gateway, limits);
  const closing = new AbortController();
  const runs = photos.map((job) => worker.run(job, closing.signal));
  await vi.waitFor(() => expect(sending).toBe(2));
  const sent = await worker.run({
    id: text.id,
    workspaceId: owner.workspaceId,
    version: 1,
    environment: 'test',
  });
  expect(sent?.status).toBe('published');
  expect(sending).toBe(2);
  closing.abort();
  release();
  const results = await Promise.all(runs);
  expect(results.filter((r) => r?.status === 'published')).toHaveLength(2);
  expect(results.filter((r) => !r)).toHaveLength(2);
  const waiting = photos.filter((_, i) => !results[i]);
  for (const job of waiting)
    expect((await worker.run(job))?.status).toBe('published');
});

it('la señal del planificador distingue los envíos con foto', async () => {
  const photos = await photoJobs(1);
  const { key, body } = await demo();
  const text = (await rest(key, 'publish', body, randomUUID())).json<{
    publications: { id: string }[];
  }>().publications;
  const send = vi.fn<(queue: string, job: Job) => Promise<string>>(async () =>
    randomUUID(),
  );
  const scheduler = new Scheduler(
    local.database,
    { send } as unknown as PgBoss,
    new Execution(local.database, new SimulatedGateway(), limits),
    { warn: vi.fn() } as unknown as InstanceType<typeof AppLogger>,
    900,
  );
  while (await scheduler.enqueue());
  const signals = new Map(
    send.mock.calls.map(([, job]) => [job.id, job.image]),
  );
  expect(photos.map((p) => signals.get(p.id))).toEqual([true, true]);
  expect(text.map((p) => signals.get(p.id))).toEqual([false, false]);
});

it('libera la foto al terminar el envío, sin esperar a que venza su plazo', async () => {
  const [job] = await photoJobs(1);
  const gateway = new SimulatedGateway();
  let photo: WeakRef<Uint8Array> | undefined;
  gateway.create = async (input) => {
    photo = new WeakRef(input.image!.payload);
    return { kind: 'published', externalId: 'sim-' + input.id };
  };
  const worker = new Execution(local.database, gateway, limits);
  expect((await worker.run(job!))?.status).toBe('published');
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  await vi.waitFor(() => {
    collect();
    expect(photo!.deref()).toBeUndefined();
  });
});

async function restrictToBlue(d: Awaited<ReturnType<typeof demo>>) {
  const grants = (await rest(d.admin, 'grants')).json<{
    data: { id: string; agentId: string; action: string }[];
  }>();
  const grant = grants.data.find(
    (g) => g.agentId === d.agentId && g.action === 'accounts:read',
  )!;
  await rest(d.admin, 'grants/' + grant.id, undefined, undefined, 'DELETE');
  await rest(d.admin, 'grants', {
    brandId: d.brandId,
    action: 'accounts:read',
    agentId: d.agentId,
    accountId: d.blue,
  });
}
async function pageIds(key: string, path: string) {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const result = await rest(key, path + (cursor ? '&cursor=' + cursor : ''));
    expect(result.statusCode, result.body).toBe(200);
    const page = result.json<{
      data: { id: string }[];
      nextCursor: string | null;
    }>();
    for (const row of page.data) {
      expect(ids).not.toContain(row.id);
      ids.push(row.id);
    }
    cursor = page.nextCursor;
    if (cursor) expect(page.data.length).toBeGreaterThan(0);
  } while (cursor);
  return ids;
}
it('B5 conserva el orden al milisegundo y filtra estados y permisos antes del cursor REST y MCP', async () => {
  const d = await demo();
  const posts = new Map<string, string>();
  const sent = new Map<string, string>();
  for (const [x, blue, status] of [
    ['queued', 'unknown', 'publishing'],
    ['retry_scheduled', 'scheduled', 'publishing'],
    ['publishing', 'published', 'publishing'],
    ['scheduled', 'unknown', 'scheduled'],
    ['unknown', 'failed', 'unknown'],
    ['published', 'published', 'published'],
    ['cancelled', 'cancelled', 'cancelled'],
    ['published', 'failed', 'partially_published'],
    ['missed', 'cancelled', 'failed'],
  ] as const) {
    const r = await rest(d.key, 'publish', d.body, randomUUID());
    expect(r.statusCode, r.body).toBe(202);
    const receipt = r.json<{
      postId: string;
      publications: { id: string; accountId: string }[];
    }>();
    posts.set(receipt.postId, status);
    for (const p of receipt.publications) sent.set(p.id, p.accountId);
    await local.database.db.execute(
      sql`update publications set status=case when social_account_id=${d.x} then ${x} else ${blue} end,updated_at=now(),version=version+1 where post_id=${receipt.postId}`,
    );
  }
  const draft = await rest(d.key, 'posts', {
    brandId: d.brandId,
    content: { text: 'Sin destinos' },
  });
  posts.set(draft.json<{ id: string }>().id, 'draft');
  const stamp = '2026-01-15T00:00:00.123Z';
  for (const table of ['posts', 'publications']) {
    await local.database.db.execute(
      sql`update ${sql.identifier(table)} set created_at=${stamp}::timestamptz + (get_byte(uuid_send(id),0) * interval '1 microsecond'),updated_at=now(),version=version+1 where brand_id=${d.brandId}`,
    );
  }
  const postIds = [...posts.keys()].sort().reverse();
  const ids = [...sent.keys()].sort().reverse();
  expect(
    await pageIds(d.key, 'posts?limit=2&from=' + stamp + '&to=' + stamp),
  ).toEqual(postIds);
  for (const status of new Set(posts.values())) {
    expect(await pageIds(d.key, 'posts?limit=1&status=' + status)).toEqual(
      postIds.filter((id) => posts.get(id) === status),
    );
  }
  expect(await pageIds(d.key, 'publications?limit=3')).toEqual(ids);
  const blueIds = ids.filter((id) => sent.get(id) === d.blue);
  expect(
    await pageIds(
      d.key,
      'publications?limit=2&network=bluesky&accountId=' + d.blue,
    ),
  ).toEqual(blueIds);
  const first = (
    await rest(d.key, 'publications?limit=1&network=bluesky')
  ).json<{ nextCursor: string }>();
  const client = await connect(d.key);
  try {
    const next = await client.callTool({
      name: 'list_publications',
      arguments: { network: 'bluesky', cursor: first.nextCursor, limit: 2 },
    });
    expect(next.structuredContent).toMatchObject({
      data: blueIds.slice(1, 3).map((id) => ({ id })),
    });
  } finally {
    await client.close();
  }
  const current = (await rest(d.key, 'posts?limit=1&status=publishing')).json<{
    nextCursor: string;
    data: { id: string }[];
  }>();
  await local.database.db.execute(
    sql`update publications set status='failed',updated_at=now(),version=version+1 where post_id=${current.data[0]!.id}`,
  );
  const stale = await rest(
    d.key,
    'posts?status=publishing&cursor=' + current.nextCursor,
  );
  expect(stale.statusCode).toBe(400);
  expect(stale.json().error.code).toBe('invalid_cursor');
  await restrictToBlue(d);
  expect(await pageIds(d.key, 'publications?limit=2')).toEqual(blueIds);
  expect(await pageIds(d.key, 'posts?limit=1')).toEqual([draft.json().id]);
  expect(await pageIds(d.key, 'posts?limit=1&network=bluesky')).toEqual([]);
});
it('B5 omite revisiones bloqueadas al vencer y evita bloquear el historial al listar', async () => {
  const d = await policyFixture();
  const db = local.database.db;
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await rest(d.key, 'publish', d.body, randomUUID());
    expect(r.json()).toMatchObject({ status: 'pending' });
    ids.push(r.json().approvalId);
  }
  await db.execute(
    sql`update approval_requests set expires_at=now()-interval '1 second',updated_at=now(),version=version+1 where id in (${ids[0]},${ids[1]})`,
  );
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from approval_requests where id in (${ids[0]},${ids[2]}) for update`,
    );
    expect(
      (await rest(d.key, 'approvals?status=pending&limit=1')).json().data,
    ).toMatchObject([{ id: ids[4] }]);
    await db.transaction((t) => expireReviews(t, 'live'));
    await db.transaction((t) => expireReviews(t, 'test'));
    const result = await tx.execute(
      sql`select id from approval_requests where brand_id=${d.brandId} and status='expired'`,
    );
    expect(result.rows).toEqual([{ id: ids[1] }]);
  });
  await Promise.all(
    [1, 2].map(() => db.transaction((tx) => expireReviews(tx, 'test'))),
  );
  expect(await pageIds(d.key, 'approvals?status=expired&limit=1')).toEqual(
    ids.slice(0, 2).reverse(),
  );
  expect(await pageIds(d.key, 'approvals?status=pending&limit=1')).toEqual(
    ids.slice(2).reverse(),
  );
  expect(
    (
      await db.execute(
        sql`select approval_id from approval_decisions where brand_id=${d.brandId}`,
      )
    ).rows,
  ).toHaveLength(2);
});

it.skipIf(process.env.B5_PLANS !== '1')(
  'B5 mide las filas y los planes de páginas pequeñas con historial',
  async () => {
    const d = await demo();
    const seed = (await rest(d.key, 'publish', d.body, randomUUID())).json<{
      postId: string;
    }>();
    const db = local.database.db;
    await db.transaction(async (tx) => {
      await tx.execute(sql`create temporary table sample on commit drop as
    select gen_random_uuid() id, now()-n*interval '1 second' as stamp from generate_series(1,3000) n`);
      await tx.execute(sql`insert into posts select z.* from posts p cross join sample s
    cross join lateral jsonb_populate_record(null::posts,to_jsonb(p)||jsonb_build_object('id',s.id,'created_at',s.stamp)) z
    where p.id=${seed.postId}`);
      await tx.execute(sql`insert into publications select z.* from publications p cross join sample s
    cross join lateral jsonb_populate_record(null::publications,to_jsonb(p)||jsonb_build_object('id',gen_random_uuid(),'post_id',s.id,'created_at',s.stamp)) z
    where p.post_id=${seed.postId}`);
      await tx.execute(sql`analyze publications`);
      await tx.execute(sql`analyze posts`);
    });
    const client = new PgClient({ connectionString: local.url });
    await client.connect();
    try {
      for (const [path, expected] of [
        ['publications?limit=1', [2]],
        ['posts?limit=1', [2, 2, 2]],
        ['publications?limit=20&network=x', [21]],
        ['posts?limit=20&status=publishing', [21, 2, 40]],
      ] as const) {
        const spy = vi.spyOn(PgClient.prototype, 'query');
        const counts: number[] = [];
        try {
          const r = await rest(d.key, path);
          expect(r.statusCode).toBe(200);
          const calls: readonly (readonly unknown[])[] = [...spy.mock.calls];
          for (const [i, [statement, args]] of calls.entries()) {
            if (
              !statement ||
              typeof statement !== 'object' ||
              !('text' in statement) ||
              typeof statement.text !== 'string' ||
              !/^select .*from "(publications|posts|post_targets)"/s.test(
                statement.text,
              ) ||
              !Array.isArray(args)
            )
              continue;
            const plan = await client.query<{
              'QUERY PLAN': [{ Plan: Record<string, unknown> }];
            }>('explain (analyze,buffers,format json) ' + statement.text, args);
            const root = plan.rows[0]!['QUERY PLAN'][0].Plan;
            counts.push(Number(root['Actual Rows']));
            console.log(
              'B5',
              path,
              i,
              root['Node Type'],
              root['Actual Rows'],
              root['Shared Hit Blocks'],
            );
          }
        } finally {
          spy.mockRestore();
        }
        expect(counts).toEqual(expected);
      }
    } finally {
      await client.end();
    }
  },
  40000,
);

it('B5 completa la página de aprobaciones tras revalidar las concesiones del solicitante', async () => {
  const d = await policyFixture();
  const submit = async (targets: { accountId: string }[]) => {
    const result = await rest(
      d.key,
      'publish',
      { ...d.body, targets },
      randomUUID(),
    );
    expect(result.json()).toMatchObject({ status: 'pending' });
    return result.json<{ approvalId: string }>().approvalId;
  };
  const mixed = [{ accountId: d.blue }, { accountId: d.x }];
  const older = await submit(mixed);
  const newer = await submit(mixed);
  const blueOnly = [{ accountId: d.blue }];
  const one = await submit(blueOnly);
  const two = await submit(blueOnly);
  await restrictToBlue(d);
  expect(await pageIds(d.key, 'approvals?limit=1')).toEqual([two, one]);
  expect(
    await pageIds(d.admin, 'approvals?limit=1&status=invalidated'),
  ).toEqual([newer, older]);
  expect(await pageIds(d.admin, 'approvals?limit=1&status=pending')).toEqual([
    two,
    one,
  ]);
});

it.skipIf(process.env.B5_PLANS !== '1')(
  'B5 mide las consultas de doce aprobaciones del mismo solicitante',
  async () => {
    const d = await policyFixture();
    for (let i = 0; i < 12; i++) {
      const result = await rest(d.key, 'publish', d.body, randomUUID());
      expect(result.json()).toMatchObject({ status: 'pending' });
    }
    const measurements = [];
    for (let i = 0; i < 5; i++) {
      const spy = vi.spyOn(PgClient.prototype, 'query');
      try {
        const start = performance.now();
        const page = await rest(d.admin, 'approvals?status=pending');
        measurements.push({
          queries: spy.mock.calls.length,
          ms: performance.now() - start,
        });
        expect(page.json().data).toHaveLength(12);
      } finally {
        spy.mockRestore();
      }
    }
    console.log('B5 approvals', JSON.stringify(measurements));
  },
);

it('al listar solicitudes del mismo agente distingue dos claves y respeta la revocación de una', async () => {
  const d = await policyFixture();
  const key = await rest(d.admin, 'api-keys', {
    agentId: d.agentId,
    name: 'Temporal',
  });
  expect(key.statusCode).toBe(201);
  const { secret, id } = key.json<{ id: string; secret: string }>();
  const submit = async (token: string) => {
    const result = await rest(token, 'publish', d.body, randomUUID());
    expect(result.json()).toMatchObject({ status: 'pending' });
    return result.json<{ approvalId: string }>().approvalId;
  };
  const revoked = await submit(secret);
  const active = await submit(d.key);
  await rest(d.admin, 'api-keys/' + id, undefined, undefined, 'DELETE');
  const page = await rest(d.admin, 'approvals');
  expect(page.json().data).toMatchObject([
    { id: active, status: 'pending' },
    { id: revoked, status: 'invalidated' },
  ]);
});

it('dos listados concurrentes tras revocar el acceso invalidan una sola vez', async () => {
  const d = await policyFixture();
  const result = await rest(d.key, 'publish', d.body, randomUUID());
  const { approvalId } = result.json<{ approvalId: string }>();
  expect(
    (await rest(d.admin, 'approvals?status=pending')).json().data,
  ).toMatchObject([{ id: approvalId }]);
  await restrictToBlue(d);
  const db = local.database.db;
  const reads = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from approval_requests where id=${approvalId} for update`,
    );
    const requests = Promise.all(
      [1, 2].map(async () => rest(d.admin, 'approvals?status=invalidated')),
    );
    await vi.waitFor(
      async () => {
        const { rows } = await tx.execute(sql`select pid from pg_locks
        where relation='approval_requests'::regclass and mode='RowExclusiveLock' and granted
          and database=(select oid from pg_database where datname=current_database())
          and cardinality(pg_blocking_pids(pid))>0`);
        expect(rows).toHaveLength(2);
      },
      { timeout: 3000 },
    );
    return { requests };
  });
  for (const page of await reads.requests) {
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().data).toMatchObject([
      { id: approvalId, status: 'invalidated' },
    ]);
  }
  const { rows } = await db.execute(
    sql`select status from approval_decisions where approval_id=${approvalId}`,
  );
  expect(rows).toEqual([{ status: 'invalidated' }]);
});

it('C1 vincula enlaces, registro y aprobación WebAuthn al origen público configurado', async () => {
  const host = 'api.example.test',
    origin = 'https://' + host;
  const d = await policyFixture();
  const app = await createApiApplication(
    loadConfig({
      NODE_ENV: 'production',
      PUBLIC_ORIGIN: origin,
      API_KEY_PEPPER: local.pepper,
      DATABASE_URL: local.url,
      LOG_LEVEL: 'silent',
    }),
  );
  const headers = {
    host,
    'x-forwarded-host': host,
    'x-forwarded-proto': 'https',
  };
  const post = (id: string, payload: Body, source = origin) =>
    app.inject({
      url: '/review/' + id,
      method: 'POST',
      headers: { ...headers, origin: source },
      payload,
    });
  const auth = { ...headers, authorization: 'Bearer ' + d.key };
  try {
    await app.init();
    expect(
      (await app.inject({ url: '/oauth-client-metadata.json', headers }))
        .statusCode,
    ).toBe(404);
    const pending = await app.inject({
      url: '/v1/publish',
      method: 'POST',
      headers: { ...auth, 'idempotency-key': randomUUID() },
      payload: d.body,
    });
    expect(pending.statusCode, pending.body).toBe(202);
    const { approvalId } = pending.json<{ approvalId: string }>();
    const start = await app.inject({
      url: '/v1/approvals/' + approvalId + '/review',
      method: 'POST',
      headers: { ...auth, 'idempotency-key': randomUUID() },
      payload: {},
    });
    expect(start.json().reviewUrl).toBe(origin + '/review/' + approvalId);
    const user = passkey(origin);
    const { reviewerId, ticket } = issueTicket(d.brandId);
    const setup = { purpose: 'enroll', ticket };
    expect(
      (await post(reviewerId, setup, 'https://elsewhere.example.test'))
        .statusCode,
    ).toBe(403);
    const reg = (await post(reviewerId, setup)).json().options;
    expect(reg.rp.id).toBe(host);
    expect(
      (
        await post(reviewerId, {
          ...setup,
          challenge: reg.challenge,
          proof: user.register(reg.challenge),
        })
      ).json(),
    ).toEqual({ registered: true });
    const verify = async (body: Body) => {
      const options = (await post(approvalId, body)).json().options;
      expect(options.rpId).toBe(host);
      return post(approvalId, {
        ...body,
        challenge: options.challenge,
        proof: user.verify(options.challenge),
      });
    };
    const view = await verify({ purpose: 'view' });
    expect(view.statusCode).toBe(200);
    const decision = await verify({
      purpose: 'approved',
      ticket: view.json().ticket,
    });
    expect(decision.json()).toMatchObject({ status: 'approved' });
  } finally {
    await app.close();
  }
});
