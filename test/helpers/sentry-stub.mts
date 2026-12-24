// Se carga con --import en un proceso de prueba. Sustituye la red por la salida estándar.
import { appendFileSync } from 'node:fs';
import { Pool } from 'pg';
import { PgBoss } from 'pg-boss';

const hang = process.env.SENTRY_STUB === 'hang';
globalThis.fetch = (_url, init) => {
  const body = init?.body;
  if (typeof body === 'string')
    appendFileSync(1, `SENTRY ${JSON.stringify(body)}\n`);
  return new Promise((resolve, reject) => {
    if (!hang) {
      setTimeout(() => resolve(new Response('{}')), 100);
      return;
    }
    // Mantiene vivo el proceso, como un socket sin respuesta.
    const open = setInterval(() => undefined, 1000);
    init?.signal?.addEventListener('abort', () => {
      clearInterval(open);
      reject(new Error('timeout'));
    });
  });
};

if (process.env.STUB_CLOSE_FAILS) {
  const end = Reflect.get(Pool.prototype, 'end') as () => Promise<void>;
  PgBoss.prototype.stop = async () => {
    throw Object.assign(new Error('SENTINEL_QUEUE'), { code: 'QUEUE_CLOSE' });
  };
  Pool.prototype.end = async function () {
    await end.call(this);
    throw Object.assign(new Error('SENTINEL_POOL'), { code: 'POOL_CLOSE' });
  };
}
