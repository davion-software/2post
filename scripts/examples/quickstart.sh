#!/usr/bin/env bash
set -euo pipefail
[[ ${TEST_KEY:-} == 2p_test_* && ${BRAND_ID:-} =~ ^[0-9a-fA-F-]{36}$ ]] || exit 2
[[ ${API:-} =~ ^https://[^/]+$ || ${API:-} =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]] || exit 2
request_2post() {
  printf 'Authorization: Bearer %s\n' "$TEST_KEY" |
    curl --disable --fail-with-body --silent --show-error --max-time 15 --header @- "$@"
}
request_2post "$API/v1/me" | node -e 'if(JSON.parse(require("node:fs").readFileSync(0)).environment !== "test") process.exit(1)'
payload=$(printf '{"brandId":"%s","content":{"text":"Mi primera prueba"},"targets":[{"network":"bluesky"}]}' "$BRAND_ID")
request_2post -H 'Content-Type: application/json' --data "$payload" "$API/v1/publish/validate" |
  node -e 'const r=JSON.parse(require("node:fs").readFileSync(0)); if(r.decision!=="direct" || r.includedUnitsTotal!==0)process.exit(1)'
intent=${INTENT:-$(node -p 'require("node:crypto").randomUUID()')}
printf 'INTENT=%s\n' "$intent"
id=$(request_2post -H 'Content-Type: application/json' -H "Idempotency-Key: $intent" --data "$payload" "$API/v1/publish" |
  node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0)).publications[0].id)')
printf 'PUBLICATION_ID=%s\n' "$id"
request_2post "$API/v1/publications/$id" |
  node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0)).status)'
