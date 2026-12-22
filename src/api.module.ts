import { PublishingModule } from './modules/publishing/publishing.module.js';
import { Module, type DynamicModule } from '@nestjs/common';
import { DirectSdkModule } from './adapters/social-sdk/direct.module.js';
import type { AppConfig } from './config/environment.js';
import { RuntimeModule } from './config/runtime.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { OperationsModule } from './modules/operations/operations.module.js';
import type { AppLogger } from './observability/app-logger.js';

@Module({})
export class ApiModule {
  static register(config: AppConfig, logger: AppLogger): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        RuntimeModule.register(config, logger),
        DirectSdkModule,
        OperationsModule,
        ...(config.values.API_KEY_PEPPER
          ? [
              IdentityModule.register(
                config.values.API_KEY_PEPPER,
                PublishingModule.register(config.values.API_KEY_PEPPER),
              ),
            ]
          : []),
      ],
    };
  }
}
