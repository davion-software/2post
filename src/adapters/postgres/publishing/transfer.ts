import { erased } from './images.js';
import { readPage } from './pagination.js';
import { lockSubscription } from '../capacity.js';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  brandHistory,
  transfers,
  posts,
  images,
  imageUses,
  publications,
  hooks,
  reviewers,
  credentials,
  connections,
} from '../../../modules/publishing/publishing.schema.js';
import {
  brands,
  socialAccounts,
} from '../../../modules/workspaces/brands.schema.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import { grants, audit } from '../../../modules/identity/access.schema.js';
import {
  fail,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import { missing } from '../../../modules/identity/application/access.js';
import { clock, revalidateRequester, type Tx } from '../access/directory.js';
import type { DatabaseService } from '../database.service.js';
import {
  change,
  event,
  hash,
  need,
  once,
  scopeFor,
  type Session,
} from './session.js';
import {
  checkTransferIdentities,
  stage,
  inventory,
  transferDestination,
  type Transfer,
} from './inventory.js';
import { transition, record } from './delivery.js';
import { settle } from './usage.js';
import { revokeHook } from './webhooks.js';

function publicView(t: Transfer) {
  const {
    id,
    workspaceId,
    environment,
    brandId,
    status,
    destinationId,
    destinationWorkspaceId,
    manifest,
    digest,
  } = t;
  return {
    id,
    workspaceId,
    environment,
    brandId,
    status,
    destinationId,
    destinationWorkspaceId,
    manifest,
    digest,
  };
}
async function propose(s: Session, c: PublishingCommand<'propose_transfer'>) {
  const { destinationWorkspaceId, brandId, operationId: id } = c.body;
  const { actor } = s.data;
  if (actor.home === destinationWorkspaceId) fail('invalid_destination');
  const [existing] = await s.tx
    .select()
    .from(transfers)
    .where(eq(transfers.id, id));
  if (existing) {
    if (
      existing.workspaceId !== actor.home ||
      existing.environment !== actor.environment ||
      existing.brandId !== brandId ||
      existing.destinationWorkspaceId !== destinationWorkspaceId
    )
      missing();
    return publicView(existing);
  }
  const b = scopeFor(s, brandId);
  const [target] = await s.tx
    .select()
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, destinationWorkspaceId),
        eq(workspaces.status, 'active'),
      ),
    );
  if (!target) missing();
  await checkTransferIdentities(s.tx, brandId, target.id);
  const [source] = await s.tx
    .update(brands)
    .set({ ...change(s.now), status: 'frozen' })
    .where(and(eq(brands.id, brandId), eq(brands.status, 'active')))
    .returning();
  if (!source) missing();
  const { manifest: items } = await inventory(s.tx, brandId);
  const manifest = { ...items, name: source.name, version: source.version };
  const [dest] = await s.tx
    .insert(brands)
    .values({
      workspaceId: target.id,
      environment: b.environment,
      name: source.name,
      lineageId: source.lineageId,
      status: 'staging',
    })
    .returning();
  const digest = hash([id, b, destinationWorkspaceId, dest!.id, manifest]);
  const [t] = await s.tx
    .insert(transfers)
    .values({
      ...b,
      id,
      destinationWorkspaceId,
      destinationId: dest!.id,
      sourceOwner: actor.owner,
      targetOwner: target.ownerUserId,
      sourceKey: actor.apiKeyId,
      manifest,
      digest,
    })
    .returning();
  await event(s, b, c.op, id);
  return publicView(t!);
}
async function readHistory(
  s: Session,
  id: string,
  c: PublishingCommand<'brand_history'>,
) {
  const b = scopeFor(s, id);
  for (const action of [
    'posts:read',
    'accounts:read',
    'publications:read',
    'approvals:read',
  ])
    need(s, b, action);
  return readPage(
    s,
    c,
    brandHistory,
    eq(brandHistory.brandId, id),
    (where, order, limit) =>
      s.tx
        .select({
          id: brandHistory.id,
          kind: brandHistory.kind,
          data: brandHistory.data,
          createdAt: brandHistory.createdAt,
        })
        .from(brandHistory)
        .where(where)
        .orderBy(...order)
        .limit(limit),
  );
}
export async function transferRequest(
  s: Session,
  c: PublishingCommand<
    | 'propose_transfer'
    | 'get_transfer'
    | 'accept_transfer'
    | 'abort_transfer'
    | 'brand_history'
  >,
) {
  if (c.op === 'brand_history') return readHistory(s, c.params.brandId!, c);
  const { actor } = s.data;
  if (actor.agentId) missing();
  if (c.op === 'propose_transfer') {
    // Una propuesta congela la marca y la retira del catálogo activo.
    // El titular puede recuperar el recibo. propose valida el origen al crear.
    const source = {
      workspaceId: actor.home,
      environment: actor.environment,
      brandId: c.body.brandId,
    };
    need(s, source, 'brands:manage');
    return once(s, source, c, 201, () => propose(s, c));
  }
  const { t, recipient } = await existingTransfer(s, c);
  if (c.op === 'get_transfer') return publicView(t);
  if (c.op === 'abort_transfer') {
    if (t.status === 'completed') fail('transfer_completed', 409);
    if (t.status === 'aborted') return publicView(t);
    await abort(s.tx, t, s.now);
    await event(s, recipient ? transferDestination(t) : t, c.op, t.id);
    return publicView(await update(s.tx, t, 'aborted', s.now));
  }
  if (!recipient) missing();
  if (t.digest !== c.body.digest || t.status === 'aborted')
    fail('transfer_conflict', 409);
  if (t.status !== 'proposed') return publicView(t);
  await checkTransferIdentities(s.tx, t.brandId, t.destinationWorkspaceId);
  await event(s, transferDestination(t), c.op, t.id);
  return publicView(await update(s.tx, t, 'accepted', s.now, actor.apiKeyId));
}
async function update(
  tx: Tx,
  t: Transfer,
  status: string,
  now: Date,
  targetKey?: string,
  stagedDigest?: string,
) {
  const [saved] = await tx
    .update(transfers)
    .set({ ...change(now), status, targetKey, stagedDigest })
    .where(eq(transfers.id, t.id))
    .returning();
  return saved!;
}
async function abort(tx: Tx, t: Transfer, now: Date) {
  const id = t.destinationId;
  if (t.status === 'staged') {
    await tx.delete(brandHistory).where(eq(brandHistory.brandId, id));
    await tx.delete(imageUses).where(eq(imageUses.brandId, id));
    await tx.delete(posts).where(eq(posts.brandId, id));
    await tx.delete(images).where(eq(images.brandId, id));
    await tx.delete(socialAccounts).where(eq(socialAccounts.brandId, id));
    await adjustStorage(tx, t, false);
  }
  await tx
    .update(brands)
    .set({ ...change(now), status: 'transferred' })
    .where(eq(brands.id, id));
  await tx
    .update(brands)
    .set({ ...change(now), status: 'active' })
    .where(eq(brands.id, t.brandId));
}
async function adjustStorage(tx: Tx, t: Transfer, complete: boolean) {
  if (t.environment === 'test') return;
  const { bytes } = t.manifest as { bytes: number };
  if (!bytes) return;
  await tx.execute(
    sql`update subscription_allocations set reserved_bytes=reserved_bytes-${bytes},occupied_bytes=occupied_bytes+${complete ? bytes : 0},version=version+1,updated_at=clock_timestamp() where workspace_id=${t.destinationWorkspaceId}`,
  );
  if (complete)
    await tx.execute(
      sql`update subscription_allocations set occupied_bytes=occupied_bytes-${bytes},version=version+1,updated_at=clock_timestamp() where workspace_id=${t.workspaceId}`,
    );
}
async function closeAccess(tx: Tx, t: Transfer, now: Date) {
  const id = t.brandId;
  const endpoints = await tx.select().from(hooks).where(eq(hooks.brandId, id));
  for (const h of endpoints) await revokeHook(tx, h.id, now);
  await tx
    .update(grants)
    .set({ ...change(now), revokedAt: now })
    .where(and(eq(grants.brandId, id), isNull(grants.revokedAt)));
  await tx
    .update(reviewers)
    .set({ ...change(now), revokedAt: now, enrollment: null })
    .where(and(eq(reviewers.brandId, id), isNull(reviewers.revokedAt)));
  await tx.delete(credentials).where(eq(credentials.brandId, id));
  await tx
    .update(connections)
    .set({
      ...change(now),
      status: 'expired',
      browserDigest: null,
      stateDigest: null,
      sealedAttempt: null,
    })
    .where(
      and(
        eq(connections.brandId, id),
        inArray(connections.status, [
          'pending',
          'starting',
          'authorizing',
          'exchanging',
        ]),
      ),
    );
  const active = await tx
    .update(socialAccounts)
    .set({
      ...change(now),
      active: false,
      isDefault: false,
      disconnectedAt: now,
    })
    .where(and(eq(socialAccounts.brandId, id), eq(socialAccounts.active, true)))
    .returning({ id: socialAccounts.id });
  if (active.length && t.environment === 'live')
    await tx.execute(
      sql`update subscription_allocations set active_accounts=active_accounts-${active.length},version=version+1,updated_at=clock_timestamp() where workspace_id=${t.workspaceId}`,
    );
}
async function stopWork(tx: Tx, id: string, now: Date) {
  await tx.execute(sql`with invalidated as (update approval_requests set status='invalidated',updated_at=clock_timestamp(),version=version+1 where brand_id=${id} and status='pending' returning *)
 insert into approval_decisions(workspace_id,environment,brand_id,approval_id,status,intent_hash,reason)
 select workspace_id,environment,brand_id,id,status,intent_hash,'brand_transferred' from invalidated`);
  const rows = await tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.brandId, id),
        inArray(publications.status, [
          'scheduled',
          'queued',
          'retry_scheduled',
        ]),
      ),
    )
    .for('update');
  for (const p of rows) {
    const row = await transition(tx, p, now, {
      status: 'cancelled',
      cancelReason: 'brand_transferred',
      nextAttemptAt: null,
    });
    await settle(tx, p, 'cancelled', p.status === 'retry_scheduled');
    await record(tx, row, 'cancelled', { reason: 'brand_transferred' });
  }
}
async function finish(tx: Tx, t: Transfer, now: Date) {
  if (t.environment === 'live') await lockSubscription(tx, t.workspaceId);
  await closeAccess(tx, t, now);
  await stopWork(tx, t.brandId, now);
  await adjustStorage(tx, t, true);
  await tx
    .update(images)
    .set({ ...change(now), ...erased })
    .where(and(eq(images.brandId, t.brandId), eq(images.status, 'ready')));
  await tx
    .update(brands)
    .set({ ...change(now), status: 'transferred' })
    .where(eq(brands.id, t.brandId));
  await tx
    .update(brands)
    .set({ ...change(now), status: 'active' })
    .where(eq(brands.id, t.destinationId));
}
export const transferCommand = z.strictObject({
  operation: z.enum(['prepare_transfer', 'complete_transfer']),
  transferId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
async function verifyOwners(tx: Tx, t: Transfer) {
  const bScope = {
    workspaceId: t.workspaceId,
    environment: t.environment,
    brandId: t.brandId,
  };
  if (
    hash([
      t.id,
      bScope,
      t.destinationWorkspaceId,
      t.destinationId,
      t.manifest,
    ]) !== t.digest
  )
    fail('transfer_changed', 409);
  if (!t.targetKey) fail('transfer_not_accepted', 409);
  for (const [requesterId, owner, home] of [
    [t.sourceKey, t.sourceOwner, t.workspaceId],
    [t.targetKey, t.targetOwner, t.destinationWorkspaceId],
  ] as const) {
    await verifyOwner(tx, t, requesterId, owner, home);
  }
  const [b] = await tx
    .select()
    .from(brands)
    .where(and(eq(brands.id, t.brandId), eq(brands.status, 'frozen')))
    .for('update');
  const { manifest, items } = await inventory(tx, t.brandId);
  if (
    !b ||
    hash({ ...manifest, name: b.name, version: b.version }) !== hash(t.manifest)
  )
    fail('transfer_changed', 409);
  return items;
}
export function operateTransfer(
  db: DatabaseService,
  input: z.infer<typeof transferCommand>,
) {
  return db.db.transaction(async (tx) => {
    const t = await lockTransfer(tx, input);
    const preparing = input.operation === 'prepare_transfer';
    if (t.status === 'completed' || (preparing && t.status === 'staged'))
      return publicView(t);
    if (t.status !== (preparing ? 'accepted' : 'staged'))
      fail('transfer_state_conflict', 409);
    const items = await verifyOwners(tx, t);
    const now = await clock(tx);
    if (preparing) await stage(tx, t, items);
    const copied = await inventory(tx, t.destinationId);
    const stagedDigest = copied.manifest.checksum;
    if (!preparing) {
      if (t.stagedDigest !== stagedDigest) fail('transfer_copy_changed', 409);
      await finish(tx, t, now);
    }
    await tx.insert(audit).values({
      workspaceId: t.workspaceId,
      environment: t.environment,
      action: input.operation,
      resourceId: t.id,
      channel: 'operator',
    });
    return publicView(
      await update(
        tx,
        t,
        preparing ? 'staged' : 'completed',
        now,
        undefined,
        stagedDigest,
      ),
    );
  });
}

async function existingTransfer(s: Session, c: PublishingCommand) {
  const { actor } = s.data;
  const [t] = await s.tx
    .select()
    .from(transfers)
    .where(
      and(
        eq(transfers.id, c.params.transferId!),
        eq(transfers.environment, actor.environment),
      ),
    )
    .for('update');
  if (!t) missing();
  const recipient =
    t.destinationWorkspaceId === actor.home && t.targetOwner === actor.owner;
  if (
    !recipient &&
    (t.workspaceId !== actor.home || t.sourceOwner !== actor.owner)
  )
    missing();
  return { t, recipient };
}

async function lockTransfer(tx: Tx, input: z.infer<typeof transferCommand>) {
  const [ref] = await tx
    .select()
    .from(transfers)
    .where(eq(transfers.id, input.transferId));
  if (!ref) missing();
  await tx.execute(
    sql`select id from workspaces where id in (${ref.workspaceId},${ref.destinationWorkspaceId}) order by id for update`,
  );
  const [t] = await tx
    .select()
    .from(transfers)
    .where(eq(transfers.id, input.transferId))
    .for('update');
  if (!t || t.digest !== input.digest || t.status === 'aborted') missing();
  return t;
}

async function verifyOwner(
  tx: Tx,
  t: Transfer,
  requesterId: string,
  owner: string,
  home: string,
) {
  const a = await revalidateRequester(tx, {
    apiKeyId: requesterId,
    environment: t.environment,
  });
  if (a.agentId || a.owner !== owner || a.home !== home) missing();
}
