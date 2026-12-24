import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  commercialCommand,
  recordCommercial,
  RequestNotSent,
  Scheduler,
  TokenStore,
  SocialClients,
  XClient,
} from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';
import { socialJourney, type Journey } from '../helpers/social-journey.js';

const origin = 'http://127.0.0.1:3458';
const secret = 'x-app-secret-value';
let local: Awaited<ReturnType<typeof pilot>>;
let journey: Journey;
beforeAll(async () => {
  local = await pilot(undefined, {
    SOCIAL_CREDENTIAL_KEY: randomBytes(32).toString('hex'),
    X_PILOT_ORIGIN: origin,
    X_CLIENT_ID: 'x-client_id-123',
    X_CLIENT_SECRET: secret,
  });
  journey = socialJourney(local, 'x', 'X', origin);
});
afterAll(async () => {
  await local?.close();
});
beforeEach(() => budget(5000, 9000));

function operate(command: object) {
  return recordCommercial(
    local.database,
    commercialCommand.parse({ reference: randomUUID(), ...command }),
  );
}
const budget = (balanceCents: number, monthlyCeilingCents: number) =>
  operate({ operation: 'setXBudget', balanceCents, monthlyCeilingCents });
async function providerBudget() {
  const { rows } = await local.database.db.execute<{
    left: number;
    reserved: number;
    month: number;
  }>(
    sql`select (funded_micros-spent_micros)::float8 as left,reserved_micros::float8 reserved,month_spent_micros::float8 as month from provider_budgets`,
  );
  return rows[0]!;
}

function provider() {
  const seen = {
    calls: [] as string[],
    auth: [] as (string | null)[],
    form: new URLSearchParams(),
    post: undefined as Record<string, unknown> | undefined,
    alt: undefined as unknown,
    user: '900100200',
    scope: 'tweet.read tweet.write users.read offline.access media',
    create: 201 as number | 'lost' | 'no-id' | 'capped',
    upload: 200,
    refresh: 200 as number | 'not-sent' | 'lost',
    tokens: 0,
  };
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    seen.calls.push(req.method + ' ' + url.pathname);
    seen.auth.push(req.headers.get('authorization'));
    const failure = (status: number) =>
      Response.json(
        { title: 'No' },
        { status, headers: { 'retry-after': '20' } },
      );
    switch (url.pathname) {
      case '/2/oauth2/token':
        seen.form = new URLSearchParams(await req.text());
        if (seen.form.get('grant_type') === 'refresh_token') {
          if (seen.refresh === 'not-sent') throw new RequestNotSent('Offline');
          if (seen.refresh === 'lost') throw new TypeError('Lost');
          if (seen.refresh !== 200) return failure(seen.refresh);
        }
        seen.tokens++;
        return Response.json({
          access_token: 'x-access-' + seen.tokens,
          refresh_token: 'x-refresh-' + seen.tokens,
          expires_in: 7200,
          scope: seen.scope,
        });
      case '/2/users/me':
        return Response.json({
          data: { id: seen.user, name: 'David', username: 'davosdo' },
        });
      case '/2/media/upload':
        await req.arrayBuffer();
        return seen.upload === 200
          ? Response.json({ data: { id: '67890' } })
          : failure(seen.upload);
      case '/2/media/metadata':
        seen.alt = await req.json();
        return Response.json({ data: { id: '67890' } });
      case '/2/tweets':
        seen.post = (await req.json()) as Record<string, unknown>;
        if (seen.create === 'lost') throw new TypeError('Lost after create');
        if (seen.create === 'no-id')
          return Response.json({ data: {} }, { status: 201 });
        if (seen.create === 'capped')
          return Response.json(
            { type: 'https://api.x.com/2/problems/usage-capped' },
            { status: 429 },
          );
        return seen.create === 201
          ? Response.json(
              { data: { id: '1870000000000000001', text: 'ok' } },
              { status: 201 },
            )
          : failure(seen.create);
      default:
        throw new Error('Unexpected request ' + url.pathname);
    }
  };
  const client = local.app.get(XClient);
  vi.spyOn(client, 'transport').mockImplementation(transport);
  return { seen, client };
}
const creates = (seen: { calls: string[] }) =>
  seen.calls.filter((c) => c === 'POST /2/tweets').length;

