import { PublicEgress } from './public-egress.js';
import { fail } from '../modules/publishing/publishing.contracts.js';

export type WebhookRequest = {
  url: string;
  body: string;
  signature: string;
  eventId: string;
};
export class WebhookTransport extends PublicEgress {
  protected refuse(reason: 'not_allowed' | 'dns'): never {
    return fail(
      reason === 'dns' ? 'webhook_dns_failed' : 'webhook_url_invalid',
    );
  }
  async post(input: WebhookRequest, active: () => Promise<boolean>) {
    const signal = AbortSignal.timeout(10000);
    const destination = await this.destination(input.url, signal);
    if (!(await active())) throw Error('revoked');
    return new Promise<number>((resolve, reject) => {
      const req = this.request(
        {
          ...this.connection(destination, signal),
          method: 'POST',
          headers: {
            host: destination.url.host,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(input.body),
            '2post-Signature': input.signature,
            '2post-Event-Id': input.eventId,
            'accept-encoding': 'identity',
          },
        },
        (res) => {
          let bytes = 0;
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 65536) res.destroy(Error('response_too_large'));
          });
          res.on('error', reject);
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(input.body);
    });
  }
}
export const webhookTransport = new WebhookTransport();
