import { expect, it } from 'vite-plus/test';
import { document } from '../../scripts/openapi.mjs';
import { healthSchemas } from '../helpers/compiled.js';
import { z } from 'zod';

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
  expect(operations).toHaveLength(67);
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
