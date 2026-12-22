import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DatabaseService } from './database.service.js';
import type { Tx } from './access/directory.js';

const environment = z.enum(['test', 'live']);
type Environment = z.infer<typeof environment>;
export const incidentCommand = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('listIncidents'), environment }),
  z.strictObject({
    operation: z.literal('acknowledgeIncident'),
    environment,
    kind: z.enum(['early_dispatch', 'missed']),
    incidentId: z.uuid(),
  }),
]);
const incidents = (env: Environment) => sql`
 select id,workspace_id,publication_id,dispatch_started_at as occurred_at,'early_dispatch' as kind
 from publication_attempts where environment=${env} and dispatch_started_at<scheduled_for
 union all
 select id,workspace_id,publication_id,created_at,'missed' as kind
 from publication_events where environment=${env} and event_type='publication.missed'`;
const pending = (env: Environment) => sql`
 select i.* from (${incidents(env)}) i where not exists (
 select 1 from audit_events a where a.environment=${env} and a.channel='operator'
 and a.action in ('ack_early_dispatch','ack_missed') and a.action='ack_'||i.kind and a.resource_id=i.id)`;
export async function incidentCounts(tx: Tx, env: Environment) {
  const { rows } = await tx.execute<{ early: number; missed: number }>(sql`
 select count(*) filter(where kind='early_dispatch')::int early,count(*) filter(where kind='missed')::int missed
 from (${pending(env)}) i`);
  return rows[0]!;
}

export async function operateIncident(
  db: DatabaseService,
  input: z.infer<typeof incidentCommand>,
) {
  const env = input.environment;
  if (input.operation === 'listIncidents') {
    const { rows } = await db.db
      .execute(sql`select id as "incidentId",kind,publication_id as "publicationId",occurred_at as "occurredAt"
   from (${pending(env)}) i order by occurred_at,id limit 100`);
    return rows;
  }
  const { incidentId, kind } = input;
  return db.db.transaction(async (tx) => {
    await tx.execute(sql`insert into audit_events(workspace_id,environment,action,resource_id,channel)
    select workspace_id,${env},'ack_'||kind,id,'operator' from (${incidents(env)}) i
    where id=${incidentId} and kind=${kind}
    on conflict do nothing`);
    const { rows } =
      await tx.execute(sql`select id as "receiptId",created_at as "acknowledgedAt" from audit_events
    where environment=${env} and action=${'ack_' + kind} and channel='operator' and resource_id=${incidentId}`);
    if (!rows[0]) throw Error('incident_not_found');
    return rows[0];
  });
}
