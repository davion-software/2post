import { and, desc, eq } from 'drizzle-orm';
import { lockSubscription } from '../capacity.js';
import {
  allocations,
  ledger,
  providerBudgets,
} from '../../../modules/billing/billing.schema.js';
import { xCharges } from '../../../modules/publishing/publishing.schema.js';
import {
  fail,
  storedSnapshot,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  providerCost,
  xPricing,
} from '../../../modules/publishing/domain/x-cost.js';
import { clock, type Tx } from '../access/directory.js';
import { capacity } from './live-usage.js';
import { change, hash } from './session.js';
import { scope, type Delivery } from './delivery.js';

type Charge = typeof xCharges.$inferSelect;
type Budget = typeof providerBudgets.$inferSelect;
type Subscription = NonNullable<Awaited<ReturnType<typeof lockSubscription>>>;

function requirePlan(s: Subscription, now: Date) {
  if (s.plan === 'Sandbox') fail('plan_limit_exceeded', 409);
  if (now < s.start || now >= s.end) fail('subscription_inactive', 409);
}
export async function requireXPlan(tx: Tx, workspaceId: string, now: Date) {
  const s = await lockSubscription(tx, workspaceId);
  if (!s) fail('subscription_inactive', 409);
  requirePlan(s, now);
}

// Una sola fila limita el gasto de toda la aplicación. Se bloquea siempre en último lugar.
async function lockBudget(tx: Tx, now: Date) {
  const [row] = await tx
    .select()
    .from(providerBudgets)
    .where(eq(providerBudgets.network, 'x'))
    .for('update');
  if (!row) return;
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()));
  return +row.month === +month ? row : { ...row, month, monthSpent: 0 };
}
async function saveBudget(tx: Tx, b: Budget, now: Date) {
  const { id, month, monthSpent, spent, reserved } = b;
  await tx
    .update(providerBudgets)
    .set({ ...change(now), month, monthSpent, spent, reserved })
    .where(eq(providerBudgets.id, id));
}
const free = (b: Budget) =>
  Math.min(b.funded - b.spent, b.ceiling - b.monthSpent) - b.reserved;
// Mueve la reserva a gasto. Un reintento sin reserva vuelve a pedir presupuesto.
async function spend(tx: Tx, amount: number, held: number, now: Date) {
  const b = await lockBudget(tx, now);
  if (!b || free(b) + held < amount) fail('provider_budget_exhausted', 409);
  await saveBudget(
    tx,
    {
      ...b,
      reserved: b.reserved - held,
      spent: b.spent + amount,
      monthSpent: b.monthSpent + amount,
    },
    now,
  );
}
async function hold(tx: Tx, amount: number, now: Date) {
  const b = await lockBudget(tx, now);
  if (!b || free(b) < amount) fail('provider_budget_exhausted', 409);
  await saveBudget(tx, { ...b, reserved: b.reserved + amount }, now);
}
// La lectura ya ocurrió. Se anota aunque agote el presupuesto.
export async function recordXRead(tx: Tx, now: Date) {
  const b = await lockBudget(tx, now);
  if (!b) return;
  const cost = xPricing.provider.userRead;
  await saveBudget(
    tx,
    { ...b, spent: b.spent + cost, monthSpent: b.monthSpent + cost },
    now,
  );
}

async function current(tx: Tx, p: Delivery): Promise<Charge | undefined> {
  const [row] = await tx
    .select()
    .from(xCharges)
    .where(
      and(
        eq(xCharges.publicationId, p.id),
        eq(xCharges.generation, p.generation),
      ),
    )
    .orderBy(desc(xCharges.createdAt), desc(xCharges.contentVersion))
    .limit(1)
    .for('update');
  return row;
}
async function log(tx: Tx, c: Charge, operation: string) {
  const { publicationId, generation, bonus, purchased, priceVersion } = c;
  const snapshot = {
    publicationId,
    generation,
    cycle: c.cycle.toISOString(),
    bonusMicros: bonus,
    purchasedMicros: purchased,
    priceVersion,
  };
  await tx
    .insert(ledger)
    .values({
      reference: 'x:' + c.id + ':' + operation,
      workspaceId: c.workspaceId,
      fingerprint: hash(snapshot),
      operation: 'x_' + operation,
      snapshot,
    })
    .onConflictDoNothing();
}

