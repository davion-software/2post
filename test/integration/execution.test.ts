import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import {
  Execution,
  directoryClock,
  SimulatedGateway,
  createWorkerApplication,
  loadConfig,
} from '../helpers/compiled.js';
import { sourcePhoto } from '../helpers/photo.js';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(async () => {
  await local?.close();
});
type Item = {
  id: string;
  workspaceId: string;
  environment: 'test';
  version: number;
  accountId: string;
  status: string;
  network: string;
};
const run = (query: ReturnType<typeof sql>) => local.database.db.execute(query);
function engine(perMinute = 1000) {
  const gateway = new SimulatedGateway();
  const create = vi.spyOn(gateway, 'create'),
    poll = vi.spyOn(gateway, 'poll');
  const worker = new Execution(local.database, gateway, {
    grace: 900,
    late: 60,
    perMinute,
  });
  return { worker, create, poll, gateway };
}
async function demo() {
  const owner = await local.bootstrap('Davion', randomUUID() + '@example.test');
  const d = await local.provisionInput({
    operation: 'invite',
    workspaceId: owner.workspaceId,
    reference: randomUUID(),
  });
  if (!('key' in d)) throw Error('invitation');
  const request = (
    path: string,
    body?: object,
    key = d.key.secret,
    intent = randomUUID(),
  ) =>
    local.app.inject({
      method: body ? 'POST' : 'GET',
      url: '/v1/' + path,
      headers: { authorization: 'Bearer ' + key, 'idempotency-key': intent },
      payload: body,
    });
  const send = async (networks = ['bluesky'], extra: object = {}) => {
    const r = await request('publish', {
      brandId: d.brandId,
      content: { text: 'Mamiro' },
      targets: networks.map((network) => ({ network })),
      ...extra,
    });
    expect(r.statusCode, r.body).toBe(202);
    return r.json<{ publications: Item[] }>().publications;
  };
  const detail = async (id: string) =>
    (await request('publications/' + id)).json<Item>();
  const behavior = async (value: string, network = 'bluesky') =>
    run(
      sql`update social_accounts set behavior=${value},updated_at=now(),version=version+1 where brand_id=${d.brandId} and network=${network}`,
    );
  return {
    request,
    send,
    detail,
    behavior,
    brandId: d.brandId,
    workspaceId: owner.workspaceId,
    key: d.key.secret,
    admin: owner.test.secret,
  };
}
async function expire(id: string) {
  await run(
    sql`update publication_attempts set lease_until=now()-interval '1 second',updated_at=now(),version=version+1 where publication_id=${id} and finished_at is null`,
  );
}
async function overdue(id: string, minutes: number) {
  await run(
    sql`update publications set scheduled_at=now()-${minutes}*interval '1 minute' where id=${id}`,
  );
}
async function duringClaim<T>(job: Item, action: (pid: number) => Promise<T>) {
  const { worker, create } = engine();
  let running: Promise<PromiseSettledResult<unknown>[]> | undefined;
  try {
    const result = await local.database.db.transaction(async (tx) => {
      await tx.execute(sql`lock table publication_attempts in share mode`);
      running = Promise.allSettled([worker.run(job)]);
      const pid = await vi.waitFor(async () => {
        const { rows } = await tx.execute<{ pid: number }>(sql`
          select pid from pg_locks
          where relation='publication_attempts'::regclass and not granted
            and mode='RowExclusiveLock' and pg_backend_pid()=any(pg_blocking_pids(pid))`);
        expect(rows).toHaveLength(1);
        return rows[0]!.pid;
      });
      return action(pid);
    });
    return { result, worker, create };
  } finally {
    await running?.then(([outcome]) => {
      if (outcome?.status === 'rejected') throw outcome.reason;
    });
  }
}

it('acepta un segundo envío a la misma cuenta mientras el worker reclama el primero', async () => {
  const d = await demo();
  const [first] = await d.send();
  const {
    result: [second],
    worker,
    create,
  } = await duringClaim(first!, () => d.send());
  await worker.run(second!);
  expect((await d.detail(first!.id)).status).toBe('published');
  expect((await d.detail(second!.id)).status).toBe('published');
  expect(create).toHaveBeenCalledTimes(2);
});

