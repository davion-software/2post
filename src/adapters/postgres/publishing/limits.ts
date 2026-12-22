import { sql } from 'drizzle-orm';
import type { Tx } from '../access/directory.js';
import { fail } from '../../../modules/publishing/publishing.contracts.js';

export async function take(tx: Tx, key: string, limit: number) {
  const { rows } = await tx.execute<{ used: number; reset: Date }>(sql`
 insert into rate_limit_buckets(bucket,window_start,used)
 values(${key},date_trunc('minute',clock_timestamp()),1)
 on conflict(bucket) do update set
 used=case when rate_limit_buckets.window_start<excluded.window_start then 1 else least(rate_limit_buckets.used+1,${limit + 1}) end,
 window_start=excluded.window_start,updated_at=clock_timestamp(),version=rate_limit_buckets.version+1
 returning used,window_start+interval '1 minute' as reset`);
  return rows[0]!.used > limit ? new Date(rows[0]!.reset) : null;
}
export async function apiLimit(
  tx: Tx,
  principal: { apiKeyId: string; environment: string; home: string },
  workspace: string,
  publish: boolean,
  alreadyCounted = false,
) {
  const prefix = principal.environment + ':';
  const rules: [string, number][] = [];
  if (!alreadyCounted) rules.push(['key:' + principal.apiKeyId, 120]);
  if (!alreadyCounted || workspace !== principal.home)
    rules.push(['workspace:' + workspace, 300]);
  if (publish) rules.push(['publish:' + principal.apiKeyId, 30]);
  for (const [name, limit] of rules) {
    const reset = await take(tx, prefix + name, limit);
    if (reset)
      fail('rate_limited', 429, {
        limit,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil((+reset - Date.now()) / 1000)),
      });
  }
}
