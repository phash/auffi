#!/usr/bin/env bash
# ops/matomo-import.sh — imports the auffi-viewer statistics log into the
# self-hosted Matomo (site 6): server-side reach measurement without a consent
# banner and without any script in the browser. Runs on prod from cron, hourly
# (installed 2026-12-20; see docs/matomo-dsgvo.md and docs/ops-runbook.md).
#
# - Reads only the `auffi_stats` lines nginx writes (nginx/auffi-viewer.conf):
#   IP already cut to IPv4 /16 / IPv6 /32, path and referrer without query,
#   no line at all for a request with ?code=, assets, 404s or health checks.
# - Imports the window (last run, this run]; a failed import leaves last-ts
#   untouched, so the next run retries the same window.
# - import_logs.py is copied fresh from the Matomo container each run; it
#   skips known bots on its own; deploy.sh health checks (UA
#   auffi-deploy-check) and curl/wget are excluded here.
# - Crawlers from Google Cloud pose as browsers, so no user agent filter
#   catches them; CLOUD_CRAWLERS drops their /16 ranges (half of all visits on
#   2026-12-21/22). Cost: a real visitor behind a VPN in these ranges is lost.
# - Token: matomo-import.auth.ini (0600) beside the state, never in the repo.
set -euo pipefail

STATE_DIR="${AUFFI_MATOMO_DIR:-/opt/screenie/matomo}"
MATOMO_URL="${AUFFI_MATOMO_URL:-https://musikersuche.org/matomo/}"
SITE_ID="${AUFFI_MATOMO_SITE_ID:-6}"
CLOUD_CRAWLERS='^(34\.91|34\.96|35\.214|35\.215)\.'

cd "${STATE_DIR}"
exec 9>lock
flock -n 9 || exit 0

docker cp -q musikersuche-matomo:/var/www/html/misc/log-analytics/import_logs.py import_logs.py

now="$(date -u +%s)"
last="$(cat last-ts 2>/dev/null || echo $((now - 3600)))"

docker logs --since "${last}" --until "${now}" auffi-viewer 2>/dev/null \
  | grep -E '^[0-9A-Fa-f:.]+ - - \[' \
  | grep -vE "${CLOUD_CRAWLERS}" > batch.log || true

if [[ -s batch.log ]]; then
  python3 import_logs.py \
    --url="${MATOMO_URL}" \
    --auth-config=matomo-import.auth.ini \
    --idsite="${SITE_ID}" \
    --log-format-name=ncsa_extended \
    --useragent-exclude=deploy-check \
    --useragent-exclude=curl/ \
    --useragent-exclude=Wget \
    --recorders=2 \
    batch.log > import.log 2>&1
fi

echo "${now}" > last-ts
rm -f batch.log
