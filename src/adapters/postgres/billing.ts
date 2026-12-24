import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  allocations,
  subscriptions,
  ledger,
  providerBudgets,
  welcome,
} from '../../modules/billing/billing.schema.js';
import {
  cycle,
  price,
  prorate,
  type Capacity,
} from '../../modules/billing/domain/catalog.js';
import { lockCapacity, rollForward } from './capacity.js';
import { clock, type Tx } from './access/directory.js';
import type { DatabaseService } from './database.service.js';

const id = z.uuid();
const count = z.number().int().min(0).max(10000);
const cents = z.number().int().positive().max(100_000_000);
const reference = z.string().trim().min(1).max(160);
const target = { reference, subscriptionId: id };
const distribution = z
  .array(
    z.strictObject({
      workspaceId: id,
      accounts: z.number().int().nonnegative(),
      publications: z.number().int().nonnegative(),
      storageBytes: z.number().int().nonnegative(),
      bonusMicros: z.number().int().nonnegative().max(10_000_000),
    }),
  )
  .min(1);
export const commercialCommand = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('fundWelcome'),
    reference,
    amountCents: cents,
  }),
  // Saldo real que muestra la consola de X y tope mensual propio de 2post.
  z.strictObject({
    operation: z.literal('setXBudget'),
    reference,
    balanceCents: z.number().int().min(0).max(100_000_000),
    monthlyCeilingCents: z.number().int().min(0).max(100_000_000),
  }),
  z.strictObject({
    operation: z.literal('limitX'),
    ...target,
    workspaceId: id,
    publications: count,
  }),
  z.strictObject({ operation: z.literal('reserveWelcome'), ...target }),
  z.strictObject({ operation: z.literal('allocate'), ...target, distribution }),
  z.strictObject({
    operation: z.literal('topUp'),
    ...target,
    workspaceId: id,
    amountCents: cents,
  }),
  z.strictObject({
    operation: z.literal('payment'),
    ...target,
    amountCents: cents,
    mode: z.enum(['activate', 'change', 'renew', 'reactivate']),
    plan: z.enum(['Builder', 'Pro']),
    accountBlocks: count.default(0),
    publicationBlocks: count.default(0),
    storageBlocks: count.default(0),
    distribution,
  }),
]);
type Input = z.infer<typeof commercialCommand>;
type Payment = Extract<Input, { operation: 'payment' }>;
type Subscription = typeof subscriptions.$inferSelect;

function paidPeriod(s: Subscription, p: Payment, now: Date) {
  const blocks = {
    accountBlocks: p.accountBlocks,
    storageBlocks: p.storageBlocks,
    publicationBlocks: p.publicationBlocks,
  };
  const plan = p.plan;
  if (p.mode === 'change') {
    if (s.plan === 'Sandbox' || now >= s.end) throw new Error('inactive');
    return {
      plan,
      ...blocks,
      ...prorate(s, plan, blocks, now),
      anchor: s.anchor,
      start: s.start,
      end: s.end,
    };
  }
  validateCycle(s, p, now);
  const anchor = p.mode === 'renew' ? s.anchor : now;
  const period = cycle(anchor, now);
  if (p.mode === 'renew' && period.start.getTime() !== s.end.getTime())
    throw new Error('reactivate_required');
  return { plan, ...blocks, ...price(plan, blocks), anchor, ...period };
}

async function distribute(
  tx: Tx,
  s: Subscription,
  items: z.infer<typeof distribution>,
  previousPeriod: Subscription | undefined,
  hasBonus: boolean,
  now: Date,
) {
  const rows = await tx
    .select()
    .from(allocations)
    .where(eq(allocations.subscriptionId, s.id))
    .orderBy(allocations.workspaceId)
    .for('update');
  const reductions = {
    accounts: Math.max(0, (previousPeriod?.accounts ?? 0) - s.accounts),
    storageBytes: Math.max(
      0,
      (previousPeriod?.storageBytes ?? 0) - s.storageBytes,
    ),
  };
  const remaining: Capacity = {
    accounts: s.accounts,
    publications: s.publications,
    storageBytes: s.storageBytes,
  };
  let bonus = hasBonus ? 10_000_000 : 0;
  if (
    rows.length !== items.length ||
    new Set(items.map((i) => i.workspaceId)).size !== items.length
  )
    throw new Error('incomplete_distribution');
  const byWorkspace = new Map(rows.map((row) => [row.workspaceId, row]));
  for (const item of items) {
    const row = byWorkspace.get(item.workspaceId);
    if (!row) throw new Error('invalid_workspace');
    const { used, reserved } = checkAllocation(
      row,
      item,
      !!previousPeriod,
      reductions,
    );
    for (const key of ['accounts', 'publications', 'storageBytes'] as const) {
      remaining[key] -= item[key];
      if (remaining[key] < 0) throw new Error('allocation_exceeded');
    }
    if (item.bonusMicros < row.bonusSpent + row.bonusReserved)
      throw new Error('committed_bonus');
    bonus -= item.bonusMicros;
    if (bonus < 0) throw new Error('bonus_exceeded');
    await tx
      .update(allocations)
      .set({
        ...item,
        used,
        reserved,
        ...(previousPeriod ? { xUsed: 0, xReserved: 0 } : {}),
        updatedAt: now,
        version: sql`version+1`,
      })
      .where(eq(allocations.id, row.id));
  }
  return { remaining, unallocatedBonusMicros: bonus };
}

