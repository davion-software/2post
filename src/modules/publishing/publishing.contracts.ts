import { z } from 'zod';
import { invalidFields } from './errors.contracts.js';
const id = z.uuid();
export const networks = ['x', 'bluesky', 'linkedin'] as const;
export const levels = ['draft_only', 'approval_required', 'direct'] as const;
export const behaviors = [
  'success',
  'fail_permanent',
  'fail_retryable_then_success',
  'rate_limited',
  'timeout_unknown',
  'processing',
  'reconnect_required',
] as const;
export const states = [
  'queued',
  'scheduled',
  'publishing',
  'retry_scheduled',
  'unknown',
  'published',
  'failed',
  'cancelled',
  'missed',
] as const;
const level = z.enum(levels);
const network = z.enum(networks);
const version = z.number().int().positive();
const text = z
  .string()
  .max(30000)
  .refine((s) => !s.includes('\0') && !/[\ud800-\udfff]/u.test(s));
const altText = z
  .string()
  .refine((v) => Array.from(v).length <= 1000 && !/[\0\ud800-\udfff]/u.test(v))
  .optional();
export const mimeTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
const mimeType = z.enum(mimeTypes);
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\p{Cc}\ud800-\udfff]/u.test(v));
const imageName = label(120);
const imageTag = label(40).toLowerCase();
const side = z.int().min(1).max(20000);
const imageChanges = z.strictObject({
  mimeType: mimeType.optional(),
  maxWidth: side.optional(),
  maxHeight: side.optional(),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});
