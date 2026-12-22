#!/usr/bin/env bash
set -euo pipefail

work=$(mktemp -d "${TMPDIR:-/tmp}/2post-p7.XXXXXX")
tools="$work/tools"
mkdir "$tools"
trap 'rm -rf -- "$tools"' EXIT
printf 'Evidencia de P7 en %s\n' "$work"

pnpm openapi:generate
cp dist/openapi.json "$tools/openapi.json"
(
  cd "$tools"
  printf '{"private":true,"type":"module"}\n' > package.json
  pnpm add --ignore-scripts --save-exact @modelcontextprotocol/inspector@2.19.0 \
    @scalar/openapi-parser@0.29.35 @hey-api/openapi-ts@0.99.0 typescript@6.0.3
)
export MCP_INSPECTOR="$tools/node_modules/.bin/mcp-inspector"
export P7_TRACE_FILE="$work/conversation.jsonl"
export NO_COLOR=1
{
  printf 'MCP_INSPECTOR=%s\n' "$MCP_INSPECTOR"
  "$MCP_INSPECTOR" --cli --version
  pnpm exec vp test --project integration test/integration/mcp-pilot.test.ts --reporter=verbose
} 2>&1 | tee "$work/inspector.txt"
grep -Eq '✓ .*MCP Inspector verifica el mismo servidor' "$work/inspector.txt"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const traces = readFileSync(process.env.P7_TRACE_FILE, 'utf8').trim().split('\n').map(line => JSON.parse(line));
assert.ok(traces.length >= 6);
assert.ok(traces.every(trace => trace.steps.length && Number.isInteger(trace.accepted)));
assert.ok(traces.some(trace => trace.steps.some(step => step.includes('¿'))));
console.log('Conversaciones registradas con herramientas y recuento de envíos', traces.length);
JS

(
  cd "$tools"
  node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { validate } from '@scalar/openapi-parser';
const spec = JSON.parse(readFileSync('openapi.json', 'utf8'));
const { valid, errors } = await validate(spec);
if (!valid || errors?.length) {
  console.error(errors);
  process.exit(1);
}
console.log('Scalar validó OpenAPI', spec.openapi, 'sin errores.');
JS
  pnpm exec openapi-ts -i openapi.json -o sdk
  pnpm exec tsc --version
  set -x
  pnpm exec tsc --ignoreConfig --target ES2023 --module CommonJS --moduleResolution node \
    --ignoreDeprecations 6.0 --strict --skipLibCheck --outDir compiled sdk/*.ts
  set +x
  test -s compiled/index.js
  test -s compiled/sdk.gen.js
  printf 'Compilación correcta. TypeScript generó index.js y sdk.gen.js.\n'
) 2>&1 | tee "$work/openapi.txt"
printf 'Pruebas y contrato de P7 verificados. Evidencia en %s\n' "$work"
