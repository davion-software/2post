import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createRequire } from 'node:module';
import { beforeAll, afterAll, expect, it, vi } from 'vite-plus/test';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Operation, Input, Result } from '../../dist/sdk/index.js';
import { document } from '../../scripts/openapi.mjs';
import {
  directoryClock,
  Execution,
  SimulatedGateway,
  webhookTransport,
} from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

type Contract = {
  operationId: Operation;
  parameters: { name: string }[];
  responses: Record<
    string,
    {
      content: { 'application/json': { schema: z.core.JSONSchema.JSONSchema } };
    }
  >;
};
const contracts = new Map(
  Object.entries(document.paths).flatMap(([path, methods]) =>
    path.startsWith('/v1/')
      ? Object.values(methods).map((value) => {
          const op = value as Contract;
          return [op.operationId, op] as const;
        })
      : [],
  ),
);
const resolveHost = vi
  .spyOn(webhookTransport, 'resolve')
  .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
let local: Awaited<ReturnType<typeof pilot>>;
let sdk: typeof import('../../dist/sdk/index.js');
beforeAll(async () => {
  // dev y test:integration pueden haber limpiado el paquete de dist.
  await promisify(execFile)(process.execPath, ['scripts/sdk.mjs']);
  sdk = createRequire(import.meta.url)('../../dist/sdk/index.js');
  local = await pilot();
}, 60000);
afterAll(async () => {
  vi.restoreAllMocks();
  await local?.close();
});

it('explora todas las trazas acotadas del SDK compilado', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    'test/verification/sdk-retries.mts',
  ]);
  expect(stdout).toContain(contracts.size + ' operaciones');
}, 60000);

const covered = new Set<Operation>();
const recovered = new Set<Operation>();
function connect(apiKey: string, workspaceId: string) {
  return async function request<O extends Operation>(
    operation: O,
    input: Input<NoInfer<O>>,
  ): Promise<Result<O>> {
    const lose = !!input.idempotencyKey && operation !== 'create_webhook';
    let first: { status: number; data: unknown } | undefined;
    const client = new sdk.TwoPost({
      origin: local.origin,
      apiKey,
      maxRetries: 1,
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        if (lose && !first && response.ok) {
          first = { status: response.status, data: await response.json() };
          throw Error('Se perdió la respuesta después del commit');
        }
        return response;
      },
    });
    const result = await client
      .request(operation, { ...input, workspaceId })
      .catch((error: unknown) => {
        if (error instanceof sdk.TwoPostError)
          throw Error([operation, error.status, error.code].join(' '));
        throw error;
      });
    expect(result.requestId, operation).toBeTruthy();
    const schema =
      contracts.get(operation)?.responses[result.status]?.content[
        'application/json'
      ].schema;
    if (!schema) throw Error('Estado fuera de contrato en ' + operation);
    const parsed = z.fromJSONSchema(schema).safeParse(result.data);
    expect(
      parsed.error?.issues.map((i) => [i.path, i.code]),
      operation,
    ).toBeUndefined();
    if (lose) {
      expect(
        isDeepStrictEqual(first, { status: result.status, data: result.data }),
        operation + ' debe repetir el comprobante',
      ).toBe(true);
      recovered.add(operation);
    }
    covered.add(operation);
    return result;
  };
}

async function tenant() {
  const owner = await local.bootstrap('Prueba', randomUUID() + '@example.test');
  const { workspaceId } = owner;
  const d = await local.provisionInput({
    operation: 'invite',
    workspaceId,
    reference: randomUUID(),
    integration: true,
  });
  if (!('key' in d) || !d.integration || !d.key.agentId)
    throw Error('Falta invitación');
  return {
    workspaceId,
    brandId: d.brandId,
    key: d.key.secret,
    integrationKey: d.integration.secret,
    agentId: d.key.agentId,
    admin: connect(owner.test.secret, workspaceId),
    manager: connect(d.integration.secret, workspaceId),
    editor: connect(d.key.secret, workspaceId),
  };
}
type Tenant = Awaited<ReturnType<typeof tenant>>;
const intent = () => ({ idempotencyKey: randomUUID() });
function etag(result: { etag: string | null }) {
  if (!result.etag || !/^"\d+"$/.test(result.etag))
    throw Error('Falta ETag fuerte');
  return { ifMatch: result.etag };
}
const content = { text: 'Prueba de integración' };
const targets = [{ network: 'bluesky' as const }];