export type ImageChanges = z.infer<typeof imageChanges>;
const mediaRef = z.strictObject({ mediaId: id, altText });
export type MediaRef = z.infer<typeof mediaRef>;
export type ImageInfo = {
  mediaId: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  mimeType: (typeof mimeTypes)[number];
};
const fields = z.strictObject({
  text,
  media: z.array(mediaRef).max(1).optional(),
});
const variant = fields.partial();
const prepared = z.strictObject({ accountId: id, content: variant.optional() });
const date = z.string().max(50);
const timing = {
  scheduledAt: date.optional(),
  timeZone: z.string().min(1).max(80).optional(),
};
const selected = z.strictObject({
  accountId: id.optional(),
  network: network.optional(),
  content: variant.optional(),
  ...timing,
  scheduledAt: date.nullable().optional(),
});
export const draftSchema = z.strictObject({
  brandId: id,
  content: fields,
  overrides: z
    .strictObject({
      x: variant.optional(),
      linkedin: variant.optional(),
      bluesky: variant.optional(),
    })
    .optional(),
  targets: z.array(prepared).max(100).optional(),
});
const patch = draftSchema.omit({ brandId: true }).partial();
const plan = z.strictObject({
  ...timing,
  targets: z.array(selected).min(1).max(10),
  expectedXTotalMicros: z.number().int().nonnegative().optional(),
});
const direct = draftSchema.extend(plan.shape);
const send = plan.extend({
  postVersion: version,
  allowRepublish: z.boolean().optional(),
});
const reviewPlan = send.partial({ postVersion: true });
const list = z.strictObject({
  brandId: id.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
const filtered = list.extend({ network: network.optional() });
const posts = filtered.extend({
  status: z
    .enum([
      'draft',
      'publishing',
      'scheduled',
      'unknown',
      'published',
      'partially_published',
      'cancelled',
      'failed',
    ])
    .optional(),
});
const approvals = list.extend({
  status: z
    .enum([
      'pending',
      'approved',
      'rejected',
      'withdrawn',
      'expired',
      'invalidated',
    ])
    .optional(),
});
const publications = filtered.extend({
  status: z.enum(states).optional(),
  postId: id.optional(),
  accountId: id.optional(),
});
export const policySchema = z.strictObject({
  default: level,
  accounts: z.record(id, level).optional(),
});
export const simulated = z.strictObject({
  brandId: id,
  network,
  behavior: z.enum(behaviors),
  name: z.string().trim().min(1).max(120).optional(),
});
const empty = z.strictObject({});
export type Draft = z.infer<typeof draftSchema>;
export type Plan = z.infer<typeof reviewPlan>;
export type Level = (typeof levels)[number];
export type Filter = Omit<z.infer<typeof publications>, 'status'> & {
  status?: string;
};
export type Policy = z.infer<typeof policySchema>;
export type Payload = Record<string, unknown>;
export type Endpoint = {
  method: string;
  path: string;
  schema: z.ZodObject;
  scope: string;
  tool?: string;
  idempotent?: boolean;
  status?: number;
  description: string;
};
const eventType = z.enum([
  'post.created',
  'publication.scheduled',
  'publication.queued',
  'publication.publishing',
  'publication.retry_scheduled',
  'publication.unknown',
  'publication.published',
  'publication.failed',
  'publication.cancelled',
  'publication.missed',
  'account.connected',
  'account.reconnect_required',
  'account.disconnected',
]);
const subscriptions = z.union([
  z.tuple([z.literal('*')]),
  z.array(eventType).min(1).max(14),
]);
const hookScope = 'webhooks:manage';
const hookPath = 'webhook-endpoints/:endpointId';
const navigation = {
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
};
const transferPath = 'brand-transfers/:transferId';
export const endpoints = {
  create_webhook: {
    method: 'POST',
    path: 'webhook-endpoints',
    scope: hookScope,
    status: 201,
    schema: z.strictObject({
      brandId: id,
      url: z.url().max(2048),
      events: subscriptions,
    }),
    description:
      'Registra un receptor HTTPS. El secreto se muestra una vez. Repetir la misma clave devuelve 409 webhook_already_created con details.endpointId.',
  },
  list_webhooks: {
    method: 'GET',
    path: 'webhook-endpoints',
    scope: hookScope,
    schema: z.strictObject({ brandId: id.optional(), ...navigation }),
    description: 'Lista receptores autorizados.',
  },
  get_webhook: {
    method: 'GET',
    path: hookPath,
    scope: hookScope,
    schema: empty,
    description: 'Consulta el estado del receptor.',
  },
  update_webhook: {
    method: 'PATCH',
    path: hookPath,
    scope: hookScope,
    schema: z.strictObject({
      status: z.enum(['paused', 'active']).optional(),
      events: subscriptions.optional(),
    }),
    description: 'Pausa, reactiva o modifica los eventos con If-Match.',
  },
  delete_webhook: {
    method: 'DELETE',
    path: hookPath,
    scope: hookScope,
    schema: empty,
    description: 'Revoca el receptor y cancela las entregas pendientes.',
  },
  rotate_webhook: {
    method: 'POST',
    path: hookPath + '/rotate-secret',
    scope: hookScope,
    schema: empty,
    description: 'Genera un secreto nuevo con 24 horas de firma doble.',
  },
  list_deliveries: {
    method: 'GET',
    path: hookPath + '/deliveries',
    scope: hookScope,
    schema: z.strictObject({ ...navigation, eventId: id.optional() }),
    description: 'Consulta entregas e intentos del receptor.',
  },
  replay_event: {
    method: 'POST',
    path: hookPath + '/replay',
    scope: hookScope,
    schema: z.strictObject({ eventId: id }),
    idempotent: true,
    status: 201,
    description: 'Reenvía un evento ya suscrito sin repetir el envío social.',
  },
  list_events: {
    method: 'GET',
    path: 'events',
    scope: 'publications:read',
    schema: z.strictObject({
      type: eventType.optional(),
      after: z.string().max(200).optional(),
      limit: navigation.limit,
      brandId: id.optional(),
    }),
    description:
      'Recupera eventos de los últimos 30 días. Usa checkpoint como after.',
  },
  get_event: {
    method: 'GET',
    path: 'events/:eventId',
    scope: 'publications:read',
    schema: empty,
    description: 'Consulta un evento por ID.',
  },
  propose_transfer: {
    method: 'POST',
    path: 'brand-transfers',
    scope: 'brands:manage',
    schema: z.strictObject({
      brandId: id,
      destinationWorkspaceId: id,
      operationId: id,
    }),
    status: 201,
    description:
      'Congela la marca y presenta el inventario al titular de destino. Conserva operationId e Idempotency-Key al repetir la propuesta.',
  },
  get_transfer: {
    method: 'GET',
    path: transferPath,
    scope: 'brands:manage',
    schema: empty,
    description: 'Consulta un inventario como titular.',
  },
  accept_transfer: {
    method: 'POST',
    path: transferPath + '/accept',
    scope: 'brands:manage',
    schema: z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/) }),
    description: 'Acepta la huella del inventario como titular de destino.',
  },
  abort_transfer: {
    method: 'POST',
    path: transferPath + '/abort',
    scope: 'brands:manage',
    schema: empty,
    description: 'Retira la solicitud antes del cambio de titular.',
  },
  brand_history: {
    method: 'GET',
    path: 'brands/:brandId/history',
    scope: 'posts:read',
    schema: z.strictObject(navigation),
    description:
      'Historial editorial de solo lectura importado de una transferencia.',
  },
  upload_image: {
    method: 'POST',
    path: 'media',
    scope: 'posts:write',
    status: 201,
    schema: z.strictObject({
      brandId: id,
      mimeType,
      dataBase64: z.string().min(1),
      altText,
    }),
    description:
      'Prepara una imagen privada de la marca. MCP admite hasta 2 MiB en base64. Admite JPEG de hasta 25 megapíxeles, PNG de 16 y WebP de 12,5, u 8 sin pérdida. Si pesa demasiado para 2post o para una red, se reducen sus dimensiones sin recortar. validate_post lo indica en warnings. Repite idempotencyKey para recuperar la misma carga. Usa mediaId para adjuntarla.',
  },
  import_image: {
    method: 'POST',
    path: 'media',
    scope: 'posts:write',
    status: 201,
    schema: z.strictObject({
      brandId: id,
      sourceUrl: z.string().min(1).max(2048),
      altText,
    }),
    description:
      'Descarga una imagen de una URL HTTPS pública y la prepara como upload_image. Admite JPEG, PNG y WebP de hasta 5 MiB. La URL debe abrir la imagen sin iniciar sesión, no la página que la muestra. Se descarga una sola vez. Repite idempotencyKey para recuperar la misma imagen. Usa mediaId para adjuntarla.',
  },
  get_media: {
    method: 'GET',
    path: 'media/:mediaId',
    scope: 'posts:read',
    schema: empty,
    description: 'Consulta el tamaño, hash y retención de una imagen.',
  },
  list_media: {
    method: 'GET',
    path: 'media',
    scope: 'posts:read',
    schema: z.strictObject({
      brandId: id,
      saved: z.boolean().optional(),
      q: imageName.optional(),
      tag: imageTag.optional(),
      mimeType: mimeType.optional(),
      ...navigation,
    }),
    description:
      'Lista la biblioteca de imágenes de una marca, de la más reciente a la más antigua. q busca en el nombre sin distinguir mayúsculas ni tildes. Usa saved=false para ver las temporales, que caducan.',
  },
  update_media: {
    method: 'PATCH',
    path: 'media/:mediaId',
    scope: 'posts:write',
    schema: z.strictObject({
      saved: z.boolean().optional(),
      name: imageName.nullable().optional(),
      tags: z.array(imageTag).max(20).optional(),
    }),
    description:
      'Guarda una imagen en la biblioteca con saved=true para que no caduque, o la retira con saved=false. Cambia también su nombre y etiquetas. tags sustituye la lista completa. No modifica la imagen ni los envíos que la usan.',
  },
  prepare_image_variant: {
    method: 'POST',
    path: 'media/:mediaId/variants',
    scope: 'posts:write',
    status: 201,
    idempotent: true,
    schema: imageChanges,
    description:
      'Crea otra versión de una imagen con menos dimensiones o en otro formato, sin recortar ni ampliar. Úsala solo si el usuario la pide o si la imagen no sirve para una red, por ejemplo WebP en LinkedIn. Devuelve otro mediaId y no cambia la original ni los borradores. background, en formato #RRGGBB, rellena la transparencia al convertir a JPEG. Todo envío con una variante exige aprobación humana, aunque el agente publique directamente.',
  },
  copy_media: {
    method: 'POST',
    path: 'media/:mediaId/copies',
    scope: 'media:export',
    status: 201,
    idempotent: true,
    schema: z.strictObject({
      destinationBrandId: id,
      includeSources: z.boolean().optional(),
    }),
    description:
      'Copia una imagen a otra marca del mismo entorno, incluso de otro espacio. Exige posts:read y media:export en la marca de origen y posts:write en la de destino. La copia tiene su propio mediaId, nace temporal, no lleva nombre ni etiquetas y ocupa almacenamiento en el espacio de destino. Dentro de la misma marca reutiliza el mediaId. Copiar una variante exige includeSources: true y copia también su imagen de partida.',
  },
  list_networks: {
    method: 'GET',
    path: 'networks',
    scope: 'accounts:read',
    schema: empty,
    description: 'Redes disponibles y límites de texto e imagen.',
  },
  create_connect_link: {
    method: 'POST',
    path: 'accounts/connect',
    scope: 'accounts:manage',
    schema: z.strictObject({
      brandId: id,
      network,
      accountType: z.enum(['personal', 'organization']).optional(),
      reconnectAccountId: id.optional(),
    }),
    status: 201,
    description:
      'Crea un enlace de consentimiento privado de un solo uso para la persona titular de la cuenta.',
  },
  get_connect_session: {
    method: 'GET',
    path: 'connect-sessions/:sessionId',
    scope: 'accounts:read',
    schema: empty,
    description: 'Consulta la conexión sin exponer credenciales.',
  },
  disconnect_account: {
    method: 'DELETE',
    path: 'accounts/:accountId',
    scope: 'accounts:manage',
    schema: empty,
    description:
      'Desconecta la cuenta local y cancela los destinos pendientes.',
  },
  create_test_account: {
    method: 'POST',
    path: 'test/accounts',
    scope: 'accounts:manage',
    schema: simulated,
    status: 201,
    description: 'Crea una cuenta simulada.',
  },
  get_account: {
    method: 'GET',
    path: 'accounts/:accountId',
    scope: 'accounts:read',
    schema: empty,
    description: 'Consulta una cuenta.',
  },
  set_default: {
    method: 'PATCH',
    path: 'accounts/:accountId',
    scope: 'accounts:manage',
    schema: z.strictObject({ isDefault: z.literal(true) }),
    description: 'Cambia la cuenta predeterminada.',
  },
  get_autonomy: {
    method: 'GET',
    path: 'brands/:brandId/autonomy/:agentId',
    scope: 'autonomy:manage',
    schema: empty,
    description: 'Consulta la autonomía de un agente.',
  },
  set_autonomy: {
    method: 'PUT',
    path: 'brands/:brandId/autonomy/:agentId',
    scope: 'autonomy:manage',
    schema: policySchema,
    description: 'Define la autonomía por marca y sus excepciones.',
  },
  create_post: {
    method: 'POST',
    path: 'posts',
    scope: 'posts:write',
    schema: draftSchema,
    status: 201,
    description: 'Guarda un borrador sin enviarlo.',
  },
  update_post: {
    method: 'PATCH',
    path: 'posts/:postId',
    scope: 'posts:write',
    schema: patch,
    description: 'Sustituye las secciones indicadas del borrador.',
  },
  set_post_retention: {
    method: 'PATCH',
    path: 'posts/:postId/retention',
    scope: 'posts:write',
    schema: z.strictObject({ archiveAfter90Days: z.boolean() }),
    description:
      'Autoriza o revoca el archivo automático 90 días después del último destino finalizado. Solo admite la clave administrativa del espacio titular.',
  },
  delete_post: {
    method: 'DELETE',
    path: 'posts/:postId',
    scope: 'posts:write',
    schema: empty,
    description: 'Borra un borrador sin publicaciones.',
  },
  list_posts: {
    method: 'GET',
    path: 'posts',
    scope: 'posts:read',
    schema: posts,
    description: 'Lista publicaciones editoriales visibles.',
  },
  get_post: {
    method: 'GET',
    path: 'posts/:postId',
    scope: 'posts:read',
    schema: empty,
    description: 'Recupera el borrador y los destinos preparados.',
  },
  validate_post: {
    method: 'POST',
    path: 'posts/:postId/validate',
    scope: 'posts:read',
    schema: reviewPlan,
    description: 'Previsualiza un borrador o un envío directo sin efectos.',
  },
  validate_direct: {
    method: 'POST',
    path: 'publish/validate',
    scope: 'posts:write',
    schema: direct,
    description: 'Previsualiza un envío directo sin efectos.',
  },
  publish_post: {
    method: 'POST',
    path: 'posts/:postId/publish',
    scope: 'publish',
    schema: send,
    status: 202,
    idempotent: true,
    description: 'Solicita el envío inmediato del contenido final.',
  },
  schedule_post: {
    method: 'POST',
    path: 'posts/:postId/schedule',
    scope: 'schedule',
    schema: send,
    status: 202,
    idempotent: true,
    description:
      'Programa el contenido final. Permite combinar destinos inmediatos y programados.',
  },
  publish: {
    method: 'POST',
    path: 'publish',
    scope: 'posts:write',
    schema: direct,
    status: 202,
    idempotent: true,
    description:
      'Crea y solicita un envío de texto. Usa solo con orden explícita y destinos confirmados.',
  },
  cancel_publication: {
    method: 'POST',
    path: 'publications/:publicationId/cancel',
    scope: 'cancel',
    schema: empty,
    idempotent: true,
    description: 'Cancela un destino si el worker aún no lo ha reclamado.',
  },
  cancel_post: {
    method: 'POST',
    path: 'posts/:postId/cancel',
    scope: 'cancel',
    schema: empty,
    idempotent: true,
    description:
      'Solicita la cancelación de cada destino autorizado del conjunto.',
  },
  update_scheduled_publication: {
    method: 'PATCH',
    path: 'publications/:publicationId',
    scope: 'reschedule',
    schema: z.strictObject({
      ...timing,
      scheduledAt: date,
      content: fields.optional(),
      expectedXTotalMicros: z.number().int().nonnegative().optional(),
    }),
    description:
      'Reprograma un destino antes del primer intento. Un cambio pendiente mantiene vigente el envío anterior.',
  },
  retry_publication: {
    method: 'POST',
    path: 'publications/:publicationId/retry',
    scope: 'retry',
    schema: z.strictObject({
      acknowledgeDuplicateRisk: z.literal(true).optional(),
      reason: z.string().trim().min(1).max(500).optional(),
    }),
    idempotent: true,
    description:
      'Reintenta un fallo confirmado o una programación omitida. Nunca reintenta un resultado incierto por MCP.',
  },
  resolve_publication: {
    method: 'POST',
    path: 'publications/:publicationId/resolve',
    scope: 'keys:manage',
    schema: z.strictObject({
      outcome: z.enum(['published', 'not_published']),
      reason: z.string().trim().min(1).max(500),
      evidence: z.string().trim().min(1).max(500).optional(),
      externalId: z.string().trim().min(1).max(300).optional(),
      externalUrl: z
        .url({ protocol: /^https$/ })
        .max(2048)
        .optional(),
    }),
    idempotent: true,
    description: 'Resuelve un resultado incierto con evidencia verificable.',
  },
  list_publications: {
    method: 'GET',
    path: 'publications',
    scope: 'publications:read',
    schema: publications,
    description: 'Lista los envíos aceptados.',
  },
  get_publication: {
    method: 'GET',
    path: 'publications/:publicationId',
    scope: 'publications:read',
    schema: empty,
    description: 'Consulta el estado y el contenido fijado para un destino.',
  },
  list_approvals: {
    method: 'GET',
    path: 'approvals',
    scope: 'approvals:read',
    schema: approvals,
    description: 'Lista las solicitudes de aprobación.',
  },
  get_approval: {
    method: 'GET',
    path: 'approvals/:approvalId',
    scope: 'approvals:read',
    schema: empty,
    description: 'Consulta la revisión del lote y su decisión.',
  },
  review_approval: {
    method: 'POST',
    path: 'approvals/:approvalId/review',
    scope: 'approvals:review',
    schema: empty,
    idempotent: true,
    description: 'Abre la revisión para una persona. El agente no decide.',
  },
  withdraw_approval: {
    method: 'POST',
    path: 'approvals/:approvalId/withdraw',
    scope: 'publish',
    schema: empty,
    idempotent: true,
    description: 'Retira una solicitud de aprobación pendiente.',
  },
} satisfies Record<string, Endpoint>;
export type Operation = keyof typeof endpoints;
export const operations = Object.keys(endpoints) as Operation[];
const clientInfo = z.strictObject({
  name: z.string(),
  version: z.string(),
  selfReported: z.literal(true),
});
export type RequestContext = {
  requestId: string;
  client?: z.infer<typeof clientInfo>;
  key: string;
  workspaceId?: string;
  channel: 'rest' | 'mcp';
  origin: string;
};
export type PublishingRequest = {
  op: Operation;
  params: Record<string, string>;
  body: Payload;
  idempotencyKey?: string;
  expectedVersion?: number;
};
export type PublishingCommand<K extends Operation = Operation> = {
  [O in K]: Omit<PublishingRequest, 'op' | 'body'> & {
    op: O;
    body: z.output<(typeof endpoints)[O]['schema']>;
  };
}[K];
export function parseCommand(c: PublishingRequest): PublishingCommand {
  const parsed = endpoints[c.op].schema.safeParse(c.body);
  if (!parsed.success) {
    if (c.op === 'upload_image') fail('media_invalid');
    const path = parsed.error.issues[0]?.path;
    const details = { fields: invalidFields(parsed.error.issues) };
    if (path?.includes('scheduledAt'))
      fail('scheduled_at_invalid', 422, details);
    if (path?.includes('media')) fail('media_invalid', 422, details);
    fail('invalid_request', 422, details);
  }
  return { ...c, body: parsed.data } as PublishingCommand;
}
export type ImageUpload = PublishingRequest & { op: 'upload_image' };
export type PublishingInput =
  | PublishingRequest
  | {
      op: 'upload_image';
      read: () => Promise<ImageUpload>;
    };
