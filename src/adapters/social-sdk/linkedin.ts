import { setTimeout as pause } from 'node:timers/promises';
import type { ConnectionAttempt } from '@opencoredev/social-sdk/server';
import type { DirectSdk } from './direct.module.js';
import {
  attachment,
  refusal,
  retryAfterSeconds,
  SocialClient,
  type LinkedInSession,
} from './client.js';
import { linkedinFetch } from './transport.js';
import type {
  CreateInput,
  Result,
} from '../../modules/publishing/domain/gateway.js';

// LinkedIn mantiene cada versión un año como mínimo. Revisar sus notas antes de cambiarla.
const apiVersion = '202611';
const scopes = ['openid', 'profile', 'w_member_social'];
const posts = 'https://api.linkedin.com/rest/posts';
const images = 'https://api.linkedin.com/rest/images';
type Dispatch = { creating: boolean; status?: number; retryAfter?: number };

export class LinkedInClient extends SocialClient<LinkedInSession> {
  readonly network = 'linkedin';
  constructor(
    private sdk: DirectSdk,
    origin: string,
    key: string,
    private app: { clientId: string; clientSecret: string },
    readonly transport: typeof fetch = linkedinFetch,
  ) {
    super(origin, key);
  }
  private get options() {
    return {
      ...this.app,
      scopes,
      redirectUri: this.redirectUri,
      linkedinApiVersion: apiVersion,
      fetch: this.transport,
    };
  }
  async start(state: string, codeChallenge: string) {
    // LinkedIn no usa PKCE en aplicaciones web. El secreto de la aplicación protege el canje.
    const { authorizationUrl } = await this.sdk.oauth
      .linkedinOAuth(this.options)
      .start({
        state,
        codeChallenge,
        redirectUri: this.redirectUri,
        platforms: ['linkedin'],
        capabilities: [],
      });
    if (new URL(authorizationUrl).origin !== 'https://www.linkedin.com')
      throw new Error('Unexpected authorization server');
    return { authorizationUrl };
  }
  async exchange(callbackUrl: string, attempt: ConnectionAttempt) {
    let verified: LinkedInSession | undefined;
    await this.sdk.oauth
      .linkedinOAuth({
        ...this.options,
        // El miembro es siempre la primera cuenta. Las páginas quedan fuera de esta entrega.
        selectAccounts: (accounts) =>
          accounts.slice(0, 1).map(({ ref }) => ref.accountId),
        credentialSink: {
          save: async ({ account, token }) => {
            const author = account.ref.accountId;
            const granted = (token.scopes ?? []).flatMap((s) =>
              s.split(/[\s,]+/).filter(Boolean),
            );
            if (
              !isMember(author) ||
              !token.expiresAt ||
              !granted.includes('w_member_social')
            )
              throw new Error('Invalid OAuth grant');
            verified = {
              author,
              name: account.displayName ?? author,
              accessToken: token.accessToken,
              scopes: granted,
              expiresAt: token.expiresAt,
            };
          },
        },
      })
      .complete({ attempt, callbackUrl });
    if (!verified) throw new Error('Invalid OAuth grant');
    return verified;
  }
  session(sealed: string, binding: string) {
    const session = this.open(sealed, binding) as LinkedInSession;
    if (!isMember(session.author) || !session.accessToken)
      throw new Error('Invalid credential');
    return session;
  }
  identity(session: LinkedInSession) {
    return { externalId: session.author, name: session.name };
  }
  // El permiso para publicar incluye las imágenes.
  canUpload() {
    return true;
  }
  // LinkedIn reserva la renovación a socios aprobados. El consentimiento dura 60 días.
  canRefresh() {
    return false;
  }
  override accessEndsAt(session: LinkedInSession) {
    return new Date(session.expiresAt);
  }
  async refresh(): Promise<LinkedInSession> {
    throw new Error('LinkedIn requires a new consent');
  }
  private connect(session: LinkedInSession, signal: AbortSignal) {
    const dispatch: Dispatch = { creating: false };
    const observed: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const creating = request.method === 'POST' && request.url === posts;
      if (creating) {
        // El estado de una consulta anterior no describe esta publicación.
        dispatch.creating = true;
        dispatch.status = undefined;
        dispatch.retryAfter = undefined;
      }
      const response = await this.transport(request, {
        signal: AbortSignal.any([signal, request.signal]),
      });
      dispatch.status = response.status;
      dispatch.retryAfter = retryAfterSeconds(response.headers, Date.now());
      return response;
    };
    const social = this.sdk.createSocial({
      backend: this.sdk.linkedin({
        auth: { accessToken: session.accessToken, author: session.author },
        apiVersion,
        fetch: observed,
      }),
    });
    const account = this.sdk.connectedAccountRef({
      backend: 'default',
      platform: 'linkedin',
      accountId: session.author,
    });
    return { dispatch, social, account };
  }
  // Un permiso de miembro puede no bastar para consultar la imagen. En ese caso decide la publicación.
  private async imageReady(
    session: LinkedInSession,
    id: string,
    signal: AbortSignal,
  ) {
    for (let i = 0; i < 10; i++) {
      const response = await this.transport(
        images + '/' + encodeURIComponent(id),
        {
          signal,
          headers: {
            authorization: 'Bearer ' + session.accessToken,
            'linkedin-version': apiVersion,
            'x-restli-protocol-version': '2.0.0',
          },
        },
      );
      if (!response.ok) return;
      const { status } = (await response.json()) as { status?: string };
      if (status !== 'PROCESSING' && status !== 'WAITING_UPLOAD') return;
      await pause(1000, undefined, { signal });
    }
  }
  async publish(
    session: LinkedInSession,
    text: string,
    signal: AbortSignal,
    image?: CreateInput['image'],
  ): Promise<Result> {
    const { dispatch, social, account } = this.connect(session, signal);
    try {
      const media = image && attachment(image);
      const ref = media && (await social.media.upload(media, account));
      if (ref) await this.imageReady(session, ref.mediaId, signal);
      const annotations = hashtags(text);
      const post = {
        targets: [
          {
            account,
            ...(annotations.length ? { options: { annotations } } : {}),
          },
        ],
        content: {
          text,
          ...(media && ref
            ? {
                media: [
                  { ...media, source: { kind: 'media-ref' as const, ref } },
                ],
              }
            : {}),
        },
      };
      if (!social.posts.prepare(post).ok)
        return {
          kind: 'failed',
          safeToRetry: false,
          code: 'provider_rejected',
        };
      signal.throwIfAborted();
      const { outcomes } = await social.posts.publish(post, {
        retry: { maxAttempts: 1 },
      });
      const [outcome] = outcomes;
      if (outcome?.state === 'published') return confirmed(outcome.post.postId);
    } catch (error) {
      if (dispatch.creating) throw error;
    }
    return failed(dispatch);
  }
}

