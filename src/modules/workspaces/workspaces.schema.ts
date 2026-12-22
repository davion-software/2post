import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  uuid,
  unique,
} from 'drizzle-orm/pg-core';
import { timestamps, users } from '../identity/identity.schema.js';

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'),
    ...timestamps(),
    version: bigint('version', { mode: 'bigint' })
      .notNull()
      .default(sql`1`),
  },
  (table) => [
    unique().on(table.id, table.ownerUserId),
    index('workspaces_owner_user_id_idx').on(table.ownerUserId),
    check(
      'workspaces_status_check',
      sql`${table.status} IN ('active', 'suspended', 'archived')`,
    ),
    check('workspaces_version_check', sql`${table.version} > 0`),
    check('workspaces_name_check', sql`length(btrim(${table.name})) > 0`),
  ],
);
