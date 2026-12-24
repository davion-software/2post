import { ConfigurationError } from '../config/environment.js';
import { describeError } from '../observability/describe-error.js';
import { captureFailure, flushSentry } from '../observability/sentry.js';

export async function startupFailure(
  operation: string,
  error: unknown,
): Promise<void> {
  const reason =
    error instanceof ConfigurationError
      ? error.message
      : JSON.stringify(describeError(error));
  console.error(`${operation} failed. ${reason}`);
  process.exitCode = 1;
  captureFailure(operation, error);
  await flushSentry();
}