it('la cancelación espera la reclamación en curso sin impedir que se registre el intento', async () => {
  const d = await demo();
  const [first] = await d.send();
  const { result, create } = await duringClaim(first!, async (pid) => {
    const cancellation = Promise.resolve(
      d.request('publications/' + first!.id + '/cancel', {}),
    );
    await vi.waitFor(async () => {
      const { rows } = await run(sql`select 1 from pg_stat_activity
        where datname=current_database() and ${pid}=any(pg_blocking_pids(pid))`);
      expect(rows).toHaveLength(1);
    });
    return { cancellation };
  });
  expect((await result.cancellation).statusCode).toBe(409);
  expect((await d.detail(first!.id)).status).toBe('published');
  expect(create).toHaveBeenCalledTimes(1);
});

it('recupera la salida de P2 tras un reinicio, procesa con pg-boss y conserva el historial', async () => {
  const d = await demo();
  const [a, b] = await d.send(['x', 'bluesky']);
  const burst = [a!, b!];
  for (let i = 0; i < 5; i++) burst.push(...(await d.send()));
  await run(sql`delete from outbox where publication_id=${a!.id}`);
  const app = await createWorkerApplication(
    loadConfig({
      DATABASE_URL: local.url,
      NODE_ENV: 'test',
      WORKER_INTERVAL_MS: '150',
      LOG_LEVEL: 'silent',
    }),
  );
  try {
    await expect
      .poll(
        async () => {
          const { rows } =
            await run(sql`select count(*)::int as total from publications
        where brand_id=${d.brandId} and status='published'`);
          return rows[0]!.total;
        },
        { timeout: 8000 },
      )
      .toBe(burst.length);
    for (const p of burst) {
      expect(await d.detail(p.id)).toMatchObject({
        attempts: [{ outcome: 'published' }],
      });
    }
  } finally {
    await app.close();
  }
}, 20000);
it('atiende a otro espacio aunque una sola cuenta ocupe más de dos lotes de la cola', async () => {
  const busy = await demo();
  const other = await demo();
  for (let i = 0; i < 20; i++) await busy.send();
  const [first] = await other.send();
  const [second] = await other.send();
  const app = await createWorkerApplication(
    loadConfig({
      DATABASE_URL: local.url,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    }),
  );
  try {
    await expect
      .poll(
        async () => {
          const { rows } =
            await run(sql`select count(*)::int as total from publications
        where brand_id=${other.brandId} and status='published'`);
          return rows[0]!.total;
        },
        { timeout: 4500 },
      )
      .toBe(2);
    for (const p of [first!, second!]) {
      expect(await other.detail(p.id)).toMatchObject({
        attempts: [{ outcome: 'published' }],
      });
    }
  } finally {
    await app.close();
  }
});

it('cierra un snapshot de otra cuenta sin enviar ni retener la reserva', async () => {
  const d = await demo();
  await enable(d.workspaceId);
  const [p] = await d.send();
  const { worker, create } = engine();
  await run(sql`update publications set snapshot=jsonb_set(snapshot,'{accountId}',to_jsonb(gen_random_uuid())),
    updated_at=now(), version=version+1 where id=${p!.id}`);
  await worker.run({ ...p!, version: p!.version + 1 });
  expect(create).not.toHaveBeenCalled();
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'failed',
    errorCode: 'invalid_snapshot',
    attempts: [],
  });
  expect(await ledger(p!.id)).toMatchObject([
    { kind: 'reserve', units: 1 },
    { kind: 'release', units: -1 },
  ]);
});

