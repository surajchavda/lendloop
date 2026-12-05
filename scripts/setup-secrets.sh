#!/usr/bin/env bash
# Generates the three integration secrets and installs each on both sides:
#   n8n/.env  (read by docker compose)  and  the Convex deployment.
# The values are never printed. Re-running rotates both secrets; restart n8n after.
set -euo pipefail
cd "$(dirname "$0")/.."

SITE_URL="${1:-http://host.docker.internal:3211}"
WEBHOOK_URL="${2:-http://localhost:5678/webhook/lendloop/loan-events}"

webhook_secret="$(openssl rand -hex 32)"
automation_secret="$(openssl rand -hex 32)"
error_report_secret="$(openssl rand -hex 32)"

umask 077
cat > n8n/.env <<ENV
LENDLOOP_WEBHOOK_SECRET=${webhook_secret}
LENDLOOP_AUTOMATION_SECRET=${automation_secret}
LENDLOOP_ERROR_REPORT_SECRET=${error_report_secret}
LENDLOOP_CONVEX_SITE_URL=${SITE_URL}
ENV

npx convex env set N8N_WEBHOOK_SECRET "${webhook_secret}" > /dev/null
npx convex env set AUTOMATION_SECRET "${automation_secret}" > /dev/null
npx convex env set ERROR_REPORT_SECRET "${error_report_secret}" > /dev/null
npx convex env set N8N_WEBHOOK_URL "${WEBHOOK_URL}" > /dev/null

echo "Secrets written to n8n/.env and to the Convex deployment (values not shown)."
echo "n8n will call Convex at: ${SITE_URL}"
echo "Convex will call n8n at: ${WEBHOOK_URL}"
echo "Now (re)start n8n:  docker compose up -d --force-recreate"