async function identity({ admin }: Tenant) {
  expect((await admin('getCurrentContext', {})).data.environment).toBe('test');
  await admin('listWorkspaces', {});
  await admin('listBrands', {});
  const brand = await admin('createBrand', {
    ...intent(),
    body: { name: 'Copia' },
  });
  const path = { id: brand.data.id };
  const detail = await admin('getBrand', { path });
  await admin('renameBrand', {
    path,
    ...etag(detail),
    body: { name: 'Destino' },
  });
  await admin('listAgents', {});
  const agent = await admin('createAgent', {
    ...intent(),
    body: { name: 'Agente' },
  });
  const agentId = agent.data.id;
  const key = await admin('issueKey', { body: { agentId, name: 'Temporal' } });
  await admin('listKeys', {});
  const grant = await admin('createGrant', {
    ...intent(),
    body: { agentId, brandId: path.id, action: 'brands:read' },
  });
  await admin('listGrants', {});
  await admin('set_autonomy', {
    path: { brandId: path.id, agentId },
    ifNoneMatch: '*',
    body: { default: 'draft_only' },
  });
  await admin('revokeGrant', { path: { id: grant.data.id } });
  await admin('revokeKey', { path: { id: key.data.id } });
  await admin('disableAgent', {
    path: { id: agentId },
    body: { status: 'disabled' },
  });
  return path.id;
}

async function media({ admin, brandId }: Tenant, destinationBrandId: string) {
  const photo = await admin('upload_image', {
    ...intent(),
    query: { brandId },
    body: await sourcePhoto(),
    contentType: 'image/jpeg',
  });
  const path = { mediaId: photo.data.mediaId };
  const detail = await admin('get_media', { path });
  await admin('update_media', {
    path,
    ...etag(detail),
    body: { saved: true, tags: ['prueba'] },
  });
  await admin('list_media', { query: { brandId } });
  const variant = await admin('prepare_image_variant', {
    path,
    ...intent(),
    body: { maxWidth: 80 },
  });
  expect(variant.data.width).toBeLessThanOrEqual(80);
  const copy = await admin('copy_media', {
    path,
    ...intent(),
    body: { destinationBrandId },
  });
  expect(copy.data.brandId).toBe(destinationBrandId);
}

async function accounts({ admin, manager, brandId }: Tenant) {
  await admin('list_networks', {});
  await admin('listAccounts', {});
  const link = await manager('create_connect_link', {
    body: { brandId, network: 'bluesky' },
  });
  const session = await manager('get_connect_session', {
    path: { sessionId: link.data.id },
  });
  expect(session.data.status).toBe('pending');
  const account = await admin('create_test_account', {
    ...intent(),
    body: { brandId, network: 'x', behavior: 'success' },
  });
  const path = { accountId: account.data.id };
  const detail = await admin('get_account', { path });
  await admin('set_default', {
    path,
    ...etag(detail),
    body: { isDefault: true },
  });
  await admin('disconnect_account', { path });
}

