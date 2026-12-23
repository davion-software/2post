import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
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
// El token de renovación no llegó a enviarse y sigue siendo válido.
export class RefreshPostponed extends Error {}

export class BlueskyClient {
  readonly redirectUri: string;
  constructor(
    private sdk: DirectSdk,
    readonly origin: string,
    private key: string,
    readonly transport: typeof fetch = pinnedFetch,
  ) {
    this.redirectUri = origin + '/connect/callback';
  }
  seal(value: unknown, binding: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      Buffer.from(this.key, 'hex'),
      iv,
    );
    cipher.setAAD(Buffer.from(binding));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      data.toString('base64url'),
    ].join('.');
  }
  open(sealed: string, binding: string): unknown {
    const [v, iv, tag, data] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || !data)
      throw new Error('Invalid credential');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(this.key, 'hex'),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAAD(Buffer.from(binding));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(data, 'base64url')),
        decipher.final(),
      ]).toString('utf8'),
    );
  }
  get metadata() {
    if (!this.origin.startsWith('https://')) return;
    return this.sdk.oauth.blueskyOAuthClientMetadata({
      clientId: this.origin + '/oauth-client-metadata.json',
      clientName: '2post',
      redirectUris: [this.redirectUri],
      scope,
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

function retryAfterSeconds(headers: Headers, now: number) {
  const value = headers.get('retry-after');
  if (!value) return;
  if (/^\d+$/.test(value)) return Number(value);
  const deadline = httpDate(value);
  if (deadline === undefined) return;
  const reference = httpDate(headers.get('date')) ?? now;
  return Math.max(0, Math.ceil((deadline - reference) / 1000));
}
function httpDate(value: string | null) {
  if (!value) return;
  const time = Date.parse(value);
  if (Number.isFinite(time) && new Date(time).toUTCString() === value)
    return time;
}

function refusal(
  status: number | undefined,
  retryAfter?: number,
): Result | undefined {
  if (status === 429)
    return {
      kind: 'failed',
      safeToRetry: true,
      code: 'provider_rate_limited',
      retryAfter,
    };
  if (status === 401)
    return { kind: 'failed', safeToRetry: false, code: 'reconnect_required' };
  if (status === 400 || status === 403)
    return { kind: 'failed', safeToRetry: false, code: 'provider_rejected' };
}

function attachment(image: NonNullable<CreateInput['image']>) {
  const blob = new Blob([new Uint8Array(image.payload)], {
    type: image.mimeType,
  });
  return {
    kind: 'image',
    mimeType: blob.type,
    altText: image.altText,
    source: { kind: 'blob', blob, fingerprint: image.sha256 },
  } as const;
}