const isMember = (urn: string): urn is LinkedInSession['author'] =>
  /^urn:li:person:[\w-]+$/.test(urn);

// Sin esta marca LinkedIn muestra la etiqueta como texto normal, sin enlace.
export function hashtags(text: string) {
  return [
    ...text.matchAll(/(?<=^|[\s(])#[\p{L}\p{N}]+(?![\p{L}\p{N}_])/gu),
  ].map((match) => ({
    kind: 'hashtag' as const,
    start: match.index,
    length: match[0].length,
  }));
}
function confirmed(id: string): Result {
  return /^urn:li:(?:share|ugcPost):\d+$/.test(id)
    ? {
        kind: 'published',
        externalId: id,
        externalUrl: 'https://www.linkedin.com/feed/update/' + id + '/',
      }
    : { kind: 'unknown' };
}
function failed({ creating, status, retryAfter }: Dispatch): Result {
  const rejected = refusal(status, retryAfter);
  if (rejected && (creating || rejected.code !== 'provider_rejected'))
    return rejected;
  if (!creating)
    return { kind: 'failed', code: 'media_upload_failed', safeToRetry: false };
  // Contenido repetido, recurso ausente o versión retirada. No se creó nada.
  return status && [404, 422, 426].includes(status)
    ? { kind: 'failed', code: 'provider_rejected', safeToRetry: false }
    : { kind: 'unknown' };
}
