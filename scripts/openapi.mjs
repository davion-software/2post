import {
  endpoints,
  operations,
  results,
  submissionResult,
} from '../dist/modules/publishing/publishing.contracts.js';
import { errorMessage } from '../dist/modules/publishing/errors.contracts.js';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  contextSchema,
  contextErrorSchema,
  accountsSchema,
  brandsSchema,
  brandSchema,
  workspacesSchema,
  accountFilters,
  pageSchema,
  issueSchema,
  grantSchema,
  named,
} from '../dist/modules/identity/interfaces/context.schemas.js';
import {
  liveSchema,
  readySchema,
  unavailableSchema,
} from '../dist/modules/operations/interfaces/health.schemas.js';
import { errorExamples, requestExamples } from './lib/openapi-examples.mjs';
import { isMain, root } from './lib/runtime.mjs';

/** @param {string} description @param {z.ZodType} schema */
function response(description, schema) {
  return {
    description,
    content: {
      'application/json': {
        schema: z.toJSONSchema(schema, { target: 'draft-2020-12' }),
      },
    },
  };
}
/** @param {string} description @param {keyof typeof errorExamples} status */
function errorResponse(description, status) {
  const [type, code, details] = errorExamples[status];
  const example = {
    error: {
      type,
      code,
      message: errorMessage(code),
      retryable: status === 429 || status === 503,
      ...(details ? { details } : {}),
      requestId: 'req_ejemplo',
    },
  };
  const { content, ...rest } = response(description, contextErrorSchema);
  return {
    ...rest,
    content: {
      'application/json': { ...content['application/json'], example },
    },
  };
}
/** @param {z.ZodObject} schema */
const queryParameters = (schema) =>
  Object.entries(schema.shape).map(([name, field]) => ({
    name,
    in: 'query',
    schema: z.toJSONSchema(/** @type {z.ZodType} */ (field), { io: 'input' }),
  }));
/** @param {boolean} required */
const idempotencyHeader = (required) => ({
  name: 'Idempotency-Key',
  in: 'header',
  required,
  schema: { type: 'string', minLength: 16, maxLength: 128 },
});
/** @type {Record<string, [summary: string, query?: z.ZodObject]>} */
const administration = {
  getCurrentContext: [
    'Consulta la identidad, el entorno y los permisos de la clave.',
  ],
  listWorkspaces: ['Lista los espacios autorizados.', pageSchema],
  listAccounts: ['Lista las cuentas autorizadas.', accountFilters],
  listBrands: ['Lista las marcas autorizadas.', pageSchema],
  createBrand: ['Crea una marca en el espacio de la clave.'],
  getBrand: ['Consulta una marca.'],
  renameBrand: ['Cambia el nombre de una marca.'],
  listAgents: ['Lista los agentes del espacio.', pageSchema],
  createAgent: ['Crea un agente. Empieza sin permisos.'],
  disableAgent: ['Deshabilita un agente y todas sus claves.'],
  listKeys: ['Lista las claves del espacio, sin sus secretos.', pageSchema],
  issueKey: [
    'Emite una clave. El secreto se devuelve una sola vez. No admite Idempotency-Key: si pierdes la respuesta, revoca la clave y emite otra.',
  ],
  revokeKey: ['Revoca una clave.'],
  listGrants: ['Lista los permisos concedidos y recibidos.', pageSchema],
  createGrant: ['Concede una acción a un agente o a una agencia.'],
  revokeGrant: ['Retira un permiso.'],
};

/** @param {string} operationId @param {z.ZodType} schema @param {z.ZodType} [body] @param {number} [status] */
function operation(operationId, schema, body, status = 200) {
  const item =
    operationId.startsWith('getBrand') ||
    operationId.startsWith('rename') ||
    operationId.startsWith('disable') ||
    operationId.startsWith('revoke');
  const [summary, query] = administration[operationId] ?? [];
  const example = requestExamples[operationId];
  return {
    operationId,
    ...(summary ? { summary } : {}),
    security: [{ apiKey: [] }],
    parameters: [
      {
        name: 'X-Workspace-Id',
        in: 'header',
        schema: { type: 'string', format: 'uuid' },
      },
      ...(item
        ? [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
          ]
        : []),
      ...(operationId === 'renameBrand'
        ? [
            {
              name: 'If-Match',
              in: 'header',
              required: true,
              schema: { type: 'string' },
            },
          ]
        : []),
      ...(query ? queryParameters(query) : []),
      ...(['createBrand', 'createAgent', 'createGrant'].includes(operationId)
        ? [idempotencyHeader(false)]
        : []),
    ],
    ...(body
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: z.toJSONSchema(body, { io: 'input' }),
                ...(example ? { example } : {}),
              },
            },
          },
        }
      : {}),
    responses: {
      [status]: response('Operación completada', schema),
      ...(query ? { 400: errorResponse('Cursor inválido', 400) } : {}),
      401: errorResponse('Clave ausente, expirada o inválida', 401),
      403: errorResponse('Permiso insuficiente u origen no permitido', 403),
      404: errorResponse('Recurso no disponible', 404),
      409: errorResponse('Conflicto', 409),
      422: errorResponse('Solicitud inválida', 422),
      429: errorResponse('Límite de solicitudes alcanzado', 429),
      503: errorResponse('Servicio no disponible', 503),
      ...(operationId === 'renameBrand'
        ? {
            412: errorResponse('Versión obsoleta', 412),
            428: errorResponse('Falta If-Match', 428),
          }
        : {}),
    },
  };
}

