import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createEventEnvelope,
  createStackParser,
  createTransport,
  getDebugImagesForResources,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeDsn,
  SDK_VERSION,
  uuid4,
  type ErrorEvent,
  type Transport,
} from '@sentry/core';
import { nodeStackLineParser } from '@sentry/core/server';
import type { AppConfig } from '../config/environment.js';
import { describeError } from './describe-error.js';

type Service = 'api' | 'worker';
export type FailureContext = {
  requestId?: string;
  route?: string;
  method?: string;
};
type Report = {
  operation: string;
  tags: Record<string, string | undefined>;
  level?: 'fatal' | 'error';
  message?: string;
  exceptions?: { type: string; value: string; frames: Frame[] }[];
};
type Frame = {
  filename: string;
  abs_path: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
};

const root = resolve(__dirname, '../..');
const flushMs = 1500;
const requestMs = 3000;
// Una caída de PostgreSQL falla en cada ciclo del worker. Repetirla agotaría la cuota.
const quietMs = 15 * 60000;
const maxRemembered = 500;

const parser = createStackParser(nodeStackLineParser());
const sdk = {
  name: 'sentry.javascript.core',
  version: SDK_VERSION,
  settings: { infer_ip: 'never' as const },
};

let client: { transport: Transport; base: Partial<ErrorEvent> } | undefined;
let seen = new WeakSet<object>();
const recent = new Map<string, number>();

// El despliegue escribe el commit en este archivo. La imagen no contiene .git.
function readRelease() {
  try {
    const release = readFileSync(resolve(root, '.twopost-release'), 'utf8');
    return /^[a-f0-9]{40}$/.exec(release.trim())?.[0];
  } catch {
    return undefined;
  }
}

// Solo en una etapa desplegada. Las pruebas y el desarrollo nunca envían, aunque .env tenga un DSN.
export function initSentry(config: AppConfig, service: Service): void {
  client = undefined;
  seen = new WeakSet();
  recent.clear();
  process.off('uncaughtException', crash);
  const { SENTRY_DSN, TWOPOST_STAGE } = config.values;
  const dsn = SENTRY_DSN && TWOPOST_STAGE && makeDsn(SENTRY_DSN);
  if (!dsn) return;
  const url = getEnvelopeEndpointWithUrlEncodedAuth(dsn, undefined, sdk);
  const release = readRelease();
  client = {
    base: {
      platform: 'node',
      environment: TWOPOST_STAGE,
      ...(release ? { release } : {}),
      tags: { service },
      contexts: { runtime: { name: 'node', version: process.version } },
    },
    transport: createTransport(
      { bufferSize: 16, recordDroppedEvent: () => undefined },
      async ({ body }) => {
        const response = await fetch(url, {
          method: 'POST',
          body: body as BodyInit,
          redirect: 'error',
          signal: AbortSignal.timeout(requestMs),
        });
        await response.body?.cancel();
        return {
          statusCode: response.status,
          headers: {
            'x-sentry-rate-limits': response.headers.get(
              'x-sentry-rate-limits',
            ),
            'retry-after': response.headers.get('retry-after'),
          },
        };
      },
    ),
  };
  // También recibe los rechazos sin gestionar, que Node convierte en excepciones.
  process.on('uncaughtException', crash);
}

// Sustituye la salida de Node, que imprimiría el mensaje original.
function crash(error: unknown) {
  process.off('uncaughtException', crash);
  process.on('uncaughtException', () => undefined);
  const exit = () => process.exit(1);
  setTimeout(exit, flushMs + 500);
  try {
    const at = safeFrames(error).findLast((frame) => frame.in_app);
    const place = at ? ` at ${at.filename}:${at.lineno}:${at.colno}` : '';
    console.error(
      `Uncaught exception. ${JSON.stringify(describeError(error))}${place}`,
    );
    captureFailure('Uncaught exception', error, {}, 'fatal');
  } finally {
    flushSentry().then(exit, exit);
  }
}

// Nunca lanza ni espera al envío.
export function captureFailure(
  operation: string,
  error: unknown,
  context: FailureContext = {},
  level: Report['level'] = 'error',
): void {
  if (!client) return;
  try {
    if (expected(operation, error) || alreadySeen(error)) return;
    const exceptions = chain(error).map((item) => {
      const { type, code } = describeError(item);
      const frames = safeFrames(item);
      const value = [operation, type, code].filter(Boolean).join(' · ');
      return { type, value, code, frames };
    });
    const [first] = exceptions;
    // pg-boss reenvía copias del mismo error. Comparten la pila, no la identidad.
    const place = first?.frames.length
      ? first.frames.map((f) => `${f.filename}:${f.lineno}:${f.colno}`)
      : [first?.type];
    if (repeated([operation, first?.code, ...place].join('|'))) return;
    send({
      operation,
      level,
      tags: {
        'error.code': exceptions.find(({ code }) => code)?.code,
        'request.id': context.requestId,
        'http.route': context.route,
        'http.method': context.method,
      },
      // Sentry espera primero la causa más profunda.
      exceptions: exceptions
        .map(({ type, value, frames }) => ({ type, value, frames }))
        .reverse(),
    });
  } catch {
    // Informar de un fallo no puede provocar otro.
  }
}

