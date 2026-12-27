import { and, eq, isNull, sql, asc } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  posts,
  images,
  prepared,
  publications,
  approvals,
  decisions,
  revisions,
  brandHistory,
  transfers,
  imageUses,
} from '../../../modules/publishing/publishing.schema.js';
import { socialAccounts } from '../../../modules/workspaces/brands.schema.js';
import {
  fail,
  storedIntent,
  storedSnapshot,
  type Draft,
} from '../../../modules/publishing/publishing.contracts.js';
import type { Tx } from '../access/directory.js';
import { hash, type Scope } from './session.js';
import { space, draftRefs, imageMetadata } from './images.js';
import { terminalTime } from './delivery.js';
import type { Snapshot } from '../../../modules/publishing/domain/plan.js';

export type Transfer = typeof transfers.$inferSelect;
const pending = ['queued', 'scheduled', 'retry_scheduled'];
function target(t: Snapshot) {
  return {
    accountId: t.accountId,
    network: t.network,
    content: t.content,
    scheduledAt: t.scheduledAt,
    timeZone: t.timeZone,
    image: t.image,
  };
}
export async function inventory(tx: Tx, id: string) {
  const accounts = await tx
    .select({
      id: socialAccounts.id,
      name: socialAccounts.name,
      network: socialAccounts.network,
      externalId: socialAccounts.externalId,
      accountType: socialAccounts.accountType,
      version: socialAccounts.version,
    })
    .from(socialAccounts)
    .where(eq(socialAccounts.brandId, id))
    .orderBy(socialAccounts.id);
  const media = await tx
    .select(imageMetadata)
    .from(images)
    .where(and(eq(images.brandId, id), sql`status<>'deleted'`))
    .orderBy(images.id);
  const drafts = await tx
    .select()
    .from(posts)
    .where(and(eq(posts.brandId, id), isNull(posts.deletedAt)))
    .orderBy(posts.id);
  const variants = await tx
    .select()
    .from(prepared)
    .where(eq(prepared.brandId, id))
    .orderBy(prepared.postId, prepared.position);
  const sent = await tx
    .select()
    .from(publications)
    .where(eq(publications.brandId, id))
    .orderBy(publications.id);
  if (
    sent.some((p) => ['publishing', 'unknown'].includes(p.status)) ||
    media.some((m) => m.status !== 'ready')
  )
    fail('transfer_busy', 409);
  const history = await tx
    .select()
    .from(revisions)
    .where(eq(revisions.brandId, id))
    .orderBy(revisions.publicationId, asc(revisions.version));
  const reviews = await tx
    .select()
    .from(approvals)
    .where(eq(approvals.brandId, id))
    .orderBy(approvals.id);
  const choices = await tx
    .select()
    .from(decisions)
    .where(eq(decisions.brandId, id))
    .orderBy(decisions.approvalId);
  const prior = await tx
    .select()
    .from(brandHistory)
    .where(eq(brandHistory.brandId, id))
    .orderBy(brandHistory.id);
  const items = {
    accounts,
    media,
    drafts,
    variants,
    sent,
    history,
    reviews,
    choices,
    prior,
  };
  const manifest = {
    accounts: accounts.length,
    images: media.length,
    bytes: media.reduce((n, m) => n + m.bytes, 0),
    posts: drafts.length,
    publications: sent.length,
    revisions: history.length,
    approvals: reviews.length,
    reviewRequired:
      sent.filter((p) => pending.includes(p.status)).length +
      reviews.filter((a) => a.status === 'pending').length,
    checksum: hash(JSON.parse(JSON.stringify(items))),
  };
  return { items, manifest };
}
type Items = Awaited<ReturnType<typeof inventory>>['items'];
export function transferDestination(t: Transfer): Scope {
  return {
    workspaceId: t.destinationWorkspaceId,
    environment: t.environment,
    brandId: t.destinationId,
  };
}
function ids() {
  const map = new Map<string, string>();
  function local(id: string) {
    if (!map.has(id)) map.set(id, randomUUID());
    return map.get(id)!;
  }
  function replace<T>(data: T): T {
    return JSON.parse(
      JSON.stringify(data, (field, v: unknown) =>
        [
          'mediaId',
          'postId',
          'accountId',
          'publicationId',
          'approvalId',
        ].includes(field) && typeof v === 'string'
          ? local(v)
          : v,
      ),
    ) as T;
  }
  return { local, replace };
}
type Ids = ReturnType<typeof ids>;
export async function checkTransferIdentities(
  tx: Tx,
  brandId: string,
  destinationWorkspaceId: string,
) {
  const conflict = await tx.execute(sql`select 1 from social_accounts src
    join social_accounts dest on dest.workspace_id=${destinationWorkspaceId}
      and dest.environment=src.environment and dest.network=src.network
      and dest.external_account_id=src.external_account_id
    where src.brand_id=${brandId} limit 1`);
  if (conflict.rowCount) fail('transfer_identity_conflict', 409);
}
async function copyAssets(tx: Tx, b: Scope, data: Items, refs: Ids) {
  for (const a of data.accounts) {
    const [inserted] = await tx
      .insert(socialAccounts)
      .values({
        ...b,
        id: refs.local(a.id),
        active: false,
        isDefault: false,
        behavior: b.environment === 'live' ? 'oauth' : 'success',
        network: a.network,
        name: a.name,
        externalId: a.externalId,
        accountType: a.accountType,
      })
      .onConflictDoNothing({
        target: [
          socialAccounts.workspaceId,
          socialAccounts.environment,
          socialAccounts.network,
          socialAccounts.externalId,
        ],
      })
      .returning({ id: socialAccounts.id });
    if (!inserted) fail('transfer_identity_conflict', 409);
  }
  // Las variantes van después de su imagen de partida.
  const ordered = data.media.toSorted(
    (x, y) => +!!x.sourceMediaId - +!!y.sourceMediaId,
  );
  for (const m of ordered) {
    const source = m.sourceMediaId && refs.local(m.sourceMediaId);
    const id = refs.local(m.id);
    const result =
      await tx.execute(sql`insert into media_assets(id,workspace_id,environment,brand_id,status,mime_type,bytes,width,height,sha256,alt_text,payload,original_width,original_height,reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256,saved_at,name,tags,source_media_id,transform,expires_at)
 select ${id},${b.workspaceId},environment,${b.brandId},'ready',mime_type,bytes,width,height,sha256,alt_text,payload,original_width,original_height,reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256,saved_at,name,tags,${source},transform,
 greatest(expires_at,clock_timestamp()+interval '7 days',(select max(${terminalTime})+interval '90 days' from media_uses u join publications p on p.id=u.publication_id where u.media_id=${m.id}))
 from media_assets where id=${m.id} and status='ready' and sha256=${m.sha256}`);
    if (!result.rowCount) fail('transfer_changed', 409);
  }
}
async function archive(tx: Tx, t: Transfer, items: Items, refs: Ids) {
  const save = async (kind: string, originId: string, data: unknown) =>
    tx.insert(brandHistory).values({
      ...transferDestination(t),
      transferId: t.id,
      kind,
      originId,
      data: refs.replace(data),
    });
  for (const p of items.sent) {
    const history = items.history
      .filter((v) => v.publicationId === p.id)
      .map((v) => ({
        version: v.version,
        createdAt: v.createdAt,
        hash: v.hash,
        ...target(storedSnapshot.parse(v.snapshot)),
      }));
    await save('publication', p.id, {
      publicationId: p.id,
      postId: p.postId,
      createdAt: p.createdAt,
      version: p.version,
      channel: p.channel,
      status: p.status,
      reviewRequired: pending.includes(p.status),
      externalId: p.externalId,
      externalUrl: p.externalUrl,
      history,
      ...target(storedSnapshot.parse(p.snapshot)),
    });
  }
  for (const a of items.reviews) {
    const choice = items.choices.find((c) => c.approvalId === a.id);
    await save('approval', a.id, {
      approvalId: a.id,
      postId: a.postId,
      status: a.status,
      operation: a.operation,
      reviewRequired: a.status === 'pending',
      createdAt: a.createdAt,
      decisionAt: choice?.createdAt,
      reason: choice?.reason,
      hash: a.hash,
      targets: storedIntent.parse(a.intent).targets.map(target),
    });
  }
  for (const r of items.prior)
    await save('archive', r.id, { kind: r.kind, record: r.data });
}
async function copyDrafts(tx: Tx, t: Transfer, items: Items, refs: Ids) {
  const b = transferDestination(t);
  for (const p of items.drafts) {
    const id = refs.local(p.id),
      content = refs.replace(p.content),
      overrides = refs.replace(p.overrides);
    await tx.insert(posts).values({ ...b, id, content, overrides });
    const variants = items.variants
      .filter((v) => v.postId === p.id)
      .map((v) => ({ accountId: v.accountId, content: v.content }));
    const media = draftRefs({
      targets: refs.replace(variants),
      content,
      overrides,
      brandId: b.brandId,
    } as Draft);
    for (const mediaId of new Set(media.map((r) => r.mediaId)))
      await tx.insert(imageUses).values({ ...b, mediaId, postId: id });
    await tx.insert(brandHistory).values({
      ...b,
      transferId: t.id,
      kind: 'post',
      originId: p.id,
      data: refs.replace({
        postId: p.id,
        version: p.version,
        createdAt: p.createdAt,
        content: p.content,
        overrides: p.overrides,
        variants,
      }),
    });
  }
}
export async function stage(tx: Tx, t: Transfer, items: Items) {
  const b = transferDestination(t);
  await checkTransferIdentities(tx, t.brandId, b.workspaceId);
  const bytes = items.media.reduce((sum, m) => sum + m.bytes, 0);
  if (bytes) await space(tx, b, bytes);
  const refs = ids();
  await copyAssets(tx, b, items, refs);
  await copyDrafts(tx, t, items, refs);
  await archive(tx, t, items, refs);
}
