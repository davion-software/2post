import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './access/directory.js';
import type { DatabaseService } from './database.service.js';
import { archivePostContent } from './publishing/erasure.js';
import { terminalTime, unresolved } from './publishing/delivery.js';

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
const archiveBatch = 10;
const archivable = sql`d.archive_after_90_days and d.deleted_at is null
 and exists(select 1 from brands b where b.id=d.brand_id and b.status='active')
 and not exists(select 1 from restore_sessions where environment=d.environment and released_at is null)
 and not exists(select 1 from brand_transfers t where t.brand_id=d.brand_id and t.status in ('proposed','accepted','staged'))
 and not exists(select 1 from approval_requests r where r.post_id=d.id and r.status='pending')
 and exists(select 1 from publications p where p.post_id=d.id)
 and not exists(select 1 from publications p where p.post_id=d.id and
   (p.status not in ('published','failed','missed','cancelled')
    or ${terminalTime}>statement_timestamp()-interval '2160 hours'
    or exists(select 1 from publication_attempts a where a.publication_id=p.id and (${unresolved}))))`;

async function purgePostContent(tx: Tx) {
  // Comparte el bloqueo editorial con PATCH, los envíos y las transferencias.
  const { rows } = await tx.execute<{ id: string; workspace: string }>(sql`
    select d.id,d.workspace_id as workspace from posts d join workspaces w on w.id=d.workspace_id
    where w.status='active' and ${archivable} order by d.workspace_id,d.id
    limit ${archiveBatch} for no key update of w,d skip locked`);
  let archived = 0;
  for (const row of rows) {
    // Otra transacción pudo confirmar cambios entre la lectura inicial y el bloqueo.
    await tx.execute(
      sql`select id from publications where post_id=${row.id} order by id for update`,
    );
    const current = await tx.execute(
      sql`select 1 from posts d where d.id=${row.id} and ${archivable}`,
    );
    if (!current.rowCount) continue;
    await archivePostContent(tx, row.workspace, row.id);
    archived++;
  }
  return archived;
}

// Conserva la prueba de todo resultado incierto y los incidentes que nadie ha confirmado.
async function purgeHistory(tx: Tx) {
  const { rows } = await tx.execute<{ id: string }>(sql`
 select p.id from publications p where p.status in ('published','failed','missed','cancelled')
 and ${older(terminalTime, 180)}
 and p.id in (select publication_id from publication_events where ${older(sql`created_at`, 180)})
 and not exists(select 1 from publication_events e where e.publication_id=p.id and not ${older(sql`e.created_at`, 180)})
 and not exists(select 1 from publication_attempts a where a.publication_id=p.id and (${unresolved}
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
  step('postContent', purgePostContent, archiveBatch),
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
