import { and, eq, inArray, isNull, or, sql, desc } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DatabaseService } from '../database.service.js';
import { plans } from '../../../modules/billing/billing.contracts.js';
import { currentPeriod, capacityFor } from '../capacity.js';
import {
  brands,
  socialAccounts,
} from '../../../modules/workspaces/brands.schema.js';
import {
  credentials,
  policies,
  exceptions,
} from '../../../modules/publishing/publishing.schema.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import {
  agents,
  apiKeys,
  grants,
} from '../../../modules/identity/access.schema.js';
import { users } from '../../../modules/identity/identity.schema.js';
import {
  AccessError,
  adminActions,
  validDelegation,
  covers,
  unauthorized,
  selectWorkspaces,
  type Authority,
  type Directory,
  type KeyMaterial,
  type Permission,
  type Principal,
} from '../../../modules/identity/application/access.js';

export type Tx = Parameters<
  Parameters<DatabaseService['db']['transaction']>[0]
>[0];
export async function clock(tx: Tx) {
  const { rows } = await tx.execute<{ now: Date }>(
    sql`select clock_timestamp() as now`,
  );
  return new Date(rows[0]!.now);
}
export async function authenticate(
  tx: Tx,
  materials: KeyMaterial,
  key: string,
  writing = false,
): Promise<Principal> {
  if (!/^2p_(test|live)_[A-Za-z0-9_-]{43}$/.test(key)) unauthorized();
  const prefix = key.slice(0, 20);
  if (writing) {
    // Serializar cambios de credenciales antes de volver a comprobar la clave.
    await tx.execute(
      sql`select id from workspaces where id=(select workspace_id from api_keys where lookup_prefix=${prefix}) for update`,
    );
  }
  return principal(tx, { prefix, key, materials });
}
export function revalidateRequester(
  tx: Tx,
  record: Pick<Principal, 'apiKeyId' | 'environment'>,
) {
  return principal(tx, {
    requesterId: record.apiKeyId,
    environment: record.environment,
  });
}

async function principal(
  tx: Tx,
  proof:
    | { prefix: string; key: string; materials: KeyMaterial }
    | { requesterId: string; environment: Principal['environment'] },
): Promise<Principal> {
  const [row] = await tx
    .select({
      credential: apiKeys,
      owner: workspaces.ownerUserId,
      agentStatus: agents.status,
    })
    .from(apiKeys)
    .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerUserId))
    .leftJoin(agents, eq(agents.id, apiKeys.agentId))
    .where(
      and(
        'prefix' in proof
          ? eq(apiKeys.lookupPrefix, proof.prefix)
          : and(
              eq(apiKeys.id, proof.requesterId),
              eq(apiKeys.environment, proof.environment),
            ),
        eq(workspaces.status, 'active'),
        eq(users.status, 'active'),
        isNull(apiKeys.revokedAt),
      ),
    );
  if (!row) unauthorized();
  const c = row.credential;
  if ('materials' in proof) {
    const materials: KeyMaterial = proof.materials;
    materials.verify(proof.key, c);
  }
  if (c.agentId && row.agentStatus !== 'active') unauthorized();
  if (c.expiresAt && c.expiresAt <= (await clock(tx)))
    throw new AccessError(401, 'api_key_expired');
  return {
    apiKeyId: c.id,
    environment: c.environment,
    home: c.workspaceId,
    agentId: c.agentId,
    owner: row.owner,
    expiresAt: c.expiresAt,
  };
}

