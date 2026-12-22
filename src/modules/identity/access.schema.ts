import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  unique,
  uniqueIndex,
  check,
  index,
  timestamp,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { users } from './identity.schema.js';
import {
  brands,
  recordFields,
  scopeFields,
  socialAccounts,
} from '../workspaces/brands.schema.js';
import { workspaces } from '../workspaces/workspaces.schema.js';

const date = (name: string) => timestamp(name, { withTimezone: true });
export const agents = pgTable(
  'agents',
  {
    ...recordFields(),
    homeWorkspaceId: uuid('home_workspace_id')
      .notNull()
      .references(() => workspaces.id),
    environment: text('environment', { enum: ['test', 'live'] }).notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('active'),
  },
  (t) => [
    unique().on(t.homeWorkspaceId, t.environment, t.id),
    unique().on(t.environment, t.id),
    check(
      'agent_valid',
      sql`environment in ('test','live') and status in ('active','disabled') and length(btrim(name))>0 and version>0`,
    ),
  ],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    ...recordFields(),
    ...scopeFields(),
    name: text('name').notNull(),
    agentId: uuid('agent_id'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    issuedByApiKeyId: uuid('issued_by_api_key_id'),
    lookupPrefix: text('lookup_prefix').notNull().unique(),
    lastFour: text('last_four').notNull(),
    keyDigest: text('key_digest').notNull().unique(),
    pepperKeyId: text('pepper_key_id').notNull(),
    expiresAt: date('expires_at'),
    revokedAt: date('revoked_at'),
    lastUsedAt: date('last_used_at'),
  },
  (t) => [
    unique().on(t.workspaceId, t.environment, t.id),
    unique().on(t.environment, t.id),
    unique().on(t.workspaceId, t.environment, t.agentId, t.id),
    foreignKey({
      name: 'fk_key_agent',
      columns: [t.workspaceId, t.environment, t.agentId],
      foreignColumns: [agents.homeWorkspaceId, agents.environment, agents.id],
    }),
    foreignKey({
      name: 'fk_key_parent',
      columns: [t.workspaceId, t.environment, t.issuedByApiKeyId],
      foreignColumns: [t.workspaceId, t.environment, t.id],
    }),
    check(
      'key_valid',
      sql`environment in ('test','live') and length(btrim(name))>0 and version>0 and length(last_four)=4 and length(key_digest)=64 and left(lookup_prefix,8)='2p_'||environment||'_'`,
    ),
  ],
);

export const grants = pgTable(
  'access_grants',
  {
    ...recordFields(),
    ...scopeFields(),
    agentId: uuid('agent_id'),
    agencyWorkspaceId: uuid('agency_workspace_id').references(
      () => workspaces.id,
    ),
    parentGrantId: uuid('parent_grant_id'),
    brandId: uuid('brand_id'),
    accountId: uuid('social_account_id'),
    action: text('action').notNull(),
    autonomy: text('autonomy').notNull(),
    expiresAt: date('expires_at'),
    revokedAt: date('revoked_at'),
    createdByCredentialId: uuid('created_by_credential_id').notNull(),
  },
  (t) => [
    unique().on(t.workspaceId, t.environment, t.id),
    foreignKey({
      name: 'fk_grant_parent',
      columns: [t.workspaceId, t.environment, t.parentGrantId],
      foreignColumns: [t.workspaceId, t.environment, t.id],
    }),
    foreignKey({
      name: 'fk_grant_brand',
      columns: [t.workspaceId, t.environment, t.brandId],
      foreignColumns: [brands.workspaceId, brands.environment, brands.id],
    }),
    foreignKey({
      name: 'fk_grant_account',
      columns: [t.workspaceId, t.environment, t.brandId, t.accountId],
      foreignColumns: [
        socialAccounts.workspaceId,
        socialAccounts.environment,
        socialAccounts.brandId,
        socialAccounts.id,
      ],
    }),
    foreignKey({
      name: 'fk_grant_agent',
      columns: [t.environment, t.agentId],
      foreignColumns: [agents.environment, agents.id],
    }),
    foreignKey({
      name: 'fk_grant_issuer',
      columns: [t.environment, t.createdByCredentialId],
      foreignColumns: [apiKeys.environment, apiKeys.id],
    }),
    check(
      'grant_beneficiary',
      sql`num_nonnulls(agent_id,agency_workspace_id)=1 and (agency_workspace_id is null or (agency_workspace_id<>workspace_id and brand_id is not null and parent_grant_id is null))`,
    ),
    check(
      'grant_scope',
      sql`(social_account_id is null or brand_id is not null) and autonomy in ('draft_only','approval_required','direct') and version>0 and action not in ('keys:manage','autonomy:manage','brands:manage')`,
    ),
    index('grant_agent').on(t.agentId, t.environment, t.workspaceId),
    index('grant_parent').on(t.parentGrantId),
    index('grant_agency').on(t.agencyWorkspaceId, t.environment),
  ],
);

export const invitations = pgTable(
  'test_provisioning',
  {
    ...recordFields(),
    ...scopeFields(),
    reference: text('reference').notNull().unique(),
    brandId: uuid('brand_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    apiKeyId: uuid('api_key_id').notNull(),
  },
  (t) => [
    check('invitation_test', sql`environment='test' and version>0`),
    foreignKey({
      name: 'fk_invite_brand',
      columns: [t.workspaceId, t.environment, t.brandId],
      foreignColumns: [brands.workspaceId, brands.environment, brands.id],
    }),
    foreignKey({
      name: 'fk_invite_key',
      columns: [t.workspaceId, t.environment, t.agentId, t.apiKeyId],
      foreignColumns: [
        apiKeys.workspaceId,
        apiKeys.environment,
        apiKeys.agentId,
        apiKeys.id,
      ],
    }),
  ],
);

export const audit = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ...scopeFields(),
    apiKeyId: uuid('api_key_id'),
    action: text('action').notNull(),
    resourceId: uuid('resource_id').notNull(),
    channel: text('channel').notNull(),
    createdAt: date('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'fk_audit_key',
      columns: [t.environment, t.apiKeyId],
      foreignColumns: [apiKeys.environment, apiKeys.id],
    }),
    uniqueIndex('incident_ack')
      .on(t.environment, t.action, t.resourceId)
      .where(
        sql`channel='operator' and action in ('ack_early_dispatch','ack_missed')`,
      ),
    index('audit_tenant').on(t.workspaceId, t.environment, t.createdAt),
    check(
      'audit_scope',
      sql`environment in ('live','test') and channel in ('operator','rest','mcp')`,
    ),
  ],
);
