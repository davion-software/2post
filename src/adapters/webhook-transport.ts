import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { request, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { checkServerIdentity } from 'node:tls';
import { fail } from '../modules/publishing/publishing.contracts.js';

const private4 = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, bits] = cidr.split('/');
  private4.addSubnet(address!, Number(bits));
}
const global6 = new BlockList(),
  special6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
special6.addSubnet('2001::', 23, 'ipv6');
special6.addSubnet('2001:db8::', 32, 'ipv6');
special6.addSubnet('2002::', 16, 'ipv6');
special6.addSubnet('3fff::', 20, 'ipv6');
function routable({ address, family }: LookupAddress) {
  if (isIP(address) !== family || address.includes('%')) return false;
  if (family === 4) return !private4.check(address);
  return (
    family === 6 &&
    global6.check(address, 'ipv6') &&
    !special6.check(address, 'ipv6')
  );
}
export type WebhookRequest = {
  url: string;
  body: string;
  signature: string;
  eventId: string;
};
export class WebhookTransport {
  request(options: RequestOptions, listen: (res: IncomingMessage) => void) {
    return request(options, listen);
  }
  resolve(host: string) {
    return lookup(host, { all: true });
  }
  async destination(input: string, signal = AbortSignal.timeout(10000)) {
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !url.hostname
    )
      fail('webhook_url_invalid');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const ips = await Promise.race([
      this.resolve(host),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('timeout')), {
          once: true,
        }),
      ),
    ]).catch(() => fail('webhook_dns_failed'));
    if (!ips.length || !ips.every(routable)) fail('webhook_url_invalid');
    return { url, host, address: ips[0]!.address };
  }
  async post(input: WebhookRequest, active: () => Promise<boolean>) {
    const signal = AbortSignal.timeout(10000);
    const { url, host, address } = await this.destination(input.url, signal);
    if (!(await active())) throw Error('revoked');
    return new Promise<number>((resolve, reject) => {
      const req = this.request(
        {
          method: 'POST',
          hostname: address,
          port: 443,
          agent: false,
          signal,
          servername: isIP(host) ? '' : host,
          checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
          path: url.pathname + url.search,
          headers: {
            host: url.host,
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
