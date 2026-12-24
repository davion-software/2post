import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { expect, it } from 'vite-plus/test';
import { ImageSlots } from '../../src/adapters/image-slots.js';
import {
  prepareImage,
  prepareVariant,
} from '../../src/adapters/prepare-image.js';
import { inspect } from '../../src/modules/publishing/domain/gateway.js';
import { noisyPhoto, sourcePhoto } from '../helpers/photo.js';

type Format = 'jpeg' | 'png' | 'webp';
async function prepare(
  format: Format,
  width: number,
  height: number,
  lossless = false,
) {
  const source = sharp({
    create: { width, height, channels: 3, background: '#2563eb' },
  });
  const input = await (
    format === 'webp' ? source.webp({ lossless, effort: 0 }) : source[format]()
  ).toBuffer();
  const mimeType = `image/${format}` as const;
  return prepareImage(input, { mimeType });
}

it('acepta una foto de móvil de 24 megapíxeles', async () => {
  await expect(prepare('jpeg', 5712, 4284)).resolves.toMatchObject({
    width: 5712,
    height: 4284,
  });
});

it.each([
  ['jpeg', 5001, false, 25_000_000],
  ['png', 3201, false, 16_000_000],
  ['webp', 2501, false, 12_500_000],
  ['webp', 1601, true, 8_000_000],
] as const)(
  'rechaza un %s de 5000 x %i e informa del límite',
  async (format, height, lossless, limit) => {
    await expect(prepare(format, 5000, height, lossless)).rejects.toMatchObject(
      {
        status: 413,
        code: 'media_too_large',
        details: { pixels: 5000 * height, limit },
      },
    );
  },
);

const jpeg = (input: Buffer) => prepareImage(input, { mimeType: 'image/jpeg' });

it('reduce sin recortar lo que supera 5 MiB y prepara una copia para Bluesky', async () => {
  const image = await jpeg(await noisyPhoto(3300, 2475));
  expect(image.original).toEqual({ width: 2475, height: 3300 });
  expect(image.bytes).toBeLessThanOrEqual(5242880);
  expect(image.reduced!.bytes).toBeLessThanOrEqual(2000000);
  // Reducir de más perdería calidad sin motivo.
  expect(image.bytes).toBeGreaterThan(5242880 * 0.8);
  expect(image.reduced!.bytes).toBeGreaterThan(2000000 * 0.8);
  for (const copy of [image, image.reduced!]) {
    const meta = await sharp(copy.payload).metadata();
    expect(meta).toMatchObject({ width: copy.width, height: copy.height });
    expect(meta.exif).toBeUndefined();
    expect(copy.payload.length).toBe(copy.bytes);
    expect(copy.width / copy.height).toBeCloseTo(0.75, 2);
  }
});

it('deja intacta una foto que cabe en todas las redes', async () => {
  const image = await jpeg(await sourcePhoto());
  expect(image).toMatchObject({ width: 130, height: 160 });
  expect(image.original).toBeUndefined();
  expect(image.reduced).toBeUndefined();
});

it('conserva la transparencia al reducir un PNG', async () => {
  const input = await sharp(randomBytes(1000 * 800 * 4), {
    raw: { width: 1000, height: 800, channels: 4 },
  })
    .png()
    .toBuffer();
  const image = await prepareImage(input, { mimeType: 'image/png' });
  expect(image.original).toBeUndefined();
  expect(image.reduced!.bytes).toBeLessThanOrEqual(2000000);
  await expect(sharp(image.reduced!.payload).metadata()).resolves.toMatchObject(
    { format: 'png', hasAlpha: true },
  );
});

const color = { r: 200, g: 60, b: 40 };
const flat = (alpha?: number) =>
  sharp({
    create: {
      width: 300,
      height: 200,
      channels: alpha === undefined ? 3 : 4,
      background: { ...color, alpha },
    },
  });
async function pixel(input: Buffer) {
  const raw = await sharp(input).removeAlpha().raw().toBuffer();
  return [...raw.subarray(0, 3)];
}

it('una variante cambia de formato o tamaño sin recortar, ampliar ni perder el color', async () => {
  const input = await flat().withIccProfile('p3').jpeg().toBuffer();
  const { payload } = await jpeg(input);
  const before = await sharp(payload).metadata();
  const cases = [
    [{ mimeType: 'image/png' }, 300, 200],
    [{ mimeType: 'image/webp', maxWidth: 9000 }, 300, 200],
    [{ maxWidth: 150 }, 150, 100],
    [{ maxWidth: 150, maxHeight: 50 }, 75, 50],
  ] as const;
  for (const [changes, width, height] of cases) {
    const variant = await prepareVariant(payload, changes, 'Texto');
    expect(variant).toMatchObject({ width, height, altText: 'Texto' });
    const meta = await sharp(variant.payload).metadata();
    expect('image/' + meta.format).toBe(variant.mimeType);
    expect(meta).toMatchObject({ width, height });
    expect(meta.icc).toEqual(before.icc);
    const [a, b] = [await pixel(payload), await pixel(variant.payload)];
    for (const i of [0, 1, 2]) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(4);
  }
  for (const changes of [{}, { mimeType: 'image/jpeg' }, { maxWidth: 300 }])
    await expect(
      prepareVariant(payload, changes as { maxWidth?: number }),
    ).rejects.toMatchObject({ code: 'media_variant_unchanged' });
});

