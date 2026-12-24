import { Busboy } from '@fastify/busboy';
import { pipeline } from 'node:stream/promises';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  endpoints,
  fail,
  PublishingError,
  type ImageUpload,
  type PublishingInput,
} from '../../publishing/publishing.contracts.js';
import { requestHeaders } from './publishing.js';

const limit = 5 * 1024 * 1024;
async function* bounded(req: FastifyRequest, max: number) {
  let received = 0;
  for await (const part of req.body as AsyncIterable<Buffer>) {
    received += part.length;
    if (received > max) fail('media_too_large', 413);
    yield part;
  }
}
async function multipart(req: FastifyRequest, type: string) {
  const chunks: Buffer[] = [];
  let mimeType: string | undefined,
    altText: string | undefined,
    invalid = false,
    large = false;
  const parser = new Busboy({
    headers: { 'content-type': type },
    limits: {
      fileSize: limit + 1,
      files: 1,
      fields: 1,
      fieldSize: 4096,
      parts: 3,
    },
  });
  parser.on('filesLimit', () => {
    invalid = true;
  });
  parser.on('fieldsLimit', () => {
    invalid = true;
  });
  parser.on('partsLimit', () => {
    invalid = true;
  });
  parser.on('field', (key, value, keyCut, cut) => {
    if (key !== 'altText' || keyCut || cut) invalid = true;
    altText = value;
  });
  parser.on('file', (key, stream, name, encoding, mime) => {
    if (
      key !== 'file' ||
      !name ||
      !['7bit', '8bit', 'binary'].includes(encoding)
    )
      invalid = true;
    const extension = name?.split('.').pop()?.toLowerCase();
    if (
      name?.includes('.') &&
      !(extension === 'jpg' && mime === 'image/jpeg') &&
      mime !== 'image/' + extension
    )
      invalid = true;
    mimeType = mime;
    stream.on('error', () => {
      invalid = true;
    });
    stream.on('limit', () => {
      large = true;
    });
    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
  });
  await pipeline(bounded(req, limit + 65536), parser);
  if (large) fail('media_too_large', 413);
  if (invalid || !mimeType) fail('media_invalid');
  return { mimeType, altText, bytes: Buffer.concat(chunks) };
}
async function binary(req: FastifyRequest, mimeType: string) {
  if (!mimeType.startsWith('image/')) fail('media_invalid');
  const chunks: Buffer[] = [];
  for await (const chunk of bounded(req, limit)) chunks.push(chunk);
  return { mimeType, bytes: Buffer.concat(chunks) };
}
const brandOf = (req: FastifyRequest) =>
  z.strictObject({ brandId: z.uuid() }).parse(req.query).brandId;
const importBody = endpoints.import_image.schema.omit({ brandId: true });
// Un JSON indica de dónde descargar la imagen. Cualquier otro cuerpo son sus bytes.
export function imageCommand(req: FastifyRequest): PublishingInput {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\s*(?:;|$)/i.test(type))
    return { op: 'upload_image', read: () => imageUpload(req) };
  return {
    op: 'import_image',
    params: {},
    body: { ...importBody.parse(req.body), brandId: brandOf(req) },
    idempotencyKey: requestHeaders(req, 'import_image').idempotencyKey,
  };
}
async function imageUpload(req: FastifyRequest): Promise<ImageUpload> {
  const brandId = brandOf(req);
  const { idempotencyKey } = requestHeaders(req, 'upload_image');
  const type = req.headers['content-type'] ?? '';
  const mime = type.split(';')[0]!.trim().toLowerCase();
  try {
    const { bytes, ...fields } =
      mime === 'multipart/form-data'
        ? await multipart(req, type)
        : await binary(req, mime);
    if (bytes.length > limit) fail('media_too_large', 413);
    return {
      op: 'upload_image',
      idempotencyKey,
      params: {},
      body: { brandId, ...fields, dataBase64: bytes.toString('base64') },
    };
  } catch (err) {
    if (err instanceof PublishingError) throw err;
    return fail('media_invalid');
  }
}
