#!/usr/bin/env bash
# ops/tests/matomo-import.test.sh — runs ops/matomo-import.sh against stubbed
# docker/python3 and checks which log lines reach import_logs.py: crawlers from
# the listed Google Cloud ranges send browser user agents, so only their (cut)
# IP gives them away; visitors from neighbouring ranges must still be counted.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/harness.sh"

work="${TMP}"
mkdir "${work}/bin" "${work}/state"

cat > "${work}/bin/docker" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == logs ]]; then cat "${STUB_LOG}"; fi
STUB
cat > "${work}/bin/python3" <<'STUB'
#!/usr/bin/env bash
cp "${@: -1}" "${STUB_IMPORTED}"
exit "${STUB_IMPORT_EXIT:-0}"
STUB
chmod +x "${work}/bin/docker" "${work}/bin/python3"

line() { printf '%s - - [22/Dec/2026:09:00:00 +0000] "GET / HTTP/1.1" 200 1 "-" "Mozilla/5.0 Firefox/121.0"\n' "$1"; }

run_import() {
  rm -f "${work}/imported"
  PATH="${work}/bin:${PATH}" AUFFI_MATOMO_DIR="${work}/state" \
    STUB_LOG="${work}/log" STUB_IMPORTED="${work}/imported" \
    bash "${OPS_DIR}/matomo-import.sh"
}

echo "# cloud crawler ranges are dropped, neighbours stay"
{
  for ip in 34.91.0.0 34.96.0.0 35.214.0.0 35.215.0.0; do line "${ip}"; done
  for ip in 34.9.0.0 34.90.0.0 35.21.0.0 35.216.0.0 134.91.0.0 91.34.0.0 2a02:908::; do line "${ip}"; done
  echo '34.90.0.0 not a stats line'
} > "${work}/log"
run_import
assert_eq "34.9.0.0 34.90.0.0 35.21.0.0 35.216.0.0 134.91.0.0 91.34.0.0 2a02:908::" \
  "$(cut -d' ' -f1 "${work}/imported" | paste -sd' ')" "only the four listed /16 ranges are missing"

echo "# a window with nothing but crawlers"
line 34.91.0.0 > "${work}/log"
echo 1 > "${work}/state/last-ts"
run_import
assert_eq "no" "$([[ -e "${work}/imported" ]] && echo yes || echo no)" "no import is started"
assert_eq "yes" "$([[ "$(cat "${work}/state/last-ts")" -gt 1 ]] && echo yes || echo no)" "the window still advances"

echo "# a failed import keeps the window"
line 91.14.0.0 > "${work}/log"
echo 1 > "${work}/state/last-ts"
STUB_IMPORT_EXIT=1 run_import || true
assert_eq "1" "$(cat "${work}/state/last-ts")" "last-ts is untouched"

finish
