import { DirectSdkModule } from '../../adapters/social-sdk/direct.module.js';
import { BlueskyClient } from '../../adapters/social-sdk/bluesky.js';
import { Consent } from './connect.contracts.js';
import { ConnectController } from './interfaces/connect.controller.js';
import { ConnectionFlow } from '../../adapters/postgres/publishing/connect.js';
import { WebAuthnReview } from '../../adapters/postgres/publishing/webauthn.js';
import { HumanReview } from './review.contracts.js';
import { ReviewController } from './interfaces/review.controller.js';
import { Publishing } from './publishing.contracts.js';
import { PostgresPublishing } from '../../adapters/postgres/publishing/service.js';
import { Module, type DynamicModule } from '@nestjs/common';
import { DatabaseModule } from '../../adapters/postgres/database.module.js';
import { DatabaseService } from '../../adapters/postgres/database.service.js';
import { AppLogger } from '../../observability/app-logger.js';

@Module({})
export class PublishingModule {
  static register(pepper: string): DynamicModule {
    return {
      module: PublishingModule,
      imports: [DatabaseModule, DirectSdkModule],
      controllers: [ReviewController, ConnectController],
      exports: [Publishing],
      providers: [
        {
          provide: Consent,
          inject: [DatabaseService, BlueskyClient, AppLogger],
          useFactory: (
            db: DatabaseService,
            client: BlueskyClient | null,
            logger: AppLogger,
          ) =>
            new ConnectionFlow(db, client, pepper, (error) =>
              logger.failure('Account connection failure', error),
            ),
        },
        {
          provide: HumanReview,
          inject: [DatabaseService],
          useFactory: (db: DatabaseService) => new WebAuthnReview(db),
        },
        {
          provide: Publishing,
          inject: [DatabaseService, BlueskyClient],
          useFactory: (db: DatabaseService, client: BlueskyClient | null) =>
            new PostgresPublishing(db, pepper, client),
        },
      ],
    };
  }
}
