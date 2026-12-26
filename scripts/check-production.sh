#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "$*" in
  "") profile=production; database_image=postgres:17.12-alpine ;;
  --small) profile=staging; database_image=postgres:18.7-alpine ;;
  *) echo 'Usage: bash scripts/check-production.sh [--small]' >&2; exit 2 ;;
esac
prefix="two-post-smoke-$(node -p 'crypto.randomUUID()')"
image="$prefix:local"
docker build -t "$image" .
cleanup() {
  docker rm -fv "$prefix-api" "$prefix-worker" "$prefix-db" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$prefix" >/dev/null
docker run -d --name "$prefix-db" --network "$prefix" --network-alias postgres --network-alias postgres.railway.internal \
  -e POSTGRES_HOST_AUTH_METHOD=trust --health-cmd='pg_isready -U postgres -h 127.0.0.1' \
  --health-interval=1s --health-retries=30 "$database_image" -c shared_preload_libraries=pg_stat_statements >/dev/null
for ((i=0;i<35;i++)); do
  if [[ $(docker inspect -f '{{.State.Health.Status}}' "$prefix-db") == healthy ]]; then break; fi
  sleep 1
done
sql() {
  docker exec -i "$prefix-db" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"
}
sql <<'SQL'
CREATE EXTENSION pg_stat_statements;
SQL
# El mismo archivo que prepara Railway. Se aplica antes de migrar y se repite después.
sql < db/roles.sql >/dev/null
if [[ $profile == staging ]]; then dbhost=postgres.railway.internal; else dbhost=postgres; fi
db=(--network "$prefix" -e "DATABASE_URL=postgresql://migrator@$dbhost:5432/pilot")
if [[ $profile == staging ]]; then db+=(-e RAILWAY_PROJECT_NAME=2post); fi
for _ in 1 2; do
  docker run --rm "${db[@]}" "$image" node dist/entrypoints/migrate.js
done
sql < db/roles.sql >/dev/null
# Una tabla de una migración futura debe quedar accesible sin repetir los permisos.
sql pilot <<'SQL' >/dev/null
SET ROLE migrator;
CREATE TABLE public.future_table (id int);
CREATE TABLE pgboss.future_table (id int);
RESET ROLE;
SET ROLE api; SELECT * FROM public.future_table; RESET ROLE;
SET ROLE worker; SELECT * FROM public.future_table, pgboss.future_table; RESET ROLE;
DO $$
BEGIN
  IF has_table_privilege('api', 'pgboss.future_table', 'SELECT') THEN
    RAISE EXCEPTION 'api can read the queue';
  END IF;
END $$;
DROP TABLE public.future_table, pgboss.future_table;
SQL
export API_KEY_PEPPER="$(node -p 'crypto.randomBytes(32).toString("hex")')"
settings=(--network "$prefix" -e API_KEY_PEPPER -e PORT=8091 \
  -e PUBLIC_ORIGIN=https://api.example.test -e "TWOPOST_STAGE=$profile" \
  -e SENTRY_DSN=https://abc123@sentry.example.test/1)
if [[ $profile == staging ]]; then
  settings+=(-e RAILWAY_PROJECT_NAME=2post -e RAILWAY_ENVIRONMENT_NAME=staging --cpus=0.1 --memory=256m --memory-swap=256m -e DATABASE_POOL_MAX=4 -e BLUESKY_ENABLED=false)
else
  export SOCIAL_CREDENTIAL_KEY="$(node -p 'crypto.randomBytes(32).toString("hex")')"
  export BLUESKY_CLIENT_KEY="$(node -p 'crypto.randomBytes(32).toString("hex")')"
  settings+=(-e SOCIAL_CREDENTIAL_KEY -e BLUESKY_CLIENT_KEY -e BLUESKY_ENABLED=true -e AWS_EXECUTION_ENV=AWS_ECS_FARGATE)
fi
docker run -d --name "$prefix-api" "${settings[@]}" \
  -e "DATABASE_URL=postgresql://api@$dbhost:5432/pilot" "$image" >/dev/null
docker run -d --name "$prefix-worker" "${settings[@]}" \
  -e "DATABASE_URL=postgresql://worker@$dbhost:5432/pilot" "$image" node dist/entrypoints/worker.js >/dev/null
for service in api worker; do
  docker exec -i "$prefix-$service" node - "$service" <<'JS'
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const domain='api.example.test';
function get(path,headers={}) {
  return new Promise((resolve,reject)=>{
    http.get({host:'127.0.0.1',port:8091,path,headers,timeout:2000},r=>{
      let body='';
      r.on('data',b=>body+=b);
      r.on('end',()=>resolve({status:r.statusCode,body}));
    }).on('timeout',function(){this.destroy()}).on('error',reject);
  });
}
(async()=>{
  assert.notEqual(process.getuid(),0);
  for(const name of ['.env','src','test','.git','node_modules/typescript','node_modules/@sentry/cli']) assert(!fs.existsSync(name));
  assert(!fs.readdirSync('dist',{recursive:true}).some(name=>name.endsWith('.map')));
  assert.match(fs.readFileSync('dist/entrypoints/'+process.argv[2]+'.js','utf8'),/^\/\/# debugId=/m);
  const staging=process.env.TWOPOST_STAGE==='staging';
  const attempts=staging?180:45;
  for(let i=0;i<attempts;i++){
    if(await get('/health/live').then(r=>r.status===200,()=>false)) break;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  assert.equal((await get('/health/live')).status,200);
  if(process.argv[2]==='api'){
    assert.equal((await get('/health/ready')).status,200);
    assert.equal((await get('/v1/me')).status,403);
    const headers={host:domain,'x-forwarded-proto':'https'};
    assert.equal((await get('/v1/me',headers)).status,401);
    const metadata=await get('/oauth-client-metadata.json',headers);
    if(staging) assert.equal(metadata.status,404);
    else {
      assert.equal(metadata.status,200);
      assert.equal(JSON.parse(metadata.body).client_id,'https://'+domain+'/oauth-client-metadata.json');
    }
  }else assert.equal((await get('/v1/me')).status,404);
  console.log(process.argv[2], 'OK');
})().catch(e=>{console.error(e);process.exitCode=1});
JS
done

docker run --rm -i --network "$prefix" -e API_KEY_PEPPER -e HOST=127.0.0.1 \
  -e OPERATOR_DATABASE_URL=postgresql://operator@postgres:5432/pilot "$image" node - "$prefix-api" <<'JS'
const assert = require('node:assert/strict');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');

function operate(input) {
  return JSON.parse(execFileSync('node', ['dist/entrypoints/operator.js'], {
    input: JSON.stringify(input),
  }));
}

async function simulate() {
  const { workspaceId } = operate({
    operation: 'bootstrap', email: 'owner@example.test', workspaceName: 'Demo',
  });
  const { brandId, key } = operate({ operation: 'invite', workspaceId, reference: 'pilot-001' });
  const headers = {
    host: 'api.example.test',
    'x-forwarded-proto': 'https',
    authorization: 'Bearer ' + key.secret,
  };

  function request(path, payload) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: process.argv[2], port: 8091, path, method: payload ? 'POST' : 'GET',
        headers: payload
          ? { ...headers, 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' }
          : headers,
        signal: AbortSignal.timeout(5000),
      }, response => {
        if (response.statusCode !== (payload ? 202 : 200)) {
          response.resume();
          reject(new Error('HTTP ' + response.statusCode));
          return;
        }
        let body = '';
        response.on('data', b => body += b);
        response.on('error', reject);
        response.on('end', () => resolve(body));
      });
      req.on('error', reject);
      req.end(JSON.stringify(payload));
    }).then(JSON.parse);
  }

  const { publications } = await request('/v1/publish', {
    brandId, content: { text: 'Ensayo C2.1' }, targets: [{ network: 'bluesky' }],
  });
  assert.equal(publications.length, 1);
  for (let i = 0; i < 40; i++) {
    const result = await request('/v1/publications/' + publications[0].id);
    if (result.status === 'published') return;
    await pause(500);
  }
  throw new Error('Simulated publication did not complete');
}

