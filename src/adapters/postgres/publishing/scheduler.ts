import { expireReviews } from './approvals.js';
import { sql } from 'drizzle-orm';
import { fromDrizzle, type PgBoss } from 'pg-boss';
import type { DatabaseService } from '../database.service.js';
import type { Execution, Job } from './execution.js';
import { queueMetrics } from '../../../observability/metrics.js';
import type { AppLogger } from '../../../observability/app-logger.js';

const queue = 'test-publication';
export const queueFor = (env: Job['environment']) =>
  env === 'live' ? 'live-publication' : queue;
const pending = sql`p.status in ('queued','scheduled','retry_scheduled')`;
const activeBrand = sql`exists(select 1 from brands b where b.id=p.brand_id and b.status='active')`;
const availableAt = sql`coalesce(p.next_attempt_at,p.scheduled_at,p.created_at)`;
const due = sql`${pending} and ${activeBrand} and ${availableAt}<=statement_timestamp()`;

export class Scheduler {
  private metrics = queueMetrics();
  private previousBudgetBand = 0;
  private lastWarning = 0;
  private lastCleanup = 0;
  constructor(
    private db: DatabaseService,
    private boss: PgBoss,
    private executor: Execution,
    private logger: AppLogger,
    private grace: number,
    private environment: Job['environment'] = 'test',
  ) {}
  async enqueue() {
    return this.db.db.transaction(async (tx) => {
      // Una señal perdida se repone desde el estado autorizado, incluso sin fila de outbox.
      const jobs = await tx.execute<
        Job & { accountId: string; priority: number }
      >(sql`
 with due as (
 select p.id,p.workspace_id,p.brand_id,p.social_account_id,p.environment,p.version,p.status, coalesce(jsonb_typeof(p.snapshot->'image')='object',false) as image, ${availableAt} as due_at from publications p left join outbox o on o.publication_id=p.id and o.version=p.version
 where p.environment=${this.environment} and ${due} and (o.sent_at is null or o.sent_at<clock_timestamp()-interval '10 seconds')
 order by ${availableAt},p.id limit 100 for update of p skip locked
 ), signalled as (
 insert into outbox(workspace_id,environment,brand_id,publication_id,version,event_type,available_at,sent_at)
 select workspace_id,environment,brand_id,id,version,'publication.'||status,clock_timestamp(),clock_timestamp() from due
 on conflict(publication_id,version) do update set sent_at=excluded.sent_at,updated_at=clock_timestamp()
 returning publication_id,version)
 select d.id,d.workspace_id as "workspaceId",d.version::int,d.environment,d.image,d.social_account_id as "accountId",
  (1-row_number() over(partition by d.social_account_id order by d.due_at,d.id))::int as priority
 from due d join signalled o on o.publication_id=d.id and o.version=d.version
 order by d.due_at,d.id`);
      for (const { accountId, priority, ...job } of jobs.rows)
        await this.boss.send(queueFor(this.environment), job, {
          db: fromDrizzle(tx, sql),
          group: { id: accountId },
          priority,
          retryLimit: 0,
          expireInSeconds: 120,
        });
      return jobs.rows.length;
    });
  }
  async tick() {
    const db = this.db.db;
    const { rows } = await db.execute<{ id: string }>(
      sql`select publication_id as id from publication_attempts where environment=${this.environment} and finished_at is null and lease_until<=clock_timestamp() order by lease_until limit 100`,
    );
    this.metrics.expired.record(rows.length, { environment: this.environment });
    for (const row of rows)
      await this.executor.recover(row.id, this.environment);
    const overdue =
      await db.execute<Job>(sql`select id,workspace_id as "workspaceId",version::int,environment
 from publications p where environment=${this.environment} and ${pending} and ${activeBrand}
 and submission_generation=1 and scheduled_at < clock_timestamp()-${this.grace}*interval '1 second'
 and not exists(select 1 from publication_attempts where publication_id=p.id and dispatch_started_at is not null)
 order by scheduled_at limit 100`);
    for (const job of overdue.rows) await this.executor.expire(job);
    await this.enqueue();
    await this.observe();
    if (Date.now() - this.lastCleanup >= 60000) {
      await db.execute(sql`update connect_sessions set status='expired',sealed_attempt=null,state_digest=null,browser_digest=null,updated_at=clock_timestamp(),version=version+1
        where id in (select id from connect_sessions where environment=${this.environment} and status in ('pending','starting','authorizing','exchanging') and expires_at<=clock_timestamp()
        order by expires_at limit 100 for update skip locked)`);
      await db.transaction((tx) => expireReviews(tx, this.environment));
      this.lastCleanup = Date.now();
    }
    await this.observeBudget();
  }
  private async observe() {
    const { rows } = await this.db.db.execute<{
      depth: number;
      due: number;
      age: number;
      alerts: number;
    }>(sql`
 select count(*) filter(where ${pending})::int depth,
 count(*) filter(where ${due})::int due,
 coalesce(max(extract(epoch from statement_timestamp()-${availableAt})) filter(where ${due}),0)::float8 age,
 count(*) filter(where p.status='unknown')::int alerts
 from publications p where p.environment=${this.environment}
 and (${pending} or (p.status='unknown' and p.updated_at>statement_timestamp()-interval '1 minute'))`);
    const data = rows[0]!;
    this.metrics.depth.record(data.depth, { environment: this.environment });
    this.metrics.due.record(data.due, { environment: this.environment });
    this.metrics.age.record(data.age, { environment: this.environment });
    if (
      (data.age > 60 || data.alerts) &&
      Date.now() - this.lastWarning >= 60000
    ) {
      this.lastWarning = Date.now();
      this.logger.warn(
        'Revisar publicaciones retrasadas o inciertas',
        'Worker',
      );
    }
  }
  private async observeBudget() {
    const { rows } = await this.db.db.execute<{
      amount: number;
      limit: number;
    }>(
      this.environment === 'test'
        ? sql`
    select coalesce(sum(l.provider_micros),0)::float8 amount,least(b.funded_micros,b.ceiling_micros)::float8 as "limit"
    from simulation_provider_budget b left join simulation_ledger l on l.environment='test'
    where b.app='test:x' group by b.id`
        : sql`
    select amount,amount+least(funded_micros-spent_micros-reserved_micros,monthly_ceiling_micros-amount)::float8 as "limit"
    from (select *,(reserved_micros+case when month_start>=date_trunc('month',now(),'UTC') then month_spent_micros else 0 end)::float8 amount
    from provider_budgets where network='x') b`,
    );
    const current = rows[0];
    if (!current) return;
    const band =
      current.amount >= current.limit
        ? 4
        : [45000000, 72000000, 90000000].filter((v) => current.amount >= v)
            .length;
    if (band > this.previousBudgetBand)
      this.logger.warn(
        (this.environment === 'test'
          ? 'Presupuesto simulado de X · '
          : 'Presupuesto de X · ') +
          (band === 4
            ? 'tope alcanzado'
            : 'umbral USD ' + [0, 45, 72, 90][band]),
        'Worker',
      );
    this.previousBudgetBand = band;
  }
}
