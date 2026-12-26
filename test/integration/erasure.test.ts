import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import {
  erasureCommand,
  operateErasure,
  Execution,
  SimulatedGateway,
} from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(() => local?.close());
const run = (q: SQL) => local.database.db.execute(q);
const operate = (cmd: object) =>
  operateErasure(local.database, erasureCommand.parse(cmd));
async function plan(scope: string, id: string) {
  const preview = await operate({ operation: 'planErasure', scope, id });
  if (!('confirmation' in preview)) throw Error('missing plan');
  const input = {
    operation: 'erase',
    scope,
    id,
    reference: randomUUID(),
    confirmation: preview.confirmation,
  };
  return {
    preview,
    erase: async (acceptUnknown = false) => {
      const result = await operate({ ...input, acceptUnknown });
      if (!('erasureId' in result)) throw Error('missing receipt');
      return result;
    },
  };
}
async function demo() {
  const email = randomUUID() + '@example.test';
  const owner = await local.bootstrap('Privado', email);
  const { workspaceId } = owner;
  const invited = await local.provisionInput({
    operation: 'invite',
    workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in invited)) throw Error('invite');
  const { brandId, key } = invited;
  const send = (path: string, payload: object, intent: string = randomUUID()) =>
    local.app.inject({
      method: 'POST',
      url: '/v1/' + path,
      payload,
      headers: {
        authorization: 'Bearer ' + key.secret,
        'idempotency-key': intent,
        ...(Buffer.isBuffer(payload) ? { 'content-type': 'image/jpeg' } : {}),
      },
    });
  async function post(path: string, payload: object, intent?: string) {
    const r = await send(path, payload, intent);
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json();
  }
  const content = { text: 'Texto privado' };
  const body = { brandId, content, targets: [{ network: 'bluesky' }] };
  const worker = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  return { email, owner, workspaceId, brandId, body, send, post, worker };
}

it('exige una vista previa vigente y borra solo el espacio elegido, incluso con titular compartido', async () => {
  const d = await demo();
  const other = await local.bootstrap('Otro', d.email, true);
  const stale = await plan('workspace', d.workspaceId);
  await d.post('publish', d.body);
  await expect(stale.erase()).rejects.toMatchObject({
    code: 'erasure_changed',
  });
  const { preview, erase } = await plan('workspace', d.workspaceId);
  expect(preview.found).toMatchObject({ accounts: 3, toCancel: 1, posts: 1 });
  const result = await erase();
  expect(result).toMatchObject({
    status: 'completed',
    externalPublicationsKept: true,
  });
  expect((await erase()).erasureId).toBe(result.erasureId);
  for (const [key, status] of [
    [d.owner.test.secret, 401],
    [d.owner.live.secret, 401],
    [other.test.secret, 200],
  ] as const) {
    expect(
      (
        await local.app.inject({
          url: '/v1/me',
          headers: { authorization: 'Bearer ' + key },
        })
      ).statusCode,
    ).toBe(status);
  }
  const { rows } = await run(
    sql`select p.status,p.snapshot,posts.content from publications p join posts on posts.id=p.post_id where p.workspace_id=${d.workspaceId}`,
  );
  expect(rows[0]).toMatchObject({
    status: 'cancelled',
    content: {},
    snapshot: { content: { text: '' } },
  });
  await (await plan('workspace', other.workspaceId)).erase();
  expect(
    (await run(sql`select id from users where email=${d.email}`)).rowCount,
  ).toBe(0);
});

it('elimina texto y enlaces históricos sin repetir el envío al recibir el mismo intento', async () => {
  const d = await demo();
  const intent = randomUUID();
  const {
    publications: [p],
  } = await d.post('publish', d.body, intent);
  await d.worker.run(p);
  const { preview, erase } = await plan('post', p.postId);
  expect(preview.found).toMatchObject({ stillOnNetworks: 1 });
  await erase();
  expect(
    (await d.send('publish', d.body, intent)).statusCode,
  ).toBeGreaterThanOrEqual(400);
  const { rows } = await run(
    sql`select p.status,p.snapshot,p.external_id,r.snapshot revision from publications p join publication_revisions r on p.id=r.publication_id where p.workspace_id=${d.workspaceId}`,
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: 'published', external_id: null });
  expect(JSON.stringify(rows)).not.toContain(d.body.content.text);
});

