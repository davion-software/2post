import { createHmac, timingSafeEqual } from 'node:crypto';
import type { operations } from './contract.js';
export type WebhookEvent =
  operations['receiveEvent']['requestBody']['content']['application/json'];
export function verifyWebhook(
  raw: Uint8Array,
  signature: string,
  eventId: string,
  secrets: readonly string[],
  now = Date.now(),
): WebhookEvent {
  const [stamp, ...parts] = signature.split(',');
  if (
    !stamp ||
    !/^t=\d+$/.test(stamp) ||
    !Number.isFinite(now) ||
    Math.abs(Math.floor(now / 1000) - Number(stamp.slice(2))) > 300
  )
    throw new Error('Fecha de webhook inválida.');
  const signatures = parts
    .filter((p) => /^v1=[a-f0-9]{64}$/.test(p))
    .map((p) => Buffer.from(p.slice(3), 'hex'));
  let valid = false;
  for (const secret of secrets) {
    if (!/^whsec_\S+$/.test(secret))
      throw new TypeError('Secreto de webhook inválido.');
    const expected = createHmac('sha256', secret)
      .update(stamp.slice(2) + '.')
      .update(raw)
      .digest();
    for (const candidate of signatures)
      valid = timingSafeEqual(candidate, expected) || valid;
  }
  if (!valid) throw new Error('Firma de webhook inválida.');
  const event = JSON.parse(Buffer.from(raw).toString('utf8')) as WebhookEvent;
  if (!eventId || event?.id !== eventId || event.apiVersion !== 'v1')
    throw new Error('Evento de webhook inválido.');
  return event;
}
