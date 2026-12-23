import {
  runMigrations,
  prepareQueueSchema,
} from '../adapters/postgres/migrate.js';
import { startupFailure } from '../bootstrap/startup-failure.js';
import { migrationDatabase } from '../config/environment.js';

async function main(): Promise<void> {
  const url = migrationDatabase();
  await runMigrations(url);
  if (process.env.NODE_ENV === 'production') await prepareQueueSchema(url);
  console.log('Migrations applied');
}

void main().catch((error: unknown) => startupFailure('Migration', error));
