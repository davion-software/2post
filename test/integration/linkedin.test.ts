import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { hashtags, LinkedInClient, warnExpiring } from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';
import { socialJourney, type Journey } from '../helpers/social-journey.js';

const origin = 'http://localhost:3457';
const secret = 'linkedin-app-secret';
const token = 'linkedin-access-token';
const author = 'urn:li:person:Ab_1-c';
const imageId = 'urn:li:image:C4E10';
let local: Awaited<ReturnType<typeof pilot>>;
let journey: ReturnType<typeof socialJourney>;
beforeAll(async () => {
  local = await pilot(undefined, {
    SOCIAL_CREDENTIAL_KEY: randomBytes(32).toString('hex'),
    LINKEDIN_PILOT_ORIGIN: origin,
    LINKEDIN_CLIENT_ID: 'app1234567',
    LINKEDIN_CLIENT_SECRET: secret,
  });
  journey = socialJourney(local, 'linkedin', 'LinkedIn', origin);
});
afterAll(async () => {
  await local?.close();
});

function provider() {
  const seen = {
    calls: [] as string[],
    form: new URLSearchParams(),
    post: undefined as Record<string, unknown> | undefined,
    upload: '',
    sub: 'Ab_1-c',
    scope: 'openid,profile,w_member_social',
    imageStatus: ['PROCESSING', 'AVAILABLE'] as (string | number)[],
    create: 201 as number | 'lost' | 'no-id',
    uploadFailure: 0,
    versions: new Set<string | null>(),
  };
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    seen.calls.push(req.method + ' ' + url.pathname);
    if (url.pathname.startsWith('/rest/'))
      seen.versions.add(req.headers.get('linkedin-version'));
    if (url.pathname === '/oauth/v2/accessToken') {
      seen.form = new URLSearchParams(await req.text());
      return Response.json({
        access_token: token,
        expires_in: 5184000,
        scope: seen.scope,
      });
    }
    if (url.hostname === 'api.linkedin.com')
      expect(req.headers.get('authorization')).toBe('Bearer ' + token);
    switch (url.pathname) {
      case '/v2/userinfo':
        return Response.json({ sub: seen.sub, name: 'David <b>' });
      case '/rest/organizationAcls':
        return Response.json({}, { status: 403 });
      case '/rest/images':
        if (seen.uploadFailure)
          return Response.json({}, { status: seen.uploadFailure });
        return Response.json({
          value: {
            image: imageId,
            uploadUrl: 'https://www.linkedin.com/dms-uploads/x',
          },
        });
      case '/dms-uploads/x':
        seen.upload = createHash('sha256')
          .update(Buffer.from(await req.arrayBuffer()))
          .digest('hex');
        return new Response(null, { status: 201 });
      case '/rest/posts':
        seen.post = (await req.json()) as Record<string, unknown>;
        if (seen.create === 'lost') throw new TypeError('Lost after create');
        if (seen.create === 'no-id') return new Response(null, { status: 201 });
        return new Response(seen.create === 201 ? null : '{}', {
          status: seen.create,
          headers: {
            'content-type': 'application/json',
            'retry-after': '20',
            ...(seen.create === 201
              ? { 'x-restli-id': 'urn:li:share:7100' }
              : {}),
          },
        });
      default: {
        if (!url.pathname.startsWith('/rest/images/'))
          throw new Error('Unexpected request ' + url.pathname);
        const status =
          seen.imageStatus.length > 1
            ? seen.imageStatus.shift()!
            : seen.imageStatus[0]!;
        return typeof status === 'number'
          ? Response.json({}, { status })
          : Response.json({ id: imageId, owner: author, status });
      }
    }
  };
  const client = local.app.get(LinkedInClient);
  vi.spyOn(client, 'transport').mockImplementation(transport);
  return { seen, client };
}

const rest: Journey['rest'] = (...input) => journey.rest(...input);
const owner: Journey['owner'] = () => journey.owner();
const consent: Journey['consent'] = (...input) => journey.consent(...input);
const publisher: Journey['publisher'] = (d) => journey.publisher(d);
async function connected() {
  const d = await owner();
  const { seen, client } = provider();
  const { redirect, back, session } = await consent(d, 'code=sample');
  expect(back.statusCode, JSON.stringify(session) + seen.calls.join()).toBe(
    200,
  );
  const accountId = session.accountId as string;
  const { agent, publish } = await publisher(d);
  return {
    ...d,
    seen,
    client,
    redirect,
    accountId,
    publish,
    agent,
  };
}

