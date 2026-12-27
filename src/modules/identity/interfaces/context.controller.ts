import { failure, publicError } from './mcp-results.js';
import {
  Publishing,
  PublishingError,
  type RequestContext,
} from '../../publishing/publishing.contracts.js';
import { imageCommand } from './image-upload.js';
import { requestContext, restCommand, publishingPaths } from './publishing.js';
import { All, Controller, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessService,
  AccessError,
  getBrand,
  listAccounts,
  listBrands,
  listWorkspaces,
  invalid,
  unauthorized,
} from '../application/access.js';
import { handleContextMcp } from './context.mcp.js';
import {
  contextSchema,
  accountFilters,
  pageSchema,
} from './context.schemas.js';
import { command } from './commands.js';

function reject(reply: FastifyReply, cause: unknown, logger: ContextLog) {
  const error = publicError(cause);
  const { status } = error;
  if (status === 503) logger.failure(cause, failedRequest(reply.request));
  const retryAfter = error.details?.retryAfter;
  if (typeof retryAfter === 'number') reply.header('retry-after', retryAfter);
  if (status === 429) rateHeaders(reply, error);
  if (status === 401) reply.header('www-authenticate', 'Bearer');
  return reply.status(status).send(failure(error, reply.request.id));
}
type FailedRequest = { requestId: string; route?: string; method: string };
// Solo el patrón de ruta. La URL puede contener datos del cliente.
function failedRequest(request: FastifyRequest): FailedRequest {
  const { id, method, routeOptions } = request;
  return { requestId: id, method, route: routeOptions.url };
}
function setVersion(reply: FastifyReply, result: unknown) {
  if (typeof result === 'object' && result && 'version' in result) {
    // La compresión en el proxy puede convertir el ETag en uno débil, inválido para If-Match.
    reply
      .header('cache-control', 'no-store, no-transform')
      .header('etag', '"' + String(result.version) + '"');
  }
}
function queryOf({ query }: FastifyRequest) {
  const values = z.record(z.string(), z.string()).parse(query);
  return values.limit === undefined
    ? values
    : { ...values, limit: Number(values.limit) };
}
function keyFor(request: FastifyRequest) {
  const { host, origin, authorization } = request.headers;
  if (
    !request.publicOrigin &&
    (!host ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$/i.test(host) ||
      (origin !== undefined && origin !== 'http://' + host))
  )
    throw new AccessError(403, 'invalid_origin');
  const key = /^Bearer (2p_(?:test|live)_[A-Za-z0-9_-]{43})$/i.exec(
    authorization ?? '',
  )?.[1];
  if (!key) unauthorized();
  return key;
}
function protocolHeaders(request: FastifyRequest) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      (name === 'accept' ||
        name === 'content-type' ||
        name.startsWith('mcp-')) &&
      typeof value === 'string'
    )
      headers.set(name, value);
  }
  return headers;
}

export abstract class ContextLog {
  abstract mcp(
    requestId: string,
    client: NonNullable<RequestContext['client']>,
  ): void;
  abstract failure(cause: unknown, request: FailedRequest): void;
}
@Controller()
export class ContextController {
  constructor(
    private readonly logger: ContextLog,
    private readonly access: AccessService,
    private readonly publishing: Publishing,
  ) {}

  @All(publishingPaths)
  async editorial(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    try {
      const ctx = requestContext(req, keyFor(req), 'rest');
      const upload =
        req.routeOptions.url === '/v1/media' && req.method === 'POST';
      const { data, status } = await this.publishing.execute(
        ctx,
        upload ? imageCommand(req) : restCommand(req),
      );
      setVersion(reply, data);
      return reply.status(status).send(data);
    } catch (error) {
      return reject(reply, error, this.logger);
    }
  }

  @All('mcp')
  async mcp(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    try {
      const view = await this.access.directory(keyFor(request));
      if (request.url.includes('?')) invalid();
      if (request.method !== 'POST')
        return reply.header('allow', 'POST').status(405).send();
      const ctx = requestContext(request, keyFor(request), 'mcp');
      if (ctx.client) this.logger.mcp(request.id, ctx.client);
      const response = await handleContextMcp(
        view,
        protocolHeaders(request),
        request.body,
        {
          execute: (context, cmd) =>
            this.publishing.execute(context, cmd).catch((error: unknown) => {
              if (failure(error, request.id).error.type === 'internal')
                this.logger.failure(error, failedRequest(request));
              throw error;
            }),
        },
        ctx,
      );
      return reply
        .status(response.status)
        .headers(response.headers)
        .send(response.body);
    } catch (error) {
      return reject(reply, error, this.logger);
    }
  }

  @All([
    'v1/me',
    'v1/workspaces',
    'v1/brands',
    'v1/brands/:id',
    'v1/accounts',
    'v1/api-keys',
    'v1/api-keys/:id',
    'v1/agents',
    'v1/agents/:id',
    'v1/grants',
    'v1/grants/:id',
  ])
  async rest(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    try {
      const secret = keyFor(req);
      const resource = req.routeOptions.url?.split('/')[2] ?? '';
      const id = (req.params as { id?: string }).id;
      const scope = req.headers['x-workspace-id'];
      if (scope !== undefined && typeof scope !== 'string') invalid();
      if (
        req.method === 'GET' &&
        ['me', 'workspaces', 'brands', 'accounts'].includes(resource)
      ) {
        return await this.read(req, reply, resource, id, secret, scope);
      }
      const page =
        req.method === 'GET' && !id ? pageSchema : z.strictObject({});
      const cmd = command(
        req.method,
        resource,
        id,
        req.body,
        req.headers['if-match'],
        page.parse(queryOf(req)),
      );
      const intent = req.headers['idempotency-key'];
      if (intent !== undefined && typeof intent !== 'string') invalid();
      const result = await this.access.manage(secret, scope, cmd, intent);
      if (resource === 'brands') setVersion(reply, result);
      return reply.status(req.method === 'POST' ? 201 : 200).send(result);
    } catch (error) {
      return reject(reply, error, this.logger);
    }
  }

  private async read(
    req: FastifyRequest,
    reply: FastifyReply,
    resource: string,
    id: string | undefined,
    secret: string,
    scope: string | undefined,
  ) {
    const view = await this.access.directory(secret, scope);
    if (resource === 'accounts') {
      return reply.send(listAccounts(view, accountFilters.parse(queryOf(req))));
    }
    if (resource === 'workspaces')
      return reply.send(listWorkspaces(view, pageSchema.parse(queryOf(req))));
    if (resource === 'brands' && !id)
      return reply.send(listBrands(view, pageSchema.parse(queryOf(req))));
    z.strictObject({}).parse(req.query);
    if (resource === 'me' || !id)
      return reply.send(contextSchema.parse(view.me()));
    const brand = getBrand(view, id);
    setVersion(reply, brand);
    return reply.send(brand);
  }
}

function rateHeaders(
  reply: FastifyReply,
  error: AccessError | PublishingError,
) {
  reply
    .header('ratelimit-limit', String(error.details?.limit))
    .header('ratelimit-remaining', '0');
}
