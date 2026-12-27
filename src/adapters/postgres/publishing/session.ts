import { z } from 'zod';
import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  covers,
  missing,
  denied,
  type Authority,
  type Permission,
} from '../../../modules/identity/application/access.js';
import { audit } from '../../../modules/identity/access.schema.js';
import {
  brands,
  socialAccounts,
} from '../../../modules/workspaces/brands.schema.js';
import {
  fail,
  networks,
  type PublishingRequest,
  type RequestContext,
  type Payload,
} from '../../../modules/publishing/publishing.contracts.js';
import { type Tx } from '../access/directory.js';
import {
  credentials,
  receipts,
} from '../../../modules/publishing/publishing.schema.js';
import type { Destination } from '../../../modules/publishing/domain/plan.js';

export function hash(input: unknown) {
  const serialized = JSON.stringify(input, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
  return createHash('sha256').update(serialized).digest('hex');
}
export type Scope = {
  workspaceId: string;
  environment: 'test' | 'live';
  brandId: string;
};
type Requirement = { action: string; accountId?: string };
export type Session = {
  tx: Tx;
  data: Authority;
  now: Date;
  channel: RequestContext['channel'];
  client?: RequestContext['client'];
  origin: string;
  cursorSecret: string;
  rules: Permission[];
  brands: { workspaceId: string; id: string; name: string }[];
  accounts: Destination[];
  requirements: Requirement[];
};
export const change = (now: Date) => ({
  updatedAt: now,
  version: sql`version+1`,
});
const network = z.enum(networks);
export async function session(
  tx: Tx,
  data: Authority,
  now: Date,
  channel: Session['channel'],
  origin: string,
  cursorSecret: string,
): Promise<Session> {
  const rules = data.workspaces.flatMap((w) => w.permissions);
  const available = await tx
    .select({
      workspaceId: brands.workspaceId,
      id: brands.id,
      name: brands.name,
    })
    .from(brands)
    .where(
      and(
        eq(brands.environment, data.actor.environment),
        eq(brands.status, 'active'),
        inArray(
          brands.workspaceId,
          data.workspaces.map((w) => w.id),
        ),
      ),
    );
  const visible = available.filter((b) =>
    rules.some(
      (g) =>
        g.workspaceId === b.workspaceId && (!g.brandId || g.brandId === b.id),
    ),
  );
  const accounts = await tx
    .select({
      id: socialAccounts.id,
      name: socialAccounts.name,
      brandId: socialAccounts.brandId,
      network: socialAccounts.network,
      active: socialAccounts.active,
      disconnectedAt: socialAccounts.disconnectedAt,
      externalId: socialAccounts.externalId,
      isDefault: socialAccounts.isDefault,
      version: socialAccounts.version,
      accessExpiresAt: credentials.accessEndsAt,
    })
    .from(socialAccounts)
    .leftJoin(credentials, eq(credentials.accountId, socialAccounts.id))
    .where(
      and(
        eq(socialAccounts.environment, data.actor.environment),
        inArray(
          socialAccounts.brandId,
          visible.map((b) => b.id),
        ),
      ),
    );
  return {
    tx,
    data,
    now,
    channel,
    origin,
    cursorSecret,
    rules,
    brands: visible,
    accounts: accounts.map((a) => ({
      ...a,
      accessExpiresAt: a.accessExpiresAt ?? undefined,
      network: network.parse(a.network),
    })),
    requirements: [],
  };
}
export function scopeFor(s: Session, id: string): Scope {
  const b = s.brands.find((b) => b.id === id) ?? missing();
  return {
    workspaceId: b.workspaceId,
    environment: s.data.actor.environment,
    brandId: id,
  };
}
export function matches(
  s: Session,
  scope: Scope,
  action: string,
  accountId?: string,
) {
  return s.rules.filter(
    (g) =>
      g.workspaceId === scope.workspaceId &&
      covers(g, action, scope.brandId, accountId),
  );
}
export function allowed(
  s: Session,
  scope: Scope,
  action: string,
  accountId?: string,
) {
  return !!matches(s, scope, action, accountId).length;
}
export function need(
  s: Session,
  scope: Scope,
  action: string,
  accountId?: string,
) {
  if (!allowed(s, scope, action, accountId)) {
    if (accountId) fail('account_not_allowed_for_key', 403);
    denied(action);
  }
  s.requirements.push({ action, accountId });
}
export function destination(s: Session, scope: Scope, id: string) {
  const a = s.accounts.find((a) => a.id === id);
  if (!a) missing();
  if (scope.brandId !== a.brandId) {
    const other = scopeFor(s, a.brandId);
    if (!allowed(s, other, 'accounts:read', id)) missing();
    fail('brand_mismatch');
  }
  need(s, scope, 'accounts:read', id);
  return a;
}
export async function event(
  s: Session,
  scope: Scope,
  action: string,
  resourceId: string,
) {
  await s.tx.insert(audit).values({
    workspaceId: scope.workspaceId,
    environment: scope.environment,
    resourceId,
    action,
    apiKeyId: s.data.actor.apiKeyId,
    channel: s.channel,
  });
}
export async function lookupReceipt(
  s: Session,
  scope: Scope,
  c: PublishingRequest,
) {
  const key = c.idempotencyKey;
  if (!key) return;
  const digest = hash(key);
  const fingerprint = hash([
    s.data.actor.agentId ?? s.data.actor.apiKeyId,
    scope,
    c.op,
    c.params,
    // Los POST sin precondición conservan la huella ya emitida en P2.
    ...(c.expectedVersion === undefined ? [] : [c.expectedVersion]),
    c.body,
    'v1',
  ]);
  const where = and(
    eq(receipts.workspaceId, scope.workspaceId),
    eq(receipts.environment, scope.environment),
    eq(receipts.digest, digest),
  );
  const [previous] = await s.tx.select().from(receipts).where(where);
  if (previous && +previous.expiresAt > +s.now) {
    if (previous.fingerprint !== fingerprint) fail('idempotency_key_reused');
    for (const g of previous.permissions as Requirement[])
      need(s, scope, g.action, g.accountId);
    if (c.op === 'create_webhook')
      fail('webhook_already_created', 409, {
        endpointId: (previous.response as Payload).id,
      });
    return { digest, fingerprint, response: previous.response as Payload };
  }
  if (previous) await s.tx.delete(receipts).where(where);
  return { digest, fingerprint };
}
export async function once(
  s: Session,
  scope: Scope,
  c: PublishingRequest,
  status: number,
  run: () => Promise<Payload>,
) {
  const receipt = await lookupReceipt(s, scope, c);
  if (!receipt) return run();
  if (receipt.response) return receipt.response;
  const { digest, fingerprint } = receipt;
  const response = await run();
  await s.tx.insert(receipts).values({
    ...scope,
    digest,
    fingerprint,
    operation: c.op,
    // El secreto solo viaja en la primera respuesta, nunca en el recibo.
    response:
      c.op === 'create_webhook'
        ? { id: response.id }
        : JSON.parse(JSON.stringify(response)),
    httpStatus: 'previousRemainsActive' in response ? 202 : status,
    permissions: s.requirements,
    expiresAt: new Date(+s.now + 7 * 86400000),
  });
  return response;
}

// Una delegación puede perder su clave o su permiso desde otro espacio mientras se acepta el lote.
export async function lockAuthority(
  tx: Tx,
  apiKeyId: string,
  workspaceId: string,
) {
  await tx.execute(sql`select id from api_keys where id=${apiKeyId} for share`);
  await tx.execute(
    sql`select id from agents where id=(select agent_id from api_keys where id=${apiKeyId}) for share`,
  );
  await tx.execute(sql`select id from access_grants where id in (
 select unnest(array[id,parent_grant_id]) from access_grants
 where workspace_id=${workspaceId} and agent_id=(select agent_id from api_keys where id=${apiKeyId})
 and environment=(select environment from api_keys where id=${apiKeyId}) and revoked_at is null
 ) order by id for share`);
}