it('espera una entrega autorizada y exige confirmación adicional si termina incierta', async () => {
  const d = await demo();
  const {
    publications: [p],
  } = await d.post('publish', d.body);
  const claim = (await d.worker.claim(p))!;
  expect(await d.worker.dispatch(claim)).toBe(true);
  const { erase } = await plan('account', p.accountId);
  expect(await erase()).toMatchObject({ status: 'waiting_outcome' });
  expect((await d.send('publish', d.body)).json()).toMatchObject({
    error: { code: 'erasure_pending' },
  });
  await d.worker.save(claim.attempt, { kind: 'unknown' });
  await expect(erase(true)).rejects.toMatchObject({ code: 'erasure_changed' });
  const next = await plan('account', p.accountId);
  await expect(next.erase()).rejects.toMatchObject({
    code: 'erasure_unresolved',
  });
  expect(await next.erase(true)).toMatchObject({ status: 'completed' });
  await d.worker.save(claim.attempt, {
    kind: 'published',
    externalId: 'late-private',
  });
  const events = await run(
    sql`select details from publication_events where publication_id=${p.id}`,
  );
  expect(JSON.stringify(events.rows)).not.toContain('late-private');
  const { rows } = await run(
    sql`select active,name,external_account_id from social_accounts where id=${p.accountId}`,
  );
  expect(rows[0]).toMatchObject({ active: false, name: 'Cuenta borrada' });
});

it('retira la imagen, sus variantes y el texto alternativo sin perder el texto del post', async () => {
  const d = await demo();
  const { mediaId } = await d.post(
    'media?brandId=' + d.brandId,
    await sourcePhoto(),
  );
  const variant = await d.post('media/' + mediaId + '/variants', {
    maxWidth: 40,
  });
  const content = {
    ...d.body.content,
    media: [{ mediaId: variant.mediaId, altText: 'Descripción privada' }],
  };
  const review = await d.post('publish', { ...d.body, content });
  const { preview, erase } = await plan('media', mediaId);
  expect(preview.found).toMatchObject({ images: 2, approvals: 1 });
  await erase();
  const images = await run(
    sql`select status,payload from media_assets where workspace_id=${d.workspaceId}`,
  );
  expect(images.rows).toEqual(
    Array(2).fill({ status: 'deleted', payload: null }),
  );
  const { rows } = await run(
    sql`select a.status,a.intent,p.content,t.snapshot from approval_requests a join posts p on p.id=a.post_id join approval_targets t on t.approval_id=a.id where a.id=${review.approvalId}`,
  );
  expect(rows[0]).toMatchObject({
    status: 'invalidated',
    content: { text: d.body.content.text },
  });
  expect(JSON.stringify(rows)).not.toContain('Descripción privada');
});

it('cancela antes del dispatch y dos operadores reciben el mismo comprobante', async () => {
  const d = await demo();
  const {
    publications: [p],
  } = await d.post('publish', d.body);
  const claim = (await d.worker.claim(p))!;
  const { erase, preview } = await plan('post', p.postId);
  expect(preview.found).toMatchObject({ toCancel: 1, inProgress: 0 });
  const [first, second] = await Promise.all([erase(), erase()]);
  expect(first).toEqual(second);
  expect(first.status).toBe('completed');
  expect(await d.worker.dispatch(claim)).toBe(false);
  const { rows } = await run(
    sql`select outcome,dispatch_started_at from publication_attempts where publication_id=${p.id}`,
  );
  expect(rows).toEqual([{ outcome: 'abandoned', dispatch_started_at: null }]);
});

it('una entrega fallida con el post borrado nunca permite publicar la copia vacía', async () => {
  const d = await demo();
  await run(
    sql`update social_accounts set behavior='fail_permanent' where brand_id=${d.brandId}`,
  );
  const {
    publications: [p],
  } = await d.post('publish', d.body);
  expect(await d.worker.run(p)).toMatchObject({ status: 'failed' });
  await (await plan('post', p.postId)).erase();
  const retry = await d.send('publications/' + p.id + '/retry', {});
  expect(retry.json()).toMatchObject({
    error: { code: 'publication_not_retryable' },
  });
});

it('limpia la copia de revisión de una variante al borrar todo el espacio', async () => {
  const d = await demo();
  const { mediaId } = await d.post(
    'media?brandId=' + d.brandId,
    await sourcePhoto(),
  );
  const variant = await d.post('media/' + mediaId + '/variants', {
    maxWidth: 35,
  });
  const content = {
    ...d.body.content,
    media: [{ mediaId: variant.mediaId, altText: 'Descripción privada' }],
  };
  const review = await d.post('publish', { ...d.body, content });
  const result = await (await plan('workspace', d.workspaceId)).erase();
  expect(result.summary).toMatchObject({
    images: 2,
    approvals: 1,
    actor: expect.any(String),
  });
  const { rows } = await run(
    sql`select a.intent,t.snapshot from approval_requests a join approval_targets t on t.approval_id=a.id where a.id=${review.approvalId}`,
  );
  expect(JSON.stringify(rows)).not.toMatch(/privad[oa]/i);
  expect(
    (
      await run(
        sql`select id from media_assets where workspace_id=${d.workspaceId} and payload is not null`,
      )
    ).rowCount,
  ).toBe(0);
});

it('conserva el recibo de un post que solo menciona el identificador de otro', async () => {
  const d = await demo();
  const first = await d.post('publish', d.body);
  const mention = { ...d.body, content: { text: first.postId } };
  const intent = randomUUID();
  const second = await d.post('publish', mention, intent);
  await (await plan('post', first.postId)).erase();
  const replay = await d.post('publish', mention, intent);
  expect(replay.postId).toBe(second.postId);
});