async function editing({ admin, editor, brandId }: Tenant) {
  const draft = await editor('create_post', {
    ...intent(),
    body: { brandId, content },
  });
  const path = { postId: draft.data.id };
  const read = await editor('get_post', { path });
  const edited = await editor('update_post', {
    path,
    ...etag(read),
    body: { content: { text: 'Revisión' } },
  });
  await expect(
    admin('set_post_retention', {
      path,
      ...etag(edited),
      body: { archiveAfter90Days: true },
    }),
  ).rejects.toThrow('409 post_retention_unavailable');
  await editor('delete_post', { path });
  await editor('list_posts', { query: { brandId } });
  await editor('validate_direct', { body: { brandId, content, targets } });
  const post = await editor('create_post', { body: { brandId, content } });
  const saved = { postId: post.data.id };
  await editor('validate_post', { path: saved, body: { targets } });
  const result = await editor('publish_post', {
    ...intent(),
    path: saved,
    body: { postVersion: post.data.version, targets },
  });
  expect(result.kind).toBe('accepted');
  const published = await admin('get_post', { path: saved });
  await admin('set_post_retention', {
    path: saved,
    ...etag(published),
    body: { archiveAfter90Days: true },
  });
  await editor('cancel_post', { ...intent(), path: saved });
}

async function schedule({ editor, brandId }: Tenant) {
  const post = await editor('create_post', { body: { brandId, content } });
  const future = (hours: number) =>
    new Date(Date.now() + hours * 3600000).toISOString();
  const receipt = await editor('schedule_post', {
    ...intent(),
    path: { postId: post.data.id },
    body: { postVersion: post.data.version, targets, scheduledAt: future(2) },
  });
  if (receipt.kind !== 'accepted') throw Error('Falta la programación');
  const path = { publicationId: receipt.data.publications[0]!.id };
  const detail = await editor('get_publication', { path });
  await editor('update_scheduled_publication', {
    ...intent(),
    path,
    ...etag(detail),
    body: { scheduledAt: future(3) },
  });
  await editor('cancel_publication', { ...intent(), path });
  await editor('list_publications', { query: { brandId } });
}

async function unknown({ admin, editor, brandId, workspaceId }: Tenant) {
  const account = await admin('create_test_account', {
    ...intent(),
    body: { brandId, network: 'bluesky', behavior: 'timeout_unknown' },
  });
  const receipt = await editor('publish', {
    ...intent(),
    body: { brandId, content, targets: [{ accountId: account.data.id }] },
  });
  if (receipt.kind !== 'accepted') throw Error('Falta publicación');
  const id = receipt.data.publications[0]!.id;
  const worker = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  await worker.run({ id, workspaceId, environment: 'test', version: 1 });
  const path = { publicationId: id };
  expect((await editor('get_publication', { path })).data.status).toBe(
    'unknown',
  );
  await expect(
    editor('retry_publication', { path, ...intent(), body: {} }),
  ).rejects.toThrow('retry_publication 403');
  await expect(
    admin('retry_publication', { path, ...intent(), body: {} }),
  ).rejects.toThrow('retry_publication 409');
  await admin('resolve_publication', {
    path,
    ...intent(),
    body: { outcome: 'not_published', reason: 'Rechazo', evidence: 'demo-1' },
  });
  await editor('retry_publication', { path, ...intent(), body: {} });
}

async function approval({ admin, editor, brandId, agentId }: Tenant) {
  const policy = { brandId, agentId };
  const read = await admin('get_autonomy', { path: policy });
  await admin('set_autonomy', {
    path: policy,
    ...etag(read),
    body: { default: 'approval_required' },
  });
  for (const action of ['approvals:read', 'approvals:review'] as const)
    await admin('createGrant', { body: { brandId, agentId, action } });
  const result = await editor('publish', {
    ...intent(),
    body: { brandId, content, targets },
  });
  if (result.kind !== 'pending') throw Error('Falta aprobación');
  const path = { approvalId: result.data.approvalId };
  await editor('list_approvals', { query: { brandId } });
  await editor('get_approval', { path });
  await editor('review_approval', { ...intent(), path });
  await editor('withdraw_approval', { ...intent(), path });
}

