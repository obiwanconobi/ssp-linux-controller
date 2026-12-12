#!/usr/bin/env bash
# Run the desktop app against the simulator through one chaos mode.
# Usage: scripts/perf/run-chaos.sh [pass|latency|loss|blackhole|half-open] [ms]
set -euo pipefail

mode="${1:-pass}"
duration="${2:-20000}"
proxy_port="${CHAOS_PROXY_PORT:-46000}"

case "$mode" in
  pass | latency | loss | blackhole | half-open) ;;
  *)
    echo "unknown chaos mode: $mode" >&2
    exit 2
    ;;
esac

python3 scripts/perf/chaos-proxy.py \
  --listen "127.0.0.1:${proxy_port}" \
  --target "127.0.0.1:45678" \
  --mode "$mode" &
proxy_pid=$!
trap 'kill "$proxy_pid" 2>/dev/null || true' EXIT

sleep 1
scripts/perf/run-desktop.sh --scenario s2 \
  --target "tcp:127.0.0.1:${proxy_port}" \
  --duration-ms "$duration"
