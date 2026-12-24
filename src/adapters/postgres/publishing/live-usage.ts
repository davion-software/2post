import { and, eq, inArray } from 'drizzle-orm';
import { lockSubscription, rollForward } from '../capacity.js';
import {
  allocations,
  ledger,
} from '../../../modules/billing/billing.schema.js';
import {
  usage,
  attempts,
  executionEvents,
} from '../../../modules/publishing/publishing.schema.js';
import {
  fail,
  liveNetworks,
} from '../../../modules/publishing/publishing.contracts.js';
import { clock, type Tx } from '../access/directory.js';
import { change, hash } from './session.js';
import { scope, type Delivery } from './delivery.js';

async function active(tx: Tx, p: Delivery) {
  const [row] = await tx
    .select()
    .from(usage)
    .where(
      and(
        eq(usage.publicationId, p.id),
        inArray(usage.status, ['reserved', 'used']),
      ),
    );
  return row;
}
async function capacity(tx: Tx, p: Delivery) {
  const subscription = await lockSubscription(tx, p.workspaceId);
  if (!subscription) fail('subscription_inactive', 409);
  const now = await clock(tx);
  const s = await rollForward(tx, subscription, now);
  const [a] = await tx
    .select()
    .from(allocations)
    .where(eq(allocations.workspaceId, p.workspaceId))
    .for('update');
  if (!a) fail('subscription_inactive', 409);
  return { s, a, now };
}
async function log(
  tx: Tx,
  p: Delivery,
  row: typeof usage.$inferSelect,
  operation: string,
) {
  const snapshot = {
    publicationId: p.id,
    generation: p.generation,
    cycle: row.cycle.toISOString(),
    units: 1,
  };
  await tx.insert(ledger).values({
    reference: 'publication:' + row.id + ':' + operation,
    workspaceId: p.workspaceId,
    fingerprint: hash(snapshot),
    operation,
    snapshot,
  });
}
export async function reserveLive(tx: Tx, p: Delivery) {
  if (!liveNetworks.includes(p.network)) fail('network_unavailable', 409);
  const { s, a, now } = await capacity(tx, p);
  if (now < s.start || now >= s.end) fail('subscription_inactive', 409);
  if (await active(tx, p)) return;
  if (a.used + a.reserved >= a.publications)
    fail('publication_quota_exceeded', 409);
  const [unit] = await tx
    .insert(usage)
    .values({
      ...scope(p),
      generation: p.generation,
      cycle: s.start,
      status: 'reserved',
    })
    .returning();
  await tx
    .update(allocations)
    .set({ ...change(now), reserved: a.reserved + 1 })
    .where(eq(allocations.id, a.id));
  await log(tx, p, unit!, 'reserve');
}
export async function requireLiveReservation(tx: Tx, p: Delivery) {
  if (!(await active(tx, p))) fail('reservation_required', 409);
}
async function unresolved(tx: Tx, p: Delivery) {
  const unknown = await tx
    .select()
    .from(attempts)
    .where(
      and(eq(attempts.publicationId, p.id), eq(attempts.outcome, 'unknown')),
    );
  const evidence = await tx
    .select()
    .from(executionEvents)
    .where(
      and(
        eq(executionEvents.publicationId, p.id),
        inArray(executionEvents.eventType, [
          'publication.resolved',
          'publication.late_evidence',
        ]),
      ),
    );
  return unknown.some(
    (a) =>
      a.generation !== p.generation &&
      !evidence.some((e) => e.generation === a.generation),
  );
}
export async function settleLive(tx: Tx, p: Delivery, status: string) {
  const unit = await active(tx, p);
  if (!unit || unit.status === 'used' || unit.generation > p.generation) return;
  const used = status === 'published';
  if (!used && (await unresolved(tx, p))) return;
  const { s, a, now } = await capacity(tx, p);
  await tx
    .update(usage)
    .set({ ...change(now), status: used ? 'used' : 'released' })
    .where(eq(usage.id, unit.id));
  if (+unit.cycle === +s.start)
    await tx
      .update(allocations)
      .set({
        ...change(now),
        reserved: a.reserved - 1,
        used: a.used + Number(used),
      })
      .where(eq(allocations.id, a.id));
  await log(tx, p, unit, used ? 'capture' : 'release');
}