it('un claim por cuenta, un dispatch por token y ninguna repetición tras perder la respuesta', async () => {
  const d = await demo();
  const { worker, create, gateway } = engine();
  const [p] = await d.send();
  const [other] = await d.send();
  const claims = await Promise.all([worker.claim(p!), worker.claim(p!)]);
  const c = claims.find(Boolean)!;
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(await worker.claim(other!)).toBeUndefined();
  expect(
    (await d.request('publications/' + p!.id + '/cancel', {})).json(),
  ).toMatchObject({ error: { code: 'publication_in_progress' } });
  expect(await Promise.all([worker.dispatch(c), worker.dispatch(c)])).toEqual(
    expect.arrayContaining([true, false]),
  );
  const success = await gateway.create(c.input, new AbortController().signal);
  await expire(p!.id);
  await worker.recover(p!.id);
  await worker.run(p!);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'unknown',
    attempts: [{ outcome: 'unknown' }],
  });
  await worker.save(c.attempt, success);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'published',
    attempts: [{ outcome: 'unknown' }],
    resolution: { by: 'provider' },
  });
  expect(create).toHaveBeenCalledTimes(1);
});
it('recupera preparación abandonada y rechaza el permiso antiguo', async () => {
  const d = await demo();
  const { worker, create } = engine();
  const [p] = await d.send();
  const claim = (await worker.claim(p!))!;
  await expire(p!.id);
  expect(await worker.dispatch(claim)).toBe(false);
  await worker.recover(p!.id);
  await worker.run(await d.detail(p!.id));
  expect(await worker.dispatch(claim)).toBe(false);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'published',
    attempts: [{ outcome: 'abandoned' }, { outcome: 'published' }],
  });
  expect(create).toHaveBeenCalledTimes(1);
});
it('sigue una referencia remota sin volver a crear', async () => {
  const d = await demo();
  const { worker, create, poll } = engine();
  await d.behavior('processing');
  const [p] = await d.send();
  await worker.run(p!);
  expect(await d.detail(p!.id)).toMatchObject({
    executionPhase: 'provider_processing',
  });
  await expire(p!.id);
  await Promise.all([worker.recover(p!.id), worker.recover(p!.id)]);
  expect(await d.detail(p!.id)).toMatchObject({ status: 'published' });
  expect(create).toHaveBeenCalledTimes(1);
  expect(poll).toHaveBeenCalledTimes(1);
});
it('respeta las fechas, omite tras 20 minutos y acepta retry manual sin riesgo', async () => {
  const d = await demo();
  const { worker, create } = engine();
  const [a, b, c] = await d.send(['x', 'bluesky', 'linkedin'], {
    scheduledAt: new Date(Date.now() + 120000).toISOString(),
  });
  await worker.run(a!);
  expect(create).not.toHaveBeenCalled();
  await overdue(a!.id, 10);
  await overdue(b!.id, 20);
  await overdue(c!.id, 20);
  await worker.run(a!);
  await worker.run(b!);
  await worker.expire(c!);
  expect(await d.detail(a!.id)).toMatchObject({
    status: 'published',
    late: true,
    lateBySeconds: expect.any(Number),
  });
  for (const p of [b!, c!])
    expect(await d.detail(p.id)).toMatchObject({
      status: 'missed',
      late: false,
      lateBySeconds: 0,
      errorAttribution: 'platform',
      attempts: [],
      events: expect.arrayContaining([
        expect.objectContaining({
          eventType: 'publication.missed',
          details: expect.objectContaining({
            attribution: 'platform',
            delaySeconds: expect.any(Number),
          }),
        }),
      ]),
    });
  expect(create).toHaveBeenCalledTimes(1);
  const result = await d.request('publications/' + b!.id + '/retry', {});
  expect(result.json()).toMatchObject({
    status: 'queued',
    submissionGeneration: 2,
    duplicateRiskAcknowledged: false,
  });
  await worker.run(result.json<Item>());
  expect(create).toHaveBeenCalledTimes(2);
});
it('un rechazo seguro habilita un único reintento a su vencimiento', async () => {
  const d = await demo();
  const { worker, create } = engine();
  await d.behavior('fail_retryable_then_success');
  const [p] = await d.send();
  await worker.run(p!);
  const retry = await d.detail(p!.id);
  expect(retry).toMatchObject({
    status: 'retry_scheduled',
    nextAttemptAt: expect.any(String),
  });
  await worker.run(retry);
  expect(create).toHaveBeenCalledTimes(1);
  await run(
    sql`update publications set next_attempt_at=now() where id=${p!.id}`,
  );
  await Promise.all([worker.run(retry), worker.run(retry)]);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'published',
    submissionGeneration: 1,
    attempts: [{ outcome: 'failed' }, { outcome: 'published' }],
  });
  expect(create).toHaveBeenCalledTimes(2);
});
it('exige evidencia y conserva el resultado terminal al resolver y reintentar', async () => {
  const d = await demo();
  const { worker, create } = engine();
  await d.behavior('timeout_unknown');
  const [p] = await d.send();
  await worker.run(p!);
  const path = 'publications/' + p!.id;
  const body = {
    outcome: 'not_published',
    reason: 'Rechazo acreditado',
    evidence: 'provider-rejection-1',
  };
  expect((await d.request(path + '/retry', {}, d.admin)).statusCode).toBe(409);
  expect((await d.request(path + '/resolve', body)).statusCode).toBe(403);
  expect(
    (
      await d.request(
        path + '/resolve',
        { ...body, evidence: undefined },
        d.admin,
      )
    ).statusCode,
  ).toBe(422);
  const key = randomUUID();
  for (let i = 0; i < 2; i++)
    expect(
      (await d.request(path + '/resolve', body, d.admin, key)).json(),
    ).toMatchObject({ status: 'failed', errorCode: 'resolved_not_published' });
  const retry = await d.request(path + '/retry', {});
  await worker.run(retry.json<Item>());
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'published',
    attempts: [
      { generation: 1, outcome: 'unknown' },
      { generation: 2, outcome: 'published' },
    ],
  });
  expect(create).toHaveBeenCalledTimes(2);
});

