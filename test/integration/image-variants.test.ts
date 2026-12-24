import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import {
  collectImages,
  Execution,
  operateReviewer,
  SimulatedGateway,
} from '../helpers/compiled.js';
import { passkey } from '../helpers/passkey.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

type Media = {
  mediaId: string;
  version: number;
  bytes: number;
  sha256: string;
  mimeType: string;
};
type Body = Record<string, unknown>;
const day = 86400000;
let local: Awaited<ReturnType<typeof pilot>>;
let webp: Buffer;
beforeAll(async () => {
  local = await pilot();
  webp = await sharp(await sourcePhoto())
    .webp()
    .toBuffer();
});
afterAll(() => local?.close());

async function call(
  key: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  payload?: Body | Buffer,
  headers: Record<string, string> = {},
) {
  const r = await local.app.inject({
    method,
    url: '/v1/' + path,
    headers: { authorization: 'Bearer ' + key, ...headers },
    ...(payload ? { payload } : {}),
  });
  return { status: r.statusCode, body: r.body ? r.json() : undefined };
}
const code = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
const intent = () => ({ 'idempotency-key': randomUUID() });
async function upload(key: string, brandId: string) {
  const r = await call(key, 'POST', 'media?brandId=' + brandId, webp, {
    'content-type': 'image/webp',
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Media;
}
const prepare = (
  key: string,
  mediaId: string,
  changes: Body,
  headers = intent(),
) => call(key, 'POST', 'media/' + mediaId + '/variants', changes, headers);
async function variantOf(key: string, mediaId: string, changes: Body) {
  const r = await prepare(key, mediaId, changes);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Media;
}
async function demo() {
  const owner = await local.bootstrap('Davion', randomUUID() + '@example.test');
  const invited = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in invited)) throw new Error('invitation');
  const { brandId } = invited;
  const admin = owner.test.secret;
  const agentId = invited.key.agentId!;
  for (const action of ['approvals:read', 'approvals:review'])
    await call(admin, 'POST', 'grants', { action, brandId, agentId });
  return { owner, admin, key: invited.key.secret, agentId, brandId };
}
async function connect(key: string) {
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  return client;
}
async function human(id: string, payload: Body) {
  const r = await local.app.inject({
    method: 'POST',
    url: '/review/' + id,
    headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    payload,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
async function reviewer(brandId: string) {
  const user = passkey();
  const enrolled = await operateReviewer(local.database, {
    operation: 'enrollReviewer',
    brandId,
  });
  const input = { purpose: 'enroll', ticket: enrolled.ticket };
  const { challenge } = (await human(enrolled.reviewerId, input)).options;
  await human(enrolled.reviewerId, {
    ...input,
    challenge,
    proof: user.register(challenge),
  });
  const verify = async (id: string, body: Body) => {
    const next = (await human(id, body)).options.challenge;
    return human(id, { ...body, challenge: next, proof: user.verify(next) });
  };
  return {
    view: (id: string) => verify(id, { purpose: 'view' }),
    decide: (id: string, ticket: string, choice: Body) =>
      verify(id, { ticket, ...choice }),
  };
}
const collect = (days: number) =>
  local.database.db.transaction((tx) =>
    collectImages(tx, 'test', new Date(Date.now() + days * day)),
  );
const sha = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

it('un agente directo prepara la variante por MCP y una persona compara, rechaza y aprueba lo que se envía', async () => {
  const { key, brandId, owner } = await demo();
  const person = await reviewer(brandId);
  const source = await upload(key, brandId);
  const plan = (linkedin: string) => ({
    brandId,
    content: { text: 'Foto', media: [{ mediaId: source.mediaId }] },
    targets: [
      { network: 'x' },
      {
        network: 'linkedin',
        content: { media: [{ mediaId: linkedin, altText: 'Tierra' }] },
      },
    ],
  });
  const blocked = await call(
    key,
    'POST',
    'publish/validate',
    plan(source.mediaId),
  );
  expect(blocked.body).toMatchObject({
    decision: 'blocked',
    targets: [
      { errors: [] },
      { errors: [{ code: 'media_invalid_for_network' }] },
    ],
  });

  const client = await connect(key);
  let variant: Media;
  try {
    const made = await client.callTool({
      name: 'prepare_image_variant',
      arguments: {
        mediaId: source.mediaId,
        mimeType: 'image/jpeg',
        maxWidth: 100,
        idempotencyKey: randomUUID(),
      },
    });
    expect(made.structuredContent).toMatchObject({
      saved: false,
      mimeType: 'image/jpeg',
      width: 100,
      sourceMediaId: source.mediaId,
      transform: { mimeType: 'image/jpeg', maxWidth: 100 },
    });
    variant = made.structuredContent as unknown as Media;
    const check = await client.callTool({
      name: 'validate_post',
      arguments: plan(variant.mediaId),
    });
    expect(JSON.stringify(check.content)).toContain(
      'variante con aprobación humana',
    );
    expect(check.structuredContent).toMatchObject({
      decision: 'approval_required',
      targets: [
        { autonomy: 'direct', requiresApproval: false },
        {
          autonomy: 'direct',
          requiresApproval: true,
          approvalReason: 'media_variant',
          errors: [],
          image: { mediaId: variant.mediaId, sha256: variant.sha256 },
          imageSource: { mediaId: source.mediaId, sha256: source.sha256 },
        },
      ],
    });
  } finally {
    await client.close();
  }

  const send = () =>
    call(key, 'POST', 'publish', plan(variant.mediaId), intent());
  const first = await send();
  expect(first.status, JSON.stringify(first.body)).toBe(202);
  expect(first.body.status).toBe('pending');
  const seen = await person.view(first.body.approvalId);
  expect(Object.keys(seen.images).toSorted()).toEqual(
    [source.sha256, variant.sha256].toSorted(),
  );
  for (const [digest, url] of Object.entries<string>(seen.images))
    expect(sha(Buffer.from(url.split(';base64,')[1]!, 'base64'))).toBe(digest);
  expect(
    await person.decide(first.body.approvalId, seen.ticket, {
      purpose: 'rejected',
      reason: 'Demasiado pequeña',
    }),
  ).toMatchObject({ status: 'rejected' });

  const second = await send();
  const { ticket } = await person.view(second.body.approvalId);
  const accepted = await person.decide(second.body.approvalId, ticket, {
    purpose: 'approved',
  });
  expect(accepted.status).toBe('approved');
  const gateway = new SimulatedGateway();
  const create = vi.spyOn(gateway, 'create');
  const worker = new Execution(local.database, gateway, {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  for (const { id } of accepted.publications)
    await worker.run({
      id,
      workspaceId: owner.workspaceId,
      version: 1,
      environment: 'test',
    });
  expect(
    Object.fromEntries(
      create.mock.calls.map(([{ network, image }]) => [
        network,
        sha(image!.payload),
      ]),
    ),
  ).toEqual({ x: source.sha256, linkedin: variant.sha256 });
  // La aprobación no se hereda en otro envío.
  expect((await send()).body.status).toBe('pending');
});

it('reprogramar exige otra aprobación, cancelar no, y solo preparar sigue impidiendo el envío', async () => {
  const { admin, key, brandId, agentId } = await demo();
  const person = await reviewer(brandId);
  const source = await upload(key, brandId);
  const { mediaId } = await variantOf(key, source.mediaId, { maxWidth: 90 });
  const at = (hours: number) =>
    new Date(Date.now() + hours * 3600000).toISOString();
  const plan = {
    brandId,
    content: { text: 'Foto', media: [{ mediaId }] },
    targets: [{ network: 'bluesky' }],
  };
  const sent = await call(
    key,
    'POST',
    'publish',
    { ...plan, scheduledAt: at(2) },
    intent(),
  );
  const { ticket } = await person.view(sent.body.approvalId);
  const done = await person.decide(sent.body.approvalId, ticket, {
    purpose: 'approved',
  });
  const path = 'publications/' + done.publications[0].id;
  const { version } = (await call(key, 'GET', path)).body;
  const edit = (body: Body) =>
    call(key, 'PATCH', path, body, {
      ...intent(),
      'if-match': '"' + version + '"',
    });
  const moved = await edit({ scheduledAt: at(3) });
  expect(moved.body).toMatchObject({
    status: 'pending',
    previousRemainsActive: true,
    targets: [{ approvalReason: 'media_variant' }],
  });
  const change = await person.view(moved.body.approvalId);
  expect(Object.keys(change.images)).toHaveLength(2);
  const applied = await person.decide(moved.body.approvalId, change.ticket, {
    purpose: 'approved',
  });
  expect(applied.status).toBe('approved');
  const cancelled = await call(key, 'POST', path + '/cancel', {}, intent());
  expect(cancelled.body.status, JSON.stringify(cancelled.body)).toBe(
    'cancelled',
  );

  // Al volver a la imagen original, el agente recupera su autonomía.
  const plain = {
    ...plan,
    content: { text: 'Foto', media: [{ mediaId: source.mediaId }] },
  };
  const direct = await call(key, 'POST', 'publish/validate', plain);
  expect(direct.body.decision).toBe('direct');
  expect(direct.body.targets[0]).not.toHaveProperty('imageSource');

  const policy = await call(
    admin,
    'PUT',
    'brands/' + brandId + '/autonomy/' + agentId,
    { default: 'draft_only' },
    { 'if-match': '"1"' },
  );
  expect(policy.status, JSON.stringify(policy.body)).toBe(200);
  await variantOf(key, source.mediaId, { maxWidth: 80 });
  const stopped = await call(key, 'POST', 'publish', plan, intent());
  expect(code(stopped)).toBe('draft_only');
});

it('conserva la imagen de partida mientras exista la variante', async () => {
  const { key, brandId } = await demo();
  const source = await upload(key, brandId);
  const variant = await variantOf(key, source.mediaId, { maxWidth: 90 });
  const get = (m: Media) => call(key, 'GET', 'media/' + m.mediaId);
  expect((await get(source)).body).toMatchObject({
    expiresAt: null,
    retentionReasons: ['variant'],
  });
  const saved = await call(
    key,
    'PATCH',
    'media/' + variant.mediaId,
    { saved: true },
    { 'if-match': '"' + variant.version + '"' },
  );
  expect(saved.status).toBe(200);
  await collect(30);
  expect((await get(source)).status).toBe(200);
  await call(
    key,
    'PATCH',
    'media/' + variant.mediaId,
    { saved: false },
    { 'if-match': '"' + saved.body.version + '"' },
  );
  // Primero vence la variante y después la imagen que solo ella retenía.
  await collect(40);
  expect((await get(variant)).status).toBe(404);
  await collect(50);
  expect((await get(source)).status).toBe(404);
});

it('repite sin duplicar y rechaza cadenas, cambios nulos, permisos y recursos ajenos', async () => {
  const { admin, key, brandId } = await demo();
  const source = await upload(key, brandId);
  const headers = intent();
  const changes = { mimeType: 'image/png' };
  const pair = await Promise.all([
    prepare(key, source.mediaId, changes, headers),
    prepare(key, source.mediaId, changes, headers),
  ]);
  const made = pair.find((r) => r.status === 201)!;
  for (const r of pair)
    if (r.status === 201) expect(r.body).toEqual(made.body);
    else expect(code(r)).toBe('idempotency_request_in_progress');
  expect((await prepare(key, source.mediaId, changes, headers)).body).toEqual(
    made.body,
  );
  const { rows } = await local.database.db.execute(
    sql`select count(*)::int total from media_assets where brand_id=${brandId}`,
  );
  expect(rows).toEqual([{ total: 2 }]);
  expect(
    code(await prepare(key, source.mediaId, { maxWidth: 50 }, headers)),
  ).toBe('idempotency_key_reused');
  const chained = await prepare(key, made.body.mediaId, { maxWidth: 50 });
  expect(chained.body.error).toMatchObject({
    code: 'media_variant_source',
    details: { sourceMediaId: source.mediaId },
  });
  expect(code(await prepare(key, source.mediaId, {}))).toBe(
    'media_variant_unchanged',
  );
  expect(code(await prepare(key, source.mediaId, { maxWidth: 5000 }))).toBe(
    'media_variant_unchanged',
  );
  for (const body of [
    { mimeType: 'image/gif' },
    { maxWidth: 0 },
    { background: 'blanco' },
    { crop: true },
  ])
    expect((await prepare(key, source.mediaId, body)).status).toBe(422);
  expect(
    code(
      await call(key, 'POST', 'media/' + source.mediaId + '/variants', changes),
    ),
  ).toBe('idempotency_key_required');
  const stranger = await demo();
  expect((await prepare(stranger.key, source.mediaId, changes)).status).toBe(
    404,
  );
  const agent = await call(admin, 'POST', 'agents', { name: 'lector' });
  const agentId = agent.body.id;
  const reader = await call(admin, 'POST', 'api-keys', {
    agentId,
    name: 'lector',
  });
  await call(admin, 'POST', 'grants', {
    agentId,
    brandId,
    action: 'posts:read',
  });
  expect(
    (await prepare(reader.body.secret, source.mediaId, changes)).status,
  ).toBe(403);
});

it('copia la variante con su imagen de partida, completa o nada, y mantiene la revisión', async () => {
  const { owner, key, brandId } = await demo();
  const live = owner.live.secret;
  const [from, to] = await Promise.all(
    ['Origen', 'Destino'].map(
      async (name) => (await call(live, 'POST', 'brands', { name })).body.id,
    ),
  );
  const source = await upload(live, from);
  const variant = await variantOf(live, source.mediaId, {
    mimeType: 'image/jpeg',
  });
  const both = source.bytes + variant.bytes;
  const copy = (admin: string, mediaId: string, body: Body) =>
    call(admin, 'POST', 'media/' + mediaId + '/copies', body, intent());
  const refused = await copy(live, variant.mediaId, { destinationBrandId: to });
  expect(refused.body.error).toMatchObject({
    code: 'media_sources_required',
    details: { requiredBytes: both },
  });
  const limit = (bytes: number) =>
    local.database.db.execute(
      sql`update subscription_allocations set storage_bytes=${bytes},version=version+1,updated_at=now() where workspace_id=${owner.workspaceId}`,
    );
  const request = { destinationBrandId: to, includeSources: true };
  await limit(both * 2 - 1);
  expect(code(await copy(live, variant.mediaId, request))).toBe(
    'storage_limit_exceeded',
  );
  expect(
    (await call(live, 'GET', 'media?saved=false&brandId=' + to)).body.data,
  ).toEqual([]);
  await limit(both * 2);
  const done = await copy(live, variant.mediaId, request);
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  expect(done.body).toMatchObject({
    addedBytes: both,
    sha256: variant.sha256,
    transform: { mimeType: 'image/jpeg' },
  });
  expect(done.body.sourceMediaId).not.toBe(source.mediaId);
  expect(
    (await call(live, 'GET', 'media/' + done.body.sourceMediaId)).body,
  ).toMatchObject({ brandId: to, sha256: source.sha256 });
  expect(
    (
      await local.database.db.execute(
        sql`select occupied_bytes::int occupied,reserved_bytes::int reserved from subscription_allocations where workspace_id=${owner.workspaceId}`,
      )
    ).rows,
  ).toEqual([{ occupied: both * 2, reserved: 0 }]);
  expect(code(await prepare(live, source.mediaId, { maxWidth: 20 }))).toBe(
    'storage_limit_exceeded',
  );

  // En la marca de la demostración, la copia recibida también exige revisión.
  const admin = owner.test.secret;
  const elsewhere = (await call(admin, 'POST', 'brands', { name: 'Otra' })).body
    .id;
  const original = await upload(admin, elsewhere);
  const other = await variantOf(admin, original.mediaId, { maxWidth: 90 });
  const received = await copy(admin, other.mediaId, {
    destinationBrandId: brandId,
    includeSources: true,
  });
  const check = await call(key, 'POST', 'publish/validate', {
    brandId,
    content: { text: 'Foto', media: [{ mediaId: received.body.mediaId }] },
    targets: [{ network: 'x' }],
  });
  expect(check.body.decision).toBe('approval_required');
});

it('reintentar exige otra aprobación al agente, y resolver un envío incierto solo a quien administra', async () => {
  const { owner, admin, key, brandId } = await demo();
  const person = await reviewer(brandId);
  const source = await upload(key, brandId);
  const { mediaId } = await variantOf(key, source.mediaId, { maxWidth: 90 });
  const worker = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  const run = async (behavior: string) => {
    const account = await call(admin, 'POST', 'test/accounts', {
      brandId,
      network: 'bluesky',
      behavior,
    });
    const sent = await call(
      key,
      'POST',
      'publish',
      {
        brandId,
        content: { text: 'Foto', media: [{ mediaId }] },
        targets: [{ accountId: account.body.id }],
      },
      intent(),
    );
    const { ticket } = await person.view(sent.body.approvalId);
    const done = await person.decide(sent.body.approvalId, ticket, {
      purpose: 'approved',
    });
    const id = done.publications[0].id as string;
    await worker.run({
      id,
      workspaceId: owner.workspaceId,
      version: 1,
      environment: 'test',
    });
    return 'publications/' + id;
  };
  const failed = await run('fail_permanent');
  expect((await call(key, 'GET', failed)).body.status).toBe('failed');
  const retried = await call(key, 'POST', failed + '/retry', {}, intent());
  expect(retried.body, JSON.stringify(retried.body)).toMatchObject({
    status: 'pending',
    targets: [{ approvalReason: 'media_variant' }],
  });
  const { ticket } = await person.view(retried.body.approvalId);
  expect(
    await person.decide(retried.body.approvalId, ticket, {
      purpose: 'approved',
    }),
  ).toMatchObject({ status: 'approved' });
  expect((await call(key, 'GET', failed)).body.status).toBe('queued');

  const uncertain = await run('timeout_unknown');
  expect((await call(key, 'GET', uncertain)).body.status).toBe('unknown');
  const forced = await call(
    admin,
    'POST',
    uncertain + '/retry',
    { acknowledgeDuplicateRisk: true, reason: 'Comprobado en la cuenta' },
    intent(),
  );
  expect(forced.body.status, JSON.stringify(forced.body)).toBe('queued');
});
