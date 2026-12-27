import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';
import {
  Execution,
  SimulatedGateway,
  WebhookWorker,
  collectImages,
  purgeExpired,
  webhookTransport,
} from '../helpers/compiled.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  vi.spyOn(webhookTransport, 'resolve').mockResolvedValue([
    { address: '93.184.216.34', family: 4 },
  ]);
  local = await pilot();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await local?.close();
});
const run = (query: SQL) => local.database.db.execute(query);
async function count(table: string) {
  const { rows } = await run(
    sql`select count(*)::int as n from ${sql.identifier(table)}`,
  );
  return rows[0]!.n;
}
async function purge() {
  const errors: unknown[] = [];
  const deleted = await purgeExpired(local.database, (e) => errors.push(e));
  expect(errors).toEqual([]);
  return deleted;
}

async function fixture() {
  const owner = await local.bootstrap(
    'Retención',
    randomUUID() + '@example.test',
  );
  const invitation = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
    integration: true,
  });
  if (!('key' in invitation) || !invitation.integration) throw Error('invite');
  const { brandId } = invitation;
  const post = async (secret: string, path: string, payload: object) => {
    const r = await local.app.inject({
      method: 'POST',
      url: '/v1/' + path,
      headers: {
        authorization: 'Bearer ' + secret,
        'idempotency-key': randomUUID(),
        ...(Buffer.isBuffer(payload) ? { 'content-type': 'image/jpeg' } : {}),
      },
      payload,
    });
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json();
  };
  const engine = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  const admin = owner.test.secret;
  const key = invitation.key.secret;
  const request = (
    secret: string,
    path: string,
    payload?: object,
    version?: number,
    method: 'PATCH' | 'GET' | 'PUT' = payload ? 'PATCH' : 'GET',
  ) =>
    local.app.inject({
      method,
      url: '/v1/' + path,
      payload,
      headers: {
        authorization: 'Bearer ' + secret,
        ...(version ? { 'if-match': '"' + version + '"' } : {}),
      },
    });
  const retention = (
    id: string,
    version?: number,
    enabled = true,
    secret = admin,
  ) =>
    request(
      secret,
      'posts/' + id + '/retention',
      { archiveAfter90Days: enabled },
      version,
    );
  const send = (payload: object = {}) =>
    post(key, 'publish', {
      brandId,
      content: { text: 'Texto privado' },
      targets: [{ network: 'bluesky' }],
      ...payload,
    });
  return {
    invitation,
    brandId,
    owner,
    engine,
    post,
    admin,
    key,
    request,
    retention,
    send,
  };
}

it('borra cada clase al vencer su plazo y conserva publicaciones, pruebas inciertas e incidentes abiertos', async () => {
  const { invitation, brandId, owner, engine, post } = await fixture();
  if (!invitation.integration) throw Error('integration');
  await post(invitation.integration.secret, 'webhook-endpoints', {
    brandId,
    url: 'https://receiver.example.org/receive',
    events: ['publication.published'],
  });
  const publish = async () => {
    const { publications } = await post(invitation.key.secret, 'publish', {
      brandId,
      content: { text: 'Prueba' },
      targets: [{ network: 'bluesky' }],
    });
    const id = publications[0].id as string;
    await engine.run({
      id,
      workspaceId: owner.workspaceId,
      environment: 'test',
      version: 1,
    });
    return id;
  };
  const [done, uncertain, early] = [
    await publish(),
    await publish(),
    await publish(),
  ];
  const hooks = new WebhookWorker(local.database, local.pepper, {
    post: async () => 204,
  });
  for (let i = 0; i < 3; i++) await hooks.deliver();

  expect(await purge()).toEqual({});

  const receipts = await count('idempotency_records');
  expect(receipts).toBeGreaterThan(0);
  await run(
    sql`update idempotency_records set created_at=now()-interval '8 days',expires_at=now()-interval '1 day'`,
  );
  await run(
    sql`update rate_limit_buckets set window_start=now()-interval '2 days'`,
  );
  await run(sql`update public_events set created_at=now()-interval '31 days'`);
  const events = await count('public_events');
  const first = await purge();
  expect(first).toMatchObject({ idempotency: receipts });
  expect(first.rateLimits).toBeGreaterThan(0);
  // Los tres eventos con entrega esperan al historial de webhooks.
  expect(first.feedEvents).toBe(Number(events) - 3);
  expect(await count('webhook_deliveries')).toBe(3);

  await run(
    sql`update webhook_deliveries set created_at=now()-interval '181 days',updated_at=now()-interval '181 days'`,
  );
  await run(sql`update publications set updated_at=now()-interval '181 days'`);
  await run(
    sql`update publication_events set created_at=now()-interval '181 days'`,
  );
  await run(
    sql`update publication_attempts set outcome='unknown' where publication_id=${uncertain}`,
  );
  await run(
    sql`update publication_attempts set scheduled_for=dispatch_started_at+interval '1 minute' where publication_id=${early}`,
  );
  expect(await purge()).toEqual({
    webhookDeliveries: 3,
    feedEvents: 3,
    publicationHistory: 1,
  });
  expect(await count('publications')).toBe(3);
  const { rows } = await run(
    sql`select distinct publication_id as id from publication_attempts`,
  );
  expect(new Set(rows.map((r) => r.id))).toEqual(new Set([uncertain, early]));
  const view = await local.app.inject({
    url: '/v1/publications/' + done,
    headers: { authorization: 'Bearer ' + invitation.key.secret },
  });
  expect(view.json()).toMatchObject({ status: 'published', attempts: [] });
  expect(await purge()).toEqual({});
});

