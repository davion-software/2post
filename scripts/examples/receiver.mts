import { createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

type Event = {
  id: string;
  apiVersion: string;
  brandId: string;
  environment: string;
  data: { object: { id: string; version: number } };
};
export function verify(
  raw: Buffer,
  header: string,
  eventId: string,
  secrets: string[],
  now = Date.now(),
) {
  const [stamp, ...parts] = header.split(',');
  if (!stamp || !/^t=\d+$/.test(stamp)) throw Error('timestamp');
  const t = stamp.slice(2);
  if (Math.abs(Math.floor(now / 1000) - Number(t)) > 300)
    throw Error('expired');
  const signatures = parts
    .filter((x) => /^v1=[a-f0-9]{64}$/.test(x))
    .map((x) => Buffer.from(x.slice(3), 'hex'));
  let valid = false;
  for (const secret of secrets) {
    if (!secret.startsWith('whsec_')) throw Error('secret');
    const expected = createHmac('sha256', secret)
      .update(t + '.')
      .update(raw)
      .digest();
    for (const value of signatures)
      valid = timingSafeEqual(value, expected) || valid;
  }
  if (!valid) throw Error('signature');
  const e = JSON.parse(raw.toString('utf8')) as Event;
  if (e.id !== eventId || e.apiVersion !== 'v1') throw Error('event');
  return e;
}
export function inbox(
  path: string,
  endpointId: string,
  environment: string,
  brandId: string,
) {
  const db = new DatabaseSync(path);
  db.exec(
    'create table if not exists received(scope text,id text,primary key(scope,id));create table if not exists projection(scope text,id text,version integer,payload text,primary key(scope,id))',
  );
  const scope = JSON.stringify([environment, endpointId, brandId]);
  function apply(e: Event) {
    if (e.environment !== environment || e.brandId !== brandId)
      throw Error('scope');
    db.exec('begin immediate');
    try {
      const seen = db
        .prepare('insert or ignore into received values(?,?)')
        .run(scope, e.id);
      const { id, version } = e.data.object;
      const updated =
        seen.changes &&
        db
          .prepare(
            'insert into projection values (?,?,?,?) on conflict(scope,id) do update set version=excluded.version,payload=excluded.payload where excluded.version>projection.version',
          )
          .run(scope, id, version, JSON.stringify(e)).changes;
      db.exec('commit');
      return Boolean(updated);
    } catch (error) {
      db.exec('rollback');
      throw error;
    }
  }
  return { apply, close: () => db.close() };
}
