import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { operations } from './contract.js';
export type { operations } from './contract.js';
export { verifyWebhook, type WebhookEvent } from './webhook.js';

export type Operation = Exclude<
  keyof operations,
  'checkLiveness' | 'checkReadiness' | 'receiveEvent'
>;
type ParametersOf<O extends Operation> = operations[O]['parameters'];
type Header<O extends Operation> = NonNullable<ParametersOf<O>['header']>;
type Json<T> = T extends { content: { 'application/json': infer Value } }
  ? Value
  : never;
type InputBody<O extends Operation> = operations[O] extends {
  requestBody: infer Request;
}
  ? | { body: Json<Request> }
    | (O extends 'upload_image'
        ? {
            body: Uint8Array;
            contentType: 'image/jpeg' | 'image/png' | 'image/webp';
          }
        : never)
  : { body?: never };
type Intent<O extends Operation> =
  Header<O> extends { 'Idempotency-Key': string }
    ? { idempotencyKey: string }
    : 'Idempotency-Key' extends keyof Header<O>
      ? { idempotencyKey?: string }
      : { idempotencyKey?: never };
export type Input<O extends Operation> = Pick<
  ParametersOf<O>,
  'path' | 'query'
> &
  InputBody<O> &
  Intent<O> &
  (Header<O> extends { 'If-Match': string }
    ? { ifMatch: string }
    : O extends 'set_autonomy'
      ? | { ifMatch: string; ifNoneMatch?: never }
        | { ifNoneMatch: '*'; ifMatch?: never }
      : { ifMatch?: never }) & { workspaceId?: string; signal?: AbortSignal };
type Responses<O extends Operation> = operations[O]['responses'];
type Success<O extends Operation> = Json<
  Responses<O>[Extract<keyof Responses<O>, 200 | 201 | 202 | 204>]
>;
type Meta = { status: number; requestId: string | null; etag: string | null };
export type Result<O extends Operation> = Meta &
  (O extends 'publish' | 'publish_post' | 'schedule_post'
    ? | {
          kind: 'accepted';
          data: Extract<Success<O>, { publications: unknown[] }>;
        }
      | { kind: 'pending'; data: Extract<Success<O>, { approvalId: string }> }
    : { data: Success<O> });

type Route = {
  method: string;
  path: string;
  key: 'none' | 'required' | 'optional';
};
const routes = JSON.parse(
  readFileSync(join(__dirname, 'routes.json'), 'utf8'),
) as Record<Operation, Route>;
type Options = {
  workspaceId?: string;
  signal?: AbortSignal;
  path?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  ifMatch?: string;
  ifNoneMatch?: string;
  idempotencyKey?: string;
  body?: unknown;
  contentType?: string;
};
export type ClientOptions = {
  origin: string;
  apiKey: string;
  maxRetries?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
};
export class TwoPostError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    readonly retryable: boolean,
    readonly retryAfter?: number,
    readonly details?: Record<string, unknown>,
    readonly scope?: string,
  ) {
    super(message);
    this.name = 'TwoPostError';
  }
}
function retryDelay(value: string | null) {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const time = Date.parse(value);
  return Number.isFinite(time)
    ? Math.max(0, Math.ceil((time - Date.now()) / 1000))
    : undefined;
}
function apiError(response: Response, data: unknown) {
  const failure = (data as { error?: Partial<TwoPostError> } | null)?.error;
  return new TwoPostError(
    response.status,
    failure?.code ?? 'http_error',
    failure?.message ?? 'La API rechazó la solicitud.',
    failure?.requestId ?? response.headers.get('x-request-id'),
    failure?.retryable ?? [429, 502, 503, 504].includes(response.status),
    retryDelay(response.headers.get('retry-after')),
    failure?.details,
    failure?.scope,
  );
}
function requestUrl(origin: string, route: Route, input: Options) {
  const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = input.path?.[name];
    if (!value || value === '.' || value === '..')
      throw new TypeError('Falta un identificador válido.');
    return encodeURIComponent(value);
  });
  const url = new URL(path, origin);
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  return url;
}
function encodeBody(route: Route, input: Options, headers: Headers) {
  if (input.body instanceof Uint8Array) {
    if (
      !input.contentType ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(input.contentType) ||
      route.path !== '/v1/media'
    )
      throw new TypeError('Imagen sin tipo válido.');
    headers.set('Content-Type', input.contentType);
    return Uint8Array.from(input.body);
  } else if (input.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    return JSON.stringify(input.body);
  }
}
function prepare(route: Route, input: Options, key: string) {
  const headers = new Headers({ authorization: 'Bearer ' + key });
  if (input.workspaceId) headers.set('X-Workspace-Id', input.workspaceId);
  if (input.ifMatch) headers.set('If-Match', input.ifMatch);
  if (input.ifNoneMatch) headers.set('If-None-Match', input.ifNoneMatch);
  const intent = input.idempotencyKey;
  if (intent !== undefined || route.key === 'required') {
    if (!intent || !/^[!-~]{16,128}$/.test(intent) || route.key === 'none')
      throw new TypeError('Idempotency-Key ausente o inválida.');
    headers.set('Idempotency-Key', intent);
  }
  const body = encodeBody(route, input, headers);
  return { method: route.method, redirect: 'error' as const, headers, body };
}
async function attempt(
  send: typeof fetch,
  url: URL,
  init: RequestInit,
  signal: AbortSignal,
) {
  let response: Response;
  let raw: string;
  try {
    response = await send(url, { ...init, signal });
    raw = await response.text();
  } catch {
    throw new TwoPostError(
      0,
      'transport_error',
      'No se pudo confirmar la respuesta.',
      null,
      true,
    );
  }
  const requestId = response.headers.get('x-request-id');
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    if (response.ok)
      throw new TwoPostError(
        response.status,
        'invalid_response',
        'La respuesta no es JSON válido.',
        requestId,
        false,
      );
  }
  if (!response.ok) throw apiError(response, data);
  return {
    status: response.status,
    requestId,
    etag: response.headers.get('etag'),
    data,
  };
}

