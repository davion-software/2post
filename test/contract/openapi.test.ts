import { expect, it } from 'vite-plus/test';
import { document } from '../../scripts/openapi.mjs';
import { healthSchemas } from '../helpers/compiled.js';
import { z } from 'zod';
import { requestExamples } from '../../scripts/lib/openapi-examples.mjs';
import { endpoints } from '../../dist/modules/publishing/publishing.contracts.js';
import {
  contextErrorSchema,
  grantSchema,
  issueSchema,
  named,
} from '../../dist/modules/identity/interfaces/context.schemas.js';

it('describes the health results with the same closed schemas used by REST and the MCP probe', () => {
  const { paths } = document;
  expect(document.openapi).toBe('3.1.1');
  expect(
    document.webhooks.publicEvent.post.parameters.map((p) => p.name),
  ).toEqual(['2post-Signature', '2post-Event-Id']);
  const me = paths['/v1/me'].get;
  expect(me.security).toEqual([{ apiKey: [] }]);
  expect(document.components.securitySchemes.apiKey.scheme).toBe('bearer');
  expect(Object.keys(me.responses)).toContain('401');
  expect(me.responses).toMatchObject({
    200: {
      content: {
        'application/json': {
          schema: {
            additionalProperties: false,
            properties: { environment: { enum: ['test', 'live'] } },
          },
        },
      },
    },
  });
  const ready = paths['/health/ready'].get.responses;
  const live = paths['/health/live'].get.responses;
  for (const [response, schema] of [
    [live[200], healthSchemas.liveSchema],
    [ready[200], healthSchemas.readySchema],
    [ready[503], healthSchemas.unavailableSchema],
  ] as const) {
    const json = response.content['application/json'].schema;
    expect(json).toEqual(z.toJSONSchema(schema));
    expect(json.additionalProperties).toBe(false);
  }
  const operations = Object.values(paths).flatMap(
    (path) => Object.values(path) as { operationId: string }[],
  );
  expect(new Set(operations.map((o) => o.operationId)).size).toBe(
    operations.length,
  );
  expect(operations).toHaveLength(70);
  expect(paths).toMatchObject({
    '/v1/posts/{postId}/retention': {
      patch: {
        parameters: expect.arrayContaining([
          expect.objectContaining({ name: 'If-Match', required: true }),
        ]),
      },
    },
  });
  expect(JSON.stringify(paths)).not.toMatch(
    /keyDigest|pepperKeyId|OPERATOR_DATABASE_URL/,
  );
});
it('documenta los formatos REST y separa la carga base64 de MCP', () => {
  const paths = document.paths as Record<string, unknown>;
  expect(paths['/v1/media']).toMatchObject({
    post: {
      parameters: expect.arrayContaining([
        {
          name: 'brandId',
          required: true,
          in: 'query',
          schema: { type: 'string', format: 'uuid' },
        },
      ]),
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { required: ['sourceUrl'], additionalProperties: false },
          },
          'image/png': { schema: { format: 'binary' } },
          'image/jpeg': { schema: { format: 'binary' } },
          'image/webp': { schema: { format: 'binary' } },
          'multipart/form-data': { schema: { required: ['file'] } },
        },
      },
      responses: { 201: expect.anything(), 413: expect.anything() },
    },
  });
  expect(JSON.stringify(paths['/v1/media'])).not.toContain('dataBase64');
});

type Operation = {
  operationId: string;
  summary?: string;
  tags?: string[];
  parameters?: { name: string; in: string; required?: boolean }[];
  requestBody?: { content: Record<string, { example?: unknown }> };
  responses: Record<
    string,
    { content?: Record<string, { example?: unknown }> }
  >;
};
const operations = Object.values(document.paths).flatMap((path) =>
  Object.values(path as unknown as Record<string, Operation>),
);
it('describe, agrupa y ejemplifica cada operación con datos que aceptan sus esquemas', () => {
  const administration: Record<string, z.ZodType> = {
    createBrand: named,
    renameBrand: named,
    createAgent: named,
    disableAgent: z.strictObject({ status: z.literal('disabled') }),
    issueKey: issueSchema,
    createGrant: grantSchema,
    import_image: endpoints.import_image.schema.omit({ brandId: true }),
  };
  for (const [name, example] of Object.entries(requestExamples)) {
    const schema =
      administration[name] ?? endpoints[name as keyof typeof endpoints].schema;
    expect(schema.safeParse(example).error, name).toBeUndefined();
  }
  for (const o of operations) {
    expect(o.summary, o.operationId).toBeTruthy();
    expect(o.tags, o.operationId).toHaveLength(1);
    const body = o.requestBody?.content['application/json'];
    if (body) expect(body.example, o.operationId).toBeDefined();
    for (const [status, r] of Object.entries(o.responses)) {
      const content = r.content?.['application/json'];
      if (Number(status) < 400 || !content?.example) continue;
      expect(
        contextErrorSchema.safeParse(content.example).error,
        o.operationId + status,
      ).toBeUndefined();
    }
  }
});
it('toda lista declara limit y cursor, y solo las altas repetibles admiten clave de idempotencia', () => {
  const names = (id: string) =>
    operations
      .find((o) => o.operationId === id)!
      .parameters!.map((p) => p.name);
  for (const id of [
    'listWorkspaces',
    'listBrands',
    'listAccounts',
    'listAgents',
    'listKeys',
    'listGrants',
    'list_posts',
    'list_media',
    'list_approvals',
  ])
    expect(names(id), id).toEqual(expect.arrayContaining(['limit', 'cursor']));
  for (const id of ['createBrand', 'createAgent', 'createGrant'])
    expect(names(id), id).toContain('Idempotency-Key');
  expect(names('issueKey')).not.toContain('Idempotency-Key');
});
