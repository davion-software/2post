import { mkdir, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMain, reportFailure, root } from './lib/runtime.mjs';

/** @param {string} directory */
export async function cleanBuildOutput(directory = resolve(root, 'dist')) {
  await mkdir(directory, { recursive: true });
  const files = await readdir(directory);
  await Promise.all(
    files.map((file) =>
      rm(resolve(directory, file), { recursive: true, force: true }),
    ),
  );
}

if (isMain(import.meta.url)) cleanBuildOutput().catch(reportFailure);
