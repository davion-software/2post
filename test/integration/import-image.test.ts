import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, request, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { imageSource } from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

const publicIp = { address: '93.184.216.34', family: 4 };
const site = 'https://images.example.test';
const signed = site + '/foto.jpg?firma=SENTINEL_FIRMA';
let local: Awaited<ReturnType<typeof pilot>>;
let server: Server;
let photo: Buffer;
let received: IncomingMessage[];
let respond: (req: IncomingMessage, res: ServerResponse) => void;
const resolve = vi.spyOn(imageSource, 'resolve');
const connect = vi.spyOn(imageSource, 'request');

beforeAll(async () => {
  photo = await sourcePhoto();
  local = await pilot();
  const dir = mkdtempSync(join(tmpdir(), '2post-tls-'));
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  try {
    execFileSync(
      'openssl',
      'req -newkey rsa:2048 -nodes -x509 -days 1 -subj /CN=example.test -addext subjectAltName=DNS:images.example.test,DNS:cdn.example.test'
        .split(' ')
        .concat('-keyout', key, '-out', cert),
      { stdio: 'ignore' },
    );
    const ca = readFileSync(cert);
    server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
      received.push(req);
      respond(req, res);
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    // La IP pública simulada se sirve desde este proceso. TLS sigue comprobando el nombre.
    connect.mockImplementation((options, listen) =>
      request({ ...options, hostname: '127.0.0.1', port, ca }, listen),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
afterAll(async () => {
  server?.closeAllConnections();
  server?.close();
  await local?.close();
});
beforeEach(() => {
  received = [];
  respond = (_, res) => res.end(photo);
  connect.mockClear();
  resolve.mockReset().mockResolvedValue([publicIp]);
});

async function fixture() {
  const owner = await local.bootstrap('Fotos', randomUUID() + '@example.test');
  const key = owner.test.secret;
  const brand = await call(key, 'brands', { name: 'Mamiro' });
  return { key, brandId: brand.json<{ id: string }>().id };
}
const call = (key: string, path: string, payload: object, intent?: string) =>
  local.app.inject({
    url: '/v1/' + path,
    method: 'POST',
    headers: {
      host: 'localhost',
      authorization: 'Bearer ' + key,
      ...(intent ? { 'idempotency-key': intent } : {}),
    },
    payload,
  });
const importFrom = (
  d: { key: string; brandId: string },
  sourceUrl: string,
  intent?: string,
  extra?: object,
) => call(d.key, 'media?brandId=' + d.brandId, { sourceUrl, ...extra }, intent);
const failure = (error: unknown) =>
  error as { code: string; status: number; details?: object };
const download = (url: string, timeout?: number) =>
  imageSource.download(url, timeout).then(() => undefined, failure);

it('importa por REST y MCP, descarga una vez y guarda solo dominio y huella', async () => {
  const d = await fixture();
  // El servidor de origen puede declarar un tipo equivocado.
  respond = (_, res) => {
    res.setHeader('content-type', 'application/octet-stream');
    res.end(photo);
  };
  const intent = randomUUID();
  const first = await importFrom(d, signed, intent, { altText: 'La Tierra' });
  expect(first.statusCode, first.body).toBe(201);
  expect(first.json()).toMatchObject({
    status: 'ready',
    mimeType: 'image/jpeg',
    altText: 'La Tierra',
    metadataStripped: true,
  });
  expect(first.body).not.toContain('example.test');
  expect(received[0]!.headers).toEqual({
    host: 'images.example.test',
    'user-agent': '2post-image-import/1.0',
    accept: 'image/jpeg, image/png, image/webp',
    'accept-encoding': 'identity',
    connection: 'close',
  });
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', local.origin), {
      requestInit: { headers: { authorization: 'Bearer ' + d.key } },
    }),
  );
  try {
    const again = await client.callTool({
      name: 'import_image',
      arguments: {
        brandId: d.brandId,
        sourceUrl: signed,
        altText: 'La Tierra',
        idempotencyKey: intent,
      },
    });
    expect(again.structuredContent).toEqual(first.json());
  } finally {
    await client.close();
  }
  expect(received).toHaveLength(1);
  const changed = await importFrom(d, signed + '2', intent);
  expect(changed.json().error.code).toBe('idempotency_key_reused');
  expect(received).toHaveLength(1);

  const { rows } = await local.database.db.execute(
    sql`select source_host,source_sha256 from media_assets where brand_id=${d.brandId}`,
  );
  expect(rows).toEqual([
    {
      source_host: 'images.example.test',
      source_sha256: createHash('sha256').update(signed).digest('hex'),
    },
  ]);
  for (const table of [
    'idempotency_records',
    'public_events',
    'media_assets',
  ]) {
    const stored = await local.database.db.execute(
      sql`select * from ${sql.identifier(table)} where brand_id=${d.brandId}`,
    );
    expect(JSON.stringify(stored.rows)).not.toContain('SENTINEL');
  }
});

it('rechaza direcciones no permitidas sin abrir una conexión', async () => {
  for (const url of [
    'http://images.example.test/a.jpg',
    'https://images.example.test:8443/a.jpg',
    'https://user:pass@images.example.test/a.jpg',
    'file:///etc/passwd',
    'foto.jpg',
  ])
    expect(await download(url)).toMatchObject({
      code: 'media_url_not_allowed',
      status: 422,
    });
  expect(resolve).not.toHaveBeenCalled();
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.169.254',
    '0.0.0.0',
    '::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    'fd12::10',
    'fe80::1',
  ]) {
    // Basta una dirección interna entre varias públicas.
    resolve.mockResolvedValueOnce([
      publicIp,
      { address, family: address.includes(':') ? 6 : 4 },
    ]);
    expect(await download(signed), address).toMatchObject({
      code: 'media_url_not_allowed',
    });
  }
  resolve.mockRestore();
  for (const host of ['127.1', '0x7f000001', '2130706433', '[::1]'])
    expect(await download(`https://${host}/a.jpg`), host).toMatchObject({
      code: 'media_url_not_allowed',
    });
  vi.spyOn(imageSource, 'resolve').mockImplementation(resolve);
  expect(connect).not.toHaveBeenCalled();
  expect(received).toHaveLength(0);
});

