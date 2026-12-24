import { pilot } from '../helpers/pilot.js';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { it, expect } from 'vite-plus/test';
const revision = '2026-07-28';

it('authorizes every request to the compiled API and returns one context through REST and MCP', async () => {
  const local = await pilot();
  const client = new Client(
    { name: 'self-reported-live', version: '1' },
    { versionNegotiation: { mode: { pin: revision } } },
  );
  try {
    const { origin } = local;
    const owner = await local.bootstrap('Davion Software');
    const key = owner.test.secret;
    const headers = { authorization: 'Bearer ' + key };
    const me = await fetch(origin + '/v1/me', { headers });
    expect(me.status).toBe(200);
    const context: unknown = await me.json();
    expect(context).toMatchObject({ environment: 'test', agentId: null });
    const requests: Request[] = [];
    const transport = new StreamableHTTPClientTransport(
      new URL('/mcp', origin),
      {
        requestInit: { headers },
        fetch: async (url, init) => {
          const request = new Request(url, init);
          requests.push(request.clone());
          return fetch(request);
        },
      },
    );
    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe(revision);
    expect(client.getProtocolEra()).toBe('modern');
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'get_brand',
      'list_accounts',
      'list_brands',
      'list_workspaces',
      'whoami',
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
      'get_publication',
      'list_publications',
      'get_approval',
      'list_approvals',
      'review_approval',
      'withdraw_approval',
    ]);
    expect(tools[0]?.inputSchema.additionalProperties).toBe(false);
    const result = await client.callTool({ name: 'whoami', arguments: {} });
    expect(result.structuredContent).toEqual(context);
    await checkRequests(requests);
    const invalid = await client.callTool({
      name: 'whoami',
      arguments: { environment: 'live', workspaceId: 'other' },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toBeUndefined();
    expect(
      (await client.callTool({ name: 'whoami', arguments: {} }))
        .structuredContent,
    ).toEqual(context);
  } finally {
    await client.close();
    await local.close();
  }
});

async function checkRequests(requests: Request[]) {
  expect(requests.map((r) => r.headers.get('mcp-method'))).toEqual([
    'server/discover',
    'tools/list',
    'tools/call',
  ]);
  for (const req of requests) {
    expect(req.headers.get('mcp-protocol-version')).toBe(revision);
    expect(await req.clone().json()).toMatchObject({
      params: {
        _meta: { 'io.modelcontextprotocol/protocolVersion': revision },
      },
    });
    const mismatch = req.clone();
    mismatch.headers.set('mcp-protocol-version', '2025-11-25');
    const rejected = await fetch(mismatch);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      error: { code: expect.any(Number) },
    });
    req.headers.delete('authorization');
    expect((await fetch(req)).status).toBe(401);
  }
}
