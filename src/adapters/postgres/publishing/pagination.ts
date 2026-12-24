import { createHmac } from 'node:crypto';
import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  fail,
  type Filter,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import { hash, allowed, scopeFor, type Session } from './session.js';

type Position = { id: string; createdAt: Date };
type Columns = { id: AnyPgColumn; createdAt: AnyPgColumn };
type Read<T> = (
  where: SQL | undefined,
  order: SQL[],
  limit: number,
) => Promise<T[]>;

export function permittedBrands(s: Session, action: string, brandId: unknown) {
  return s.brands
    .filter(
      (b) =>
        (!brandId || b.id === brandId) && allowed(s, scopeFor(s, b.id), action),
    )
    .map((b) => b.id);
}
export function permittedAccounts(s: Session, publications = false) {
  return s.accounts
    .filter((a) => {
      const b = scopeFor(s, a.brandId);
      return (
        allowed(s, b, 'accounts:read', a.id) &&
        (!publications || allowed(s, b, 'publications:read', a.id))
      );
    })
    .map((a) => a.id);
}

type PageCommand = PublishingCommand<
  | 'list_posts'
  | 'list_media'
  | 'list_publications'
  | 'get_publication'
  | 'list_approvals'
  | 'brand_history'
  | 'list_webhooks'
  | 'list_deliveries'
>;
function navigation(s: Session, cmd: PageCommand) {
  const { limit = 20, cursor, ...filters }: Filter = cmd.body;
  const sign = (v: string) =>
    createHmac('sha256', s.cursorSecret)
      .update(
        hash([
          cmd.op,
          s.data.actor.apiKeyId,
          s.data.actor.environment,
          s.rules.map((g) => g.id).sort(),
          s.data.workspaces.map((w) => w.id).sort(),
          filters,
          v,
        ]),
      )
      .digest('base64url');
  const after = cursor?.split('.')[0];
  if (cursor && (!after || cursor !== after + '.' + sign(after)))
    fail('invalid_cursor', 400);
  return { limit, filters, after, sign };
}

export async function readPage<T extends Position>(
  s: Session,
  cmd: PageCommand,
  table: Columns,
  condition: SQL | undefined,
  read: Read<T>,
  check?: (row: T) => Promise<T | undefined>,
) {
  const { limit, filters, after, sign } = navigation(s, cmd);
  const stamp = sql`date_trunc('milliseconds',${table.createdAt} at time zone 'UTC')`;
  const order = [desc(stamp), desc(table.id)];
  const where = and(
    condition,
    filters.from ? gte(table.createdAt, new Date(filters.from)) : undefined,
    filters.to
      ? lt(table.createdAt, new Date(Date.parse(filters.to) + 1))
      : undefined,
  );
  let anchor: Position | undefined;
  if (after) {
    const [row] = await read(and(where, eq(table.id, after)), order, 1);
    if (!row || (check && !(await check(row)))) fail('invalid_cursor', 400);
    anchor = row;
  }
  const data: T[] = [];
  while (data.length <= limit) {
    const remaining = limit + 1 - data.length;
    const seek = anchor
      ? sql`(${stamp},${table.id}) < (${anchor.createdAt.toISOString()}::timestamp,${anchor.id}::uuid)`
      : undefined;
    const rows = await read(and(where, seek), order, remaining);
    for (const row of rows) {
      const item = check ? await check(row) : row;
      if (item) data.push(item);
    }
    if (rows.length < remaining) break;
    anchor = rows.at(-1);
  }
  const more = data.length > limit;
  if (more) data.pop();
  const last = data.at(-1);
  return {
    data,
    nextCursor: more && last ? last.id + '.' + sign(last.id) : null,
  };
}
