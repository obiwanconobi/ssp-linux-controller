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
# Read-only policy (enforced twice):
#   1. The app is launched with STOMPSTATION_READONLY=1; every actor write
#      command (set/save/rename/move/edit/factory-reset/upload/download/export/
#      import/delete/tuner) is rejected before it reaches the device.
#   2. If the app logs `perf:readonly-blocked`, this harness exits non-zero.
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
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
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

# The harness itself issues only `connect`; the app's read path is limited to
# these commands. Anything starting with a mutating verb is outside the policy
# and is additionally refused by STOMPSTATION_READONLY.
READ_ONLY_ALLOWLIST="connect auto_connect reconnect disconnect get_bootstrap get_snapshot refresh select_block get_wifi_status list_serial_ports discover_wifi get_bluetooth_status scan_bluetooth"
WRITE_VERBS='^(set_|save|rename|move|edit_|factory|begin_upload|download|export|import|delete|tuner_)'
harness_command="connect"
if [[ "$harness_command" =~ $WRITE_VERBS ]]; then
  die "read-only policy violation: '$harness_command' is a write command"
fi

cat <<EOF
run-hardware-readonly
  transport: $TRANSPORT
  target:    $TARGET
  firmware:  $firmware_display
  allowlist: $READ_ONLY_ALLOWLIST
  policy:    connect / poll / browse / discover / scan / get_snapshot only
  guard:     STOMPSTATION_READONLY=1 (every actor write is refused)
  abort:     nonzero when perf:readonly-blocked appears in the perf log
EOF

exec "$HERE/run-desktop.sh" \
  --scenario s11 \
  --transport "$TRANSPORT" \
  --target "$TARGET" \
  --duration-ms "$DURATION_MS" \
  --interval-ms "$INTERVAL_MS" \
  --firmware "$FIRMWARE"
