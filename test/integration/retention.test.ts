import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { pilot } from '../helpers/pilot.js';
import {
  Execution,
  SimulatedGateway,
  WebhookWorker,
  purgeExpired,
  webhookTransport,
} from '../helpers/compiled.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  vi.spyOn(webhookTransport, 'resolve').mockResolvedValue([
    { address: '93.184.216.34', family: 4 },
  ]);
  local = await pilot();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await local?.close();
});
const run = (query: SQL) => local.database.db.execute(query);
async function count(table: string) {
  const { rows } = await run(
    sql`select count(*)::int as n from ${sql.identifier(table)}`,
  );
  return rows[0]!.n;
}
async function purge() {
  const errors: unknown[] = [];
  const deleted = await purgeExpired(local.database, (e) => errors.push(e));
  expect(errors).toEqual([]);
  return deleted;
}

it('borra cada clase al vencer su plazo y conserva publicaciones, pruebas inciertas e incidentes abiertos', async () => {
  const owner = await local.bootstrap('Retención');
  const invitation = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
    integration: true,
  });
  if (!('key' in invitation) || !invitation.integration) throw Error('invite');
  const { brandId } = invitation;
  const post = async (secret: string, path: string, payload: object) => {
    const r = await local.app.inject({
      method: 'POST',
      url: '/v1/' + path,
      headers: {
        authorization: 'Bearer ' + secret,
        'idempotency-key': randomUUID(),
      },
      payload,
    });
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json();
  };
  await post(invitation.integration.secret, 'webhook-endpoints', {
    brandId,
    url: 'https://receiver.example.org/receive',
    events: ['publication.published'],
  });
  const engine = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  const publish = async () => {
    const { publications } = await post(invitation.key.secret, 'publish', {
      brandId,
      content: { text: 'Prueba' },
      targets: [{ network: 'bluesky' }],
    });
    const id = publications[0].id as string;
    await engine.run({
      id,
      workspaceId: owner.workspaceId,
      environment: 'test',
      version: 1,
    });
    return id;
  };
  const [done, uncertain, early] = [
    await publish(),
    await publish(),
    await publish(),
  ];
  const hooks = new WebhookWorker(local.database, local.pepper, {
    post: async () => 204,
  });
  for (let i = 0; i < 3; i++) await hooks.deliver();

  expect(await purge()).toEqual({});

  const receipts = await count('idempotency_records');
  expect(receipts).toBeGreaterThan(0);
  await run(
    sql`update idempotency_records set created_at=now()-interval '8 days',expires_at=now()-interval '1 day'`,
  );
  await run(
    sql`update rate_limit_buckets set window_start=now()-interval '2 days'`,
  );
  await run(sql`update public_events set created_at=now()-interval '31 days'`);
  const events = await count('public_events');
  const first = await purge();
  expect(first).toMatchObject({ idempotency: receipts });
  expect(first.rateLimits).toBeGreaterThan(0);
  // Los tres eventos con entrega esperan al historial de webhooks.
  expect(first.feedEvents).toBe(Number(events) - 3);
  expect(await count('webhook_deliveries')).toBe(3);

  await run(
    sql`update webhook_deliveries set created_at=now()-interval '181 days',updated_at=now()-interval '181 days'`,
  );
  await run(sql`update publications set updated_at=now()-interval '181 days'`);
  await run(
    sql`update publication_events set created_at=now()-interval '181 days'`,
  );
  await run(
    sql`update publication_attempts set outcome='unknown' where publication_id=${uncertain}`,
  );
  await run(
    sql`update publication_attempts set scheduled_for=dispatch_started_at+interval '1 minute' where publication_id=${early}`,
  );
  expect(await purge()).toEqual({
    webhookDeliveries: 3,
    feedEvents: 3,
    publicationHistory: 1,
  });
  expect(await count('publications')).toBe(3);
  const { rows } = await run(
    sql`select distinct publication_id as id from publication_attempts`,
  );
  expect(new Set(rows.map((r) => r.id))).toEqual(new Set([uncertain, early]));
  const view = await local.app.inject({
    url: '/v1/publications/' + done,
    headers: { authorization: 'Bearer ' + invitation.key.secret },
  });
  expect(view.json()).toMatchObject({ status: 'published', attempts: [] });
  expect(await purge()).toEqual({});
});
