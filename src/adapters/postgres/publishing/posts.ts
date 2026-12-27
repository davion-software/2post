import { readPage, permittedBrands, permittedAccounts } from './pagination.js';
import { emit, by } from './events.js';
import { bindDraft, draftRefs } from './images.js';
import { and, asc, eq, inArray, isNull, exists, sql } from 'drizzle-orm';
import { missing } from '../../../modules/identity/application/access.js';
import {
  posts,
  prepared,
  publications,
  attempts,
  executionEvents,
} from '../../../modules/publishing/publishing.schema.js';
import {
  aggregate,
  reconciliation,
} from '../../../modules/publishing/domain/gateway.js';
import {
  draftSchema,
  fail,
  type PublishingCommand,
  type Filter,
  type Draft,
  type Payload,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  allowed,
  change,
  destination,
  event,
  need,
  scopeFor,
  type Session,
  type Scope,
} from './session.js';
import { checkVersion } from './accounts.js';
import { attribution } from './delivery.js';
import { executionError } from '../../../modules/publishing/errors.contracts.js';

export type Post = typeof posts.$inferSelect;
type Publication = typeof publications.$inferSelect;
export const visibleBrands = (s: Session) => s.brands.map((b) => b.id);
export function publishedView(row: Publication) {
  const {
    publishedAt: original,
    terminalAt,
    erased,
    contentArchived,
  } = row.snapshot as {
    publishedAt?: string;
    terminalAt?: string;
    erased?: boolean;
    contentArchived?: boolean;
  };
  const lastError = executionError({
    ...row,
    attribution: row.errorAttribution,
    occurredAt: terminalAt ? new Date(terminalAt) : row.updatedAt,
  });
  return {
    ...row,
    attempts: [],
    submissionGeneration: row.generation,
    lastError:
      (erased || contentArchived) && lastError
        ? { ...lastError, retryable: false }
        : lastError,
    reconciliation:
      row.status === 'unknown' ? { status: reconciliation } : null,
    // El borrado posterior de contenido conserva la hora de confirmación.
    publishedAt:
      row.status === 'published'
        ? original
          ? new Date(original)
          : row.updatedAt
        : null,
    recommendedAction:
      row.status === 'unknown' ? 'verify_account_before_retry' : null,
  };
}
function visible(s: Session, b: Scope, accountId: string) {
  return (
    allowed(s, b, 'accounts:read', accountId) &&
    allowed(s, b, 'publications:read', accountId)
  );
}
export async function deliveries(
  s: Session,
  c: PublishingCommand<'list_publications' | 'get_publication'>,
) {
  const f: Filter = c.body;
  const where = and(
    eq(publications.environment, s.data.actor.environment),
    inArray(publications.accountId, permittedAccounts(s, true)),
    f.brandId
      ? eq(publications.brandId, f.brandId)
      : inArray(publications.brandId, visibleBrands(s)),
    f.network ? eq(publications.network, f.network) : undefined,
    f.status ? eq(publications.status, f.status) : undefined,
    f.postId ? eq(publications.postId, f.postId) : undefined,
    f.accountId ? eq(publications.accountId, f.accountId) : undefined,
  );
  if (c.params.publicationId) {
    const [row] = await s.tx
      .select()
      .from(publications)
      .where(and(where, eq(publications.id, c.params.publicationId)));
    const p = publishedView(row ?? missing());
    const list = await s.tx
      .select()
      .from(attempts)
      .where(eq(attempts.publicationId, p.id))
      .orderBy(attempts.claimedAt);
    const events = await s.tx
      .select()
      .from(executionEvents)
      .where(eq(executionEvents.publicationId, p.id))
      .orderBy(executionEvents.createdAt);
    return {
      ...p,
      attempts: list.map(({ token: _token, ...a }) => ({
        ...a,
        error: executionError({
          status: a.outcome,
          errorCode: a.errorCode,
          attribution:
            a.outcome === 'unknown' ? null : attribution(a.errorCode),
          occurredAt: a.finishedAt ?? a.updatedAt,
        }),
      })),
      events,
      resolution:
        events.findLast(
          (e) =>
            e.eventType === 'publication.resolved' &&
            e.generation === p.generation,
        )?.details ?? null,
    };
  }
  const page = await readPage(
    s,
    c,
    publications,
    where,
    (condition, order, limit) =>
      s.tx
        .select()
        .from(publications)
        .where(condition)
        .orderBy(...order)
        .limit(limit),
  );
  return { ...page, data: page.data.map(publishedView) };
}
function byPost<T extends { postId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.postId);
    if (group) group.push(row);
    else groups.set(row.postId, [row]);
  }
  return groups;
}
async function postViews(s: Session, rows: Post[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const targets = await s.tx
    .select()
    .from(prepared)
    .where(
      and(
        eq(prepared.environment, s.data.actor.environment),
        inArray(prepared.postId, ids),
      ),
    )
    .orderBy(asc(prepared.position));
  const accepted = await s.tx
    .select({
      postId: publications.postId,
      id: publications.id,
      accountId: publications.accountId,
      network: publications.network,
      status: publications.status,
      scheduledAt: publications.scheduledAt,
      version: publications.version,
    })
    .from(publications)
    .where(
      and(
        eq(publications.environment, s.data.actor.environment),
        inArray(publications.postId, ids),
      ),
    )
    .orderBy(asc(publications.createdAt), asc(publications.id));
  const choicesByPost = byPost(targets);
  const sentByPost = byPost(accepted);
  return rows.flatMap((r) => {
    const choices = choicesByPost.get(r.id) ?? [];
    const sent = sentByPost.get(r.id) ?? [];
    if (
      choices.some((t) => !allowed(s, r, 'accounts:read', t.accountId)) ||
      sent.some((p) => !visible(s, r, p.accountId))
    )
      return [];
    const draft = draftSchema.parse({
      brandId: r.brandId,
      content: r.content,
      overrides: r.overrides,
      targets: choices.map((t) => ({
        accountId: t.accountId,
        ...(t.content ? { content: t.content } : {}),
      })),
    });
    return [
      {
        ...r,
        ...draft,
        overrides: draft.overrides ?? {},
        ...aggregate(sent.map((p) => p.status)),
        publications: sent.map(
          ({ id, accountId, network, status, scheduledAt, version }) => ({
            id,
            accountId,
            network,
            status,
            scheduledAt,
            version,
          }),
        ),
      },
    ];
  });
}
function statusFilter(status: string) {
  return sql`(select case
    when count(*)=0 then 'draft'
    when bool_or(status in ('queued','publishing','retry_scheduled')) then 'publishing'
    when bool_or(status='scheduled') then 'scheduled'
    when bool_or(status='unknown') then 'unknown'
    when bool_and(status='published') then 'published'
    when bool_and(status='cancelled') then 'cancelled'
    when bool_or(status='published') then 'partially_published'
    else 'failed' end from publications where post_id=${posts.id})=${status}`;
}
export async function listPosts(
  s: Session,
  c: PublishingCommand<'list_posts'>,
) {
  const f = c.body;
  const sent = eq(publications.postId, posts.id);
  const where = and(
    eq(posts.environment, s.data.actor.environment),
    inArray(posts.brandId, permittedBrands(s, 'posts:read', f.brandId)),
    isNull(posts.deletedAt),
    sql`(select bool_and(${inArray(prepared.accountId, permittedAccounts(s))}) from ${prepared} where ${prepared.postId}=${posts.id}) is not false`,
    sql`(select bool_and(${inArray(publications.accountId, permittedAccounts(s, true))}) from ${publications} where ${sent}) is not false`,
    f.network
      ? exists(
          s.tx
            .select({ id: publications.id })
            .from(publications)
            .where(and(sent, eq(publications.network, f.network))),
        )
      : undefined,
    f.status ? statusFilter(f.status) : undefined,
  );
  const page = await readPage(s, c, posts, where, (condition, order, limit) =>
    s.tx
      .select()
      .from(posts)
      .where(condition)
      .orderBy(...order)
      .limit(limit),
  );
  return { ...page, data: await postViews(s, page.data) };
}
export async function loadPost(s: Session, id: string) {
  const rows = await s.tx
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.id, id),
        eq(posts.environment, s.data.actor.environment),
        inArray(posts.brandId, visibleBrands(s)),
        isNull(posts.deletedAt),
      ),
    );
  const p = (await postViews(s, rows))[0] ?? missing();
  const scope = scopeFor(s, p.brandId);
  for (const a of p.targets ?? []) need(s, scope, 'accounts:read', a.accountId);
  for (const a of p.publications) {
    need(s, scope, 'accounts:read', a.accountId);
    need(s, scope, 'publications:read', a.accountId);
  }
  return p;
}
function checkDraft(s: Session, b: Scope, draft: Draft) {
  if (!draft.content.text.trim() && !draft.content.media?.length)
    fail('content_required');
  const seen = new Set<string>();
  for (const t of draft.targets ?? []) {
    destination(s, b, t.accountId);
    if (seen.has(t.accountId)) fail('duplicate_target');
    seen.add(t.accountId);
  }
}
export async function save(s: Session, b: Scope, draft: Draft, old?: Post) {
  need(s, b, 'posts:write');
  checkDraft(s, b, draft);
  const data = { content: draft.content, overrides: draft.overrides ?? {} };
  const [saved] = old
    ? await s.tx
        .update(posts)
        .set({ ...data, ...change(s.now), archiveAfter90Days: false })
        .where(
          and(
            eq(posts.id, old.id),
            eq(posts.version, old.version),
            isNull(posts.deletedAt),
          ),
        )
        .returning()
    : await s.tx
        .insert(posts)
        .values({ ...b, ...data })
        .returning();
  if (!saved) fail('precondition_failed', 412);
  if (!old)
    await emit(
      s.tx,
      b,
      'post.created',
      { id: saved.id, version: saved.version },
      by(s),
    );
  await bindDraft(s, b, saved.id, draftRefs(draft));
  if (old) await s.tx.delete(prepared).where(eq(prepared.postId, saved.id));
  if (draft.targets?.length)
    await s.tx.insert(prepared).values(
      draft.targets.map((t, position) => ({
        ...b,
        ...t,
        position,
        postId: saved.id,
      })),
    );
  await event(s, b, old ? 'update_post' : 'create_post', saved.id);
  return saved;
}
export async function setPostRetention(
  s: Session,
  b: Scope,
  c: PublishingCommand<'set_post_retention'>,
) {
  const actor = s.data.actor;
  if (s.channel !== 'rest' || actor.agentId || actor.home !== b.workspaceId)
    fail('administrative_rest_required', 403);
  need(s, b, 'posts:write');
  const post = await loadPost(s, c.params.postId!);
  checkVersion(c, post.version);
  const { archiveAfter90Days } = c.body;
  // Una nueva versión editorial invalidaría una aprobación en curso.
  const pending = await s.tx.execute(sql`select 1 from approval_requests
    where post_id=${post.id} and status='pending' limit 1`);
  if (!post.publications.length || pending.rowCount)
    fail('post_retention_unavailable', 409);
  const [row] = await s.tx
    .update(posts)
    .set({ ...change(s.now), archiveAfter90Days })
    .where(
      and(
        eq(posts.id, post.id),
        eq(posts.version, post.version),
        isNull(posts.deletedAt),
      ),
    )
    .returning({ id: posts.id, version: posts.version });
  if (!row) fail('precondition_failed', 412);
  await event(
    s,
    b,
    archiveAfter90Days ? 'authorize_post_archive' : 'revoke_post_archive',
    post.id,
  );
  return { ...row, archiveAfter90Days };
}
export async function edit(
  s: Session,
  b: Scope,
  c: PublishingCommand<
    'create_post' | 'get_post' | 'update_post' | 'delete_post'
  >,
): Promise<Payload> {
  need(s, b, c.op === 'get_post' ? 'posts:read' : 'posts:write');
  if (c.op === 'create_post') {
    const post = await save(s, b, c.body);
    return loadPost(s, post.id);
  }
  const post = await loadPost(s, c.params.postId!);
  if (c.op === 'get_post') return post;
  if (c.op === 'delete_post') {
    if (post.publications.length) fail('post_has_publications', 409);
    await bindDraft(s, b, post.id, []);
    await s.tx.delete(prepared).where(eq(prepared.postId, post.id));
    await s.tx
      .update(posts)
      .set({ ...change(s.now), deletedAt: s.now, content: {}, overrides: {} })
      .where(eq(posts.id, post.id));
    await event(s, b, c.op, post.id);
    return { id: post.id, deleted: true };
  }
  checkVersion(c, post.version);
  if (!Object.keys(c.body).length) fail('invalid_request');
  const { brandId, targets, content, overrides } = post;
  await save(
    s,
    b,
    draftSchema.parse({ brandId, targets, content, overrides, ...c.body }),
    post,
  );
  const pending = post.publications.some((p) => active(p.status));
  return {
    ...(await loadPost(s, post.id)),
    warnings: pending ? ['existing_publications_unchanged'] : [],
  };
}
export const active = (status: string) =>
  ['scheduled', 'queued', 'publishing', 'retry_scheduled', 'unknown'].includes(
    status,
  );