it('comprueba cada redirección y fija la conexión a la IP validada', async () => {
  const hosts: Record<string, string> = {
    'images.example.test': '93.184.216.34',
    'cdn.example.test': '151.101.1.69',
  };
  resolve.mockImplementation(async (host) => [
    { address: '2606:4700::1111', family: 6 },
    { address: hosts[host]!, family: 4 },
  ]);
  respond = (req, res) => {
    if (req.headers.host === 'cdn.example.test') return res.end(photo);
    res.writeHead(302, {
      location: 'https://cdn.example.test/final.jpg#vista',
      'set-cookie': 'a=b',
    });
    return res.end();
  };
  expect(await imageSource.download(signed)).toEqual(photo);
  expect(connect.mock.calls.map(([options]) => options.hostname)).toEqual([
    '93.184.216.34',
    '151.101.1.69',
  ]);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(received[1]!.headers).not.toHaveProperty('cookie');
  expect(received[1]!.headers).not.toHaveProperty('referer');

  // El mismo nombre pasa a apuntar a la red interna entre un salto y otro.
  received = [];
  resolve
    .mockReset()
    .mockResolvedValueOnce([publicIp])
    .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
  respond = (_, res) => res.writeHead(302, { location: '/otra.jpg' }).end();
  expect(await download(signed)).toMatchObject({
    code: 'media_url_not_allowed',
  });
  expect(received).toHaveLength(1);

  for (const location of [
    'http://images.example.test/a.jpg',
    'https://images.example.test:444/a.jpg',
    'http://[',
  ]) {
    received = [];
    resolve.mockReset().mockResolvedValue([publicIp]);
    respond = (_, res) => res.writeHead(301, { location }).end();
    expect(await download(signed), location).toMatchObject({
      code: 'media_url_not_allowed',
    });
    expect(received).toHaveLength(1);
  }

  received = [];
  respond = (_, res) => res.writeHead(307, { location: '/bucle.jpg' }).end();
  expect(await download(signed)).toMatchObject({
    code: 'media_fetch_failed',
    details: { reason: 'redirects' },
  });
  expect(received).toHaveLength(4);
});

