import {
  PublishingError,
  type Payload,
  type Operation,
} from '../../publishing/publishing.contracts.js';
import { AccessError, type DirectoryView } from '../application/access.js';
import { z } from 'zod';
import { contextErrorSchema } from './context.schemas.js';
import {
  errorMessage,
  invalidFields,
} from '../../publishing/errors.contracts.js';

export function toolOutput(success: z.ZodType) {
  return z.union([success, contextErrorSchema]).meta({ type: 'object' });
}
const types: Record<number, string> = {
  401: 'authentication',
  403: 'permission',
  404: 'not_found',
  409: 'conflict',
  412: 'conflict',
  429: 'rate_limited',
  503: 'internal',
};
export function publicError(cause: unknown) {
  if (cause instanceof AccessError || cause instanceof PublishingError)
    return cause;
  return cause instanceof z.ZodError
    ? new AccessError(422, 'invalid_request', undefined, {
        fields: invalidFields(cause.issues),
      })
    : new AccessError(503, 'service_unavailable');
}
export function failure(cause: unknown, requestId: string) {
  const error = publicError(cause);
  const { code, scope, status, details } = error;
  return contextErrorSchema.parse({
    error: {
      code,
      scope,
      details,
      requestId,
      message: errorMessage(code),
      retryable:
        status === 503 ||
        status === 429 ||
        code === 'idempotency_request_in_progress',
      type: types[status] ?? 'invalid_request',
    },
  });
}
function environment(v: DirectoryView) {
  return v.data.actor.environment === 'test'
    ? 'test · resultado simulado'
    : 'live';
}
export function mcpFailure(
  v: DirectoryView,
  cause: unknown,
  requestId: string,
) {
  const structuredContent = failure(cause, requestId);
  const { code, message } = structuredContent.error;
  const hint =
    code === 'account_selection_required'
      ? ' Pregunta qué cuenta usar entre las candidatas.'
      : '';
  return {
    isError: true,
    structuredContent,
    content: [
      {
        type: 'text' as const,
        text: environment(v) + ' · ' + code + '. ' + message + hint,
      },
    ],
  };
}
type Target = {
  accountId?: string;
  publicationId?: string;
  network?: string;
  scheduledAt?: string;
  scheduledAtOriginal?: string;
  timeZone?: string;
  status?: string;
  autonomy?: string;
  externalUrl?: string;
  warnings?: { code?: string }[];
  imageSource?: object;
  snapshot?: Target;
};
function describeTarget(row: Target) {
  const t = row.snapshot ?? row;
  const at = t.scheduledAt
    ? [t.scheduledAtOriginal, t.timeZone, t.scheduledAt]
    : [];
  const link = row.status === 'published' ? row.externalUrl : undefined;
  return [
    ...new Set(
      [
        t.network,
        t.accountId ?? t.publicationId,
        row.status ?? t.autonomy,
        ...at,
        t.warnings?.some((w) => w.code === 'media_resized')
          ? 'imagen reducida'
          : undefined,
        t.warnings?.some((w) => w.code === 'account_access_expires')
          ? 'la cuenta caduca antes de la hora: hay que reconectarla'
          : undefined,
        t.imageSource ? 'variante con aprobación humana' : undefined,
        link,
      ].filter(Boolean),
    ),
  ].join(' ');
}
function destinations(data: Payload): Target[] {
  for (const rows of [data.publications, data.results, data.targets]) {
    if (Array.isArray(rows)) return rows as Target[];
  }
  if (data.snapshot) return [data as Target];
  return [];
}
function nextStep(op: Operation, data: Payload) {
  if (op === 'validate_post')
    return 'Validación ' + String(data.decision) + '. Sin envío.';
  if (op === 'create_connect_link')
    return (
      'Abre el enlace privado para autorizar la cuenta. ' +
      String(data.connectUrl)
    );
  if (op === 'review_approval')
    return 'La persona revisora debe decidir en el enlace de revisión.';
  if (data.status === 'pending')
    return data.previousRemainsActive
      ? 'Revisión pendiente. El envío anterior sigue vigente.'
      : 'Pendiente de aprobación humana.';
  if (['publish', 'publish_post', 'schedule_post'].includes(op))
    return 'Solicitud aceptada. Falta la confirmación de cada red.';
  if (op === 'prepare_image_variant')
    return 'Variante temporal. Usa su mediaId. El envío exigirá aprobación humana.';
  if (op === 'copy_media')
    return 'Copia temporal en la marca de destino. Usa su mediaId.';
  if (op === 'update_media')
    return data.saved
      ? 'Imagen guardada en la biblioteca.'
      : 'Imagen temporal. Caduca si no se usa.';
  if (op === 'create_post' || op === 'update_post') return 'Borrador guardado.';
  return '';
}
function summary(op: Operation, data: Payload) {
  if (Array.isArray(data.data)) {
    const rows = data.data as Target[];
    const items =
      op === 'list_publications' ? rows.slice(0, 10).map(describeTarget) : [];
    return [
      rows.length + ' resultados.',
      ...items,
      rows.some((t) => t.status === 'unknown') ? uncertain : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  const targets = destinations(data);
  const warning =
    data.status === 'unknown' || targets.some((t) => t.status === 'unknown');
  return (
    [
      nextStep(op, data),
      data.snapshot ? undefined : data.status,
      ...targets.slice(0, 10).map(describeTarget),
      warning ? uncertain : '',
    ]
      .filter(Boolean)
      .join(' ') || 'Operación completada.'
  );
}
const uncertain =
  'Resultado incierto. Pide al usuario que compruebe la cuenta. No repitas el envío.';
export function result(v: DirectoryView, data: Payload, op?: Operation) {
  const label = typeof data.brandId === 'string' ? 'Marca ' + data.brandId : '';
  const detail = op
    ? summary(op, data)
    : Array.isArray(data.data)
      ? data.data.length + ' resultados.'
      : 'Consulta completada.';
  return {
    structuredContent: data,
    content: [
      {
        type: 'text' as const,
        text: [environment(v), label, detail].filter(Boolean).join(' · '),
      },
    ],
  };
}
