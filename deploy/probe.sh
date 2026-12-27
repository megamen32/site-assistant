#!/usr/bin/env bash
# Emit two composite checks for the existing Notice Place HTTPS monitor.
set -uo pipefail
id=$(cat /proc/sys/kernel/random/uuid) || exit 1
site=site-assistant.bezrabotnyi.com
web=rybbit.bezrabotnyi.com
origin=https://site-assistant-health.invalid
request() {
  [[ $(curl -sS --max-time 8 --output /dev/null --write-out '%{http_code}' "$@") == 200 ]]
}
post() {
  request -H "Origin: $origin" -H 'Content-Type: application/json' -d "$2" "$1"
}
assistant() {
  for path in / /landing /admin /v1.js /dev.js; do
    request "https://$site$path" || return 1
  done
  local addr rows
  addr=$(k3s kubectl -n site-assistant-migration get svc site-assistant-pg-canary -o jsonpath='{.spec.clusterIP}') || return 1
  post "http://$addr:37878/v1/sa-health/events" \
    "[{\"id\":\"$id\",\"visit\":\"$id\",\"task\":\"$id\",\"screen\":\"probe\",\"target\":\"show\",\"kind\":\"start\",\"author\":\"widget\"}]" || return 1
  rows=$(k3s kubectl -n site-assistant-migration exec site-assistant-postgres-0 -- \
    sh -c 'psql -U "$POSTGRES_USER" -d site_assistant -Atc "$1"' sh \
    "SELECT count(*) FROM events WHERE project='sa-health' AND id='$id'") || return 1
  [[ $rows == 1 ]]
}
analytics() {
  request "https://$web/login" || return 1
  post "https://$web/api/track" \
    "{\"site_id\":\"35baa4c4820a\",\"hostname\":\"site-assistant-health.invalid\",\"pathname\":\"/probe/$id\",\"type\":\"pageview\"}" || return 1
  # Allow the one-second ingest queue to flush before the independent read.
  sleep 4
  local rows
  rows=$(k3s kubectl -n rybbit-backend exec deploy/backend -c backend -- node --input-type=module -e '
    import {clickhouseQuery as db} from "./dist/db/clickhouse/client.js";
    import Redis from "ioredis";
    const redis=new Redis({host:process.env.REDIS_HOST,password:process.env.REDIS_PASSWORD,maxRetriesPerRequest:1});
    try {
      if(await redis.ping()!=="PONG") process.exitCode=1;
      const result=await db.query({query:"SELECT count() AS n FROM analytics.events WHERE site_id=32 AND pathname={path:String}",query_params:{path:process.argv[1]},format:"JSONEachRow"});
      console.log((await result.json())[0].n);
    } finally {redis.disconnect();await db.close()}' "/probe/$id") || return 1
  [[ $rows == 1 ]]
}
report() {
  local status=503
  if "$2"; then status=200; fi
  printf 'result\t%s\t/write-read\t0\t%s\t-\t0\t0\t0\t0\tcomposite\n' "$1" "$status"
}
printf 'run\tv1\tsite-assistant\t%s\n' "$(date +%s)"
report "$site" assistant
report "$web" analytics
