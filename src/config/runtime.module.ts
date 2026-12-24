import {
  Global,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppLogger } from '../observability/app-logger.js';
import { flushSentry } from '../observability/sentry.js';
import { AppConfig } from './environment.js';

@Global()
@Module({})
export class RuntimeModule implements OnApplicationShutdown {
  static register(config: AppConfig, logger: AppLogger): DynamicModule {
    return {
      module: RuntimeModule,
      providers: [
        { provide: AppConfig, useValue: config },
        { provide: AppLogger, useValue: logger },
      ],
      exports: [AppConfig, AppLogger],
    };
  }

  // Nest cierra los módulos globales al final, después de la cola y PostgreSQL.
  async onApplicationShutdown(): Promise<void> {
    await flushSentry();
  }
}
