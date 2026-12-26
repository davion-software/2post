import { Pool } from 'pg';
import { PgBoss } from 'pg-boss';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vite-plus/test';
import { pilot } from '../helpers/pilot.js';
import {
  AppLogger,
  createWorkerApplication,
  createApiApplication,
  loadConfig,
  DatabaseService,
  Execution,
  SimulatedGateway,
  webhookTransport,
} from '../helpers/compiled.js';

type Local = Awaited<ReturnType<typeof pilot>>;
function operate(local: Local, input: object, url = local.url) {
  return spawnSync(process.execPath, ['dist/entrypoints/operator.js'], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      OPERATOR_DATABASE_URL: url,
      API_KEY_PEPPER: local.pepper,
    },
  });
}
function report(local: Local, environment = 'test') {
  const r = operate(local, { operation: 'reliability', environment });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).not.toContain('Texto de la prueba');
  return JSON.parse(r.stdout) as Record<string, unknown>;
}
async function fixture(local: Local) {
  const owner = await local.bootstrap('Piloto');
  const d = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    integration: true,
    reference: randomUUID(),
  });
  if (!('key' in d) || !d.integration) throw Error('invitación');
  const { key, brandId, integration } = d;
  async function send(network: string, scheduledAt?: string) {
    const r = await local.app.inject({
      url: '/v1/publish',
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key.secret,
        'idempotency-key': randomUUID(),
      },
      payload: {
        brandId,
        content: { text: 'Texto de la prueba' },
        targets: [{ network }],
        scheduledAt,
      },
    });
    expect(r.statusCode).toBe(202);
    return r.json<{
      publications: {
        id: string;
        version: number;
        environment: 'test';
        workspaceId: string;
      }[];
    }>().publications[0]!;
  }
  const engine = new Execution(local.database, new SimulatedGateway(), {
    grace: 900,
    late: 60,
    perMinute: 600,
  });
  return { send, engine, owner, brandId, integration, key };
}
it('mide por destino y entorno, conserva la cohorte al resolver y distingue fallos de cuenta', async () => {
  const local = await pilot();
  try {
    const { send, engine } = await fixture(local);
    expect(operate(local, { operation: 'reliability' }).status).toBe(1);
    expect(report(local, 'live')).toMatchObject({
      environment: 'live',
      total: { gross: { samples: 0, ratio: null } },
      alerts: [],
    });
    const p = await send('bluesky');
    const a = (await engine.claim(p))!;
    await engine.dispatch(a);
    await engine.save(a.attempt, { kind: 'unknown' });
    expect(report(local)).toMatchObject({
      total: {
        gross: { samples: 1, ratio: 0 },
        uncertain: { samples: 1, ratio: 1 },
      },
      windows: [
        { partial: true, percent: expect.any(Number) },
        { partial: true, percent: expect.any(Number) },
      ],
      alerts: ['unknown'],
    });
    const first = async () =>
      (
        await local.database.db.execute(
          sql`select first_outcome_at from publications where id=${p.id}`,
        )
      ).rows[0]!.first_outcome_at;
    const at = await first();
    expect(Number.isFinite(Date.parse(String(at)))).toBe(true);
    await engine.save(a.attempt, { kind: 'published', externalId: 'sim-1' });
    expect(await first()).toEqual(at);
    const failed = (await engine.claim(await send('x')))!;
    await engine.dispatch(failed);
    await engine.save(failed.attempt, {
      kind: 'failed',
      code: 'reconnect_required',
      safeToRetry: false,
    });
    await engine.run(await send('linkedin'));
    expect(report(local)).toMatchObject({
      environment: 'test',
      total: {
        gross: { samples: 3, ratio: 2 / 3, insufficient: true },
        platform: { samples: 2, ratio: 1 },
        uncertain: { samples: 3, ratio: 1 / 3 },
        immediateMs: { samples: 1 },
      },
      networks: {
        x: {
          gross: { samples: 1, ratio: 0 },
          platform: { samples: 0, ratio: null },
        },
      },
      alerts: [],
    });
    expect(report(local, 'live')).toMatchObject({
      total: { gross: { samples: 0 } },
    });
  } finally {
    await local.close();
  }
});
it('detecta adelantos, retrasos y webhooks deshabilitados sin contar repeticiones', async () => {
  const local = await pilot();
  const resolve = vi
    .spyOn(webhookTransport, 'resolve')
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  try {
    const { send, engine, brandId, integration } = await fixture(local);
    const db = local.database.db;
    const hook = await local.app.inject({
      method: 'POST',
      url: '/v1/webhook-endpoints',
      headers: { authorization: 'Bearer ' + integration.secret },
      payload: {
        brandId,
        url: 'https://receiver.example.org/events',
        events: ['publication.published'],
      },
    });
    expect(hook.statusCode).toBe(201);
    const p = await send(
      'bluesky',
      new Date(Date.now() + 120000).toISOString(),
    );
    await db.execute(
      sql`update publications set scheduled_at=now()-interval '14 minutes' where id=${p.id}`,
    );
    expect(report(local)).toMatchObject({
      alerts: ['overdue'],
      queue: { due: 1 },
    });
    await Promise.all([engine.run(p), engine.run(p)]);
    expect(report(local)).toMatchObject({
      alerts: [],
      total: { scheduledMs: { samples: 1 }, late: 1 },
      webhooks: { pending: 1 },
    });
    await db.execute(
      sql`update public_events set created_at=now()-interval '10 minutes' where event_type='publication.published'`,
    );
    await db.execute(
      sql`update webhook_deliveries set status='delivered',delivered_at=now()-interval '6 minutes'`,
    );
    await db.execute(sql`insert into webhook_deliveries(workspace_id,environment,brand_id,event_id,endpoint_id,replay_number)
 select workspace_id,environment,brand_id,event_id,endpoint_id,1 from webhook_deliveries`);
    expect(report(local)).toMatchObject({
      webhooks: { onTime: { samples: 1, ratio: 1 }, pending: 1 },
    });
    await db.execute(sql`update webhook_endpoints set status='disabled'`);
    await db.execute(
      sql`update publication_attempts set scheduled_for=dispatch_started_at+interval '1 millisecond'`,
    );
    expect(report(local)).toMatchObject({
      alerts: ['early_dispatch', 'webhook_disabled'],
      total: { early: 1, scheduledMs: { min: -1 } },
      webhooks: { disabled: 1, onTime: { samples: 0, ratio: null } },
    });
    expect(report(local, 'live')).toMatchObject({
      alerts: [],
      webhooks: { disabled: 0 },
    });
  } finally {
    resolve.mockRestore();
    await local.close();
  }
});
it('aísla el trabajo restaurado y bloquea el dispatch hasta conciliar cada incertidumbre', async () => {
  const local = await pilot();
  try {
    const { send, engine, owner } = await fixture(local);
    const lost = await send('bluesky');
    const inFlight = await send('linkedin');
    const claim = (await engine.claim(inFlight))!;
    await engine.dispatch(claim);
    const future = await send('x', new Date(Date.now() + 120000).toISOString());
    const recoveryPoint = new Date().toISOString();
    const id = randomUUID();
    const prepare = {
      operation: 'prepareRestore',
      id,
      environment: 'test',
      recoveryPoint,
      stoppedAt: recoveryPoint,
    };
    const resume = {
      operation: 'releaseRestore',
      id,
      environment: 'test',
      reviewId: randomUUID(),
    };
    for (let i = 0; i < 2; i++) {
      const r = operate(local, prepare);
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({
        quarantined: 2,
        releasedAt: null,
      });
    }
    expect(operate(local, { ...prepare, environment: 'live' }).status).toBe(1);
    expect(operate(local, resume).status).toBe(1);
    const fresh = await send('x');
    expect(await engine.claim(fresh)).toBeUndefined();
    expect(await engine.run(lost)).toBeUndefined();
    expect(await engine.dispatch(claim)).toBe(false);
    expect(report(local)).toMatchObject({
      total: { unknown: 2 },
      alerts: ['unknown', 'restore_hold'],
    });
    const resolve = async (id: string, path: string, payload: object) =>
      local.app.inject({
        method: 'POST',
        url: '/v1/publications/' + id + '/' + path,
        headers: {
          authorization: 'Bearer ' + owner.test.secret,
          'idempotency-key': randomUUID(),
        },
        payload,
      });
    expect(
      (
        await resolve(lost.id, 'retry', {
          reason: 'Prueba',
          acknowledgeDuplicateRisk: true,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await resolve(lost.id, 'resolve', {
          reason: 'Comprobante',
          outcome: 'published',
          externalId: 'sim-restore',
        })
      ).statusCode,
    ).toBe(200);
    expect(operate(local, resume).status).toBe(1);
    expect(
      (
        await resolve(inFlight.id, 'resolve', {
          reason: 'Comprobado',
          outcome: 'not_published',
          evidence: 'ref-2',
        })
      ).statusCode,
    ).toBe(200);
    expect(operate(local, resume).status).toBe(0);
    expect(operate(local, resume).status).toBe(0);
    expect(operate(local, { ...resume, reviewId: randomUUID() }).status).toBe(
      1,
    );
    expect(await engine.run(lost)).toBeUndefined();
    expect(await engine.run(future)).toBeUndefined();
    expect(await engine.run(fresh)).toMatchObject({ status: 'published' });
  } finally {
    await local.close();
  }
});
async function restoreCopy(local: Local, run: (url: string) => Promise<void>) {
  const target = new URL(local.url);
  const source = target.pathname.slice(1);
  if (!/^p1_[a-f0-9]{32}$/.test(source))
    throw Error('Base de prueba requerida');
  const name = 'restore_' + randomUUID().replaceAll('-', '');
  const compose = ['compose', 'exec', '-T', 'postgres'];
  const dump = execFileSync(
    'docker',
    [
      ...compose,
      'pg_dump',
      '-U',
      'two_post',
      '-Fc',
      '--no-owner',
      '-d',
      source,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const admin = new Pool({ connectionString: local.url, max: 1 });
  try {
    await admin.query('create database ' + name + ' template template0');
    try {
      execFileSync(
        'docker',
        [
          ...compose,
          'pg_restore',
          '-U',
          'two_post',
          '--exit-on-error',
          '--no-owner',
          '-d',
          name,
        ],
        { input: dump },
      );
      target.pathname = '/' + name;
      await run(target.href);
    } finally {
      await admin.query('drop database ' + name);
    }
  } finally {
    await admin.end();
  }
}
it.skipIf(process.env.P8_RESTORE !== '1')(
  'P8 restaura pg-boss, consume jobs bajo bloqueo y recupera las programadas de 14 y 16 minutos sin duplicados',
  async () => {
    const local = await pilot();
    try {
      const { send, engine, owner } = await fixture(local);
      const lost = await send('bluesky');
      const scheduledAt = new Date(Date.now() + 3600000).toISOString();
      const late = await send('x', scheduledAt);
      const missed = await send('linkedin', scheduledAt);
      const queue = 'test-publication';
      const boss = new PgBoss({
        connectionString: local.url,
        schedule: false,
        supervise: false,
      });
      await boss.start();
      const jobs: string[] = [];
      try {
        await boss.createQueue(queue);
        for (const item of [lost, late, missed]) {
          const id = await boss.send(
            queue,
            {
              id: item.id,
              version: item.version,
              workspaceId: owner.workspaceId,
              environment: 'test',
            },
            { retryLimit: 0 },
          );
          if (!id) throw Error('job');
          jobs.push(id);
        }
      } finally {
        await boss.stop();
      }
      const recoveryPoint = new Date().toISOString();
      await restoreCopy(local, async (url) => {
        const original = await engine.run(lost);
        expect(original).toMatchObject({ status: 'published' });
        const [evidence] = (
          await local.database.db.execute<{ external_id: string }>(
            sql`select external_id from publications where id=${lost.id}`,
          )
        ).rows;
        expect(evidence?.external_id).toMatch(/^sim-/);
        const id = randomUUID(),
          environment = 'test';
        const prepared = operate(
          local,
          {
            operation: 'prepareRestore',
            environment,
            id,
            recoveryPoint,
            stoppedAt: new Date().toISOString(),
          },
          url,
        );
        expect(prepared.status, prepared.stderr).toBe(0);
        expect(JSON.parse(prepared.stdout)).toMatchObject({ quarantined: 1 });
        const app = await createApiApplication(
          loadConfig({
            NODE_ENV: 'test',
            API_KEY_PEPPER: local.pepper,
            DATABASE_URL: url,
            LOG_LEVEL: 'silent',
          }),
        );
        try {
          await app.init();
          const database = app.get(DatabaseService);
          const creates = vi.spyOn(SimulatedGateway.prototype, 'create');
          await database.db.execute(
            sql`update publications set scheduled_at=now()-case when id=${late.id} then interval '14 minutes' else interval '16 minutes' end where status='scheduled'`,
          );
          const worker = await createWorkerApplication(
            loadConfig({
              NODE_ENV: 'test',
              DATABASE_URL: url,
              LOG_LEVEL: 'silent',
              WORKER_INTERVAL_MS: '150',
            }),
          );
          try {
            await expect
              .poll(
                async () =>
                  (
                    await database.db.execute(
                      sql`select id from pgboss.job where name=${queue} and state='completed' and id in (${sql.join(
                        jobs.map((id) => sql`${id}`),
                        sql`, `,
                      )})`,
                    )
                  ).rows.length,
                { timeout: 10000 },
              )
              .toBe(3);
            expect(creates).not.toHaveBeenCalled();
            expect(
              (
                await database.db.execute(
                  sql`select id from publication_attempts`,
                )
              ).rows,
            ).toEqual([]);
            const result = await app.inject({
              method: 'POST',
              url: '/v1/publications/' + lost.id + '/resolve',
              headers: {
                authorization: 'Bearer ' + owner.test.secret,
                'idempotency-key': randomUUID(),
              },
              payload: {
                outcome: 'published',
                externalId: evidence!.external_id,
                reason: 'Comprobante posterior a la copia',
              },
            });
            expect(result.statusCode).toBe(200);
            const released = operate(
              local,
              {
                operation: 'releaseRestore',
                environment,
                id,
                reviewId: randomUUID(),
              },
              url,
            );
            expect(released.status, released.stderr).toBe(0);
            await expect
              .poll(
                async () =>
                  (
                    await database.db.execute(
                      sql`select status from publications order by network`,
                    )
                  ).rows.map((r) => r.status),
                { timeout: 20000 },
              )
              .toEqual(['published', 'missed', 'published']);
            expect(creates).toHaveBeenCalledTimes(1);
            const states = await database.db.execute(
              sql`select status,late,external_id from publications order by network`,
            );
            expect(states.rows).toMatchObject([
              { status: 'published', external_id: evidence!.external_id },
              { status: 'missed' },
              { status: 'published', late: true },
            ]);
            const attempts = await database.db.execute(
              sql`select publication_id from publication_attempts`,
            );
            expect(attempts.rows).toEqual([{ publication_id: late.id }]);
          } finally {
            await worker.close();
            creates.mockRestore();
          }
        } finally {
          await app.close();
        }
      });
    } finally {
      await local.close();
    }
  },
  60000,
);
it('una clave test sigue en el simulador con API y worker en modo production', async () => {
  const local = await pilot();
  const config = {
    DATABASE_URL: local.url,
    API_KEY_PEPPER: local.pepper,
    LOG_LEVEL: 'silent',
    WORKER_INTERVAL_MS: '150',
  };
  const production = loadConfig({ ...config, NODE_ENV: 'production' });
  const app = await createApiApplication(production);
  let worker: Awaited<ReturnType<typeof createWorkerApplication>> | undefined;
  const log = vi.spyOn(AppLogger.prototype, 'reliability');
  try {
    const migration = spawnSync(
      process.execPath,
      ['dist/entrypoints/migrate.js'],
      {
        env: { NODE_ENV: 'production', DATABASE_URL: local.url },
        encoding: 'utf8',
      },
    );
    expect(migration.status, migration.stderr).toBe(0);
    log.mockClear();
    const { brandId, key } = await fixture(local);
    await app.init();
    const r = await app.inject({
      url: '/v1/publish',
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key.secret,
        'idempotency-key': randomUUID(),
      },
      payload: {
        brandId,
        content: { text: 'Solo simulador' },
        targets: [{ network: 'bluesky' }],
      },
    });
    expect(r.statusCode).toBe(202);
    const { id } = r.json<{ publications: { id: string }[] }>()
      .publications[0]!;
    worker = await createWorkerApplication(production);
    await expect
      .poll(
        async () =>
          (
            await local.database.db.execute(
              sql`select status,environment,external_id from publications where id=${id}`,
            )
          ).rows[0],
        { timeout: 5000 },
      )
      .toEqual({
        status: 'published',
        environment: 'test',
        external_id: expect.stringMatching(/^sim-/),
      });
    expect(
      (
        await local.database.db.execute(
          sql`select environment from publication_attempts`,
        )
      ).rows,
    ).toEqual([{ environment: 'test' }]);
    expect(log.mock.calls.map(([r]) => r.environment).sort()).toEqual([
      'live',
      'test',
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('Solo simulador');
  } finally {
    await worker?.close();
    await app.close();
    log.mockRestore();
    await local.close();
  }
});

it('cada adelanto y omisión requiere su propio acuse sin perder el histórico', async () => {
  const local = await pilot();
  try {
    const { send, engine } = await fixture(local);
    const db = local.database.db;
    const at = new Date(Date.now() + 120000).toISOString();
    const missed = await send('x', at);
    await db.execute(
      sql`update publications set scheduled_at=now()-interval '16 minutes' where id=${missed.id}`,
    );
    await engine.expire(missed);
    async function early() {
      const p = await send('bluesky');
      await engine.run(p);
      await db.execute(
        sql`update publication_attempts set scheduled_for=dispatch_started_at+interval '1 second' where publication_id=${p.id}`,
      );
    }
    await early();
    const list = () =>
      JSON.parse(
        operate(local, { operation: 'listIncidents', environment: 'test' })
          .stdout,
      ) as { incidentId: string; kind: string }[];
    const incidents = list();
    expect(incidents.map((i) => i.kind).sort()).toEqual([
      'early_dispatch',
      'missed',
    ]);
    for (const { incidentId, kind } of incidents) {
      const ack = {
        operation: 'acknowledgeIncident',
        environment: 'test',
        kind,
        incidentId,
      };
      expect(operate(local, { ...ack, environment: 'live' }).status).toBe(1);
      const first = operate(local, ack);
      expect(first.status).toBe(0);
      expect(operate(local, ack).stdout).toBe(first.stdout);
    }
    expect(list()).toEqual([]);
    expect(report(local)).toMatchObject({
      alerts: [],
      total: { missed: 1, early: 1 },
    });
    await early();
    expect(report(local)).toMatchObject({
      alerts: ['early_dispatch'],
      total: { early: 2 },
    });
    expect(list()).toHaveLength(1);
  } finally {
    await local.close();
  }
}, 30000);
it('aísla reintentos y programadas hasta el instante exacto de parada', async () => {
  const local = await pilot();
  try {
    const { send, engine } = await fixture(local);
    const retry = await send('bluesky');
    const claim = (await engine.claim(retry))!;
    await engine.dispatch(claim);
    await engine.save(claim.attempt, {
      kind: 'failed',
      code: 'rejected_before_creation',
      safeToRetry: true,
    });
    const at = new Date(Date.now() + 120000).toISOString();
    const before = await send('x', at),
      exact = await send('linkedin', at),
      later = await send('bluesky', at);
    const cutoff = Date.now() - 1000;
    const db = local.database.db;
    for (const [p, offset] of [
      [before, -1],
      [exact, 0],
      [later, 1],
    ] as const) {
      await db.execute(
        sql`update publications set scheduled_at=${new Date(cutoff + offset).toISOString()}::timestamptz where id=${p.id}`,
      );
    }
    expect(
      (
        await db.execute(
          sql`select status from publications where id=${retry.id}`,
        )
      ).rows,
    ).toEqual([{ status: 'retry_scheduled' }]);
    const r = operate(local, {
      operation: 'prepareRestore',
      environment: 'test',
      id: randomUUID(),
      recoveryPoint: new Date(cutoff - 5000).toISOString(),
      stoppedAt: new Date(cutoff).toISOString(),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ quarantined: 3 });
    const { rows } = await db.execute(sql`select id,status from publications`);
    expect(Object.fromEntries(rows.map((p) => [p.id, p.status]))).toEqual({
      [retry.id]: 'unknown',
      [before.id]: 'unknown',
      [exact.id]: 'unknown',
      [later.id]: 'scheduled',
    });
  } finally {
    await local.close();
  }
});

it.skipIf(process.env.P8_RESTORE !== '1')(
  'reaplica el borrado posterior a la copia con el operador antes de liberar la restauración',
  async () => {
    const local = await pilot();
    try {
      const { owner } = await fixture(local);
      const target = { scope: 'workspace', id: owner.workspaceId };
      const reference = randomUUID();
      function erase(url: string) {
        const preview = operate(
          local,
          { ...target, operation: 'planErasure' },
          url,
        );
        expect(preview.status, preview.stderr).toBe(0);
        const { confirmation } = JSON.parse(preview.stdout);
        const result = operate(
          local,
          { ...target, operation: 'erase', confirmation, reference },
          url,
        );
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toMatchObject({
          status: 'completed',
          externalPublicationsKept: true,
        });
      }
      const recoveryPoint = new Date().toISOString();
      await restoreCopy(local, async (url) => {
        erase(local.url);
        const session = { id: randomUUID(), environment: 'test' };
        const prepared = operate(
          local,
          {
            operation: 'prepareRestore',
            ...session,
            recoveryPoint,
            stoppedAt: new Date().toISOString(),
          },
          url,
        );
        expect(prepared.status, prepared.stderr).toBe(0);
        erase(url);
        const released = operate(
          local,
          { operation: 'releaseRestore', ...session, reviewId: randomUUID() },
          url,
        );
        expect(released.status, released.stderr).toBe(0);
        const copy = new Pool({ connectionString: url, max: 1 });
        try {
          const row = await copy.query(
            'select status,reference from erasures where resource_id=$1',
            [owner.workspaceId],
          );
          expect(row.rows).toEqual([{ status: 'completed', reference }]);
          expect(
            (
              await copy.query(
                'select id from api_keys where revoked_at is null',
              )
            ).rowCount,
          ).toBe(0);
        } finally {
          await copy.end();
        }
      });
    } finally {
      await local.close();
    }
  },
  60000,
);
