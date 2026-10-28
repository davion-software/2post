import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vite-plus/test';
import { cleanBuildOutput } from '../../scripts/clean-build.mjs';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

it('removes stale build artifacts while preserving the output directory and its siblings', async () => {
  const parent = await mkdtemp(resolve(tmpdir(), '2post-build-test-'));
  directories.push(parent);
  const output = resolve(parent, 'dist');
  await mkdir(resolve(output, 'removed-module'), { recursive: true });
  await writeFile(resolve(output, 'removed-module/old.js'), 'stale');
  await writeFile(resolve(parent, 'source.ts'), 'preserved');
  const inode = (await stat(output)).ino;
  await cleanBuildOutput(output);
  expect(await readdir(output)).toEqual([]);
  expect((await stat(output)).ino).toBe(inode);
  expect(await readFile(resolve(parent, 'source.ts'), 'utf8')).toBe(
    'preserved',
  );
  await cleanBuildOutput(output);
  expect((await stat(output)).ino).toBe(inode);
});
