import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import openapiTS, { astToString } from 'openapi-typescript';
import { document } from './openapi.mjs';
import { root, run } from './lib/runtime.mjs';

const output = resolve(root, 'dist/sdk');
await mkdir(output, { recursive: true });
const spec = JSON.stringify(document, null, 2) + '\n';
await writeFile(resolve(root, 'dist/openapi.json'), spec);
await writeFile(
  resolve(output, 'contract.d.ts'),
  astToString(await openapiTS(spec)),
);
const routes = Object.create(null);
for (const [path, methods] of Object.entries(document.paths)) {
  if (!path.startsWith('/v1/')) continue;
  for (const [method, op] of Object.entries(methods)) {
    const { operationId, parameters = [] } =
      /** @type {{operationId:string,parameters?:{name:string;required?:boolean}[]}} */ (
        op
      );
    if (!operationId || routes[operationId])
      throw Error('operationId ausente o repetido');
    const key = parameters.find((p) => p.name === 'Idempotency-Key');
    routes[operationId] = {
      method: method.toUpperCase(),
      path,
      key: key ? (key.required ? 'required' : 'optional') : 'none',
    };
  }
}
await writeFile(
  resolve(output, 'routes.json'),
  JSON.stringify(routes, null, 2) + '\n',
);
const manifest = JSON.parse(
  await readFile(resolve(root, 'sdk/manifest.json'), 'utf8'),
);
const contract = {
  version: document.info.version,
  sha256: createHash('sha256').update(spec).digest('hex'),
};
await writeFile(
  resolve(output, 'package.json'),
  JSON.stringify({ ...manifest, contract }, null, 2) + '\n',
);
for (const file of ['README.md', 'CHANGELOG.md'])
  await copyFile(resolve(root, 'sdk', file), resolve(output, file));
await run('pnpm', ['exec', 'tsc', '-p', 'sdk/tsconfig.json']);
await run('pnpm', ['pack', '--pack-destination', resolve(root, 'dist')], {
  cwd: output,
});
