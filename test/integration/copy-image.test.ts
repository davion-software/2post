import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { collectImages } from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

type Media = {
  mediaId: string;
  version: number;
  bytes: number;
  sha256: string;
};
type Environment = 'test' | 'live';
let local: Awaited<ReturnType<typeof pilot>>;
let photo: Buffer;
beforeAll(async () => {
  [local, photo] = await Promise.all([pilot(), sourcePhoto()]);
});
afterAll(() => local?.close());
const db = () => local.database.db;

async function call(
  key: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  payload?: object,
  headers: Record<string, string> = {},
) {
  const r = await local.app.inject({
    method,
    url: '/v1/' + path,
    headers: { authorization: 'Bearer ' + key, ...headers },
    ...(payload ? { payload } : {}),
  });
  return { status: r.statusCode, body: r.body ? r.json() : undefined };
}
async function create(key: string, path: string, body: object) {
  const r = await call(key, 'POST', path, body);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; secret: string };
}
async function upload(key: string, brandId: string) {
  const r = await call(key, 'POST', 'media?brandId=' + brandId, photo, {
    'content-type': 'image/jpeg',
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Media;
}
const copy = (
  key: string,
  mediaId: string,
  destinationBrandId: string,
  intent: string = randomUUID(),
  headers: Record<string, string> = {},
) =>
  call(
    key,
    'POST',
    'media/' + mediaId + '/copies',
    { destinationBrandId },
    { 'idempotency-key': intent, ...headers },
  );
const code = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
async function usage(workspaceId: string) {
  const { rows } = await db().execute(
    sql`select occupied_bytes::int occupied,reserved_bytes::int reserved from subscription_allocations where workspace_id=${workspaceId}`,
  );
  return rows[0];
}
// Una persona con dos espacios y un agente que recibe permisos en cada uno.
async function spaces(environment: Environment = 'test') {
  const email = randomUUID() + '@example.test';
  const studio = await local.bootstrap('Davion Software', email);
  const personal = await local.bootstrap('Personal', email, true);
  const admin = studio[environment].secret;
  const other = personal[environment].secret;
  const from = (await create(admin, 'brands', { name: 'Mamiro' })).id;
  const near = (await create(admin, 'brands', { name: 'Davion' })).id;
  const far = (await create(other, 'brands', { name: 'Blog' })).id;
  const agentId = (await create(admin, 'agents', { name: 'editor' })).id;
  const { secret: agent } = await create(admin, 'api-keys', {
    agentId,
    name: 'editor',
  });
  const grant = (key: string, brandId: string, action: string) =>
    create(key, 'grants', { agentId, brandId, action });
  return { studio, personal, admin, other, from, near, far, agent, grant };
}

it('copia entre marcas del mismo espacio con identidad, conservación y contenido propios', async () => {
  const { admin, from, near } = await spaces();
  const original = await upload(admin, from);
  await db().execute(
    sql`update media_assets set alt_text='Tierra',source_host='origen.example.test',source_sha256=repeat('0',64) where id=${original.mediaId}`,
  );
  await call(
    admin,
    'PATCH',
    'media/' + original.mediaId,
    { saved: true, name: 'Interno', tags: ['privada'] },
    { 'if-match': '"' + original.version + '"' },
  );
  const r = await copy(admin, original.mediaId, near);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body).toMatchObject({
    status: 'ready',
    saved: false,
    tags: [],
    retentionReasons: [],
    altText: 'Tierra',
    bytes: original.bytes,
    sha256: original.sha256,
  });
  expect(r.body).not.toHaveProperty('name');
  expect(r.body.mediaId).not.toBe(original.mediaId);
  const { rows } = await db().execute(
    sql`select a.payload=b.payload as same,b.source_host from media_assets a,media_assets b where a.id=${original.mediaId} and b.id=${r.body.mediaId}`,
  );
  expect(rows).toEqual([{ same: true, source_host: null }]);

  // Sirve en su marca, no en la de origen, y sobrevive al borrado del original.
  const draft = (brandId: string, mediaId: string) =>
    call(admin, 'POST', 'posts', {
      brandId,
      content: { text: 'Foto', media: [{ mediaId }] },
    });
  expect((await draft(near, r.body.mediaId)).status).toBe(201);
  expect(code(await draft(from, r.body.mediaId))).toBe('media_not_found');
  await db().execute(
    sql`update media_assets set saved_at=null,expires_at=now()-interval '1 day' where id=${original.mediaId}`,
  );
  await db().transaction((tx) => collectImages(tx, 'test', new Date()));
  const get = async (id: string) =>
    (await call(admin, 'GET', 'media/' + id)).status;
  expect(await get(original.mediaId)).toBe(404);
  expect(await get(r.body.mediaId)).toBe(200);
  expect((await copy(admin, original.mediaId, near)).status).toBe(404);
});

it('un agente copia a otro espacio solo con los tres permisos y cada parte conserva su auditoría', async () => {
  const d = await spaces();
  const { mediaId } = await upload(d.admin, d.from);
  const intent = randomUUID();
  const attempt = () => copy(d.agent, mediaId, d.far, intent);
  await d.grant(d.admin, d.from, 'brands:read');
  expect((await attempt()).status).toBe(403);
  await d.grant(d.admin, d.from, 'posts:read');
  const unauthorized = await attempt();
  expect(unauthorized.status).toBe(403);
  expect(JSON.stringify(unauthorized.body)).toContain('media:export');
  const exporting = await d.grant(d.admin, d.from, 'media:export');
  // Una marca de destino que no ve se comporta como inexistente.
  expect((await attempt()).status).toBe(404);
  await d.grant(d.other, d.far, 'posts:read');
  expect((await attempt()).status).toBe(403);
  await d.grant(d.other, d.far, 'posts:write');
  // El selector, si se envía, es el espacio de destino.
  expect(
    (
      await copy(d.agent, mediaId, d.far, intent, {
        'x-workspace-id': d.studio.workspaceId,
      })
    ).status,
  ).toBe(404);
  const done = await copy(d.agent, mediaId, d.far, intent, {
    'x-workspace-id': d.personal.workspaceId,
  });
  expect(done.status, JSON.stringify(done.body)).toBe(201);

  const { rows } = await db().execute(
    sql`select workspace_id,action,resource_id from audit_events where action in ('media.exported','media.copied') and workspace_id in (${d.studio.workspaceId},${d.personal.workspaceId}) order by action`,
  );
  expect(rows).toEqual([
    {
      workspace_id: d.personal.workspaceId,
      action: 'media.copied',
      resource_id: done.body.mediaId,
    },
    {
      workspace_id: d.studio.workspaceId,
      action: 'media.exported',
      resource_id: mediaId,
    },
  ]);

  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + d.agent } },
    }),
  );
  const names = async () => (await client.listTools()).tools.map((t) => t.name);
  try {
    expect(await names()).toContain('copy_media');
    const again = await client.callTool({
      name: 'copy_media',
      arguments: { mediaId, destinationBrandId: d.far, idempotencyKey: intent },
    });
    expect(again.structuredContent).toEqual(done.body);
    // Revocar la exportación impide recuperar incluso un recibo anterior.
    const revoked = await call(d.admin, 'DELETE', 'grants/' + exporting.id);
    expect(revoked.status).toBe(200);
    expect((await attempt()).status).toBe(403);
    expect(await names()).not.toContain('copy_media');
  } finally {
    await client.close();
  }
  // La copia ya entregada pertenece al destino.
  expect(
    (await call(d.other, 'GET', 'media/' + done.body.mediaId)).status,
  ).toBe(200);
});

