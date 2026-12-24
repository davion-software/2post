import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { ImageSlots } from './image-slots.js';
import { smallestImageLimit } from '../modules/publishing/domain/gateway.js';
import {
  fail,
  maxImageBytes as max,
  type ImageChanges,
  type ImageInfo,
  type StoredImage,
  type PublishingCommand,
} from '../modules/publishing/publishing.contracts.js';

// Convertir gasta entre 4 y 26 bytes por píxel según el formato. Estos topes dejan el pico en unos 250 MB.
// 25 MP admite las fotos de 24 MP de los móviles recientes.
const maxPixels = {
  jpeg: 25_000_000,
  png: 16_000_000,
  webp: 12_500_000,
  losslessWebp: 8_000_000,
};
// Optimizar la tabla reduce el archivo, pero guarda la imagen completa en memoria.
const maxOptimisedPixels = 12_500_000;
// Al reducir una foto mayor, su decodificación ya ocupa parte de ese margen.
const maxOptimisedCopyPixels = 6_000_000;
// Más hilos multiplican los búferes. En Railway, pedir esa memoria tarda más que convertir la imagen.
sharp.concurrency(1);
// Solo se convierte una imagen a la vez, así que una difícil no debe retener a las demás.
const maxShrinkMs = 5_000;
const converting = new ImageSlots(1, Infinity);
export type PreparedImage = Omit<ImageInfo, 'mediaId'> & {
  payload: Buffer;
  altText?: string;
  original?: { width: number; height: number };
  reduced?: NonNullable<StoredImage['reduced']> & { payload: Buffer };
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
type Format = 'jpeg' | 'png' | 'webp';
function detect(input: Buffer): Format {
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
// Una descarga no declara el tipo: el servidor de origen puede equivocarse.
export async function prepareImage(
  input: Buffer,
  body: { altText?: string; mimeType?: ImageInfo['mimeType'] },
): Promise<PreparedImage> {
  const format = detect(input);
  if (format === 'png') checkPng(input);
  const mimeType = `image/${format}` as const;
  if (body.mimeType && body.mimeType !== mimeType) fail('media_invalid');
  const source = await inspectSource(input, format);
  return converting.run(async () => {
    const full = await encode(source);
    // Las copias parten de la imagen preparada. Decodificar otra vez un JPEG progresivo agota la memoria.
    const prepared = { ...source, input: full.payload };
    const main = full.bytes > max ? await shrink(prepared, full, max) : full;
    const { width, height } = full;
    return {
      ...main,
      mimeType,
      altText: body.altText,
      original: main === full ? undefined : { width, height },
      reduced: await copyForNetworks(prepared, main),
    };
  });
}
const maxWebpSide = 16383;
// Parte de una imagen ya preparada. Hace solo lo pedido: si el resultado no cabe, falla.
export async function prepareVariant(
  input: Buffer,
  changes: ImageChanges,
  altText?: string,
): Promise<PreparedImage> {
  const from = detect(input);
  const mimeType = changes.mimeType ?? (`image/${from}` as const);
  const format = mimeType.slice('image/'.length) as Format;
  if (changes.background && format !== 'jpeg') fail('invalid_request');
  const source = await inspectSource(input, from);
  const { maxWidth = source.width, maxHeight = source.height } = changes;
  const scale = Math.min(1, maxWidth / source.width, maxHeight / source.height);
  if (format === from && scale === 1) fail('media_variant_unchanged');
  const target = {
    ...source,
    format,
    lossless: source.lossless && format === 'webp',
  };
  const pixels = Math.round(source.pixels * scale ** 2);
  const limit = maxPixels[target.lossless ? 'losslessWebp' : format];
  if (pixels > limit) fail('media_too_large', 413, { pixels, limit });
  const longest = Math.max(source.width, source.height) * scale;
  if (format === 'webp' && longest > maxWebpSide)
    fail('media_too_large', 413, { side: longest, limit: maxWebpSide });
  return converting.run(async () => {
    const { background } = changes;
    if (format === 'jpeg' && !background && (await transparent(source)))
      fail('media_background_required');
    const main = await encode(target, {
      width: maxWidth,
      height: maxHeight,
      pixels,
      background,
    });
    if (main.bytes > max)
      fail('media_too_large', 413, { bytes: main.bytes, limit: max });
    return {
      ...main,
      mimeType,
      altText,
      reduced: await copyForNetworks({ ...target, input: main.payload }, main),
    };
  });
}
// Muchas capturas llevan un canal alfa que no usan.
async function transparent({ input, alpha, pixels }: Source) {
  if (!alpha) return false;
  const channel = await sharp(input, { limitInputPixels: pixels })
    .extractChannel('alpha')
    .raw()
    .toBuffer()
    .catch(() => fail('media_invalid'));
  return !channel.equals(Buffer.alloc(channel.length, 255));
}
async function copyForNetworks(source: Source, main: Encoded) {
  if (main.bytes <= smallestImageLimit) return undefined;
  // Sin copia, la imagen sigue sirviendo para las redes donde cabe.
  return shrink(source, main, smallestImageLimit).catch(() => undefined);
}
type Source = {
  input: Buffer;
  format: Format;
  lossless: boolean;
  deep: boolean;
  pixels: number;
  width: number;
  height: number;
  alpha: boolean;
};
// Lee solo la cabecera. Rechaza una imagen excesiva antes de decodificarla.
async function inspectSource(input: Buffer, format: Format): Promise<Source> {
  const lossless = format === 'webp' && losslessWebp(input);
  const meta = await sharp(input, { limitInputPixels: false })
    .metadata()
    .catch(() => fail('media_invalid'));
  if (meta.format !== format || (meta.pages ?? 1) !== 1) fail('media_invalid');
  const pixels = meta.width * meta.height;
  const limit = maxPixels[lossless ? 'losslessWebp' : format];
  if (pixels > limit) fail('media_too_large', 413, { pixels, limit });
  return {
    input,
    format,
    lossless,
    deep: meta.depth === 'ushort',
    pixels,
    width: meta.width,
    height: meta.height,
    alpha: meta.hasAlpha,
  };
}
type Encoded = {
  payload: Buffer;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
};
// El peso no baja en proporción exacta a los píxeles, por eso se repite hasta que cabe.
async function shrink(source: Source, from: Encoded, limit: number) {
  const deadline = Date.now() + maxShrinkMs;
  let last = from;
  for (let i = 0; i < 6 && Date.now() < deadline; i++) {
    const scale = Math.sqrt(limit / last.bytes) * 0.97;
    last = await encode(source, {
      width: Math.max(1, Math.floor(last.width * scale)),
      pixels: last.width * last.height * scale ** 2,
    });
    if (last.bytes <= limit) return last;
  }
  return fail('media_too_large', 413, { bytes: last.bytes, limit });
}
function optimise(source: Source, copy?: { pixels: number }) {
  if (source.pixels <= maxOptimisedPixels) return true;
  return !!copy && copy.pixels <= maxOptimisedCopyPixels;
}
async function encode(
  source: Source,
  copy?: {
    width: number;
    height?: number;
    pixels: number;
    background?: string;
  },
): Promise<Encoded> {
  const { input, format, lossless, deep, pixels } = source;
  const image = sharp(input, { limitInputPixels: pixels, failOn: 'warning' });
  image.autoOrient().keepIccProfile().timeout({ seconds: 10 });
  if (copy?.background) image.flatten({ background: copy.background });
  if (copy)
    image.resize({
      width: copy.width,
      height: copy.height,
      fit: 'inside',
      withoutEnlargement: true,
    });
  if (format === 'jpeg')
    image.jpeg({
      quality: 92,
      chromaSubsampling: '4:4:4',
      optimiseCoding: optimise(source, copy),
    });
  if (format === 'png') {
    if (deep) image.toColourspace('rgb16');
    image.png();
  }
  if (format === 'webp') image.webp({ quality: 92, lossless });
  const { data: payload, info } = await image
    .toBuffer({ resolveWithObject: true })
    .catch(() => fail('media_invalid'));
  return {
    payload,
    width: info.width,
    height: info.height,
    bytes: payload.length,
    sha256: createHash('sha256').update(payload).digest('hex'),
  };
}
