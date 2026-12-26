import type { z } from 'zod';
import { missing } from '../../../modules/identity/application/access.js';
import { imagePermissionError } from './tokens.js';
import { bindSnapshots, lookupImages, draftRefs } from './images.js';
import { and, eq } from 'drizzle-orm';
import {
  approvals,
  reviewTargets,
  publications,
  revisions,
  outbox,
} from '../../../modules/publishing/publishing.schema.js';
import {
  fail,
  type storedIntent,
  type Draft,
  type PublishingCommand,
  type Operation,
  type Plan,
  type Payload,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  preview,
  allowSend,
  deadline,
} from '../../../modules/publishing/domain/plan.js';
import { applyLiveCost } from '../../../modules/publishing/domain/gateway.js';
import { reserve } from './usage.js';
import { pendingErasure, record } from './delivery.js';
import { policy } from './accounts.js';
import { save, loadPost, active, publishedView } from './posts.js';
import {
  allowed,
  need,
  hash,
  event,
  destination,
  matches,
  type Session,
  type Scope,
} from './session.js';

export type Intent = z.output<typeof storedIntent>;
export async function evaluate(
  s: Session,
  b: Scope,
  op: Operation,
  draft: Draft,
  plan: Plan,
) {
  const agentId = s.data.actor.agentId;
  if (!agentId) fail('agent_required', 403);
  for (const t of plan.targets) if (t.accountId) destination(s, b, t.accountId);
  const rule = await policy(s, b, agentId);
  const accounts = s.accounts.filter(
    (a) => a.brandId === b.brandId && allowed(s, b, 'accounts:read', a.id),
  );
  const images = await lookupImages(s, b, [
    ...draftRefs(draft),
    ...plan.targets.flatMap((t) => t.content?.media ?? []),
  ]);
  const view = preview(
    op,
    draft,
    plan,
    accounts,
    { ...rule, grants: (action, id) => matches(s, b, action, id) },
    s.now,
    images,
  );
  if (b.environment === 'live') {
    for (const target of view.targets) {
      applyLiveCost(target);
      view.includedUnitsTotal += target.includedUnits;
      view.xTotalMicros += target.xChargeMicros ?? 0;
    }
    view.simulatedXTotalMicros = 0;
  }
  for (const t of view.targets) {
    need(s, b, 'accounts:read', t.accountId);
    need(s, b, t.action, t.accountId);
    if (b.environment !== 'live' || !t.image) continue;
    const code = await imagePermissionError(s.tx, b, t.accountId);
    if (code) {
      t.errors.push({ code });
      view.decision = 'blocked';
    }
  }
  return view;
}
export async function checkHistory(s: Session, intent: Intent) {
  if (await pendingErasure(s.tx, intent.postId, intent.targets))
    fail('erasure_pending', 409);
  const rows = await s.tx
    .select({
      id: publications.id,
      accountId: publications.accountId,
      sequence: publications.sequence,
      status: publications.status,
    })
    .from(publications)
    .where(
      and(
        eq(publications.postId, intent.postId),
        eq(publications.environment, s.data.actor.environment),
      ),
    );
  for (const t of intent.targets) {
    const prior = rows.filter(
      (p) => p.accountId === t.accountId && p.id !== intent.mutation?.id,
    );
    const pending = prior.find((p) => active(p.status));
    if (pending)
      fail('publication_already_active', 409, { publicationId: pending.id });
    if (
      !intent.plan.allowRepublish &&
      prior.some((p) => p.status === 'published')
    )
      fail('already_published_to_account', 409);
  }
  return rows;
}
function identity(s: Session, b: Scope, intent: Intent) {
  return {
    ...b,
    postId: intent.postId,
    postVersion: intent.postVersion,
    agentId: s.data.actor.agentId!,
    apiKeyId: s.data.actor.apiKeyId,
    channel: s.channel,
  };
}
export async function accept(
  s: Session,
  b: Scope,
  intent: Intent,
  approvalId?: string,
) {
  const previous = await checkHistory(s, intent);
  const result = [];
  for (const snapshot of intent.targets) {
    const { accountId, network } = snapshot;
    const scheduledAt = snapshot.scheduledAt
      ? new Date(snapshot.scheduledAt)
      : null;
    const status = scheduledAt ? 'scheduled' : 'queued';
    const contentHash = hash(snapshot);
    const sequence =
      1 +
      Math.max(
        0,
        ...previous
          .filter((r) => r.accountId === accountId)
          .map((r) => r.sequence),
      );
    const [row] = await s.tx
      .insert(publications)
      .values({
        ...identity(s, b, intent),
        accountId,
        network,
        sequence,
        approvalId,
        scheduledAt,
        status,
        snapshot,
        hash: contentHash,
      })
      .returning();
    const publicationId = row!.id;
    await bindSnapshots(s, b, { publicationId }, [snapshot]);
    await reserve(s.tx, row!, s.now);
    await record(s.tx, row!, status, { approvalId }, undefined, s);
    await s.tx
      .insert(revisions)
      .values({ ...b, publicationId, version: 1, snapshot, hash: contentHash });
    await s.tx.insert(outbox).values({
      ...b,
      publicationId,
      availableAt: scheduledAt ?? s.now,
      eventType: 'publication.' + status,
    });
    await event(s, b, 'publication.' + status, publicationId);
    result.push(publishedView(row!));
  }
  return {
    postId: intent.postId,
    postVersion: intent.postVersion,
    brandId: b.brandId,
    publications: result,
  };
}
export async function requestApproval(s: Session, b: Scope, intent: Intent) {
  if (!intent.mutation) await checkHistory(s, intent);
  const expiresAt = deadline(
    s.now,
    intent.operation === 'cancel_publication' ? [] : intent.targets,
  );
  const [row] = await s.tx
    .insert(approvals)
    .values({
      ...identity(s, b, intent),
      publicationId: intent.mutation?.id,
      operation: intent.operation,
      intent,
      hash: hash(intent),
      status: 'pending',
      expiresAt,
    })
    .returning();
  const approvalId = row!.id;
  await bindSnapshots(s, b, { approvalId }, intent.targets);
  await s.tx.insert(reviewTargets).values(
    intent.targets.map((snapshot, position) => ({
      ...b,
      approvalId,
      accountId: snapshot.accountId,
      position,
      snapshot,
    })),
  );
  await event(s, b, 'approval.pending', approvalId);
  return {
    approvalId,
    postId: intent.postId,
    postVersion: intent.postVersion,
    brandId: b.brandId,
    status: 'pending',
    expiresAt,
    targets: intent.targets,
  };
}
function assertContent(draft: Draft) {
  if (!draft.content.text.trim() && !draft.content.media?.length)
    fail('content_required');
}
export async function submit(
  s: Session,
  b: Scope,
  c: PublishingCommand<
    | 'publish'
    | 'validate_direct'
    | 'publish_post'
    | 'schedule_post'
    | 'validate_post'
  >,
): Promise<Payload> {
  const { op } = c;
  const direct = c.op === 'publish' || c.op === 'validate_direct';
  const validation = op === 'validate_post' || op === 'validate_direct';
  need(s, b, direct ? 'posts:write' : 'posts:read');
  const post = direct ? undefined : await loadPost(s, c.params.postId!);
  const input: Plan = c.body;
  const {
    targets,
    scheduledAt,
    timeZone,
    postVersion,
    allowRepublish,
    expectedXTotalMicros,
  } = input;
  const plan = {
    targets,
    scheduledAt,
    timeZone,
    postVersion,
    allowRepublish,
    expectedXTotalMicros,
  };
  if (post && postVersion !== undefined && postVersion !== post.version)
    fail('post_version_conflict', 409);
  const draft = direct
    ? {
        brandId: b.brandId,
        content: c.body.content,
        overrides: c.body.overrides,
      }
    : (post ?? missing());
  assertContent(draft);
  const view = await evaluate(s, b, op, draft, plan);
  if (validation) {
    if (post)
      await checkHistory(s, {
        postId: post.id,
        postVersion: post.version,
        targets: view.targets,
        operation: op,
        plan,
      });
    return { ...view, postVersion: post?.version ?? null };
  }
  allowSend(view.targets);
  if (
    expectedXTotalMicros !== undefined &&
    expectedXTotalMicros !== view.xTotalMicros
  )
    fail('price_changed', 409);
  const resolved = targets.map((t, i) => ({
    accountId: view.targets[i]!.accountId,
    content: t.content,
  }));
  const stored = post ?? (await save(s, b, { ...draft, targets: resolved }));
  const intent = {
    postId: stored.id,
    postVersion: stored.version,
    targets: view.targets,
    plan,
    operation: op,
  };
  return view.decision === 'direct'
    ? accept(s, b, intent)
    : requestApproval(s, b, intent);
}
