import { publicationEvent } from './events.js';
import { and, eq, sql } from 'drizzle-orm';
import {
  publications,
  executionEvents,
  outbox,
  attempts,
} from '../../../modules/publishing/publishing.schema.js';
import type { Tx } from '../access/directory.js';
import { change, type Session } from './session.js';

export type Delivery = typeof publications.$inferSelect;
export type Attempt = typeof attempts.$inferSelect;
// En las consultas de conservación, p identifica la publicación. Archivar modifica updated_at.
export const terminalTime = sql`coalesce((p.snapshot->>'terminalAt')::timestamptz,
  (p.snapshot->>'publishedAt')::timestamptz,p.updated_at)`;
// Un reintento exitoso no resuelve por sí solo la generación anterior (alias a del destino p).
export const unresolved = sql`a.finished_at is null
  or (a.outcome='unknown' and not exists(select 1 from publication_events e where e.publication_id=p.id
   and e.submission_generation=a.submission_generation and e.event_type in ('publication.resolved','publication.late_evidence')))`;
export const scope = (p: Delivery) => ({
  workspaceId: p.workspaceId,
  brandId: p.brandId,
  environment: p.environment,
  publicationId: p.id,
});

// Una solicitud puede estar esperando la respuesta de la red.
export async function pendingErasure(
  tx: Tx,
  postId: string,
  targets: {
    accountId: string;
    image?: { mediaId: string };
    imageSource?: { mediaId: string };
  }[],
) {
  const accounts = targets.map((t) => t.accountId);
  const photos = targets.flatMap((t) =>
    [t.image, t.imageSource].flatMap((i) => (i ? [i.mediaId] : [])),
  );
  const matches =
    await tx.execute(sql`select 1 from erasures where status='waiting_outcome'
    and (scope='workspace' and resource_id=(select workspace_id from posts where id=${postId})
      or scope='post' and resource_id=${postId}
      or scope='account' and resource_id=any(${sql.param(accounts)}::uuid[])
      or scope='media' and resource_id=any(${sql.param(photos)}::uuid[])) limit 1`);
  return !!matches.rowCount;
}
export async function locked(
  tx: Tx,
  id: string,
  environment: Delivery['environment'],
  access: 'worker' | 'editorial' = 'worker',
) {
  const [row] = await tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.id, id),
        eq(publications.environment, environment),
        access === 'worker'
          ? sql`not exists(select 1 from restore_sessions where environment=${environment} and released_at is null)`
          : undefined,
      ),
    )
    .for('update');
  return row;
}
export async function history(tx: Tx, p: Delivery) {
  return tx
    .select()
    .from(attempts)
    .where(
      and(
        eq(attempts.publicationId, p.id),
        eq(attempts.generation, p.generation),
      ),
    )
    .orderBy(attempts.claimedAt);
}
export function attribution(code: string | null | undefined) {
  switch (code) {
    case 'account_not_active':
    case 'account_reconnect_required':
    case 'reconnect_required':
    case 'media_reconnect_required':
      return 'account';
    case 'rejected_before_creation':
    case 'provider_rate_limited':
    case 'provider_rejected':
      return 'provider';
    default:
      return 'platform';
  }
}
export async function transition(
  tx: Tx,
  p: Delivery,
  now: Date,
  fields: Partial<typeof publications.$inferInsert>,
) {
  const [updated] = await tx
    .update(publications)
    .set({
      ...change(now),
      ...fields,
      ...(fields.status &&
      ['published', 'failed', 'unknown', 'missed'].includes(fields.status) &&
      !p.firstOutcomeAt
        ? { firstOutcomeAt: now }
        : {}),
      ...(fields.status
        ? {
            errorAttribution:
              fields.status === 'failed' || fields.status === 'missed'
                ? (fields.errorAttribution ?? attribution(fields.errorCode))
                : null,
          }
        : {}),
    })
    .where(and(eq(publications.id, p.id), eq(publications.version, p.version)))
    .returning();
  if (!updated) throw new Error('Publication version conflict');
  return updated;
}
export async function record(
  tx: Tx,
  p: Delivery,
  type: string,
  details: Record<string, unknown> = {},
  attempt?: Attempt,
  s?: Session,
) {
  await publicationEvent(tx, p, type, details, s);
  await tx.insert(executionEvents).values({
    ...scope(p),
    generation: attempt?.generation ?? p.generation,
    attemptId: attempt?.id,
    eventType: 'publication.' + type,
    channel: s?.channel ?? 'system',
    apiKeyId: s?.data.actor.apiKeyId,
    details: {
      version: p.version,
      duplicateRiskAcknowledged: p.duplicateRiskAcknowledged,
      ...details,
    },
  });
}
export async function wake(tx: Tx, p: Delivery, at: Date) {
  await tx
    .insert(outbox)
    .values({
      ...scope(p),
      version: p.version,
      availableAt: at,
      eventType: 'publication.' + p.status,
    })
    .onConflictDoNothing();
}
export async function invalidateChanges(tx: Tx, id: string, except?: string) {
  await tx.execute(sql`with changed as (
 update approval_requests set status='invalidated',updated_at=clock_timestamp(),version=version+1
 where id in (select id from approval_requests where publication_id=${id} and status='pending' and id is distinct from ${except ?? null}::uuid for update skip locked)
 returning *)
 insert into approval_decisions(workspace_id,environment,brand_id,approval_id,status,intent_hash,reason)
 select workspace_id,environment,brand_id,id,status,intent_hash,'publication_changed' from changed`);
}
