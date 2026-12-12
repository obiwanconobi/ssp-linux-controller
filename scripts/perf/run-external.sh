#!/usr/bin/env bash
# Run one external-request scenario and summarize the traffic the app makes.
#
# Usage:
#   scripts/perf/run-external.sh --scenario update|about|tone-list|tone-detail|download
#                                [--duration-ms N] [--listen 127.0.0.1:46100]
#                                [--label NAME] [--app-bin PATH]
#                                [--require-requests]
#   scripts/perf/run-external.sh --self-test
#
# The app starts with HTTP_PROXY/HTTPS_PROXY (upper and lower case) pointing at
# recording-proxy.py. The proxy records method, host, path, status and
# request/response byte counts to `scripts/perf/results/`.
#
# Scenario notes:
#   update       Launch update check. Runs by itself on every cold start.
#   about        Settings -> About update check (same GitHub endpoint; the
#                launch check fires first). Open About in the window if you
#                want the panel's own retry counted.
#   tone-list    TONE3000 catalog list (needs a client id and a connected
#                account; navigate to the TONE3000 tab manually).
#   tone-detail  TONE3000 tone detail (same prerequisites).
#   download     TONE3000 model download (same prerequisites).
#
# No UI automation is bundled: About and TONE3000 scenarios start the app and
# hold the session open so a human can drive the panel while the proxy records.
# A zero count is reported honestly, not treated as success.
#
# TLS is opaque: CONNECT records the authority, status and raw tunnel byte
# counts; request/response bodies are never decrypted.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RESULTS_DIR="$HERE/results"
APP_BIN="${STOMPSTATION_BIN:-$ROOT/target/release/stompstation-desktop}"
LISTEN="${STOMPSTATION_PROXY_LISTEN:-127.0.0.1:46100}"

SCENARIO=""
DURATION_MS=""
LABEL=""
SELF_TEST=0
REQUIRE_REQUESTS=0

usage() {
  sed -n '2,34p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'run-external: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --scenario) SCENARIO="${2:-}"; shift 2 ;;
    --duration-ms) DURATION_MS="${2:-}"; shift 2 ;;
    --listen) LISTEN="${2:-}"; shift 2 ;;
    --label) LABEL="${2:-}"; shift 2 ;;
    --app-bin) APP_BIN="${2:-}"; shift 2 ;;
    --require-requests) REQUIRE_REQUESTS=1; shift ;;
    --self-test) SELF_TEST=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

scenario_info() {
  local scenario="$1"
  case "$scenario" in
    update)
      INFO_DURATION_MS=15000
      INFO_HOST="api.github.com"
      INFO_DESCRIPTION="launch update check (GitHub releases API)"
      INFO_NOTE="the check starts by itself at launch; no interaction is needed"
      ;;
    about)
      INFO_DURATION_MS=25000
      INFO_HOST="api.github.com"
      INFO_DESCRIPTION="Settings -> About update check"
      INFO_NOTE="open Settings -> About in the running window to exercise the panel check"
      ;;
    tone-list)
      INFO_DURATION_MS=25000
      INFO_HOST="www.tone3000.com"
      INFO_DESCRIPTION="TONE3000 catalog list"
      INFO_NOTE="needs STOMPSTATION_TONE3000_CLIENT_ID and a connected account; open the TONE3000 tab"
      ;;
    tone-detail)
      INFO_DURATION_MS=30000
      INFO_HOST="www.tone3000.com"
      INFO_DESCRIPTION="TONE3000 tone detail"
      INFO_NOTE="needs STOMPSTATION_TONE3000_CLIENT_ID and a connected account; open a tone in the TONE3000 tab"
      ;;
    download)
      INFO_DURATION_MS=60000
      INFO_HOST="www.tone3000.com"
      INFO_DESCRIPTION="TONE3000 model download"
      INFO_NOTE="needs STOMPSTATION_TONE3000_CLIENT_ID, a connected account, and a completed download"
      ;;
    *)
      return 1
      ;;
  esac
}

if ((SELF_TEST)); then
  python3 "$HERE/recording-proxy.py" --self-test
  bash -n "${BASH_SOURCE[0]}"
  for scenario in update about tone-list tone-detail download; do
    scenario_info "$scenario" || die "scenario table is missing $scenario"
    [[ "$INFO_DURATION_MS" =~ ^[0-9]+$ ]] || die "bad duration for $scenario"
    [[ -n "$INFO_HOST" && -n "$INFO_DESCRIPTION" ]] || die "incomplete info for $scenario"
  done
  printf 'RUN-EXTERNAL SELF-TEST PASSED\n'
  exit 0
fi

