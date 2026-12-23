import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

export function sourcePhoto() {
  return readFile(new URL('../fixtures/apollo-17.jpg', import.meta.url));
}

// Prototipo de P0 sobre una foto conocida. La carga real usa el preparador de P5.
export async function preparedPhoto() {
  return sharp(await sourcePhoto())
    .autoOrient()
    .keepIccProfile()
    .jpeg({ quality: 90 })
    .toBuffer();
}

// El ruido apenas se comprime. Sirve para superar los límites de peso con pocos píxeles.
export function noisyPhoto(width: number, height: number) {
  return sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 50 })
    .toBuffer();
}
