import 'reflect-metadata';
import { BlueskyClient } from '../adapters/social-sdk/bluesky.js';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AccessError } from '../modules/identity/application/access.js';
import { ApiErrors } from '../modules/identity/interfaces/api-errors.js';
import { failure } from '../modules/identity/interfaces/mcp-results.js';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ApiModule } from '../api.module.js';
import { AppConfig, loadConfig } from '../config/environment.js';
import { AppLogger } from '../observability/app-logger.js';
import { httpDuration } from '../observability/metrics.js';
import { captureFailure, initSentry } from '../observability/sentry.js';

declare module 'fastify' {
  interface FastifyRequest {
    publicOrigin: string | null;
  }
}

export async function createApiApplication(
  config: AppConfig = loadConfig(),
): Promise<NestFastifyApplication> {
  initSentry(config, 'api');
  const logger = new AppLogger(config, 'api');
  const adapter = new FastifyAdapter({
    logger: false,
    bodyLimit: 1024 * 1024,
    requestTimeout: 30000,
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    trustProxy: false,
  });
  const server = adapter.getInstance();
  server.addHook('onRoute', (route) => {
    if (route.url === '/mcp') route.bodyLimit = 3 * 1024 * 1024;
  });
  server.addContentTypeParser(
    /^(?:image\/|multipart\/form-data)/i,
    (req, payload, done) => {
      if (req.routeOptions.url !== '/v1/media')
        return done(
          Object.assign(new Error('Unsupported media'), { statusCode: 415 }),
        );
      done(null, payload);
    },
  );
  const publicOrigin = config.values.PUBLIC_ORIGIN;
  const publicHost = publicOrigin && new URL(publicOrigin).host;
  server.decorateRequest('publicOrigin', null);
  const duration = httpDuration();
  server.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    if (!publicOrigin || request.routeOptions.url?.startsWith('/health/'))
      return;
    const headers = request.headers;
    if (
      headers.host !== publicHost ||
      headers['x-forwarded-proto'] !== 'https' ||
      (headers['x-forwarded-host'] !== undefined &&
        headers['x-forwarded-host'] !== publicHost) ||
      (headers.origin !== undefined && headers.origin !== publicOrigin)
    ) {
      return reply
        .header('cache-control', 'no-store')
        .status(403)
        .send(failure(new AccessError(403, 'invalid_origin'), request.id));
    }
    request.publicOrigin = publicOrigin;
  });
  server.addHook('onResponse', async (request, reply) => {
    // Usar exclusivamente el patrón de ruta para evitar datos del cliente.
    const route = request.routeOptions.url;
    duration.record(reply.elapsedTime / 1000, {
      'http.request.method': request.method,
      'http.response.status_code': reply.statusCode,
      ...(route ? { 'http.route': route } : {}),
    });
    logger.request(
      request.id,
      request.method,
      route ?? '(unmatched)',
      reply.statusCode,
      reply.elapsedTime,
    );
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    ApiModule.register(config, logger),
    adapter,
    { logger, abortOnError: false },
  );
  app.useGlobalFilters(
    new ApiErrors(adapter, (cause, request) =>
      captureFailure('Request failure', cause, request),
    ),
  );
  if (config.values.BLUESKY_ENABLED) {
    const metadata = app.get(BlueskyClient).metadata;
    if (!metadata) throw new Error('Missing Bluesky metadata');
    server.get('/oauth-client-metadata.json', async () => metadata);
  }
  app.enableShutdownHooks(['SIGINT', 'SIGTERM']);
  return app;
}
