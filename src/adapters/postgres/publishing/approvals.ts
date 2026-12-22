import { readPage, permittedBrands, permittedAccounts } from './pagination.js';
import { applyMutation, verifyMutation } from './mutations.js';
import { audit } from '../../../modules/identity/access.schema.js';
import { and, eq, inArray, sql, gte, or, lt } from 'drizzle-orm';
import {
  approvals,
  reviewTargets,
  decisions,
  publications,
} from '../../../modules/publishing/publishing.schema.js';
import {
  AccessError,
  missing,
} from '../../../modules/identity/application/access.js';
import {
  fail,
  storedIntent,
  PublishingError,
  type PublishingCommand,
  type Payload,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  clock,
  authority,
  revalidateRequester,
  type Tx,
} from '../access/directory.js';
import {
  event,
  need,
  session,
  hash,
  change,
  scopeFor,
  lockAuthority,
  allowed,
  type Session,
  type Scope,
} from './session.js';
import { loadPost } from './posts.js';
import { accept, checkHistory, evaluate } from './send.js';
type Row = typeof approvals.$inferSelect;
function readReview(row: Row) {
  return { ...row, intent: storedIntent.parse(row.intent) };
}
type Review = ReturnType<typeof readReview>;
export async function lockWorkspace(tx: Tx, workspaceId: string) {
  await tx.execute(
    sql`select id from workspaces where id=${workspaceId} for no key update`,
  );
}
export function approvalScope(
  row: Pick<Row, 'brandId' | 'workspaceId' | 'environment'>,
): Scope {
  return {
    brandId: row.brandId,
    workspaceId: row.workspaceId,
    environment: row.environment,
  };
}
async function finish(
  tx: Tx,
  row: Row,
  status: string,
  reason: string | null,
  reviewerId?: string,
) {
  const now = await clock(tx);
  const [saved] = await tx
    .update(approvals)
    .set({ ...change(now), status })
    .where(and(eq(approvals.id, row.id), eq(approvals.status, 'pending')))
    .returning();
  if (!saved) fail('approval_not_pending', 409);
  await tx.insert(decisions).values({
    ...approvalScope(row),
    approvalId: row.id,
    hash: row.hash,
    status,
    reason,
    reviewerId,
  });
  await tx.insert(audit).values({
    workspaceId: row.workspaceId,
    environment: row.environment,
    action: 'approval.' + status,
    channel: row.channel,
    resourceId: row.id,
    apiKeyId: row.apiKeyId,
  });
  return saved;
}
export async function invalidate(s: Session, b: Scope, c: PublishingCommand) {
  const affected =
    c.op === 'set_autonomy'
      ? eq(approvals.agentId, c.params.agentId!)
      : c.params.postId
        ? and(
            eq(approvals.postId, c.params.postId),
            sql`publication_id is null`,
          )
        : undefined;
  const rows = await s.tx
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.brandId, b.brandId),
        eq(approvals.environment, s.data.actor.environment),
        eq(approvals.status, 'pending'),
        affected,
      ),
    )
    .for('update');
  for (const row of rows) await finish(s.tx, row, 'invalidated', c.op);
}
async function requester(tx: Tx, row: Row, now: Date) {
  const actor = await revalidateRequester(tx, row);
  if (actor.agentId !== row.agentId) missing();
  return session(
    tx,
    await authority(tx, actor, undefined, now),
    now,
    row.channel === 'mcp' ? 'mcp' : 'rest',
    '',
    '',
  );
}
async function verifyIntent(s: Session, row: Review) {
  const b = scopeFor(s, row.brandId);
  const { intent } = row;
  if (intent.mutation) {
    if (hash(intent) !== row.hash) fail('invalid_intent', 409);
    await verifyMutation(s, b, intent);
    return s;
  }
  need(s, b, intent.operation === 'publish' ? 'posts:write' : 'posts:read');
  const post = await loadPost(s, row.postId);
  if (post.version !== row.postVersion) fail('post_version_conflict', 409);
  const view = await evaluate(s, b, intent.operation, post, intent.plan);
  if (
    hash({ ...intent, targets: view.targets }) !== row.hash ||
    view.decision !== 'approval_required'
  )
    fail('policy_changed', 409);
  await checkHistory(s, intent);
  return s;
}
async function refresh(
  tx: Tx,
  row: Review,
  load = requester,
): Promise<{ row: Review; requester?: Session }> {
  if (row.status !== 'pending') return { row };
  const now = await clock(tx);
  if (now > row.expiresAt)
    return { row: readReview(await finish(tx, row, 'expired', 'deadline')) };
  try {
    return {
      row,
      requester: await verifyIntent(await load(tx, row, now), row),
    };
  } catch (error) {
    if (!(error instanceof PublishingError || error instanceof AccessError))
      throw error;
    return {
      row: readReview(await finish(tx, row, 'invalidated', error.code)),
    };
  }
}
export async function humanDecision(
  tx: Tx,
  row: Row,
  reviewerId: string,
  choice: 'approved' | 'rejected',
  reason: string | null,
) {
  await lockAuthority(tx, row.apiKeyId, row.workspaceId);
  const current = await refresh(tx, readReview(row));
  if (!current.requester) return { status: current.row.status };
  const result =
    choice === 'approved'
      ? row.publicationId
        ? await applyMutation(
            current.requester,
            approvalScope(row),
            current.row.intent,
            row.id,
          )
        : await accept(
            current.requester,
            approvalScope(row),
            current.row.intent,
            row.id,
          )
      : {};
  await finish(tx, row, choice, reason, reviewerId);
  return { ...result, status: choice };
}
function canSee(s: Session, row: Review) {
  return row.intent.targets.every((t) =>
    allowed(s, row, 'accounts:read', t.accountId),
  );
}
async function present(tx: Tx, rows: Review[]) {
  if (!rows.length) return [];
  const choices = await tx
    .select()
    .from(decisions)
    .where(
      inArray(
        decisions.approvalId,
        rows.map((row) => row.id),
      ),
    );
  const byRequest = new Map(
    choices.map((choice) => [choice.approvalId, choice]),
  );
  const approved = rows.filter(
    (row) => byRequest.get(row.id)?.status === 'approved',
  );
  const submissions: string[] = [];
  const mutations: string[] = [];
  for (const row of approved) {
    if (row.publicationId) mutations.push(row.publicationId);
    else submissions.push(row.id);
  }
  const accepted = approved.length
    ? await tx
        .select({
          id: publications.id,
          accountId: publications.accountId,
          approvalId: publications.approvalId,
        })
        .from(publications)
        .where(
          or(
            inArray(publications.id, mutations),
            inArray(publications.approvalId, submissions),
          ),
        )
    : [];
  type Published = Pick<typeof publications.$inferSelect, 'id' | 'accountId'>;
  const byId = new Map<string, Published>();
  const bySubmission = new Map<string, Published[]>();
  for (const { approvalId, ...item } of accepted) {
    byId.set(item.id, item);
    if (approvalId) {
      const batch = bySubmission.get(approvalId) ?? [];
      batch.push(item);
      bySubmission.set(approvalId, batch);
    }
  }
  return rows.map(({ intent, ...row }) => {
    const decision = byRequest.get(row.id) ?? null;
    const changed = row.publicationId && byId.get(row.publicationId);
    const batch = changed ? [changed] : bySubmission.get(row.id);
    return {
      ...row,
      publicationVersion: intent.mutation?.version,
      targets: intent.targets,
      decision,
      publications: decision?.status === 'approved' ? (batch ?? []) : [],
    };
  });
}
export async function review(
  s: Session,
  b: Scope,
  c: PublishingCommand<
    'get_approval' | 'review_approval' | 'withdraw_approval'
  >,
): Promise<Payload> {
  const [record] = await s.tx
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.id, c.params.approvalId!),
        eq(approvals.environment, s.data.actor.environment),
        eq(approvals.brandId, b.brandId),
      ),
    )
    .for('update');
  const row = readReview(record ?? missing());
  if (!canSee(s, row)) missing();
  const { intent } = row;
  for (const t of intent.targets) need(s, b, 'accounts:read', t.accountId);
  const withdraw = c.op === 'withdraw_approval';
  if (withdraw) {
    if (s.data.actor.agentId && s.data.actor.agentId !== row.agentId) missing();
    for (const t of intent.targets) need(s, b, t.action, t.accountId);
  } else
    need(
      s,
      b,
      c.op === 'review_approval' ? 'approvals:review' : 'approvals:read',
    );
  const current = (await refresh(s.tx, row)).row;
  if (c.op === 'get_approval') return (await present(s.tx, [current]))[0]!;
  if (current.status !== 'pending')
    return { approvalId: row.id, status: current.status };
  if (withdraw) {
    await finish(s.tx, row, 'withdrawn', 'withdrawn');
    return { approvalId: row.id, status: 'withdrawn' };
  }
  await event(s, b, 'approval.review', row.id);
  return {
    approvalId: row.id,
    status: 'pending',
    reviewUrl: s.origin + '/review/' + row.id,
  };
}
export async function expireReviews(tx: Tx, environment: Scope['environment']) {
  const now = await clock(tx);
  const expired = await tx
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.environment, environment),
        eq(approvals.status, 'pending'),
        lt(approvals.expiresAt, now),
        sql`exists (select 1 from brands b where b.id=${approvals.brandId} and b.status='active')`,
      ),
    )
    .orderBy(approvals.expiresAt, approvals.id)
    .limit(100)
    .for('update', { skipLocked: true });
  for (const row of expired) await finish(tx, row, 'expired', 'deadline');
}
function reviewFilter(status: unknown, now: Date) {
  if (typeof status !== 'string' || !status) return;
  const current = eq(approvals.status, status);
  const pending = eq(approvals.status, 'pending');
  if (status === 'expired')
    return or(current, and(pending, lt(approvals.expiresAt, now)));
  const unexpired = and(pending, gte(approvals.expiresAt, now));
  if (status === 'pending') return unexpired;
  if (status === 'invalidated') return or(current, unexpired);
  return current;
}
function listRequester(): typeof requester {
  let previous: Session | undefined;
  return async (tx, row, now) => {
    const actor = previous?.data.actor;
    if (
      !previous ||
      !actor ||
      actor.apiKeyId !== row.apiKeyId ||
      actor.agentId !== row.agentId ||
      actor.environment !== row.environment ||
      previous.channel !== row.channel ||
      (actor.expiresAt && actor.expiresAt <= now) ||
      previous.rules.some((rule) => rule.expiresAt && rule.expiresAt <= now)
    )
      previous = await requester(tx, row, now);
    return { ...previous, now, requirements: [] };
  };
}
export async function listReviews(
  s: Session,
  c: PublishingCommand<'list_approvals'>,
) {
  const where = and(
    inArray(
      approvals.brandId,
      permittedBrands(s, 'approvals:read', c.body.brandId),
    ),
    eq(approvals.environment, s.data.actor.environment),
    reviewFilter(c.body.status, s.now),
    sql`(select bool_and(${inArray(reviewTargets.accountId, permittedAccounts(s))}) from ${reviewTargets} where ${reviewTargets.approvalId}=${approvals.id}) is true`,
  );
  const load = listRequester();
  const result = await readPage(
    s,
    c,
    approvals,
    where,
    async (condition, order, limit) =>
      (
        await s.tx
          .select()
          .from(approvals)
          .where(condition)
          .orderBy(...order)
          .limit(limit)
      ).map(readReview),
    async (r) => {
      if (!canSee(s, r)) return;
      const { row } = await refresh(s.tx, r, load);
      return !c.body.status || row.status === c.body.status ? row : undefined;
    },
  );
  return {
    ...result,
    data: await present(s.tx, result.data),
  };
}
