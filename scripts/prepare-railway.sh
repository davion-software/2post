#!/usr/bin/env bash
# Crea los roles SQL y guarda los secretos de cada servicio en Railway. Nunca los muestra.
# Uso: bash scripts/prepare-railway.sh <project-id> https://<dominio-de-la-api>
# Se ejecuta una sola vez, después de aplicar .railway/railway.ts y antes de desplegar código.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 2 || ! $1 =~ ^[a-f0-9-]{36}$ || ! $2 =~ ^https://[a-z0-9.-]+$ ]]; then
  echo 'Usage: bash scripts/prepare-railway.sh <project-id> https://<api-domain>' >&2
  exit 2
fi
origin=$2
target=(--project "$1" --environment preview)

variable_names() {
  railway variable list --service "$1" "${target[@]}" --json |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Object.keys(JSON.parse(s)).join("\n")))'
}
project=$(railway variable list --service postgres "${target[@]}" --json |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(v.RAILWAY_PROJECT_NAME+"/"+v.RAILWAY_ENVIRONMENT_NAME)})')
if [[ $project != 2post/preview ]]; then
  echo "Expected 2post/preview, found $project" >&2
  exit 1
fi
# Cambiar el pepper invalida todas las API keys. Rotar es otra operación.
for service in migrator worker api; do
  names=$(variable_names "$service")
  if grep -qxE 'DATABASE_URL|API_KEY_PEPPER' <<<"$names"; then
    echo "$service already has credentials. Nothing was changed." >&2
    exit 1
  fi
done

sql() {
  railway ssh --service postgres "${target[@]}" -- psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres
}
# Los valores viajan por stdin. Un argumento quedaría visible en la lista de procesos.
store() {
  railway variable set "$2" --stdin --skip-deploys --service "$1" "${target[@]}" >/dev/null
}

sql <db/roles.sql >/dev/null
for role in migrator worker api; do
  password=$(openssl rand -hex 32)
  printf "ALTER ROLE %s PASSWORD '%s';\n" "$role" "$password" | sql >/dev/null
  printf 'postgresql://%s:%s@postgres.railway.internal:5432/pilot' "$role" "$password" |
    store "$role" DATABASE_URL
  echo "$role: role and DATABASE_URL ready"
done
unset password
pepper=$(openssl rand -hex 32)
for service in worker api; do
  printf %s "$pepper" | store "$service" API_KEY_PEPPER
  printf %s "$origin" | store "$service" PUBLIC_ORIGIN
done
unset pepper
echo 'Secrets stored. Next, deploy migrator, worker and api in that order.'
