import { Module, type DynamicModule } from '@nestjs/common';
import { DatabaseModule } from '../../adapters/postgres/database.module.js';
import { DatabaseService } from '../../adapters/postgres/database.service.js';
import { PostgresAccess } from '../../adapters/postgres/access/management.js';
import {
  AccessService,
  AccessStore,
  KeyMaterial,
} from './application/access.js';
import { AppLogger } from '../../observability/app-logger.js';
import {
  ContextController,
  ContextLog,
} from './interfaces/context.controller.js';

@Module({})
export class IdentityModule {
  static register(pepper: string, publishing: DynamicModule): DynamicModule {
    return {
      module: IdentityModule,
      imports: [DatabaseModule, publishing],
      controllers: [ContextController],
      providers: [
        {
          provide: ContextLog,
          inject: [AppLogger],
          useFactory: (logger: AppLogger): ContextLog => ({
            mcp: logger.mcp.bind(logger),
            failure: (requestId, cause) =>
              logger.failure('Request failure', cause, requestId),
          }),
        },
        {
          provide: AccessStore,
          inject: [DatabaseService],
          useFactory: (db: DatabaseService) =>
            new PostgresAccess(db, new KeyMaterial(pepper)),
        },
        {
          provide: AccessService,
          inject: [AccessStore],
          useFactory: (store: AccessStore) => new AccessService(store),
        },
      ],
    };
  }
}
