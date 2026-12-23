import { ConfigurationError } from '../config/environment.js';
import { describeError } from '../observability/describe-error.js';

export function startupFailure(operation: string, error: unknown) {
  const reason =
    error instanceof ConfigurationError
      ? error.message
      : JSON.stringify(describeError(error));
  console.error(`${operation} failed. ${reason}`);
  process.exitCode = 1;
}
