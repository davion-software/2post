import { eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  erasures,
  hooks,
  publications,
} from '../../../modules/publishing/publishing.schema.js';
import { fail } from '../../../modules/publishing/publishing.contracts.js';
import { clock, type Tx } from '../access/directory.js';
import { lockSubscription } from '../capacity.js';
import type { DatabaseService } from '../database.service.js';
import { record, transition } from './delivery.js';
import { hash } from './session.js';
import { settle } from './usage.js';
import { revokeHook } from './webhooks.js';

const target = {
  scope: z.enum(['workspace', 'post', 'media', 'account']),
  id: z.uuid().toLowerCase(),
};
export const erasureCommand = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('planErasure'), ...target }),
  z.strictObject({
    operation: z.literal('erase'),
    ...target,
    confirmation: z.string().regex(/^[a-f0-9]{64}$/),
    reference: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    // El titular acepta perder la prueba de los envíos sin resultado confirmado.
    acceptUnknown: z.boolean().default(false),
  }),
]);
type Command = z.output<typeof erasureCommand>;
type Scope = Command['scope'];
const tables = {
  workspace: sql`workspaces`,
  post: sql`posts`,
  media: sql`media_assets`,
  account: sql`social_accounts`,
};
// Filas afectadas por tabla. Las variantes se borran con su imagen de partida, y al revés no.
function selection(scope: Scope, id: string) {
  const media =
    scope === 'workspace'
      ? sql`workspace_id=${id}`
      : scope === 'media'
        ? sql`(id=${id} or source_media_id=${id})`
        : sql`false`;
  // Un envío editado puede tener revisiones con otra foto. Solo se cancela si la usa ahora.
  const used = sql`select id::text from media_assets where ${media}`;
  const usedInReview = sql`select approval_id from media_uses where media_id in (select id from media_assets where ${media})`;
  const byScope: Record<Scope, { sent: SQL; reviews: SQL }> = {
    workspace: {
      sent: sql`workspace_id=${id}`,
      reviews: sql`workspace_id=${id}`,
    },
    post: { sent: sql`post_id=${id}`, reviews: sql`post_id=${id}` },
    account: {
      sent: sql`social_account_id=${id}`,
      reviews: sql`id in (select approval_id from approval_targets where social_account_id=${id})`,
    },
    media: {
      sent: sql`snapshot #>> '{image,mediaId}' in (${used})`,
      reviews: sql`id in (${usedInReview})`,
    },
  };
  return { media, ...byScope[scope] };
}
const cancellable = sql`(status in ('scheduled','queued','retry_scheduled') or (status='publishing' and execution_phase='preparing'))`;
async function inspect(tx: Tx, scope: Scope, id: string) {
  const { sent, reviews, media } = selection(scope, id);
  const all = scope === 'workspace';
  const count = (table: SQL, where: SQL) =>
    sql`(select count(*)::int from ${table} where ${where})`;
  const mine = sql`workspace_id=${id}`;
  const affectedDrafts = sql`id in (select post_id from media_uses where media_id in (select id from media_assets where ${media}))`;
  const only = (condition: boolean, value: SQL) => (condition ? value : sql`0`);
  const { rows } = await tx.execute<Record<string, number>>(sql`select
 (select version::float8 from ${tables[scope]} where id=${id}) revision,
 ${only(all, count(sql`brands`, mine))} brands,
 ${only(scope !== 'account', count(sql`posts`, all ? mine : scope === 'media' ? affectedDrafts : sql`id=${id}`))} posts,
 ${count(sql`publications`, sent)} publications,
 ${count(sql`publications`, sql`${sent} and ${cancellable}`)} "toCancel",
 ${count(sql`publications`, sql`${sent} and status='publishing' and execution_phase is distinct from 'preparing'`)} "inProgress",
 ${count(sql`publications`, sql`${sent} and status='unknown'`)} "withoutOutcome",
 ${count(sql`publications`, sql`${sent} and status='published'`)} "stillOnNetworks",
 ${count(sql`approval_requests`, reviews)} approvals,
 ${count(sql`media_assets`, sql`${media} and status<>'deleted'`)} images,
 (select coalesce(sum(bytes),0)::float8 from media_assets where ${media} and status<>'deleted') "imageBytes",
 ${only(all || scope === 'account', count(sql`social_accounts`, all ? mine : sql`id=${id}`))} accounts,
 ${only(all, count(sql`agents`, sql`home_workspace_id=${id}`))} agents,
 ${only(all, count(sql`api_keys`, sql`${mine} and revoked_at is null`))} "activeKeys",
 ${only(all, count(sql`webhook_endpoints`, sql`${mine} and status<>'revoked'`))} webhooks`);
  return rows[0]!;
}
async function find(tx: Tx, scope: Scope, id: string) {
  const owner = scope === 'workspace' ? sql`id` : sql`workspace_id`;
  const env = scope === 'workspace' ? sql`'both'` : sql`environment`;
  const { rows } = await tx.execute<{
    workspaceId: string;
    environment: string;
  }>(
    sql`select ${owner} "workspaceId",${env} environment from ${tables[scope]} where id=${id}`,
  );
  return rows[0] ?? fail('erasure_not_found', 404);
}
async function stopWork(
  tx: Tx,
  scope: Scope,
  id: string,
  now: Date,
  acceptUnknown: boolean,
) {
  const { sent, reviews } = selection(scope, id);
  await tx.execute(sql`with invalidated as (update approval_requests set status='invalidated',updated_at=clock_timestamp(),version=version+1 where ${reviews} and status='pending' returning *)
 insert into approval_decisions(workspace_id,environment,brand_id,approval_id,status,intent_hash,reason)
 select workspace_id,environment,brand_id,id,status,intent_hash,'data_erased' from invalidated`);
  const rows = await tx
    .select()
    .from(publications)
    .where(
      sql`${sent} and (${cancellable} or status in ('publishing','unknown'))`,
    )
    .orderBy(publications.id)
    .for('update');
  if (rows.some((p) => p.status === 'unknown') && !acceptUnknown)
    fail('erasure_unresolved', 409);
  for (const p of rows) {
    if (p.status === 'publishing') {
      if (p.executionPhase !== 'preparing') continue;
      await tx.execute(sql`update publication_attempts set finished_at=${now},outcome='abandoned',${touched}
        where publication_id=${p.id} and dispatch_started_at is null and finished_at is null`);
    }
    const unknown = p.status === 'unknown';
    const status = unknown ? 'failed' : 'cancelled';
    const row = await transition(tx, p, now, {
      status,
      nextAttemptAt: null,
      executionPhase: null,
      ...(unknown
        ? { errorCode: 'evidence_erased', errorAttribution: 'account' }
        : { cancelReason: 'data_erased' }),
    });
    await settle(tx, p, status, unknown || p.status === 'retry_scheduled');
    await record(tx, row, status, { reason: 'data_erased' });
  }
  return rows.some(
    (p) => p.status === 'publishing' && p.executionPhase !== 'preparing',
  );
}
const touched = sql`updated_at=clock_timestamp(),version=version+1`;
// Conserva cuenta, red, horas y decisión. Quita texto, imágenes y nombres.
// El archivo permite guardar evidencia tardía. Un borrado expreso anterior sigue prevaleciendo.
const blank = (mode: 'request' | 'retention') => (snapshot: SQL) =>
  sql`(${snapshot}-'image'-'imageSource')||'{"content":{"text":"","media":[]},"warnings":[],"accountName":""}'::jsonb
  || ${mode === 'request' ? sql`'{"erased":true}'::jsonb` : sql`'{"contentArchived":true}'::jsonb`}`;
