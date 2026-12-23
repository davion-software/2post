import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { pinnedFetch, RequestNotSent } from '../helpers/compiled.js';

// El transporte compilado usa estos módulos nativos. Aquí se redirige a un servidor local.
const native = createRequire(import.meta.url);
const https = native('node:https') as typeof import('node:https');
const dns = native('node:dns/promises') as typeof import('node:dns/promises');
const net = native('node:net') as typeof import('node:net');

afterEach(() => {
  vi.restoreAllMocks();
});
const send = () =>
  pinnedFetch('https://bsky.social/oauth/token', {
    method: 'POST',
    body: 'demo',
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
async function connectTo(server: Server, ca?: Buffer) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('listener');
  vi.spyOn(dns, 'lookup').mockResolvedValue([
    { address: '93.184.216.34', family: 4 },
  ] as never);
  const { request } = https;
  vi.spyOn(https, 'request').mockImplementation(((
    options: import('node:https').RequestOptions,
    done: never,
  ) =>
    request(
      { ...options, hostname: '127.0.0.1', port: address.port, ca },
      done,
    )) as never);
}

it('reconoce una solicitud que no salió por DNS o por TLS', async () => {
  vi.spyOn(dns, 'lookup').mockRejectedValue(new Error('ENOTFOUND'));
  expect(await send()).toBeInstanceOf(RequestNotSent);
  const server = net.createServer((socket) => socket.destroy());
  await connectTo(server);
  try {
    expect(await send()).toBeInstanceOf(RequestNotSent);
  } finally {
    server.close();
  }
});

it('trata como enviada una solicitud que el servidor recibió sin responder', async () => {
  const dir = mkdtempSync(join(tmpdir(), '2post-tls-'));
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  try {
    execFileSync(
      'openssl',
      (
        'req -newkey rsa:2048 -nodes -x509 -days 1 -subj /CN=bsky.social ' +
        '-addext subjectAltName=DNS:bsky.social'
      )
        .split(' ')
        .concat('-keyout', key, '-out', cert),
      { stdio: 'ignore' },
    );
    const ca = readFileSync(cert);
    let received = 0;
    const server = https.createServer(
      { key: readFileSync(key), cert: ca },
      (req) => {
        received++;
        req.socket.destroy();
      },
    );
    await connectTo(server, ca);
    try {
      const error = await send();
      expect(received).toBe(1);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(RequestNotSent);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
