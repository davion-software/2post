import sharp from 'sharp';
import { expect, it } from 'vite-plus/test';
import { preparedPhoto, sourcePhoto } from '../helpers/photo.js';

it('applies EXIF rotation and keeps the embedded ICC profile without location metadata', async () => {
  const original = await sourcePhoto();
  const before = await sharp(original).metadata();
  expect(before.orientation).toBe(6);
  // Puntero GPSInfo (0x8825) en el directorio TIFF little-endian de esta foto.
  expect(before.exif?.includes(Buffer.from('2588040001000000', 'hex'))).toBe(
    true,
  );
  expect(before.icc?.length).toBeGreaterThan(0);
  const clean = await preparedPhoto();
  const after = await sharp(clean).metadata();
  expect([after.width, after.height]).toEqual([before.height, before.width]);
  expect(before.icc && after.icc?.equals(before.icc)).toBe(true);
  expect(after.exif).toBeUndefined();
  expect(after.xmp).toBeUndefined();
  expect(after.orientation).toBeUndefined();
  const rotated = await sharp(original)
    .rotate(90)
    .keepIccProfile()
    .jpeg({ quality: 90 })
    .toBuffer();
  expect(clean.equals(rotated)).toBe(true);
});