const anonymous = (snapshot: SQL) =>
  sql`${snapshot}||'{"accountName":"","erased":true}'::jsonb`;
// Una imagen puede aparecer en el borrador, sus excepciones y revisiones antiguas.
function stripPhoto(value: SQL, ids: SQL) {
  return sql`case when ${value} #>> '{media,0,mediaId}' in (${ids})
    then jsonb_set(${value},'{media}','[]') else ${value} end`;
}
async function erasePhotoReferences(tx: Tx, id: string) {
  const { media } = selection('media', id);
  const ids = sql`select id::text from media_assets where ${media}`;
  const drafts = sql`select post_id from media_uses where media_id::text in (${ids})`;
  await tx.execute(sql`update posts set content=${stripPhoto(sql`content`, ids)},
    overrides=coalesce((select jsonb_object_agg(key,${stripPhoto(sql`value`, ids)}) from jsonb_each(overrides)),'{}'),${touched}
    where id in (${drafts})`);
  await tx.execute(
    sql`update post_targets set content=${stripPhoto(sql`content`, ids)} where post_id in (${drafts})`,
  );
  await tx.execute(
    sql`delete from media_uses where post_id is not null and media_id::text in (${ids})`,
  );
}
async function eraseSent(
  tx: Tx,
  scope: Scope,
  id: string,
  mode: 'request' | 'retention' = 'request',
) {
  const { sent, reviews, media } = selection(scope, id);
  const photo = (
    value: SQL,
  ) => sql`case when ${value} #>> '{image,mediaId}' in (select id::text from media_assets where ${media})
    then jsonb_set((${value}-'image'-'imageSource'-'approvalReason'),'{content,media}','[]')||'{"erased":true,"warnings":[]}'::jsonb else ${value} end`;
  const clear =
    scope === 'account' ? anonymous : scope === 'media' ? photo : blank(mode);
  const chosen = sql`select id from publications where ${sent}`;
  await tx.execute(
    sql`update publication_revisions set content_hash=repeat('0',64),snapshot=${clear(sql`snapshot`)} where ${scope === 'media' ? sent : sql`publication_id in (${chosen})`}`,
  );
  const eraseOutcome = scope !== 'media' && mode === 'request';
  if (eraseOutcome) {
    await tx.execute(
      sql`update publication_attempts set external_id=null,processing_reference=null,${touched} where publication_id in (${chosen})`,
    );
    await tx.execute(
      sql`update publication_events set details=details-'reason'-'evidence'-'externalId'-'externalUrl' where publication_id in (${chosen})`,
    );
  }
  // El mantenimiento cambia updated_at, pero no reinicia los plazos de imagen e historial.
  const terminal = sql`case when status in ('published','failed','missed','cancelled')
    then jsonb_build_object('terminalAt',coalesce(snapshot->'terminalAt',snapshot->'publishedAt',to_jsonb(updated_at)))
    else '{}'::jsonb end`;
  await tx.execute(
    sql`update publications set content_hash=repeat('0',64),snapshot=${clear(sql`snapshot`)} || ${terminal} || case when status='published' then jsonb_build_object('publishedAt',coalesce(snapshot->'publishedAt',to_jsonb(updated_at))) else '{}'::jsonb end,
    ${eraseOutcome ? sql`external_id=null,external_url=null,` : sql``}${touched} where ${sent}`,
  );
  await clearReviews(tx, reviews, clear, scope === 'account' ? id : undefined);
}
async function clearReviews(
  tx: Tx,
  reviews: SQL,
  clear: (value: SQL) => SQL,
  accountId?: string,
) {
  const mine = accountId ? sql`t->>'accountId'=${accountId}::text` : sql`true`;
  await tx.execute(
    sql`update approval_targets set snapshot=${clear(sql`snapshot`)} where approval_id in (select id from approval_requests where ${reviews}) ${accountId ? sql`and social_account_id=${accountId}` : sql``}`,
  );
  // El plan y el cambio solicitado pueden repetir el texto. Solo se conservan las cuentas.
  const intent = sql`jsonb_set(intent,'{targets}',(select jsonb_agg(case when ${mine} then ${clear(sql`t`)} else t end) from jsonb_array_elements(intent->'targets') t))`;
  const plan = sql`(select jsonb_build_object('targets',jsonb_agg(jsonb_build_object('accountId',t->'accountId'))) from jsonb_array_elements(intent->'targets') t)`;
  const reduced = sql`jsonb_set(${intent},'{plan}',${plan})||case when intent ? 'mutation' then jsonb_build_object('mutation',(intent->'mutation')||'{"body":{}}'::jsonb) else '{}'::jsonb end`;
  await tx.execute(
    sql`update approval_requests set intent_hash=repeat('0',64),intent=${accountId ? intent : reduced},${touched} where ${reviews}`,
  );
  await tx.execute(
    sql`update approval_decisions set intent_hash=repeat('0',64), reason=case when reason is not null then 'data_erased' end where approval_id in (select id from approval_requests where ${reviews})`,
  );
}
async function clearPost(tx: Tx, id: string) {
  await tx.execute(sql`delete from post_targets where post_id=${id}`);
  await tx.execute(sql`delete from media_uses where post_id=${id}`);
  await tx.execute(
    sql`update posts set content='{}',overrides='{}',deleted_at=coalesce(deleted_at,clock_timestamp()),${touched} where id=${id}`,
  );
}
export async function archivePostContent(
  tx: Tx,
  workspaceId: string,
  id: string,
) {
  await eraseSent(tx, 'post', id, 'retention');
  // Al perder el uso editorial, una imagen temporal conserva sus siete días de gracia.
  await tx.execute(sql`update media_assets set expires_at=greatest(expires_at,clock_timestamp()+interval '7 days'),${touched}
    where status='ready' and saved_at is null and id in (select media_id from media_uses where post_id=${id})`);
  await clearPost(tx, id);
  await eraseReceipts(tx, workspaceId, 'post', id);
}
async function eraseImages(tx: Tx, scope: Scope, id: string) {
  const { media } = selection(scope, id);
  await tx.execute(sql`with freed as (
 select workspace_id,sum(bytes) filter(where status='ready') occupied,sum(bytes) filter(where status='reserved') reserved
 from media_assets where ${media} and environment='live' and status<>'deleted' group by workspace_id)
 update subscription_allocations a set occupied_bytes=occupied_bytes-coalesce(f.occupied,0),reserved_bytes=reserved_bytes-coalesce(f.reserved,0),updated_at=clock_timestamp(),version=a.version+1
 from freed f where a.workspace_id=f.workspace_id`);
  await tx.execute(
    sql`update media_assets set status='deleted',sha256=repeat('0',64),payload=null,alt_text=null,source_host=null,source_sha256=null,saved_at=null,name=null,tags='{}',reduced_payload=null,reduced_bytes=null,reduced_width=null,reduced_height=null,reduced_sha256=null,${touched} where ${media}`,
  );
}
async function eraseAccounts(tx: Tx, where: SQL, workspaceId: string) {
  const accounts = sql`select id from social_accounts where ${where}`;
  await tx.execute(
    sql`delete from social_credentials where social_account_id in (${accounts})`,
  );
  await tx.execute(
    sql`delete from connect_sessions where social_account_id in (${accounts}) or requested_id in (${accounts})`,
  );
  await tx.execute(sql`update subscription_allocations set active_accounts=active_accounts-(select count(*) from social_accounts where ${where} and active and environment='live'),updated_at=clock_timestamp(),version=version+1
 where workspace_id=${workspaceId} and exists(select 1 from social_accounts where ${where} and active and environment='live')`);
  // La identidad externa es obligatoria en live. El valor nuevo no permite reconocerla.
  await tx.execute(
    sql`update social_accounts set name='Cuenta borrada',external_account_id=case when external_account_id is null then null else 'erased:'||id end,active=false,is_default=false,disconnected_at=coalesce(disconnected_at,clock_timestamp()),${touched} where ${where}`,
  );
}
async function eraseReceipts(
  tx: Tx,
  workspaceId: string,
  scope: Scope,
  id: string,
) {
  // Inutiliza la huella y la respuesta sin liberar la clave hasta que venza el recibo.
  const { media } = selection(scope, id);
  // Un UUID escrito en el texto de otro post no convierte ese post en una referencia.
  const refs = sql`select ${id}::text as ref union select id::text from media_assets where ${media}`;
  const field =
    scope === 'account'
      ? 'accountId'
      : scope === 'media'
        ? 'mediaId'
        : 'postId';
  const affected = (value: SQL) => sql`exists(select 1 from (${refs}) r where
    ${value}->>'id'=r.ref or jsonb_path_exists(${value},${'$.**.' + field + ' ? (@ == $ref)'}::jsonpath,jsonb_build_object('ref',r.ref)))`;
  await tx.execute(
    sql`update brand_history set data='{}',${touched} where workspace_id=${workspaceId} and ${affected(sql`data`)}`,
  );
  await tx.execute(
    sql`update idempotency_records set response_json='{}',request_fingerprint=repeat('0',64),${touched}
        where workspace_id=${workspaceId} and ${affected(sql`response_json`)}`,
  );
}
// Corta el acceso sin tocar los datos que necesita un envío en curso.
async function closeAccess(tx: Tx, id: string, now: Date) {
  const endpoints = await tx
    .select({ id: hooks.id })
    .from(hooks)
    .where(eq(hooks.workspaceId, id));
  for (const h of endpoints) await revokeHook(tx, h.id, now);
  await tx.execute(
    sql`update api_keys set revoked_at=coalesce(revoked_at,clock_timestamp()),${touched} where workspace_id=${id}`,
  );
  await tx.execute(
    sql`update agents set status='disabled',${touched} where home_workspace_id=${id}`,
  );
  await tx.execute(
    sql`update access_grants set revoked_at=clock_timestamp(),${touched} where revoked_at is null and (workspace_id=${id} or agency_workspace_id=${id} or agent_id in (select id from agents where home_workspace_id=${id}))`,
  );
  await tx.execute(
    sql`update brand_reviewers set revoked_at=coalesce(revoked_at,clock_timestamp()),enrollment_digest=null,credential_id=null,public_key=null,${touched} where workspace_id=${id}`,
  );
}
async function eraseWorkspace(tx: Tx, id: string) {
  const mine = sql`workspace_id=${id}`;
  for (const statement of [
    sql`delete from webhook_delivery_attempts where delivery_id in (select id from webhook_deliveries where ${mine})`,
    sql`delete from webhook_deliveries where ${mine}`,
    sql`delete from public_events where ${mine}`,
    sql`delete from idempotency_records where ${mine}`,
    sql`delete from review_challenges where ${mine}`,
    sql`delete from media_uses where ${mine}`,
    sql`delete from post_targets where ${mine}`,
    sql`update posts set content='{}',overrides='{}',deleted_at=coalesce(deleted_at,clock_timestamp()),${touched} where ${mine}`,
    sql`update brand_history set data='{}',${touched} where ${mine}`,
    sql`update brand_transfers set manifest=manifest-'name',${touched} where ${mine} or destination_workspace_id=${id}`,
    sql`update webhook_endpoints set url='https://erased.invalid/',${touched} where ${mine}`,
    sql`update test_provisioning set reference='erased:'||id,${touched} where ${mine}`,
    sql`update agents set name='Agente borrado',${touched} where home_workspace_id=${id}`,
    sql`update api_keys set name='Clave borrada',lookup_prefix='2p_'||environment||'_erased_'||id,last_four='----',key_digest=encode(sha256(id::text::bytea),'hex'),${touched} where ${mine}`,
  ])
    await tx.execute(statement);
  await eraseAccounts(tx, mine, id);
  // Las conexiones que no llegaron a terminar no tienen cuenta.
  await tx.execute(sql`delete from connect_sessions where ${mine}`);
  await tx.execute(
    sql`update brands set name='Marca borrada',status='erased',${touched} where ${mine}`,
  );
  await tx.execute(
    sql`update workspaces set name='Espacio borrado',status='archived',${touched} where id=${id}`,
  );
  // El correo solo se borra si la persona no conserva otro espacio.
  await tx.execute(
    sql`update users set email='erased-'||id||'@erased.invalid',status='disabled',updated_at=clock_timestamp() where id=(select owner_user_id from workspaces where id=${id}) and not exists(select 1 from workspaces w where w.owner_user_id=users.id and w.status<>'archived')`,
  );
}
async function checkTransfers(tx: Tx, scope: Scope, id: string, home: string) {
  const { rowCount } = await tx.execute(
    sql`select 1 from brand_transfers t where t.status in ('proposed','accepted','staged') and (t.workspace_id=${home} or t.destination_workspace_id=${home}) ${scope === 'workspace' ? sql`` : sql`and (select brand_id from ${tables[scope]} where id=${id}) in (t.brand_id,t.destination_id)`} limit 1`,
  );
  if (rowCount) fail('erasure_transfer_open', 409);
}
const confirmationFor = (scope: Scope, id: string, found: object) =>
  hash(['erasure', scope, id, found]);