export function captureAlert(alert: 'early_dispatch', data: 'test' | 'live') {
  if (!client || repeated(`${alert}|${data}`)) return;
  try {
    send({
      operation: 'Pilot reliability',
      message: `Reliability alert: ${alert}`,
      tags: { alert, data },
    });
  } catch {
    // Informar de un fallo no puede provocar otro.
  }
}

export async function flushSentry(): Promise<void> {
  try {
    await client?.transport.flush(flushMs);
  } catch {
    // El cierre continúa aunque Sentry no responda.
  }
}

// El evento se construye solo con valores seguros. Ningún error original llega al SDK.
function send(report: Report) {
  if (!client) return;
  const { base, transport } = client;
  const { operation, exceptions } = report;
  const files = new Set(
    exceptions?.flatMap(({ frames }) => frames.map((f) => f.filename)),
  );
  const images = getDebugImagesForResources(
    parser,
    [...files].map((file) => resolve(root, file)),
  ).flatMap((image) =>
    image.type === 'sourcemap'
      ? [{ ...image, code_file: appPath(publicPath(image.code_file)) }]
      : [],
  );
  const event: ErrorEvent = {
    ...base,
    type: undefined,
    event_id: uuid4(),
    timestamp: Date.now() / 1000,
    level: report.level ?? 'error',
    fingerprint: ['{{ default }}', operation],
    tags: { ...base.tags, operation, ...report.tags },
    ...(report.message ? { message: report.message } : {}),
    ...(exceptions
      ? {
          exception: {
            values: exceptions.map(({ type, value, frames }) => ({
              type,
              value,
              mechanism: { type: 'generic', handled: report.level !== 'fatal' },
              ...(frames.length ? { stacktrace: { frames } } : {}),
            })),
          },
        }
      : {}),
    ...(images.length ? { debug_meta: { images } } : {}),
  };
  Promise.resolve(
    transport.send(createEventEnvelope(event, undefined, { sdk })),
  ).catch(() => undefined);
}

// Respuestas normales de la API y estados esperados de una cuenta.
const accountStates = new Set([
  'account_reconnect_required',
  'credential_changed',
  'refresh_in_progress',
  'refresh_postponed',
]);
function expected(operation: string, error: unknown) {
  if (!(error instanceof Error)) return false;
  const { type, code } = describeError(error);
  if (['AccessError', 'PublishingError', 'ZodError'].includes(type))
    return true;
  if (type === 'CredentialError') return !!code && accountStates.has(code);
  // Fastify usa statusCode en las peticiones rechazadas antes del controlador.
  return (
    ['Application error', 'Request failure'].includes(operation) &&
    'statusCode' in error &&
    Number(error.statusCode) < 500
  );
}

function chain(error: unknown) {
  const errors = [error];
  while (errors.length < 3) {
    const last = errors.at(-1);
    if (!(last instanceof Error) || !(last.cause instanceof Error)) break;
    errors.push(last.cause);
  }
  return errors;
}

// Un mismo error puede pasar por varios registros, a veces envuelto en otro.
function alreadySeen(error: unknown) {
  const errors = chain(error).filter((item) => item instanceof Error);
  const known = errors.some((item) => seen.has(item));
  for (const item of errors) seen.add(item);
  return known;
}

function repeated(key: string) {
  const now = performance.now();
  const last = recent.get(key);
  if (last !== undefined && now - last < quietMs) return true;
  recent.delete(key);
  if (recent.size >= maxRemembered)
    recent.delete(recent.keys().next().value ?? '');
  recent.set(key, now);
  return false;
}

// La cabecera de la pila repite el mensaje, que puede contener SQL o texto de un cliente.
function safeFrames(error: unknown): Frame[] {
  if (typeof error !== 'object' || !error || !('stack' in error)) return [];
  let { stack } = error;
  if (typeof stack !== 'string') return [];
  const message = 'message' in error ? error.message : '';
  if (typeof message === 'string' && message && stack.includes(message))
    stack = stack.slice(stack.indexOf(message) + message.length);
  const lines = String(stack).split('\n');
  const start = lines.findLastIndex((line) => !/^\s+at /.test(line)) + 1;
  return parser(lines.slice(start).join('\n')).flatMap((frame) => {
    const file = frame.filename ?? '';
    const internal = /^node:[a-z_/]+$/.test(file);
    if (!internal && !file.startsWith(root + '/')) return [];
    const name = frame.function ?? '';
    const filename = internal ? file : publicPath(file);
    return [
      {
        filename,
        abs_path: internal ? file : appPath(filename),
        ...(/^[\w$.<>[\] ]{1,100}$/.test(name) ? { function: name } : {}),
        ...(frame.lineno ? { lineno: frame.lineno } : {}),
        ...(frame.colno ? { colno: frame.colno } : {}),
        in_app: !internal && !file.includes('/node_modules/'),
      },
    ];
  });
}

// Sentry toma una ruta relativa por un módulo de Node y no le aplica el sourcemap.
function appPath(file: string) {
  return `app:///${file}`;
}

function publicPath(file: string) {
  return file.startsWith(root + '/') ? file.slice(root.length + 1) : file;
}