async function hooks({ manager, editor, brandId }: Tenant) {
  const hook = await manager('create_webhook', {
    body: {
      brandId,
      url: 'https://receiver.example.org/receive',
      events: ['post.created'],
    },
  });
  const path = { endpointId: hook.data.id };
  await manager('list_webhooks', {});
  const detail = await manager('get_webhook', { path });
  await manager('update_webhook', {
    path,
    ...etag(detail),
    body: { events: ['*'] },
  });
  await manager('rotate_webhook', { path });
  await editor('create_post', { body: { brandId, content } });
  const list = await manager('list_deliveries', { path });
  const eventId = list.data.data[0]!.eventId;
  await expect(manager('list_events', { query: { brandId } })).rejects.toThrow(
    'list_events 403',
  );
  await editor('list_events', { query: { brandId } });
  await editor('get_event', { path: { eventId } });
  await manager('replay_event', { ...intent(), path, body: { eventId } });
  await manager('delete_webhook', { path });
}

async function transfer({ admin, brandId }: Tenant) {
  const recipient = await tenant();
  const transferId = randomUUID();
  const path = { transferId };
  await admin('brand_history', { path: { brandId } });
  const input = {
    ...intent(),
    body: {
      operationId: transferId,
      brandId,
      destinationWorkspaceId: recipient.workspaceId,
    },
  };
  const proposal = await admin('propose_transfer', input);
  await admin('get_transfer', { path });
  await recipient.admin('accept_transfer', {
    path,
    body: { digest: proposal.data.digest },
  });
  expect((await admin('propose_transfer', input)).data).toEqual(proposal.data);
  await expect(
    admin('propose_transfer', {
      ...input,
      body: { ...input.body, operationId: randomUUID() },
    }),
  ).rejects.toThrow('422 idempotency_key_reused');
  await expect(
    admin('createBrand', {
      idempotencyKey: input.idempotencyKey,
      body: { name: 'Reutilización' },
    }),
  ).rejects.toThrow('422 idempotency_key_reused');
  await admin('abort_transfer', { path });
  expect((await admin('propose_transfer', input)).data).toEqual(proposal.data);
  expect((await admin('get_transfer', { path })).data.status).toBe('aborted');
  expect((await admin('getBrand', { path: { id: brandId } })).data.id).toBe(
    brandId,
  );
}

it('administra el acceso y recupera imágenes, variantes y copias', async () => {
  const d = await tenant();
  const destination = await identity(d);
  await media(d, destination);
});
it('conecta, selecciona y desconecta cuentas', async () =>
  accounts(await tenant()));
it('edita, valida, publica y cambia la retención', async () =>
  editing(await tenant()));
it('programa, reprograma y cancela', async () => schedule(await tenant()));
it('resuelve un resultado incierto antes de reintentar', async () =>
  unknown(await tenant()));
it('solicita revisión y retira la solicitud', async () =>
  approval(await tenant()));
it('rota secretos y recupera eventos y entregas', async () =>
  hooks(await tenant()));
it('propone, acepta y aborta una transferencia', async () =>
  transfer(await tenant()));
it('cubre todas las operaciones y escrituras recuperables de OpenAPI', () => {
  expect([...contracts.keys()].filter((id) => !covered.has(id))).toEqual([]);
  expect(
    [...contracts.values()]
      .filter(
        (op) =>
          op.operationId !== 'create_webhook' &&
          op.parameters.some((p) => p.name === 'Idempotency-Key') &&
          !recovered.has(op.operationId),
      )
      .map((op) => op.operationId),
  ).toEqual([]);
});

