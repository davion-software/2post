import { result, mcpFailure, toolOutput } from './mcp-results.js';
import { CLIENT_INFO_META_KEY } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { invalid, missing, type DirectoryView } from '../application/access.js';
import {
  endpoints,
  results,
  operations,
  type RequestContext,
  type PublishingRequest,
  type Operation,
  type Endpoint,
  type Payload,
  type Publishing,
} from '../../publishing/publishing.contracts.js';

const routes = new Map(
  operations.map((op) => [
    endpoints[op].method + ' /v1/' + endpoints[op].path,
    op,
  ]),
);
export const publishingPaths = [
  ...new Set(operations.map((op) => 'v1/' + endpoints[op].path)),
];
const label = z
  .string()
  .regex(/^(?!.*(?:2p_|whsec_))[A-Za-z0-9@][A-Za-z0-9@ ._+/-]{0,63}$/i);
const metadata = z.object({
  params: z.object({
    _meta: z.object({
      [CLIENT_INFO_META_KEY]: z.object({ name: label, version: label }),
    }),
  }),
});
function reportedClient(body: unknown) {
  const parsed = metadata.safeParse(body);
  if (!parsed.success) return undefined;
  return {
    ...parsed.data.params._meta[CLIENT_INFO_META_KEY],
    selfReported: true as const,
  };
}
export function requestContext(
  req: FastifyRequest,
  key: string,
  channel: RequestContext['channel'],
): RequestContext {
  const workspaceId =
    channel === 'rest' ? req.headers['x-workspace-id'] : undefined;
  if (workspaceId !== undefined && typeof workspaceId !== 'string') invalid();
  const port = req.publicOrigin
    ? ''
    : new URL('http://' + req.headers.host).port;
  return {
    key,
    requestId: req.id,
    client: channel === 'mcp' ? reportedClient(req.body) : undefined,
    workspaceId,
    channel,
    origin: req.publicOrigin ?? 'http://localhost' + (port ? ':' + port : ''),
  };
}
export function restCommand(req: FastifyRequest): PublishingRequest {
  const op = routes.get(req.method + ' ' + req.routeOptions.url) ?? missing();
  const params = z.record(z.string(), z.string()).parse(req.params);
  const query = z.record(z.string(), z.string()).parse(req.query);
  if (req.method !== 'GET' && Object.keys(query).length) invalid();
  const body: Payload =
    req.method === 'GET'
      ? { ...query }
      : z
          .record(z.string(), z.unknown())
          .parse(req.body === undefined ? {} : req.body);
  if (query.limit !== undefined) body.limit = Number(query.limit);
  if (query.saved === 'true' || query.saved === 'false')
    body.saved = query.saved === 'true';
  const { idempotencyKey, expectedVersion } = requestHeaders(req, op);
  return { op, params, body, idempotencyKey, expectedVersion };
}
const tools: Operation[] = [
  'upload_image',
  'import_image',
  'get_media',
  'list_media',
  'update_media',
  'prepare_image_variant',
  'copy_media',
  'list_events',
  'get_event',
  'list_networks',
  'create_connect_link',
  'get_connect_session',
  'list_posts',
  'get_post',
  'create_post',
  'update_post',
  'validate_post',
  'publish_post',
  'schedule_post',
  'publish',
  'cancel_publication',
  'cancel_post',
  'update_scheduled_publication',
  'retry_publication',
  'get_publication',
  'list_publications',
  'get_approval',
  'list_approvals',
  'review_approval',
  'withdraw_approval',
];
function toolSchema(op: Operation) {
  const e: Endpoint = endpoints[op];
  const shape: Record<string, z.ZodType> = {
    ...e.schema.shape,
    workspaceId: z.uuid().optional(),
  };
  if (op === 'upload_image') shape.dataBase64 = z.string().min(1).max(2796204);
  if (op === 'retry_publication') {
    delete shape.acknowledgeDuplicateRisk;
    delete shape.reason;
  }
  for (const p of e.path.matchAll(/:(\w+)/g)) shape[p[1]!] = z.uuid();
  if (e.method === 'PATCH') shape.expectedVersion = z.number().int().positive();
  const optionalKey = ['create_post', 'upload_image', 'import_image'].includes(
    op,
  );
  if (e.idempotent || optionalKey || op === 'update_scheduled_publication') {
    const key = z.string().min(16).max(128);
    shape.idempotencyKey = optionalKey ? key.optional() : key;
  }
  if (op === 'validate_post')
    Object.assign(shape, {
      postId: z.uuid().optional(),
      brandId: z.uuid().optional(),
      content: endpoints.validate_direct.schema.shape.content.optional(),
      overrides: endpoints.validate_direct.schema.shape.overrides,
    });
  return z.strictObject(shape);
}
function convert(op: Operation, args: Payload) {
  const { workspaceId, idempotencyKey, expectedVersion, ...body } = args;
  if (op === 'validate_post' && !body.postId) op = 'validate_direct';
  const params: Record<string, string> = {};
  for (const p of endpoints[op].path.matchAll(/:(\w+)/g)) {
    const name = p[1]!;
    params[name] = String(body[name]);
    delete body[name];
  }
  return {
    workspaceId: workspaceId as string | undefined,
    cmd: {
      op,
      params,
      body,
      idempotencyKey: idempotencyKey as string | undefined,
      expectedVersion: expectedVersion as number | undefined,
    },
  };
}
const deliveryRequirements: Partial<
  Record<Operation, [string, string, string?][]>
