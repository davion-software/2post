import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  attempts,
  publications,
  recoveries,
} from '../../../modules/publishing/publishing.schema.js';
import { clock, type Tx } from '../access/directory.js';
import type { DatabaseService } from '../database.service.js';
import {
  invalidateChanges,
  record,
  transition,
  type Delivery,
} from './delivery.js';
import { change } from './session.js';

const session = { id: z.uuid(), environment: z.enum(['test', 'live']) };
export const restoreCommand = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('prepareRestore'),
    ...session,
    recoveryPoint: z.iso.datetime(),
    stoppedAt: z.iso.datetime(),
  }),
  z.strictObject({
    operation: z.literal('releaseRestore'),
    ...session,
    reviewId: z.uuid(),
  }),
]);
type Command = z.infer<typeof restoreCommand>;
type Restore = typeof recoveries.$inferSelect;
async function quarantine(tx: Tx, p: Delivery, now: Date, id: string) {
  const [active] = await tx
    .update(attempts)
    .set({
      ...change(now),
      finishedAt: now,
      outcome: 'unknown',
      errorCode: 'restore_uncertain',
    })
    .where(and(eq(attempts.publicationId, p.id), isNull(attempts.finishedAt)))
    .returning();
  const row = await transition(tx, p, now, {
    status: 'unknown',
    nextAttemptAt: null,
    executionPhase: null,
    errorCode: 'restore_uncertain',
  });
  await invalidateChanges(tx, p.id);
  await record(tx, row, 'unknown', { restoreId: id }, active);
}
async function prepare(
  tx: Tx,
  cmd: Extract<Command, { operation: 'prepareRestore' }>,
  existing?: Restore,
) {
  const { id, environment } = cmd;
  const recoveryPoint = new Date(cmd.recoveryPoint);
  const stoppedAt = new Date(cmd.stoppedAt);
  if (existing) {
    if (
      +existing.stoppedAt !== +stoppedAt ||
      +existing.recoveryPoint !== +recoveryPoint
    )
      throw Error('restore_conflict');
    return existing;
  }
  const now = await clock(tx);
  if (stoppedAt > now || recoveryPoint > stoppedAt)
    throw Error('invalid_restore_window');
  const rows = await tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.environment, environment),
        sql`(status in ('queued','publishing','retry_scheduled') or (status='scheduled' and scheduled_at<=${stoppedAt}))`,
      ),
    )
    .orderBy(publications.id)
    .for('update');
  const [created] = await tx
    .insert(recoveries)
    .values({
      id,
      environment,
      stoppedAt,
      recoveryPoint,
      quarantined: rows.length,
    })
    .returning();
  for (const row of rows) await quarantine(tx, row, now, id);
  return created!;
}
async function release(
  tx: Tx,
  cmd: Extract<Command, { operation: 'releaseRestore' }>,
  existing?: Restore,
) {
  if (!existing) throw Error('restore_not_found');
  if (existing.releasedAt) {
    if (existing.reviewId !== cmd.reviewId) throw Error('restore_conflict');
    return existing;
  }
  const pending = await tx
    .select({ id: publications.id })
    .from(publications)
    .where(
      and(
        eq(publications.environment, cmd.environment),
        eq(publications.status, 'unknown'),
      ),
    )
    .limit(1);
  if (pending.length) throw Error('restore_unresolved');
  // Un espacio abarca ambos entornos. Los recursos individuales solo bloquean el suyo.
  const erasing =
    await tx.execute(sql`select 1 from erasures e where e.status='waiting_outcome'
    and (e.scope='workspace'
      or e.scope='post' and exists(select 1 from posts where id=e.resource_id and environment=${cmd.environment})
      or e.scope='account' and exists(select 1 from social_accounts where id=e.resource_id and environment=${cmd.environment})
      or e.scope='media' and exists(select 1 from media_assets where id=e.resource_id and environment=${cmd.environment})) limit 1`);
  if (erasing.rowCount) throw Error('restore_unresolved');
  const now = await clock(tx);
  const [row] = await tx
    .update(recoveries)
    .set({ ...change(now), releasedAt: now, reviewId: cmd.reviewId })
    .where(eq(recoveries.id, cmd.id))
    .returning();
  return row!;
}
export function operateRestore(database: DatabaseService, cmd: Command) {
  return database.db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${'restore:' + cmd.environment},8))`,
    );
    const [existing] = await tx
      .select()
      .from(recoveries)
      .where(eq(recoveries.id, cmd.id))
      .for('update');
    if (existing && existing.environment !== cmd.environment)
      throw Error('restore_conflict');
    return cmd.operation === 'prepareRestore'
      ? prepare(tx, cmd, existing)
      : release(tx, cmd, existing);
  });
}
