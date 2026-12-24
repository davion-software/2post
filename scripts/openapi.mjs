import {
  endpoints,
  operations,
  results,
  submissionResult,
} from '../dist/modules/publishing/publishing.contracts.js';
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
  issueSchema,
  grantSchema,
  named,
} from '../dist/modules/identity/interfaces/context.schemas.js';
import {
  liveSchema,
  readySchema,
  unavailableSchema,
} from '../dist/modules/operations/interfaces/health.schemas.js';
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

/** @param {string} operationId @param {z.ZodType} schema @param {z.ZodType} [body] @param {number} [status] */
function operation(operationId, schema, body, status = 200) {
  const item =
    operationId.startsWith('getBrand') ||
    operationId.startsWith('rename') ||
    operationId.startsWith('disable') ||
    operationId.startsWith('revoke');
  return {
    operationId,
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
      ...(operationId === 'listAccounts'
        ? [
            {
              name: 'brandId',
              in: 'query',
              schema: { type: 'string', format: 'uuid' },
            },
            ...['network', 'accountType', 'status'].map((name) => ({
              name,
              in: 'query',
              schema: { type: 'string' },
            })),
          ]
        : []),
    ],
    ...(body
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: z.toJSONSchema(body, { io: 'input' }),
              },
            },
          },
        }
      : {}),
    responses: {
      [status]: response('Operación completada', schema),
      401: response('Clave ausente, expirada o inválida', contextErrorSchema),
      403: response(
        'Permiso insuficiente u origen no permitido',
        contextErrorSchema,
      ),
      404: response('Recurso no disponible', contextErrorSchema),
      409: response('Conflicto', contextErrorSchema),
      422: response('Solicitud inválida', contextErrorSchema),
      429: response('Límite de solicitudes alcanzado', contextErrorSchema),
      503: response('Servicio no disponible', contextErrorSchema),
      ...(operationId === 'renameBrand'
        ? {
            412: response('Versión obsoleta', contextErrorSchema),
            428: response('Falta If-Match', contextErrorSchema),
          }
        : {}),
    },
  };
}

const id = z.uuid();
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
        400: response(
          'Petición inválida o clave de idempotencia ausente',
          contextErrorSchema,
        ),
        ...(edit
          ? {
              412: response('Versión obsoleta', contextErrorSchema),
              428: response('Precondición obligatoria', contextErrorSchema),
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
              413: response('Imagen demasiado grande', contextErrorSchema),
            },
          }
        : detail;
  }
  return paths;
}

// Describir solo las rutas que ya expone la aplicación compilada.
export const document = {
  openapi: '3.1.1',
  info: { title: '2post · Desarrollo local', version: '0.1.0' },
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
  paths: {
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
      get: operation('listAgents', z.strictObject({ data: z.array(agent) })),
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
      get: operation('listKeys', z.strictObject({ data: z.array(keyInfo) })),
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
      get: operation('listGrants', z.strictObject({ data: z.array(grant) })),
      post: operation('createGrant', grant, grantSchema, 201),
    },
    '/v1/grants/{id}': { delete: operation('revokeGrant', grant) },
    '/health/live': {
      get: {
        operationId: 'checkLiveness',
        responses: { 200: response('API disponible', liveSchema) },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'checkReadiness',
        responses: {
          200: response('PostgreSQL disponible', readySchema),
          503: response('PostgreSQL no disponible', unavailableSchema),
        },
      },
    },
  },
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
      ? [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: !!e.idempotent,
            schema: { type: 'string', minLength: 16, maxLength: 128 },
          },
        ]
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
  return e.method === 'GET'
    ? Object.entries(e.schema.shape).map(([name, field]) => ({
        name,
        in: 'query',
        schema: z.toJSONSchema(field, { io: 'input' }),
      }))
    : [];
}