[[ -n "$SCENARIO" ]] || die "--scenario is required"
scenario_info "$SCENARIO" || die "--scenario must be one of update, about, tone-list, tone-detail, download"
: "${DURATION_MS:=$INFO_DURATION_MS}"
EXPECTED_HOST="$INFO_HOST"
DESCRIPTION="$INFO_DESCRIPTION"
SCENARIO_NOTE="$INFO_NOTE"

[[ "$DURATION_MS" =~ ^[0-9]+$ ]] && ((DURATION_MS > 0)) \
  || die "--duration-ms must be a positive integer"
[[ -n "$LABEL" ]] || LABEL="$SCENARIO"

command -v python3 >/dev/null 2>&1 || die "python3 is required"
[[ -x "$APP_BIN" ]] || die "missing release binary $APP_BIN; run: cargo build --release --features custom-protocol -p stompstation-desktop"
[[ -n "${DISPLAY:-}" ]] || die "no DISPLAY; run headless through: xvfb-run -a scripts/perf/run-external.sh ..."

mkdir -p "$RESULTS_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$RESULTS_DIR/external-$LABEL-$STAMP.jsonl"
SUMMARY_JSON="$RESULTS_DIR/external-$LABEL-$STAMP.json"
APP_LOG="$RESULTS_DIR/external-$LABEL-$STAMP.log"
PROXY_LOG="$RESULTS_DIR/external-$LABEL-$STAMP.proxy.log"

PROXY_PID=""
APP_PID=""
APP_EXIT="not-started"
HOLD_MS=0

cleanup() {
  if [[ -n "$APP_PID" ]] && kill -0 "$APP_PID" 2>/dev/null; then
    kill -TERM "$APP_PID" 2>/dev/null || true
    for _ in $(seq 1 100); do
      kill -0 "$APP_PID" 2>/dev/null || break
      sleep 0.05
    done
    kill -KILL "$APP_PID" 2>/dev/null || true
  fi
  if [[ -n "$PROXY_PID" ]] && kill -0 "$PROXY_PID" 2>/dev/null; then
    kill -TERM "$PROXY_PID" 2>/dev/null || true
    wait "$PROXY_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

PROXY_PORT="${LISTEN##*:}"
[[ "$PROXY_PORT" =~ ^[0-9]+$ ]] || die "--listen must be HOST:PORT"

if port_open "$PROXY_PORT"; then
  die "$LISTEN is already in use; choose another --listen port"
fi

python3 "$HERE/recording-proxy.py" --listen "$LISTEN" --record "$RECORD" \
  >"$PROXY_LOG" 2>&1 &
PROXY_PID=$!
for _ in $(seq 1 100); do
  port_open "$PROXY_PORT" && break
  kill -0 "$PROXY_PID" 2>/dev/null || die "proxy exited; see $PROXY_LOG"
  sleep 0.05
done
port_open "$PROXY_PORT" || die "proxy did not listen on $LISTEN"

PROXY_URL="http://$LISTEN"
APP_ENV=(
  env
  "HTTP_PROXY=$PROXY_URL" "HTTPS_PROXY=$PROXY_URL" "ALL_PROXY=$PROXY_URL"
  "http_proxy=$PROXY_URL" "https_proxy=$PROXY_URL" "all_proxy=$PROXY_URL"
  "NO_PROXY=127.0.0.1,localhost" "no_proxy=127.0.0.1,localhost"
  "STOMPSTATION_PERF_LOG=1" "STOMPSTATION_NO_DEVICE=1"
)

printf 'run-external: %s — %s\n' "$SCENARIO" "$DESCRIPTION" >&2
printf 'run-external: proxy %s, app %s, hold %s ms\n' "$LISTEN" "$APP_BIN" "$DURATION_MS" >&2
printf 'run-external: %s\n' "$SCENARIO_NOTE" >&2
if [[ "$SCENARIO" == "about" ]]; then
  printf 'run-external: note: the launch update check uses the same endpoint, so counts also include it\n' >&2
fi

"${APP_ENV[@]}" "$APP_BIN" >"$APP_LOG" 2>&1 &
APP_PID=$!

READINESS_TIMEOUT_S=60
READY=0
for _ in $(seq 1 $((READINESS_TIMEOUT_S * 20))); do
  if grep -q 'perf:bootstrap-complete' "$APP_LOG" 2>/dev/null; then
    READY=1
    break
  fi
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    break
  fi
  sleep 0.05
done

if ((READY)); then
  printf 'run-external: perf:bootstrap-complete seen; holding the window for %s ms\n' \
    "$DURATION_MS" >&2
else
  printf 'run-external: warning: perf:bootstrap-complete was not seen; holding %s ms anyway\n' \
    "$DURATION_MS" >&2
fi

HOLD_START_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"
remaining_ms="$DURATION_MS"
while ((remaining_ms > 0)); do
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    break
  fi
  step_ms=$((remaining_ms > 250 ? 250 : remaining_ms))
  sleep "$(printf '0.%03d' "$step_ms")"
  remaining_ms=$((remaining_ms - step_ms))
done
HOLD_END_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"
HOLD_MS=$((HOLD_END_MS - HOLD_START_MS))

if kill -0 "$APP_PID" 2>/dev/null; then
  kill -TERM "$APP_PID" 2>/dev/null || true
  for _ in $(seq 1 100); do
    kill -0 "$APP_PID" 2>/dev/null || break
    sleep 0.05
  done
  if kill -0 "$APP_PID" 2>/dev/null; then
    kill -KILL "$APP_PID" 2>/dev/null || true
    APP_EXIT="SIGKILL-after-SIGTERM"
  else
    APP_EXIT="SIGTERM"
  fi
else
  APP_EXIT="exited-early"
fi
wait_status=0
wait "$APP_PID" 2>/dev/null || wait_status=$?
APP_PID=""
APP_EXIT="$APP_EXIT/wait=$wait_status"

# Give closed sockets a moment to finish their tunnel records before the proxy
# stops. Active CONNECT records are written when the tunnel closes, which the
# app exit above triggers.
sleep 1

kill -TERM "$PROXY_PID" 2>/dev/null || true
wait "$PROXY_PID" 2>/dev/null || true
PROXY_PID=""

python3 "$HERE/recording-proxy.py" \
  --summarize "$RECORD" \
  --summary-json "$SUMMARY_JSON" \
  --scenario "$SCENARIO" \
  --expected-host "$EXPECTED_HOST"

REQUESTS="$(python3 - "$SUMMARY_JSON" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    print(json.load(handle).get("requests", 0))
PY
)"

