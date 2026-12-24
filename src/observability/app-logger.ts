import type { LoggerService } from '@nestjs/common';
import pino, { type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from '../config/environment.js';
import { describeError } from './describe-error.js';
import { captureAlert, captureFailure, type FailureContext } from './sentry.js';

type Failure =
  | 'Request failure'
  | 'Account connection failure'
  | 'Reliability report failure'
  | 'Publication worker failure'
  | 'Credential restore failure'
  | 'Credential refresh failure'
  | 'Media cleanup failure'
  | 'Account warning failure'
  | 'Retention failure'
  | 'Webhook worker failure'
  | 'Worker database probe failure'
  | 'PostgreSQL idle client error';

export class AppLogger implements LoggerService {
  private readonly logger: Logger;

  constructor(
    config: AppConfig,
    service: 'api' | 'worker' | 'migrate' | 'operator',
    destination?: DestinationStream,
  ) {
    const options: pino.LoggerOptions = {
      level: config.values.LOG_LEVEL,
      base: { service: `2post-${service}` },
      redact: {
        paths: [
          'password',
          'token',
          'secret',
          'authorization',
          'databaseUrl',
          '*.password',
          '*.token',
          '*.secret',
        ],
        censor: '[REDACTED]',
      },
    };
    this.logger = destination ? pino(options, destination) : pino(options);
  }

  log(message: unknown, context?: string): void {
    this.logger.info(
      { context },
      typeof message === 'string' ? message : 'Application event',
    );
  }

  warn(message: unknown, context?: string): void {
    this.logger.warn(
      { context },
      typeof message === 'string' ? message : 'Application warning',
    );
  }

  error(...details: unknown[]): void {
    // Nest puede reenviar como texto el mensaje de una excepción ajena.
    const error = details.find((detail) => detail instanceof Error);
    this.logger.error(
      error ? { error: describeError(error) } : {},
      'Application error',
    );
    // Nest también informa aquí de los fallos al cerrar y de los 500 inesperados.
    if (error) captureFailure('Application error', error);
  }

  failure(
    message: Failure,
    error: unknown,
    { requestId, ...request }: FailureContext = {},
  ): void {
    this.logger.error({ requestId, error: describeError(error) }, message);
    captureFailure(message, error, { requestId, ...request });
  }

  retention(deleted: Record<string, number>): void {
    this.logger.info({ deleted }, 'Retention');
  }

  debug(message: unknown, context?: string): void {
    this.logger.debug(
      { context },
      typeof message === 'string' ? message : 'Application event',
    );
  }

  verbose(message: unknown, context?: string): void {
    this.logger.trace(
      { context },
      typeof message === 'string' ? message : 'Application event',
    );
  }

  reliability(
    report: {
      environment: 'test' | 'live';
      alerts: string[];
      total: object;
      networks: object;
      queue: object;
      webhooks: object;
      windows: object;
      at: Date;
    },
    durationMs: number,
  ) {
    const level = report.alerts.includes('early_dispatch')
      ? 'error'
      : report.alerts.length
        ? 'warn'
        : 'info';
    this.logger[level]({ report, durationMs }, 'Pilot reliability');
    if (level === 'error') captureAlert('early_dispatch', report.environment);
  }
  job(fields: {
    jobId: string;
    publicationId: string;
    workspaceId: string;
    environment: string;
    status: string;
    network: string;
    postId: string;
    socialAccountId: string;
    attemptId?: string;
  }) {
    this.logger.info(
      {
        ...fields,
        provider: fields.environment === 'test' ? 'simulated' : fields.network,
      },
      'Publication job',
    );
  }
  mcp(
    requestId: string,
    client: { name: string; version: string; selfReported: true },
  ) {
    this.logger.info({ requestId, client }, 'MCP request');
  }
  request(
    requestId: string,
    method: string,
    route: string,
    statusCode: number,
    durationMs: number,
  ): void {
    // Solo el patrón de ruta; nunca URL, query, headers o body de la solicitud.
    this.logger.info(
      { requestId, method, route, statusCode, durationMs },
      'HTTP request',
    );
  }
}