type Owner = Awaited<ReturnType<Journey['owner']>>;
async function subscribe(d: Owner, bonusMicros = 10_000_000) {
  const { rows } = await local.database.db.execute<{ id: string }>(
    sql`select subscription_id id from subscription_allocations where workspace_id=${d.workspaceId}`,
  );
  const subscriptionId = rows[0]!.id;
  await operate({ operation: 'fundWelcome', amountCents: 1000 });
  await operate({ operation: 'reserveWelcome', subscriptionId });
  await operate({
    operation: 'payment',
    mode: 'activate',
    subscriptionId,
    plan: 'Builder',
    amountCents: 900,
    distribution: [share(d, bonusMicros)],
  });
  return subscriptionId;
}
const share = (d: Owner, bonusMicros: number) => ({
  workspaceId: d.workspaceId,
  accounts: 5,
  publications: 300,
  storageBytes: 1024 ** 3,
  bonusMicros,
});
async function connected(bonus?: number) {
  const d = await journey.owner();
  const subscriptionId = await subscribe(d, bonus);
  const { seen, client } = provider();
  const { redirect, back, session } = await journey.consent(d, 'code=sample');
  expect(back.statusCode, JSON.stringify(session)).toBe(200);
  const balance = async () =>
    (await journey.rest(d.key, 'me')).body.workspaces[0].billing;
  return {
    ...d,
    ...(await journey.publisher(d)),
    seen,
    client,
    redirect,
    subscriptionId,
    balance,
    accountId: session.accountId as string,
  };
}
async function act(d: Owner, id: string, action: string, body: object) {
  return local.app.inject({
    method: 'POST',
    url: '/v1/publications/' + id + '/' + action,
    headers: {
      authorization: 'Bearer ' + d.key,
      'idempotency-key': randomUUID(),
    },
    payload: { reason: 'Comprobado en el perfil', ...body },
  });
}

it('exige un plan de pago y conecta la cuenta con su usuario y tokens cifrados', async () => {
  const free = await journey.owner();
  provider();
  const denied = await journey.rest(free.key, 'accounts/connect', {
    brandId: free.brandId,
    network: 'x',
  });
  expect(denied).toMatchObject({
    status: 409,
    body: { error: { code: 'plan_limit_exceeded' } },
  });
  const before = await providerBudget();
  const d = await connected();
  expect(d.redirect.origin + d.redirect.pathname).toBe(
    'https://x.com/i/oauth2/authorize',
  );
  expect(Object.fromEntries(d.redirect.searchParams)).toMatchObject({
    client_id: 'x-client_id-123',
    code_challenge_method: 'S256',
    redirect_uri: origin + '/connect/callback',
    scope: 'tweet.read tweet.write users.read offline.access media',
  });
  expect(d.redirect.href).not.toContain(secret);
  expect(d.seen.form.get('code_verifier')).toHaveLength(43);
  expect(d.seen.auth[0]).toBe(
    'Basic ' + Buffer.from('x-client_id-123:' + secret).toString('base64'),
  );
  const accounts = await journey.rest(d.key, 'accounts?network=x');
  expect(accounts.body.data).toMatchObject([
    { name: '@davosdo', status: 'active' },
  ]);
  const { rows } = await local.database.db.execute<{ sealed_session: string }>(
    sql`select sealed_session from social_credentials where social_account_id=${d.accountId}`,
  );
  expect(rows[0]!.sealed_session).not.toContain('x-refresh');
  expect((await providerBudget()).left).toBe(before.left - 10000);
  const networks = await journey.rest(d.key, 'networks');
  expect(networks.body.data[0]).toMatchObject({
    network: 'x',
    availability: 'available',
    cost: { model: 'prepaid', priceVerifiedAt: '2026-12-24' },
    verifiedAt: null,
  });
});

