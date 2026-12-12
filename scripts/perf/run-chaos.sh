#!/usr/bin/env bash
# Run the device-link chaos matrix against the local simulator.
#
# Usage: scripts/perf/run-chaos.sh [--duration-ms N] [--modes "pass loss ..."]
#                                  [--reconnect-cycles N] [--skip-reconnect]
#
# Each mode starts a fresh proxy in front of the simulator and runs the release
# desktop app for --duration-ms. `blackhole` and `half-open` are expected NOT to
# connect; every other mode must reach first-snapshot. A final reconnect check
# drops and restores the proxy link --reconnect-cycles times and records
# detection, reconnect latency, FD/thread counts, and RSS. Read-only: no
# device write is issued.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RESULTS_DIR="$HERE/results"
SIM_PORT="${STOMPSTATION_SIM_PORT:-45678}"
PROXY_PORT="${CHAOS_PROXY_PORT:-46000}"
DURATION_MS=15000
RECONNECT_CYCLES=10
MODES="pass latency loss blackhole half-open"

usage() {
  sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'run-chaos: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --duration-ms) DURATION_MS="${2:-}"; shift 2 ;;
    --modes) MODES="${2:-}"; shift 2 ;;
    --reconnect-cycles) RECONNECT_CYCLES="${2:-}"; shift 2 ;;
    --skip-reconnect) RECONNECT_CYCLES=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[[ "$DURATION_MS" =~ ^[0-9]+$ ]] && ((DURATION_MS > 0)) \
  || die "--duration-ms must be a positive integer"
[[ "$RECONNECT_CYCLES" =~ ^[0-9]+$ ]] || die "--reconnect-cycles must be an integer"

for mode in $MODES; do
  case "$mode" in
    pass | latency | loss | blackhole | half-open) ;;
    *) die "unknown chaos mode: $mode" ;;
  esac
done

[[ -x "${STOMPSTATION_BIN:-$ROOT/target/release/stompstation-desktop}" ]] \
  || die "missing release desktop binary; run: cargo build --release --features custom-protocol -p stompstation-desktop"
[[ -x "$ROOT/target/release/stomp-sim" ]] \
  || die "missing release simulator; run: cargo build --release -p stomp-sim"
command -v python3 >/dev/null 2>&1 || die "python3 is required"

mkdir -p "$RESULTS_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SUMMARY="$RESULTS_DIR/chaos-matrix-$STAMP.json"
SIM_PID=""
PROXY_PID=""

cleanup() {
  for pid in "$PROXY_PID" "$SIM_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT INT TERM

port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

if port_open "$SIM_PORT"; then
  printf 'run-chaos: reusing simulator on 127.0.0.1:%s\n' "$SIM_PORT" >&2
else
  "$ROOT/target/release/stomp-sim" --port "$SIM_PORT" \
    >"$RESULTS_DIR/chaos-simulator-$STAMP.log" 2>&1 &
  SIM_PID=$!
  for _ in $(seq 1 100); do
    port_open "$SIM_PORT" && break
    kill -0 "$SIM_PID" 2>/dev/null || die "simulator exited; see the simulator log"
    sleep 0.05
  done
fi

FIRST=1
{
  printf '[\n'
  for mode in $MODES; do
    proxy_log="$RESULTS_DIR/chaos-$mode-$STAMP.proxy.json"
    app_label="chaos-$mode"
    python3 "$HERE/chaos-proxy.py" \
      --listen "127.0.0.1:${PROXY_PORT}" \
      --target "127.0.0.1:${SIM_PORT}" \
      --mode "$mode" \
      >"$proxy_log" 2>"$RESULTS_DIR/chaos-$mode-$STAMP.proxy.log" &
    PROXY_PID=$!
    for _ in $(seq 1 100); do
      port_open "$PROXY_PORT" && break
      sleep 0.05
    done

    status=0
    "$HERE/run-desktop.sh" --scenario s2 \
      --target "tcp:127.0.0.1:${PROXY_PORT}" \
      --duration-ms "$DURATION_MS" --label "$app_label" \
      >"$RESULTS_DIR/chaos-$mode-$STAMP.run.log" 2>&1 || status=$?

    kill -TERM "$PROXY_PID" 2>/dev/null || true
    wait "$PROXY_PID" 2>/dev/null || true
    PROXY_PID=""

    expected_connected=true
    if [[ "$mode" == "blackhole" || "$mode" == "half-open" ]]; then
      expected_connected=false
    fi
    connected=false
    if ((status == 0)); then
      connected=true
    fi

    ok=true
    if [[ "$expected_connected" == "true" && "$connected" != "true" ]]; then
      ok=false
    fi
    if [[ "$expected_connected" == "false" && "$connected" == "true" ]]; then
      ok=false
    fi

    ((FIRST)) || printf ',\n'
    FIRST=0
    printf '{"mode":"%s","expected_connected":%s,"connected":%s,"exit":%d,"ok":%s,"proxy":%s}' \
      "$mode" "$expected_connected" "$connected" "$status" "$ok" \
      "$(tail -n 1 "$proxy_log" 2>/dev/null || printf '{}')"

    if [[ "$ok" != "true" ]]; then
      printf '\nrun-chaos: mode %s did not match its expected outcome\n' "$mode" >&2
      printf '\n]\n' >>"$SUMMARY"
      exit 1
    fi
  done
  printf '\n]\n'
} >"$SUMMARY"

printf 'run-chaos: matrix written to %s\n' "$SUMMARY" >&2

if ((RECONNECT_CYCLES > 0)); then
  python3 "$HERE/chaos-stability.py" \
    --cycles "$RECONNECT_CYCLES" \
    --result "$RESULTS_DIR/chaos-reconnect-$STAMP.json" \
    --app-log "$RESULTS_DIR/chaos-reconnect-$STAMP.app.log" \
    --samples "$RESULTS_DIR/chaos-reconnect-$STAMP.samples.jsonl"
fi

printf 'CHAOS MATRIX PASSED\n'
