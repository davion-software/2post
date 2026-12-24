import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { request, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { checkServerIdentity } from 'node:tls';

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
type Destination = { url: URL; host: string; address: string };

// Conecta con direcciones que indica un cliente sin alcanzar la red interna.
export abstract class PublicEgress {
  protected abstract refuse(reason: 'not_allowed' | 'dns'): never;

  request(options: RequestOptions, listen: (res: IncomingMessage) => void) {
    return request(options, listen);
  }
  resolve(host: string) {
    return lookup(host, { all: true });
  }
  async destination(
    input: string,
    signal = AbortSignal.timeout(10000),
  ): Promise<Destination> {
    if (!URL.canParse(input)) this.refuse('not_allowed');
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !url.hostname
    )
      this.refuse('not_allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const ips = await Promise.race([
      this.resolve(host),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('timeout')), {
          once: true,
        }),
      ),
    ]).catch(() => this.refuse('dns'));
    if (!ips.length || !ips.every(routable)) this.refuse('not_allowed');
    // El alojamiento puede carecer de salida por IPv6.
    const { address } = ips.find((ip) => ip.family === 4) ?? ips[0]!;
    return { url, host, address };
  }
  // El socket usa la IP comprobada. TLS verifica el nombre original.
  protected connection(
    { url, host, address }: Destination,
    signal: AbortSignal,
  ) {
    return {
      hostname: address,
      port: 443,
      agent: false,
      signal,
      servername: isIP(host) ? '' : host,
      checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
      path: url.pathname + url.search,
    } satisfies RequestOptions;
  }
}