it('muestra el precio, lo reserva y lo cobra una vez sin usar la cuota general', async () => {
  const d = await connected();
  const start = await providerBudget();
  const content = { text: 'Novedades en https://a.test' };
  const plan = { brandId: d.brandId, content, targets: [{ network: 'x' }] };
  const view = await journey.rest(d.agent, 'publish/validate', plan);
  expect(view.body).toMatchObject({
    decision: 'direct',
    includedUnitsTotal: 0,
    xTotalMicros: 250000,
    simulatedXTotalMicros: 0,
    targets: [{ costClass: 'with_url', xChargeMicros: 250000 }],
  });
  expect(await d.send(content, { expectedXTotalMicros: 20000 })).toMatchObject({
    status: 409,
    body: { error: { code: 'price_changed' } },
  });
  expect(await providerBudget()).toEqual(start);
  const sent = await d.send(content, { expectedXTotalMicros: 250000 });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  expect(await d.balance()).toMatchObject({
    publications: { used: 0, reserved: 0 },
    x: {
      bonusMicros: 10_000_000,
      reservedBonusMicros: 250000,
      publications: { limit: 50, used: 0, reserved: 1, available: 49 },
    },
  });
  expect((await providerBudget()).reserved).toBe(start.reserved + 200000);
  expect(await d.run(sent.body.publications[0].id)).toMatchObject({
    status: 'published',
    externalId: '1870000000000000001',
    externalUrl: 'https://x.com/i/status/1870000000000000001',
  });
  expect(d.seen.post).toEqual({ text: content.text });
  expect(creates(d.seen)).toBe(1);
  expect(await d.balance()).toMatchObject({
    publications: { used: 0, reserved: 0 },
    x: {
      bonusMicros: 9_750_000,
      reservedBonusMicros: 0,
      publications: { used: 1, reserved: 0, available: 49 },
    },
  });
  expect(await providerBudget()).toEqual({
    left: start.left - 200000,
    reserved: start.reserved,
    month: start.month + 200000,
  });
  // El bono gastado no vuelve al repartir de nuevo la suscripción.
  const { subscriptionId } = d;
  await operate({
    operation: 'allocate',
    subscriptionId,
    distribution: [share(d, 10_000_000)],
  });
  expect((await d.balance()).x.bonusMicros).toBe(9_750_000);
  await expect(
    operate({
      operation: 'allocate',
      subscriptionId,
      distribution: [share(d, 200000)],
    }),
  ).rejects.toThrow('committed_bonus');
});

it('sube la imagen con su texto alternativo y estima también ese coste', async () => {
  const d = await connected();
  const upload = await local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + d.brandId,
    headers: {
      authorization: 'Bearer ' + d.agent,
      'content-type': 'image/jpeg',
    },
    payload: await sourcePhoto(),
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const { mediaId } = upload.json();
  const content = { text: 'Foto', media: [{ mediaId, altText: 'La Tierra' }] };
  const { left } = await providerBudget();
  expect(await d.publish(content)).toMatchObject({ status: 'published' });
  expect(d.seen.post).toEqual({
    text: 'Foto',
    media: { media_ids: ['67890'] },
  });
  expect(d.seen.alt).toEqual({
    id: '67890',
    metadata: { alt_text: { text: 'La Tierra' } },
  });
  expect((await providerBudget()).left).toBe(left - 20000);
  d.seen.upload = 500;
  expect(await d.publish(content)).toMatchObject({
    status: 'failed',
    errorCode: 'media_upload_failed',
  });
  expect(creates(d.seen)).toBe(1);
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 9_980_000,
    reservedBonusMicros: 0,
  });
});

it.each([
  [403, { status: 'failed', errorCode: 'provider_rejected' }, 0],
  [401, { status: 'failed', errorCode: 'account_reconnect_required' }, 0],
  [402, { status: 'failed', errorCode: 'provider_budget_exhausted' }, 0],
  ['capped', { status: 'failed', errorCode: 'provider_budget_exhausted' }, 0],
  [
    429,
    { status: 'retry_scheduled', errorCode: 'provider_rate_limited' },
    20000,
  ],
  [503, { status: 'unknown' }, 20000],
  ['lost', { status: 'unknown' }, 20000],
  ['no-id', { status: 'unknown' }, 20000],
] as const)(
  'ante %s conserva o devuelve el saldo y cuenta el intento en el presupuesto',
  async (create, expected, reserved) => {
    const d = await connected();
    const { left } = await providerBudget();
    d.seen.create = create;
    expect(await d.publish({ text: 'Hola' })).toMatchObject(expected);
    expect(creates(d.seen)).toBe(1);
    expect((await d.balance()).x).toMatchObject({
      bonusMicros: 10_000_000,
      reservedBonusMicros: reserved,
      publications: { used: 0, reserved: reserved ? 1 : 0 },
    });
    expect(await providerBudget()).toMatchObject({
      left: left - 15000,
      reserved: 0,
    });
  },
);

it('cobra una vez tras un reintento automático y suma ambos intentos al gasto de 2post', async () => {
  const d = await connected();
  const { left } = await providerBudget();
  d.seen.create = 429;
  const first = await d.publish({ text: 'Hola' });
  await local.database.db.execute(
    sql`update publications set next_attempt_at=now()-interval '1 second' where id=${first.id}`,
  );
  const { rows } = await local.database.db.execute<{ version: number }>(
    sql`select version::int from publications where id=${first.id}`,
  );
  d.seen.create = 201;
  expect(await d.run(first.id, rows[0]!.version)).toMatchObject({
    status: 'published',
  });
  expect((await providerBudget()).left).toBe(left - 30000);
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 9_980_000,
    reservedBonusMicros: 0,
    publications: { used: 1, reserved: 0 },
  });
});