LOG_MENTIONS="$(grep -ciE 'api\.github\.com|releases/latest' "$APP_LOG" 2>/dev/null || true)"
: "${LOG_MENTIONS:=0}"

python3 - "$SUMMARY_JSON" "$APP_BIN" "$APP_LOG" "$APP_EXIT" "$HOLD_MS" \
  "$SCENARIO" "$SCENARIO_NOTE" "$LOG_MENTIONS" <<'PY'
import json
import sys

path, binary, log, app_exit, hold_ms, scenario, note, log_mentions = sys.argv[1:9]
with open(path, encoding="utf-8") as handle:
    data = json.load(handle)
data["app"] = {
    "binary": binary,
    "log": log,
    "exit": app_exit,
    "hold_ms": int(hold_ms),
}
data["scenario_note"] = note
data["app_log_update_check_mentions"] = int(log_mentions or 0)
data["limitations"] = [
    "WebKit/WebView traffic is visible only when WebKitGTK honours HTTP_PROXY/HTTPS_PROXY; a zero count is inconclusive for the update check.",
    "CONNECT records the authority, status and raw tunnel bytes; TLS bodies are never decrypted.",
    "The About panel and the launch check use the same GitHub endpoint, so About counts are not isolated from the launch check.",
    "About and TONE3000 scenarios need manual UI interaction (and TONE3000 needs a client id plus a connected account).",
]
with open(path, "w", encoding="utf-8") as handle:
    json.dump(data, handle, indent=2, sort_keys=True)
    handle.write("\n")
PY

printf 'run-external: app log %s\n' "$APP_LOG" >&2
printf 'run-external: proxy log %s\n' "$PROXY_LOG" >&2
printf 'run-external: record %s\n' "$RECORD" >&2

if ((REQUESTS > 0)); then
  printf 'run-external: observed %s external request(s); summary %s\n' \
    "$REQUESTS" "$SUMMARY_JSON" >&2
else
  printf 'run-external: no external requests were recorded for scenario %s\n' "$SCENARIO" >&2
  printf '  update checks run in the WebView: a zero count means the webview bypassed the proxy\n' >&2
  printf '  or the check failed before connecting. Rust-side TONE3000 traffic would still appear.\n' >&2
  printf '  app-log update-check mentions: %s (the app does not log the WebView fetch itself)\n' \
    "$LOG_MENTIONS" >&2
  if ((REQUIRE_REQUESTS)); then
    exit 3
  fi
fi

if ((REQUESTS == 0)) && [[ "$SCENARIO" == "update" ]]; then
  printf 'run-external: limitation: WebKit may bypass HTTP_PROXY; use --scenario about and open the panel, or treat this as no byte attribution\n' >&2
fi

printf 'run-external: wrote %s\n' "$SUMMARY_JSON" >&2
