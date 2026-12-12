#!/usr/bin/env bash
# Measure upload memory against the local simulator.
#
# Usage: scripts/perf/run-upload.sh --size-mib 2 --kind pnam
#                                    [--target tcp:127.0.0.1:45678]
#                                    [--label upload-pnam-2mib]
#
# The generated fixture is structurally valid but synthetic; it is only ever
# sent to the loopback simulator. A non-loopback target is refused.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RESULTS_DIR="$HERE/results"
SIM_PORT="${STOMPSTATION_SIM_PORT:-45678}"
TARGET="tcp:127.0.0.1:${SIM_PORT}"
SIZE_MIB=2
KIND=pnam
LABEL=""
CLI="${STOMPSTATION_CLI:-$ROOT/target/release/stomp}"

usage() {
  sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'run-upload: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --size-mib) SIZE_MIB="${2:-}"; shift 2 ;;
    --kind) KIND="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --label) LABEL="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[[ "$SIZE_MIB" =~ ^[0-9]+$ ]] && ((SIZE_MIB > 0 && SIZE_MIB <= 16)) \
  || die "--size-mib must be 1..16"
case "$KIND" in
  pnam) DEVICE_PATH='root\pnam_list'; MAX_MIB=2 ;;
  nam) DEVICE_PATH='root\nam_amp'; MAX_MIB=1 ;;
  *) die "only pnam/nam fixtures are generated" ;;
esac
((SIZE_MIB <= MAX_MIB)) \
  || die "--kind $KIND accepts at most ${MAX_MIB} MiB (slot size)"
# Refuse anything that is not obviously loopback.
host="${TARGET#tcp:}"
host="${host%%:*}"
[[ "$host" == "127.0.0.1" || "$host" == "localhost" ]] \
  || die "refusing non-loopback target '$TARGET'"

[[ -x "$CLI" ]] || die "missing $CLI; run: cargo build --release -p stomp-cli"
[[ -x "$ROOT/target/release/stomp-sim" ]] \
  || die "missing release simulator; run: cargo build --release -p stomp-sim"

mkdir -p "$RESULTS_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
[[ -n "$LABEL" ]] || LABEL="upload-$KIND-${SIZE_MIB}mib"
FIXTURE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/stomp-upload-XXXXXX")"
SIM_PID=""
cleanup() {
  if [[ -n "$SIM_PID" ]] && kill -0 "$SIM_PID" 2>/dev/null; then
    kill -TERM "$SIM_PID" 2>/dev/null || true
    wait "$SIM_PID" 2>/dev/null || true
  fi
  rm -rf "$FIXTURE_DIR"
}
trap cleanup EXIT INT TERM

port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

if ! port_open "$SIM_PORT"; then
  "$ROOT/target/release/stomp-sim" --port "$SIM_PORT" \
    >"$RESULTS_DIR/$LABEL-$STAMP.sim.log" 2>&1 &
  SIM_PID=$!
  for _ in $(seq 1 100); do
    port_open "$SIM_PORT" && break
    kill -0 "$SIM_PID" 2>/dev/null || die "simulator exited"
    sleep 0.05
  done
fi

FIXTURE="$FIXTURE_DIR/fixture.$KIND"
python3 - "$FIXTURE" "$SIZE_MIB" <<'PY'
import sys

path, size_mib = sys.argv[1], int(sys.argv[2])
target = size_mib * 1024 * 1024
head = b'{"version":"0.5.4","architecture":"WaveNet","config":{},"weights":['
tail = b'],"sample_rate":48000,"metadata":{"name":"perf upload","gear_type":"amp"}}'
remaining = target - len(head) - len(tail) - 3
with open(path, "wb") as handle:
    handle.write(head)
    # Deterministic, weakly compressible numeric weights. Pad with JSON
    # whitespace so the last value is never truncated mid-token.
    written = 0
    value = 0.123456789
    while True:
        chunk = f"{value:.9f},".encode()
        if written + len(chunk) > remaining:
            break
        handle.write(chunk)
        written += len(chunk)
        value = (value * 1.61803398875) % 1.0
    handle.write(b" " * (remaining - written))
    handle.write(b"0.0")
    handle.write(tail)
PY

TIME_LOG="$RESULTS_DIR/$LABEL-$STAMP.time.txt"
peak_rss_kb="$(python3 - "$CLI" "$TARGET" "$KIND" "$FIXTURE" "$DEVICE_PATH" \
  "$RESULTS_DIR/$LABEL-$STAMP.out.json" "$TIME_LOG" <<'MEASURE'
import resource
import subprocess
import sys

cli, target, kind, fixture, device_path, stdout_path, stderr_path = sys.argv[1:]
with open(stdout_path, "wb") as out, open(stderr_path, "wb") as err:
    result = subprocess.run(
        [cli, "upload", target, kind, fixture, "-", device_path],
        stdout=out,
        stderr=err,
    )
usage = resource.getrusage(resource.RUSAGE_CHILDREN)
print(usage.ru_maxrss)
raise SystemExit(result.returncode)
MEASURE
)"
fixture_bytes="$(stat -c %s "$FIXTURE")"
printf '{"label":"%s","kind":"%s","size_mib":%s,"fixture_bytes":%s,"peak_rss_kb":%s,"result":"PASS","time_log":"%s"}\n' \
  "$LABEL" "$KIND" "$SIZE_MIB" "$fixture_bytes" "${peak_rss_kb:-null}" "$TIME_LOG" \
  | tee "$RESULTS_DIR/$LABEL-$STAMP.json"
