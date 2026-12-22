import { sql, type SQL } from 'drizzle-orm';
import { incidentCounts } from './incidents.js';
import { z } from 'zod';
import type { Tx } from './access/directory.js';
import type { DatabaseService } from './database.service.js';

export const reliabilityCommand = z.strictObject({
  operation: z.literal('reliability'),
  environment: z.enum(['test', 'live']),
});
type Environment = z.infer<typeof reliabilityCommand>['environment'];

function ratio(hits: number, samples: number) {
  return {
    hits,
    samples,
    ratio: samples ? hits / samples : null,
    insufficient: samples < 100,
  };
}
function histogram(value: SQL) {
  return sql`json_build_object(
 'samples',count(${value}),'insufficient',count(${value})<100,
 'min',min(${value}),'p95',percentile_disc(0.95) within group(order by ${value}),
 'p99',percentile_disc(0.99) within group(order by ${value}),'max',max(${value}),
 'le1000',count(*) filter(where ${value}<=1000),
 'le5000',count(*) filter(where ${value}<=5000),
 'le30000',count(*) filter(where ${value}<=30000))`;
}
type Cohort = {
  network: string | null;
  samples: number;
  published: number;
  excluded: number;
  missed: number;
  failed: number;
  dispatched: number;
  uncertain: number;
  early: number;
  unknown: number;
  late: number;
  scheduledMs: unknown;
  immediateMs: unknown;
  retriedMs: unknown;
  providerMs: unknown;
};
async function cohorts(tx: Tx, environment: Environment) {
  const { rows } = await tx.execute<Cohort>(sql`
 with candidates as (
   select id from publications where environment=${environment} and first_outcome_at>=now()-interval '28 days'
   union select id from publications where environment=${environment} and status='unknown'
   union select publication_id from publication_attempts where environment=${environment} and dispatch_started_at>=now()-interval '28 days'
   union select publication_id from publication_attempts where environment=${environment} and outcome='published' and finished_at>=now()-interval '7 days'
 ), attempts as (
   select publication_id,min(dispatch_started_at) as first_dispatch,
    (array_agg(scheduled_for order by dispatch_started_at,claimed_at))[1] as scheduled,
    count(*) as dispatched, bool_or(outcome='unknown') as uncertain,
    count(*) filter(where dispatch_started_at<scheduled_for and dispatch_started_at>=now()-interval '7 days') as early,
    max(finished_at) filter(where outcome='published') as success,
    max(dispatch_started_at) filter(where outcome='published') as successful_dispatch
   from publication_attempts join candidates c on c.id=publication_id
   where environment=${environment} and dispatch_started_at is not null
   group by publication_id
 ), destinations as (
   select p.network,p.status,p.error_attribution,p.late,a.early,a.dispatched,a.uncertain,
    p.first_outcome_at >= now()-interval '28 days' and p.status<>'cancelled' as cohort,
    a.first_dispatch>=now()-interval '28 days' as sent,
    case when a.first_dispatch>=now()-interval '7 days' then
       extract(epoch from a.first_dispatch-a.scheduled)*1000 end as delay,
    case when a.scheduled is null and a.success>=now()-interval '7 days' and p.status='published'
       then extract(epoch from a.success-p.created_at)*1000 end as latency,
    case when a.success>=now()-interval '7 days' then
       extract(epoch from a.success-a.successful_dispatch)*1000 end as provider
   from candidates c join publications p on p.id=c.id left join attempts a on a.publication_id=p.id
   where p.environment=${environment}
 )
 select network,count(*) filter(where cohort)::int samples,
   count(*) filter(where cohort and status='published')::int published,
   count(*) filter(where cohort and status='failed')::int failed,
   count(*) filter(where cohort and status='failed' and error_attribution in ('provider','account','content'))::int excluded,
   count(*) filter(where cohort and status='missed')::int missed,
   count(*) filter(where status='unknown')::int unknown,
   count(*) filter(where sent)::int dispatched,
   count(*) filter(where sent and uncertain)::int uncertain,
   count(*) filter(where delay is not null and late)::int late,
   coalesce(sum(early),0)::int early,
   ${histogram(sql`delay`)} as "scheduledMs",
   ${histogram(sql`case when dispatched=1 then latency end`)} as "immediateMs",
   ${histogram(sql`case when dispatched>1 then latency end`)} as "retriedMs",
   ${histogram(sql`provider`)} as "providerMs"
 from destinations group by grouping sets ((network),())`);
  return rows;
}
function summarize(row: Cohort) {
  const {
    network: _network,
    samples,
    published,
    excluded,
    dispatched,
    uncertain,
    ...rest
  } = row;
  return {
    ...rest,
    gross: ratio(published, samples),
    platform: ratio(published, samples - excluded),
    uncertain: ratio(uncertain, dispatched),
  };
}
async function webhooks(tx: Tx, environment: Environment) {
  const { rows } = await tx.execute<{
    samples: number;
    delivered: number;
    pending: number;
    disabled: number;
    deliveryMs: unknown;
  }>(sql`
 with events as (
 select d.status,d.replay_number=0 and h.status<>'disabled'
   and e.created_at between now()-interval '7 days' and now()-interval '5 minutes' as eligible,
   extract(epoch from d.delivered_at-e.created_at)*1000 as latency
 from webhook_deliveries d join webhook_endpoints h on h.id=d.endpoint_id
 join public_events e on e.id=d.event_id where d.environment=${environment}
 and (e.created_at>=now()-interval '7 days' or d.status in ('pending','retry','delivering'))
 )
 select count(*) filter(where eligible)::int samples,
 count(*) filter(where eligible and latency<=300000)::int delivered,
 count(*) filter(where status in ('pending','retry','delivering'))::int pending,
 (select count(*)::int from webhook_endpoints where environment=${environment} and status='disabled') disabled,
 ${histogram(sql`case when eligible then latency end`)} as "deliveryMs"
 from events`);
  const { samples, delivered, ...other } = rows[0]!;
  return { ...other, onTime: ratio(delivered, samples) };
}
async function queue(tx: Tx, environment: Environment) {
  const { rows } = await tx.execute<{
    at: string;
    since: string | null;
    depth: number;
    due: number;
    hold: boolean;
    oldestSeconds: number;
    expired: number;
  }>(sql`
 with backlog as (
   select coalesce(p.next_attempt_at,p.scheduled_at,p.created_at) as due
   from publications p join brands b on p.brand_id=b.id
   where p.environment=${environment} and b.status='active' and p.status in ('scheduled','queued','retry_scheduled')
 )
 select exists(select 1 from restore_sessions where environment=${environment} and released_at is null) hold, now() as at,(select min(created_at) from publications where environment=${environment}) as since,
 count(*)::int depth,count(*) filter(where due<=now())::int due,
 greatest(0,extract(epoch from now()-min(due)))::float8 as "oldestSeconds",
 (select count(*)::int from publication_attempts where environment=${environment} and finished_at is null and lease_until<=now()) expired
 from backlog`);
  const { at, since, ...backlog } = rows[0]!;
  return {
    ...backlog,
    at: new Date(at),
    since: since ? new Date(since) : null,
  };
}
function windowCoverage(at: Date, since: Date | null, days: number) {
  const duration = days * 86400000;
  const observed = since ? Math.max(0, Math.min(duration, +at - +since)) : 0;
  return {
    days,
    observedMs: observed,
    percent: (100 * observed) / duration,
    partial: observed < duration,
  };
}
export function reliability(
  database: DatabaseService,
  environment: Environment,
) {
  return database.db.transaction(
    async (tx) => {
      const { at, since, ...backlog } = await queue(tx, environment);
      const hooks = await webhooks(tx, environment);
      const groups = await cohorts(tx, environment);
      const total = summarize(groups.find((row) => row.network === null)!);
      const openIncidents = await incidentCounts(tx, environment);
      const alerts = [];
      if (openIncidents.early) alerts.push('early_dispatch');
      if (total.unknown) alerts.push('unknown');
      if (openIncidents.missed) alerts.push('missed');
      if (backlog.oldestSeconds > 60) alerts.push('overdue');
      if (backlog.expired) alerts.push('expired_lease');
      if (backlog.hold) alerts.push('restore_hold');
      if (hooks.disabled) alerts.push('webhook_disabled');
      return {
        at,
        environment,
        windows: [7, 28].map((days) => windowCoverage(at, since, days)),
        queue: backlog,
        webhooks: hooks,
        alerts,
        openIncidents,
        total,
        networks: Object.fromEntries(
          groups
            .filter((row) => row.network)
            .map((row) => [row.network, summarize(row)]),
        ),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