it('repite la copia sin duplicarla, también cuando el original ya no existe', async () => {
  const { admin, from, near } = await spaces();
  const { mediaId } = await upload(admin, from);
  const intent = randomUUID();
  const pair = await Promise.all([
    copy(admin, mediaId, near, intent),
    copy(admin, mediaId, near, intent),
  ]);
  const first = pair.find((r) => r.status === 201)!;
  for (const r of pair)
    if (r.status === 201) expect(r.body).toEqual(first.body);
    else expect(code(r)).toBe('idempotency_request_in_progress');
  await db().transaction((tx) =>
    collectImages(tx, 'test', new Date(Date.now() + 8 * 86400000)),
  );
  expect((await call(admin, 'GET', 'media/' + mediaId)).status).toBe(404);
  expect((await copy(admin, mediaId, near, intent)).body).toEqual(first.body);
  const { rows } = await db().execute(
    sql`select count(*)::int copies from media_assets where brand_id=${near}`,
  );
  expect(rows).toEqual([{ copies: 1 }]);
  const third = (await create(admin, 'brands', { name: 'Otra' })).id;
  expect(code(await copy(admin, mediaId, third, intent))).toBe(
    'idempotency_key_reused',
  );
});

it('descuenta el espacio del destino y no deja rastro si falta capacidad', async () => {
  const d = await spaces('live');
  const { mediaId, bytes } = await upload(d.admin, d.from);
  for (const [key, brandId, action] of [
    [d.admin, d.from, 'posts:read'],
    [d.admin, d.from, 'media:export'],
    [d.other, d.far, 'posts:write'],
  ] as const)
    await d.grant(key, brandId, action);
  const limit = (n: number) =>
    db().execute(
      sql`update subscription_allocations set storage_bytes=${n},version=version+1,updated_at=now() where workspace_id=${d.personal.workspaceId}`,
    );
  await limit(bytes - 1);
  const full = await copy(d.agent, mediaId, d.far);
  expect(full.status).toBe(409);
  expect(code(full)).toBe('storage_limit_exceeded');
  expect(await usage(d.personal.workspaceId)).toEqual({
    occupied: 0,
    reserved: 0,
  });
  await limit(bytes);
  // Dos copias compiten por la última plaza.
  const race = await Promise.all([
    copy(d.agent, mediaId, d.far),
    copy(d.agent, mediaId, d.far),
  ]);
  expect(race.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
    201, 409,
  ]);
  expect(await usage(d.personal.workspaceId)).toEqual({
    occupied: bytes,
    reserved: 0,
  });
  expect(await usage(d.studio.workspaceId)).toEqual({
    occupied: bytes,
    reserved: 0,
  });
});