function serverOrigin(origin: string) {
  const url = new URL(origin);
  const local =
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !local) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new TypeError('Indica un origen HTTPS sin ruta ni credenciales.');

  return url.origin;
}
function canRetry(operation: Operation, route: Route, intent?: string) {
  // Nunca se repite la emisión de un secreto o una sesión de conexión.
  return (
    route.method === 'GET' ||
    (!!intent &&
      ![
        'issueKey',
        'create_webhook',
        'rotate_webhook',
        'create_connect_link',
      ].includes(operation))
  );
}
function nextDelay(error: unknown, n: number, timeout: number) {
  if (!(error instanceof TwoPostError) || !error.retryable) throw error;
  const delay =
    error.retryAfter === undefined ? 250 * 2 ** n : error.retryAfter * 1000;
  if (delay > timeout) throw error;
  return delay;
}
// El recibo de una escritura dura siete días. Contar desde el primer envío
// incluye el tiempo de transporte, la espera y una posible suspensión del proceso.
function retryWindow(method: string) {
  const start = Date.now();
  const monotonic = performance.now();
  return (error: unknown, delay = 0) => {
    if (method === 'GET') return;
    const elapsed = Math.max(Date.now() - start, performance.now() - monotonic);
    if (elapsed + delay >= 7 * 86400000) throw error;
  };
}
function decodeReceipt(
  operation: Operation,
  result: Awaited<ReturnType<typeof attempt>>,
) {
  if (!['publish', 'publish_post', 'schedule_post'].includes(operation))
    return result;
  const receipt = result.data as {
    publications?: unknown;
    approvalId?: unknown;
  } | null;
  if (Array.isArray(receipt?.publications))
    return { ...result, kind: 'accepted' };
  if (typeof receipt?.approvalId === 'string')
    return { ...result, kind: 'pending' };
  throw new TwoPostError(
    result.status,
    'invalid_response',
    'Falta el comprobante de envío.',
    result.requestId,
    false,
  );
}

export class TwoPost {
  readonly #origin: string;
  readonly #apiKey: string;
  readonly #retries: number;
  readonly #timeout: number;
  readonly #send: typeof fetch;
  constructor({
    origin,
    apiKey,
    maxRetries = 2,
    timeoutMs = 15000,
    fetch: send = globalThis.fetch,
  }: ClientOptions) {
    if (!/^2p_(test|live)_\S+$/.test(apiKey))
      throw new TypeError('Clave de API inválida.');
    if (
      !Number.isInteger(maxRetries) ||
      maxRetries < 0 ||
      maxRetries > 5 ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2147483647
    )
      throw new RangeError('Límite de intentos o tiempo inválido.');
    this.#origin = serverOrigin(origin);
    this.#apiKey = apiKey;
    this.#send = send;
    this.#retries = maxRetries;
    this.#timeout = timeoutMs;
  }
  request<O extends Operation>(
    operation: O,
    ...args: Record<string, never> extends Input<NoInfer<O>>
      ? [options?: Input<O>]
      : [options: Input<O>]
  ): Promise<Result<O>>;
  async request(operation: Operation, input: Options = {}) {
    if (!Object.hasOwn(routes, operation))
      throw new TypeError('Operación desconocida.');
    const route = routes[operation];
    const url = requestUrl(this.#origin, route, input);
    const init = prepare(route, input, this.#apiKey);
    const retries = canRetry(operation, route, input.idempotencyKey)
      ? this.#retries
      : 0;
    const { signal: caller } = input;
    const checkWindow = retryWindow(route.method);
    for (let n = 0; ; n++) {
      caller?.throwIfAborted();
      const timeout = AbortSignal.timeout(this.#timeout);
      const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
      try {
        const result = await attempt(this.#send, url, init, signal);
        return decodeReceipt(operation, result);
      } catch (error) {
        caller?.throwIfAborted();
        if (n >= retries) throw error;
        const delay = nextDelay(error, n, this.#timeout);
        checkWindow(error, delay);
        await sleep(delay, undefined, { signal: caller });
        checkWindow(error);
      }
    }
  }
}
