import { eq, inArray, sql } from 'drizzle-orm';
import { cycle } from '../../modules/billing/billing.contracts.js';
import {
  allocations,
  subscriptions,
} from '../../modules/billing/billing.schema.js';
import type { Tx } from './access/directory.js';

type Subscription = typeof subscriptions.$inferSelect;
export function currentPeriod(s: Subscription, now: Date) {
  return s.plan === 'Sandbox' && now >= s.end
    ? cycle(s.anchor, now)
    : { start: s.start, end: s.end };
}

export async function rollForward(tx: Tx, s: Subscription, now: Date) {
  const period = currentPeriod(s, now);
  if (+period.start === +s.start) return s;
  const change = { updatedAt: now, version: sql`version+1` };
  await tx
    .update(subscriptions)
    .set({ ...period, ...change })
    .where(eq(subscriptions.id, s.id));
  await tx
    .update(allocations)
    .set({ used: 0, reserved: 0, xUsed: 0, xReserved: 0, ...change })
    .where(eq(allocations.subscriptionId, s.id));
  return { ...s, ...period };
}

export async function lockSubscription(tx: Tx, workspaceId: string) {
  const [row] = await tx
    .select({ subscription: subscriptions })
    .from(subscriptions)
    .innerJoin(allocations, eq(allocations.subscriptionId, subscriptions.id))
    .where(eq(allocations.workspaceId, workspaceId))
    .for('update', { of: subscriptions });
  return row?.subscription;
}

export function capacityFor(tx: Tx, ids: string[]) {
  const visible = inArray(allocations.workspaceId, ids);
  const selected = tx
    .select({ id: allocations.subscriptionId })
    .from(allocations)
    .where(visible);
  const totals = tx
    .select({
      id: allocations.subscriptionId,
      full: sql<boolean>`bool_and(${visible})`.as('full_access'),
      accounts: sql<number>`sum(${allocations.accounts})`
        .mapWith(Number)
        .as('assigned_accounts'),
      publications: sql<number>`sum(${allocations.publications})`
        .mapWith(Number)
        .as('assigned_publications'),
      storageBytes: sql<number>`sum(${allocations.storageBytes})`
        .mapWith(Number)
        .as('assigned_bytes'),
      active: sql<number>`sum(${allocations.activeAccounts})`.as(
        'active_total',
      ),
      bytes:
        sql<number>`sum(${allocations.occupiedBytes}+${allocations.reservedBytes})`.as(
          'bytes_total',
        ),
    })
    .from(allocations)
    .where(inArray(allocations.subscriptionId, selected))
    .groupBy(allocations.subscriptionId)
    .as('totals');
  return tx
    .select({
      a: allocations,
      s: subscriptions,
      full: totals.full,
      assigned: {
        accounts: totals.accounts,
        publications: totals.publications,
        storageBytes: totals.storageBytes,
      },
      freeAccounts:
        sql<number>`greatest(0,least(${allocations.accounts}-${allocations.activeAccounts},
     ${subscriptions.accounts}-${totals.active}))`.mapWith(Number),
      freeBytes:
        sql<number>`greatest(0,least(${allocations.storageBytes}-${allocations.occupiedBytes}-${allocations.reservedBytes},
     ${subscriptions.storageBytes}-${totals.bytes}))`.mapWith(Number),
      active: sql<boolean>`${subscriptions.plan}='Sandbox' or (${subscriptions.start}<=statement_timestamp() and statement_timestamp()<${subscriptions.end})`,
    })
    .from(allocations)
    .innerJoin(subscriptions, eq(allocations.subscriptionId, subscriptions.id))
    .innerJoin(totals, eq(totals.id, subscriptions.id))
    .where(visible);
}

export async function lockCapacity(tx: Tx, workspaceId: string) {
  if (!(await lockSubscription(tx, workspaceId))) return;
  const [row] = await capacityFor(tx, [workspaceId]).for('update', {
    of: allocations,
  });
  if (row?.active)
    return { freeAccounts: row.freeAccounts, freeBytes: row.freeBytes };
}