const id = z.uuid();
/** @param {z.ZodType} item */
const page = (item) =>
  z.strictObject({ data: z.array(item), nextCursor: z.string().nullable() });
const dates = {
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: z.number().int(),
};
const environment = z.enum(['test', 'live']);
const nullableTime = z.iso.datetime().nullable();
const keyInfo = z.strictObject({
  id,
  name: z.string(),
  workspaceId: id,
  environment,
  agentId: id.nullable(),
  lookupPrefix: z.string(),
  lastFour: z.string(),
  expiresAt: nullableTime,
  revokedAt: nullableTime,
});
const agent = z.strictObject({
  id,
  environment,
  name: z.string(),
  homeWorkspaceId: id,
  status: z.enum(['active', 'disabled']),
  ...dates,
});
const grant = z.strictObject({
  id,
  workspaceId: id,
  environment,
  brandId: id.nullable(),
  accountId: id.nullable(),
  agentId: id.nullable(),
  agencyWorkspaceId: id.nullable(),
  parentGrantId: id.nullable(),
  createdByCredentialId: id,
  action: z.string(),
  autonomy: z.string(),
  expiresAt: nullableTime,
  revokedAt: nullableTime,
  ...dates,
});
const savedBrand = brandSchema.extend({
  ...dates,
  status: z.string(),
  lineageId: id,
});
/** @param {import('../dist/modules/publishing/publishing.contracts.js').Endpoint} endpoint */
function hasPayload(endpoint) {
  return (
    endpoint.method !== 'GET' && Object.keys(endpoint.schema.shape).length > 0
  );
}
const binary = { type: 'string', format: 'binary' };
const imageRequest = {
  required: true,
  content: {
    'application/json': {
      schema: z.toJSONSchema(
        endpoints.import_image.schema.omit({ brandId: true }),
        { io: 'input' },
      ),
      example: requestExamples.import_image,
    },
    'image/jpeg': { schema: binary },
    'image/png': { schema: binary },
    'image/webp': { schema: binary },
    'multipart/form-data': {
      schema: {
        type: 'object',
        required: ['file'],
        additionalProperties: false,
        properties: {
          file: binary,
          altText: { type: 'string', maxLength: 1000 },
        },
      },
    },
  },
};
function publishingPaths() {
  /** @type {Record<string, Record<string,unknown>>} */
  const paths = {};
  for (const op of operations) {
    // Comparte ruta con upload_image, que describe todos los cuerpos admitidos.
    if (op === 'import_image') continue;
    /** @type {import('../dist/modules/publishing/publishing.contracts.js').Endpoint} */
    const e = endpoints[op];
    const route = '/v1/' + e.path.replace(/:(\w+)/g, '{$1}');

    const hasBody = hasPayload(e);
    const common = operation(
      op,
      e.status === 202 ? submissionResult : results[op],
      hasBody ? e.schema : undefined,
      e.status ?? 200,
    );
    const params = Array.from(e.path.matchAll(/:(\w+)/g), (m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
    }));
    const queryParams = editorialQuery(e);
    const edit = ['PATCH', 'PUT'].includes(e.method);
    const entry = (paths[route] ??= {});
    const detail = {
      ...common,
      summary: e.description,
      'x-scope': e.scope,
      parameters: [
        ...common.parameters,
        ...params,
        ...queryParams,
        ...editorialHeaders(e, edit),
      ],
      responses: {
        ...common.responses,
        ...([
          'update_scheduled_publication',
          'cancel_publication',
          'retry_publication',
        ].includes(op)
          ? { 202: response('Pendiente de aprobación humana', results[op]) }
          : {}),
        400: errorResponse(
          'Petición inválida o clave de idempotencia ausente',
          400,
        ),
        ...(edit
          ? {
              412: errorResponse('Versión obsoleta', 412),
              428: errorResponse('Precondición obligatoria', 428),
            }
          : {}),
      },
    };
    entry[e.method.toLowerCase()] =
      op === 'upload_image'
        ? {
            ...detail,
            summary:
              'Prepara una imagen de hasta 5 MiB, enviada en binario o multipart, o descargada de sourceUrl.',
            requestBody: imageRequest,
            parameters: [
              ...detail.parameters,
              {
                name: 'brandId',
                in: 'query',
                required: true,
                schema: { type: 'string', format: 'uuid' },
              },
            ],
            responses: {
              ...detail.responses,
              413: errorResponse('Imagen demasiado grande', 413),
            },
          }
        : detail;
  }
  return paths;
}

