import {
  runMigrations,
  prepareQueueSchema,
} from '../adapters/postgres/migrate.js';
import { databaseUrl } from '../config/environment.js';

async function main(): Promise<void> {
  const url = databaseUrl.parse(process.env.DATABASE_URL);
  await runMigrations(url);
  if (process.env.NODE_ENV === 'production') await prepareQueueSchema(url);
  console.log('Migrations applied');
}

void main().catch(() => {
  console.error(
    'Migration failed. Check configuration and database availability.',
  );
  process.exitCode = 1;
});
