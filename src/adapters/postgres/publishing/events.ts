import { randomUUID, createHmac } from 'node:crypto';
import { sql, and, eq, inArray, gt, or } from 'drizzle-orm';
import { publicEvents } from '../../../modules/publishing/publishing.schema.js';
import { socialAccounts } from '../../../modules/workspaces/brands.schema.js';
import {
  fail,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import { missing } from '../../../modules/identity/application/access.js';
import { clock, type Tx } from '../access/directory.js';
import {
  allowed,
  hash,
  scopeFor,
  type Session,
  type Scope,
} from './session.js';
import type { Delivery } from './delivery.js';

type Actor =
  | { type: 'system' | 'connect_session' | 'operator' }
  | {
      type: 'api_key';
      apiKeyId: string;
      agentId?: string;
      channel: string;
      client?: Session['client'];
    };
export const by = (s?: Session): Actor =>
  s
    ? {
        type: 'api_key',
        apiKeyId: s.data.actor.apiKeyId,
        agentId: s.data.actor.agentId ?? undefined,
        channel: s.channel,
        client: s.client,
      }
    : { type: 'system' };

function lockEventStream(
  tx: Tx,
  workspaceId: string,
  environment: Scope['environment'],
  operation: 'append' | 'checkpoint',
) {
  const key = sql`hashtextextended(${workspaceId + ':' + environment},6)`;
  return tx.execute(
    operation === 'append'
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

export async function emit(
  tx: Tx,
  b: Scope,
  type: string,
  object: { id: string; version: number; [key: string]: unknown },
  actor: Actor,
  accountId?: string,
) {
  const id = randomUUID(),
    createdAt = await clock(tx);
  const { workspaceId, brandId, environment } = b;
  const scope = { workspaceId, brandId, environment };
  const body = JSON.stringify({
    id,
    type,
    apiVersion: 'v1',
    createdAt,
    ...scope,
    actor,
    data: { object },
  });
  await lockEventStream(tx, workspaceId, environment, 'append');
  await tx.insert(publicEvents).values({
    id,
    ...scope,
    createdAt,
    type,
    accountId,
    resourceId: object.id,
    resourceVersion: object.version,
    body,
  });
  await tx.execute(sql`insert into webhook_deliveries(workspace_id,environment,brand_id,endpoint_id,event_id)
 select workspace_id,environment,brand_id,id,${id} from webhook_endpoints
 where brand_id=${brandId} and workspace_id=${workspaceId} and environment=${environment}
 and status='active' and ('*'=any(event_types) or ${type}=any(event_types))`);
}
export async function accountEvent(
  tx: Tx,
  id: string,
  status: string,
  actor: Actor,
) {
  const [a] = await tx
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, id));
  if (!a) missing();
  await emit(
    tx,
    a,
    'account.' + status,
    { id, status, version: a.version, network: a.network },
    actor,
    id,
  );
}
// Mismo evento que al perder el acceso. La cuenta sigue activa y accessExpiresAt indica el plazo.
export async function accessWarning(tx: Tx, id: string, accessExpiresAt: Date) {
  const [a] = await tx
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, id));
  if (!a?.active) return;
  const { version, network } = a;
  await emit(
    tx,
    a,
    'account.reconnect_required',
    { id, status: 'active', version, network, accessExpiresAt },
    { type: 'system' },
    id,
  );
}
export async function publicationEvent(
  tx: Tx,
  p: Delivery,
  type: string,
  details: Record<string, unknown>,
  s?: Session,
) {
  if (![p.status, 'claimed', 'resolved', 'abandoned'].includes(type)) return;
  const object = {
    id: p.id,
    version: p.version,
    postId: p.postId,
    accountId: p.accountId,
    network: p.network,
    status: p.status,
    ...(p.status === 'cancelled' ? { cancelReason: p.cancelReason } : {}),
    ...(p.status === 'published' ? { late: p.late } : {}),
    ...(p.status === 'missed'
      ? { delaySeconds: details.delaySeconds, attribution: p.errorAttribution }
      : {}),
    ...(type === 'resolved' ? { resolution: details.by } : {}),
  };
  await emit(
    tx,
    p,
    'publication.' + p.status,
    object,
    p.cancelReason === 'brand_transferred' ||
      p.cancelReason === 'data_erased' ||
      p.errorCode === 'evidence_erased'
      ? { type: 'operator' }
      : by(s),
    p.accountId,
  );
}
const lifetime = 30 * 86400000;
function range(
  s: Session,
  {
    after,
    limit = 25,
    type,
    brandId,
  }: PublishingCommand<'list_events'>['body'],
) {
  const sign = (n: number) =>
    n +
    '.' +
    createHmac('sha256', s.cursorSecret)
      .update(
        hash([
          s.data.actor.apiKeyId,
          s.data.actor.environment,
          s.data.workspaces.map((w) => w.id).sort(),
          type,
          brandId,
          n,
        ]),
      )
      .digest('base64url');
  const pos = after ? Number(after.split('.')[0]) : 0;
  if (after && (!Number.isSafeInteger(pos) || after !== sign(pos)))
    fail('invalid_cursor');
  return { pos, sign, limit };
}
export async function feed(
  s: Session,
  c: PublishingCommand<'list_events' | 'get_event'>,
) {
  const filters: PublishingCommand<'list_events'>['body'] = c.body;
  const { pos, sign, limit } = range(s, filters);
  const brands = s.brands.filter(
    (b) => !filters.brandId || b.id === filters.brandId,
  );
  const ids = brands
    .filter((b) => allowed(s, scopeFor(s, b.id), 'publications:read'))
    .map((b) => b.id);
  const accounts = s.accounts
    .filter(
      (a) =>
        brands.some((b) => b.id === a.brandId) &&
        allowed(s, scopeFor(s, a.brandId), 'publications:read', a.id),
    )
    .map((a) => a.id);
  const e = publicEvents;
  if (!c.params.eventId)
    for (const id of s.data.workspaces.map((w) => w.id).sort())
      await lockEventStream(s.tx, id, s.data.actor.environment, 'checkpoint');
  const rows = await s.tx
    .select({ body: e.body, position: e.position })
    .from(e)
    .where(
      and(
        eq(e.environment, s.data.actor.environment),
        inArray(
          e.brandId,
          brands.map((b) => b.id),
        ),
        or(
          inArray(e.brandId, ids),
          and(
            inArray(e.accountId, accounts),
            sql`event_type like 'publication.%'`,
          ),
        ),
        gt(e.createdAt, new Date(+s.now - lifetime)),
        gt(e.position, pos),
        filters.type ? eq(e.type, filters.type) : undefined,
        c.params.eventId ? eq(e.id, c.params.eventId) : undefined,
      ),
    )
    .orderBy(e.position)
    .limit(limit + 1);
  if (c.params.eventId)
    return rows[0]
      ? (JSON.parse(rows[0].body) as Record<string, unknown>)
      : missing();
  const data = rows
    .slice(0, limit)
    .map((row) => JSON.parse(row.body) as unknown);
  const checkpoint = sign(rows[data.length - 1]?.position ?? pos);
  return {
    data,
    nextCursor: rows.length > limit ? checkpoint : null,
    checkpoint,
  };
}
