import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { TokenStore } from '../adapters/postgres/publishing/tokens.js';
import { reliability } from '../adapters/postgres/reliability.js';
import { WebhookWorker } from '../adapters/postgres/publishing/webhook-worker.js';
import { collectImages } from '../adapters/postgres/publishing/images.js';
import { clock } from '../adapters/postgres/access/directory.js';
import { BlueskyClient } from '../adapters/social-sdk/bluesky.js';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { DatabaseService } from '../adapters/postgres/database.service.js';
import { AppConfig } from '../config/environment.js';
import { AppLogger } from '../observability/app-logger.js';
import {
  Execution,
  type Job,
} from '../adapters/postgres/publishing/execution.js';
import {
  Scheduler,
  queueFor,
} from '../adapters/postgres/publishing/scheduler.js';
import { SimulatedGateway } from '../modules/publishing/domain/gateway.js';

@Injectable()
export class WorkerService implements OnModuleDestroy {
  private lastCleanup = 0;
  private async cleanMedia() {
    if (Date.now() - this.lastCleanup < 60000) return;
    // Las cargas están disponibles aunque no haya un adaptador de publicación activo.
    for (const environment of ['test', 'live'] as const)
      await this.database.db.transaction(async (tx) =>
        collectImages(tx, environment, await clock(tx)),
      );
    this.lastCleanup = Date.now();
  }
  private nextReport = 0;
  private reportRun?: Promise<void>;
  private observe() {
    if (this.reportRun || Date.now() < this.nextReport) return;
    this.nextReport = Date.now() + 60000;
    this.reportRun = Promise.all(
      (['test', 'live'] as const).map(async (environment) => {
        const start = performance.now();
        const report = await reliability(this.database, environment);
        this.logger.reliability(report, performance.now() - start);
      }),
    )
      .then(() => undefined)
      .catch(() => this.logger.error('Reliability report failure'))
      .finally(() => {
        this.reportRun = undefined;
      });
  }
  private webhookRun?: Promise<void>;
  private health?: Server;
  private heartbeat?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private boss?: PgBoss;
  constructor(
    private database: DatabaseService,
    private config: AppConfig,
    private logger: AppLogger,
    @Inject(BlueskyClient) private client: BlueskyClient | null,
  ) {}
  async start() {
    await this.database.ping();
    const settings = this.config.values;
    const boss = (this.boss = new PgBoss({
      connectionString: settings.DATABASE_URL,
      schedule: false,
      migrate: settings.NODE_ENV !== 'production',
      createSchema: settings.NODE_ENV !== 'production',
    }));
    const reportError = () => this.logger.error('Publication worker failure');
    if (this.client)
      await new TokenStore(this.database, this.client).restorePermissions(
        reportError,
      );
    boss.on('error', reportError);
    await boss.start();

    const executor = new Execution(
      this.database,
      new SimulatedGateway(),
      {
        grace: settings.SCHEDULE_GRACE_SECONDS,
        late: settings.SCHEDULE_LATE_SECONDS,
        perMinute: settings.PROVIDER_CREATES_PER_MINUTE,
        reportError,
      },
      this.client,
    );
    const schedulers: Scheduler[] = [];
    const environments: Job['environment'][] = this.client
      ? ['test', 'live']
      : ['test'];
    for (const environment of environments) {
      const queue = queueFor(environment);
      await boss.createQueue(queue);
      const scheduler = new Scheduler(
        this.database,
        boss,
        executor,
        this.logger,
        settings.SCHEDULE_GRACE_SECONDS,
        environment,
      );
      schedulers.push(scheduler);
      await boss.work<Job>(
        queue,
        {
          batchSize: 8,
          groupConcurrency: 1,
          pollingIntervalSeconds: 0.5,
          burstWhenBatchFull: true,
        },
        async (jobs) => {
          await Promise.all(
            jobs.map(async (job) => {
              if (job.data.environment !== environment) return;
              const result = await executor.run(job.data);
              if (result)
                this.logger.job({
                  ...result,
                  environment,
                  jobId: job.id,
                  workspaceId: job.data.workspaceId,
                  publicationId: job.data.id,
                });
            }),
          );
        },
      );
    }
    const hooks = settings.API_KEY_PEPPER
      ? new WebhookWorker(this.database, settings.API_KEY_PEPPER)
      : null;
    const tick = () => {
      this.observe();
      if (hooks && !this.webhookRun)
        this.webhookRun = hooks
          .tick()
          .catch(() => {
            this.logger.error('Webhook worker failure');
          })
          .finally(() => {
            this.webhookRun = undefined;
          });
      if (!this.running)
        this.running = Promise.all([
          ...schedulers.map((s) => s.tick().catch(reportError)),
          this.cleanMedia().catch(reportError),
        ])
          .then(() => undefined)
          .finally(() => {
            this.running = undefined;
          });
    };
    if (settings.PUBLIC_ORIGIN) {
      const health = (this.health = createServer((req, res) => {
        res.writeHead(
          req.method === 'GET' && req.url === '/health/live' ? 200 : 404,
          { 'cache-control': 'no-store' },
        );
        res.end();
      }));
      health.listen(settings.PORT, settings.HOST);
      await once(health, 'listening');
    }
    this.heartbeat = setInterval(() => {
      void this.database.ping().catch(reportError);
    }, settings.WORKER_HEALTH_INTERVAL_MS);
    this.timer = setInterval(tick, settings.WORKER_INTERVAL_MS);
    tick();
    this.logger.log('Worker started', 'Worker');
  }
  async onModuleDestroy() {
    this.health?.close();
    clearInterval(this.heartbeat);
    clearInterval(this.timer);
    await this.running;
    await this.webhookRun;
    await this.reportRun;
    await this.boss?.stop({ graceful: true, timeout: 35000 });
  }
}
