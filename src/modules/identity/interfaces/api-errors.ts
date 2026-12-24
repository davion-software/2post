import { Catch, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AccessError } from '../application/access.js';
import { failure } from './mcp-results.js';

const codes: Record<number, string> = {
  400: 'invalid_json',
  404: 'route_not_found',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
};
function statusOf(cause: unknown) {
  if (typeof cause !== 'object' || !cause) return undefined;
  if ('getStatus' in cause && typeof cause.getStatus === 'function')
    return Number(cause.getStatus());
  return 'statusCode' in cause ? Number(cause.statusCode) : undefined;
}
// Los errores previos al controlador comparten el formato público de la API.
@Catch()
export class ApiErrors extends BaseExceptionFilter {
  override catch(cause: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const status = statusOf(cause);
    const code = status && codes[status];
    if (!code || !/^\/(?:v1|mcp)(?:[/?]|$)/.test(request.url))
      return super.catch(cause, host);
    void http
      .getResponse<FastifyReply>()
      .header('cache-control', 'no-store')
      .status(status)
      .send(failure(new AccessError(status, code), request.id));
  }
}
