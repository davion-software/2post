import { startupFailure } from '../bootstrap/startup-failure.js';
import { createWorkerApplication } from '../bootstrap/worker.js';

void createWorkerApplication().catch((error: unknown) =>
  startupFailure('Worker startup', error),
);
