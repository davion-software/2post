import { sourcePhoto } from '../helpers/photo.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, it, expect } from 'vite-plus/test';
import {
  recordCommercial,
  commercialCommand,
  claimLiveSlot,
} from '../helpers/compiled.js';
import { pilot } from '../helpers/pilot.js';

let local: Awaited<ReturnType<typeof pilot>>;
beforeAll(async () => {
  local = await pilot();
});
afterAll(async () => {
  await local?.close();
});
function execute(command: Record<string, unknown>, now?: Date) {
  return recordCommercial(
    local.database,
    commercialCommand.parse(command),
    now,
  );
}
function split(
  workspaceId: string,
  accounts = 0,
  publications = 0,
  gib = 0,
  bonusMicros = 0,
) {
  return {
    workspaceId,
    accounts,
    publications,
    storageBytes: gib * 1024 ** 3,
    bonusMicros,
  };
}
async function me(secret: string) {
  const result = await local.app.inject({
    url: '/v1/me',
    headers: { authorization: 'Bearer ' + secret },
  });
  expect(result.statusCode).toBe(200);
  return result.json();
}

it('prevents duplicate commercial credits and splits one funded bonus across two live workspaces', async () => {
  const first = await local.bootstrap('Davion', 'pay@example.test');
  const second = await local.bootstrap('Personal', 'pay@example.test', true);
  const subscriptionId = first.subscriptionId;
  const distribution = [
    split(first.workspaceId, 4, 250, 9, 8570000),
    split(second.workspaceId, 1, 50, 1, 1430000),
  ];
  const payment = {
    operation: 'payment',
    mode: 'activate',
    subscriptionId,
    reference: 'payment',
    plan: 'Builder',
    amountCents: 900,
    distribution,
  };
  await expect(execute(payment)).rejects.toThrow('funding_required');
  await execute({
    operation: 'fundWelcome',
    amountCents: 1000,
    reference: 'fund',
  });
  await execute({
    operation: 'reserveWelcome',
    reference: 'hold',
    subscriptionId,
  });
  const [original, replay] = await Promise.all([
    execute(payment),
    execute(payment),
  ]);
  expect(replay).toEqual(original);
  await expect(execute({ ...payment, amountCents: 901 })).rejects.toThrow(
    'reference_conflict',
  );
  expect(await me(first.live.secret)).toMatchObject({
    workspaces: [
      {
        billing: {
          plan: 'Builder',
          accounts: { limit: 4 },
          x: { bonusMicros: 8570000, enabled: true },
        },
      },
    ],
  });
  expect(await me(second.live.secret)).toMatchObject({
    workspaces: [{ billing: { x: { bonusMicros: 1430000 } } }],
  });
  expect(JSON.stringify(await me(first.test.secret))).not.toContain(
    'bonusMicros',
  );
  const bad = {
    operation: 'allocate',
    reference: 'over',
    subscriptionId,
    distribution: [distribution[0], split(second.workspaceId, 2)],
  };
  await expect(execute(bad)).rejects.toThrow('allocation_exceeded');
  const credit = {
    operation: 'topUp',
    subscriptionId,
    workspaceId: first.workspaceId,
    reference: 'paid',
    amountCents: 250,
  };
  await execute(credit);
  await execute(credit);
  expect(await me(first.live.secret)).toMatchObject({
    workspaces: [{ billing: { x: { purchasedMicros: 2500000 } } }],
  });
  await local.database.db.execute(
    sql`update subscriptions set anchor=now()-interval '2 months',cycle_start=now()-interval '2 months',cycle_end=now()-interval '1 month',version=version+1,updated_at=now() where id=${subscriptionId}`,
  );
  expect(await me(first.live.secret)).toMatchObject({
    workspaces: [
      {
        billing: {
          status: 'expired',
          nextRenewalAt: null,
          x: { enabled: false, purchasedMicros: 2500000, bonusMicros: 8570000 },
        },
      },
    ],
  });
  await execute({ ...payment, mode: 'reactivate', reference: 'again' });
  const rows = await local.database.db.execute(
    sql`select subscription_id from subscription_x_grants where subscription_id=${subscriptionId}`,
  );
  expect(rows.rows).toHaveLength(1);
  expect(await me(first.live.secret)).toMatchObject({
    workspaces: [
      {
        billing: {
          x: { enabled: true, purchasedMicros: 2500000, bonusMicros: 8570000 },
        },
      },
    ],
  });
});

