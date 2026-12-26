import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import {
  TokenStore,
  warnExpiring,
} from '../adapters/postgres/publishing/tokens.js';
import { reliability } from '../adapters/postgres/reliability.js';
import { purgeExpired } from '../adapters/postgres/retention.js';
import { LoopWatch } from './loop-watch.js';
import { WebhookWorker } from '../adapters/postgres/publishing/webhook-worker.js';
import { collectImages } from '../adapters/postgres/publishing/images.js';
import { clock } from '../adapters/postgres/access/directory.js';
import { SocialClients } from '../adapters/social-sdk/client.js';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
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
  private lastWarning = 0;
  private async warnAccounts() {
    if (Date.now() - this.lastWarning < 60000) return;
    this.lastWarning = Date.now();
    await this.database.db.transaction(async (tx) =>
      warnExpiring(tx, await clock(tx)),
    );
  }
  private readonly closing = new AbortController();
  private nextPurge = 0;
  private purgeRun?: Promise<void>;
  private purge() {
    if (this.purgeRun || Date.now() < this.nextPurge) return;
    this.nextPurge = Date.now() + 3600000;
    this.purgeRun = purgeExpired(
      this.database,
      (error) => this.logger.failure('Retention failure', error),
      this.closing.signal,
    )
      .then((deleted) => {
        if (Object.keys(deleted).length) this.logger.retention(deleted);
      })
      .finally(() => {
        this.purgeRun = undefined;
      });
  }
  private nextRenewal = 0;
  private renewalRun?: Promise<void>;
  // Fuera del ciclo del planificador: una red lenta no debe retrasar los envíos.
  private renew() {
    if (!this.clients.networks.length) return;
    if (this.renewalRun || Date.now() < this.nextRenewal) return;
    this.nextRenewal = Date.now() + 3600000;
    const report = (error: unknown) =>
      this.logger.failure('Credential refresh failure', error);
    this.renewalRun = new TokenStore(this.database, this.clients)
      .keepAlive(report, this.closing.signal)
      .catch(report)
      .finally(() => {
        this.renewalRun = undefined;
      });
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
      .catch((error: unknown) =>
        this.logger.failure('Reliability report failure', error),
      )
      .finally(() => {
        this.reportRun = undefined;
      });
  }
  private readonly webhookRuns = new Set<Promise<void>>();
  private readonly watch = new LoopWatch();
  private health?: Server;
  private heartbeat?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private boss?: PgBoss;
  constructor(
    private database: DatabaseService,
    private config: AppConfig,
    private logger: AppLogger,
    private clients: SocialClients,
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
    const reportError = (error: unknown) =>
      this.logger.failure('Publication worker failure', error);
    const live = this.clients.networks.length > 0;
    if (live)
      await new TokenStore(this.database, this.clients).restorePermissions(
        (error) => this.logger.failure('Credential restore failure', error),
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
        reportError: (error) =>
          this.logger.failure('Credential refresh failure', error),
      },
      this.clients,
    );
    const schedulers: Scheduler[] = [];
    const environments: Job['environment'][] = live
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
              const result = await executor
                .run(job.data, this.closing.signal)
                .catch((error: unknown) => {
                  // pg-boss reintenta el trabajo sin informar del error.
                  reportError(error);
                  throw error;
                });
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
      this.purge();
      this.renew();
      if (hooks) this.deliver(hooks);
      if (!this.running)
        this.running = this.watch
          .track(
            Promise.all([
              ...schedulers.map((s) => s.tick().catch(reportError)),
              this.cleanMedia().catch((error: unknown) =>
                this.logger.failure('Media cleanup failure', error),
              ),
              this.warnAccounts().catch((error: unknown) =>
                this.logger.failure('Account warning failure', error),
              ),
            ]),
          )
          .then(() => undefined)
          .finally(() => {
            this.running = undefined;
          });
    };
    if (settings.PUBLIC_ORIGIN) {
      const health = (this.health = createServer((req, res) => {
        const known = req.method === 'GET' && req.url === '/health/live';
        const status = this.watch.stalled ? 503 : 200;
        res.writeHead(known ? status : 404, { 'cache-control': 'no-store' });
        res.end();
      }));
      health.listen(settings.PORT, settings.HOST);
      await once(health, 'listening');
    }
    this.heartbeat = setInterval(() => {
      void this.database
        .ping()
        .catch((error: unknown) =>
          this.logger.failure('Worker database probe failure', error),
        );
    }, settings.WORKER_HEALTH_INTERVAL_MS);
    this.timer = setInterval(tick, settings.WORKER_INTERVAL_MS);
    tick();
    this.logger.log('Worker started', 'Worker');
  }
  private deliver(hooks: WebhookWorker) {
    const run = this.watch
      .track(hooks.tick())
      .catch((error: unknown) =>
        this.logger.failure('Webhook worker failure', error),
      )
      .finally(() => this.webhookRuns.delete(run));
    this.webhookRuns.add(run);
  }
  async onModuleDestroy() {
    this.health?.close();
    clearInterval(this.heartbeat);
    clearInterval(this.timer);
    this.closing.abort();
    // El planificador usa la cola. El resto puede cerrar a la vez dentro del plazo del alojamiento.
    await this.running;
    await Promise.all([
      ...this.webhookRuns,
      this.reportRun,
      this.purgeRun,
      // Cortar una renovación a medias obligaría a reconectar la cuenta.
      this.renewalRun,
      this.boss?.stop({ graceful: true, timeout: 35000 }),
    ]);
  }
}
