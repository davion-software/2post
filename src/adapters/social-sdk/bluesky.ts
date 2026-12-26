import { createECDH, createHash } from 'node:crypto';
import {
  attachment,
  refusal,
  RefreshPostponed,
  retryAfterSeconds,
  SocialClient,
} from './client.js';
import type {
  BlueskyOAuthSession,
  ConnectionAttempt,
} from '@opencoredev/social-sdk/server';
import type { DirectSdk } from './direct.module.js';
import { allowBluesky, pinnedFetch, RequestNotSent } from './transport.js';
import type {
  CreateInput,
  Result,
} from '../../modules/publishing/domain/gateway.js';

export type OAuthSession = BlueskyOAuthSession;
const legacyScope = 'atproto repo:app.bsky.feed.post?action=create';
const imageScope = 'blob:image/*';
const scope = legacyScope + ' ' + imageScope;

// El identificador sale de la parte pública (RFC 7638): una clave distinta nunca lo repite.
function signingKey(secret: string) {
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(secret, 'hex');
  const point = pair.getPublicKey();
  const x = point.subarray(1, 33).toString('base64url');
  const y = point.subarray(33).toString('base64url');
  const kid = createHash('sha256')
    .update(JSON.stringify({ crv: 'P-256', kty: 'EC', x, y }))
    .digest('base64url');
  const d = Buffer.from(secret, 'hex').toString('base64url');
  return { kid, privateJwk: { kty: 'EC', crv: 'P-256', x, y, d } };
}

export class BlueskyClient extends SocialClient<OAuthSession> {
  readonly network = 'bluesky';
  // Solo en HTTPS. AT Protocol no admite clave propia en un cliente local.
  private readonly clientKey?: ReturnType<typeof signingKey>;
  constructor(
    private sdk: DirectSdk,
    origin: string,
    key: string,
    clientSecret?: string,
    readonly transport: typeof fetch = pinnedFetch,
  ) {
    super(origin, key);
    if (clientSecret) this.clientKey = signingKey(clientSecret);
  }
  identity(session: OAuthSession) {
    return { externalId: session.did, name: session.handle ?? session.did };
  }
  canRefresh() {
    return true;
  }
  // AT Protocol recomienda dos semanas como máximo para un cliente sin clave propia.
  override accessEndsAt(session: OAuthSession, consentedAt: Date) {
    return session.authMethod === 'none'
      ? new Date(+consentedAt + 14 * 86400000)
      : undefined;
  }
  get metadata() {
    if (!this.origin.startsWith('https://')) return;
    return this.sdk.oauth.blueskyOAuthClientMetadata({
      clientId: this.origin + '/oauth-client-metadata.json',
      clientName: '2post',
      redirectUris: [this.redirectUri],
      scope,
      ...(this.clientKey
        ? {
            jwks: {
              keys: [this.sdk.oauth.blueskyOAuthPublicJwk(this.clientKey)],
            },
          }
        : {}),
    });
  }
  private options(scopeValue = scope) {
    const scope = scopeValue;
    const clientId =
      this.metadata?.client_id ??
      this.sdk.oauth.blueskyLoopbackClientId({
        redirectUris: [this.redirectUri],
        scope,
      });
    return {
      fetch: this.transport,
      resolveTxt: async () => [],
      assertEgressAllowed: allowBluesky,
      redirectUri: this.redirectUri,
      scope,
      defaultServer: 'https://bsky.social',
      clientId,
      ...(this.clientKey ? { clientKey: this.clientKey } : {}),
    };
  }
  async start(state: string, codeChallenge: string) {
    const provider = this.sdk.oauth.blueskyOAuth(this.options());
    const begin = () =>
      provider.start({
        state,
        codeChallenge,
        redirectUri: this.redirectUri,
        platforms: ['bluesky'],
        capabilities: [],
      });
    // Antes de redirigir al usuario solo hay una solicitud de autorización
    // efímera. Nunca repetir el canje de un código o token por un timeout.
    const result = await begin().catch((err: unknown) => {
      if (!(err instanceof Error && 'code' in err && err.code === 'timeout'))
        throw err;
      return begin();
    });
    if (
      new URL(result.authorizationUrl).origin !== 'https://bsky.social' ||
      !result.providerState
    )
      throw new Error('Unexpected authorization server');
    return result;
  }
  async exchange(callbackUrl: string, attempt: ConnectionAttempt) {
    let verified: OAuthSession | undefined;
    const provider = this.sdk.oauth.blueskyOAuth({
      ...this.options(),
      sessionSink: {
        save: async ({ session }) => {
          verified = session;
        },
      },
    });
    const accounts = await provider.complete({ attempt, callbackUrl });
    if (
      !verified ||
      accounts.length !== 1 ||
      accounts[0]!.ref.accountId !== verified.did ||
      !verified.scopes.includes(scope.split(' ')[1]!)
    )
      throw new Error('Invalid OAuth grant');
    return verified;
  }
  session(sealed: string, binding: string) {
    const session = this.sdk.oauth.parseBlueskyOAuthSession(
      this.open(sealed, binding) as OAuthSession,
    );
    if (
      session.clientId !== this.options().clientId &&
      session.clientId !== this.options(legacyScope).clientId
    )
      throw new Error('Client mismatch');
    return session;
  }
  async refresh(session: OAuthSession) {
    // La red liga cada sesión a la clave con la que se autorizó. Repetir más tarde no lo cambia.
    if (session.clientKeyId !== this.clientKey?.kid)
      throw new Error('Client key changed');
    let exchanged = false;
    // Las consultas previas usan GET. El primer POST entrega el token de renovación.
    const observed: typeof fetch = async (input, init) => {
      const before = exchanged;
      exchanged ||= init?.method === 'POST';
      try {
        return await this.transport(input, init);
      } catch (error) {
        if (error instanceof RequestNotSent) exchanged = before;
        throw error;
      }
    };
    const fresh = await this.sdk.oauth
      .refreshBlueskyOAuthSession(session, {
        ...this.options(
          session.clientId === this.options().clientId ? scope : legacyScope,
        ),
        fetch: observed,
      })
      .catch((error: unknown) => {
        if (exchanged || identityRejected(error)) throw error;
        throw new RefreshPostponed('Refresh not sent', { cause: error });
      });
    if (!fresh.scopes.includes(scope.split(' ')[1]!))
      throw new Error('Missing scope');
    return fresh;
  }
  canUpload(session: OAuthSession) {
    return session.scopes.includes(imageScope);
  }
  private backend(session: OAuthSession, signal: AbortSignal) {
    const { did, pdsUrl } = session;
    const transport = this.sdk.oauth.blueskyOAuthTransport(session, {
      ...this.options(),
      fetch: (input, init) =>
        this.transport(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([signal, init.signal])
            : signal,
        }),
    });
    const dispatch: {
      creating: boolean;
      status?: number;
      retryAfter?: number;
    } = { creating: false };
    const send = transport.fetchHandler.bind(transport);
    transport.fetchHandler = async (path, init) => {
      if (path === '/xrpc/com.atproto.repo.createRecord')
        dispatch.creating = true;
      const response = await send(path, init);
      if (dispatch.creating || path === '/xrpc/com.atproto.repo.uploadBlob') {
        dispatch.status = response.status;
        dispatch.retryAfter = retryAfterSeconds(response.headers, Date.now());
      }
      return response;
    };
    const backend = this.sdk.bluesky({
      auth: { did, service: pdsUrl },
      session: transport,
      timeoutMs: 30000,
      fetch: async () => {
        throw new Error('Unbound transport');
      },
    });

