import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DatabaseService } from '../database.service.js';
import {
  allocations,
  subscriptions,
} from '../../../modules/billing/billing.schema.js';
import { cycle, plans } from '../../../modules/billing/billing.contracts.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import {
  brands,
  socialAccounts,
} from '../../../modules/workspaces/brands.schema.js';
import {
  agents,
  apiKeys,
  audit,
  grants,
  invitations,
} from '../../../modules/identity/access.schema.js';
import { users } from '../../../modules/identity/identity.schema.js';
import {
  type KeyMaterial,
  missing,
} from '../../../modules/identity/application/access.js';
import { clock, type Tx } from './directory.js';
import { policies } from '../../../modules/publishing/publishing.schema.js';
import { issue } from './management.js';

const name = z.string().trim().min(1).max(120);
export const provisioning = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('bootstrap'),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    workspaceName: name,
    additional: z.boolean().default(false),
  }),
  z.strictObject({
    operation: z.literal('invite'),
    workspaceId: z.uuid(),
    reference: name,
    integration: z.boolean().default(false),
  }),
]);
export async function provision(
  database: DatabaseService,
  materials: KeyMaterial,
  input: z.output<typeof provisioning>,
) {
  return database.db.transaction(async (tx) => {
    if (input.operation === 'invite') return invite(tx, materials, input);
    return bootstrap(tx, materials, input);
  });
}
type Provisioning = z.output<typeof provisioning>;
async function invite(
  tx: Tx,
  materials: KeyMaterial,
  input: Extract<Provisioning, { operation: 'invite' }>,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.reference},1))`,
  );
  const [existing] = await tx
    .select()
    .from(invitations)
    .where(eq(invitations.reference, input.reference));
  if (existing) {
    if (existing.workspaceId !== input.workspaceId)
      throw new Error('invite_conflict');
    return { alreadyIssued: true, apiKeyId: existing.apiKeyId };
  }
  const { workspaceId, reference } = input;
  const [admin] = await tx
    .select({ id: apiKeys.id, owner: workspaces.ownerUserId })
    .from(apiKeys)
    .innerJoin(workspaces, eq(apiKeys.workspaceId, workspaces.id))
    .innerJoin(users, eq(users.id, workspaces.ownerUserId))
    .where(
      and(
        eq(apiKeys.workspaceId, workspaceId),
        eq(apiKeys.environment, 'test'),
        eq(workspaces.status, 'active'),
        eq(users.status, 'active'),
        sql`api_keys.agent_id is null and api_keys.revoked_at is null and (api_keys.expires_at is null or api_keys.expires_at>now())`,
      ),
    )
    .limit(1)
    .for('update');
  if (!admin) missing();
  const demo = await issueDemo(tx, materials, workspaceId, reference, admin);
  const integration = input.integration
    ? await issueIntegration(tx, materials, workspaceId, demo.brandId, admin)
    : undefined;
  return { ...demo, integration };
}
async function issueIntegration(
  tx: Tx,
  materials: KeyMaterial,
  workspaceId: string,
  brandId: string,
  admin: { id: string; owner: string },
) {
  const agentId = randomUUID(),
    environment = 'test' as const;
  const name = 'Integración de prueba';
  await tx
    .insert(agents)
    .values({ id: agentId, homeWorkspaceId: workspaceId, environment, name });
  const key = await issue(tx, materials, {
    workspaceId,
    environment,
    agentId,
    name,
    createdByUserId: admin.owner,
  });
  await tx.insert(grants).values(
    ['brands:read', 'accounts:read', 'accounts:manage', 'webhooks:manage'].map(
      (action) => ({
        workspaceId,
        environment,
        agentId,
        brandId,
        action,
        autonomy: 'draft_only',
        createdByCredentialId: admin.id,
      }),
    ),
  );
  await tx.insert(audit).values({
    workspaceId,
    environment,
    action: 'invite_integration',
    channel: 'operator',
    resourceId: key.id,
  });
  return key;
}
async function issueDemo(
  tx: Tx,
  materials: KeyMaterial,
  workspaceId: string,
  reference: string,
  admin: { id: string; owner: string },
) {
  const scope = { workspaceId, environment: 'test' as const };
  const brandId = randomUUID(),
    agentId = randomUUID();
  await tx.insert(brands).values({ ...scope, id: brandId, name: 'Demo' });
  await tx.insert(agents).values({
    id: agentId,
    homeWorkspaceId: workspaceId,
    environment: 'test',
    name: 'Demo',
  });
  await tx
    .insert(policies)
    .values({ ...scope, brandId, agentId, autonomy: 'direct' });
  await tx.insert(socialAccounts).values(
    ['x', 'bluesky', 'linkedin'].map((network) => ({
      ...scope,
      brandId,
      network,
      name: 'Demo ' + network,
      behavior: 'success',
    })),
  );
  const key = await issue(tx, materials, {
    ...scope,
    agentId,
    name: 'Demo',
    createdByUserId: admin.owner,
  });
  await tx.insert(grants).values(
    [
      'brands:read',
      'accounts:read',
      'posts:read',
      'posts:write',
      'publications:read',
      'publish',
      'schedule',
      'reschedule',
      'cancel',
      'retry',
    ].map((action) => ({
      ...scope,
      agentId,
      brandId,
      action,
      autonomy: 'direct',
      createdByCredentialId: admin.id,
    })),
  );
  await tx
    .insert(invitations)
    .values({ ...scope, agentId, brandId, reference, apiKeyId: key.id });
  await tx.insert(audit).values({
    ...scope,
    action: 'invite',
    channel: 'operator',
    resourceId: key.id,
  });
  return { key, brandId };
}

async function bootstrap(
  tx: Tx,
  materials: KeyMaterial,
  input: Extract<Provisioning, { operation: 'bootstrap' }>,
) {
  const { email, workspaceName, additional } = input;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${email},2))`,
  );
  const [owner] = await tx
    .select()
    .from(users)
    .where(eq(users.email, email))
    .for('update');
  if (owner ? !additional || owner.status !== 'active' : additional)
    throw new Error('owner_conflict');
  const ownerUserId = owner?.id ?? randomUUID(),
    workspaceId = randomUUID();
  if (!owner) await tx.insert(users).values({ id: ownerUserId, email });
  await tx
    .insert(workspaces)
    .values({ id: workspaceId, name: workspaceName, ownerUserId });
  const subscriptionId = await addWorkspaceAllocation(
    tx,
    workspaceId,
    ownerUserId,
  );
  const admin = async (environment: 'test' | 'live') => {
    const key = await issue(tx, materials, {
      workspaceId,
      environment,
      name: 'Admin',
      createdByUserId: ownerUserId,
    });
    await tx.insert(audit).values({
      workspaceId,
      environment,
      action: 'bootstrap',
      channel: 'operator',
      resourceId: key.id,
    });
    return key;
  };
  return {
    workspaceId,
    subscriptionId,
    test: await admin('test'),
    live: await admin('live'),
  };
}

async function addWorkspaceAllocation(
  tx: Tx,
  workspaceId: string,
  ownerUserId: string,
) {
  const [existing] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.ownerUserId, ownerUserId))
    .for('update');
  const subscriptionId = existing?.id ?? randomUUID();
  const now = await clock(tx);
  const { accounts, publications, storageBytes } = plans.Sandbox;
  const capacity = { accounts, publications, storageBytes };
  if (!existing)
    await tx.insert(subscriptions).values({
      id: subscriptionId,
      ownerUserId,
      plan: 'Sandbox',
      anchor: now,
      ...cycle(now, now),
      ...capacity,
    });
  await tx.insert(allocations).values({
    workspaceId,
    ownerUserId,
    subscriptionId,
    ...(!existing ? capacity : {}),
  });
  return subscriptionId;
}