it('libera o cobra un resultado incierto cuando una persona lo resuelve', async () => {
  const d = await connected();
  d.seen.create = 'lost';
  const a = await d.publish({ text: 'Uno' });
  const b = await d.publish({ text: 'Dos' });
  expect((await d.balance()).x.reservedBonusMicros).toBe(40000);
  const first = await act(d, a.id, 'resolve', {
    outcome: 'published',
    externalId: '1870000000000000009',
  });
  expect(first.statusCode, first.body).toBe(200);
  const second = await act(d, b.id, 'resolve', {
    outcome: 'not_published',
    evidence: 'No aparece en el perfil',
  });
  expect(second.statusCode, second.body).toBe(200);
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 9_980_000,
    reservedBonusMicros: 0,
    publications: { used: 1, reserved: 0 },
  });
});

it('un reintento con riesgo de duplicado reserva otro importe y conserva el incierto', async () => {
  const d = await connected();
  d.seen.create = 'lost';
  const a = await d.publish({ text: 'Uno' });
  const again = await act(d, a.id, 'retry', { acknowledgeDuplicateRisk: true });
  expect(again.statusCode, again.body).toBe(200);
  expect((await d.balance()).x.reservedBonusMicros).toBe(40000);
  d.seen.create = 201;
  expect(await d.run(a.id, again.json().version)).toMatchObject({
    status: 'published',
  });
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 9_980_000,
    reservedBonusMicros: 20000,
  });
});

it('gasta primero el bono, después el saldo comprado, y se detiene sin saldo', async () => {
  const d = await connected(30000);
  const { subscriptionId, workspaceId } = d;
  await operate({
    operation: 'topUp',
    subscriptionId,
    workspaceId,
    amountCents: 1,
  });
  expect(await d.publish({ text: 'Uno' })).toMatchObject({
    status: 'published',
  });
  expect(await d.publish({ text: 'Dos' })).toMatchObject({
    status: 'published',
  });
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 0,
    purchasedMicros: 0,
  });
  expect(await d.send({ text: 'Tres' })).toMatchObject({
    status: 409,
    body: { error: { code: 'insufficient_x_balance' } },
  });
  await operate({
    operation: 'topUp',
    subscriptionId,
    workspaceId,
    amountCents: 100,
  });
  await operate({
    operation: 'limitX',
    subscriptionId,
    workspaceId,
    publications: 2,
  });
  expect(await d.send({ text: 'Tres' })).toMatchObject({
    status: 409,
    body: { error: { code: 'network_quota_exceeded' } },
  });
  expect(creates(d.seen)).toBe(2);
});

it('no acepta dos envíos simultáneos con saldo para uno', async () => {
  const d = await connected(20000);
  const results = await Promise.all([
    d.send({ text: 'Uno' }),
    d.send({ text: 'Dos' }),
  ]);
  expect(results.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
    202, 409,
  ]);
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 20000,
    reservedBonusMicros: 20000,
  });
});

it('dos espacios no superan juntos el presupuesto de 2post', async () => {
  const [a, b] = [await connected(), await connected()];
  await local.database.db.execute(
    sql`update provider_budgets set funded_micros=spent_micros+reserved_micros+20000`,
  );
  const results = await Promise.all([
    a.send({ text: 'Uno' }),
    b.send({ text: 'Dos' }),
  ]);
  expect(results.map((r) => r.status).toSorted((x, y) => x - y)).toEqual([
    202, 409,
  ]);
});

it('avisa una vez al cruzar cada umbral del gasto mensual', async () => {
  const warn = vi.fn();
  const scheduler = new Scheduler(
    local.database,
    { send: vi.fn() } as never,
    { expire: vi.fn() } as never,
    { warn } as never,
    900,
    'live',
  );
  const spend = (micros: number) =>
    local.database.db.execute(
      sql`update provider_budgets set reserved_micros=0,month_start=date_trunc('month',now(),'UTC'),month_spent_micros=${micros}`,
    );
  await budget(100000, 9000);
  for (const micros of [0, 45_000_000, 46_000_000, 90_000_000]) {
    await spend(micros);
    await scheduler.tick();
  }
  const messages = warn.mock.calls
    .map(([text]) => String(text))
    .filter((text) => text.startsWith('Presupuesto'));
  expect(messages).toEqual([
    'Presupuesto de X · umbral USD 45',
    'Presupuesto de X · tope alcanzado',
  ]);
  await spend(0);
});