async function permissions(
  tx: Tx,
  actor: Principal,
  now: Date,
): Promise<Permission[]> {
  if (!actor.agentId)
    return adminActions.map((action) => ({
      id: actor.apiKeyId,
      workspaceId: actor.home,
      action,
      brandId: null,
      accountId: null,
      expiresAt: actor.expiresAt,
      autonomy: 'direct',
    }));
  const parent = alias(grants, 'parent');
  const rules = await tx
    .select({ rule: grants, source: parent })
    .from(grants)
    .leftJoin(parent, eq(parent.id, grants.parentGrantId))
    .where(
      and(
        eq(grants.environment, actor.environment),
        eq(grants.agentId, actor.agentId),
        isNull(grants.revokedAt),
        or(isNull(grants.expiresAt), sql`${grants.expiresAt}>${now}`),
      ),
    );
  return rules.flatMap(({ rule, source }) => {
    const { id, workspaceId, action, accountId, brandId, autonomy, expiresAt } =
      rule;
    if (
      rule.parentGrantId &&
      (!source ||
        source.agencyWorkspaceId !== actor.home ||
        source.revokedAt ||
        source.parentGrantId ||
        !validDelegation(rule, source, now))
    )
      return [];
    return [
      { id, workspaceId, action, accountId, brandId, autonomy, expiresAt },
    ];
  });
}

type BillingRow = Awaited<ReturnType<typeof capacityFor>>[number];
function contracted({ s, assigned }: BillingRow) {
  const { accounts, publications, storageBytes } = plans[s.plan];
  return {
    accounts: s.accounts,
    publications: s.publications,
    storageBytes: s.storageBytes,
    accountBlocks: s.accountBlocks,
    publicationBlocks: s.publicationBlocks,
    storageBlocks: s.storageBlocks,
    basePerCycle: { accounts, publications, storageBytes },
    unallocated: {
      accounts: s.accounts - assigned.accounts,
      publications: s.publications - assigned.publications,
      storageBytes: s.storageBytes - assigned.storageBytes,
    },
  };
}
function billingDetails(row: BillingRow, now: Date) {
  const { a, s, active } = row;
  const available = (n: number) => (active ? Math.max(0, n) : 0);
  const { start, end } = currentPeriod(s, now);
  const used = start > s.start ? 0 : a.used;
  const reserved = start > s.start ? 0 : a.reserved;
  const xUsed = start > s.start ? 0 : a.xUsed;
  const xReserved = start > s.start ? 0 : a.xReserved;
  return {
    subscriptionId: s.id,
    catalog: s.catalog,
    plan: s.plan,
    status: active ? 'active' : 'expired',
    cycleStart: start.toISOString(),
    cycleEnd: end.toISOString(),
    nextRenewalAt: active ? end.toISOString() : null,
    ...(row.full ? { contracted: contracted(row) } : {}),
    accounts: {
      limit: a.accounts,
      active: a.activeAccounts,
      available: available(row.freeAccounts),
      overLimit: Math.max(0, a.activeAccounts - a.accounts),
    },
    publications: {
      limit: a.publications,
      used,
      reserved,
      available: available(a.publications - used - reserved),
    },
    storage: {
      limitBytes: a.storageBytes,
      occupiedBytes: a.occupiedBytes,
      reservedBytes: a.reservedBytes,
      availableBytes: available(row.freeBytes),
      overLimitBytes: Math.max(
        0,
        a.occupiedBytes + a.reservedBytes - a.storageBytes,
      ),
    },
    x: {
      enabled: active && s.plan !== 'Sandbox',
      bonusMicros: a.bonusMicros - a.bonusSpent,
      reservedBonusMicros: a.bonusReserved,
      purchasedMicros: a.purchasedMicros - a.purchasedSpent,
      reservedPurchasedMicros: a.purchasedReserved,
      publications: {
        limit: a.xLimit,
        used: xUsed,
        reserved: xReserved,
        available:
          s.plan === 'Sandbox' ? 0 : available(a.xLimit - xUsed - xReserved),
      },
    },
  };
}
async function billing(tx: Tx, ids: string[], now: Date) {
  const result = new Map<string, Record<string, unknown>>();
  if (!ids.length) return result;
  for (const row of await capacityFor(tx, ids))
    result.set(row.a.workspaceId, billingDetails(row, now));
  return result;
}

