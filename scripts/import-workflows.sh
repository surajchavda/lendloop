#!/usr/bin/env bash
# Loads the three workflows from n8n/workflows into the running n8n container
# and publishes (activates) them. Safe to re-run: workflows keep their ids, so
# an import replaces the previous version instead of creating a copy.
set -euo pipefail
cd "$(dirname "$0")/.."
N8N_URL="http://localhost:${N8N_PORT:-5678}"

# Readiness (unlike healthz) is 200 only once the database is migrated. On a new
# volume, running the n8n CLI during the migration starts a second one and
# crashes the server.
wait_until_ready() {
  echo "Waiting for n8n..."
  for _ in $(seq 1 150); do
    curl -sf "$N8N_URL/healthz/readiness" > /dev/null && return 0
    sleep 2
  done
  echo "n8n did not become ready in 5 minutes. See: docker compose logs n8n" >&2
  exit 1
}

wait_until_ready
docker compose exec -T n8n n8n import:workflow --separate --input=/workflows
# The error handler first, so the other two can reference it.
for id in LendLoopErrors0001 LendLoopNotify0001 LendLoopOverdue001; do
  docker compose exec -T n8n n8n publish:workflow --id="$id"
done
# n8n registers webhooks and schedules for CLI-published workflows on start-up.
docker compose restart n8n
wait_until_ready
# Readiness answers before the webhooks are registered. An unsigned request gets
# 401 once the workflow is listening, and 404 until then.
until [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$N8N_URL/webhook/lendloop/loan-events")" = "401" ]; do sleep 2; done
echo "Workflows imported and active."