it('serializes the last funded welcome and the last allocated account slot', async () => {
  const a = await local.bootstrap('A', 'a@example.test');
  const b = await local.bootstrap('B', 'b@example.test');
  await execute({
    operation: 'fundWelcome',
    amountCents: 1000,
    reference: randomUUID(),
  });
  const reservations = await Promise.allSettled(
    [a, b].map(({ subscriptionId }) =>
      execute({
        operation: 'reserveWelcome',
        reference: randomUUID(),
        subscriptionId,
      }),
    ),
  );
  expect(reservations.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  await execute({
    operation: 'allocate',
    subscriptionId: a.subscriptionId,
    reference: randomUUID(),
    distribution: [split(a.workspaceId, 1)],
  });
  const claim = () =>
    local.database.db.transaction((tx) => claimLiveSlot(tx, a.workspaceId));
  const results = await Promise.allSettled([claim(), claim()]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(await me(a.live.secret)).toMatchObject({
    workspaces: [{ billing: { accounts: { active: 1, available: 0 } } }],
  });
});

it('prorates blocks, schedules lower capacity at the renewal boundary and restores the anniversary', async () => {
  const s = await local.bootstrap('Cycle', 'cycle@example.test');
  const { subscriptionId, workspaceId } = s;
  await execute({
    operation: 'fundWelcome',
    amountCents: 1000,
    reference: randomUUID(),
  });
  await execute({
    operation: 'reserveWelcome',
    subscriptionId,
    reference: randomUUID(),
  });
  const base = {
    operation: 'payment',
    subscriptionId,
    plan: 'Builder',
    amountCents: 900,
    distribution: [split(workspaceId, 5, 300, 10)],
  };
  const start = new Date('2027-01-31T15:00:00Z'),
    end = new Date('2027-02-28T15:00:00Z');
  await execute({ ...base, reference: 'jan', mode: 'activate' }, start);
  const blocks = { accountBlocks: 1, publicationBlocks: 1, storageBlocks: 1 };
  const middle = new Date('2027-02-14T15:00:00Z');
  const result = await execute(
    {
      ...base,
      ...blocks,
      reference: 'more',
      mode: 'change',
      amountCents: 750,
      distribution: [split(workspaceId, 10, 550, 60)],
    },
    middle,
  );
  expect(result).toMatchObject({
    result: { accounts: 10, publications: 550, storageBytes: 60 * 1024 ** 3 },
  });
  await expect(
    execute({ ...base, reference: 'less', mode: 'change' }, middle),
  ).rejects.toThrow('change_at_renewal');
  await expect(
    execute({ ...base, reference: 'early', mode: 'renew' }, new Date(+end - 1)),
  ).rejects.toThrow('invalid_cycle');
  const renewal = await execute(
    { ...base, reference: 'feb', mode: 'renew' },
    end,
  );
  expect(renewal).toMatchObject({
    result: {
      accounts: 5,
      publications: 300,
      start: end.toISOString(),
      end: '2027-03-31T15:00:00.000Z',
    },
  });
});

it('changes one resource at a time and charges a plan upgrade only for the remaining period', async () => {
  const { workspaceId, subscriptionId } = await local.bootstrap(
    'Growth',
    'growth@example.test',
  );
  await execute({
    operation: 'fundWelcome',
    amountCents: 1000,
    reference: randomUUID(),
  });
  await execute({
    operation: 'reserveWelcome',
    subscriptionId,
    reference: randomUUID(),
  });
  const start = new Date('2027-04-01T00:00:00Z');
  const mid = new Date('2027-04-16T00:00:00Z');
  const payment = {
    operation: 'payment',
    mode: 'change',
    plan: 'Builder',
    subscriptionId,
    amountCents: 250,
  };
  await execute(
    {
      ...payment,
      reference: 'start',
      mode: 'activate',
      amountCents: 900,
      distribution: [split(workspaceId, 5, 300, 10)],
    },
    start,
  );
  const expand = {
    ...payment,
    reference: 'accounts',
    accountBlocks: 1,
    distribution: [split(workspaceId, 10, 300, 10)],
  };
  await expect(execute({ ...expand, amountCents: 500 }, mid)).rejects.toThrow(
    'amount_mismatch',
  );
  await execute(expand, mid);
  const store = {
    ...expand,
    reference: 'storage',
    storageBlocks: 1,
    distribution: [split(workspaceId, 10, 300, 60)],
  };
  await execute(store, mid);
  const posts = {
    ...store,
    reference: 'posts',
    publicationBlocks: 1,
    distribution: [split(workspaceId, 10, 550, 60)],
  };
  const receipt = await execute(posts, mid);
  const upgrade = {
    ...posts,
    plan: 'Pro',
    reference: 'upgrade',
    amountCents: 1000,
    distribution: [split(workspaceId, 30, 1400, 100)],
  };
  expect(await execute(upgrade, mid)).toMatchObject({
    result: { accounts: 30, publications: 1400, storageBytes: 100 * 1024 ** 3 },
  });
  expect(await execute(posts, mid)).toEqual(receipt);
  const renewal = await execute(
    {
      ...upgrade,
      mode: 'renew',
      reference: 'full',
      amountCents: 4400,
      distribution: [split(workspaceId, 30, 2500, 100)],
    },
    new Date('2027-05-01T00:00:00Z'),
  );
  expect(renewal).toMatchObject({
    result: { accounts: 30, publications: 2500, storageBytes: 100 * 1024 ** 3 },
  });
});

it('reparte la cuota de Gratis el día 28 y recupera el aniversario del 31 sin arrastrar uso', async () => {
  const a = await local.bootstrap('A', 'rollover@example.test');
  const b = await local.bootstrap('B', 'rollover@example.test', true);
  const db = local.database.db;
  const anchor = '2027-01-31T15:00:00Z',
    end = '2027-02-28T15:00:00Z';
  await db.execute(
    sql`update subscriptions set anchor=${anchor},cycle_start=${anchor},cycle_end=${end},version=version+1,updated_at=now() where id=${a.subscriptionId}`,
  );
  await db.execute(
    sql`update subscription_allocations set used=29,reserved=1,version=version+1,updated_at=now() where workspace_id=${a.workspaceId}`,
  );
  const move = {
    operation: 'allocate',
    subscriptionId: a.subscriptionId,
    reference: randomUUID(),
    distribution: [split(a.workspaceId, 3, 0, 1), split(b.workspaceId, 0, 30)],
  };
  await expect(execute(move, new Date(Date.parse(end) - 1))).rejects.toThrow(
    'committed_capacity',
  );
  const receipt = await execute(move, new Date(end));
  const rows = await db.execute(
    sql`select cycle_start=${end}::timestamptz as correct_start,cycle_end='2027-03-31T15:00:00Z'::timestamptz as correct_end,used,reserved,a.publications from subscriptions s join subscription_allocations a on a.subscription_id=s.id where a.workspace_id=${a.workspaceId}`,
  );
  expect(rows.rows).toEqual([
    {
      correct_start: true,
      correct_end: true,
      used: 0,
      reserved: 0,
      publications: 0,
    },
  ]);
  await db.execute(
    sql`update subscription_allocations set used=1,version=version+1,updated_at=now() where workspace_id=${b.workspaceId}`,
  );
  expect(await execute(move, new Date(end))).toEqual(receipt);
  await expect(
    execute(
      {
        ...move,
        reference: randomUUID(),
        distribution: [split(a.workspaceId, 3, 30, 1), split(b.workspaceId)],
      },
      new Date(end),
    ),
  ).rejects.toThrow('committed_capacity');
});

async function reducedPlan(accountBlocks: number, storageBlocks: number) {
  const email = randomUUID() + '@example.test';
  const a = await local.bootstrap('A', email),
    b = await local.bootstrap('B', email, true);
  const subscriptionId = a.subscriptionId;
  await execute({
    operation: 'fundWelcome',
    reference: randomUUID(),
    amountCents: 1000,
  });
  await execute({
    operation: 'reserveWelcome',
    subscriptionId,
    reference: randomUUID(),
  });
  const base = { operation: 'payment', subscriptionId, plan: 'Builder' };
  await execute({
    ...base,
    reference: randomUUID(),
    mode: 'activate',
    accountBlocks,
    storageBlocks,
    amountCents: 900 + 500 * (accountBlocks + storageBlocks),
    distribution: [
      split(a.workspaceId, 4 + 5 * accountBlocks, 250, 9 + 50 * storageBlocks),
      split(b.workspaceId, 1, 50, 1),
    ],
  });
  const distribution = [
    split(a.workspaceId, 4, 250, 9),
    split(b.workspaceId, 1, 50, 1),
  ];
  const renew = {
    ...base,
    reference: randomUUID(),
    mode: 'renew',
    amountCents: 900,
    distribution,
  };
  const db = local.database.db;
  const expire = () =>
    db.execute(
      sql`update subscriptions set anchor=date_trunc('month',now())-interval '1 month',cycle_start=date_trunc('month',now())-interval '1 month',cycle_end=date_trunc('month',now()),updated_at=now(),version=version+1 where id=${subscriptionId}`,
    );
  const allocate = (items = distribution) =>
    execute({
      operation: 'allocate',
      subscriptionId,
      reference: randomUUID(),
      distribution: items,
    });
  return { a, b, db, renew, expire, allocate, email };
}
it('renueva con exceso de cuentas sin autorizar otra plaza en el segundo espacio hasta liberar capacidad común', async () => {
  const { a, b, db, renew, expire, allocate } = await reducedPlan(1, 0);
  const claim = (workspaceId: string) =>
    db.transaction((tx) => claimLiveSlot(tx, workspaceId));
  for (let i = 0; i < 6; i++) await claim(a.workspaceId);
  await expect(allocate()).rejects.toThrow('committed_capacity');
  await expire();
  const receipt = await execute(renew);
  expect(await execute(renew)).toEqual(receipt);
  expect(
    (await me(a.live.secret)).workspaces[0].billing.accounts,
  ).toMatchObject({ limit: 4, active: 6, available: 0, overLimit: 2 });
  expect(
    (await me(b.live.secret)).workspaces[0].billing.accounts.available,
  ).toBe(0);
  await expect(claim(a.workspaceId)).rejects.toThrow('account_limit');
  await expect(claim(b.workspaceId)).rejects.toThrow('account_limit');
  await allocate();
  await expect(
    allocate([split(a.workspaceId, 3), split(b.workspaceId, 2)]),
  ).rejects.toThrow('committed_capacity');
  await db.execute(
    sql`update subscription_allocations set active_accounts=4,updated_at=now(),version=version+1 where workspace_id=${a.workspaceId}`,
  );
  await claim(b.workspaceId);
  await expect(claim(a.workspaceId)).rejects.toThrow('account_limit');
});
it('renueva con exceso de bytes sin borrar ocupación ni reservas y bloquea cargas en el límite compartido', async () => {
  const { a, b, db, renew, expire, allocate } = await reducedPlan(0, 1);
  const gib = 1024 ** 3;
  await db.execute(
    sql`update subscription_allocations set occupied_bytes=${10 * gib},reserved_bytes=40,updated_at=now(),version=version+1 where workspace_id=${a.workspaceId}`,
  );
  await expect(allocate()).rejects.toThrow('committed_capacity');
  await expire();
  await execute(renew);
  expect((await me(a.live.secret)).workspaces[0].billing.storage).toMatchObject(
    {
      limitBytes: 9 * gib,
      occupiedBytes: 10 * gib,
      reservedBytes: 40,
      availableBytes: 0,
      overLimitBytes: gib + 40,
    },
  );
  expect(
    (await me(b.live.secret)).workspaces[0].billing.storage.availableBytes,
  ).toBe(0);
  for (const space of [a, b]) {
    const r = await upload(space.live.secret);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatchObject({
      code: 'storage_limit_exceeded',
      details: { availableBytes: 0 },
    });
  }
  await db.execute(
    sql`update subscription_allocations set occupied_bytes=${9 * gib - 40},updated_at=now(),version=version+1 where workspace_id=${a.workspaceId}`,
  );
  expect((await upload(b.live.secret)).statusCode).toBe(201);
});

async function upload(secret: string) {
  const headers = { authorization: 'Bearer ' + secret };
  const r = await local.app.inject({
    method: 'POST',
    url: '/v1/brands',
    headers,
    payload: { name: 'Fotos' },
  });
  expect(r.statusCode).toBe(201);
  return local.app.inject({
    method: 'POST',
    url: '/v1/media?brandId=' + r.json().id,
    headers: { ...headers, 'content-type': 'image/jpeg' },
    payload: await sourcePhoto(),
  });
}

it('impide distribuir capacidad comprometida al renovar sin reducción del recurso correspondiente', async () => {
  const { a, b, renew, db, expire } = await reducedPlan(1, 1);
  for (let i = 0; i < 6; i++)
    await db.transaction((tx) => claimLiveSlot(tx, a.workspaceId));
  await expire();
  await expect(
    execute({ ...renew, accountBlocks: 1, amountCents: 1400 }),
  ).rejects.toThrow('committed_capacity');
  await expect(
    execute({
      ...renew,
      distribution: [
        split(a.workspaceId, 0, 250, 9),
        split(b.workspaceId, 5, 50, 1),
      ],
    }),
  ).rejects.toThrow('committed_capacity');
  expect((await me(a.live.secret)).workspaces[0].billing.status).toBe(
    'expired',
  );
  await execute(renew);
  const detail = (await me(a.live.secret)).workspaces[0].billing;
  expect(detail.nextRenewalAt).toBe(detail.cycleEnd);
  expect(detail.status).toBe('active');
});

it('al distribuir capacidad entre tres espacios protege la última plaza y los últimos bytes en paralelo', async () => {
  const { a, b, renew, db, expire, email } = await reducedPlan(1, 1);
  const c = await local.bootstrap('C', email, true);
  const measure = await upload(a.test.secret);
  expect(measure.statusCode).toBe(201);
  const size = measure.json().bytes;
  const claim = (workspaceId: string) =>
    db.transaction((tx) => claimLiveSlot(tx, workspaceId));
  for (let i = 0; i < 4; i++) await claim(a.workspaceId);
  await db.execute(
    sql`update subscription_allocations set occupied_bytes=${10 * 1024 ** 3 - size},updated_at=now(),version=version+1 where workspace_id=${a.workspaceId}`,
  );
  await expire();
  await execute({
    ...renew,
    distribution: [
      split(a.workspaceId, 3, 200, 8),
      split(b.workspaceId, 1, 50, 1),
      split(c.workspaceId, 1, 50, 1),
    ],
  });
  const results = await Promise.allSettled([
    claim(b.workspaceId),
    claim(c.workspaceId),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')?.reason.message).toBe(
    'account_limit',
  );
  const uploads = await Promise.all([
    upload(b.live.secret),
    upload(c.live.secret),
  ]);
  expect(
    uploads.map((r) => r.statusCode).sort((left, right) => left - right),
  ).toEqual([201, 409]);
  for (const space of [b, c]) {
    const billing = (await me(space.live.secret)).workspaces[0].billing;
    expect(billing.accounts.available).toBe(0);
    expect(billing.storage.availableBytes).toBe(0);
    expect(billing).not.toHaveProperty('contracted');
  }
});