it('conecta un perfil con su consentimiento y cifra el token', async () => {
  const d = await connected();
  expect(d.redirect.origin + d.redirect.pathname).toBe(
    'https://www.linkedin.com/oauth/v2/authorization',
  );
  expect(Object.fromEntries(d.redirect.searchParams)).toMatchObject({
    client_id: 'app1234567',
    redirect_uri: origin + '/connect/callback',
    scope: 'openid profile w_member_social',
  });
  expect(d.redirect.href).not.toContain(secret);
  expect(Object.fromEntries(d.seen.form)).toMatchObject({
    grant_type: 'authorization_code',
    code: 'sample',
    client_secret: secret,
    redirect_uri: origin + '/connect/callback',
  });
  const accounts = await rest(d.key, 'accounts?network=linkedin');
  expect(accounts.body.data).toMatchObject([
    {
      id: d.accountId,
      status: 'active',
      accountType: 'personal',
      isDefault: true,
    },
  ]);
  const { rows } = await local.database.db.execute<{ sealed_session: string }>(
    sql`select sealed_session from social_credentials where social_account_id=${d.accountId}`,
  );
  expect(rows[0]!.sealed_session).not.toContain(token);
  const networks = await rest(d.key, 'networks');
  expect(networks.body.data).toMatchObject([
    { network: 'x', availability: 'unavailable' },
    { network: 'bluesky', availability: 'unavailable' },
    { network: 'linkedin', availability: 'available', verifiedAt: null },
  ]);
});

it('publica una vez el texto exacto, con etiquetas activas y caracteres reservados escapados', async () => {
  const d = await connected();
  const text = 'Café (beta) #2post @todos https://a.test/#ancla *ya*';
  expect(await d.publish({ text })).toMatchObject({
    status: 'published',
    externalId: 'urn:li:share:7100',
    externalUrl: 'https://www.linkedin.com/feed/update/urn:li:share:7100/',
    lastError: null,
  });
  expect(d.seen.post).toMatchObject({
    author,
    commentary:
      'Café \\(beta\\) {hashtag|\\#|2post} \\@todos https://a.test/\\#ancla \\*ya\\*',
    visibility: 'PUBLIC',
    lifecycleState: 'PUBLISHED',
  });
  expect(d.seen.calls.filter((c) => c === 'POST /rest/posts')).toHaveLength(1);
  expect([...d.seen.versions]).toEqual(['202611']);
});

it('espera a que la imagen esté lista y conserva sus bytes y el texto alternativo', async () => {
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
  const { mediaId, sha256 } = upload.json();
  const content = { text: 'Foto', media: [{ mediaId, altText: 'La Tierra' }] };
  expect(await d.publish(content)).toMatchObject({ status: 'published' });
  expect(d.seen.upload).toBe(sha256);
  expect(d.seen.post).toMatchObject({
    content: { media: { id: imageId, altText: 'La Tierra' } },
  });
  // El permiso de miembro puede impedir consultar la imagen.
  d.seen.imageStatus = [403];
  expect(await d.publish(content)).toMatchObject({ status: 'published' });
  // Tras el 403 de la consulta, una respuesta perdida al crear sigue siendo incierta.
  d.seen.create = 'lost';
  expect(await d.publish(content)).toMatchObject({
    status: 'unknown',
    lastError: { code: 'outcome_unknown' },
  });
  d.seen.create = 201;
  d.seen.uploadFailure = 500;
  d.seen.post = undefined;
  expect(await d.publish(content)).toMatchObject({
    status: 'failed',
    errorCode: 'media_upload_failed',
  });
  expect(d.seen.post).toBeUndefined();
});

it.each([
  [422, { status: 'failed', errorCode: 'provider_rejected' }],
  [403, { status: 'failed', errorCode: 'provider_rejected' }],
  [429, { status: 'retry_scheduled', errorCode: 'provider_rate_limited' }],
  [401, { status: 'failed', errorCode: 'account_reconnect_required' }],
  [409, { status: 'unknown' }],
  [500, { status: 'unknown' }],
  ['no-id', { status: 'unknown' }],
  ['lost', { status: 'unknown' }],
] as const)(
  'clasifica %s sin repetir la creación',
  async (create, expected) => {
    const d = await connected();
    d.seen.create = create;
    expect(await d.publish({ text: 'Hola' })).toMatchObject(expected);
    expect(d.seen.calls.filter((c) => c === 'POST /rest/posts')).toHaveLength(
      1,
    );
    const account = await rest(d.key, 'accounts/' + d.accountId);
    expect(account.body.status).toBe(
      create === 401 ? 'reconnect_required' : 'active',
    );
  },
);

it('pide otro consentimiento al caducar los 60 días y recupera la misma cuenta', async () => {
  const d = await connected();
  const scope = ['live', d.workspaceId, d.brandId, d.accountId].join(':');
  const sealed = d.client.seal(
    {
      author,
      name: 'David',
      accessToken: token,
      scopes: ['w_member_social'],
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    },
    scope,
  );
  await local.database.db.execute(
    sql`update social_credentials set sealed_session=${sealed},version=version+1,updated_at=now() where social_account_id=${d.accountId}`,
  );
  d.seen.calls = [];
  expect(await d.publish({ text: 'Tarde' })).toMatchObject({
    status: 'failed',
    lastError: { code: 'account_reconnect_required', attribution: 'account' },
  });
  expect(d.seen.calls).toEqual([]);
  expect((await rest(d.key, 'accounts/' + d.accountId)).body.status).toBe(
    'reconnect_required',
  );
  const { rows } = await local.database.db.execute(
    sql`select status from publication_usage where workspace_id=${d.workspaceId}`,
  );
  expect(rows).toEqual([{ status: 'released' }]);
  const other = provider();
  other.seen.sub = 'otra';
  expect((await consent(d, 'code=sample', d.accountId)).session).toMatchObject({
    status: 'failed',
    error: 'account_mismatch',
  });
  other.seen.sub = 'Ab_1-c';
  expect((await consent(d, 'code=sample', d.accountId)).session).toMatchObject({
    status: 'completed',
    accountId: d.accountId,
  });
});

