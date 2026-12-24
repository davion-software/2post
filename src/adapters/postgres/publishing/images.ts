import {
  and,
  eq,
  or,
  sql,
  inArray,
  isNotNull,
  isNull,
  ne,
  getTableColumns,
} from 'drizzle-orm';
import {
  images,
  imageUses,
} from '../../../modules/publishing/publishing.schema.js';
import { lockCapacity } from '../capacity.js';
import { allocations } from '../../../modules/billing/billing.schema.js';
import {
  fail,
  type Draft,
  type ImageInfo,
  type StoredImage,
  type MediaRef,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import type { Snapshot } from '../../../modules/publishing/domain/plan.js';
import {
  denied,
  missing,
} from '../../../modules/identity/application/access.js';
import { clock, type Tx } from '../access/directory.js';
import { checkVersion } from './accounts.js';
import { readPage } from './pagination.js';
import type { PreparedImage } from '../../prepare-image.js';
import {
  change,
  need,
  scopeFor,
  event,
  allowed,
  type Session,
  type Scope,
} from './session.js';

const day = 86400000;
const {
  payload: _payload,
  reducedPayload: _reducedPayload,
  ...metadata
} = getTableColumns(images);
export const imageMetadata = metadata;
type Asset = Omit<typeof images.$inferSelect, 'payload' | 'reducedPayload'>;
// Borra los bytes y lo que describe la copia. Conserva la fila para el historial.
export const erased = {
  status: 'deleted',
  payload: null,
  altText: null,
  sourceHost: null,
  sourceSha256: null,
  savedAt: null,
  name: null,
  tags: [],
  reducedPayload: null,
  reducedBytes: null,
  reducedWidth: null,
  reducedHeight: null,
  reducedSha256: null,
};
const scoped = (b: Scope) =>
  and(
    eq(images.workspaceId, b.workspaceId),
    eq(images.environment, b.environment),
    eq(images.brandId, b.brandId),
  );
export async function space(tx: Tx, b: Scope, bytes: number) {
  if (b.environment === 'test') {
    const [row] = await tx
      .select({ total: sql<number>`coalesce(sum(bytes),0)::int` })
      .from(images)
      .where(
        and(
          eq(images.workspaceId, b.workspaceId),
          eq(images.environment, 'test'),
          ne(images.status, 'deleted'),
        ),
      );
    if (row!.total + bytes > 64 * 1024 * 1024)
      fail('storage_limit_exceeded', 409);
    return;
  }
  const availableBytes =
    (await lockCapacity(tx, b.workspaceId))?.freeBytes ?? 0;
  if (bytes > availableBytes)
    fail('storage_limit_exceeded', 409, {
      requiredBytes: bytes,
      availableBytes,
      deficitBytes: bytes - availableBytes,
    });
  await tx
    .update(allocations)
    .set({
      reservedBytes: sql`reserved_bytes+${bytes}`,
      updatedAt: sql`clock_timestamp()`,
      version: sql`version+1`,
    })
    .where(eq(allocations.workspaceId, b.workspaceId));
}
async function move(
  tx: Tx,
  row: Asset,
  reserved: number,
  occupied: number,
  now: Date,
) {
  if (row.environment === 'test') return;
  const updated = await tx
    .update(allocations)
    .set({
      ...change(now),
      occupiedBytes: sql`occupied_bytes+${occupied}`,
      reservedBytes: sql`reserved_bytes+${reserved}`,
    })
    .where(eq(allocations.workspaceId, row.workspaceId))
    .returning({ id: allocations.id });
  if (!updated.length) fail('storage_limit_exceeded', 409);
}
export async function reserveImage(
  s: Session,
  b: Scope,
  prepared: PreparedImage,
  source?: { sourceHost: string; sourceSha256: string },
) {
  const { payload: _bytes, reduced: _reduced, original, ...info } = prepared;
  await space(s.tx, b, info.bytes);
  const [row] = await s.tx
    .insert(images)
    .values({
      ...b,
      ...info,
      ...source,
      originalWidth: original?.width,
      originalHeight: original?.height,
      status: 'reserved',
      expiresAt: new Date(+s.now + day),
    })
    .returning(metadata);
  return row!;
}
export async function finishImage(
  s: Session,
  b: Scope,
  id: string,
  { payload, reduced }: PreparedImage,
) {
  const [row] = await s.tx
    .update(images)
    .set({
      ...change(s.now),
      payload,
      reducedPayload: reduced?.payload,
      reducedBytes: reduced?.bytes,
      reducedWidth: reduced?.width,
      reducedHeight: reduced?.height,
      reducedSha256: reduced?.sha256,
      status: 'ready',
      expiresAt: new Date(+s.now + 7 * day),
    })
    .where(
      and(
        scoped(b),
        eq(images.id, id),
        eq(images.status, 'reserved'),
        sql`expires_at>clock_timestamp()`,
      ),
    )
    .returning(metadata);
  if (!row) fail('media_not_ready', 409);
  await move(s.tx, row, -row.bytes, row.bytes, s.now);
  await event(s, b, 'media.ready', id);
  return describeOne(s.tx, row, s.now);
}
// Resuelve las dos marcas y comprueba el permiso en cada una. Sirve también para repetir un recibo,
// aunque el origen ya se haya borrado.
export async function copyScopes(
  s: Session,
  c: PublishingCommand<'copy_media'>,
) {
  const [row] = await s.tx
    .select({ brandId: images.brandId })
    .from(images)
    .where(
      and(
        eq(images.id, c.params.mediaId!),
        eq(images.environment, s.data.actor.environment),
      ),
    );
  if (!row) missing();
  const from = scopeFor(s, row.brandId);
  for (const action of ['posts:read', 'media:export'])
    if (!allowed(s, from, action)) denied(action);
  const to = scopeFor(s, c.body.destinationBrandId);
  need(s, to, 'posts:write');
  if (from.brandId === to.brandId) fail('media_same_brand');
  return { from, to };
}
export async function copyImage(
  s: Session,
  from: Scope,
  to: Scope,
  mediaId: string,
) {
  const source = and(scoped(from), eq(images.id, mediaId));
  const [row] = await s.tx
    .select(metadata)
    .from(images)
    .where(source)
    .for('share');
  if (!row || row.status === 'deleted') missing();
  if (row.status !== 'ready') fail('media_not_ready', 409);
  await space(s.tx, to, row.bytes);
  // Los bytes no salen de PostgreSQL, que vuelve a comprobar la huella al insertarlos.
  const inserted = await s.tx.execute<{
    id: string;
  }>(sql`insert into media_assets(workspace_id,environment,brand_id,status,mime_type,bytes,width,height,sha256,alt_text,payload,original_width,original_height,reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256,expires_at)
 select ${to.workspaceId},environment,${to.brandId},'ready',mime_type,bytes,width,height,sha256,alt_text,payload,original_width,original_height,reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256,${new Date(+s.now + 7 * day)}
 from media_assets where id=${mediaId} returning id`);
  const [copy] = await s.tx
    .select(metadata)
    .from(images)
    .where(and(scoped(to), eq(images.id, inserted.rows[0]!.id)));
  await move(s.tx, copy!, -row.bytes, row.bytes, s.now);
  await event(s, from, 'media.exported', mediaId);
  await event(s, to, 'media.copied', copy!.id);
  return describeOne(s.tx, copy!, s.now);
}
async function retention(tx: Tx, rows: Asset[], now: Date) {
  const ids = rows.map((row) => row.id);
  const uses = await tx.execute<{
    id: string;
    draft: boolean;
    approval: boolean;
    active: boolean;
    last: Date | null;
  }>(sql`
 select u.media_id id, bool_or(u.post_id is not null) draft,
 bool_or(a.status='pending' and a.expires_at>${now}) approval,
 bool_or(p.status in ('scheduled','queued','publishing','retry_scheduled','unknown')) active,
 max(p.updated_at) as last
 from media_uses u left join approval_requests a on a.id=u.approval_id left join publications p on p.id=u.publication_id
 where ${inArray(sql`u.media_id`, ids)} group by u.media_id`);
  const used = new Map(uses.rows.map((r) => [r.id, r]));
  return rows.map((row) => {
    const r = used.get(row.id);
    const reasons: string[] = [];
    if (row.savedAt) reasons.push('library');
    if (r?.draft) reasons.push('post');
    if (r?.approval) reasons.push('approval');
    if (r?.active) reasons.push('publication');
    const last = r?.last ? +new Date(r.last) + 90 * day : 0;
    const expiresAt = reasons.length
      ? null
      : new Date(Math.max(last, +row.expiresAt));
    if (last > +now && !r?.active) reasons.push('history');
    return { expiresAt, retentionReasons: reasons };
  });
}
function reducedCopy(row: Asset): StoredImage['reduced'] {
  const { reducedBytes: bytes, reducedSha256: sha256 } = row;
  const { reducedWidth: width, reducedHeight: height } = row;
  if (!bytes || !width || !height || !sha256) return undefined;
  return { bytes, width, height, sha256 };
}
async function describe(tx: Tx, rows: Asset[], now: Date) {
  if (!rows.length) return [];
  const kept = await retention(tx, rows, now);
  return rows.map((row, i) => ({ ...view(row), ...kept[i]! }));
}
async function describeOne(tx: Tx, row: Asset, now: Date) {
  const [item] = await describe(tx, [row], now);
  return item!;
}
function view(row: Asset) {
  const {
    id,
    createdAt: _created,
    updatedAt: _updated,
    altText,
    sourceHost: _host,
    sourceSha256: _source,
    savedAt,
    name,
    originalWidth,
    originalHeight,
    reducedBytes: _bytes,
    reducedWidth: _width,
    reducedHeight: _height,
    reducedSha256: _sha256,
    ...data
  } = row;
  return {
    ...data,
    mediaId: id,
    altText: altText ?? undefined,
    type: 'image',
    saved: !!savedAt,
    name: name ?? undefined,
    metadataStripped: true,
    resizedFrom:
      originalWidth && originalHeight
        ? { width: originalWidth, height: originalHeight }
        : undefined,
    reduced: reducedCopy(row),
  };
}
export async function getImage(s: Session, id: string) {
  const [row] = await s.tx
    .select(metadata)
    .from(images)
    .where(
      and(
        eq(images.id, id),
        eq(images.environment, s.data.actor.environment),
        ne(images.status, 'deleted'),
      ),
    );
  if (!row) missing();
  const b = scopeFor(s, row.brandId);
  need(s, b, 'posts:read');
  if (row.status !== 'ready') fail('media_not_ready', 409);
  return describeOne(s.tx, row, s.now);
}
// Compara sin mayúsculas ni tildes.
const folded = (value: unknown) =>
  sql`regexp_replace(lower(normalize(${value},NFD)),'[\\u0300-\\u036f]','','g')`;
export async function listImages(
  s: Session,
  c: PublishingCommand<'list_media'>,
) {
  const { brandId, saved = true, q, tag, mimeType } = c.body;
  const b = scopeFor(s, brandId);
  need(s, b, 'posts:read');
  const where = and(
    scoped(b),
    eq(images.status, 'ready'),
    saved ? isNotNull(images.savedAt) : isNull(images.savedAt),
    q
      ? sql`strpos(${folded(images.name)},${folded(sql`${q}::text`)})>0`
      : undefined,
    tag ? sql`${tag}=any(${images.tags})` : undefined,
    mimeType ? eq(images.mimeType, mimeType) : undefined,
  );
  const page = await readPage(s, c, images, where, (condition, order, limit) =>
    s.tx
      .select(metadata)
      .from(images)
      .where(condition)
      .orderBy(...order)
      .limit(limit),
  );
  return { ...page, data: await describe(s.tx, page.data, s.now) };
}
export async function updateImage(
  s: Session,
  c: PublishingCommand<'update_media'>,
) {
  const [row] = await s.tx
    .select(metadata)
    .from(images)
    .where(
      and(
        eq(images.id, c.params.mediaId!),
        eq(images.environment, s.data.actor.environment),
        ne(images.status, 'deleted'),
      ),
    )
    .for('update');
  if (!row) missing();
  const b = scopeFor(s, row.brandId);
  need(s, b, 'posts:write');
  if (row.status !== 'ready') fail('media_not_ready', 409);
  checkVersion(c, row.version);
  const { saved, name, tags } = c.body;
  if (saved === undefined && name === undefined && !tags)
    fail('invalid_request');
  const [updated] = await s.tx
    .update(images)
    .set({
      ...change(s.now),
      name,
      tags: tags && [...new Set(tags)],
      ...(saved && !row.savedAt ? { savedAt: s.now } : {}),
      // Al retirarla vuelve a ser temporal, con el plazo completo.
      ...(saved === false && row.savedAt
        ? { savedAt: null, expiresAt: new Date(+s.now + 7 * day) }
        : {}),
    })
    .where(eq(images.id, row.id))
    .returning(metadata);
  await event(s, b, c.op, row.id);
  return describeOne(s.tx, updated!, s.now);
}
export async function lookupImages(s: Session, b: Scope, refs: MediaRef[]) {
  const ids = [...new Set(refs.map((r) => r.mediaId))];
  const result = new Map<string, StoredImage>();
  if (!ids.length) return result;
  const rows = await s.tx
    .select(metadata)
    .from(images)
    .where(
      and(scoped(b), inArray(images.id, ids), ne(images.status, 'deleted')),
    )
    .orderBy(images.id)
    .for('share');
  if (rows.length !== ids.length) fail('media_not_found');
  for (const row of rows) {
    if (row.status !== 'ready') fail('media_not_ready', 409);
    const { id: mediaId, sha256, mimeType, bytes, width, height } = row;
    result.set(mediaId, {
      mediaId,
      sha256,
      mimeType: mimeType as ImageInfo['mimeType'],
      bytes,
      width,
      height,
      reduced: reducedCopy(row),
    });
  }
  return result;
}
export function draftRefs(draft: Draft) {
  return [
    draft.content,
    ...Object.values(draft.overrides ?? {}),
    ...(draft.targets ?? []).map((t) => t.content),
  ].flatMap((v) => v?.media ?? []);
}
export async function bindDraft(
  s: Session,
  b: Scope,
  postId: string,
  refs: MediaRef[],
) {
  const items = await lookupImages(s, b, refs);
  const detached = await s.tx
    .delete(imageUses)
    .where(eq(imageUses.postId, postId))
    .returning({ id: imageUses.mediaId });
  if (detached.length)
    await s.tx
      .update(images)
      .set({ ...change(s.now), expiresAt: new Date(+s.now + 7 * day) })
      .where(
        and(
          scoped(b),
          inArray(
            images.id,
            detached.map((r) => r.id).filter((id) => !items.has(id)),
          ),
        ),
      );
  if (items.size)
    await s.tx
      .insert(imageUses)
      .values(
        Array.from(items.keys(), (mediaId) => ({ ...b, postId, mediaId })),
      );
}
export async function bindSnapshots(
  s: Session,
  b: Scope,
  owner: { publicationId: string } | { approvalId: string },
  targets: Snapshot[],
) {
  const refs = targets.flatMap((t) => t.content.media);
  const items = await lookupImages(s, b, refs);
  if (!items.size) return;
  await s.tx
    .insert(imageUses)
    .values(
      Array.from(items.keys(), (mediaId) => ({
        workspaceId: b.workspaceId,
        environment: b.environment,
        brandId: b.brandId,
        ...owner,
        mediaId,
      })),
    )
    .onConflictDoNothing();
}
const chunkBytes = 256 * 1024;
export async function privateImage(tx: Tx, b: Scope, info: ImageInfo) {
  const found = and(
    scoped(b),
    eq(images.id, info.mediaId),
    eq(images.status, 'ready'),
    or(eq(images.sha256, info.sha256), eq(images.reducedSha256, info.sha256)),
  );
  // La fila queda fija para que todos los trozos salgan de los mismos bytes.
  const [asset] = await tx
    .select({
      full: sql<boolean>`${images.sha256}=${info.sha256}`,
      bytes: images.bytes,
      reducedBytes: images.reducedBytes,
    })
    .from(images)
    .where(found)
    .for('share');
  if (!asset) return;
  const column = asset.full ? images.payload : images.reducedPayload;
  const payload = Buffer.alloc(
    (asset.full ? asset.bytes : asset.reducedBytes) ?? 0,
  );
  // PostgreSQL entrega los bytes como texto. De una vez, una foto de 5 MB deja unos 15 MB por liberar.
  for (let at = 0; at < payload.length; at += chunkBytes) {
    const [part] = await tx
      .select({
        chunk: sql<Buffer>`substring(${column} from ${at + 1}::int for ${chunkBytes}::int)`,
      })
      .from(images)
      .where(found);
    if (!part) return;
    part.chunk.copy(payload, at);
  }
  return payload;
}
async function discardReservation(tx: Tx, id: string) {
  const now = await clock(tx);
  const [row] = await tx
    .update(images)
    .set({ ...change(now), status: 'deleted' })
    .where(and(eq(images.id, id), eq(images.status, 'reserved')))
    .returning(metadata);
  if (row) await move(tx, row, -row.bytes, 0, now);
}
export async function collectImages(
  tx: Tx,
  environment: Scope['environment'],
  now: Date,
) {
  const rows = await tx
    .select(metadata)
    .from(images)
    .where(
      and(
        eq(images.environment, environment),
        ne(images.status, 'deleted'),
        isNull(images.savedAt),
        sql`expires_at<=${now} and exists (select 1 from brands where id=media_assets.brand_id and status='active' for share)`,
      ),
    )
    .orderBy(images.expiresAt)
    .limit(100)
    .for('update', { skipLocked: true });
  for (const row of rows) {
    if (row.status === 'reserved') {
      await discardReservation(tx, row.id);
      continue;
    }
    const [kept] = await retention(tx, [row], now);
    const expiresAt = kept!.expiresAt;
    if (!expiresAt || expiresAt > now) {
      await tx
        .update(images)
        .set({ ...change(now), expiresAt: expiresAt ?? new Date(+now + day) })
        .where(eq(images.id, row.id));
      continue;
    }
    await tx
      .update(images)
      .set({ ...change(now), ...erased })
      .where(eq(images.id, row.id));
    await move(tx, row, 0, -row.bytes, now);
  }
}
