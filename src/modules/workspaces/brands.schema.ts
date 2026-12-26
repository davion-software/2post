import { sql } from 'drizzle-orm';
import {
  pgTable,
  boolean,
  uuid,
  text,
  unique,
  check,
  index,
  timestamp,
  bigint,
  foreignKey,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { timestamps } from '../identity/identity.schema.js';
import { workspaces } from './workspaces.schema.js';

export const recordFields = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  ...timestamps(),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
});
export const scopeFields = () => ({
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'restrict' }),
  environment: text('environment', { enum: ['test', 'live'] }).notNull(),
});
export const brands = pgTable(
  'brands',
  {
    ...recordFields(),
    ...scopeFields(),
    name: text('name').notNull(),
    lineageId: uuid('lineage_id').notNull().defaultRandom(),
    status: text('status').notNull().default('active'),
  },
  (t) => [
    unique().on(t.workspaceId, t.environment, t.id),
    uniqueIndex('brand_active_lineage')
      .on(t.environment, t.lineageId)
      .where(sql`status in ('active','frozen')`),
    check(
      'brand_valid',
      sql`environment in ('test','live') and status in ('active','frozen','staging','transferred','erased') and length(btrim(name))>0 and version>0`,
    ),
    index('brand_list').on(t.workspaceId, t.environment, t.createdAt, t.id),
  ],
);

export const socialAccounts = pgTable(
  'social_accounts',
  {
    ...recordFields(),
    ...scopeFields(),
    brandId: uuid('brand_id').notNull(),
    network: text('network').notNull(),
    accountType: text('account_type', { enum: ['personal', 'organization'] })
      .notNull()
      .default('personal'),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    externalId: text('external_account_id'),
    disconnectedAt: timestamp('disconnected_at', { withTimezone: true }),
    behavior: text('behavior').notNull(),
    isDefault: boolean('is_default').notNull().default(true),
  },
  (t) => [
    foreignKey({
      name: 'fk_account_brand',
      columns: [t.workspaceId, t.environment, t.brandId],
      foreignColumns: [brands.workspaceId, brands.environment, brands.id],
    }),
    unique().on(t.workspaceId, t.environment, t.brandId, t.id),
    unique('social_external_identity').on(
      t.workspaceId,
      t.environment,
      t.network,
      t.externalId,
    ),
    check(
      'social_disconnect',
      sql`disconnected_at is null or (not active and not is_default)`,
    ),
    uniqueIndex('default_brand_network')
      .on(t.workspaceId, t.environment, t.brandId, t.network)
      .where(sql`is_default`),
    check(
      'account_type_valid',
      sql`account_type in ('personal','organization')`,
    ),
    check(
      'account_provider',
      sql`environment='test' and behavior in ('success','fail_permanent','fail_retryable_then_success','rate_limited','timeout_unknown','reconnect_required','processing') and network in ('x','bluesky','linkedin') and version>0 or (environment='live' and network in ('x','bluesky','linkedin') and account_type='personal' and external_account_id is not null and behavior='oauth' and version>0)`,
    ),
  ],
);