it('respeta el saldo de la consola y el tope mensual, también en envíos ya aceptados', async () => {
  const d = await connected();
  const { reserved } = await providerBudget();
  await budget(1, 9000);
  expect(await d.send({ text: 'Hola' })).toMatchObject({
    status: 409,
    body: { error: { code: 'provider_budget_exhausted' } },
  });
  await budget(5000, 0);
  expect((await d.send({ text: 'Hola' })).status).toBe(409);
  await budget(5000, 9000);
  const sent = await d.send({ text: 'Hola' });
  expect(sent.status).toBe(202);
  await budget(0, 9000);
  expect(await d.run(sent.body.publications[0].id)).toMatchObject({
    status: 'failed',
    lastError: { code: 'provider_budget_exhausted' },
  });
  expect(creates(d.seen)).toBe(0);
  expect((await d.balance()).x.reservedBonusMicros).toBe(0);
  expect((await providerBudget()).reserved).toBe(reserved);
  // Sin presupuesto registrado no se gasta nada.
  await local.database.db.execute(sql`delete from provider_budgets`);
  expect((await d.send({ text: 'Hola' })).status).toBe(409);
});

it('ajusta la reserva al editar un envío programado y la devuelve al desconectar', async () => {
  const d = await connected();
  for (const action of ['schedule', 'reschedule'])
    await journey.rest(d.key, 'grants', {
      brandId: d.brandId,
      agentId: d.agentId,
      action,
      autonomy: 'direct',
    });
  const scheduledAt = new Date(Date.now() + 3600000).toISOString();
  const sent = await d.send({ text: 'Hola' }, { scheduledAt });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  const { id, version } = sent.body.publications[0];
  const edit = (expectedXTotalMicros: number) =>
    local.app.inject({
      method: 'PATCH',
      url: '/v1/publications/' + id,
      headers: {
        authorization: 'Bearer ' + d.agent,
        'if-match': '"' + version + '"',
        'idempotency-key': randomUUID(),
      },
      payload: {
        scheduledAt,
        content: { text: 'Hola https://a.test' },
        expectedXTotalMicros,
      },
    });
  expect((await edit(20000)).json().error.code).toBe('price_changed');
  const edited = await edit(250000);
  expect(edited.statusCode, edited.body).toBe(200);
  expect((await d.balance()).x).toMatchObject({
    reservedBonusMicros: 250000,
    publications: { reserved: 1 },
  });
  expect((await providerBudget()).reserved).toBe(200000);
  await local.app.inject({
    method: 'DELETE',
    url: '/v1/accounts/' + d.accountId,
    headers: { authorization: 'Bearer ' + d.key },
  });
  expect((await d.balance()).x).toMatchObject({
    bonusMicros: 10_000_000,
    reservedBonusMicros: 0,
    publications: { reserved: 0 },
  });
  expect((await providerBudget()).reserved).toBe(0);
});

it('renueva el acceso cada dos horas y pide reconectar si el canje queda incierto', async () => {
  const d = await connected();
  const store = new TokenStore(local.database, local.app.get(SocialClients));
  const scope = {
    workspaceId: d.workspaceId,
    brandId: d.brandId,
    environment: 'live' as const,
  };
  const age = async () => {
    const { id, version, session } = await store.get(scope, d.accountId);
    return { id, version, session };
  };
  const first = await age();
  d.seen.refresh = 'not-sent';
  await expect(store.get(scope, d.accountId, first)).rejects.toMatchObject({
    code: 'refresh_postponed',
  });
  const second = await age();
  d.seen.refresh = 200;
  const fresh = await store.get(scope, d.accountId, second);
  expect(fresh.session).toMatchObject({
    accessToken: 'x-access-2',
    refreshToken: 'x-refresh-2',
  });
  expect(d.seen.form.get('refresh_token')).toBe('x-refresh-1');
  d.seen.refresh = 'lost';
  await expect(store.get(scope, d.accountId, fresh)).rejects.toMatchObject({
    code: 'refresh_uncertain',
  });
  const account = await journey.rest(d.key, 'accounts/' + d.accountId);
  expect(account.body.status).toBe('reconnect_required');
});