    return { backend, dispatch };
  }
  private async send(
    session: OAuthSession,
    text: string,
    signal: AbortSignal,
    image?: CreateInput['image'],
  ) {
    const { did } = session;
    const { backend, dispatch } = this.backend(session, signal);
    const social = this.sdk.createSocial({ backend });
    const account = this.sdk.connectedAccountRef({
      backend: 'default',
      platform: 'bluesky',
      accountId: did,
    });
    const post = {
      targets: [{ account }],
      content: { text, ...(image ? { media: [attachment(image)] } : {}) },
    };
    if (!social.posts.prepare(post).ok) return;
    signal.throwIfAborted();
    const { outcomes } = await social.posts.publish(post, {
      retry: { maxAttempts: 1 },
    });
    return { result: outcomes[0], dispatch };
  }
  async publish(
    session: OAuthSession,
    text: string,
    signal: AbortSignal,
    image?: CreateInput['image'],
  ): Promise<Result> {
    if (image && !this.canUpload(session))
      return {
        kind: 'failed',
        code: 'media_reconnect_required',
        safeToRetry: false,
      };
    const { did } = session;
    const sent = await this.send(session, text, signal, image);
    if (!sent)
      return { kind: 'failed', safeToRetry: false, code: 'provider_rejected' };
    const { result, dispatch } = sent;
    const error = refusal(dispatch.status, dispatch.retryAfter);
    if (error) return error;
    if (result?.state !== 'published')
      return failedOutcome(result, dispatch.creating, !!image);
    const uri = result.post.postId;
    return confirmed(did, uri, result.post.native?.cid);
  }
}

// La cuenta ya no pertenece al servidor que emitió el permiso.
function identityRejected(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'unauthorized' || error.code === 'reconnect_required')
  );
}

function failedOutcome(
  outcome: { state: string; code?: string } | undefined,
  creating: boolean,
  hasImage: boolean,
): Result {
  if (outcome?.state === 'failed' && outcome.code === 'reconnect_required')
    return { kind: 'failed', safeToRetry: false, code: outcome.code };
  if (hasImage && !creating)
    return { kind: 'failed', code: 'media_upload_failed', safeToRetry: false };
  return { kind: 'unknown' };
}
function confirmed(did: string, uri: string, cid: unknown): Result {
  const prefix = 'at://' + did + '/app.bsky.feed.post/';
  const rkey = uri.slice(prefix.length);
  if (
    !uri.startsWith(prefix) ||
    !/^[-a-zA-Z0-9_:~.]{1,512}$/.test(rkey) ||
    !cid
  )
    return { kind: 'unknown' };
  return {
    kind: 'published',
    externalId: uri,
    externalUrl: 'https://bsky.app/profile/' + did + '/post/' + rkey,
  };
}
