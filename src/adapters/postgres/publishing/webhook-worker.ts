import { eq, and, sql, lte, inArray } from 'drizzle-orm';
import {
  webhookDeliveries as deliveries,
  hooks,
  hookAttempts,
  publicEvents,
} from '../../../modules/publishing/publishing.schema.js';
import { brands } from '../../../modules/workspaces/brands.schema.js';
import {
  AccessError,
  covers,
} from '../../../modules/identity/application/access.js';
import {
  webhookTransport,
  type WebhookRequest,
} from '../../webhook-transport.js';
import {
  clock,
  revalidateRequester,
  authority,
  type Tx,
} from '../access/directory.js';
import type { DatabaseService } from '../database.service.js';
import { webhookMetrics } from '../../../observability/metrics.js';
import { change } from './session.js';
import { sign } from './webhook-keys.js';
import { revokeHook } from './webhooks.js';
import { take } from './limits.js';

type Hook = typeof hooks.$inferSelect;
type Work = {
  hook: Hook;
  delivery: typeof deliveries.$inferSelect;
  body: string;
};
const ready = and(
  eq(brands.status, 'active'),
  eq(hooks.status, 'active'),
  inArray(deliveries.status, ['pending', 'retry', 'delivering']),
  lte(deliveries.nextAt, sql`statement_timestamp()`),
);
const backoff = [10, 60, 300, 1800, 7200, 28800, 46800];
async function authorized(tx: Tx, h: Hook) {
  try {
    const actor = await revalidateRequester(tx, h);
    const view = await authority(tx, actor);
    return view.workspaces.some(
      (w) =>
        w.id === h.workspaceId &&
        w.permissions.some(
          (g) => g.id === h.grantId && covers(g, 'webhooks:manage', h.brandId),
        ),
    );
  } catch (e) {
    if (e instanceof AccessError) return false;
    throw e;
  }
}
async function claim(tx: Tx): Promise<Work | undefined> {
  const [candidate] = await tx
    .select({
      hook: hooks,
      delivery: deliveries,
      body: publicEvents.body,
      type: publicEvents.type,
    })
    .from(deliveries)
    .innerJoin(hooks, eq(hooks.id, deliveries.endpointId))
    .innerJoin(publicEvents, eq(publicEvents.id, deliveries.eventId))
    .innerJoin(brands, eq(brands.id, hooks.brandId))
    .where(ready)
    .orderBy(deliveries.nextAt, deliveries.id)
    .limit(1)
    .for('update', { of: [hooks, deliveries], skipLocked: true });
  if (!candidate) return;
  const now = await clock(tx);
  const { hook: h, delivery: d, type } = candidate;
  if (!(await authorized(tx, h))) {
    await revokeHook(tx, h.id, now);
    return;
  }
  if (!h.events.some((v) => v === '*' || v === type)) {
    await tx
      .update(deliveries)
      .set({ ...change(now), status: 'cancelled' })
      .where(eq(deliveries.id, d.id));
    return;
  }
  if (d.status === 'delivering') await abandon(tx, candidate, now);
  if (d.attempts >= 8) return;
  const reset = await take(tx, 'webhook:' + h.id, 60);
  if (reset) {
    await tx
      .update(deliveries)
      .set({ ...change(now), nextAt: reset, status: 'retry' })
      .where(eq(deliveries.id, d.id));
    return;
  }
  const [delivery] = await tx
    .update(deliveries)
    .set({
      ...change(now),
      attempts: d.attempts + 1,
      status: 'delivering',
      nextAt: new Date(+now + 30000),
    })
    .where(eq(deliveries.id, d.id))
    .returning();
  await tx
    .insert(hookAttempts)
    .values({ deliveryId: d.id, ordinal: d.attempts + 1 });
  return { ...candidate, delivery: delivery! };
}
async function abandon(tx: Tx, { delivery: d }: Work, now: Date) {
  await tx
    .update(hookAttempts)
    .set({ ...change(now), finishedAt: now, result: 'interrupted' })
    .where(
      and(
        eq(hookAttempts.deliveryId, d.id),
        eq(hookAttempts.ordinal, d.attempts),
      ),
    );
  if (d.attempts >= 8)
    await tx
      .update(deliveries)
      .set({ ...change(now), status: 'dead' })
      .where(eq(deliveries.id, d.id));
}
function outcome(code: number, n: number, now: Date) {
  const delay = backoff[n - 1];
  if (code >= 200 && code < 300)
    return { status: 'delivered', deliveredAt: now };
  if (!delay) return { status: 'dead' };
  return {
    status: 'retry',
    nextAt: new Date(+now + Math.floor(delay * (900 + 200 * Math.random()))),
  };
}
async function finish(tx: Tx, task: Work, code: number) {
  const now = await clock(tx);
  const { delivery: d } = task;
  const [h] = await tx
    .select()
    .from(hooks)
    .where(eq(hooks.id, d.endpointId))
    .for('update');
  const result = outcome(code, d.attempts, now);
  await tx
    .update(hookAttempts)
    .set({
      ...change(now),
      result: code ? result.status : 'network_error',
      httpStatus: code || null,
      finishedAt: now,
    })
    .where(
      and(
        eq(hookAttempts.deliveryId, d.id),
        eq(hookAttempts.ordinal, d.attempts),
        eq(hookAttempts.result, 'started'),
      ),
    );
  const updated = await tx
    .update(deliveries)
    .set({ ...change(now), ...result })
    .where(
      and(
        eq(deliveries.id, d.id),
        eq(deliveries.version, d.version),
        eq(deliveries.status, 'delivering'),
      ),
    )
    .returning({ id: deliveries.id });
  if (!updated.length || !h || h.status !== 'active') return;
  const failedSince =
    result.status === 'delivered' ? null : (h.failedSince ?? now);
  if (failedSince !== h.failedSince)
    await tx
      .update(hooks)
      .set({ ...change(now), failedSince })
      .where(eq(hooks.id, h.id));
  webhookMetrics.results.add(1, {
    environment: h.environment,
    status: result.status,
  });
}
async function housekeeping(tx: Tx) {
  const now = await clock(tx);
  await tx
    .update(hooks)
    .set({ ...change(now), previous: null, overlapUntil: null })
    .where(lte(hooks.overlapUntil, now));
  await tx
    .update(hooks)
    .set({ ...change(now), status: 'disabled' })
    .where(
      and(
        eq(hooks.status, 'active'),
        lte(hooks.failedSince, new Date(+now - 3 * 86400000)),
      ),
    );
  const pending = await tx.execute<{ environment: string; n: number }>(
    sql`select environment,count(*)::int as n from webhook_deliveries where status in ('pending','retry','delivering') group by environment`,
  );
  for (const environment of ['test', 'live'])
    webhookMetrics.pending.record(
      pending.rows.find((r) => r.environment === environment)?.n ?? 0,
      { environment },
    );
}
export class WebhookWorker {
  private nextCleanup = 0;
  constructor(
    private db: DatabaseService,
    private root: string,
    private transport: Pick<typeof webhookTransport, 'post'> = {
      post: webhookTransport.post.bind(webhookTransport),
    },
  ) {}
  async tick() {
    if (Date.now() >= this.nextCleanup) {
      await this.db.db.transaction(housekeeping);
      this.nextCleanup = Date.now() + 60000;
    }
    const pending = await this.db.db
      .select({ id: deliveries.id })
      .from(deliveries)
      .innerJoin(hooks, eq(hooks.id, deliveries.endpointId))
      .innerJoin(brands, eq(brands.id, hooks.brandId))
      .where(ready)
      .limit(4);
    await Promise.all(pending.map(() => this.deliver()));
  }
  async deliver() {
    const task = await this.db.db.transaction(claim);
    if (!task) return;
    const { hook, body, delivery } = task;
    const input: WebhookRequest = {
      eventId: delivery.eventId,
      url: hook.url,
      body,
      signature: sign(this.root, hook, body, new Date()),
    };
    const code = await this.transport
      .post(input, async () =>
        this.db.db.transaction((tx) => stillActive(tx, task)),
      )
      .catch(() => 0);
    await this.db.db.transaction((tx) => finish(tx, task, code));
  }
}
async function stillActive(tx: Tx, { hook, delivery }: Work) {
  const [row] = await tx
    .select({ id: hooks.id })
    .from(hooks)
    .innerJoin(brands, eq(brands.id, hooks.brandId))
    .innerJoin(deliveries, eq(deliveries.endpointId, hooks.id))
    .where(
      and(
        eq(hooks.id, hook.id),
        eq(hooks.status, 'active'),
        eq(brands.status, 'active'),
        eq(deliveries.id, delivery.id),
        eq(deliveries.version, delivery.version),
        eq(hooks.sealed, hook.sealed!),
        sql`${hooks.events}=${sql.param(hook.events, hooks.events)}`,
      ),
    );
  return !!row && (await authorized(tx, hook));
}
