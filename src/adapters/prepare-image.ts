import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  fail,
  type ImageInfo,
  type PublishingCommand,
} from '../modules/publishing/publishing.contracts.js';

const max = 5 * 1024 * 1024;
export type PreparedImage = Omit<ImageInfo, 'mediaId'> & {
  payload: Buffer;
  altText?: string;
};
export function decodeImage(
  body: PublishingCommand<'upload_image'>['body'],
  mcp: boolean,
) {
  const limit = mcp ? 2 * 1024 * 1024 : max;
  const value = body.dataBase64;
  if (value.length > 4 * Math.ceil(limit / 3)) fail('media_too_large', 413);
  const input = Buffer.from(value, 'base64');
  if (input.length > limit) fail('media_too_large', 413);
  if (!input.length || input.toString('base64') !== value)
    fail('media_invalid');
  return { input, sha256: createHash('sha256').update(input).digest('hex') };
}
function detect(input: Buffer) {
  if (input.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg';
  if (input.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'png';
  if (
    input.toString('ascii', 0, 4) === 'RIFF' &&
    input.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'webp';
  return fail('media_invalid');
}
function checkPng(input: Buffer) {
  for (let i = 8; i + 12 <= input.length;) {
    const code = input.toString('ascii', i + 4, i + 8);
    if (code === 'acTL') fail('media_invalid');
    if (code === 'IDAT') return;
    i += 12 + input.readUInt32BE(i);
  }
  fail('media_invalid');
}
function losslessWebp(input: Buffer) {
  for (let i = 12; i + 8 <= input.length;) {
    const code = input.toString('ascii', i, i + 4);
    if (code === 'VP8L') return true;
    if (code === 'VP8 ') return false;
    const length = input.readUInt32LE(i + 4);
    i += 8 + length + (length % 2);
  }
  return fail('media_invalid');
}
export async function prepareImage(
  body: PublishingCommand<'upload_image'>['body'],
  input: Buffer,
): Promise<PreparedImage> {
  const format = detect(input);
  if (format === 'png') checkPng(input);
  const mimeType = `image/${format}` as const;
  if (body.mimeType !== mimeType) fail('media_invalid');
  const result = await sanitize(input, format).catch(() =>
    fail('media_invalid'),
  );
  const {
    data: payload,
    info: { width, height },
  } = result;
  if (payload.length > max) fail('media_too_large', 413);
  return {
    payload,
    width,
    height,
    mimeType,
    bytes: payload.length,
    altText: body.altText,
    sha256: createHash('sha256').update(payload).digest('hex'),
  };
}
async function sanitize(input: Buffer, format: string) {
  const image = sharp(input, { limitInputPixels: 40000000, failOn: 'warning' });
  const meta = await image.metadata();
  if (meta.format !== format || (meta.pages ?? 1) !== 1) throw Error();
  image.autoOrient().keepIccProfile().timeout({ seconds: 10 });
  if (format === 'jpeg')
    image.jpeg({ quality: 92, chromaSubsampling: '4:4:4' });
  if (format === 'png') {
    if (meta.depth === 'ushort') image.toColourspace('rgb16');
    image.png();
  }
  if (format === 'webp')
    image.webp({ quality: 92, lossless: losslessWebp(input) });
  return image.toBuffer({ resolveWithObject: true });
}
