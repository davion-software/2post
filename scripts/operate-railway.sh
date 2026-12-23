#!/usr/bin/env bash
# Ejecuta una operación privada dentro de la red de Railway. Lee el JSON por stdin.
# Uso: bash scripts/operate-railway.sh <project-id> < operacion.json
# La salida puede contener una API key nueva. No la guardes en registros.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^[a-f0-9-]{36}$ ]]; then
  echo 'Usage: bash scripts/operate-railway.sh <project-id> < operation.json' >&2
  exit 2
fi
target=(--project "$1" --environment preview)
sql() {
  railway ssh --service postgres "${target[@]}" -- psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres >/dev/null
}
# El rol solo admite conexiones mientras dura esta operación.
trap 'echo "ALTER ROLE operator PASSWORD NULL;" | sql' EXIT
password=$(openssl rand -hex 32)
printf "ALTER ROLE operator PASSWORD '%s';\n" "$password" | sql
{
  printf 'postgresql://operator:%s@postgres.railway.internal:5432/pilot\n' "$password"
  cat
} | railway ssh --service api "${target[@]}" -- \
  'read -r OPERATOR_DATABASE_URL; export OPERATOR_DATABASE_URL; exec node dist/entrypoints/operator.js'
