const gib = 1024 ** 3;
export const plans = {
  Sandbox: { price: 0, accounts: 3, publications: 30, storageBytes: gib },
  Builder: {
    price: 900,
    accounts: 5,
    publications: 300,
    storageBytes: 10 * gib,
  },
  Pro: {
    price: 2900,
    accounts: 25,
    publications: 2000,
    storageBytes: 50 * gib,
  },
};
export type Plan = keyof typeof plans;
export type Blocks = {
  accountBlocks: number;
  publicationBlocks: number;
  storageBlocks: number;
};
export type Capacity = {
  accounts: number;
  publications: number;
  storageBytes: number;
};
export function cycle(anchor: Date, now: Date) {
  const boundary = (offset: number) => {
    const d = new Date(anchor);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + offset + 1, 0);
    d.setUTCDate(Math.min(anchor.getUTCDate(), d.getUTCDate()));
    return d;
  };
  let months =
    (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    now.getUTCMonth() -
    anchor.getUTCMonth();
  if (boundary(months) > now) months--;
  return { start: boundary(months), end: boundary(months + 1) };
}
export function price(plan: Plan, blocks: Blocks) {
  const base = plans[plan];
  return {
    accounts: base.accounts + blocks.accountBlocks * 5,
    publications: base.publications + blocks.publicationBlocks * 500,
    storageBytes: base.storageBytes + blocks.storageBlocks * 50 * gib,
    price:
      base.price +
      500 *
        (blocks.accountBlocks +
          blocks.publicationBlocks +
          blocks.storageBlocks),
  };
}
function fraction(n: number, left: bigint, span: bigint, round: boolean) {
  return Number((BigInt(n) * left + (round ? span / 2n : 0n)) / span);
}
export function prorate(
  current: Capacity & Blocks & { start: Date; end: Date; plan: Plan },
  plan: Plan,
  blocks: Blocks,
  now: Date,
) {
  const before = price(current.plan, current),
    after = price(plan, blocks);
  const left = BigInt(current.end.getTime() - now.getTime()),
    span = BigInt(current.end.getTime() - current.start.getTime());
  const amounts = [
    plans[plan].price - plans[current.plan].price,
    ...(['accountBlocks', 'publicationBlocks', 'storageBlocks'] as const).map(
      (k) => 500 * (blocks[k] - current[k]),
    ),
  ];
  if (
    left <= 0 ||
    left > span ||
    amounts.some((n) => n < 0) ||
    plan === 'Sandbox'
  )
    throw new Error('change_at_renewal');
  const extra = fraction(
    after.publications - before.publications,
    left,
    span,
    false,
  );
  if (!extra && after.publications > before.publications)
    throw new Error('change_at_renewal');
  return {
    price: amounts.reduce((sum, n) => sum + fraction(n, left, span, true), 0),
    accounts: after.accounts,
    storageBytes: after.storageBytes,
    publications: current.publications + extra,
  };
}
