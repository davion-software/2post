import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  unique,
  check,
  index,
  timestamp,
  integer,
  bigint,
  jsonb,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { users } from '../identity/identity.schema.js';
import { workspaces } from '../workspaces/workspaces.schema.js';
import { recordFields } from '../workspaces/brands.schema.js';

const date = (name: string) =>
  timestamp(name, { withTimezone: true }).notNull();
const amount = (name: string) =>
  bigint(name, { mode: 'number' }).notNull().default(0);
const limits = () => ({
  accounts: integer('accounts').notNull().default(0),
  publications: integer('publications').notNull().default(0),
  storageBytes: amount('storage_bytes'),
});
const capacity = sql`accounts>=0 and publications>=0 and storage_bytes>=0 and version>0`;
export const subscriptions = pgTable(
  'subscriptions',
  {
    ...recordFields(),
    ...limits(),
    ownerUserId: uuid('owner_user_id')
      .references(() => users.id)
      .notNull()
      .unique(),
    catalog: text('catalog').notNull().default('1.0'),
    plan: text('plan', { enum: ['Sandbox', 'Builder', 'Pro'] }).notNull(),
    anchor: date('anchor'),
    start: date('cycle_start'),
    end: date('cycle_end'),
    accountBlocks: integer('account_blocks').notNull().default(0),
    publicationBlocks: integer('publication_blocks').notNull().default(0),
    storageBlocks: integer('storage_blocks').notNull().default(0),
  },
  (t) => [
    unique().on(t.id, t.ownerUserId),
    check(
      'subscription_valid',
      sql`${capacity} and cycle_start<cycle_end and anchor<=cycle_start and plan in ('Sandbox','Builder','Pro') and account_blocks>=0 and storage_blocks>=0 and publication_blocks>=0`,
    ),
  ],
);
export const allocations = pgTable(
  'subscription_allocations',
  {
    ...recordFields(),
    ...limits(),
    workspaceId: uuid('workspace_id').notNull().unique(),
    ownerUserId: uuid('owner_user_id').notNull(),
    subscriptionId: uuid('subscription_id').notNull(),
    purchasedMicros: amount('purchased_micros'),
    bonusMicros: amount('bonus_micros'),
    activeAccounts: integer('active_accounts').notNull().default(0),
    occupiedBytes: amount('occupied_bytes'),
    reservedBytes: amount('reserved_bytes'),
    used: integer('used').notNull().default(0),
    reserved: integer('reserved').notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'fk_allocation_subscription',
      columns: [t.subscriptionId, t.ownerUserId],
      foreignColumns: [subscriptions.id, subscriptions.ownerUserId],
    }),
    foreignKey({
      name: 'fk_allocation_owner',
      columns: [t.workspaceId, t.ownerUserId],
      foreignColumns: [workspaces.id, workspaces.ownerUserId],
    }),
    index('allocation_subscription').on(t.subscriptionId),
    check(
      'allocation_valid',
      sql`${capacity} and bonus_micros>=0 and purchased_micros>=0 and active_accounts>=0 and occupied_bytes>=0 and reserved_bytes>=0 and used>=0 and reserved>=0`,
    ),
  ],
);

export const ledger = pgTable(
  'commercial_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: text('reference').notNull().unique(),
    fingerprint: text('fingerprint').notNull(),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id),
    workspaceId: uuid('workspace_id').references(() => workspaces.id),
    operation: text('operation').notNull(),
    amountCents: amount('amount_cents'),
    snapshot: jsonb('snapshot').notNull(),
    createdAt: date('created_at').defaultNow(),
  },
  (t) => [
    index('ledger_subscription').on(t.subscriptionId, t.createdAt),
    check('ledger_valid', sql`amount_cents>=0 and length(btrim(reference))>0`),
  ],
);
export const welcome = pgTable(
  'subscription_x_grants',
  {
    subscriptionId: uuid('subscription_id')
      .primaryKey()
      .references(() => subscriptions.id),
    paymentReference: text('payment_reference').notNull().unique(),
    amountMicros: bigint('amount_micros', { mode: 'number' })
      .notNull()
      .default(10000000),
    createdAt: date('created_at').defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'fk_welcome_payment',
      columns: [t.paymentReference],
      foreignColumns: [ledger.reference],
    }),
    check('single_welcome_amount', sql`amount_micros=10000000`),
  ],
);
