import { readPage, permittedBrands } from './pagination.js';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, gt, sql } from 'drizzle-orm';
import {
  hooks,
  webhookDeliveries as deliveries,
  hookAttempts,
  publicEvents,
} from '../../../modules/publishing/publishing.schema.js';
import {
  fail,
  type PublishingCommand,
  type Payload,
} from '../../../modules/publishing/publishing.contracts.js';
import { missing } from '../../../modules/identity/application/access.js';
import { checkVersion } from './accounts.js';
import { issueSecret } from './webhook-keys.js';
import {
  change,
  event,
  matches,
  need,
  once,
  scopeFor,
  type Scope,
  type Session,
} from './session.js';
import type { Tx } from '../access/directory.js';
type Hook = typeof hooks.$inferSelect;
type Delivery = typeof deliveries.$inferSelect;
const manage = 'webhooks:manage';
function view(h: Hook) {
  const {
    id,
    brandId,
    workspaceId,
    environment,
    url,
    events,
    version,
    status,
    createdAt,
    overlapUntil,
    failedSince,
  } = h;
  return {
    id,
    brandId,
    workspaceId,
    environment,
    url,
    events,
    version,
    status,
    createdAt,
    overlapUntil,
    failedSince,
  };
}
async function create(
  s: Session,
  b: Scope,
  c: PublishingCommand<'create_webhook'>,
) {
  const { url, events } = c.body;
  const grant = matches(s, b, manage)[0]!;
  const id = randomUUID();
  const { secret, sealed } = issueSecret(s.cursorSecret, { ...b, id });
  const [row] = await s.tx
    .insert(hooks)
    .values({
      ...b,
      id,
      apiKeyId: s.data.actor.apiKeyId,
      grantId: grant.id,
      url,
      events,
      sealed,
    })
    .returning();
  await event(s, b, c.op, id);
  return { ...view(row!), secret };
}
async function list(s: Session, c: PublishingCommand<'list_webhooks'>) {
  const where = inArray(
    hooks.brandId,
    permittedBrands(s, manage, c.body.brandId),
  );
  const page = await readPage(s, c, hooks, where, (condition, order, limit) =>
    s.tx
      .select()
      .from(hooks)
      .where(condition)
      .orderBy(...order)
      .limit(limit),
  );
  return { ...page, data: page.data.map(view) };
}
async function cancelPending(tx: Tx, id: string, now: Date) {
  await tx
    .update(deliveries)
    .set({ ...change(now), status: 'cancelled' })
    .where(
      and(
        eq(deliveries.endpointId, id),
        inArray(deliveries.status, ['pending', 'delivering', 'retry']),
      ),
    );
}
export async function revokeHook(tx: Tx, id: string, now: Date) {
  const [h] = await tx
    .update(hooks)
    .set({
      ...change(now),
      status: 'revoked',
      sealed: null,
      previous: null,
      overlapUntil: null,
    })
    .where(eq(hooks.id, id))
    .returning();
  await cancelPending(tx, id, now);
  return h!;
}
async function edit(
  s: Session,
  c: PublishingCommand<'update_webhook' | 'delete_webhook' | 'rotate_webhook'>,
  h: Hook,
) {
  if (c.op === 'delete_webhook')
    return view(await revokeHook(s.tx, h.id, s.now));
  if (c.op === 'rotate_webhook') {
    if (h.overlapUntil && h.overlapUntil > s.now)
      fail('rotation_in_progress', 409);
    const { secret, sealed } = issueSecret(s.cursorSecret, h);
    const [row] = await s.tx
      .update(hooks)
      .set({
        ...change(s.now),
        sealed,
        previous: h.sealed,
        overlapUntil: new Date(+s.now + 86400000),
      })
      .where(eq(hooks.id, h.id))
      .returning();
    return { ...view(row!), secret };
  }
  checkVersion(c, h.version);
  if (!Object.keys(c.body).length) fail('invalid_request');
  const { status, events } = c.body;
  const [row] = await s.tx
    .update(hooks)
    .set({
      ...change(s.now),
      status,
      events,
      ...(status === 'active' && h.status !== 'active'
        ? { failedSince: null }
        : {}),
    })
    .where(eq(hooks.id, h.id))
    .returning();
  return view(row!);
}
function receipt(d: Delivery, attempts: unknown[] = []) {
  const { id, endpointId, eventId, status, createdAt, deliveredAt } = d;
  return {
    id,
    endpointId,
    eventId,
    status,
    createdAt,
    deliveredAt,
    attemptCount: d.attempts,
    replayNumber: d.replay,
    nextAttemptAt: ['pending', 'retry'].includes(status) ? d.nextAt : null,
    attempts,
  };
}
async function history(
  s: Session,
  c: PublishingCommand<'list_deliveries'>,
  h: Hook,
) {
  const where = and(
    eq(deliveries.endpointId, h.id),
    c.body.eventId ? eq(deliveries.eventId, c.body.eventId) : undefined,
  );
  const list = await readPage(
    s,
    c,
    deliveries,
    where,
    (condition, order, limit) =>
      s.tx
        .select()
        .from(deliveries)
        .where(condition)
        .orderBy(...order)
        .limit(limit),
  );
  const attempts = await s.tx
    .select()
    .from(hookAttempts)
    .where(
      inArray(
        hookAttempts.deliveryId,
        list.data.map((d) => d.id),
      ),
    )
    .orderBy(hookAttempts.ordinal);
  return {
    ...list,
    data: list.data.map((d) =>
      receipt(
        d,
        attempts
          .filter((a) => a.deliveryId === d.id)
          .map(({ ordinal, result, httpStatus, createdAt, finishedAt }) => ({
            ordinal,
            result,
            httpStatus,
            createdAt,
            finishedAt,
          })),
      ),
    ),
  };
}
async function replay(
  s: Session,
  b: Scope,
  c: PublishingCommand<'replay_event'>,
  h: Hook,
) {
  if (h.status !== 'active') fail('webhook_inactive', 409);
  return once(s, b, c, 201, async () => {
    const eventId = c.body.eventId;
    const [original] = await s.tx
      .select({
        type: publicEvents.type,
        last: sql<number>`max(replay_number)`,
      })
      .from(deliveries)
      .innerJoin(publicEvents, eq(deliveries.eventId, publicEvents.id))
      .where(
        and(
          eq(deliveries.endpointId, h.id),
          eq(deliveries.eventId, eventId),
          gt(publicEvents.createdAt, new Date(+s.now - 30 * 86400000)),
        ),
      )
      .groupBy(publicEvents.type);
    if (!original || !h.events.some((t) => t === '*' || t === original.type))
      missing();
    const [row] = await s.tx
      .insert(deliveries)
      .values({ ...b, endpointId: h.id, eventId, replay: original.last + 1 })
      .returning();
    await event(s, b, c.op, row!.id);
    return receipt(row!);
  });
}
export async function webhooks(
  s: Session,
  c: PublishingCommand<
    | 'create_webhook'
    | 'list_webhooks'
    | 'get_webhook'
    | 'update_webhook'
    | 'delete_webhook'
    | 'rotate_webhook'
    | 'list_deliveries'
    | 'replay_event'
  >,
): Promise<Payload> {
  if (c.op === 'create_webhook') {
    const b = scopeFor(s, c.body.brandId);
    need(s, b, manage);
    return once(s, b, c, 201, () => create(s, b, c));
  }
  if (c.op === 'list_webhooks') return list(s, c);
  const [h] = await s.tx
    .select()
    .from(hooks)
    .where(
      and(
        eq(hooks.id, c.params.endpointId!),
        eq(hooks.environment, s.data.actor.environment),
      ),
    )
    .for('update');
  if (!h) missing();
  const b = scopeFor(s, h.brandId);
  need(s, b, manage);
  if (c.op === 'get_webhook') return view(h);
  if (c.op === 'list_deliveries') return history(s, c, h);
  if (h.status === 'revoked') fail('webhook_revoked', 409);
  if (c.op === 'replay_event') return replay(s, b, c, h);
  await event(s, b, c.op, h.id);
  return edit(s, c, h);
}