export function operateErasure(database: DatabaseService, cmd: Command) {
  return database.db.transaction(async (tx) => {
    const { scope, id } = cmd;
    const { workspaceId, environment } = await find(tx, scope, id);
    const receipt = (row: typeof erasures.$inferSelect) => ({
      erasureId: row.id,
      scope,
      id,
      workspaceId,
      environment,
      reference: row.reference,
      status: row.status,
      summary: row.summary,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      externalPublicationsKept: true,
    });
    if (cmd.operation === 'erase') {
      // Dos confirmaciones simultáneas deben leer el mismo recibo al salir del bloqueo.
      await tx.execute(
        sql`select id from workspaces where id=${workspaceId} for update`,
      );
      if (scope === 'workspace')
        await tx.execute(
          sql`select id from users where id=(select owner_user_id from workspaces where id=${workspaceId}) for update`,
        );
    }
    const [previous] = await tx
      .select()
      .from(erasures)
      .where(sql`scope=${scope} and resource_id=${id}`);
    if (previous?.status === 'completed') return receipt(previous);
    if (cmd.operation === 'planErasure') {
      const found = await inspect(tx, scope, id);
      return {
        scope,
        id,
        workspaceId,
        environment,
        externalPublicationsKept: true,
        found,
        confirmation: confirmationFor(scope, id, found),
      };
    }
    const { sent } = selection(scope, id);
    await tx.execute(
      sql`select id from publications where ${sent} order by id for update`,
    );
    await lockSubscription(tx, workspaceId);
    await checkTransfers(tx, scope, id, workspaceId);
    const found = await inspect(tx, scope, id);
    // Cada reanudación exige confirmar el resultado actual.
    if (confirmationFor(scope, id, found) !== cmd.confirmation)
      fail('erasure_changed', 409);
    const now = await clock(tx);
    if (scope === 'workspace') await closeAccess(tx, id, now);
    const waiting = await stopWork(tx, scope, id, now, cmd.acceptUnknown);
    if (!waiting) {
      await eraseSent(tx, scope, id);
      if (scope === 'media') await erasePhotoReferences(tx, id);
      if (scope === 'workspace' || scope === 'media')
        await eraseImages(tx, scope, id);
      if (scope === 'workspace') await eraseWorkspace(tx, id);
      if (scope === 'account')
        await eraseAccounts(tx, sql`id=${id}`, workspaceId);
      if (scope === 'post') await clearPost(tx, id);
      if (scope !== 'workspace')
        await eraseReceipts(tx, workspaceId, scope, id);
    }
    const status = waiting ? 'waiting_outcome' : 'completed';
    const prior = previous?.summary as
      | { acceptedUnknown?: boolean; toCancel?: number }
      | undefined;
    const summary = {
      ...found,
      toCancel: (prior?.toCancel ?? 0) + (found.toCancel ?? 0),
      acceptedUnknown:
        prior?.acceptedUnknown || (cmd.acceptUnknown && !!found.withoutOutcome),
      actor: (
        await tx.execute<{ actor: string }>(sql`select current_user as actor`)
      ).rows[0]!.actor,
    };
    const completedAt = waiting ? null : now;
    const [saved] = await tx
      .insert(erasures)
      .values({
        scope,
        resourceId: id,
        workspaceId,
        reference: cmd.reference,
        status,
        summary,
        completedAt,
      })
      .onConflictDoUpdate({
        target: [erasures.scope, erasures.resourceId],
        set: {
          updatedAt: now,
          version: sql`erasures.version+1`,
          status,
          completedAt,
          summary,
        },
      })
      .returning();
    return receipt(saved!);
  });
}
