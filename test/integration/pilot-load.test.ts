import { randomUUID } from 'node:crypto';
import { cpus, totalmem, platform, arch } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { it, expect, vi } from 'vite-plus/test';
import {
  AppLogger,
  createWorkerApplication,
  loadConfig,
} from '../helpers/compiled.js';
import { pilot } from '../helpers/pilot.js';

type Local = Awaited<ReturnType<typeof pilot>>;
type Tenant = {
  workspaceId: string;
  brandId: string;
  key: string;
  accounts: string[];
};

async function provision(local: Local): Promise<Tenant> {
  const { workspaceId } = await local.bootstrap(
    'Carga',
    randomUUID() + '@example.test',
  );
  const demo = await local.provisionInput({
    operation: 'invite',
    workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in demo)) throw Error('invitación');
  const { brandId, key } = demo;
  const db = local.database.db;
  await db.execute(sql`insert into social_accounts(workspace_id,environment,brand_id,network,name,behavior,is_default)
    select ${workspaceId},'test',${brandId},'bluesky','demo-'||i,'success',false from generate_series(1,22) i`);
  const { rows } = await db.execute<{ id: string }>(
    sql`select id from social_accounts where brand_id=${brandId} and environment='test' order by network,id`,
  );
  expect(rows).toHaveLength(25);
  return {
    workspaceId,
    brandId,
    key: key.secret,
    accounts: rows.map((row) => row.id),
  };
}

async function schedule(
  local: Local,
  tenant: Tenant,
  accounts: string[],
  scheduledAt: string,
) {
  const response = await fetch(local.origin + '/v1/publish', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + tenant.key,
      'idempotency-key': randomUUID(),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      brandId: tenant.brandId,
      content: { text: 'Carga de prueba' },
      targets: accounts.map((accountId) => ({ accountId })),
      scheduledAt,
    }),
  });
  const result = (await response.json()) as {
    error?: { code: string };
    publications: { accountId: string }[];
  };
  expect(response.status, result.error?.code).toBe(202);
  expect(result.publications.map((p) => p.accountId).sort()).toEqual(
    [...accounts].sort(),
  );
}
function distribution(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (q: number) =>
    sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return {
    count: sorted.length,
    min: sorted[0] ?? null,
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: percentile(1),
  };
}
async function exercise(local: Local, tenants: Tenant[]) {
  const server: number[] = [],
    client: number[] = [],
    lag: number[] = [];
  const logger = vi
    .spyOn(AppLogger.prototype, 'request')
    .mockImplementation((_id, _method, _route, _status, ms) => {
      server.push(ms);
    });
  let active = 0,
    peak = 0,
    errors = 0;
  async function read(tenant: Tenant) {
    const start = performance.now();
    peak = Math.max(peak, ++active);
    try {
      const r = await fetch(local.origin + '/v1/me', {
        headers: { authorization: 'Bearer ' + tenant.key },
        signal: AbortSignal.timeout(5000),
      });
      const value = (await r.json()) as {
        environment: string;
        workspaces: { id: string }[];
      };
      if (
        r.status !== 200 ||
        value.environment !== 'test' ||
        value.workspaces.length !== 1 ||
        value.workspaces[0]?.id !== tenant.workspaceId
      )
        errors++;
    } catch {
      errors++;
    } finally {
      active--;
      client.push(performance.now() - start);
    }
  }
  const pending: Promise<void>[] = [];
  const start = performance.now();
  try {
    for (let i = 0; i < 12000; i++) {
      const due = start + i * 50;
      await wait(Math.max(0, due - performance.now()));
      lag.push(performance.now() - due);
      pending.push(read(tenants[i % tenants.length]!));
    }
    await Promise.all(pending);
    return {
      elapsedMs: performance.now() - start,
      peak,
      errors,
      serverMs: distribution(server),
      clientMs: distribution(client),
      generatorLagMs: distribution(lag),
    };
  } finally {
    logger.mockRestore();
  }
}
async function results(local: Local, at: string) {
  const { rows } = await local.database.db.execute<{
    account: string;
    status: string;
    delay: number | null;
    duration: number | null;
    attempts: number;
  }>(sql`
 select p.social_account_id account,p.status,
 (extract(epoch from min(a.dispatch_started_at)-p.scheduled_at)*1000)::float8 delay,
 (extract(epoch from max(a.finished_at)-p.created_at)*1000)::float8 duration,count(a.id)::int attempts
 from publications p left join publication_attempts a on a.publication_id=p.id
 where p.environment='test' and p.scheduled_at=${at}::timestamptz group by p.id`);
  return {
    accounts: new Set(rows.map((r) => r.account)).size,
    failed: rows.filter((r) => r.status !== 'published' || r.attempts !== 1)
      .length,
    dispatchDelayMs: distribution(rows.flatMap((r) => r.delay ?? [])),
    acceptanceToResultMs: distribution(rows.flatMap((r) => r.duration ?? [])),
  };
}
it.skipIf(process.env.P8_LOAD !== '1')(
  'P8 mide la API y dos ráfagas con pg-boss y cuentas simuladas',
  async () => {
    const local = await pilot();
    let app: Awaited<ReturnType<typeof createWorkerApplication>> | undefined;
    const reports = vi.spyOn(AppLogger.prototype, 'reliability');
    try {
      const tenants: Tenant[] = [];
      for (let n = 0; n < 20; n++) tenants.push(await provision(local));
      const burstAt = new Date(Date.now() + 90000).toISOString();
      const serialAt = new Date(Date.now() + 300000).toISOString();
      for (const tenant of tenants)
        for (let n = 0; n < 25; n += 10)
          await schedule(
            local,
            tenant,
            tenant.accounts.slice(n, n + 10),
            burstAt,
          );
      const tenant = tenants[0]!;
      for (let i = 0; i < 20; i++)
        await schedule(local, tenant, [tenant.accounts[0]!], serialAt);
      app = await createWorkerApplication(
        loadConfig({
          DATABASE_URL: local.url,
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
        }),
      );
      const api = await exercise(local, tenants);
      const burst = await results(local, burstAt),
        serial = await results(local, serialAt);
      const durations = (env: 'test' | 'live') =>
        distribution(
          reports.mock.calls
            .filter(([report]) => report.environment === env)
            .map(([, ms]) => ms),
        );
      const reportMs = { test: durations('test'), live: durations('live') };
      console.log(
        JSON.stringify({
          platform: platform(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          cores: cpus().length,
          memory: totalmem(),
          node: process.version,
          burstAt,
          serialAt,
          reportMs,
          api,
          burst,
          serial,
        }),
      );
      expect(reportMs.test.count).toBeGreaterThanOrEqual(9);
      expect(reportMs.live.count).toBeGreaterThanOrEqual(9);
      expect(api.errors).toBe(0);
      expect(api.serverMs.p95).toBeLessThan(300);
      expect(api.serverMs.count).toBe(12000);
      expect(api.clientMs.count).toBe(12000);
      for (const [result, count, accounts] of [
        [burst, 500, 500],
        [serial, 20, 1],
      ] as const) {
        expect(result.failed).toBe(0);
        expect(result.accounts).toBe(accounts);
        expect(result.dispatchDelayMs.count).toBe(count);
        expect(result.dispatchDelayMs.p99).toBeLessThanOrEqual(30000);
        expect(result.dispatchDelayMs.min).toBeGreaterThanOrEqual(0);
        expect(result.acceptanceToResultMs.count).toBe(count);
      }
    } finally {
      reports.mockRestore();
      await app?.close();
      await local.close();
    }
  },
  720000,
);
