import { accountEvent, by } from './events.js';
import { and, eq, sql } from 'drizzle-orm';
import { agents, grants } from '../../../modules/identity/access.schema.js';
import { socialAccounts } from '../../../modules/workspaces/brands.schema.js';
import {
  policies,
  exceptions,
} from '../../../modules/publishing/publishing.schema.js';
import { missing } from '../../../modules/identity/application/access.js';
import {
  fail,
  policySchema,
  type Policy,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  allowed,
  change,
  need,
  event,
  type Session,
  type Scope,
} from './session.js';

export async function policy(s: Session, scope: Scope, agentId: string) {
  const [row] = await s.tx
    .select()
    .from(policies)
    .where(
      and(
        eq(policies.brandId, scope.brandId),
        eq(policies.agentId, agentId),
        eq(policies.environment, s.data.actor.environment),
      ),
    );
  if (!row)
    return {
      version: 0,
      policy: { default: 'draft_only', accounts: {} } as Policy,
    };
  const items = await s.tx
    .select()
    .from(exceptions)
    .where(eq(exceptions.policyId, row.id));
  return {
    id: row.id,
    version: row.version,
    policy: policySchema.parse({
      default: row.autonomy,
      accounts: Object.fromEntries(items.map((i) => [i.accountId, i.autonomy])),
    }),
  };
}
export function checkVersion(c: PublishingCommand, version: number) {
  if (c.expectedVersion === undefined) fail('precondition_required', 428);
  if (c.expectedVersion !== version) fail('precondition_failed', 412);
}
export async function autonomyPolicy(
  s: Session,
  scope: Scope,
  c: PublishingCommand<'get_autonomy' | 'set_autonomy'>,
) {
  need(s, scope, 'autonomy:manage');
  const agentId = c.params.agentId!;
  const [a] = await s.tx
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.status, 'active'),
        eq(agents.environment, s.data.actor.environment),
      ),
    );
  if (!a) missing();
  const active = await s.tx
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.workspaceId, scope.workspaceId),
        eq(grants.agentId, agentId),
        eq(grants.environment, s.data.actor.environment),
        sql`(brand_id is null or brand_id=${scope.brandId}) and revoked_at is null and (expires_at is null or expires_at>clock_timestamp())`,
      ),
    );
  if (!active.length) missing();
  const current = await policy(s, scope, agentId);
  if (c.op === 'get_autonomy')
    return { ...scope, agentId, ...current.policy, version: current.version };
  checkVersion(c, current.version);
  const input = c.body;
  const entries = Object.entries(input.accounts ?? {});
  for (const [id] of entries)
    if (!s.accounts.some((x) => x.id === id && x.brandId === scope.brandId))
      missing();
  const [row] = await s.tx
    .insert(policies)
    .values({ ...scope, agentId, autonomy: input.default })
    .onConflictDoUpdate({
      target: [
        policies.workspaceId,
        policies.environment,
        policies.brandId,
        policies.agentId,
      ],
      set: {
        autonomy: input.default,
        updatedAt: s.now,
        version: current.version + 1,
      },
    })
    .returning();
  const policyId = row!.id;
  await s.tx.delete(exceptions).where(eq(exceptions.policyId, policyId));
  if (entries.length)
    await s.tx.insert(exceptions).values(
      entries.map(([accountId, autonomy]) => ({
        ...scope,
        policyId,
        accountId,
        autonomy,
      })),
    );
  await event(s, scope, 'set_autonomy', policyId);
  return { ...scope, agentId, ...input, version: row!.version };
}
export async function account(
  s: Session,
  scope: Scope,
  c: PublishingCommand<'create_test_account' | 'set_default' | 'get_account'>,
) {
  if (c.op === 'create_test_account') {
    return createTestAccount(s, scope, c);
  }
  const a =
    s.accounts.find(
      (a) => a.id === c.params.accountId && a.brandId === scope.brandId,
    ) ?? missing();
  if (c.op === 'get_account') {
    if (!allowed(s, scope, 'accounts:read', a.id)) missing();
    return {
      ...a,
      ...scope,
      status: a.active
        ? 'active'
        : a.disconnectedAt
          ? 'disconnected'
          : 'reconnect_required',
      accountType: 'personal',
    };
  }
  need(s, scope, 'accounts:manage');
  if (!a.active) fail('account_not_active', 409);
  checkVersion(c, a.version);
  const same = and(
    eq(socialAccounts.environment, s.data.actor.environment),
    eq(socialAccounts.brandId, scope.brandId),
    eq(socialAccounts.network, a.network),
  );
  if (!a.isDefault) {
    await s.tx
      .update(socialAccounts)
      .set({ ...change(s.now), isDefault: false })
      .where(and(same, eq(socialAccounts.isDefault, true)));
    await s.tx
      .update(socialAccounts)
      .set({ ...change(s.now), isDefault: true })
      .where(and(same, eq(socialAccounts.id, a.id)));
    await event(s, scope, c.op, a.id);
  }
  return {
    ...a,
    ...scope,
    version: a.version + (a.isDefault ? 0 : 1),
    status: 'active',
    isDefault: true,
    accountType: 'personal',
  };
}

async function createTestAccount(
  s: Session,
  scope: Scope,
  c: PublishingCommand<'create_test_account'>,
) {
  if (scope.environment !== 'test') missing();
  need(s, scope, 'accounts:manage');
  const input = c.body;
  const isDefault = !s.accounts.some(
    (a) => a.brandId === scope.brandId && a.network === input.network,
  );
  const [a] = await s.tx
    .insert(socialAccounts)
    .values({
      ...scope,
      ...input,
      name: input.name ?? 'Demo ' + input.network,
      isDefault,
    })
    .returning();
  await event(s, scope, c.op, a!.id);
  await accountEvent(s.tx, a!.id, 'connected', by(s));
  return { ...a!, status: 'active' };
}
