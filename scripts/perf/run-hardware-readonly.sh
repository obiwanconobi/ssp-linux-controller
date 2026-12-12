#!/usr/bin/env bash
# Launch the desktop app against a real pedal *without* ever writing to it.
#
# Usage:
#   scripts/perf/run-hardware-readonly.sh --transport wifi|usb|ble \
#     --target <address> [--duration-ms 600000] [--firmware <version>]
#
#   wifi target examples: 192.168.1.50:80   tcp:192.168.1.50:80
#   usb target examples:  /dev/ttyACM0       serial:/dev/ttyACM0@115200
#   ble target examples:  AA:BB:CC:DD:EE:FF  ble:AA:BB:CC:DD:EE:FF
#
# Read-only enforcement (single runtime guard):
#   The app is launched with STOMPSTATION_READONLY=1. Every actor write command
#   is rejected before it reaches the device; the actor emits
#   `perf:readonly-on` at startup and `perf:readonly-blocked` if a write was
#   attempted. This wrapper fails closed unless it sees the readiness marker,
#   and exits non-zero if a write was blocked.
#
# The only operations performed are: connect, poll/browse (`get_snapshot`,
# `refresh`), discover/scan (Wi-Fi/BLE/serial enumeration) and copying the
# snapshot payload. Hardware writes are never part of a perf run.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
APP_BIN="${STOMPSTATION_BIN:-$ROOT/target/release/stompstation-desktop}"

TRANSPORT=""
TARGET=""
DURATION_MS="600000"
INTERVAL_MS="1000"
FIRMWARE=""

usage() {
  sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'run-hardware-readonly: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --transport) TRANSPORT="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --duration-ms) DURATION_MS="${2:-}"; shift 2 ;;
    --interval-ms) INTERVAL_MS="${2:-}"; shift 2 ;;
    --firmware) FIRMWARE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

case "$TRANSPORT" in
  wifi|usb|ble) ;;
  *) die "--transport must be wifi, usb, or ble (received '${TRANSPORT:-nothing}')" ;;
esac
[[ -n "$TARGET" ]] || die "--target is required"
[[ "$DURATION_MS" =~ ^[0-9]+$ ]] && ((DURATION_MS > 0)) \
  || die "--duration-ms must be a positive integer"

case "$TRANSPORT" in
  wifi)
    if [[ "$TARGET" != tcp:* ]]; then
      [[ "$TARGET" == *:* ]] || die "wifi target must be HOST:PORT or tcp:HOST:PORT"
      TARGET="tcp:$TARGET"
    fi
    ;;
  usb)
    if [[ "$TARGET" != serial:* ]]; then
      [[ "$TARGET" == /* ]] || die "usb target must be a device path or serial:PATH"
      TARGET="serial:$TARGET"
    fi
    ;;
  ble)
    if [[ "$TARGET" != ble:* ]]; then
      TARGET="ble:$TARGET"
    fi
    ;;
esac

# The actor's guard must be compiled into this binary; refuse to touch a real
# pedal with a build that predates it.
[[ -x "$APP_BIN" ]] || die "missing release binary $APP_BIN; run: cargo build --release --features custom-protocol -p stompstation-desktop"
if ! grep -aq "STOMPSTATION_READONLY" "$APP_BIN"; then
  die "release binary lacks the STOMPSTATION_READONLY guard; rebuild with cargo build --release --features custom-protocol -p stompstation-desktop"
fi

firmware_display="${FIRMWARE:-unknown — reported by the app after connect}"

cat <<EOF
run-hardware-readonly
  transport: $TRANSPORT
  target:    $TARGET
  firmware:  $firmware_display
  policy:    connect / poll / browse / discover / scan / get_snapshot only
  guard:     STOMPSTATION_READONLY=1 (single runtime actor guard)
  ready:     fail closed unless perf:readonly-on is emitted at startup
  abort:     nonzero on perf:readonly-blocked or a missing readiness marker
EOF

if result_path="$("$HERE/run-desktop.sh" \
    --scenario s11 \
    --transport "$TRANSPORT" \
    --target "$TARGET" \
    --duration-ms "$DURATION_MS" \
    --interval-ms "$INTERVAL_MS" \
    --firmware "$FIRMWARE")"; then
  run_status=0
else
  run_status=$?
fi

if ((run_status != 0)); then
  printf 'run-hardware-readonly: read-only run failed (exit %s)\n' "$run_status" >&2
  exit "$run_status"
fi
[[ -n "$result_path" && -f "$result_path" ]] \
  || die "run-desktop.sh did not produce a result JSON"

log_name="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["app_log"])' "$result_path")"
log_path="$(dirname "$result_path")/$log_name"

if ! grep -q '^perf:readonly-on' "$log_path" 2>/dev/null; then
  die "perf:readonly-on readiness marker is missing; refusing to trust this read-only run"
fi
if grep -q 'perf:readonly-blocked' "$log_path" 2>/dev/null; then
  die "read-only guard blocked a device write; the run is not read-only"
fi

printf 'run-hardware-readonly: read-only run verified (%s)\n' "$result_path" >&2
printf '%s\n' "$result_path"
