import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

const { API, TEST_KEY, BRAND_ID, INTENT } = process.env;
if (!TEST_KEY?.startsWith('2p_test_') || !API || !BRAND_ID)
  throw Error('Se necesita una invitación test');
const origin = new URL(API);
if (
  origin.protocol !== 'https:' &&
  !['127.0.0.1', 'localhost'].includes(origin.hostname)
)
  throw Error('HTTPS requerido');
async function api(path: string, body?: object, intent?: string) {
  const headers = new Headers({ authorization: 'Bearer ' + TEST_KEY });
  if (body) headers.set('content-type', 'application/json');
  if (intent) headers.set('idempotency-key', intent);
  const response = await fetch(origin.origin + '/v1/' + path, {
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  return response.json();
}
const me = await api('me');
if (me.environment !== 'test') throw Error('Se requiere test');
const input = {
  brandId: BRAND_ID,
  content: { text: 'Mi primera prueba' },
  targets: [{ network: 'bluesky' }],
};
const report = await api('publish/validate', input);
if (report.decision !== 'direct' || report.includedUnitsTotal !== 0)
  throw Error('Revisa la validación');
const intent = INTENT || randomUUID();
console.log('INTENT=' + intent);
const accepted = await api('publish', input, intent);
const id = accepted.publications[0].id as string;
console.log('PUBLICATION_ID=' + id);
for (let n = 0; n < 30; n++) {
  const p = await api('publications/' + id);
  if (!['queued', 'publishing', 'retry_scheduled'].includes(p.status)) {
    console.log(p.status);
    if (p.status !== 'published') process.exitCode = 1;
    break;
  }
  await pause(1000);
  if (n === 29) throw Error('Consulta el mismo ID antes de volver a enviar');
}