async function reserveWelcome(tx: Tx, subscriptionId: string) {
  const [already] = await tx
    .select()
    .from(ledger)
    .where(
      and(
        eq(ledger.subscriptionId, subscriptionId),
        eq(ledger.operation, 'reserveWelcome'),
      ),
    );
  if (already) throw new Error('already_reserved');
  const [fund] = await tx
    .select({
      available:
        sql<number>`coalesce(sum(case when operation='fundWelcome' then amount_cents when operation='reserveWelcome' then -1000 else 0 end),0)`.mapWith(
          Number,
        ),
    })
    .from(ledger);
  if (!fund || fund.available < 1000) throw new Error('funding_required');
  return { reservedCents: 1000 };
}
async function apply(
  tx: Tx,
  input: Exclude<Input, { operation: 'fundWelcome' | 'setXBudget' }>,
  s: Subscription,
  now: Date,
) {
  if (input.operation === 'reserveWelcome') return reserveWelcome(tx, s.id);
  if (input.operation === 'topUp') {
    if (s.plan === 'Sandbox' || now >= s.end) throw new Error('inactive');
    const [row] = await tx
      .update(allocations)
      .set({
        purchasedMicros: sql`purchased_micros+${input.amountCents * 10000}`,
        updatedAt: now,
        version: sql`version+1`,
      })
      .where(
        and(
          eq(allocations.subscriptionId, s.id),
          eq(allocations.workspaceId, input.workspaceId),
        ),
      )
      .returning();
    if (!row) throw new Error('invalid_workspace');
    return { purchasedMicros: row.purchasedMicros };
  }
  if (input.operation === 'limitX') {
    const [row] = await tx
      .update(allocations)
      .set({
        xLimit: input.publications,
        updatedAt: now,
        version: sql`version+1`,
      })
      .where(
        and(
          eq(allocations.subscriptionId, s.id),
          eq(allocations.workspaceId, input.workspaceId),
        ),
      )
      .returning();
    if (!row) throw new Error('invalid_workspace');
    return { xLimit: row.xLimit };
  }
  if (input.operation === 'allocate') {
    const [grant] = await tx
      .select()
      .from(welcome)
      .where(eq(welcome.subscriptionId, s.id));
    const current = await rollForward(tx, s, now);
    return distribute(tx, current, input.distribution, undefined, !!grant, now);
  }
  return applyPayment(tx, s, input, now);
}
// La consola manda. El gasto anterior ya está descontado de su saldo.
async function setXBudget(
  tx: Tx,
  input: Extract<Input, { operation: 'setXBudget' }>,
  now: Date,
) {
  const balance = input.balanceCents * 10000;
  const ceiling = input.monthlyCeilingCents * 10000;
  const [row] = await tx
    .insert(providerBudgets)
    .values({ network: 'x', funded: balance, ceiling, month: now })
    .onConflictDoUpdate({
      target: providerBudgets.network,
      set: {
        funded: sql`${providerBudgets.spent}+${balance}`,
        ceiling,
        updatedAt: now,
        version: sql`${providerBudgets.version}+1`,
      },
    })
    .returning();
  return {
    balanceMicros: balance,
    monthlyCeilingMicros: ceiling,
    reservedMicros: row!.reserved,
  };
}
async function applyPayment(
  tx: Tx,
  s: Subscription,
  input: Payment,
  now: Date,
) {
  if (input.mode === 'activate') {
    const [hold] = await tx
      .select()
      .from(ledger)
      .where(
        and(
          eq(ledger.subscriptionId, s.id),
          eq(ledger.operation, 'reserveWelcome'),
        ),
      );
    if (!hold) throw new Error('funding_required');
  }
  const { price: due, ...period } = paidPeriod(s, input, now);
  if (due !== input.amountCents) throw new Error('amount_mismatch');
  const [updated] = await tx
    .update(subscriptions)
    .set({ ...period, updatedAt: now, version: sql`version+1` })
    .where(eq(subscriptions.id, s.id))
    .returning();
  const balances = await distribute(
    tx,
    updated!,
    input.distribution,
    input.mode === 'change' ? undefined : s,
    true,
    now,
  );
  return { ...period, ...balances };
}

