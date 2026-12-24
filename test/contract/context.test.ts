import { randomUUID, randomBytes } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  AccessStore,
  AccessError,
  createApiApplication,
  loadConfig,
} from '../helpers/compiled.js';

const base = {
  DATABASE_URL: 'postgresql://localhost:1/unavailable',
  LOG_LEVEL: 'silent',
};
const secret = randomBytes(32).toString('base64url');
const key = '2p_test_' + secret;
const digest = randomBytes(32).toString('hex');
const headers = { authorization: 'Bearer ' + key };
let app: Awaited<ReturnType<typeof createApiApplication>>;

beforeAll(async () => {
  app = await createApiApplication(
    loadConfig({ ...base, API_KEY_PEPPER: digest }),
  );
  await app.init();
});
beforeEach(() => {
  vi.spyOn(app.get(AccessStore), 'load').mockImplementation(
    async (candidate) => {
      if (candidate !== key) throw new AccessError(401, 'invalid_api_key');
      return {
        actor: {
          agentId: randomUUID(),
          apiKeyId: randomUUID(),
          environment: 'test',
          home: randomUUID(),
          owner: randomUUID(),
          expiresAt: null,
        },
        workspaces: [],
        brands: [],
        accounts: [],
      };
    },
  );
});

afterAll(async () => {
  await app.close();
});

it('rejects missing production peppers and malformed values without echoing their value', () => {
  for (const [NODE_ENV, API_KEY_PEPPER] of [
    ['production', undefined],
    ['development', key],
    ['test', ''],
  ]) {
    expect(() => loadConfig({ ...base, NODE_ENV, API_KEY_PEPPER })).toThrow(
      /^Invalid configuration: API_KEY_PEPPER$/,
    );
  }
});

it('binds the pilot to loopback unless Compose publishes the development port', () => {
  const config = { ...base, HOST: '0.0.0.0', API_KEY_PEPPER: digest };
  expect(() => loadConfig(config)).toThrow('Invalid configuration: HOST');
  const compose = { ...config, TWOPOST_DEV_CONTAINER: '1' };
  expect(loadConfig(compose).values.HOST).toBe('0.0.0.0');
  expect(() => loadConfig({ ...compose, NODE_ENV: 'production' })).toThrow(
    'Invalid configuration: HOST',
  );
});

const routes = [
  { method: 'GET', url: '/v1/me' },
  {
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  },
] as const;

it('refuses the retired static credential', () => {
  expect(() => loadConfig({ ...base, P0_TEST_KEY_SHA256: digest })).toThrow(
    'retired',
  );
});

it('keeps both routes absent by default', async () => {
  const disabled = await createApiApplication(loadConfig(base));
  try {
    await disabled.init();
    for (const route of routes) {
      expect((await disabled.inject({ ...route, headers })).statusCode).toBe(
        404,
      );
    }
  } finally {
    await disabled.close();
  }
});

it.each(routes)(
  'protects $url before returning any context or tool',
  async (route) => {
    const badKey = '2p_test_' + randomBytes(32).toString('base64url');
    for (const authorization of [
      undefined,
      'Basic ' + key,
      'Bearer ' + badKey,
      'Bearer 2p_live_' + secret,
    ]) {
      const result = await app.inject({
        ...route,
        headers: authorization ? { authorization } : {},
      });
      expect(result.statusCode).toBe(401);
      expect(result.headers['www-authenticate']).toBe('Bearer');
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.json()).toMatchObject({
        error: {
          code: 'invalid_api_key',
          requestId: result.headers['x-request-id'],
          retryable: false,
        },
      });
      for (const value of [secret, badKey, digest, 'ws_p0', 'whoami'])
        expect(result.body).not.toContain(value);
    }
  },
);

it.each(routes)(
  'checks origin and host on $url and refuses query selectors',
  async (route) => {
    for (const extra of [
      { host: 'untrusted.invalid' },
      { origin: 'https://untrusted.invalid' },
      { origin: 'null' },
    ]) {
      const response = await app.inject({
        ...route,
        headers: { ...headers, ...extra },
      });
      expect(response.statusCode).toBe(403);
    }
    const response = await app.inject({
      ...route,
      url: route.url + '?environment=live&workspaceId=other',
      headers,
    });
    expect(response.statusCode).toBe(422);
  },
);

it('rejects an unauthorized workspace selector', async () => {
  const result = await app.inject({
    method: 'GET',
    url: '/v1/me',
    headers: { ...headers, 'x-workspace-id': 'other' },
  });
  expect(result.statusCode).toBe(404);
});

it('enforces the Fastify byte limit on MCP before invoking the SDK', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers,
    payload: { x: 'x'.repeat(3 * 1024 * 1024) },
  });
  expect(response.statusCode).toBe(413);
});

it('rejects the legacy initialize handshake', async () => {
  const result = await app.inject({
    ...routes[1],
    headers: { ...headers, accept: 'application/json, text/event-stream' },
    payload: {
      jsonrpc: '2.0',
      method: 'initialize',
      id: 1,
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'old', version: '1' },
      },
    },
  });
  expect(result.json()).toMatchObject({ error: { code: expect.any(Number) } });
  expect(result.body).not.toContain('whoami');
});

it.each(['GET', 'DELETE'] as const)(
  'declines legacy MCP %s sessions',
  async (method) => {
    const result = await app.inject({ method, url: '/mcp', headers });
    expect(result.statusCode).toBe(405);
    expect(result.headers.allow).toBe('POST');
  },
);

it.each([
  [
    'POST',
    '/v1/publish',
    '{"brandId":',
    'application/json',
    400,
    'invalid_json',
    'invalid_request',
  ],
  [
    'POST',
    '/v1/publish',
    'a=1',
    'text/csv',
    415,
    'unsupported_media_type',
    'invalid_request',
  ],
  [
    'GET',
    '/v1/unknown',
    undefined,
    undefined,
    404,
    'route_not_found',
    'not_found',
  ],
] as const)(
  'uses the public error envelope before the controller runs: %s %s',
  async (method, url, payload, type, status, code, kind) => {
    const response = await app.inject({
      method,
      url,
      payload,
      headers: { ...headers, ...(type ? { 'content-type': type } : {}) },
    });
    expect(response.statusCode).toBe(status);
    const { error } = response.json();
    expect(error).toMatchObject({ code, type: kind, retryable: false });
    expect(error.message).not.toBe(code);
    expect(error.requestId).toBe(response.headers['x-request-id']);
  },
);