async function enable(workspaceId: string, units = 2, slots = 2) {
  await run(sql`insert into simulation_limits(workspace_id,environment,units,x_limit,bonus_micros,purchased_micros,expires_at)
 values(${workspaceId},'test',${units},${slots},10000,500000,now()+interval '1 month')`);
}
async function ledger(id: string) {
  return (
    await run(
      sql`select kind,units,x_slots,bonus_micros::int bonus,purchased_micros::int paid,cycle_id from simulation_ledger where publication_id=${id} order by created_at,kind`,
    )
  ).rows;
}
it('preserva la reserva de X por generación y registra el riesgo y la evidencia tardía sin cambiar la nueva', async () => {
  const d = await demo();
  const { worker, create, gateway } = engine();
  await enable(d.workspaceId);
  await d.behavior('timeout_unknown', 'x');
  const [p] = await d.send(['x']);
  const claim = (await worker.claim(p!))!;
  expect(await worker.dispatch(claim)).toBe(true);
  const result = await gateway.create(
    claim.input,
    new AbortController().signal,
  );
  await worker.save(claim.attempt, result);
  expect(await ledger(p!.id)).toMatchObject([
    { kind: 'reserve', units: 0, bonus: 10000, paid: 10000 },
    { kind: 'dispatch' },
  ]);
  const path = 'publications/' + p!.id + '/retry';
  const ack = { acknowledgeDuplicateRisk: true, reason: 'Riesgo comprobado' };
  expect((await d.request(path, ack)).statusCode).toBe(403);
  const retry = await d.request(path, ack, d.admin);
  expect(retry.json()).toMatchObject({
    duplicateRiskAcknowledged: true,
    submissionGeneration: 2,
  });
  await worker.save(claim.attempt, { kind: 'published', externalId: 'first' });
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'queued',
    submissionGeneration: 2,
    externalId: null,
  });
  await worker.run(retry.json<Item>());
  expect(create).toHaveBeenCalledTimes(2);
  const entries = await ledger(p!.id);
  expect(entries.filter((r) => r.kind === 'capture')).toHaveLength(2);
  expect(entries.every((r) => r.units === 0)).toBe(true);
});
it('libera la cuota de X al perder la foto tras un rechazo sin devolver el coste del despacho', async () => {
  const d = await demo();
  const { worker, create } = engine();
  await enable(d.workspaceId, 0, 1);
  await d.behavior('fail_retryable_then_success', 'x');
  const upload = await local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + d.brandId,
    headers: { authorization: 'Bearer ' + d.key, 'content-type': 'image/jpeg' },
    payload: await sourcePhoto(),
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const { mediaId } = upload.json<{ mediaId: string }>();
  const [p] = await d.send(['x'], {
    content: { text: 'Foto', media: [{ mediaId }] },
  });
  await worker.run(p!);
  const retry = await d.detail(p!.id);
  expect(retry.status).toBe('retry_scheduled');
  await run(
    sql`update media_assets set status='deleted',payload=null,version=version+1,updated_at=now() where id=${mediaId}`,
  );
  await run(
    sql`update publications set next_attempt_at=now() where id=${p!.id}`,
  );
  await worker.run(retry);
  await worker.run(retry);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'failed',
    errorCode: 'media_not_found',
  });
  expect(create).toHaveBeenCalledTimes(1);
  const totals =
    await run(sql`select sum(units)::int units,sum(x_slots)::int slots,
      sum(purchased_micros+bonus_micros)::int customer,sum(provider_micros)::int provider
      from simulation_ledger where publication_id=${p!.id}`);
  expect(totals.rows[0]).toEqual({
    units: 0,
    slots: 0,
    customer: 0,
    provider: 20000,
  });
  await d.send(['x']);
});
it('reserva la última unidad concurrente, mantiene unknown entre ciclos y libera en el ciclo original', async () => {
  const d = await demo();
  const { worker } = engine();
  await enable(d.workspaceId, 1);
  await d.behavior('timeout_unknown');
  const payload = {
    brandId: d.brandId,
    content: { text: 'Prueba' },
    targets: [{ network: 'bluesky' }],
  };
  const responses = await Promise.all([
    d.request('publish', payload),
    d.request('publish', payload),
  ]);
  expect(responses.map((r) => r.statusCode).sort((a, b) => a - b)).toEqual([
    202, 409,
  ]);
  const p = responses
    .find((r) => r.statusCode === 202)!
    .json<{ publications: Item[] }>().publications[0]!;
  await worker.run(p);
  expect((await ledger(p.id)).map((r) => r.kind)).toEqual([
    'reserve',
    'dispatch',
  ]);
  await run(
    sql`update simulation_limits set cycle_id=gen_random_uuid(),version=version+1,updated_at=now() where workspace_id=${d.workspaceId}`,
  );
  await d.send(['linkedin']);
  const resolution = await d.request(
    'publications/' + p.id + '/resolve',
    { reason: 'Confirmado', outcome: 'not_published', evidence: 'reject-2' },
    d.admin,
  );
  expect(resolution.statusCode).toBe(200);
  const entries = await ledger(p.id);
  expect(entries.at(-1)).toMatchObject({
    kind: 'release',
    units: -1,
    cycle_id: entries[0]!.cycle_id,
  });
  expect((await d.request('publish', payload)).statusCode).toBe(409);
});
it('la validación y los lotes rechazados no tienen efectos, con presupuesto global y cuota por espacio', async () => {
  const d = await demo();
  await enable(d.workspaceId, 2, 0);
  const payload = {
    brandId: d.brandId,
    content: { text: 'https://example.com' },
    targets: [{ network: 'linkedin' }, { network: 'x' }],
  };
  const validate = await d.request('publish/validate', payload);
  expect(validate.json()).toMatchObject({
    simulatedXTotalMicros: 250000,
    xTotalMicros: 0,
    includedUnitsTotal: 0,
  });
  expect((await d.request('publish', payload)).json()).toMatchObject({
    error: { code: 'network_quota_exceeded' },
  });
  await run(
    sql`update simulation_limits set x_limit=1,updated_at=now(),version=version+1 where workspace_id=${d.workspaceId}`,
  );
  await run(
    sql`insert into simulation_provider_budget(app,funded_micros,ceiling_micros) values('test:x',20000,90000000)`,
  );
  try {
    expect((await d.request('publish', payload)).json()).toMatchObject({
      error: { code: 'provider_budget_exhausted' },
    });
    const result = await run(
      sql`select (select count(*)::int from posts where brand_id=${d.brandId}) posts,(select count(*)::int from outbox where brand_id=${d.brandId}) jobs,(select count(*)::int from simulation_ledger where workspace_id=${d.workspaceId}) entries`,
    );
    expect(result.rows[0]).toEqual({ posts: 0, jobs: 0, entries: 0 });
  } finally {
    await run(sql`delete from simulation_provider_budget where app='test:x'`);
  }
});
it('una reserva cubre ambos intentos y un rechazo definitivo devuelve la segunda unidad', async () => {
  const d = await demo();
  const { worker } = engine();
  await enable(d.workspaceId);
  await d.behavior('fail_permanent', 'linkedin');
  await d.behavior('fail_retryable_then_success');
  const [a, b] = await d.send(['bluesky', 'linkedin']);
  await worker.run(a!);
  await worker.run(b!);
  await run(
    sql`update publications set next_attempt_at=now() where id=${a!.id}`,
  );
  await worker.run(await d.detail(a!.id));
  expect((await ledger(a!.id)).map((r) => r.kind)).toEqual([
    'reserve',
    'dispatch',
    'dispatch',
    'capture',
  ]);
  expect((await ledger(b!.id)).map((r) => r.kind)).toEqual([
    'reserve',
    'dispatch',
    'release',
  ]);
});
it('permite reintentar una cuenta aunque otra del mismo post ya esté publicada', async () => {
  const d = await demo();
  const { worker } = engine();
  await d.behavior('fail_permanent', 'linkedin');
  const [a, b] = await d.send(['bluesky', 'linkedin']);
  await worker.run(a!);
  await worker.run(b!);
  expect((await d.detail(a!.id)).status).toBe('published');
  expect((await d.detail(b!.id)).status).toBe('failed');
  const retry = await d.request('publications/' + b!.id + '/retry', {});
  expect(retry.statusCode, retry.body).toBe(200);
  expect(retry.json()).toMatchObject({ id: b!.id, status: 'queued' });
});
it('retiene una sola unidad entre generaciones inciertas y una cancelación posterior', async () => {
  const d = await demo();
  const { worker } = engine();
  await enable(d.workspaceId, 1);
  await d.behavior('timeout_unknown');
  const [a] = await d.send();
  await worker.run(a!);
  const path = 'publications/' + a!.id;
  const retry = await d.request(
    path + '/retry',
    { acknowledgeDuplicateRisk: true, reason: 'Revisada' },
    d.admin,
  );
  expect(retry.statusCode).toBe(200);
  expect((await d.request(path + '/cancel', {})).statusCode).toBe(200);
  expect((await ledger(a!.id)).map((r) => r.kind)).toEqual([
    'reserve',
    'dispatch',
  ]);
});
it('al pausar un espacio se pueden cancelar sus reservas y se bloquean nuevos envíos', async () => {
  const d = await demo();
  await enable(d.workspaceId);
  const [p] = await d.send(['x']);
  await run(
    sql`update simulation_limits set paused=true,updated_at=now(),version=version+1 where workspace_id=${d.workspaceId}`,
  );
  expect(
    (await d.request('publications/' + p!.id + '/cancel', {})).json(),
  ).toMatchObject({ status: 'cancelled' });
  expect(await ledger(p!.id)).toMatchObject([
    { kind: 'reserve' },
    { kind: 'release', bonus: -10000, paid: -10000, x_slots: -1 },
  ]);
  const result = await d.request('publish', {
    brandId: d.brandId,
    content: { text: 'Otra' },
    targets: [{ network: 'x' }],
  });
  expect(result.json()).toMatchObject({
    error: { code: 'subscription_inactive' },
  });
});
async function accounts(
  d: Awaited<ReturnType<typeof demo>>,
  network: string,
  count: number,
) {
  const result =
    await run(sql`insert into social_accounts(workspace_id,environment,brand_id,network,name,behavior,is_default)
 select ${d.workspaceId},'test',${d.brandId},${network},'demo-'||i,'success',false from generate_series(1,${count}::int) i returning id`);
  return result.rows.map((r) => ({ accountId: String(r.id) }));
}
it('simula 48 envíos de Davion y 8 de Personal sin cruzar cupos ni saldo con enlaces', async () => {
  for (const n of [6, 1]) {
    const d = await demo();
    await enable(d.workspaceId, 0, 8 * n);
    await run(
      sql`update simulation_limits set purchased_micros=10000000,updated_at=now(),version=version+1 where workspace_id=${d.workspaceId}`,
    );
    const targets = await accounts(d, 'x', n);
    for (let i = 0; i < 8; i++)
      await d.send([], {
        targets,
        content: { text: i % 4 === 0 ? 'https://example.com' : 'Lanzamiento' },
      });
    const { rows } = await run(
      sql`select sum(units)::int units,sum(x_slots)::int slots,sum(purchased_micros+bonus_micros)::int total from simulation_ledger where workspace_id=${d.workspaceId}`,
    );
    expect(rows[0]).toEqual({ units: 0, slots: n * 8, total: n * 620000 });
    const blocked = await d.request('publish', {
      brandId: d.brandId,
      content: { text: 'Agotado' },
      targets: [targets[0]],
    });
    expect(blocked.json()).toMatchObject({
      error: { code: 'network_quota_exceeded' },
    });
  }
}, 15000);
it('procesa 200 cuentas diferentes con jobs duplicados sin adelantar la última', async () => {
  const d = await demo();
  const { worker, create } = engine();
  const list = await accounts(d, 'linkedin', 200);
  const jobs: Item[] = [];
  for (let i = 0; i < 200; i += 10)
    jobs.push(...(await d.send([], { targets: list.slice(i, i + 10) })));
  const [future] = await d.send(['x'], {
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
  });
  await Promise.all([...jobs, ...jobs, future!].map((p) => worker.run(p)));
  expect(create).toHaveBeenCalledTimes(200);
  expect(
    new Set(create.mock.calls.map(([input]) => input.accountId)).size,
  ).toBe(200);
  expect((await d.detail(future!.id)).status).toBe('scheduled');
}, 30000);
it('el worker y los cambios concurrentes tienen un solo ganador y una señal obsoleta no ejecuta la revisión nueva', async () => {
  const d = await demo();
  const { worker, create } = engine();
  const [a, b] = await d.send(['x', 'linkedin']);
  const later = new Date(Date.now() + 3600000).toISOString();
  const patch = (p: Item) =>
    local.app.inject({
      method: 'PATCH',
      url: '/v1/publications/' + p.id,
      headers: {
        authorization: 'Bearer ' + d.key,
        'if-match': '"1"',
        'idempotency-key': randomUUID(),
      },
      payload: { scheduledAt: later },
    });
  const [changed, claimed] = await Promise.all([patch(a!), worker.claim(a!)]);
  expect([200, 409]).toContain(changed.statusCode);
  expect(!!claimed).toBe(changed.statusCode === 409);
  await worker.run(a!);
  if (changed.statusCode === 200)
    expect(await d.detail(a!.id)).toMatchObject({
      status: 'scheduled',
      scheduledAt: later,
      attempts: [],
    });
  const [cancelled, other] = await Promise.all([
    d.request('publications/' + b!.id + '/cancel', {}),
    worker.claim(b!),
  ]);
  expect([200, 409]).toContain(cancelled.statusCode);
  expect(!!other).toBe(cancelled.statusCode === 409);
  await worker.run(b!);
  const [c] = await d.send(['bluesky']);
  expect((await patch(c!)).statusCode).toBe(200);
  await overdue(c!.id, 1);
  await worker.run(c!);
  expect(create).not.toHaveBeenCalled();
  await worker.run(await d.detail(c!.id));
  expect(create).toHaveBeenCalledTimes(1);
});
it('un rechazo por reconexión desactiva la cuenta para los siguientes envíos', async () => {
  const d = await demo();
  const { worker, create } = engine();
  await d.behavior('reconnect_required');
  const [a] = await d.send();
  await worker.run(a!);
  expect(
    (await d.request('publications/' + a!.id + '/retry', {})).json(),
  ).toMatchObject({ error: { code: 'account_not_active' } });
  expect((await d.request('accounts/' + a!.accountId)).json()).toMatchObject({
    status: 'reconnect_required',
  });
  expect(create).toHaveBeenCalledTimes(1);
});
it('aplaza por límite del proveedor, mantiene el destino cancelable y no llama al simulador', async () => {
  const d = await demo();
  const { worker, create } = engine(1);
  const [p] = await d.send();
  await run(sql`insert into rate_limit_buckets(bucket,window_start,used) values('test:provider:bluesky',now()+interval '1 minute',1)
 on conflict(bucket) do update set window_start=excluded.window_start,used=1,updated_at=now(),version=rate_limit_buckets.version+1`);
  await worker.run(p!);
  expect(await d.detail(p!.id)).toMatchObject({
    status: 'queued',
    nextAttemptAt: expect.any(String),
    attempts: [],
  });
  expect(
    (await d.request('publications/' + p!.id + '/cancel', {})).statusCode,
  ).toBe(200);
  await worker.run(p!);
  expect(create).not.toHaveBeenCalled();
});
it('limita por espacio con Retry-After y mantiene aisladas las demás credenciales', async () => {
  const d = await demo();
  await run(
    sql`insert into rate_limit_buckets(bucket,window_start,used) values(${'test:workspace:' + d.workspaceId},now()+interval '1 minute',300)`,
  );
  const r = await d.request('publications');
  expect(r.statusCode).toBe(429);
  expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
  expect(r.headers['ratelimit-remaining']).toBe('0');
  const other = await demo();
  expect((await other.request('publications')).statusCode).toBe(200);
});
it('si llega evidencia después de liberar el saldo, registra un ajuste único y conserva la nueva reserva', async () => {
  const d = await demo();
  await enable(d.workspaceId);
  const { worker } = engine();
  const [p] = await d.send();
  const c = (await worker.claim(p!))!;
  await worker.dispatch(c);
  await worker.save(c.attempt, { kind: 'unknown' });
  const path = 'publications/' + p!.id;
  await d.request(
    path + '/resolve',
    { outcome: 'not_published', reason: 'Informe previo', evidence: 'ref-1' },
    d.admin,
  );
  expect((await d.request(path + '/retry', {})).statusCode).toBe(200);
  for (let i = 0; i < 2; i++)
    await worker.save(c.attempt, { kind: 'published', externalId: 'late-id' });
  expect((await ledger(p!.id)).map((r) => r.kind)).toEqual([
    'reserve',
    'dispatch',
    'release',
    'reserve',
    'adjustment',
  ]);
  expect(await d.detail(p!.id)).toMatchObject({
    submissionGeneration: 2,
    status: 'queued',
  });
});
it('respeta los 900 segundos y atribuye al proveedor el envío que vence por límite a los 901', async () => {
  const d = await demo();
  const { worker, create } = engine();
  await enable(d.workspaceId, 2);
  const now = new Date();
  const [first, delayed] = await d.send(['bluesky', 'linkedin'], {
    scheduledAt: new Date(+now + 120000).toISOString(),
  });
  await run(
    sql`update publications set scheduled_at=${new Date(+now - 900000)} where post_id=(select post_id from publications where id=${first!.id})`,
  );
  const time = vi.spyOn(directoryClock, 'clock').mockResolvedValue(now);
  try {
    await worker.run(first!);
    expect(await d.detail(first!.id)).toMatchObject({
      status: 'published',
      late: true,
      lateBySeconds: 900,
    });
    await engine(0).worker.run(delayed!);
    const deferred = await d.detail(delayed!.id);
    expect(deferred).toMatchObject({ errorCode: 'provider_rate_limited' });
    time.mockResolvedValue(new Date(+now + 1000));
    await worker.expire(deferred);
    await worker.expire(deferred);
    expect(await d.detail(delayed!.id)).toMatchObject({
      status: 'missed',
      errorAttribution: 'provider',
      late: false,
      lateBySeconds: 0,
      attempts: [],
    });
    const events = await run(
      sql`select body::jsonb->'data'->'object' as data from public_events where resource_id=${delayed!.id} and event_type='publication.missed'`,
    );
    expect(events.rows).toMatchObject([
      { data: { delaySeconds: 901, attribution: 'provider' } },
    ]);
    expect((await ledger(delayed!.id)).map((e) => e.kind)).toEqual([
      'reserve',
      'release',
    ]);
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    time.mockRestore();
  }
});
