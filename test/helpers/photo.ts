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