// El orden agrupa la referencia por recorrido de uso.
const groups = {
  Contexto: ['me', 'workspaces'],
  Marcas: ['brands', 'brand-transfers'],
  Cuentas: ['networks', 'accounts', 'connect-sessions', 'test'],
  Imágenes: ['media'],
  Contenido: ['posts'],
  Envíos: ['publish', 'publications', 'approvals'],
  Eventos: ['events', 'webhook-endpoints'],
  Acceso: ['agents', 'api-keys', 'grants'],
  Servicio: ['health'],
};
const tags = Object.keys(groups).map((name) => ({ name }));
/** @template {object} T @param {T} paths @returns {T} */
function grouped(paths) {
  for (const [route, methods] of Object.entries(paths)) {
    const resource = route.replace('/v1/', '/').split('/')[1] ?? '';
    const group = Object.entries(groups).find(([, names]) =>
      names.includes(resource),
    );
    if (!group) throw new Error('Ruta sin grupo: ' + route);
    for (const item of Object.values(/** @type {object} */ (methods)))
      item.tags = [group[0]];
  }
  return paths;
}

// Describir solo las rutas que ya expone la aplicación compilada.
export const document = {
  openapi: '3.1.1',
  info: {
    title: '2post API',
    version: '0.3.0',
    description:
      'Publica y programa contenido en varias redes. Una clave 2p_test_ nunca publica en redes reales. Las listas devuelven 20 elementos por página, 100 como máximo: repite con nextCursor hasta que sea null.',
  },
  tags,
  components: {
    securitySchemes: {
      apiKey: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: '2p_<env>_<secret>',
      },
    },
  },
  webhooks: {
    publicEvent: {
      post: {
        operationId: 'receiveEvent',
        description:
          'Verifica HMAC-SHA256 del timestamp, punto y bytes originales. Confirma después de persistir y deduplica por evento.',
        parameters: ['2post-Signature', '2post-Event-Id'].map((name) => ({
          in: 'header',
          name,
          required: true,
          schema: { type: 'string' },
        })),
        requestBody: {
          required: true,
          content: response('Evento firmado', results.get_event).content,
        },
        responses: {
          '2XX': { description: 'Evento recibido o duplicado ya persistido.' },
        },
      },
    },
  },
  paths: grouped({
    ...publishingPaths(),
    '/v1/me': { get: operation('getCurrentContext', contextSchema) },
    '/v1/workspaces': { get: operation('listWorkspaces', workspacesSchema) },
    '/v1/accounts': { get: operation('listAccounts', accountsSchema) },
    '/v1/brands': {
      get: operation('listBrands', brandsSchema),
      post: operation('createBrand', savedBrand, named, 201),
    },
    '/v1/brands/{id}': {
      get: operation('getBrand', brandSchema),
      patch: operation('renameBrand', savedBrand, named),
    },
    '/v1/agents': {
      get: operation('listAgents', page(agent)),
      post: operation('createAgent', agent, named, 201),
    },
    '/v1/agents/{id}': {
      patch: operation(
        'disableAgent',
        agent,
        z.strictObject({ status: z.literal('disabled') }),
      ),
    },
    '/v1/api-keys': {
      get: operation('listKeys', page(keyInfo)),
      post: operation(
        'issueKey',
        keyInfo.extend({
          secret: z.string().describe('Se devuelve solo al emitir la clave.'),
        }),
        issueSchema,
        201,
      ),
    },
    '/v1/api-keys/{id}': {
      delete: operation('revokeKey', z.strictObject({ id, workspaceId: id })),
    },
    '/v1/grants': {
      get: operation('listGrants', page(grant)),
      post: operation('createGrant', grant, grantSchema, 201),
    },
    '/v1/grants/{id}': { delete: operation('revokeGrant', grant) },
    '/health/live': {
      get: {
        operationId: 'checkLiveness',
        summary: 'Indica si el proceso responde.',
        responses: { 200: response('API disponible', liveSchema) },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'checkReadiness',
        summary: 'Indica si la base de datos responde.',
        responses: {
          200: response('PostgreSQL disponible', readySchema),
          503: response('PostgreSQL no disponible', unavailableSchema),
        },
      },
    },
  }),
};

if (isMain(import.meta.url)) {
  await writeFile(
    resolve(root, 'dist/openapi.json'),
    JSON.stringify(document, null, 2) + '\n',
  );
}

/** @param {import('../dist/modules/publishing/publishing.contracts.js').Endpoint} e @param {boolean} edit */
function editorialHeaders(e, edit) {
  return [
    ...(e.idempotent ||
    (e.status === 201 && e.path !== 'accounts/connect') ||
    e.scope === 'reschedule'
      ? [idempotencyHeader(!!e.idempotent)]
      : []),
    ...(edit
      ? [
          {
            name: 'If-Match',
            in: 'header',
            required: e.method === 'PATCH',
            schema: { type: 'string' },
          },
        ]
      : []),
    ...(e.method === 'PUT'
      ? [
          {
            name: 'If-None-Match',
            in: 'header',
            description: 'Para la primera versión usa *.',
            schema: { type: 'string', const: '*' },
          },
        ]
      : []),
  ];
}

/** @param {import('../dist/modules/publishing/publishing.contracts.js').Endpoint} e */
function editorialQuery(e) {
  return e.method === 'GET' ? queryParameters(e.schema) : [];
}