// El proxy devuelve un 503 después de que el servidor haya confirmado el envío.
// Avanzamos el reloj del SDK y el de la sesión sin dormir siete días.
async function delayedReplay(
  seconds: number,
  failures: number,
  extraMs: number,
) {
  const { key, workspaceId, brandId } = await tenant();
  const timers = createRequire(import.meta.url)(
    'node:timers/promises',
  ) as typeof import('node:timers/promises');
  const wait = timers.setTimeout;
  const now = Date.now();
  let elapsed = 0;
  const clock = vi
    .spyOn(directoryClock, 'clock')
    .mockImplementation(async () => new Date(now + elapsed));
  const date = vi.spyOn(Date, 'now').mockImplementation(() => now + elapsed);
  const sleep = vi
    .spyOn(timers, 'setTimeout')
    .mockImplementation(async (ms, value, options) => {
      if (ms !== seconds * 1000) return wait(ms, value, options);
      elapsed += ms + extraMs;
      return value;
    });
  let attempts = 0;
  try {
    const client = new sdk.TwoPost({
      origin: local.origin,
      apiKey: key,
      timeoutMs: seconds * 1000,
      maxRetries: failures,
      fetch: async (url, init) => {
        attempts++;
        const response = await fetch(url, init);
        if (attempts > failures || response.status !== 202) return response;
        await response.text();
        return new Response(null, {
          status: 503,
          headers: { 'retry-after': String(seconds) },
        });
      },
    });
    const result = await client
      .request('publish', {
        workspaceId,
        ...intent(),
        body: { brandId, targets, content },
      })
      .then(
        (r) => r.status,
        (error: unknown) => {
          if (!(error instanceof sdk.TwoPostError)) throw error;
          expect(error.retryAfter).toBe(seconds);
          return error.status;
        },
      );
    const rows = await local.database.db.execute(
      sql`select id from publications where workspace_id=${workspaceId}`,
    );
    expect(rows.rows, 'Una intención debe dejar un solo destino').toHaveLength(
      1,
    );
    return { attempts, status: result, elapsed };
  } finally {
    sleep.mockRestore();
    date.mockRestore();
    clock.mockRestore();
  }
}
const week = 7 * 86400;
it.each([
  {
    seconds: week - 1,
    failures: 1,
    extraMs: 0,
    attempts: 2,
    status: 202,
    elapsed: (week - 1) * 1000,
  },
  {
    seconds: week,
    failures: 1,
    extraMs: 0,
    attempts: 1,
    status: 503,
    elapsed: 0,
  },
  {
    seconds: week + 1,
    failures: 1,
    extraMs: 0,
    attempts: 1,
    status: 503,
    elapsed: 0,
  },
  {
    seconds: week / 2,
    failures: 2,
    extraMs: 0,
    attempts: 2,
    status: 503,
    elapsed: week * 500,
  },
  {
    seconds: week - 1,
    failures: 1,
    extraMs: 1000,
    attempts: 1,
    status: 503,
    elapsed: week * 1000,
  },
])(
  'respeta la caducidad con $failures esperas de $seconds s y retraso adicional de $extraMs ms',
  async ({ seconds, failures, extraMs, ...expected }) => {
    expect(await delayedReplay(seconds, failures, extraMs)).toEqual(expected);
  },
);

it('la transferencia respeta la clave de otra operación sin congelar la marca', async () => {
  const { admin, brandId } = await tenant();
  const recipient = await tenant();
  const shared = intent();
  await admin('createBrand', { ...shared, body: { name: 'Reservada' } });
  await expect(
    admin('propose_transfer', {
      ...shared,
      body: {
        brandId,
        operationId: randomUUID(),
        destinationWorkspaceId: recipient.workspaceId,
      },
    }),
  ).rejects.toThrow('propose_transfer 422 idempotency_key_reused');
  expect((await admin('getBrand', { path: { id: brandId } })).data.id).toBe(
    brandId,
  );
});

function webhookInput(brandId: string): Input<'create_webhook'> {
  return {
    ...intent(),
    body: {
      brandId,
      url: 'https://receiver.example.org/receive',
      events: ['post.created'],
    },
  };
}

