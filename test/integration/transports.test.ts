import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { expect, it } from 'vite-plus/test';
import { z } from 'zod';
import { developmentDatabases } from '../../scripts/lib/development.mjs';
import {
  ApiModule,
  AppLogger,
  CheckReadiness,
  healthSchemas,
  loadConfig,
} from '../helpers/compiled.js';

// Prueba local de transporte. No se registra esta herramienta en la API real.
const benchmark = process.env.npm_lifecycle_event === 'stack:benchmark';
const candidates = [FastifyAdapter, NodeAdapter];
const order = benchmark
  ? [
      ...candidates,
      ...candidates.toReversed(),
      ...candidates,
      ...candidates.toReversed(),
    ]
  : candidates;

it.each(
  order.map((Adapter, index) => ({ Adapter, label: Adapter.name, index })),
)(
  'serves the compiled readiness check over REST and MCP with $label ($index)',
  async ({ Adapter }) => {
    developmentDatabases(process.env);
    const config = loadConfig({
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      LOG_LEVEL: 'silent',
    });
    const app = await NestFactory.create(
      ApiModule.register(config, new AppLogger(config, 'api')),
      new Adapter(),
      { logger: false, abortOnError: false },
    );
    const probe = app.get(CheckReadiness);
    const authorization = 'Bearer ' + randomUUID();
    const handler = readinessHandler(probe);
    const handle = toNodeHandler(handler);
    const client = new Client(
      { name: 'probe-client', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    try {
      app.use(authorizeProbe(authorization, handle));
      await app.listen(0, '127.0.0.1');
      const origin = await app.getUrl();
      const url = new URL('/mcp', origin);
      const rest = new URL('/health/ready', origin);
      const headers = { authorization };
      expect((await fetch(rest)).status).toBe(401);
      const response = await fetch(rest, { headers });
      expect(response.status).toBe(200);
      const expected = healthSchemas.readySchema.parse(await response.json());
      const denied = await fetch(url, {
        method: 'POST',
        headers: { authorization: 'Bearer invalid' },
      });
      expect(denied.status).toBe(401);
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization } },
        }),
      );
      expect(client.getProtocolEra()).toBe('modern');
      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
        'readiness',
      ]);
      const result = await client.callTool({
        name: 'readiness',
        arguments: {},
      });
      expect(result.structuredContent).toEqual(expected);
      if (benchmark) await benchmarkProbe(Adapter.name, rest, headers, client);
    } finally {
      await client.close();
      await handler.close();
      await app.close();
    }
  },
  60000,
);

function readinessHandler(probe: InstanceType<typeof CheckReadiness>) {
  return createMcpHandler(
    () => {
      const server = new McpServer({ name: '2post-probe', version: '1' });
      server.registerTool(
        'readiness',
        {
          inputSchema: z.strictObject({}),
          outputSchema: healthSchemas.readySchema,
        },
        async () => {
          const data = healthSchemas.readySchema.parse(await probe.execute());
          return {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            structuredContent: data,
          };
        },
      );
      return server;
    },
    { legacy: 'reject' },
  );
}

function authorizeProbe(
  authorization: string,
  handle: ReturnType<typeof toNodeHandler>,
) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.headers.authorization !== authorization) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/mcp') {
      void handle(req, res).catch(() => res.destroy());
      return;
    }
    next();
  };
}

async function benchmarkProbe(
  adapter: string,
  rest: URL,
  headers: { authorization: string },
  client: Client,
) {
  await measure(adapter, 'REST', async () => {
    const r = await fetch(rest, { headers });
    if (r.status !== 200) throw new Error('Readiness failed');
    healthSchemas.readySchema.parse(await r.json());
  });
  await measure(adapter, 'MCP', async () => {
    const r = await client.callTool({ name: 'readiness', arguments: {} });
    healthSchemas.readySchema.parse(r.structuredContent);
  });
}

async function measure(
  adapter: string,
  channel: string,
  run: () => Promise<void>,
) {
  const samples: number[] = [];
  const batch = () =>
    Promise.all(
      Array.from({ length: 8 }, async () => {
        const start = performance.now();
        await run();
        samples.push(performance.now() - start);
      }),
    );
  for (let i = 0; i < 5; i++) await batch();
  samples.length = 0;
  for (let i = 0; i < 50; i++) await batch();
  samples.sort((a, b) => a - b);
  console.log({
    adapter,
    channel,
    count: samples.length,
    p50ms: samples[Math.ceil(samples.length * 0.5) - 1],
    p95ms: samples[Math.ceil(samples.length * 0.95) - 1],
  });
}