it('no pierde transparencia sin permiso al convertir a JPEG', async () => {
  const clear = await flat(0).png().toBuffer();
  const mimeType = 'image/jpeg';
  await expect(prepareVariant(clear, { mimeType })).rejects.toMatchObject({
    code: 'media_background_required',
  });
  const white = await prepareVariant(clear, {
    mimeType,
    background: '#FFFFFF',
  });
  expect(await pixel(white.payload)).toEqual([255, 255, 255]);
  // Un canal alfa opaco no es transparencia.
  const opaque = await flat(1).png().toBuffer();
  expect((await sharp(opaque).metadata()).hasAlpha).toBe(true);
  const plain = await prepareVariant(opaque, { mimeType });
  expect((await pixel(plain.payload))[0]).toBeGreaterThan(190);
  await expect(
    prepareVariant(clear, { maxWidth: 10, background: '#FFFFFF' }),
  ).rejects.toMatchObject({ code: 'invalid_request' });
  const webp = await prepareVariant(clear, { mimeType: 'image/webp' });
  expect((await sharp(webp.payload).metadata()).hasAlpha).toBe(true);
});

it('una variante respeta los límites del formato de salida y no reduce por su cuenta', async () => {
  const large = await prepare('jpeg', 5000, 4000);
  await expect(
    prepareVariant(large.payload, { mimeType: 'image/png' }),
  ).rejects.toMatchObject({
    code: 'media_too_large',
    details: { pixels: 20_000_000, limit: 16_000_000 },
  });
  const noisy = await jpeg(await noisyPhoto(1800, 1500));
  await expect(
    prepareVariant(noisy.payload, { mimeType: 'image/png' }),
  ).rejects.toMatchObject({
    status: 413,
    code: 'media_too_large',
    details: { limit: 5242880 },
  });
});

it('usa la copia reducida solo en la red donde no cabe la imagen y avisa', () => {
  const base = { mediaId: 'm', mimeType: 'image/jpeg' as const };
  const large = { width: 300, height: 200, bytes: 3000000, sha256: 'a' };
  const reduced = { width: 150, height: 100, bytes: 1900000, sha256: 'b' };
  expect(inspect('x', 'Hola', { ...base, ...large, reduced })).toMatchObject({
    image: { ...base, ...large },
    warnings: [],
    errors: [],
  });
  expect(
    inspect('bluesky', 'Hola', { ...base, ...large, reduced }),
  ).toMatchObject({
    image: { ...base, ...reduced },
    errors: [],
    warnings: [
      {
        code: 'media_resized',
        from: { width: 300, height: 200, bytes: 3000000 },
        to: { width: 150, height: 100, bytes: 1900000 },
        limit: 2000000,
      },
    ],
  });
  // Una imagen cargada antes de existir las copias sigue bloqueada.
  expect(inspect('bluesky', 'Hola', { ...base, ...large })).toMatchObject({
    warnings: [],
    errors: [{ code: 'media_invalid_for_network', value: 3000000 }],
  });
});

it('reparte las plazas en orden, rechaza lo que no cabe y se recupera de un fallo', async () => {
  const slots = new ImageSlots(1, 2);
  const events: string[] = [];
  const release: Record<string, () => void> = {};
  const start = (name: string, error?: Error) =>
    slots.run(async () => {
      events.push(name);
      await new Promise<void>((resolve) => (release[name] = resolve));
      if (error) throw error;
      return name;
    });
  const first = start('a', new Error('corrupta'));
  const second = start('b');
  const third = start('c');
  await expect(start('d')).rejects.toMatchObject({
    status: 503,
    code: 'media_busy',
    details: { retryAfter: 5 },
  });
  expect(events).toEqual(['a']);
  release.a!();
  await expect(first).rejects.toThrow('corrupta');
  await expect.poll(() => events).toEqual(['a', 'b']);
  release.b!();
  await expect(second).resolves.toBe('b');
  await expect.poll(() => events).toEqual(['a', 'b', 'c']);
  release.c!();
  await expect(third).resolves.toBe('c');
  const last = start('e');
  expect(events.at(-1)).toBe('e');
  release.e!();
  await last;
});

it('acepta la imagen sin copia si no consigue reducirla para una red', async () => {
  // Con un píxel de ancho no queda nada que reducir.
  const height = 700_000;
  const input = await sharp(randomBytes(height * 3), {
    raw: { width: 1, height, channels: 3 },
  })
    .png()
    .toBuffer();
  const image = await prepareImage(input, { mimeType: 'image/png' });
  expect(image).toMatchObject({ width: 1, height, reduced: undefined });
  expect(image.bytes).toBeGreaterThan(2_000_000);
});