> = {
  publish: [
    ['publish', 'posts:write'],
    ['schedule', 'posts:write'],
  ],
  publish_post: [['publish', 'posts:read']],
  schedule_post: [['schedule', 'posts:read']],
  cancel_publication: [['cancel', 'publications:read']],
  cancel_post: [['cancel', 'publications:read']],
  update_scheduled_publication: [['reschedule', 'publications:read']],
  retry_publication: [['retry', 'publications:read', 'publish']],
};
function available(op: Operation, v: DirectoryView) {
  if (op === 'list_networks') return v.can('accounts:read');
  if (!supportsOperation(op, v)) return false;
  if (op === 'validate_post')
    return v.can('posts:read') || v.can('posts:write');
  if (op === 'copy_media')
    return ['posts:read', 'media:export', 'posts:write'].every((action) =>
      v.can(action),
    );
  if (op === 'withdraw_approval')
    return ['publish', 'schedule', 'reschedule', 'cancel', 'retry'].some(
      (action) => v.can(action),
    );
  const choices = deliveryRequirements[op];
  return choices
    ? choices.some((args) => v.canDeliver(...args))
    : v.can(endpoints[op].scope);
}
export function registerPublishing(
  server: McpServer,
  view: DirectoryView,
  service: Publishing,
  ctx: RequestContext,
) {
  for (const op of tools.filter((o) => available(o, view))) {
    const e: Endpoint = endpoints[op];
    const read = e.method === 'GET' || op === 'validate_post';
    server.registerTool(
      op,
      {
        description: [
          e.description,
          e.idempotent || op === 'update_scheduled_publication'
            ? 'Reutiliza idempotencyKey al repetir la misma intención.'
            : '',
          [
            'schedule_post',
            'publish',
            'validate_post',
            'update_scheduled_publication',
          ].includes(op)
            ? 'Confirma la zona antes de interpretar horas relativas. Usa RFC 3339 con offset.'
            : '',
          op === 'publish' || op === 'publish_post'
            ? 'Si redactas o modificas el contenido, muestra el borrador antes de pedir el envío.'
            : '',
        ]
          .filter(Boolean)
          .join(' '),
        inputSchema: toolSchema(op),
        outputSchema: toolOutput(results[op]),
        annotations: {
          readOnlyHint: read,
          destructiveHint:
            !read &&
            ![
              'create_post',
              'upload_image',
              'import_image',
              'prepare_image_variant',
              'copy_media',
              'create_connect_link',
              'review_approval',
            ].includes(op),
          idempotentHint:
            read || !!e.idempotent || op === 'update_scheduled_publication',
          openWorldHint:
            op === 'import_image' ||
            (view.data.actor.environment === 'live' &&
              [
                'publish',
                'publish_post',
                'schedule_post',
                'update_scheduled_publication',
                'retry_publication',
                'create_connect_link',
              ].includes(op)),
        },
      },
      async (args) => {
        try {
          const { workspaceId, cmd } = convert(op, args);
          const { data } = await service.execute({ ...ctx, workspaceId }, cmd);
          return result(view, data, op);
        } catch (error) {
          return mcpFailure(view, error, ctx.requestId);
        }
      },
    );
  }
}

export function requestHeaders(req: FastifyRequest, op: Operation) {
  const idempotencyKey = req.headers['idempotency-key'];
  if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string')
    invalid();
  const expectedVersion = conditionalVersion(req, op);
  return { idempotencyKey, expectedVersion };
}

function conditionalVersion(req: FastifyRequest, op: Operation) {
  const match = req.headers['if-match'];
  const create = req.headers['if-none-match'];
  if (match && (!/^"[1-9]\d*"$/.test(match) || create)) invalid();
  if (create && (op !== 'set_autonomy' || create !== '*')) invalid();
  const expectedVersion = create
    ? 0
    : match
      ? Number(match.slice(1, -1))
      : undefined;
  return expectedVersion;
}

function supportsOperation(op: Operation, v: DirectoryView) {
  if (
    v.data.actor.environment === 'live' &&
    !v.data.accounts.length &&
    ![
      'create_connect_link',
      'get_connect_session',
      'get_media',
      'list_media',
      'update_media',
      'prepare_image_variant',
      'copy_media',
      'upload_image',
      'import_image',
      'list_events',
      'get_event',
    ].includes(op)
  )
    return false;
  return true;
}
