import { randomUUID } from 'node:crypto';
import { expect } from 'vite-plus/test';
import { Execution, SimulatedGateway, SocialClients } from './compiled.js';
import type { pilot } from './pilot.js';

// El cuerpo se comprueba en cada prueba.
type Reply = { status: number; body: ReturnType<typeof JSON.parse> };
export type Journey = ReturnType<typeof socialJourney>;
// Recorrido de una cuenta real con la red simulada en el transporte.
export function socialJourney(
  local: Awaited<ReturnType<typeof pilot>>,
  network: 'x' | 'linkedin',
  label: string,
  origin: string,
) {
  async function rest(
    key: string,
    path: string,
    payload?: object,
    method: 'POST' | 'GET' | 'PUT' = payload ? 'POST' : 'GET',
  ): Promise<Reply> {
    const r = await local.app.inject({
      method,
      url: '/v1/' + path,
      headers: {
        authorization: 'Bearer ' + key,
        ...(method === 'PUT' ? { 'if-none-match': '*' } : {}),
        ...(path === 'publish' ? { 'idempotency-key': randomUUID() } : {}),
      },
      payload,
    });
    return { status: r.statusCode, body: r.json() };
  }

  async function owner() {
    const space = await local.bootstrap(
      'Personal',
      randomUUID() + '@example.test',
    );
    const key = space.live.secret;
    const brand = await rest(key, 'brands', { name: 'davosdo.dev' });
    return {
      key,
      workspaceId: space.workspaceId,
      brandId: brand.body.id as string,
    };
  }
  type Owner = Awaited<ReturnType<typeof owner>>;
  async function consent(d: Owner, query: string, reconnectAccountId?: string) {
    const link = await rest(d.key, 'accounts/connect', {
      brandId: d.brandId,
      network,
      reconnectAccountId,
    });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    const url = new URL(link.body.connectUrl);
    expect(url.origin).toBe(origin);
    const headers = { host: url.host, origin };
    const screen = await local.app.inject({ url: url.pathname, headers });
    expect(screen.body).toContain('Continuar a ' + label);
    const cookie = String(screen.headers['set-cookie']).split(';')[0]!;
    const begin = await local.app.inject({
      method: 'POST',
      url: url.pathname,
      headers: { ...headers, cookie },
      payload: { csrf: /csrf:'([a-f0-9]+)'/.exec(screen.body)![1] },
    });
    expect(begin.statusCode, begin.body).toBe(200);
    const redirect = new URL(begin.json().redirect);
    const back = await local.app.inject({
      url:
        '/connect/callback?' +
        query +
        '&state=' +
        redirect.searchParams.get('state'),
      headers: { host: url.host, cookie },
    });
    const session = await rest(d.key, 'connect-sessions/' + link.body.id);
    return {
      redirect,
      back: { statusCode: back.statusCode },
      session: session.body,
    };
  }
  async function publisher(d: Owner) {
    const agent = await rest(d.key, 'agents', { name: 'publisher' });
    const agentId = agent.body.id as string;
    const issued = await rest(d.key, 'api-keys', { agentId, name: 'pilot' });
    for (const action of [
      'accounts:read',
      'posts:write',
      'posts:read',
      'publications:read',
      'publish',
    ])
      await rest(d.key, 'grants', {
        brandId: d.brandId,
        agentId,
        action,
        autonomy: 'direct',
      });
    await rest(
      d.key,
      'brands/' + d.brandId + '/autonomy/' + agentId,
      { default: 'direct' },
      'PUT',
    );
    const worker = new Execution(
      local.database,
      new SimulatedGateway(),
      { grace: 900, late: 60, perMinute: 600 },
      local.app.get(SocialClients),
    );
    const secret = issued.body.secret as string;
    async function send(content: object, extra: object = {}) {
      return rest(secret, 'publish', {
        brandId: d.brandId,
        content,
        targets: [{ network }],
        ...extra,
      });
    }
    async function run(id: string, version = 1) {
      const job = {
        id,
        workspaceId: d.workspaceId,
        environment: 'live' as const,
        version,
      };
      await Promise.all([worker.run(job), worker.run(job)]);
      return (await rest(d.key, 'publications/' + id)).body;
    }
    async function publish(content: object) {
      const sent = await send(content);
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      return run(sent.body.publications[0].id);
    }
    return { agent: secret, agentId, send, run, publish };
  }
  return { rest, owner, consent, publisher };
}
