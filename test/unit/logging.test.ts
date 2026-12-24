import { Writable } from 'node:stream';
import { expect, it } from 'vite-plus/test';
import { loadConfig, AppLogger } from '../helpers/compiled.js';

it('does not serialize raw exceptions into application logs', () => {
  let output = '';
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      output += String(chunk);
      callback();
    },
  });
  const logger = new AppLogger(
    loadConfig({
      DATABASE_URL: 'postgresql://user:password-secret@localhost/test',
    }),
    'api',
    destination,
  );
  logger.error(
    new Error('provider-token-secret'),
    'postgresql://user:password-secret@localhost/test',
  );
  logger.request('request-1', 'GET', '/health/live', 200, 5);
  const client = {
    name: '2post-pilot',
    version: '1.0.0',
    selfReported: true as const,
  };
  logger.mcp('request-2', client);
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toMatchObject({
    requestId: 'request-2',
    client,
  });
  const driver = Object.assign(new Error('provider-token-secret'), {
    code: '42501',
    detail: 'provider-token-secret',
  });
  logger.failure(
    'Request failure',
    new Error('password-secret', { cause: driver }),
    { requestId: 'request-3' },
  );
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toMatchObject({
    msg: 'Request failure',
    requestId: 'request-3',
    error: { type: 'Error', cause: { type: 'Error', code: '42501' } },
  });
  logger.failure(
    'Request failure',
    Object.assign(new Error('x'), { code: '2p_test_provider-token-secret' }),
  );
  expect(output).not.toContain('password-secret');
  expect(output).not.toContain('provider-token-secret');
  expect(output).toContain('request-1');
});