export abstract class Publishing {
  abstract execute(
    context: RequestContext,
    command: PublishingInput,
  ): Promise<{ status: number; data: Payload }>;
}

export class PublishingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: Payload,
    readonly scope?: string,
  ) {
    super(code);
  }
}
export const maxImageBytes = 5 * 1024 * 1024;
export const idempotencyKeyFormat = /^[!-~]{16,128}$/;
export function fail(code: string, status = 422, details?: Payload): never {
  throw new PublishingError(status, code, details);
}
export function requireScope(scope: string): never {
  throw new PublishingError(403, 'insufficient_scope', undefined, scope);
}

const imageInfo = z.strictObject({
  mediaId: id,
  width: version,
  height: version,
  bytes: version,
  mimeType,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const reducedImage = imageInfo.omit({ mediaId: true, mimeType: true });
// Copia más pequeña para las redes donde no cabe la imagen preparada.
export type StoredImage = ImageInfo & {
  reduced?: z.infer<typeof reducedImage>;
  // Imagen de partida, si es una variante.
  source?: ImageInfo;
};
const snapshot = z.looseObject({
  image: imageInfo.optional(),
  imageSource: imageInfo.optional(),
  approvalReason: z.literal('media_variant').optional(),
  accountId: id,
  network,
  content: fields,
  autonomy: level,
  scheduledAt: z.iso.datetime().nullable(),
  scheduledAtOriginal: date.nullable(),
  timeZone: z.string().nullable(),
  contentSource: z.strictObject({ text: z.string(), media: z.string() }),
  requiresApproval: z.boolean(),
  errors: z.array(z.looseObject({ code: z.string() })),
});
const nonnegative = z.int().nonnegative();
export const storedSnapshot = snapshot
  .extend({
    index: nonnegative,
    accountName: z.string(),
    accountVersion: version,
    action: z.string(),
    policyVersion: nonnegative,
    grantIds: z.array(id),
    content: fields.required({ media: true }),
    includedUnits: nonnegative,
    costClass: z.string().optional(),
    xChargeMicros: nonnegative.optional(),
    simulatedXChargeMicros: nonnegative.optional(),
    priceVersion: z.string().optional(),
    warnings: z.array(z.unknown()),
  })
  .refine(
    (t) =>
      t.image?.mediaId === t.content.media[0]?.mediaId &&
      (t.network !== 'x' || t.simulatedXChargeMicros !== undefined),
  );
export const storedIntent = z.strictObject({
  postId: id,
  postVersion: version,
  plan: reviewPlan,
  targets: z.array(storedSnapshot).min(1),
  operation: z.enum(operations),
  mutation: z
    .strictObject({ id, version, body: z.record(z.string(), z.unknown()) })
    .optional(),
});
const executionError = z.strictObject({
  code: z.string(),
  message: z.string(),
  attribution: z.string().nullable(),
  retryable: z.boolean(),
  occurredAt: z.iso.datetime(),
});
const publication = z.looseObject({
  id,
  accountId: id,
  postId: id,
  brandId: id,
  network,
  status: z.string(),
  version,
  snapshot,
  attempts: z.array(
    z.looseObject({
      id,
      generation: version,
      claimedAt: z.iso.datetime(),
      dispatchStartedAt: z.iso.datetime().nullable(),
      outcome: z.string().nullable(),
      error: executionError.nullish(),
    }),
  ),
  submissionGeneration: version,
  contentVersion: version,
  late: z.boolean(),
  lateBySeconds: z.number().int(),
  duplicateRiskAcknowledged: z.boolean(),
  executionPhase: z.string().nullable(),
  nextAttemptAt: z.iso.datetime().nullable(),
  scheduledAt: z.iso.datetime().nullable(),
  // Ausentes en respuestas de idempotencia guardadas antes de estos campos.
  publishedAt: z.iso.datetime().nullish(),
  lastError: executionError.nullish(),
  // Solo si el resultado es incierto. Indica si 2post puede buscar la publicación en la red.
  reconciliation: z.strictObject({ status: z.string() }).nullish(),
});
const mutationResult = z.looseObject({
  status: z.string(),
  id: id.optional(),
  approvalId: id.nullish(),
  version: version.optional(),
  duplicateRiskAcknowledged: z.boolean().optional(),
  snapshot: snapshot.optional(),
});
const post = z.looseObject({
  ...draftSchema.shape,
  archiveAfter90Days: z.boolean().optional(),
  id,
  version,
  status: z.string(),
  needsAttention: z.boolean(),
  publicationCounts: z.record(z.string(), z.number()),
  publications: z.array(
    z.looseObject({ id, status: z.string(), accountId: id }),
  ),
});
const account = z.looseObject({
  id,
  brandId: id,
  network,
  isDefault: z.boolean(),
  accountType: z.string(),
  version,
});
const approval = z.looseObject({
  id,
  postId: id,
  brandId: id,
  status: z.string(),
  expiresAt: z.iso.datetime(),
  targets: z.array(snapshot),
});
const nextCursor = z.string().nullable();
const targetList = z.array(snapshot);
const report = z.looseObject({
  brandId: id,
  postVersion: version.nullable(),
  decision: z.enum(['blocked', 'approval_required', 'direct']),
  targets: targetList,
  xTotalMicros: z.number(),
  includedUnitsTotal: z.number(),
});
const receipt = z.looseObject({
  brandId: id,
  postId: id,
  postVersion: version,
  approvalId: id.optional(),
  status: z.literal('pending').optional(),
  targets: targetList.optional(),
  expiresAt: z.iso.datetime().optional(),
  // Durante siete días todavía pueden reproducirse respuestas anteriores al worker.
  publications: z
    .array(
      publication.partial({
        submissionGeneration: true,
        contentVersion: true,
        late: true,
        lateBySeconds: true,
        duplicateRiskAcknowledged: true,
      }),
    )
    .optional(),
});
const decision = z.looseObject({
  approvalId: id,
  status: z.string(),
  reviewUrl: z.string().optional(),
});
const policy = z.looseObject({
  ...policySchema.shape,
  agentId: id,
  brandId: id,
  version: z.number().int(),
});
const imageSchema = imageInfo.extend({
  brandId: id,
  workspaceId: id,
  environment: z.enum(['test', 'live']),
  type: z.literal('image'),
  status: z.literal('ready'),
  saved: z.boolean(),
  name: z.string().optional(),
  // Los recibos anteriores a la biblioteca no las incluyen.
  tags: z.array(z.string()).default([]),
  version,
  metadataStripped: z.literal(true),
  resizedFrom: z.strictObject({ width: version, height: version }).optional(),
  reduced: reducedImage.optional(),
  sourceMediaId: id.optional(),
  transform: imageChanges.optional(),
  altText,
  expiresAt: z.iso.datetime().nullable(),
  retentionReasons: z.array(z.string()),
});
const publicScope = {
  id,
  brandId: id,
  workspaceId: id,
  environment: z.enum(['test', 'live']),
};
const hookView = z.strictObject({
  ...publicScope,
  url: z.string(),
  events: subscriptions,
  status: z.enum(['active', 'paused', 'revoked', 'disabled']),
  createdAt: z.iso.datetime(),
  version,
  overlapUntil: z.iso.datetime().nullable(),
  failedSince: z.iso.datetime().nullable(),
});
const issuedHook = hookView.extend({ secret: z.string() });
const eventView = z.strictObject({
  ...publicScope,
  type: eventType,
  apiVersion: z.literal('v1'),
  createdAt: z.iso.datetime(),
  actor: z.strictObject({
    type: z.enum(['api_key', 'connect_session', 'system', 'operator']),
    apiKeyId: id.optional(),
    agentId: id.optional(),
    client: clientInfo.optional(),
    channel: z.string().optional(),
  }),
  data: z.strictObject({ object: z.looseObject({ id, version }) }),
});
const deliveryView = z.strictObject({
  id,
  endpointId: id,
  eventId: id,
  status: z.string(),
  attemptCount: z.number(),
  replayNumber: z.number(),
  createdAt: z.iso.datetime(),
  deliveredAt: z.iso.datetime().nullable(),
  nextAttemptAt: z.iso.datetime().nullable(),
  attempts: z.array(
    z.strictObject({
      ordinal: version,
      createdAt: z.iso.datetime(),
      finishedAt: z.iso.datetime().nullable(),
      result: z.string(),
      httpStatus: z.number().nullable(),
    }),
  ),
});
const transferView = z.strictObject({
  ...publicScope,
  destinationId: id,
  destinationWorkspaceId: id,
  manifest: z.record(z.string(), z.unknown()),
  digest: z.string(),
  status: z.string(),
});
export const results: Record<Operation, z.ZodObject> = {
  create_webhook: issuedHook,
  rotate_webhook: issuedHook,
  delete_webhook: hookView,
  get_webhook: hookView,
  update_webhook: hookView,
  list_webhooks: z.strictObject({ data: z.array(hookView), nextCursor }),
  list_deliveries: z.strictObject({ data: z.array(deliveryView), nextCursor }),
  replay_event: deliveryView,
  list_events: z.strictObject({
    data: z.array(eventView),
    nextCursor,
    checkpoint: z.string(),
  }),
  get_event: eventView,
  propose_transfer: transferView,
  get_transfer: transferView,
  accept_transfer: transferView,
  abort_transfer: transferView,
  brand_history: z.strictObject({
    data: z.array(
      z.strictObject({
        id,
        kind: z.string(),
        data: z.record(z.string(), z.unknown()),
        createdAt: z.iso.datetime(),
      }),
    ),
    nextCursor,
  }),
  upload_image: imageSchema,
  import_image: imageSchema,
  get_media: imageSchema,
  list_media: z.strictObject({ data: z.array(imageSchema), nextCursor }),
  update_media: imageSchema,
  prepare_image_variant: imageSchema,
  copy_media: imageSchema.extend({ addedBytes: version.optional() }),
  list_networks: z.strictObject({
    data: z.array(
      z.looseObject({
        network,
        availability: z.enum(['test_only', 'available', 'unavailable']),
      }),
    ),
    nextCursor,
  }),
  create_connect_link: z.strictObject({
    id,
    connectUrl: z.url(),
    expiresAt: z.iso.datetime(),
  }),
  get_connect_session: z.strictObject({
    id,
    status: z.enum(['pending', 'completed', 'expired', 'failed']),
    accountId: id.optional(),
    error: z.string().optional(),
    expiresAt: z.iso.datetime(),
  }),
  disconnect_account: z.strictObject({
    id,
    status: z.literal('disconnected'),
    revocation: z.literal('local_only'),
    cancelled: z.number().int(),
  }),
  create_test_account: account,
  get_account: account,
  set_default: account,
  get_autonomy: policy,
  set_autonomy: policy,
  create_post: post,
  update_post: post,
  set_post_retention: z.strictObject({
    id,
    version,
    archiveAfter90Days: z.boolean(),
  }),
  get_post: post,
  delete_post: z.strictObject({ id, deleted: z.literal(true) }),
  list_posts: z.strictObject({ data: z.array(post), nextCursor }),
  validate_direct: report,
  validate_post: report,
  publish: receipt,
  publish_post: receipt,
  schedule_post: receipt,
  cancel_publication: mutationResult,
  update_scheduled_publication: mutationResult,
  retry_publication: mutationResult,
  cancel_post: z.strictObject({
    postId: id,
    results: z.array(z.looseObject({ publicationId: id, status: z.string() })),
  }),
  resolve_publication: publication,
  get_publication: publication,
  list_publications: z.strictObject({ data: z.array(publication), nextCursor }),
  list_approvals: z.strictObject({ data: z.array(approval), nextCursor }),
  get_approval: approval,
  review_approval: decision,
  withdraw_approval: decision,
};
export const submissionResult = z.union([
  receipt.required({ publications: true }),
  receipt.required({
    approvalId: true,
    status: true,
    targets: true,
    expiresAt: true,
  }),
]);
