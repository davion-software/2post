import {
  reserveLive,
  settleLive,
  requireLiveReservation,
} from './live-usage.js';
import { dispatchX, reserveX, settleX } from './x-charges.js';
import { eq, sql } from 'drizzle-orm';
import {
  movements,
  testLimits,
  testBudget,
  type publications,
} from '../../../modules/publishing/publishing.schema.js';
import {
  fail,
  storedSnapshot,
} from '../../../modules/publishing/publishing.contracts.js';
import type { Tx } from '../access/directory.js';

type Row = typeof publications.$inferSelect;
type Entry = typeof movements.$inferSelect;
type Wallet = typeof testLimits.$inferSelect;

function dimensions(p: Row) {
  return {
    workspaceId: p.workspaceId,
    environment: p.environment,
    brandId: p.brandId,
    publicationId: p.id,
    generation: p.generation,
  };
}

async function used(tx: Tx, w: Wallet) {
  const { rows } = await tx.execute<{
    units: number;
    slots: number;
    bonus: number;
    paid: number;
  }>(sql`
 select coalesce(sum(units) filter(where cycle_id=${w.cycle}),0)::int units,
 coalesce(sum(x_slots) filter(where cycle_id=${w.cycle}),0)::int slots,
 coalesce(sum(bonus_micros),0)::float8 bonus,coalesce(sum(purchased_micros),0)::float8 paid
 from simulation_ledger where workspace_id=${w.workspaceId} and environment='test'`);
  return rows[0]!;
}

async function checkBudget(tx: Tx, amount: number) {
  const [budget] = await tx
    .select()
    .from(testBudget)
    .where(eq(testBudget.app, 'test:x'))
    .for('update');
  if (!budget) return;
  const { rows } = await tx.execute<{ total: number }>(
    sql`select coalesce(sum(provider_micros),0)::float8 total from simulation_ledger where environment='test'`,
  );
  if (rows[0]!.total + amount > Math.min(budget.funded, budget.ceiling))
    fail('provider_budget_exhausted', 409);
}

function pending(entries: Entry[], x: boolean, generation: number) {
  const rows = entries.filter((e) => !x || e.generation === generation);
  return rows.find(
    (e) =>
      e.kind === 'reserve' &&
      !rows.some(
        (r) => r.dedupe === 'release:' + e.id || r.dedupe === 'capture:' + e.id,
      ),
  );
}

async function entriesFor(tx: Tx, p: Row) {
  return tx.select().from(movements).where(eq(movements.publicationId, p.id));
}

// El espacio serializa las aceptaciones y el presupuesto común serializa las apps.
export async function reserve(tx: Tx, p: Row, now: Date) {
  if (p.environment === 'live')
    return p.network === 'x' ? reserveX(tx, p) : reserveLive(tx, p);
  return reserveSimulation(tx, p, now);
}
async function reserveSimulation(tx: Tx, p: Row, now: Date) {
  const [wallet] = await tx
    .select()
    .from(testLimits)
    .where(eq(testLimits.workspaceId, p.workspaceId))
    .for('update');
  if (!wallet) return;
  if (wallet.paused || wallet.expiresAt <= now)
    fail('subscription_inactive', 409);
  const x = p.network === 'x';
  if (!x && (await hasUnit(tx, p))) return;
  const usage = await used(tx, wallet);
  const price = x
    ? (storedSnapshot.parse(p.snapshot).simulatedXChargeMicros ??
      fail('invalid_snapshot', 409))
    : 0;
  const bonus = await coverPrice(tx, wallet, usage, price, x);
  await tx.insert(movements).values({
    ...dimensions(p),
    cycle: wallet.cycle,
    kind: 'reserve',
    dedupe: 'reserve:' + p.id + ':' + p.generation + ':' + p.contentVersion,
    units: x ? 0 : 1,
    xSlots: x ? 1 : 0,
    bonus,
    purchased: price - bonus,
    provider: price,
  });
}

export async function recordDispatch(
  tx: Tx,
  p: Row,
  attemptId: string,
  first: boolean,
) {
  if (p.environment === 'live')
    return p.network === 'x' ? dispatchX(tx, p) : requireLiveReservation(tx, p);
  const reservation = pending(
    await entriesFor(tx, p),
    p.network === 'x',
    p.generation,
  );
  if (!reservation) return;
  const cost = first ? 0 : reservation.provider;
  if (p.network === 'x') await checkBudget(tx, cost);
  await tx.insert(movements).values({
    ...dimensions(p),
    cycle: reservation.cycle,
    kind: 'dispatch',
    dedupe: 'dispatch:' + attemptId,
    provider: cost,
  });
}

export async function settle(
  tx: Tx,
  p: Row,
  status: string,
  dispatched: boolean,
) {
  if (!['published', 'failed', 'cancelled', 'missed'].includes(status)) return;
  if (p.environment === 'live')
    return p.network === 'x'
      ? settleX(tx, p, status)
      : settleLive(tx, p, status);
  const rows = await entriesFor(tx, p);
  const x = p.network === 'x';
  const r = pending(rows, x, p.generation);
  if (!r) return;
  const success = status === 'published';
  if (
    !success &&
    !x &&
    rows.some(
      (e) =>
        e.kind === 'dispatch' &&
        e.generation !== p.generation &&
        !rows.some(
          (m) => m.kind === 'release' && m.generation === e.generation,
        ),
    )
  )
    return;
  const kind = success ? 'capture' : 'release';
  await tx
    .insert(movements)
    .values({
      ...dimensions(p),
      cycle: r.cycle,
      kind,
      dedupe: kind + ':' + r.id,
      ...(!success
        ? {
            units: -r.units,
            xSlots: -r.xSlots,
            bonus: -r.bonus,
            purchased: -r.purchased,
            provider: dispatched ? 0 : -r.provider,
          }
        : {}),
    })
    .onConflictDoNothing();
}

// Una decisión previa de no publicación pudo haber devuelto el saldo.
// La evidencia contradictoria requiere conciliación sin tocar otra reserva.
export async function confirmLate(tx: Tx, p: Row, generation: number) {
  const source = { ...p, generation };
  if (p.environment === 'live') return settle(tx, source, 'published', true);
  const previous = await entriesFor(tx, p);
  const released = previous.findLast(
    (r) => r.generation === generation && r.kind === 'release',
  );
  const open = pending(previous, p.network === 'x', generation);
  if (released && (!open || open.generation > generation)) {
    await tx
      .insert(movements)
      .values({
        ...dimensions(source),
        cycle: released.cycle,
        kind: 'adjustment',
        dedupe: 'adjustment:' + released.id,
      })
      .onConflictDoNothing();
    return;
  }
  await settle(tx, source, 'published', true);
}

async function coverPrice(
  tx: Tx,
  wallet: Wallet,
  usage: Awaited<ReturnType<typeof used>>,
  price: number,
  x: boolean,
) {
  if (x && usage.slots >= wallet.xLimit) fail('network_quota_exceeded', 409);
  if (!x && usage.units >= wallet.units)
    fail('publication_quota_exceeded', 409);
  const bonus = Math.min(price, Math.max(0, wallet.bonus - usage.bonus));
  if (price - bonus > wallet.purchased - usage.paid)
    fail('insufficient_x_balance', 409);
  if (x) await checkBudget(tx, price);
  return bonus;
}

async function hasUnit(tx: Tx, p: Row) {
  const entries = await entriesFor(tx, p);
  return (
    pending(entries, false, p.generation) ||
    entries.some((e) => e.kind === 'capture')
  );
}
