import { createRequire } from 'node:module';

// Usar el loader nativo de Node para que Vitest no cree copias de tokens DI
// al transformar un import ESM mientras Nest resuelve dependencias CommonJS.
const requireCompiled = createRequire(import.meta.url);

export const { ApiModule } = requireCompiled(
  '../../dist/api.module.js',
) as typeof import('../../dist/api.module.js');
export const { CheckReadiness } = requireCompiled(
  '../../dist/modules/operations/application/check-readiness.js',
) as typeof import('../../dist/modules/operations/application/check-readiness.js');
export const healthSchemas = requireCompiled(
  '../../dist/modules/operations/interfaces/health.schemas.js',
) as typeof import('../../dist/modules/operations/interfaces/health.schemas.js');

export const { createApiApplication } = requireCompiled(
  '../../dist/bootstrap/api.js',
) as typeof import('../../dist/bootstrap/api.js');
export const { createWorkerApplication } = requireCompiled(
  '../../dist/bootstrap/worker.js',
) as typeof import('../../dist/bootstrap/worker.js');
export const { DatabaseService } = requireCompiled(
  '../../dist/adapters/postgres/database.service.js',
) as typeof import('../../dist/adapters/postgres/database.service.js');
export const { runMigrations, prepareQueueSchema } = requireCompiled(
  '../../dist/adapters/postgres/migrate.js',
) as typeof import('../../dist/adapters/postgres/migrate.js');
export const { loadConfig } = requireCompiled(
  '../../dist/config/environment.js',
) as typeof import('../../dist/config/environment.js');
export const { AppLogger } = requireCompiled(
  '../../dist/observability/app-logger.js',
) as typeof import('../../dist/observability/app-logger.js');
export const { DIRECT_SDK } = requireCompiled(
  '../../dist/adapters/social-sdk/direct.module.js',
) as typeof import('../../dist/adapters/social-sdk/direct.module.js');
export type { DirectSdk } from '../../dist/adapters/social-sdk/direct.module.js';
export const { AccessStore, AccessError, KeyMaterial } = requireCompiled(
  '../../dist/modules/identity/application/access.js',
) as typeof import('../../dist/modules/identity/application/access.js');
export const { provision, provisioning } = requireCompiled(
  '../../dist/adapters/postgres/access/provisioning.js',
) as typeof import('../../dist/adapters/postgres/access/provisioning.js');
export const { recordCommercial, commercialCommand, claimLiveSlot } =
  requireCompiled(
    '../../dist/adapters/postgres/billing.js',
  ) as typeof import('../../dist/adapters/postgres/billing.js');

export const { Execution } = requireCompiled(
  '../../dist/adapters/postgres/publishing/execution.js',
) as typeof import('../../dist/adapters/postgres/publishing/execution.js');
export const { Scheduler } = requireCompiled(
  '../../dist/adapters/postgres/publishing/scheduler.js',
) as typeof import('../../dist/adapters/postgres/publishing/scheduler.js');
export const { SimulatedGateway } = requireCompiled(
  '../../dist/modules/publishing/domain/gateway.js',
) as typeof import('../../dist/modules/publishing/domain/gateway.js');
export const { BlueskyClient } = requireCompiled(
  '../../dist/adapters/social-sdk/bluesky.js',
) as typeof import('../../dist/adapters/social-sdk/bluesky.js');
export const { SocialClients } = requireCompiled(
  '../../dist/adapters/social-sdk/client.js',
) as typeof import('../../dist/adapters/social-sdk/client.js');
export const { LinkedInClient, hashtags } = requireCompiled(
  '../../dist/adapters/social-sdk/linkedin.js',
) as typeof import('../../dist/adapters/social-sdk/linkedin.js');
export const { XClient } = requireCompiled(
  '../../dist/adapters/social-sdk/x.js',
) as typeof import('../../dist/adapters/social-sdk/x.js');
export const { TokenStore, warnExpiring } = requireCompiled(
  '../../dist/adapters/postgres/publishing/tokens.js',
) as typeof import('../../dist/adapters/postgres/publishing/tokens.js');
export const { loadDirectSdk } = requireCompiled(
  '../../dist/adapters/social-sdk/direct.module.js',
) as typeof import('../../dist/adapters/social-sdk/direct.module.js');
export const { collectImages } = requireCompiled(
  '../../dist/adapters/postgres/publishing/images.js',
) as typeof import('../../dist/adapters/postgres/publishing/images.js');
export const webhookKeys = requireCompiled(
  '../../dist/adapters/postgres/publishing/webhook-keys.js',
) as typeof import('../../dist/adapters/postgres/publishing/webhook-keys.js');
export const { WebhookWorker } = requireCompiled(
  '../../dist/adapters/postgres/publishing/webhook-worker.js',
) as typeof import('../../dist/adapters/postgres/publishing/webhook-worker.js');
export const { webhookTransport } = requireCompiled(
  '../../dist/adapters/webhook-transport.js',
) as typeof import('../../dist/adapters/webhook-transport.js');
export const { operateTransfer } = requireCompiled(
  '../../dist/adapters/postgres/publishing/transfer.js',
) as typeof import('../../dist/adapters/postgres/publishing/transfer.js');
export const { purgeExpired } = requireCompiled(
  '../../dist/adapters/postgres/retention.js',
) as typeof import('../../dist/adapters/postgres/retention.js');
export const { LoopWatch } = requireCompiled(
  '../../dist/worker/loop-watch.js',
) as typeof import('../../dist/worker/loop-watch.js');
export const { RequestNotSent, pinnedFetch } = requireCompiled(
  '../../dist/adapters/social-sdk/transport.js',
) as typeof import('../../dist/adapters/social-sdk/transport.js');
export const { migrationDatabase } = requireCompiled(
  '../../dist/config/environment.js',
) as typeof import('../../dist/config/environment.js');
export const directoryClock = requireCompiled(
  '../../dist/adapters/postgres/access/directory.js',
) as typeof import('../../dist/adapters/postgres/access/directory.js');
export const { expireReviews } = requireCompiled(
  '../../dist/adapters/postgres/publishing/approvals.js',
) as typeof import('../../dist/adapters/postgres/publishing/approvals.js');
export const { initSentry, captureFailure, captureAlert, flushSentry } =
  requireCompiled(
    '../../dist/observability/sentry.js',
  ) as typeof import('../../dist/observability/sentry.js');
export const { imageSource } = requireCompiled(
  '../../dist/adapters/image-source.js',
) as typeof import('../../dist/adapters/image-source.js');
export const { operateReviewer } = requireCompiled(
  '../../dist/adapters/postgres/publishing/webauthn.js',
) as typeof import('../../dist/adapters/postgres/publishing/webauthn.js');
export const { operateErasure, erasureCommand } = requireCompiled(
  '../../dist/adapters/postgres/publishing/erasure.js',
) as typeof import('../../dist/adapters/postgres/publishing/erasure.js');