it('avisa al programar fuera de plazo y emite un evento antes de caducar, sin repetirlo', async () => {
  const d = await connected();
  const day = 86400000;
  const at = (days: number) => new Date(Date.now() + days * day).toISOString();
  const detail = (await rest(d.key, 'accounts/' + d.accountId)).body;
  const ends = Date.parse(detail.accessExpiresAt);
  expect(Math.abs(ends - Date.now() - 60 * day)).toBeLessThan(300000);
  const list = (await rest(d.key, 'accounts?brandId=' + d.brandId)).body;
  expect(list.data[0].accessExpiresAt).toBe(detail.accessExpiresAt);

  const agents = (await rest(d.key, 'agents')).body.data;
  for (const action of ['schedule', 'reschedule'])
    await rest(d.key, 'grants', {
      brandId: d.brandId,
      agentId: agents[0].id,
      action,
      autonomy: 'direct',
    });
  const plan = (scheduledAt?: string) => ({
    brandId: d.brandId,
    content: { text: 'Aniversario' },
    targets: [{ network: 'linkedin' }],
    scheduledAt,
  });
  const validate = async (when?: string) =>
    (await rest(d.agent, 'publish/validate', plan(when))).body;
  expect((await validate()).targets[0].warnings).toEqual([]);
  expect((await validate(at(59))).targets[0].warnings).toEqual([]);
  const late = await validate(at(61));
  const warning = {
    code: 'account_access_expires',
    accessExpiresAt: detail.accessExpiresAt,
  };
  expect(late).toMatchObject({ decision: 'direct' });
  expect(late.targets[0].warnings).toEqual([warning]);

  const notices = async () =>
    (await rest(d.key, 'events?type=account.reconnect_required')).body.data.map(
      (e: { data: { object: object } }) => e.data.object,
    );
  const warn = (days: number) =>
    local.database.db.transaction((tx) =>
      warnExpiring(tx, new Date(Date.now() + days * day)),
    );
  await warn(0);
  expect(await notices()).toEqual([]);
  const sent = await rest(d.agent, 'publish', plan(at(61)));
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  await warn(52);
  expect(await notices()).toEqual([]);
  await Promise.all([warn(54), warn(54)]);
  await warn(55);
  expect(await notices()).toEqual([
    expect.objectContaining({
      id: d.accountId,
      network: 'linkedin',
      status: 'active',
      accessExpiresAt: detail.accessExpiresAt,
    }),
  ]);
  expect((await rest(d.key, 'accounts/' + d.accountId)).body.status).toBe(
    'active',
  );

  // Reconectar inicia otro plazo, y adelantar el envío retira el aviso.
  const other = provider();
  other.seen.sub = 'Ab_1-c';
  await consent(d, 'code=sample', d.accountId);
  await warn(0);
  expect(await notices()).toHaveLength(1);
  await warn(54);
  expect(await notices()).toHaveLength(2);
  const id = sent.body.publications[0].id as string;
  const moved = await local.app.inject({
    method: 'PATCH',
    url: '/v1/publications/' + id,
    headers: { authorization: 'Bearer ' + d.agent, 'if-match': '"1"' },
    payload: { scheduledAt: at(5) },
  });
  expect(moved.statusCode, moved.body).toBe(200);
  expect(moved.json().snapshot.warnings).toEqual([]);
});

it('distingue el rechazo de la persona y un permiso incompleto', async () => {
  const d = await owner();
  const { seen } = provider();
  for (const error of ['user_cancelled_login', 'user_cancelled_authorize'])
    expect((await consent(d, 'error=' + error)).session).toMatchObject({
      status: 'failed',
      error: 'consent_denied',
    });
  expect(seen.calls).toEqual([]);
  seen.scope = 'openid,profile';
  expect((await consent(d, 'code=sample')).session).toMatchObject({
    status: 'failed',
    error: 'oauth_failed',
  });
  const accounts = await rest(d.key, 'accounts?network=linkedin');
  expect(accounts.body.data).toEqual([]);
});

it('marca solo etiquetas independientes', () => {
  const tags = (text: string) =>
    hashtags(text).map((t) => text.slice(t.start, t.start + t.length));
  expect(tags('#uno y (#dos), #trés\n#4')).toEqual([
    '#uno',
    '#dos',
    '#trés',
    '#4',
  ]);
  expect(tags('a#b C# #con_guion https://x.test/#y ##z')).toEqual([]);
});
