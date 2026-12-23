import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './access/directory.js';
import type { DatabaseService } from './database.service.js';

const batch = 500;
const maxBatches = 20;
const older = (column: SQL, days: number) =>
  sql`${column}<clock_timestamp()-${days}*interval '1 day'`;

async function removed(tx: Tx, query: SQL) {
  return (await tx.execute(query)).rowCount ?? 0;
}
function expired(table: SQL, key: SQL, condition: SQL) {
  return (tx: Tx) =>
    removed(
      tx,
      sql`delete from ${table} where ${key} in (
 select ${key} from ${table} where ${condition} limit ${batch} for update skip locked)`,
    );
}
async function purgeDeliveries(tx: Tx) {
  const { rows } = await tx.execute<{ id: string }>(sql`
 select id from webhook_deliveries where status in ('delivered','dead','cancelled')
 and ${older(sql`created_at`, 180)} and ${older(sql`updated_at`, 180)}
 order by created_at limit ${batch} for update skip locked`);
  if (!rows.length) return 0;
  const ids = sql`(${sql.join(
    rows.map((row) => sql`${row.id}::uuid`),
    sql`,`,
  )})`;
  await tx.execute(
    sql`delete from webhook_delivery_attempts where delivery_id in ${ids}`,
  );
  return removed(tx, sql`delete from webhook_deliveries where id in ${ids}`);
}
// Conserva la prueba de todo resultado incierto y los incidentes que nadie ha confirmado.
async function purgeHistory(tx: Tx) {
  const { rows } = await tx.execute<{ id: string }>(sql`
 select p.id from publications p where p.status in ('published','failed','missed','cancelled')
 and ${older(sql`p.updated_at`, 180)}
 and p.id in (select publication_id from publication_events where ${older(sql`created_at`, 180)})
 and not exists(select 1 from publication_events e where e.publication_id=p.id and not ${older(sql`e.created_at`, 180)})
 and not exists(select 1 from publication_attempts a where a.publication_id=p.id and (a.finished_at is null
  or (a.outcome='unknown' and not exists(select 1 from publication_events e where e.publication_id=p.id
   and e.submission_generation=a.submission_generation and e.event_type in ('publication.resolved','publication.late_evidence')))
  or (a.dispatch_started_at<a.scheduled_for and not exists(select 1 from audit_events ack where ack.environment=a.environment
   and ack.channel='operator' and ack.action='ack_early_dispatch' and ack.resource_id=a.id))))
 and not exists(select 1 from publication_events e where e.publication_id=p.id and e.event_type='publication.missed'
  and not exists(select 1 from audit_events ack where ack.environment=e.environment and ack.channel='operator'
   and ack.action='ack_missed' and ack.resource_id=e.id))
 limit 100 for update of p skip locked`);
  if (!rows.length) return 0;
  const ids = sql`(${sql.join(
    rows.map((row) => sql`${row.id}::uuid`),
    sql`,`,
  )})`;
  await tx.execute(
    sql`delete from publication_events where publication_id in ${ids}`,
  );
  await tx.execute(
    sql`delete from publication_attempts where publication_id in ${ids}`,
  );
  await tx.execute(sql`delete from outbox where publication_id in ${ids}`);
  return rows.length;
}

type Step = { name: string; size: number; run: (tx: Tx) => Promise<number> };
const step = (name: string, run: Step['run'], size = batch): Step => ({
  name,
  size,
  run,
});
const id = sql`id`;
// Las entregas van antes que sus eventos porque los referencian.
const steps: Step[] = [
  step(
    'idempotency',
    expired(sql`idempotency_records`, id, older(sql`expires_at`, 0)),
  ),
  step(
    'reviewChallenges',
    expired(sql`review_challenges`, id, older(sql`expires_at`, 0)),
  ),
  step(
    'rateLimits',
    expired(sql`rate_limit_buckets`, sql`bucket`, older(sql`window_start`, 1)),
  ),
  step(
    'connectSessions',
    expired(
      sql`connect_sessions`,
      id,
      sql`status in ('completed','failed','expired') and ${older(sql`expires_at`, 180)}`,
    ),
  ),
  step('webhookDeliveries', purgeDeliveries),
  step(
    'feedEvents',
    expired(
      sql`public_events`,
      id,
      sql`${older(sql`created_at`, 30)} and not exists(select 1 from webhook_deliveries d where d.event_id=public_events.id)`,
    ),
  ),
  step('publicationHistory', purgeHistory, 100),
];

// Lotes breves para no retener bloqueos. Un fallo en una clase no detiene las demás.
export async function purgeExpired(
  database: DatabaseService,
  reportError: (error: unknown) => void,
  stop?: AbortSignal,
) {
  const deleted: Record<string, number> = {};
  for (const { name, size, run } of steps) {
    try {
      for (let i = 0; i < maxBatches && !stop?.aborted; i++) {
        const count = await database.db.transaction(run);
        if (count) deleted[name] = (deleted[name] ?? 0) + count;
        if (count < size) break;
      }
    } catch (error) {
      reportError(error);
    }
  }
  return deleted;
}