const age = (postId: string, days: number) =>
  run(
    sql`update publications set updated_at=now()-${days}*interval '24 hours' where post_id=${postId}`,
  );

it('archiva solo tras 90 días del último destino y conserva el identificador, el enlace y la fecha originales', async () => {
  const d = await fixture();
  const { mediaId } = await d.post(
    d.key,
    'media?brandId=' + d.brandId,
    await sourcePhoto(),
  );
  const { postId, publications } = await d.send({
    content: {
      text: 'Texto privado',
      media: [{ mediaId, altText: 'Descripción privada' }],
    },
    overrides: { bluesky: { text: 'Otra versión' } },
    targets: [{ network: 'bluesky' }, { network: 'linkedin' }],
  });
  for (const p of publications) await d.engine.run(p);
  const [first, last] = publications;
  const enable = await d.retention(postId, 1);
  expect(enable.statusCode, enable.body).toBe(200);
  expect(enable.json()).toMatchObject({ archiveAfter90Days: true, version: 2 });
  await age(postId, 100);
  await run(
    sql`update publications set updated_at=now()-interval '2159 hours' where id=${last.id}`,
  );
  expect(await purge()).toEqual({});
  await run(
    sql`update publications set updated_at=now()-interval '2160 hours',external_url='https://example.test/p' where id=${last.id}`,
  );
  const path = 'publications/' + last.id;
  const before = (await d.request(d.key, path)).json();
  expect(before).toMatchObject({
    status: 'published',
    externalUrl: 'https://example.test/p',
    publishedAt: expect.any(String),
  });
  await local.database.db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from workspaces where id=${d.owner.workspaceId} for no key update`,
    );
    expect(await purge()).toEqual({});
  });
  const results = await Promise.all([purge(), purge()]);
  expect(results).toEqual(expect.arrayContaining([{}, { postContent: 1 }]));
  expect((await d.request(d.key, 'posts/' + postId)).statusCode).toBe(404);
  const after = (await d.request(d.key, path)).json();
  expect(after).toMatchObject({
    status: 'published',
    externalUrl: before.externalUrl,
    externalId: before.externalId,
    publishedAt: before.publishedAt,
    snapshot: { content: { text: '', media: [] }, contentArchived: true },
  });
  expect(after.attempts).toHaveLength(1);
  const { rows } = await run(
    sql`select d.content,d.overrides,p.snapshot,r.snapshot revision from posts d join publications p on p.post_id=d.id join publication_revisions r on r.publication_id=p.id where d.id=${postId}`,
  );
  expect(rows).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toMatch(
    /Texto privado|Otra versión|Descripción privada/,
  );
  expect(
    (
      await run(
        sql`select 1 from idempotency_records where workspace_id=${d.owner.workspaceId} and response_json::text like '%Texto privado%'`,
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (await run(sql`select 1 from media_uses where post_id=${postId}`)).rowCount,
  ).toBe(0);
  expect((await d.request(d.key, 'media/' + mediaId)).json()).toMatchObject({
    retentionReasons: [],
  });
  const collect = (days: number) =>
    local.database.db.transaction((tx) =>
      collectImages(tx, 'test', new Date(Date.now() + days * 86400000)),
    );
  const imageStatus = async () =>
    (
      await run(
        sql`select status,payload is null as cleared from media_assets where id=${mediaId}`,
      )
    ).rows[0];
  await collect(6);
  expect(await imageStatus()).toEqual({ status: 'ready', cleared: false });
  await collect(8);
  expect(await imageStatus()).toEqual({ status: 'deleted', cleared: true });
  await run(
    sql`update publication_events set created_at=now()-interval '181 days' where publication_id=${first.id}`,
  );
  await run(
    sql`update publications set snapshot=jsonb_set(snapshot,'{terminalAt}',to_jsonb(now()-interval '181 days')) where id=${first.id}`,
  );
  expect(await purge()).toEqual({ publicationHistory: 1 });
  expect(await purge()).toEqual({});
});

it('exige autorización administrativa local y una versión vigente, y respeta la revocación y la edición', async () => {
  const d = await fixture();
  const other = await fixture();
  const {
    postId,
    publications: [p],
  } = await d.send();
  await d.engine.run(p);
  await age(postId, 100);
  expect((await d.retention(postId, 1, true, d.key)).statusCode).toBe(403);
  expect((await d.retention(postId, 1, true, other.admin)).statusCode).toBe(
    404,
  );
  expect(
    (await d.retention(postId, 1, true, d.owner.live.secret)).statusCode,
  ).toBe(404);
  expect((await d.retention(postId)).statusCode).toBe(428);
  expect((await d.retention(postId, 2)).statusCode).toBe(412);
  const draft = await d.post(d.key, 'posts', {
    brandId: d.brandId,
    content: { text: 'Borrador' },
  });
  expect((await d.retention(draft.id, 1)).statusCode).toBe(409);
  expect(await purge()).toEqual({});
  expect((await d.retention(postId, 1)).statusCode).toBe(200);
  expect((await d.retention(postId, 2, false)).statusCode).toBe(200);
  expect(await purge()).toEqual({});
  expect((await d.retention(postId, 3)).statusCode).toBe(200);
  const edit = await d.request(
    d.key,
    'posts/' + postId,
    { content: { text: 'Texto nuevo' } },
    4,
  );
  expect(edit.json()).toMatchObject({ archiveAfter90Days: false, version: 5 });
  expect(await purge()).toEqual({});
  expect((await d.request(d.key, 'posts/' + postId)).json()).toMatchObject({
    content: { text: 'Texto nuevo' },
  });
});

it('protege destinos activos o inciertos y espera a que termine una aprobación', async () => {
  const d = await fixture();
  const queued = await d.send({
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
  });
  const unknown = await d.send();
  const claim = (await d.engine.claim(unknown.publications[0]))!;
  await d.engine.dispatch(claim);
  await d.engine.save(claim.attempt, { kind: 'unknown' });
  const done = await d.send();
  await d.engine.run(done.publications[0]);
  for (const row of [queued, unknown, done]) {
    expect((await d.retention(row.postId, 1)).statusCode).toBe(200);
    await age(row.postId, 100);
  }
  const rule = await d.request(
    d.admin,
    'brands/' + d.brandId + '/autonomy/' + d.invitation.key.agentId,
    { default: 'approval_required' },
    1,
    'PUT',
  );
  expect(rule.statusCode, rule.body).toBe(200);
  const approval = await d.post(d.key, 'posts/' + done.postId + '/publish', {
    postVersion: 2,
    targets: [{ network: 'linkedin' }],
  });
  expect(approval.status).toBe('pending');
  expect((await d.retention(done.postId, 2, false)).statusCode).toBe(409);
  expect(await purge()).toEqual({});
  await d.post(d.key, 'approvals/' + approval.approvalId + '/withdraw', {});
  expect(await purge()).toEqual({ postContent: 1 });
  const { rows } = await run(
    sql`select r.intent,t.snapshot from approval_requests r join approval_targets t on t.approval_id=r.id where r.id=${approval.approvalId}`,
  );
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('Texto privado');
  for (const row of [queued, unknown])
    expect(
      (await d.request(d.key, 'posts/' + row.postId)).json(),
    ).toMatchObject({ content: { text: 'Texto privado' } });
});

it('al archivar un envío omitido conserva la fecha del fallo y deja de ofrecer el reintento', async () => {
  const d = await fixture();
  const {
    postId,
    publications: [p],
  } = await d.send({
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
  });
  await run(
    sql`update publications set scheduled_at=now()-interval '20 minutes' where id=${p.id}`,
  );
  await d.engine.expire(p);
  await age(postId, 91);
  const path = 'publications/' + p.id;
  const before = (await d.request(d.key, path)).json();
  expect(before).toMatchObject({
    status: 'missed',
    lastError: { retryable: true },
  });
  expect((await d.retention(postId, 1)).statusCode).toBe(200);
  expect(await purge()).toEqual({ postContent: 1 });
  expect((await d.request(d.key, path)).json()).toMatchObject({
    status: 'missed',
    lastError: { occurredAt: before.lastError.occurredAt, retryable: false },
  });
  const retry = await local.app.inject({
    method: 'POST',
    url: '/v1/' + path + '/retry',
    headers: {
      authorization: 'Bearer ' + d.key,
      'idempotency-key': randomUUID(),
    },
    payload: {},
  });
  expect(retry.statusCode).toBe(409);
  expect(retry.json()).toMatchObject({
    error: { code: 'publication_not_retryable' },
  });
});

it('conserva la imagen de una generación incierta aunque otra termine y se archive el último uso editable', async () => {
  const d = await fixture();
  const { mediaId } = await d.post(
    d.key,
    'media?brandId=' + d.brandId,
    await sourcePhoto(),
  );
  const content = { text: 'Imagen', media: [{ mediaId, altText: 'Planeta' }] };
  const {
    postId,
    publications: [p],
  } = await d.send({ content });
  const claim = (await d.engine.claim(p))!;
  await d.engine.dispatch(claim);
  await d.engine.save(claim.attempt, { kind: 'unknown' });
  const second = await d.post(d.admin, 'publications/' + p.id + '/retry', {
    acknowledgeDuplicateRisk: true,
    reason: 'Prueba',
  });
  await d.engine.run(second);
  expect((await d.request(d.key, 'publications/' + p.id)).json()).toMatchObject(
    { status: 'published', submissionGeneration: 2 },
  );
  const other = await d.send({ content });
  await d.engine.run(other.publications[0]);
  expect(
    (
      await d.request(
        d.key,
        'posts/' + postId,
        { content: { text: 'Sin foto', media: [] } },
        1,
      )
    ).statusCode,
  ).toBe(200);
  expect((await d.retention(postId, 2)).statusCode).toBe(200);
  expect((await d.retention(other.postId, 1)).statusCode).toBe(200);
  await age(postId, 91);
  await age(other.postId, 91);
  expect(await purge()).toEqual({ postContent: 1 });
  expect((await d.request(d.key, 'posts/' + postId)).statusCode).toBe(200);
  const collect = () =>
    local.database.db.transaction((tx) =>
      collectImages(tx, 'test', new Date(Date.now() + 10 * 86400000)),
    );
  await collect();
  const ready = async () =>
    (
      await run(
        sql`select 1 from media_assets where id=${mediaId} and status='ready' and payload is not null`,
      )
    ).rowCount;
  expect(await ready()).toBe(1);
  await d.engine.save(claim.attempt, {
    kind: 'published',
    externalId: 'primera',
  });
  expect(await purge()).toEqual({ postContent: 1 });
  await local.database.db.transaction((tx) =>
    collectImages(tx, 'test', new Date(Date.now() + 12 * 86400000)),
  );
  expect(await ready()).toBe(0);
});

it('conserva el identificador de la evidencia tardía después del archivo automático', async () => {
  const d = await fixture();
  const {
    postId,
    publications: [p],
  } = await d.send();
  const claim = (await d.engine.claim(p))!;
  await d.engine.dispatch(claim);
  await d.engine.save(claim.attempt, { kind: 'unknown' });
  await d.post(d.admin, 'publications/' + p.id + '/resolve', {
    outcome: 'not_published',
    reason: 'Informe previo',
    evidence: 'ref-1',
  });
  expect((await d.retention(postId, 1)).statusCode).toBe(200);
  await age(postId, 91);
  expect(await purge()).toEqual({ postContent: 1 });
  await d.engine.save(claim.attempt, {
    kind: 'published',
    externalId: 'tardia',
  });
  const { rows } = await run(
    sql`select details->>'externalId' as evidence from publication_events where publication_id=${p.id} and event_type='publication.late_evidence'`,
  );
  expect(rows).toEqual([{ evidence: 'tardia' }]);
});
