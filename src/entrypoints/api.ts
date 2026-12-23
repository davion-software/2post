import { createApiApplication } from '../bootstrap/api.js';
import { startupFailure } from '../bootstrap/startup-failure.js';
import { loadConfig } from '../config/environment.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApiApplication(config);
  try {
    await app.listen(config.values.PORT, config.values.HOST);
  } catch (error) {
    await app.close();
    throw error;
  }
}

void main().catch((error: unknown) => startupFailure('API startup', error));
