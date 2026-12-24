import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, request } from 'node:https';
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as absolute } from 'node:path';
import { once } from 'node:events';
import { sourcePhoto } from '../helpers/photo.js';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, it, expect, vi } from 'vite-plus/test';
import { pilot } from '../helpers/pilot.js';
import {
  operateTransfer,
  Execution,
  SimulatedGateway,
  WebhookWorker,
  webhookTransport,
} from '../helpers/compiled.js';
import { inbox, verify } from '../../scripts/examples/receiver.mjs';
import type { WebhookRequest } from '../../src/adapters/webhook-transport.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await local?.close();
});
const destination = 'https://receiver.example.org/receive';
const address = { address: '93.184.216.34', family: 4 };
const resolve = vi
  .spyOn(webhookTransport, 'resolve')
  .mockResolvedValue([address]);
function rest(
  key: string,
  path: string,
  payload?: object,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = payload ? 'POST' : 'GET',
  intent = randomUUID(),
) {
  return local.app.inject({
    method,
    url: '/v1/' + path,
    headers: {
      authorization: 'Bearer ' + key,
      ...(method === 'PATCH' ? { 'if-match': '"1"' } : {}),
      ...(path === 'publish' ||
      path.endsWith('/replay') ||
      path.endsWith('/variants')
        ? { 'idempotency-key': intent }
        : {}),
    },
    payload,
  });
}
async function demo() {
  const owner = await local.bootstrap(
    'Empresa',
    randomUUID() + '@example.test',
  );
  const invitation = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
    integration: true,
  });
  if (!('key' in invitation) || !invitation.integration) throw Error('invite');
  const { brandId } = invitation;
  const key = invitation.key.secret,
    manager = invitation.integration.secret;
  const hook = { brandId, url: destination, events: ['publication.published'] };
  const input = {
    brandId,
    content: { text: 'Solo para prueba' },
    targets: [{ network: 'bluesky' }],
  };
  return {
    owner,
    key,
    manager,
    hook,
    input,
    brandId,
    integrationId: invitation.integration.id,
  };
}
async function subscribe(
  d: Awaited<ReturnType<typeof demo>>,
  events = d.hook.events,
) {
  const result = await rest(d.manager, 'webhook-endpoints', {
    ...d.hook,
    events,
  });
  expect(result.statusCode, result.body).toBe(201);
  const { secret, id } = result.json<{ secret: string; id: string }>();
  return { secret, id, path: 'webhook-endpoints/' + id };
}
async function publish(d: Awaited<ReturnType<typeof demo>>) {
  const intent = randomUUID();
  const result = await rest(d.key, 'publish', d.input, 'POST', intent);
  expect(result.statusCode, result.body).toBe(202);
  expect(
    (await rest(d.key, 'publish', d.input, 'POST', intent)).json(),
  ).toEqual(result.json());
  const id = result.json().publications[0].id as string;
  const worker = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  await worker.run({
    id,
    workspaceId: d.owner.workspaceId,
    environment: 'test',
    version: 1,
  });
  return id;
}
const db = () => local.database.db;
async function checkPages(key: string, path: string, expected: unknown[]) {
  expect(expected.length).toBeGreaterThan(1);
  const all: unknown[] = [];
  let cursor: string | null = null;
  do {
    const result = await rest(
      key,
      path + '?limit=1' + (cursor ? '&cursor=' + cursor : ''),
    );
    expect(result.statusCode, result.body).toBe(200);
    const page = result.json<{ data: unknown[]; nextCursor: string | null }>();
    expect(page.data).toHaveLength(1);
    all.push(...page.data);
    expect(all.length).toBeLessThanOrEqual(expected.length);
    cursor = page.nextCursor;
  } while (cursor);
  expect(all).toEqual(expected);
}
it('verifica la firma, persiste una sola vez y recupera por feed aun perdiendo la confirmación', async () => {
  const d = await demo(),
    other = await demo();
  expect((await rest(d.key, 'webhook-endpoints', d.hook)).statusCode).toBe(403);
  expect((await rest(d.manager, 'publish', d.input)).statusCode).toBe(403);
  const { secret, id, path } = await subscribe(d);
  expect((await rest(other.manager, path)).statusCode).toBe(404);
  expect((await rest(d.manager, path)).body).not.toContain(secret);
  const rotated = await rest(d.manager, path + '/rotate-secret', {});
  expect(rotated.statusCode, rotated.body).toBe(200);
  const fresh = rotated.json().secret as string;
  const box = inbox(':memory:', id, 'test', d.brandId);
  const requests: WebhookRequest[] = [];
  const effects: boolean[] = [];
  const receiver = new WebhookWorker(local.database, local.pepper, {
    post: async (r, active) => {
      if (!(await active())) throw Error('revoked');
      requests.push(r);
      const e = verify(Buffer.from(r.body), r.signature, r.eventId, [fresh]);
      effects.push(box.apply(e));
      if (requests.length === 1) throw Error('respuesta perdida');
      return 204;
    },
  });
  const publicationId = await publish(d);
  await receiver.deliver();
  expect(effects).toEqual([true]);
  const first = requests[0]!;
  expect(first.body).not.toContain(d.input.content.text);
  const raw = Buffer.from(first.body);
  expect(verify(raw, first.signature, first.eventId, [secret]).id).toBe(
    first.eventId,
  );
  expect(() =>
    verify(Buffer.from(first.body + ' '), first.signature, first.eventId, [
      fresh,
    ]),
  ).toThrow();
  expect(() =>
    verify(raw, first.signature, first.eventId, [fresh], Date.now() + 301000),
  ).toThrow();
  expect(() => verify(raw, first.signature, randomUUID(), [fresh])).toThrow();
  await db().execute(
    sql`update webhook_deliveries set next_attempt_at=now(),updated_at=now(),version=version+1 where endpoint_id=${id}`,
  );
  await receiver.deliver();
  expect(requests[1]?.body).toBe(first.body);
  await db().execute(
    sql`update webhook_endpoints set overlap_until=now()-interval '1 second',updated_at=now(),version=version+1 where id=${id}`,
  );
  const replay = await rest(d.manager, path + '/replay', {
    eventId: first.eventId,
  });
  expect(replay.statusCode, replay.body).toBe(201);
  await receiver.deliver();
  expect(effects).toEqual([true, false, false]);
  const last = requests[2]!;
  expect(() => verify(raw, last.signature, last.eventId, [secret])).toThrow();
  const rows = await rest(d.manager, path + '/deliveries');
  expect(rows.json().data).toMatchObject([
    { status: 'delivered', attemptCount: 1 },
    { status: 'delivered', attemptCount: 2 },
  ]);
  await checkPages(d.manager, path + '/deliveries', rows.json().data);
  await subscribe(d);
  await checkPages(
    d.manager,
    'webhook-endpoints',
    (await rest(d.manager, 'webhook-endpoints')).json().data,
  );
  const feed = await rest(d.key, 'events?limit=2');
  expect(feed.json().data.map((e: { type: string }) => e.type)).toEqual([
    'post.created',
    'publication.queued',
  ]);
  const next = await rest(d.key, 'events?after=' + feed.json().nextCursor);
  expect(next.json().data[1].id).toBe(first.eventId);
  expect(box.apply(next.json().data[0])).toBe(false);
  expect(box.apply(feed.json().data[0])).toBe(true);
  const detail = await rest(d.key, 'events/' + first.eventId);
  expect(detail.json()).toEqual(JSON.parse(first.body));
  expect((await rest(other.key, 'events/' + first.eventId)).statusCode).toBe(
    404,
  );
  expect(
    (await rest(d.owner.live.secret, 'events/' + first.eventId)).statusCode,
  ).toBe(404);
  expect(
    (await rest(d.key, 'publications/' + publicationId)).json().attempts,
  ).toHaveLength(1);
  box.close();
});
it('rechaza direcciones no públicas y revalida DNS en cada conexión, incluso con IPv6 mixto', async () => {
  const d = await demo();
  for (const url of [
    'http://public.example',
    'https://a:b@example.org',
    'https://example.org:8800/',
  ]) {
    const response = await rest(d.manager, 'webhook-endpoints', {
      ...d.hook,
      url,
    });
    expect(response.statusCode).toBe(422);
  }
  for (const ip of [
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::2',
    'fe80::3',
    '2001:db8::1',
  ]) {
    resolve.mockResolvedValueOnce([
      address,
      { address: ip, family: ip.includes(':') ? 6 : 4 },
    ]);
    await expect(webhookTransport.destination(destination)).rejects.toThrow();
  }
  const { id } = await subscribe(d);
  await publish(d);
  resolve.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
  await new WebhookWorker(local.database, local.pepper).deliver();
  const log = await rest(d.manager, 'webhook-endpoints/' + id + '/deliveries');
  expect(log.json().data[0]).toMatchObject({
    status: 'retry',
    attempts: [{ result: 'network_error' }],
  });
  expect(
    (await rest(d.manager, 'webhook-endpoints/' + id, undefined, 'DELETE'))
      .statusCode,
  ).toBe(200);
  expect(
    (await rest(d.manager, 'webhook-endpoints/' + id + '/deliveries')).json()
      .data[0].status,
  ).toBe('cancelled');
});
async function handoff(
  d: Awaited<ReturnType<typeof demo>>,
  recipient: Awaited<ReturnType<typeof demo>>,
) {
  const transferId = randomUUID();
  const sender = d.owner.test.secret,
    client = recipient.owner.test.secret;
  const input = {
    brandId: d.brandId,
    destinationWorkspaceId: recipient.owner.workspaceId,
    operationId: transferId,
  };
  const proposal = await rest(sender, 'brand-transfers', input);
  expect(proposal.statusCode, proposal.body).toBe(201);
  const { digest, destinationId } = proposal.json<{
    digest: string;
    destinationId: string;
  }>();
  const path = 'brand-transfers/' + transferId;
  const stage = () =>
    operateTransfer(local.database, {
      transferId,
      digest,
      operation: 'prepare_transfer',
    });
  const complete = () =>
    operateTransfer(local.database, {
      transferId,
      digest,
      operation: 'complete_transfer',
    });
  await expect(stage()).rejects.toThrow();
  expect((await rest(sender, path + '/accept', { digest })).statusCode).toBe(
    404,
  );
  expect(
    (await rest(client, path + '/accept', { digest: '0'.repeat(64) }))
      .statusCode,
  ).toBe(409);
  expect((await rest(client, path + '/accept', { digest })).json().status).toBe(
    'accepted',
  );
  return { stage, complete, client, path, destinationId };
}
it('congela la marca, reanuda la copia y entrega solo inventario e historial sin ejecutar los pendientes', async () => {
  const d = await demo(),
    recipient = await demo();
  const endpoint = await subscribe(d, ['*']);
  const published = await publish(d);
  const upload = await local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + d.brandId,
    headers: { authorization: 'Bearer ' + d.key, 'content-type': 'image/jpeg' },
    payload: await sourcePhoto(),
  });
  const mediaId = upload.json().mediaId as string;
  const library = { saved: true, name: 'Lanzamiento', tags: ['campaña'] };
  const kept = await local.app.inject({
    method: 'PATCH',
    url: '/v1/media/' + mediaId,
    headers: {
      authorization: 'Bearer ' + d.key,
      'if-match': '"' + upload.json().version + '"',
    },
    payload: library,
  });
  expect(kept.statusCode, kept.body).toBe(200);
  const variant = await rest(
    d.key,
    'media/' + mediaId + '/variants',
    { mimeType: 'image/png' },
    'POST',
    randomUUID(),
  );
  expect(variant.statusCode, variant.body).toBe(201);
  const pending = await rest(d.key, 'publish', {
    ...d.input,
    content: { text: 'Por revisar', media: [{ mediaId }] },
  });
  const job = pending.json().publications[0] as { id: string; version: number };
  const { client, stage, complete, destinationId } = await handoff(
    d,
    recipient,
  );
  const worker = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  await worker.run({
    ...job,
    environment: 'test',
    workspaceId: d.owner.workspaceId,
  });
  expect(
    (await rest(d.key, 'publish', d.input)).statusCode,
  ).toBeGreaterThanOrEqual(400);
  // La restricción de prueba fuerza un fallo tras copiar contenido y medios.
  await db().execute(
    sql.raw(
      `alter table brand_history add constraint simulate_copy_failure check (brand_id <> '${destinationId}'::uuid)`,
    ),
  );
  try {
    await expect(stage()).rejects.toThrow();
    for (const table of ['posts', 'media_assets', 'social_accounts']) {
      const pendingCopy = await db().execute(
        sql`select id from ${sql.identifier(table)} where brand_id=${destinationId}`,
      );
      expect(pendingCopy.rows).toHaveLength(0);
    }
  } finally {
    await db().execute(
      sql`alter table brand_history drop constraint simulate_copy_failure`,
    );
  }
  expect((await stage()).status).toBe('staged');
  expect((await rest(client, 'brands/' + destinationId)).statusCode).toBe(404);
  expect((await stage()).status).toBe('staged');
  expect((await complete()).status).toBe('completed');
  expect((await complete()).status).toBe('completed');
  const rows = await db().execute(
    sql`select status from brands where id in (${d.brandId},${destinationId}) order by status`,
  );
  expect(rows.rows).toEqual([{ status: 'active' }, { status: 'transferred' }]);
  const original = await db().execute(
    sql`select status from publications where id in (${published},${job.id}) order by status`,
  );
  expect(original.rows).toEqual([
    { status: 'cancelled' },
    { status: 'published' },
  ]);
  expect(
    (await rest(d.owner.test.secret, 'publications/' + published)).statusCode,
  ).toBe(404);
  const history = await rest(client, 'brands/' + destinationId + '/history');
  expect(history.statusCode, history.body).toBe(200);
  await checkPages(
    client,
    'brands/' + destinationId + '/history',
    history.json().data,
  );
  expect(history.body).not.toContain('apiKeyId');
  expect(history.body).not.toContain(endpoint.secret);
  expect(history.json().data).toContainEqual(
    expect.objectContaining({
      kind: 'publication',
      data: expect.objectContaining({ status: 'queued', reviewRequired: true }),
    }),
  );
  const drafts = await rest(client, 'posts?brandId=' + destinationId);
  expect(drafts.json().data).toHaveLength(2);
  const draft = drafts
    .json()
    .data.find(
      (p: { content: { text: string } }) => p.content.text === 'Por revisar',
    );
  expect(draft.targets).toEqual([]);
  expect(draft.content.media[0].mediaId).not.toBe(mediaId);
  expect(
    (await rest(client, 'media/' + draft.content.media[0].mediaId)).json()
      .sha256,
  ).toBe(upload.json().sha256);
  const copied = await rest(client, 'media?brandId=' + destinationId);
  expect(copied.json().data).toEqual([
    expect.objectContaining({
      ...library,
      mediaId: draft.content.media[0].mediaId,
    }),
  ]);
  const temporary = await rest(
    client,
    'media?saved=false&brandId=' + destinationId,
  );
  expect(temporary.json().data).toEqual([
    expect.objectContaining({
      sha256: variant.json().sha256,
      sourceMediaId: draft.content.media[0].mediaId,
      transform: { mimeType: 'image/png' },
    }),
  ]);
  expect(
    (await rest(client, 'publications?brandId=' + destinationId)).json().data,
  ).toHaveLength(0);
  const accounts = await rest(client, 'accounts?brandId=' + destinationId);
  expect(accounts.json().data.map((a: { status: string }) => a.status)).toEqual(
    Array(3).fill('reconnect_required'),
  );
  const newPost = await rest(client, 'posts', {
    brandId: destinationId,
    content: { text: 'Privado del cliente' },
  });
  expect(newPost.statusCode, newPost.body).toBe(201);
  const post = vi.fn(async () => 200);
  await new WebhookWorker(local.database, local.pepper, { post }).tick();
  expect(post).not.toHaveBeenCalled();
  expect(
    (
      await db().execute(
        sql`select status from webhook_endpoints where id=${endpoint.id}`,
      )
    ).rows[0]?.status,
  ).toBe('revoked');
});
it('el titular retira la entrega antes de activar destino y recupera la marca sin duplicados', async () => {
  const d = await demo(),
    recipient = await demo();
  await publish(d);
  const { stage, complete, path, destinationId } = await handoff(d, recipient);
  await stage();
  await db().execute(
    sql`update posts set version=version+1, updated_at=now() where brand_id=${destinationId}`,
  );
  await expect(complete()).rejects.toThrow();
  const r = await rest(d.owner.test.secret, path + '/abort', {});
  expect(r.json().status).toBe('aborted');
  await expect(complete()).rejects.toThrow();
  expect((await rest(d.key, 'posts')).json().data).toHaveLength(1);
  expect(
    (
      await db().execute(
        sql`select id from posts where brand_id=${destinationId}`,
      )
    ).rowCount,
  ).toBe(0);
});
it('el cliente sin dependencias se detiene con una clave live y recupera la misma publicación desde un directorio vacío', async () => {
  const d = await demo();
  const cwd = mkdtempSync(join(tmpdir(), '2post-example-'));
  const run = promisify(execFile);
  const intent = randomUUID();
  copyFileSync(
    absolute('scripts/examples/quickstart.mts'),
    join(cwd, 'quickstart.mts'),
  );
  const env = { API: local.origin, BRAND_ID: d.brandId, INTENT: intent };
  const execute = (key: string) =>
    run(process.execPath, ['quickstart.mts'], {
      cwd,
      env: { ...env, TEST_KEY: key },
    });
  try {
    await expect(execute(d.owner.live.secret)).rejects.toThrow();
    const job = execute(d.key);
    const engine = new Execution(local.database, new SimulatedGateway(), {
      grace: 900,
      late: 60,
      perMinute: 600,
    });
    await expect
      .poll(async () => (await rest(d.key, 'publications')).json().data.length)
      .toBe(1);
    const id = (await rest(d.key, 'publications')).json().data[0].id as string;
    await engine.run({
      id,
      version: 1,
      workspaceId: d.owner.workspaceId,
      environment: 'test',
    });
    expect((await job).stdout).toContain('published');
    expect((await execute(d.key)).stdout).toContain(id);
    if (process.env.CHECK_CURL === '1') {
      copyFileSync(
        absolute('scripts/examples/quickstart.sh'),
        join(cwd, 'quickstart.sh'),
      );
      const curl = await run('bash', ['quickstart.sh'], {
        cwd,
        env: { ...env, TEST_KEY: d.key, PATH: process.env.PATH },
      });
      expect(curl.stdout).toContain(id);
      expect(curl.stdout).toContain('published');
      console.log(
        'cURL recuperó el mismo destino publicado por el cliente TypeScript.',
      );
    }
    expect((await rest(d.key, 'publications')).json().data).toHaveLength(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
it('envía por HTTPS, conserva el host verificado y nunca sigue una redirección ni acepta respuestas de más de 64 KiB', async () => {
  const dir = mkdtempSync(join(tmpdir(), '2post-tls-'));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-x509',
      '-days',
      '1',
      '-subj',
      '/CN=receiver.example.org',
      '-addext',
      'subjectAltName=DNS:receiver.example.org',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  const ca = readFileSync(cert);
  const d = await demo(),
    endpoint = await subscribe(d);
  const events: string[] = [];
  const server = createServer(
    { key: readFileSync(key), cert: ca },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const e = verify(
          body,
          String(req.headers['2post-signature']),
          String(req.headers['2post-event-id']),
          [endpoint.secret],
        );
        events.push(e.id);
        if (events.length === 1)
          res.writeHead(307, { location: 'https://other.invalid/' }).end();
        else if (events.length === 2) res.end('a'.repeat(65537));
        else res.writeHead(204).end();
      });
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('listener');
  const hosts: unknown[] = [];
  const socket = vi
    .spyOn(webhookTransport, 'request')
    .mockImplementation((opts, done) => {
      hosts.push([opts.hostname, opts.servername]);
      return request(
        { ...opts, hostname: '127.0.0.1', port: addr.port, ca },
        done,
      );
    });
  try {
    await publish(d);
    const worker = new WebhookWorker(local.database, local.pepper);
    for (let i = 0; i < 3; i++) {
      await db().execute(
        sql`update webhook_deliveries set next_attempt_at=now(),updated_at=now(),version=version+1 where endpoint_id=${endpoint.id}`,
      );
      await worker.deliver();
    }
    expect(events).toHaveLength(3);
    expect(new Set(events).size).toBe(1);
    expect(hosts).toEqual(
      Array(3).fill([address.address, 'receiver.example.org']),
    );
    const log = await rest(d.manager, endpoint.path + '/deliveries');
    expect(log.json().data[0]).toMatchObject({
      status: 'delivered',
      attempts: [
        { httpStatus: 307 },
        { result: 'network_error' },
        { httpStatus: 204 },
      ],
    });
  } finally {
    socket.mockRestore();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('reanuda los webhooks tras un ciclo vacío y dos workers respetan el próximo intento', async () => {
  const d = await demo();
  const { id, path } = await subscribe(d);
  const sent: string[] = [];
  const transport = {
    post: async (request: WebhookRequest) => {
      sent.push(request.eventId);
      return sent.length === 1 ? 503 : 204;
    },
  };
  const a = new WebhookWorker(local.database, local.pepper, transport);
  const b = new WebhookWorker(local.database, local.pepper, transport);
  await a.tick();
  expect(sent).toEqual([]);
  await publish(d);
  await Promise.all([a.tick(), b.tick()]);
  const first = (await rest(d.manager, path + '/deliveries')).json().data[0];
  expect(first).toMatchObject({ status: 'retry', attemptCount: 1 });
  await a.tick();
  expect(sent).toEqual([first.eventId]);
  await db().execute(
    sql`update webhook_deliveries set next_attempt_at=now()-interval '1 second',updated_at=now(),version=version+1 where endpoint_id=${id}`,
  );
  await Promise.all([a.tick(), b.tick()]);
  expect(sent).toEqual([first.eventId, first.eventId]);
  expect(
    (await rest(d.manager, path + '/deliveries')).json().data[0],
  ).toMatchObject({ status: 'delivered', attemptCount: 2 });
});

it('recupera un intento interrumpido, agota los reintentos y conserva el resultado social', async () => {
  const d = await demo();
  const { id, path } = await subscribe(d);
  const publicationId = await publish(d);
  await db().execute(
    sql`with leased as (update webhook_deliveries set status='delivering',attempt_count=1,version=version+1,updated_at=now(),next_attempt_at=now()-interval '1 minute' where endpoint_id=${id} returning id) insert into webhook_delivery_attempts(delivery_id,ordinal) select id,1 from leased`,
  );
  const post = vi.fn(async () => 503);
  const sender = new WebhookWorker(local.database, local.pepper, { post });
  for (let i = 2; i <= 8; i++) {
    await db().execute(
      sql`update webhook_deliveries set next_attempt_at=now(),updated_at=now(),version=version+1 where endpoint_id=${id}`,
    );
    await sender.deliver();
  }
  await sender.deliver();
  expect(post).toHaveBeenCalledTimes(7);
  const history = (await rest(d.manager, path + '/deliveries')).json().data[0];
  expect(history).toMatchObject({ status: 'dead', attemptCount: 8 });
  expect(history.attempts).toContainEqual(
    expect.objectContaining({ result: 'interrupted' }),
  );
  await db().execute(
    sql`update webhook_endpoints set failed_since=now()-interval '73 hours',updated_at=now(),version=version+1 where id=${id}`,
  );
  await sender.tick();
  expect((await rest(d.manager, path)).json().status).toBe('disabled');
  const p = (await rest(d.key, 'publications/' + publicationId)).json();
  expect(p.status).toBe('published');
  expect(p.attempts).toHaveLength(1);
  await db().execute(
    sql`update public_events set created_at=now()-interval '31 days' where brand_id=${d.brandId}`,
  );
  expect((await rest(d.key, 'events')).json().data).toEqual([]);
  expect((await rest(d.key, 'events/' + history.eventId)).statusCode).toBe(404);
});
it('bloquea entregas pendientes cuando el titular revoca la clave de integración', async () => {
  const d = await demo();
  const { path } = await subscribe(d);
  await publish(d);
  const owner = d.owner.test.secret;
  const r = await rest(
    owner,
    'api-keys/' + d.integrationId,
    undefined,
    'DELETE',
  );
  expect(r.statusCode).toBeLessThan(300);
  const post = vi.fn(async () => 204);
  await new WebhookWorker(local.database, local.pepper, { post }).deliver();
  expect(post).not.toHaveBeenCalled();
  expect((await rest(owner, path)).json().status).toBe('revoked');
});
it('entrega un evento firmado por cada una de las tres publicaciones simuladas con imagen', async () => {
  const d = await demo();
  const { secret } = await subscribe(d);
  const upload = await local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + d.brandId,
    headers: { authorization: 'Bearer ' + d.key, 'content-type': 'image/jpeg' },
    payload: await sourcePhoto(),
  });
  const res = await rest(d.key, 'publish', {
    ...d.input,
    content: { text: 'Prueba', media: [{ mediaId: upload.json().mediaId }] },
    targets: ['x', 'bluesky', 'linkedin'].map((network) => ({ network })),
  });
  expect(res.statusCode, res.body).toBe(202);
  const engine = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  const ids = new Set<string>();
  const worker = new WebhookWorker(local.database, local.pepper, {
    post: async (r, active) => {
      if (!(await active())) throw Error('revoked');
      const e = verify(Buffer.from(r.body), r.signature, r.eventId, [secret]);
      ids.add(e.data.object.id);
      return 204;
    },
  });
  const sent = res.json().publications as { id: string; version: number }[];
  for (const p of sent) {
    await engine.run({
      id: p.id,
      version: p.version,
      workspaceId: d.owner.workspaceId,
      environment: 'test',
    });
    await worker.deliver();
  }
  expect(ids.size).toBe(3);
  expect(ids).toEqual(new Set(sent.map((p) => p.id)));
  expect((await rest(d.key, 'posts')).json().data[0].status).toBe('published');
});

it('un espacio con muchas entregas atrasadas y receptores lentos no aplaza las de otro', async () => {
  await db().execute(
    sql`update webhook_deliveries set status='cancelled',updated_at=now(),version=version+1 where status in ('pending','retry','delivering')`,
  );
  const noisy = await demo(),
    quiet = await demo();
  for (let i = 0; i < 4; i++) await subscribe(noisy);
  for (let i = 0; i < 5; i++) await publish(noisy);
  await db().execute(
    sql`update webhook_deliveries set next_attempt_at=now()-interval '1 hour',updated_at=now(),version=version+1 where brand_id=${noisy.brandId}`,
  );
  await subscribe(quiet);
  await publish(quiet);
  const order: string[] = [];
  const release: (() => void)[] = [];
  const worker = new WebhookWorker(local.database, local.pepper, {
    post: async ({ body }) => {
      const { brandId } = JSON.parse(body) as { brandId: string };
      order.push(brandId);
      if (brandId === noisy.brandId)
        await new Promise<void>((resolve) => release.push(resolve));
      return 204;
    },
  });
  const first = worker.tick();
  await expect.poll(() => order).toContain(quiet.brandId);
  await expect.poll(() => release.length).toBe(3);
  // Los tres huecos ocupados siguen esperando. El cuarto atiende al otro espacio.
  await publish(quiet);
  const second = worker.tick();
  await expect
    .poll(() => order.filter((id) => id === quiet.brandId))
    .toHaveLength(2);
  let ended = false;
  const all = Promise.all([first, second]).finally(() => {
    ended = true;
  });
  while (!ended) {
    release.splice(0).forEach((done) => done());
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await all;
});