export async function recordCommercial(
  database: DatabaseService,
  input: Input,
  at?: Date,
) {
  return database.db.transaction(async (tx) => {
    // El piloto verifica pagos manualmente. Serializa la referencia y el fondo global de bienvenida.
    await tx.execute(sql`select pg_advisory_xact_lock(201,1)`);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    const [previous] = await tx
      .select()
      .from(ledger)
      .where(eq(ledger.reference, input.reference));
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new Error('reference_conflict');
      return previous.snapshot;
    }
    if (input.operation === 'fundWelcome')
      return appendEntry(tx, input, at ?? (await clock(tx)), fingerprint, {
        fundedCents: input.amountCents,
      });
    if (input.operation === 'setXBudget') {
      const now = at ?? (await clock(tx));
      return appendEntry(
        tx,
        input,
        now,
        fingerprint,
        await setXBudget(tx, input, now),
      );
    }
    const [s] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, input.subscriptionId))
      .for('update');
    if (!s) throw new Error('invalid_subscription');
    const now = at ?? (await clock(tx));
    const result = await apply(tx, input, s, now);
    return appendEntry(tx, input, now, fingerprint, result);
  });
}

// Solo dentro de la transacción que activa una cuenta real. Las cuentas de demo no usan plazas.
export async function claimLiveSlot(tx: Tx, workspaceId: string) {
  const available = await lockCapacity(tx, workspaceId);
  if (!available?.freeAccounts) throw new Error('account_limit');
  await tx
    .update(allocations)
    .set({
      activeAccounts: sql`active_accounts+1`,
      updatedAt: sql`clock_timestamp()`,
      version: sql`version+1`,
    })
    .where(eq(allocations.workspaceId, workspaceId));
}

function validateCycle(s: Subscription, p: Payment, now: Date) {
  if (
    p.mode === 'activate'
      ? s.plan !== 'Sandbox'
      : s.plan === 'Sandbox' || now < s.end
  )
    throw new Error('invalid_cycle');
}

function checkAllocation(
  row: typeof allocations.$inferSelect,
  item: Capacity,
  reset: boolean,
  reductions: Pick<Capacity, 'accounts' | 'storageBytes'>,
) {
  const used = reset ? 0 : row.used,
    reserved = reset ? 0 : row.reserved;
  reductions.accounts -= Math.max(
    0,
    Math.min(row.accounts, row.activeAccounts) - item.accounts,
  );
  reductions.storageBytes -= Math.max(
    0,
    Math.min(row.storageBytes, row.occupiedBytes + row.reservedBytes) -
      item.storageBytes,
  );
  if (
    reductions.accounts < 0 ||
    reductions.storageBytes < 0 ||
    item.publications < used + reserved
  )
    throw new Error('committed_capacity');
  return { used, reserved };
}

async function appendEntry(
  tx: Tx,
  input: Input,
  now: Date,
  fingerprint: string,
  result: unknown,
) {
  const [entry] = await tx
    .insert(ledger)
    .values({
      reference: input.reference,
      fingerprint,
      operation: input.operation,
      createdAt: now,
      subscriptionId: 'subscriptionId' in input ? input.subscriptionId : null,
      workspaceId: 'workspaceId' in input ? input.workspaceId : null,
      amountCents: 'amountCents' in input ? input.amountCents : 0,
      snapshot: { input, result },
    })
    .returning({ snapshot: ledger.snapshot });
  if (input.operation === 'payment' && input.mode === 'activate')
    await tx.insert(welcome).values({
      subscriptionId: input.subscriptionId,
      paymentReference: input.reference,
      createdAt: now,
    });
  return entry!.snapshot;
}