it('repetir un alta de webhook conserva solo el ID, sin exponer el secreto ni repetir DNS', async () => {
  const { manager, brandId, workspaceId, integrationKey, admin } =
    await tenant();
  const input = webhookInput(brandId);
  const first = await manager('create_webhook', input);
  const endpointId = first.data.id;
  const client = new sdk.TwoPost({
    origin: local.origin,
    apiKey: integrationKey,
  });
  resolveHost.mockClear();
  const replay = await client
    .request('create_webhook', { ...input, workspaceId })
    .catch((error: unknown) => error);
  expect(replay instanceof sdk.TwoPostError).toBe(true);
  if (!(replay instanceof sdk.TwoPostError)) throw Error('Falta conflicto');
  expect(replay.status).toBe(409);
  expect(replay.code).toBe('webhook_already_created');
  expect(replay.retryable).toBe(false);
  expect(isDeepStrictEqual(replay.details, { endpointId })).toBe(true);
  await expect(
    manager('create_webhook', {
      ...input,
      body: { ...input.body, url: 'https://receiver.example.org/another' },
    }),
  ).rejects.toThrow('422 idempotency_key_reused');
  await expect(
    admin('createBrand', {
      idempotencyKey: input.idempotencyKey,
      body: { name: 'Reutilización' },
    }),
  ).rejects.toThrow('422 idempotency_key_reused');
  expect(resolveHost).not.toHaveBeenCalled();
  const stored = await local.database.db
    .execute(sql`select response_json = jsonb_build_object('id',${endpointId}::text) as safe
    from idempotency_records where workspace_id=${workspaceId} and operation='create_webhook'`);
  expect(stored.rows).toEqual([{ safe: true }]);
  const hooks = await manager('list_webhooks', { query: { brandId } });
  expect(hooks.data.data.map((h) => h.id)).toEqual([endpointId]);
});

it('dos altas solapadas en DNS crean un solo receptor y solo una recibe el secreto', async () => {
  const { manager, brandId } = await tenant();
  const input = webhookInput(brandId);
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((done) => {
    enter = done;
  });
  const resume = new Promise<void>((done) => {
    release = done;
  });
  resolveHost.mockImplementationOnce(async () => {
    enter();
    await resume;
    return [{ address: '93.184.216.34', family: 4 }];
  });
  const delayed = manager('create_webhook', input);
  try {
    await Promise.race([entered, delayed]);
    const winner = await manager('create_webhook', input);
    expect(Boolean(winner.data.secret)).toBe(true);
  } finally {
    release();
  }
  await expect(delayed).rejects.toThrow('409 webhook_already_created');
  const hooks = await manager('list_webhooks', { query: { brandId } });
  expect(hooks.data.data.map((h) => h.id)).toHaveLength(1);
});

it('todas las rutas de v1 exigen autenticación antes de consultar o modificar datos', async () => {
  for (const [template, methods] of Object.entries(document.paths)) {
    if (!template.startsWith('/v1/')) continue;
    for (const [verb, op] of Object.entries(methods)) {
      const url = template.replace(/\{\w+\}/g, () => randomUUID());
      const response = await fetch(local.origin + url, {
        method: verb.toUpperCase(),
        redirect: 'error',
      });
      const operation = op as Contract;
      expect(response.status, operation.operationId).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      const schema =
        operation.responses[401]!.content['application/json'].schema;
      expect(
        z.fromJSONSchema(schema).safeParse(await response.json()).success,
        operation.operationId,
      ).toBe(true);
    }
  }
});

