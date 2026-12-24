import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { z } from 'zod';
import {
  errorMessages,
  executionError,
  invalidFields,
} from '../../src/modules/publishing/errors.contracts.js';

test('cada código que emite la API tiene un texto accionable', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' });
  const codes = new Set<string>();
  for (const file of files.filter((f) => f.endsWith('.ts'))) {
    const source = readFileSync(join('src', file), 'utf8');
    for (const pattern of [
      /\bfail\(\s*'([a-z_]+)'/g,
      /new PublishingError\(\s*\d+,\s*'([a-z_]+)'/g,
      /new AccessError\(\s*\d+,\s*'([a-z_]+)'/g,
      /\bcode: '([a-z]+(?:_[a-z]+)+)'/g,
    ])
      for (const match of source.matchAll(pattern)) codes.add(match[1]!);
  }
  codes.delete('media_resized'); // Aviso, no error.
  expect(codes.size).toBeGreaterThan(60);
  expect([...codes].filter((code) => !errorMessages[code])).toEqual([]);
});

test('los campos inválidos se nombran sin repetir los valores recibidos', () => {
  const schema = z.strictObject({
    content: z.strictObject({ text: z.string() }),
    network: z.enum(['x', 'bluesky']),
  });
  const { error } = schema.safeParse({
    content: { txt: 'texto privado' },
    network: 'valor privado',
  });
  const fields = invalidFields(error!.issues);
  expect(fields).toEqual(
    expect.arrayContaining([
      { field: 'content.text', reason: 'invalid_type' },
      { field: 'content.txt', reason: 'unrecognized' },
      {
        field: 'network',
        reason: 'invalid_value',
        allowed: ['x', 'bluesky'],
      },
    ]),
  );
  expect(JSON.stringify(fields)).not.toContain('privado');
});

test('executionError distingue un resultado incierto de un fallo y de un éxito', () => {
  const row = {
    status: 'published',
    errorCode: null,
    attribution: null,
    occurredAt: new Date(0),
  };
  expect(executionError(row)).toBeNull();
  expect(executionError({ ...row, status: 'unknown' })).toMatchObject({
    code: 'outcome_unknown',
    retryable: false,
  });
  expect(
    executionError({
      ...row,
      status: 'failed',
      errorCode: 'retries_exhausted',
      attribution: 'provider',
    }),
  ).toMatchObject({ attribution: 'provider', retryable: true });
});
