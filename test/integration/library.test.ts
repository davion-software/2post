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
  sha256: string;
  name?: string;
  expiresAt: string | null;
};
const day = 86400000;
let local: Awaited<ReturnType<typeof pilot>>;
let photo: Buffer;
beforeAll(async () => {
  [local, photo] = await Promise.all([pilot(), sourcePhoto()]);
});
afterAll(() => local?.close());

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
async function fixture() {
  const owner = await local.bootstrap('Fotos', randomUUID() + '@example.test');
  const key = owner.test.secret;
  const brand = await call(key, 'POST', 'brands', { name: 'Mamiro' });
  return { key, brandId: brand.body.id as string };
}
async function upload(key: string, brandId: string, intent?: string) {
  const r = await call(key, 'POST', 'media?brandId=' + brandId, photo, {
    'content-type': 'image/jpeg',
    ...(intent ? { 'idempotency-key': intent } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Media;
}
const patch = (key: string, m: Media, body: object, version = m.version) =>
  call(key, 'PATCH', 'media/' + m.mediaId, body, {
    'if-match': '"' + version + '"',
  });
async function save(key: string, m: Media, body: object = {}) {
  const r = await patch(key, m, { saved: true, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Media;
}
async function find(key: string, brandId: string, query = '') {
  const r = await call(key, 'GET', 'media?brandId=' + brandId + query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.data as Media[]).map((m) => m.mediaId);
}
const collect = (days: number) =>
  local.database.db.transaction((tx) =>
    collectImages(tx, 'test', new Date(Date.now() + days * day)),
  );
async function agent(admin: string, brandId: string, actions: string[]) {
  const a = await call(admin, 'POST', 'agents', { name: 'lector' });
  const agentId = a.body.id as string;
  const k = await call(admin, 'POST', 'api-keys', { agentId, name: 'lector' });
  for (const action of actions) {
    const g = await call(admin, 'POST', 'grants', { brandId, agentId, action });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
  }
  return k.body.secret as string;
}

it('guarda por REST y localiza por MCP la misma imagen, sin tocar bytes ni versiones ajenas', async () => {
  const { key, brandId } = await fixture();
  const media = await upload(key, brandId);
  expect(media).toMatchObject({ saved: false, tags: [], version: 2 });
  expect(await find(key, brandId)).toEqual([]);
  expect(await find(key, brandId, '&saved=false')).toEqual([media.mediaId]);

  const saved = await save(key, media, {
    name: '  Lanzamiento de Mamiro ',
    tags: ['Lanzamiento', ' lanzamiento', 'Café'],
  });
  expect(saved).toMatchObject({
    saved: true,
    name: 'Lanzamiento de Mamiro',
    tags: ['lanzamiento', 'café'],
    version: 3,
    sha256: media.sha256,
    expiresAt: null,
    retentionReasons: ['library'],
  });

  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  try {
    const found = await client.callTool({
      name: 'list_media',
      arguments: { brandId, q: 'mamiro', tag: 'CAFÉ' },
    });
    expect(found.structuredContent).toEqual({
      data: [saved],
      nextCursor: null,
    });
    const args = { mediaId: media.mediaId, name: null };
    const stale = await client.callTool({
      name: 'update_media',
      arguments: { ...args, expectedVersion: 99 },
    });
    expect(stale.isError).toBe(true);
    const renamed = await client.callTool({
      name: 'update_media',
      arguments: { ...args, expectedVersion: 3 },
    });
    expect(renamed.structuredContent).toMatchObject({
      saved: true,
      tags: ['lanzamiento', 'café'],
      version: 4,
    });
    expect(renamed.structuredContent).not.toHaveProperty('name');
  } finally {
    await client.close();
  }
  expect((await call(key, 'GET', 'media/' + media.mediaId)).body.version).toBe(
    4,
  );
});

it('la limpieza respeta lo guardado y al retirarlo concede siete días completos', async () => {
  const { key, brandId } = await fixture();
  const [kept, loose, draft] = [
    await save(key, await upload(key, brandId)),
    await upload(key, brandId),
    await save(key, await upload(key, brandId)),
  ];
  const post = await call(key, 'POST', 'posts', {
    brandId,
    content: { text: 'Foto', media: [{ mediaId: draft.mediaId }] },
  });
  expect(post.status).toBe(201);
  const read = async (m: Media) =>
    (await call(key, 'GET', 'media/' + m.mediaId)).status;
  // La carga original ya habría vencido.
  await local.database.db.execute(
    sql`update media_assets set expires_at=now()-interval '30 days' where brand_id=${brandId}`,
  );
  await collect(0);
  expect([await read(kept), await read(loose), await read(draft)]).toEqual([
    200, 404, 200,
  ]);

  const removed = await patch(key, kept, { saved: false });
  expect(removed.body).toMatchObject({ saved: false, retentionReasons: [] });
  const left = Date.parse(removed.body.expiresAt) - Date.now();
  expect(left).toBeGreaterThan(6.9 * day);
  expect(left).toBeLessThanOrEqual(7 * day);
  const used = await patch(key, draft, { saved: false });
  expect(used.body).toMatchObject({
    expiresAt: null,
    retentionReasons: ['post'],
  });
  const current = await call(key, 'GET', 'posts/' + post.body.id);
  expect(current.body.version).toBe(post.body.version);
  expect(current.body.content).toEqual(post.body.content);

  // Repetir la retirada no alarga el plazo.
  const again = await patch(key, removed.body, { saved: false });
  expect(again.body.expiresAt).toBe(removed.body.expiresAt);
  await collect(6.9);
  expect(await read(kept)).toBe(200);
  await collect(7.1);
  expect([await read(kept), await read(draft)]).toEqual([404, 200]);
  const { rows } = await local.database.db.execute(
    sql`select name,tags,saved_at from media_assets where id=${kept.mediaId}`,
  );
  expect(rows).toEqual([{ name: null, tags: [], saved_at: null }]);
});

it('busca sin tildes ni mayúsculas, trata los comodines como texto y combina filtros', async () => {
  const { key, brandId } = await fixture();
  const names = ['ÁRBOL de Navidad', '50% de descuento', 'pie_de_foto'];
  const ids: string[] = [];
  for (const name of names)
    ids.push(
      (await save(key, await upload(key, brandId), { name, tags: ['a b'] }))
        .mediaId,
    );
  const q = (text: string) =>
    find(key, brandId, '&q=' + encodeURIComponent(text));
  expect(await q('arbol')).toEqual([ids[0]]);
  expect(await q('Árbol')).toEqual([ids[0]]);
  expect(await q('A\u0301RBOL')).toEqual([ids[0]]);
  expect(await q('%')).toEqual([ids[1]]);
  expect(await q('_')).toEqual([ids[2]]);
  expect(await q('nada')).toEqual([]);
  expect(await find(key, brandId, '&tag=A%20B&mimeType=image/jpeg')).toEqual(
    ids.toReversed(),
  );
  expect(await find(key, brandId, '&tag=a')).toEqual([]);
  expect(await find(key, brandId, '&mimeType=image/png')).toEqual([]);
});

it('pagina sin repetir y rechaza cursores de otra consulta', async () => {
  const { key, brandId } = await fixture();
  const ids: string[] = [];
  for (let i = 0; i < 3; i++)
    ids.push((await save(key, await upload(key, brandId))).mediaId);
  const first = await call(key, 'GET', `media?brandId=${brandId}&limit=2`);
  const cursor = encodeURIComponent(first.body.nextCursor);
  const next = await call(
    key,
    'GET',
    `media?brandId=${brandId}&limit=2&cursor=${cursor}`,
  );
  expect(next.body.nextCursor).toBeNull();
  expect(
    [...first.body.data, ...next.body.data].map((m: Media) => m.mediaId),
  ).toEqual(ids.toReversed());
  const other = await call(
    key,
    'GET',
    `media?brandId=${brandId}&saved=false&cursor=${cursor}`,
  );
  expect(other.status).toBe(400);
  expect(other.body.error.code).toBe('invalid_cursor');
});

it('exige versión, permisos sobre la marca y datos válidos', async () => {
  const { key, brandId } = await fixture();
  const other = await fixture();
  const media = await save(key, await upload(key, brandId));
  const path = 'media/' + media.mediaId;
  expect((await call(key, 'PATCH', path, { saved: false })).status).toBe(428);
  expect((await patch(key, media, { saved: false }, 1)).status).toBe(412);
  const race = await Promise.all([
    patch(key, media, { name: 'uno' }),
    patch(key, media, { name: 'dos' }),
  ]);
  expect(race.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
    200, 412,
  ]);
  const current = race.find((r) => r.status === 200)!.body as Media;
  expect((await patch(key, current, {})).status).toBeGreaterThanOrEqual(400);
  for (const body of [
    { name: ' ' },
    { name: 'x'.repeat(121) },
    { name: 'a\nb' },
    { tags: Array(21).fill('a') },
    { tags: ['x'.repeat(41)] },
    { saved: 'true' },
    { sha256: 'x' },
  ])
    expect((await patch(key, current, body)).status).toBe(422);

  expect((await patch(other.key, current, { saved: false })).status).toBe(404);
  expect(
    (await call(other.key, 'GET', 'media?brandId=' + brandId)).status,
  ).toBe(404);
  expect(await find(other.key, other.brandId)).toEqual([]);
  const reader = await agent(key, brandId, ['posts:read']);
  expect(await find(reader, brandId)).toEqual([media.mediaId]);
  expect((await patch(reader, current, { saved: false })).status).toBe(403);
  const hidden = await call(key, 'POST', 'brands', { name: 'Privada' });
  expect(
    (await call(reader, 'GET', 'media?brandId=' + hidden.body.id)).status,
  ).toBe(404);
  expect((await call(key, 'GET', path)).body).toEqual(current);
});

it('recupera un recibo de carga anterior a la biblioteca', async () => {
  const { key, brandId } = await fixture();
  const intent = randomUUID();
  const media = await upload(key, brandId, intent);
  const { rowCount } = await local.database.db.execute(
    sql`update idempotency_records set response_json=response_json-'tags' where brand_id=${brandId}`,
  );
  expect(rowCount).toBe(1);
  expect(await upload(key, brandId, intent)).toEqual(media);
});
