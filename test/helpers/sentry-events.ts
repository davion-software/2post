import type { ErrorEvent } from '@sentry/core';

export const sentryEnvironment = {
  NODE_ENV: 'production',
  TWOPOST_STAGE: 'staging',
  API_KEY_PEPPER: 'b'.repeat(64),
  LOG_LEVEL: 'info',
  SENTRY_DSN: 'https://abc123@o1.ingest.example.test/456',
};

export function parseEnvelope(body: string) {
  return JSON.parse(body.split('\n')[2]!) as ErrorEvent;
}

// Lee los envíos que imprime sentry-stub.mts.
export function printedEvents(output: string) {
  return output
    .split('\n')
    .filter((line) => line.startsWith('SENTRY '))
    .map((line) => parseEnvelope(JSON.parse(line.slice(7)) as string));
}