simulate().then(() => console.log('operator + API + worker OK (test)'), error => {
  console.error(error.message);
  process.exitCode = 1;
});
JS
for ((i=0;i<10;i++)); do
  if [[ $(sql pilot -Atc "SELECT count(*) FROM pgboss.job WHERE state = 'completed'") == 1 ]]; then
    echo 'pg-boss completed OK'
    break
  fi
  sleep 1
done
if [[ $i == 10 ]]; then
  echo 'Expected one completed job' >&2
  exit 1
fi
if [[ $profile == staging ]]; then
  worker_calls() {
    sql -Atc "SELECT coalesce(sum(calls),0) FROM pg_stat_statements WHERE userid='worker'::regrole"
  }
  before=$(worker_calls)
  sleep 30
  delta=$(( $(worker_calls) - before ))
  echo "Worker SQL calls in 30s with no new jobs: $delta"
  test "$delta" -gt 0
  for service in api worker db; do
    peak=$(docker exec "$prefix-$service" cat /sys/fs/cgroup/memory.peak)
    echo "$service peak (bytes): $peak"
  done
fi
for service in worker api; do
  docker stop --time 60 "$prefix-$service" >/dev/null
  code=$(docker inspect -f '{{.State.ExitCode}}' "$prefix-$service")
  # 137 significa que agotó el plazo y Docker lo mató.
  if [[ $code != 0 && $code != 143 ]]; then
    echo "$service did not close cleanly: $code" >&2
    exit 1
  fi
  echo "$service closed cleanly"
done
