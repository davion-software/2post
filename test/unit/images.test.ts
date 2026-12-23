import sharp from 'sharp';
import { expect, it } from 'vite-plus/test';
import { ImageSlots } from '../../src/adapters/image-slots.js';
import { prepareImage } from '../../src/adapters/prepare-image.js';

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
  return prepareImage({ brandId: '', mimeType, dataBase64: '' }, input);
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
