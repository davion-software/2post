import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from 'node:crypto';
import type { Scope } from './session.js';
type Identity = Scope & { id: string };
function key(root: string, ref: Identity) {
  return createHmac('sha256', Buffer.from(root, 'hex'))
    .update(
      [
        '2post/webhook/v1',
        ref.environment,
        ref.workspaceId,
        ref.brandId,
        ref.id,
      ].join(':'),
    )
    .digest();
}
export function issueSecret(root: string, ref: Identity) {
  const secret = 'whsec_' + randomBytes(32).toString('base64url');
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(root, ref), iv);
  const bytes = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return {
    secret,
    sealed: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString(
      'base64url',
    ),
  };
}
function open(root: string, ref: Identity, sealed: string) {
  const blob = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv(
    'aes-256-gcm',
    key(root, ref),
    blob.subarray(0, 12),
  );
  cipher.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([cipher.update(blob.subarray(28)), cipher.final()]);
}
export function sign(
  root: string,
  ref: Identity & {
    sealed: string | null;
    previous: string | null;
    overlapUntil: Date | null;
  },
  body: string,
  now: Date,
) {
  const t = Math.floor(+now / 1000);
  const secrets = [ref.sealed!];
  if (ref.previous && ref.overlapUntil && ref.overlapUntil > now)
    secrets.push(ref.previous);
  return [
    't=' + t,
    ...secrets.map(
      (v) =>
        'v1=' +
        createHmac('sha256', open(root, ref, v))
          .update(t + '.' + body)
          .digest('hex'),
    ),
  ].join(',');
}
