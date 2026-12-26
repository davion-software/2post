import {
  operateTransfer,
  transferCommand,
} from '../adapters/postgres/publishing/transfer.js';
import {
  restoreCommand,
  operateRestore,
} from '../adapters/postgres/publishing/restore.js';
import {
  erasureCommand,
  operateErasure,
} from '../adapters/postgres/publishing/erasure.js';
import { PublishingError } from '../modules/publishing/publishing.contracts.js';
import { errorMessage } from '../modules/publishing/errors.contracts.js';
import { operateReviewer } from '../adapters/postgres/publishing/webauthn.js';
import { reviewerCommand } from '../modules/publishing/review.contracts.js';
import {
  commercialCommand,
  recordCommercial,
} from '../adapters/postgres/billing.js';
import {
  reliability,
  reliabilityCommand,
} from '../adapters/postgres/reliability.js';
import {
  incidentCommand,
  operateIncident,
} from '../adapters/postgres/incidents.js';
import { readFileSync } from 'node:fs';
import { DatabaseService } from '../adapters/postgres/database.service.js';
import { loadConfig } from '../config/environment.js';
import { AppLogger } from '../observability/app-logger.js';
import { KeyMaterial } from '../modules/identity/application/access.js';
import {
  provision,
  provisioning,
} from '../adapters/postgres/access/provisioning.js';

// Herramienta privada. La autenticación del operador corresponde al rol PostgreSQL.
async function main() {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: process.env.OPERATOR_DATABASE_URL,
  });
  const pepper = config.values.API_KEY_PEPPER;
  if (!pepper) throw new Error('configuration');
  const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
  const database = new DatabaseService(
    config,
    new AppLogger(config, 'operator'),
  );
  try {
    const incident = incidentCommand.safeParse(input);
    if (incident.success) {
      process.stdout.write(
        JSON.stringify(await operateIncident(database, incident.data)) + '\n',
      );
      return;
    }
    const restore = restoreCommand.safeParse(input);
    if (restore.success) {
      process.stdout.write(
        JSON.stringify(await operateRestore(database, restore.data)) + '\n',
      );
      return;
    }
    const erasure = erasureCommand.safeParse(input);
    if (erasure.success) {
      process.stdout.write(
        JSON.stringify(await operateErasure(database, erasure.data)) + '\n',
      );
      return;
    }
    const report = reliabilityCommand.safeParse(input);
    if (report.success) {
      process.stdout.write(
        JSON.stringify(await reliability(database, report.data.environment)) +
          '\n',
      );
      return;
    }
    const commercial = commercialCommand.safeParse(input);
    const reviewer = reviewerCommand.safeParse(input);
    const transfer = transferCommand.safeParse(input);
    if (transfer.success) {
      process.stdout.write(
        JSON.stringify(await operateTransfer(database, transfer.data)) + '\n',
      );
      return;
    }
    const result = reviewer.success
      ? await operateReviewer(database, reviewer.data)
      : commercial.success
        ? await recordCommercial(database, commercial.data)
        : await provision(
            database,
            new KeyMaterial(pepper),
            provisioning.parse(input),
          );
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    await database.onApplicationShutdown();
  }
}
void main().catch((error: unknown) => {
  if (
    error instanceof PublishingError &&
    (error.code === 'transfer_identity_conflict' ||
      error.code.startsWith('erasure_'))
  ) {
    console.error(
      JSON.stringify({
        code: error.code,
        ...(error.code.startsWith('erasure_')
          ? { message: errorMessage(error.code) }
          : {}),
      }),
    );
    process.exitCode = 1;
    return;
  }
  if (
    error instanceof PublishingError &&
    error.code === 'storage_limit_exceeded' &&
    error.details
  ) {
    const { requiredBytes, availableBytes, deficitBytes } = error.details;
    console.error(
      JSON.stringify({
        code: error.code,
        requiredBytes,
        availableBytes,
        deficitBytes,
      }),
    );
    process.exitCode = 1;
    return;
  }
  console.error(
    'No se pudo completar la operación. Verifica la configuración, el acceso y los datos de entrada.',
  );
  process.exitCode = 1;
});
