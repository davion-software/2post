import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList } from 'node:net';

function allow(url: URL, known: (host: string) => boolean) {
  if (
    !known(url.hostname) ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password
  )
    throw new Error('Invalid OAuth origin');
}
// El piloto solo admite la infraestructura alojada de Bluesky.
export const allowBluesky = (url: URL) =>
  allow(
    url,
    (host) =>
      host === 'bsky.social' ||
      host === 'plc.directory' ||
      /^[a-z0-9.-]+\.host\.bsky\.network$/.test(host),
  );
const allowLinkedIn = (url: URL) =>
  allow(url, (host) => ['www.linkedin.com', 'api.linkedin.com'].includes(host));
const allowX = (url: URL) => allow(url, (host) => host === 'api.x.com');
// Ningún byte de la solicitud salió del proceso.
export class RequestNotSent extends Error {}

const blocked = new BlockList();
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
  const [address, prefix] = cidr.split('/');
  blocked.addSubnet(address!, Number(prefix));
}
const pinned =
  (check: (url: URL) => void): typeof fetch =>
  async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    check(url);
    const ips = await lookup(url.hostname, { all: true, family: 4 }).catch(
      (error: unknown) => {
        throw new RequestNotSent('Address lookup failed', { cause: error });
      },
    );
    if (!ips.length || ips.some(({ address }) => blocked.check(address)))
      throw new RequestNotSent('Invalid OAuth address');
    const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10000)]);
    // El socket usa la IP validada. TLS verifica el nombre original.
    return new Promise<Response>((resolve, reject) => {
      let connected = false;
      const outgoing = request(
        {
          hostname: ips[0]!.address,
          servername: url.hostname,
          agent: false,
          method: req.method,
          path: url.pathname + url.search,
          headers: {
            ...Object.fromEntries(req.headers.entries()),
            host: url.hostname,
            'accept-encoding': 'identity',
          },
          signal,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', reject);
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1048576)
              res.destroy(new Error('Provider response exceeded limit'));
            else chunks.push(chunk);
          });
          res.on('end', () => {
            try {
              const headers = new Headers();
              for (let i = 0; i < res.rawHeaders.length; i += 2)
                headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
              resolve(
                new Response(size ? Buffer.concat(chunks) : null, {
                  status: res.statusCode!,
                  headers,
                }),
              );
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      // Node escribe la solicitud después de completar TLS.
      outgoing.once('socket', (socket) =>
        socket.once('secureConnect', () => {
          connected = true;
        }),
      );
      outgoing.on('error', (error) =>
        reject(
          connected
            ? error
            : new RequestNotSent('Connection failed', { cause: error }),
        ),
      );
      outgoing.end(body);
    });
  };
export const pinnedFetch = pinned(allowBluesky);
export const linkedinFetch = pinned(allowLinkedIn);
export const xFetch = pinned(allowX);