it('dos copias en sentidos opuestos entre espacios terminan sin bloquearse', async () => {
  const d = await spaces();
  for (const action of ['posts:read', 'media:export', 'posts:write']) {
    await d.grant(d.admin, d.from, action);
    await d.grant(d.other, d.far, action);
  }
  const [a, b] = [await upload(d.admin, d.from), await upload(d.other, d.far)];
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      i % 2
        ? copy(d.agent, a.mediaId, d.far)
        : copy(d.agent, b.mediaId, d.from),
    ),
  );
  expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
});

it('rechaza la misma marca, otro entorno, recursos ajenos y peticiones incompletas', async () => {
  const { admin, studio, from, near } = await spaces();
  const { mediaId } = await upload(admin, from);
  expect(code(await copy(admin, mediaId, from))).toBe('media_same_brand');
  const live = await create(studio.live.secret, 'brands', { name: 'Real' });
  expect((await copy(admin, mediaId, live.id)).status).toBe(404);
  expect((await copy(studio.live.secret, mediaId, live.id)).status).toBe(404);
  const stranger = await spaces();
  expect((await copy(stranger.admin, mediaId, stranger.from)).status).toBe(404);
  expect((await copy(admin, mediaId, stranger.from)).status).toBe(404);
  const path = 'media/' + mediaId + '/copies';
  expect(
    code(await call(admin, 'POST', path, { destinationBrandId: near })),
  ).toBe('idempotency_key_required');
  for (const body of [{}, { destinationBrandId: near, includeSources: true }])
    expect(
      (
        await call(admin, 'POST', path, body, {
          'idempotency-key': randomUUID(),
        })
      ).status,
    ).toBe(422);
});
