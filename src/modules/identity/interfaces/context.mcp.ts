import { result, mcpFailure, toolOutput } from './mcp-results.js';
import { registerPublishing } from './publishing.js';
import type {
  Publishing,
  RequestContext,
} from '../../publishing/publishing.contracts.js';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  AccessError,
  getBrand,
  listAccounts,
  listBrands,
  listWorkspaces,
  DirectoryView,
} from '../application/access.js';
import {
  contextSchema,
  workspacesSchema,
  brandsSchema,
  brandSchema,
  accountsSchema,
  accountFilters,
  pageSchema,
} from './context.schemas.js';

const more =
  ' Devuelve 20 por página. Si nextCursor no es null, repite con ese cursor.';
const selector = z.strictObject({ workspaceId: z.uuid().optional() });
function createServer(
  view: DirectoryView,
  service: Publishing,
  ctx: RequestContext,
) {
  const server = new McpServer({ name: '2post', version: '0.1.0' });
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  function read(
    workspaceId: string | undefined,
    run: (v: DirectoryView) => Record<string, unknown>,
  ) {
    try {
      return result(view, run(new DirectoryView(view.data, workspaceId)));
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return mcpFailure(view, error, ctx.requestId);
    }
  }
  if (view.can('brands:read')) {
    server.registerTool(
      'get_brand',
      {
        description: 'Consulta una marca por ID.',
        inputSchema: selector.extend({ brandId: z.uuid() }),
        outputSchema: toolOutput(brandSchema),
        annotations,
      },
      ({ workspaceId, brandId }) =>
        read(workspaceId, (v) => getBrand(v, brandId)),
    );
  }
  if (view.can('accounts:read')) {
    server.registerTool(
      'list_accounts',
      {
        description: 'Lista las cuentas autorizadas.' + more,
        inputSchema: selector.extend(accountFilters.shape),
        outputSchema: toolOutput(accountsSchema),
        annotations,
      },
      ({ workspaceId, ...filters }) =>
        read(workspaceId, (v) => listAccounts(v, filters)),
    );
  }
  if (view.can('brands:read')) {
    server.registerTool(
      'list_brands',
      {
        description: 'Lista las marcas autorizadas.' + more,
        inputSchema: selector.extend(pageSchema.shape),
        outputSchema: toolOutput(brandsSchema),
        annotations,
      },
      ({ workspaceId, ...page }) =>
        read(workspaceId, (v) => listBrands(v, page)),
    );
  }
  server.registerTool(
    'list_workspaces',
    {
      description: 'Lista los espacios autorizados.' + more,
      inputSchema: pageSchema,
      outputSchema: toolOutput(workspacesSchema),
      annotations,
    },
    (page) => read(undefined, (v) => listWorkspaces(v, page)),
  );
  server.registerTool(
    'whoami',
    {
      description: 'Consulta identidad, entorno y permisos efectivos.',
      inputSchema: selector,
      outputSchema: toolOutput(contextSchema),
      annotations,
    },
    ({ workspaceId }) => read(workspaceId, (v) => v.me()),
  );
  registerPublishing(server, view, service, ctx);
  return server;
}

// La identidad pertenece solo a esta petición. Fastify ya limitó y analizó el JSON.
export async function handleContextMcp(
  context: DirectoryView,
  headers: Headers,
  body: unknown,
  service: Publishing,
  ctx: RequestContext,
) {
  const handler = createMcpHandler(() => createServer(context, service, ctx), {
    legacy: 'reject',
    responseMode: 'json',
    maxSubscriptions: 0,
    logger: {},
  });
  try {
    const request = new Request(ctx.origin + '/mcp', {
      method: 'POST',
      headers,
    });
    const response = await handler.fetch(request, { parsedBody: body });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    };
  } finally {
    await handler.close();
  }
}