it('corta el exceso de tamaño y de tiempo, y explica los fallos del origen', async () => {
  const max = 5 * 1024 * 1024;
  respond = (_, res) => {
    res.setHeader('content-length', max + 1);
    res.write('x');
  };
  expect(await download(signed)).toMatchObject({
    code: 'media_too_large',
    status: 413,
  });
  // Sin longitud declarada, cuenta los bytes que llegan.
  respond = (_, res) => {
    const part = Buffer.alloc(256 * 1024);
    const send = () => {
      while (!res.destroyed && res.write(part));
    };
    res.on('drain', send);
    send();
  };
  expect(await download(signed)).toMatchObject({ code: 'media_too_large' });

  const begin = performance.now();
  respond = (_, res) => void res.write('x');
  expect(await download(signed, 300)).toMatchObject({
    code: 'media_fetch_failed',
    details: { reason: 'timeout' },
  });
  resolve.mockReturnValueOnce(new Promise(() => undefined));
  expect(await download(signed, 300)).toMatchObject({
    details: { reason: 'timeout' },
  });
  expect(performance.now() - begin).toBeLessThan(3000);

  respond = (_, res) => {
    res.setHeader('content-length', 100);
    res.write('x');
    res.destroy();
  };
  expect(await download(signed)).toMatchObject({
    details: { reason: 'connection' },
  });
  respond = (_, res) => res.writeHead(403).end('SENTINEL_CUERPO');
  expect(await download(signed)).toMatchObject({
    code: 'media_fetch_failed',
    details: { reason: 'status', status: 403 },
  });
  resolve.mockRejectedValueOnce(new Error('ENOTFOUND'));
  expect(await download(signed)).toMatchObject({
    details: { reason: 'dns' },
  });
  // El certificado no cubre este nombre.
  expect(await download('https://otra.example.test/a.jpg')).toMatchObject({
    details: { reason: 'connection' },
  });
});

it('devuelve errores de la API sin la URL ni el contenido del origen', async () => {
  const d = await fixture();
  respond = (_, res) => res.end('<html>SENTINEL_HTML</html>');
  const page = await importFrom(d, signed);
  expect(page.statusCode).toBe(422);
  expect(page.json().error.code).toBe('media_invalid');
  respond = (_, res) => res.writeHead(404).end();
  const gone = await importFrom(d, signed);
  expect(gone.statusCode).toBe(422);
  expect(gone.json().error).toMatchObject({
    code: 'media_fetch_failed',
    details: { reason: 'status', status: 404 },
  });
  for (const r of [page, gone]) expect(r.body).not.toContain('SENTINEL');

  received = [];
  const wrong = await importFrom(d, signed, undefined, { url: 'x' });
  expect(wrong.statusCode, wrong.body).toBe(422);
  expect(wrong.json().error.details.fields).toEqual([
    { field: 'url', reason: 'unrecognized' },
  ]);
  const { rows } = await local.database.db.execute(
    sql`select count(*)::int n from media_assets where brand_id=${d.brandId}`,
  );
  expect(rows).toEqual([{ n: 0 }]);
  expect(received).toHaveLength(0);
});

it('comprueba el permiso sobre la marca antes de descargar', async () => {
  const d = await fixture();
  const other = await fixture();
  const foreign = await importFrom({ ...d, brandId: other.brandId }, signed);
  expect(foreign.statusCode).toBe(404);
  const { id: agentId } = (
    await call(d.key, 'agents', { name: 'Lector' })
  ).json<{ id: string }>();
  const { secret } = (
    await call(d.key, 'api-keys', { name: 'Lector', agentId })
  ).json<{ secret: string }>();
  await call(d.key, 'grants', {
    agentId,
    brandId: d.brandId,
    action: 'posts:read',
    autonomy: 'draft_only',
  });
  const reader = await importFrom({ ...d, key: secret }, signed);
  expect(reader.statusCode, reader.body).toBe(403);
  expect(received).toHaveLength(0);
});

it('un origen lento no bloquea las cargas directas y el exceso de importaciones recibe 503', async () => {
  const d = await fixture();
  const waiting: ServerResponse[] = [];
  respond = (_, res) => void waiting.push(res);
  const imports = Array.from({ length: 7 }, () =>
    Promise.resolve(importFrom(d, signed)),
  );
  await vi.waitFor(() => expect(waiting).toHaveLength(2), { timeout: 5000 });
  const direct = await local.app.inject({
    url: '/v1/media?brandId=' + d.brandId,
    method: 'POST',
    headers: {
      host: 'localhost',
      authorization: 'Bearer ' + d.key,
      'content-type': 'image/jpeg',
    },
    payload: photo,
  });
  expect(direct.statusCode, direct.body).toBe(201);
  respond = (_, res) => res.end(photo);
  for (const res of waiting) res.end(photo);
  const results = await Promise.all(imports);
  const busy = results.filter((r) => r.statusCode === 503);
  expect(busy).toHaveLength(1);
  expect(busy[0]!.json().error.code).toBe('media_busy');
  expect(results.filter((r) => r.statusCode === 201)).toHaveLength(6);
});
