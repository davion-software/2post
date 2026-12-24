import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type {
  BlueskyOAuthSession,
  ConnectionAttempt,
} from '@opencoredev/social-sdk/server';
import type {
  CreateInput,
  Result,
} from '../../modules/publishing/domain/gateway.js';

export type LinkedInSession = {
  author: `urn:li:person:${string}`;
  name: string;
  accessToken: string;
  scopes: string[];
  expiresAt: string;
};
export type XSession = {
  userId: string;
  name: string;
  accessToken: string;
  refreshToken: string;
  scopes: string[];
  expiresAt: string;
};
export type SocialSession = BlueskyOAuthSession | LinkedInSession | XSession;
export type SocialNetwork = 'x' | 'bluesky' | 'linkedin';
// El token de renovación no llegó a enviarse y sigue siendo válido.
export class RefreshPostponed extends Error {}

// Una red real. La persistencia, las cuotas y el despacho no dependen de su protocolo.
export abstract class SocialClient<S extends SocialSession = SocialSession> {
  readonly redirectUri: string;
  abstract readonly network: SocialNetwork;
  constructor(
    readonly origin: string,
    private key: string,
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
  abstract start(
    state: string,
    codeChallenge: string,
  ): Promise<{ authorizationUrl: string; providerState?: string }>;
  abstract exchange(
    callbackUrl: string,
    attempt: ConnectionAttempt,
  ): Promise<S>;
  abstract session(sealed: string, binding: string): S;
  abstract identity(session: S): { externalId: string; name: string };
  abstract canUpload(session: S): boolean;
  // Sin renovación, la cuenta necesita otro consentimiento al caducar.
  abstract canRefresh(session: S): boolean;
  // Cuándo hará falta otro consentimiento, aunque se renueven los tokens.
  accessEndsAt(_session: S, _consentedAt: Date): Date | undefined {
    return undefined;
  }
  abstract refresh(session: S): Promise<S>;
  abstract publish(
    session: S,
    text: string,
    signal: AbortSignal,
    image?: CreateInput['image'],
  ): Promise<Result>;
}

export class SocialClients {
  private readonly clients: Map<string, SocialClient>;
  constructor(clients: (SocialClient | null)[]) {
    this.clients = new Map(
      clients.flatMap((client) => (client ? [[client.network, client]] : [])),
    );
  }
  get(network: string) {
    return this.clients.get(network);
  }
  get networks() {
    return [...this.clients.keys()];
  }
}

export function retryAfterSeconds(headers: Headers, now: number) {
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
// Solo los rechazos que confirman que no hubo publicación. El resto es incierto.
export function refusal(
  status: number | undefined,
  retryAfter?: number,
): Extract<Result, { kind: 'failed' }> | undefined {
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
export function attachment(image: NonNullable<CreateInput['image']>) {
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
