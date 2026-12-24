import type { ConnectionAttempt } from '@opencoredev/social-sdk/server';
import type { DirectSdk } from './direct.module.js';
import {
  attachment,
  refusal,
  RefreshPostponed,
  retryAfterSeconds,
  SocialClient,
  type XSession,
} from './client.js';
import { RequestNotSent, xFetch } from './transport.js';
import type {
  CreateInput,
  Result,
} from '../../modules/publishing/domain/gateway.js';

const scopes = [
  'tweet.read',
  'tweet.write',
  'users.read',
  'offline.access',
  'media',
];
// X renombró media.write como media. Los permisos antiguos siguen sirviendo.
const mediaScopes = ['media.write', 'media'];
const posts = 'https://api.x.com/2/tweets';
const me = 'https://api.x.com/2/users/me';
type Dispatch = {
  creating: boolean;
  status?: number;
  retryAfter?: number;
  capped?: boolean;
};

export class XClient extends SocialClient<XSession> {
  readonly network = 'x';
  constructor(
    private sdk: DirectSdk,
    origin: string,
    key: string,
    private app: { clientId: string; clientSecret: string },
    readonly transport: typeof fetch = xFetch,
  ) {
    super(origin, key);
  }
  private get options() {
    return {
      ...this.app,
      scopes,
      redirectUri: this.redirectUri,
      fetch: this.transport,
    };
  }
  async start(state: string, codeChallenge: string) {
    const { authorizationUrl } = await this.sdk.oauth
      .xOAuth(this.options)
      .start({
        state,
        codeChallenge,
        redirectUri: this.redirectUri,
        platforms: ['x'],
        capabilities: [],
      });
    if (new URL(authorizationUrl).origin !== 'https://x.com')
      throw new Error('Unexpected authorization server');
    return { authorizationUrl };
  }
  async exchange(callbackUrl: string, attempt: ConnectionAttempt) {
    let verified: XSession | undefined;
    let username: string | undefined;
    // El SDK solo conserva el nombre visible. El usuario identifica mejor la cuenta.
    const observed: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const response = await this.transport(request);
      if (request.url === me && response.ok)
        username = usernameFrom(await response.clone().json());
      return response;
    };
    await this.sdk.oauth
      .xOAuth({
        ...this.options,
        fetch: observed,
        credentialSink: {
          save: async ({ account, token }) => {
            verified = grant(
              {
                userId: account.ref.accountId,
                name: username ? '@' + username : (account.displayName ?? 'X'),
              },
              token,
            );
          },
        },
      })
      .complete({ attempt, callbackUrl });
    if (!verified) throw new Error('Invalid OAuth grant');
    return verified;
  }
  session(sealed: string, binding: string) {
    const session = this.open(sealed, binding) as XSession;
    if (!isId(session.userId) || !session.accessToken || !session.refreshToken)
      throw new Error('Invalid credential');
    return session;
  }
  identity(session: XSession) {
    return { externalId: session.userId, name: session.name };
  }
  canUpload(session: XSession) {
    return mediaScopes.some((scope) => session.scopes.includes(scope));
  }
  canRefresh() {
    return true;
  }
  async refresh(session: XSession) {
    // X puede invalidar el token anterior al canjearlo. Solo se pospone si consta que no lo usó.
    let unused = false;
    const observed: typeof fetch = async (input, init) => {
      try {
        const response = await this.transport(input, init);
        unused = response.status === 429;
        return response;
      } catch (error) {
        unused = error instanceof RequestNotSent;
        throw error;
      }
    };
    const token = await this.sdk.oauth
      .refreshOAuthToken('x', { ...this.options, fetch: observed }, session)
      .catch((error: unknown) => {
        if (unused)
          throw new RefreshPostponed('Refresh not used', { cause: error });
        throw error;
      });
    return grant(session, { ...token, scopes: token.scopes ?? session.scopes });
  }
  private connect(session: XSession, signal: AbortSignal) {
    const dispatch: Dispatch = { creating: false };
    const observed: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      dispatch.creating ||= request.method === 'POST' && request.url === posts;
      // El resultado de una carga anterior no describe esta solicitud.
      dispatch.status = undefined;
      dispatch.retryAfter = undefined;
      const response = await this.transport(request, {
        signal: AbortSignal.any([signal, request.signal]),
      });
      dispatch.capped = await isCapped(response);
      dispatch.retryAfter = retryAfterSeconds(response.headers, Date.now());
      dispatch.status = response.status;
      return response;
    };
    const social = this.sdk.createSocial({
      backend: this.sdk.x({
        auth: { userId: session.userId, accessToken: session.accessToken },
        fetch: observed,
      }),
    });
    const account = this.sdk.connectedAccountRef({
      backend: 'default',
      platform: 'x',
      accountId: session.userId,
    });
    return { dispatch, social, account };
  }
  async publish(
    session: XSession,
    text: string,
    signal: AbortSignal,
    image?: CreateInput['image'],
  ): Promise<Result> {
    const { dispatch, social, account } = this.connect(session, signal);
    const post = {
      targets: [{ account }],
      content: { text, ...(image ? { media: [attachment(image)] } : {}) },
    };
    if (!social.posts.prepare(post).ok)
      return { kind: 'failed', safeToRetry: false, code: 'provider_rejected' };
    signal.throwIfAborted();
    const { outcomes } = await social.posts.publish(post, {
      retry: { maxAttempts: 1 },
    });
    const [outcome] = outcomes;
    if (outcome?.state === 'published') return confirmed(outcome.post.postId);
    return failed(dispatch, !!image);
  }
}

const isId = (value: string) => /^\d{1,19}$/.test(value);
type Token = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scopes?: readonly string[];
};
function grant(
  { userId, name }: Pick<XSession, 'userId' | 'name'>,
  { accessToken, refreshToken, expiresAt, scopes: granted = [] }: Token,
): XSession {
  if (
    !isId(userId) ||
    !refreshToken ||
    !expiresAt ||
    !granted.includes('tweet.write')
  )
    throw new Error('Invalid OAuth grant');
  return {
    userId,
    name,
    accessToken,
    refreshToken,
    expiresAt,
    scopes: [...granted],
  };
}
function usernameFrom(body: unknown) {
  const { data } = body as { data?: { username?: unknown } };
  const value = data?.username;
  return typeof value === 'string' && /^\w{1,50}$/.test(value)
    ? value
    : undefined;
}
// Sin crédito, X responde 402 o un 429 de este tipo. Esperar no lo resuelve.
async function isCapped(response: Response) {
  if (response.status === 402) return true;
  if (response.status !== 429) return false;
  return (await response.clone().text()).includes('usage-capped');
}
function confirmed(id: string): Result {
  return isId(id)
    ? {
        kind: 'published',
        externalId: id,
        externalUrl: 'https://x.com/i/status/' + id,
      }
    : { kind: 'unknown' };
}
function failed(
  { creating, status, retryAfter, capped }: Dispatch,
  hasImage: boolean,
): Result {
  if (capped)
    return {
      kind: 'failed',
      code: 'provider_budget_exhausted',
      safeToRetry: false,
    };
  const rejected = refusal(status, retryAfter);
  if (rejected && (creating || rejected.code !== 'provider_rejected'))
    return rejected;
  if (!creating)
    return {
      kind: 'failed',
      code: hasImage ? 'media_upload_failed' : 'provider_rejected',
      safeToRetry: false,
    };
  return status && [404, 422].includes(status)
    ? { kind: 'failed', code: 'provider_rejected', safeToRetry: false }
    : { kind: 'unknown' };
}