export async function authority(
  tx: Tx,
  actor: Principal,
  selector?: string,
  now?: Date,
): Promise<Authority> {
  now ??= await clock(tx);
  const rules = await permissions(tx, actor, now);
  const rows = await tx
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .innerJoin(users, eq(users.id, workspaces.ownerUserId))
    .where(
      and(
        inArray(
          workspaces.id,
          rules.map((p) => p.workspaceId),
        ),
        eq(workspaces.status, 'active'),
        eq(users.status, 'active'),
      ),
    )
    .orderBy(desc(workspaces.createdAt), desc(workspaces.id));
  const spaces = rows.map((w) => ({
    ...w,
    permissions: rules.filter((p) => p.workspaceId === w.id),
  }));
  return { actor, workspaces: selectWorkspaces(spaces, selector) };
}

export async function directory(tx: Tx, actor: Principal): Promise<Directory> {
  const now = await clock(tx);
  const { workspaces: spaces } = await authority(tx, actor, undefined, now);
  if (actor.environment === 'live') {
    const allowed = spaces.filter((w) =>
      w.permissions.some((p) => p.action === 'billing:read'),
    );
    const totals = await billing(
      tx,
      allowed.map((w) => w.id),
      now,
    );
    for (const w of allowed) w.billing = totals.get(w.id);
  }
  const rules = spaces.flatMap((w) => w.permissions);
  const ids = spaces.map((w) => w.id);
  const visible = (
    action: string,
    b: { workspaceId: string; id: string },
    accountId?: string,
  ) =>
    rules.some(
      (p) =>
        p.workspaceId === b.workspaceId && covers(p, action, b.id, accountId),
    );
  const list = await tx
    .select({
      id: brands.id,
      name: brands.name,
      workspaceId: brands.workspaceId,
      environment: brands.environment,
      version: brands.version,
    })
    .from(brands)
    .where(
      and(
        inArray(brands.workspaceId, ids),
        eq(brands.environment, actor.environment),
        eq(brands.status, 'active'),
      ),
    )
    .orderBy(desc(brands.createdAt), desc(brands.id));
  const accounts = await tx
    .select({
      id: socialAccounts.id,
      name: socialAccounts.name,
      brandId: socialAccounts.brandId,
      workspaceId: socialAccounts.workspaceId,
      environment: socialAccounts.environment,
      network: socialAccounts.network,
      active: socialAccounts.active,
      disconnectedAt: socialAccounts.disconnectedAt,
      externalId: socialAccounts.externalId,
      isDefault: socialAccounts.isDefault,
      accountType: socialAccounts.accountType,
      accessExpiresAt: credentials.accessEndsAt,
      draftOnly: sql<boolean>`coalesce(${exceptions.autonomy},${policies.autonomy},'draft_only')='draft_only'`,
    })
    .from(socialAccounts)
    .leftJoin(credentials, eq(credentials.accountId, socialAccounts.id))
    .leftJoin(
      policies,
      and(
        eq(policies.brandId, socialAccounts.brandId),
        actor.agentId ? eq(policies.agentId, actor.agentId) : sql`false`,
      ),
    )
    .leftJoin(
      exceptions,
      and(
        eq(exceptions.policyId, policies.id),
        eq(exceptions.accountId, socialAccounts.id),
      ),
    )
    .where(
      and(
        inArray(
          socialAccounts.brandId,
          list.map((b) => b.id),
        ),
        eq(socialAccounts.environment, actor.environment),
      ),
    )
    .orderBy(desc(socialAccounts.createdAt), desc(socialAccounts.id));
  return {
    actor,
    workspaces: spaces,
    brands: list.filter((b) => visible('brands:read', b)),
    accounts: accounts.filter((a) =>
      visible(
        'accounts:read',
        { workspaceId: a.workspaceId, id: a.brandId },
        a.id,
      ),
    ),
  };
}