export async function reserveX(tx: Tx, p: Delivery) {
  const { s, a, now } = await capacity(tx, p);
  requirePlan(s, now);
  if ((await current(tx, p))?.status === 'reserved') return;
  if (a.xUsed + a.xReserved >= a.xLimit) fail('network_quota_exceeded', 409);
  const t = storedSnapshot.parse(p.snapshot);
  const price = t.xChargeMicros;
  if (!price || !t.costClass || !t.priceVersion) fail('invalid_snapshot', 409);
  const bonus = Math.min(price, a.bonusMicros - a.bonusSpent - a.bonusReserved);
  const purchased = price - bonus;
  if (purchased > a.purchasedMicros - a.purchasedSpent - a.purchasedReserved)
    fail('insufficient_x_balance', 409);
  const held = providerCost(t);
  await hold(tx, held, now);
  await tx
    .update(allocations)
    .set({
      ...change(now),
      xReserved: a.xReserved + 1,
      bonusReserved: a.bonusReserved + bonus,
      purchasedReserved: a.purchasedReserved + purchased,
    })
    .where(eq(allocations.id, a.id));
  const [charge] = await tx
    .insert(xCharges)
    .values({
      ...scope(p),
      generation: p.generation,
      contentVersion: p.contentVersion,
      cycle: s.start,
      status: 'reserved',
      priceVersion: t.priceVersion,
      bonus,
      purchased,
      held,
    })
    .returning();
  await log(tx, charge!, 'reserve');
}

export async function dispatchX(tx: Tx, p: Delivery) {
  const charge = await current(tx, p);
  if (charge?.status !== 'reserved') fail('reservation_required', 409);
  const now = await clock(tx);
  await spend(
    tx,
    providerCost(storedSnapshot.parse(p.snapshot)),
    charge.held,
    now,
  );
  if (charge.held)
    await tx
      .update(xCharges)
      .set({ ...change(now), held: 0 })
      .where(eq(xCharges.id, charge.id));
}

export async function settleX(tx: Tx, p: Delivery, status: string) {
  const charge = await current(tx, p);
  const used = status === 'published';
  if (charge?.status !== 'reserved') {
    // El saldo ya se devolvió. La evidencia tardía queda para una revisión manual.
    if (used && charge?.status === 'released')
      await log(tx, charge, 'late_evidence');
    return;
  }
  const { s, a, now } = await capacity(tx, p);
  const { bonus, purchased, held } = charge;
  const thisCycle = +charge.cycle === +s.start;
  await tx
    .update(allocations)
    .set({
      ...change(now),
      bonusReserved: a.bonusReserved - bonus,
      purchasedReserved: a.purchasedReserved - purchased,
      ...(used
        ? {
            bonusSpent: a.bonusSpent + bonus,
            purchasedSpent: a.purchasedSpent + purchased,
          }
        : {}),
      ...(thisCycle
        ? { xReserved: a.xReserved - 1, xUsed: a.xUsed + Number(used) }
        : {}),
    })
    .where(eq(allocations.id, a.id));
  await tx
    .update(xCharges)
    .set({ ...change(now), status: used ? 'captured' : 'released', held: 0 })
    .where(eq(xCharges.id, charge.id));
  if (held) {
    const b = await lockBudget(tx, now);
    if (b) await saveBudget(tx, { ...b, reserved: b.reserved - held }, now);
  }
  await log(tx, charge, used ? 'capture' : 'release');
}
