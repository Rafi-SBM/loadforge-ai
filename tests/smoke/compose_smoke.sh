#!/usr/bin/env bash
set -euo pipefail
trap 'docker compose -f lab/compose.yml down -v' EXIT
docker compose -f lab/compose.yml up -d --build
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8080/health >/tmp/loadforge-health.json; then break; fi
  sleep 2
  if [ "$attempt" = 30 ]; then echo "DemoShop did not become healthy" >&2; exit 1; fi
done
grep -q '"status": "ok"' /tmp/loadforge-health.json
curl --fail-with-body -X POST -H 'content-type: application/json' -d '{"cart_id":"demo-cart"}' http://127.0.0.1:8080/checkout
echo
if command -v k6 >/dev/null 2>&1; then
  LOADFORGE_BASE_URL=http://127.0.0.1:8080 k6 run k6/smoke.js
fi