it('rechaza entradas inválidas y cancelaciones antes de llamar al transporte', async () => {
  const { key: apiKey, brandId } = await tenant();
  const send = vi.fn(async () => Response.json({}));
  const options = { origin: local.origin, apiKey, fetch: send };
  for (const origin of [
    'http://example.test',
    'https://user@example.test',
    'https://example.test/v1',
    'https://example.test?x=1',
    'https://example.test/#a',
  ]) {
    expect(() => new sdk.TwoPost({ ...options, origin })).toThrow(TypeError);
  }
  for (const maxRetries of [-1, 0.5, 6, NaN])
    expect(() => new sdk.TwoPost({ ...options, maxRetries })).toThrow(
      RangeError,
    );
  for (const timeoutMs of [0, 1.5, 2147483648, Infinity])
    expect(() => new sdk.TwoPost({ ...options, timeoutMs })).toThrow(
      RangeError,
    );
  const client = new sdk.TwoPost(options);
  for (const postId of ['', '.', '..'])
    await expect(
      client.request('get_post', { path: { postId } }),
    ).rejects.toThrow(TypeError);
  for (const idempotencyKey of [
    '',
    'k'.repeat(15),
    'k'.repeat(129),
    ' '.repeat(16),
    'é'.repeat(16),
  ]) {
    await expect(
      client.request('publish', {
        idempotencyKey,
        body: { brandId, targets, content },
      }),
    ).rejects.toThrow(TypeError);
  }
  await expect(
    client.request('getCurrentContext', { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(send).not.toHaveBeenCalled();
});

it('respeta ambas longitudes límite y rechaza una intención con contenido distinto', async () => {
  const { editor, brandId } = await tenant();
  for (const length of [16, 128]) {
    const idempotencyKey = '!'.repeat(length);
    await editor('create_post', { idempotencyKey, body: { brandId, content } });
    await expect(
      editor('create_post', {
        idempotencyKey,
        body: { brandId, content: { text: 'Otro' } },
      }),
    ).rejects.toThrow('422 idempotency_key_reused');
  }
});

it('distingue un fallo al leer el cuerpo, un JSON roto y un comprobante ausente', async () => {
  const { key: apiKey, brandId } = await tenant();
  const client = new sdk.TwoPost({
    origin: local.origin,
    apiKey,
    maxRetries: 0,
    fetch: vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(Error('Interrumpido'));
            },
          }),
        ),
      )
      .mockResolvedValueOnce(new Response('{'))
      .mockResolvedValueOnce(Response.json({})),
  });
  await expect(client.request('getCurrentContext')).rejects.toMatchObject({
    status: 0,
    code: 'transport_error',
  });
  await expect(client.request('getCurrentContext')).rejects.toMatchObject({
    status: 200,
    code: 'invalid_response',
  });
  await expect(
    client.request('publish', {
      ...intent(),
      body: { brandId, content, targets },
    }),
  ).rejects.toMatchObject({ code: 'invalid_response', retryable: false });
});

it('vuelve a autenticar un reintento después de perder el 202 y revocar la clave', async () => {
  const { workspaceId, brandId, key: apiKey, admin, editor } = await tenant();
  const id = (await editor('getCurrentContext', {})).data.apiKeyId;
  const statuses: number[] = [];
  const client = new sdk.TwoPost({
    apiKey,
    origin: local.origin,
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      statuses.push(response.status);
      if (statuses.length === 1) {
        await response.text();
        await admin('revokeKey', { path: { id } });
        throw Error('Respuesta perdida');
      }
      return response;
    },
  });
  await expect(
    client.request('publish', {
      workspaceId,
      ...intent(),
      body: { brandId, targets, content },
    }),
  ).rejects.toMatchObject({ status: 401, retryable: false });
  expect(statuses).toEqual([202, 401]);
  const rows = await admin('list_publications', { query: { brandId } });
  expect(rows.data.data).toHaveLength(1);
});

it('aplica el tiempo de espera del transporte y permite cancelar la espera entre intentos', async () => {
  const { key: apiKey } = await tenant();
  const origin = local.origin;
  const hanging = new sdk.TwoPost({
    origin,
    apiKey,
    timeoutMs: 20,
    maxRetries: 0,
    fetch: async (_, init) => {
      const signal = init!.signal!;
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    },
  });
  await expect(hanging.request('getCurrentContext')).rejects.toMatchObject({
    status: 0,
    code: 'transport_error',
  });
  const controller = new AbortController();
  const send = vi.fn(async () => {
    setImmediate(() => controller.abort());
    return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
  });
  const client = new sdk.TwoPost({ origin, apiKey, fetch: send });
  await expect(
    client.request('getCurrentContext', { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(send).toHaveBeenCalledTimes(1);
});
