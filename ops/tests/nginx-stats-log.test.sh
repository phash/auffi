#!/usr/bin/env bash
# ops/tests/nginx-stats-log.test.sh — the viewer's second access log feeds the
# server-side Matomo import (ops/matomo-import.sh). It may carry a truncated IP,
# the user agent and a query-less referrer — never the full client IP, never a
# query string (the viewer's ?code=<live session code>), and never a line for a
# request that carries a code. Behaviour was checked against a real nginx on
# 2026-12-20 (health check, ?code=, assets, 404, POST, DNT and GPC produce no line).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/harness.sh"

file="${OPS_DIR}/../nginx/auffi-viewer.conf"

echo "# access_log wiring"
assert_eq "1" "$(grep -cE '^    access_log /dev/stdout auffi_stats if=\$auffi_stats_loggable;$' "${file}")" \
  "stats log is written only when \$auffi_stats_loggable"

fmt="$(awk '/^log_format auffi_stats/{f=1} f{print} f && /;\s*$/{exit}' "${file}")"
assert_contains "${fmt}" "log_format auffi_stats" "defines log_format auffi_stats"
for banned in '$remote_addr' '$http_x_forwarded_for' '$realip_remote_addr' '$request_uri' '$args' '$query_string' '$http_referer' '$arg_code'; do
  assert_not_contains "${fmt}" "${banned}" "stats log_format omits ${banned}"
done
assert_eq "" "$(grep -oE '\$request([^_a-z]|$)' <<<"${fmt}" || true)" "stats log_format omits the raw \$request line"
for needed in '$auffi_stats_ip' '$auffi_log_path' '$auffi_stats_ref'; do
  assert_contains "${fmt}" "${needed}" "stats log_format logs ${needed}"
done

echo "# IP truncation"
ipmap="$(awk '/^map \$http_x_forwarded_for \$auffi_stats_ip/{f=1} f{print} f && /^\}/{exit}' "${file}")"
assert_contains "${ipmap}" '$auffi_v4.0.0' "IPv4 is cut to /16"
assert_contains "${ipmap}" '$auffi_v6::' "IPv6 is cut to /32"
assert_contains "${ipmap}" 'default  ""' "anything else logs no IP (and is not loggable)"

echo "# referrer loses its query"
refmap="$(awk '/^map \$http_referer \$auffi_stats_ref/{f=1} f{print} f && /^\}/{exit}' "${file}")"
assert_contains "${refmap}" '[^?#]*' "referrer is cut at ? or #"

echo "# a request with ?code= is never logged"
codemap="$(awk '/^map \$arg_code \$auffi_stats_no_code/{f=1} f{print} f && /^\}/{exit}' "${file}")"
assert_contains "${codemap}" 'default 0' "any code value makes the request unloggable"
gate="$(awk '/\$auffi_stats_loggable \{/{f=1} f{print} f && /^\}/{exit}' "${file}")"
assert_contains "${gate}" '~^GET:1111:.' "only GET + no code + page + 200/304 + no DNT/GPC + a proxied client IP"
optout="$(awk '/\$auffi_stats_no_optout \{/{f=1} f{print} f && /^\}/{exit}' "${file}")"
assert_contains "${optout}" '$http_dnt$http_sec_gpc' "DNT and Sec-GPC are both read"
assert_contains "${optout}" '"~1"    0' "either one set to 1 opts out"
assert_contains "${gate}" 'default       0' "everything else is not logged"

finish
