#!/usr/bin/env bash
# Run one desktop performance scenario against the release binary.
#
# Usage:
#   scripts/perf/run-desktop.sh --scenario s1|s2|s3 [--duration-ms N] [--short]
#                               [--target tcp:HOST:PORT] [--interval-ms N]
#
# Scenarios:
#   s1  cold start with no device          default 10 s
#   s2  cold start, simulator over TCP     default 60 s
#   s3  idle connected                     default 600 s (--short: 60 s)
#   s11 hardware read-only (internal; used by run-hardware-readonly.sh)
#
# The display is Xvfb when `xvfb-run` (or `Xvfb`) is available. Otherwise the
# current DISPLAY is reused and the result is tagged as a shared, noisy
# desktop. Both modes are recorded in the result JSON. If neither exists the
# run fails with an explicit message.
#
# Readiness waits for `perf:first-snapshot` (or `perf:bootstrap-complete` for
# s1) in the app's stderr log, then samples the process tree with
# sample-proc.py, sends SIGTERM, and writes
# `scripts/perf/results/<label>-<timestamp>.json`.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RESULTS_DIR="$HERE/results"
APP_BIN="${STOMPSTATION_BIN:-$ROOT/target/release/stompstation-desktop}"
SIM_BIN="$ROOT/target/release/stomp-sim"
SIM_PORT="${STOMPSTATION_SIM_PORT:-45678}"

SCENARIO=""
DURATION_MS=""
INTERVAL_MS="1000"
TARGET=""
SHORT=0
TRANSPORT=""
FIRMWARE=""
LABEL=""

usage() {
  sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'run-desktop: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --scenario) SCENARIO="${2:-}"; shift 2 ;;
    --duration-ms) DURATION_MS="${2:-}"; shift 2 ;;
    --interval-ms) INTERVAL_MS="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --transport) TRANSPORT="${2:-}"; shift 2 ;;
    --firmware) FIRMWARE="${2:-}"; shift 2 ;;
    --label) LABEL="${2:-}"; shift 2 ;;
    --short) SHORT=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

case "$SCENARIO" in
  s1)
    : "${DURATION_MS:=10000}"
    scenario_description="cold start, no device (hardware probing disabled)"
    needs_simulator=0
    readiness_marker="bootstrap-complete"
    ;;
  s2)
    : "${DURATION_MS:=60000}"
    scenario_description="cold start, simulator auto-connect over TCP"
    needs_simulator=1
    readiness_marker="first-snapshot"
    ;;
  s3)
    if ((SHORT)); then
      : "${DURATION_MS:=60000}"
    else
      : "${DURATION_MS:=600000}"
    fi
    scenario_description="idle connected"
    needs_simulator=1
    readiness_marker="first-snapshot"
    ;;
  s11)
    : "${DURATION_MS:=600000}"
    scenario_description="hardware read-only (connect, poll, browse, scan)"
    needs_simulator=0
    readiness_marker="first-snapshot"
    [[ -n "$TARGET" ]] || die "s11 requires --target"
    ;;
  *)
    die "--scenario must be one of s1, s2, s3 (or the internal s11)"
    ;;
esac

[[ "$DURATION_MS" =~ ^[0-9]+$ ]] && ((DURATION_MS > 0)) \
  || die "--duration-ms must be a positive integer"
[[ "$INTERVAL_MS" =~ ^[0-9]+$ ]] && ((INTERVAL_MS > 0)) \
  || die "--interval-ms must be a positive integer"

if ((needs_simulator)) && [[ -z "$TARGET" ]]; then
  TARGET="tcp:127.0.0.1:$SIM_PORT"
fi
[[ -n "$LABEL" ]] || LABEL="$SCENARIO"
if [[ "$SCENARIO" == "s11" && -n "$TRANSPORT" ]]; then
  LABEL="s11-$TRANSPORT"
fi

target_host() {
  local address="$1"
  address="${address#tcp:}"
  address="${address#serial:}"
  address="${address#ble:}"
  if [[ "$address" == \[*\]* ]]; then
    printf '%s\n' "${address%%]:*}]"
  elif [[ "$address" == *:* ]]; then
    printf '%s\n' "${address%:*}"
  else
    printf '\n'
  fi
}

# S1 must not touch a device at all; S2/S3 are simulator-only scenarios.
if [[ "$SCENARIO" == "s1" && -n "$TARGET" ]]; then
  die "s1 takes no --target (no device is allowed)"
fi
if [[ "$SCENARIO" == "s2" || "$SCENARIO" == "s3" ]]; then
  host="$(target_host "$TARGET")"
  [[ "$host" == "127.0.0.1" ]] || die \
    "$SCENARIO only runs against the local simulator (received target '$TARGET')"
fi

# Safety: scenarios that mutate state are only allowed against loopback. The
# implemented s1/s2/s3 scenarios never match, but the guard also covers future
# names and the internal s11 path.
lower_scenario="$(printf '%s' "$SCENARIO" | tr '[:upper:]' '[:lower:]')"
if [[ "$lower_scenario" =~ (upload|save|write|import|delete) ]]; then
  host="$(target_host "$TARGET")"
  [[ "$host" == "127.0.0.1" ]] || die \
    "refusing mutating scenario '$SCENARIO' against non-loopback target '$TARGET'"
fi

command -v python3 >/dev/null 2>&1 || die "python3 is required"

[[ -x "$APP_BIN" ]] || die "missing release binary $APP_BIN; run: cargo build --release --features custom-protocol -p stompstation-desktop"

mkdir -p "$RESULTS_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PERF_LOG="$RESULTS_DIR/$LABEL-$STAMP.log"
SAMPLES_JSONL="$RESULTS_DIR/$LABEL-$STAMP.jsonl"
RESULT_JSON="$RESULTS_DIR/$LABEL-$STAMP.json"

SIM_PID=""
XVFB_PID=""
APP_LAUNCH_PID=""
APP_PID=""
APP_EXIT="not-started"
RUN_ERROR=""

cleanup() {
  if [[ -n "$APP_PID" ]] && kill -0 "$APP_PID" 2>/dev/null; then
    kill -TERM "$APP_PID" 2>/dev/null || true
  fi
  if [[ -n "$APP_LAUNCH_PID" ]] && kill -0 "$APP_LAUNCH_PID" 2>/dev/null; then
    kill -TERM "$APP_LAUNCH_PID" 2>/dev/null || true
  fi
  if [[ -n "$SIM_PID" ]] && kill -0 "$SIM_PID" 2>/dev/null; then
    kill -TERM "$SIM_PID" 2>/dev/null || true
    wait "$SIM_PID" 2>/dev/null || true
  fi
  if [[ -n "$XVFB_PID" ]] && kill -0 "$XVFB_PID" 2>/dev/null; then
    kill -TERM "$XVFB_PID" 2>/dev/null || true
    wait "$XVFB_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

start_simulator() {
  if port_open "$SIM_PORT"; then
    printf 'run-desktop: reusing simulator already listening on 127.0.0.1:%s\n' "$SIM_PORT" >&2
    return
  fi
  if [[ ! -x "$SIM_BIN" ]]; then
    printf 'run-desktop: building stomp-sim\n' >&2
    (cd "$ROOT" && cargo build --release -p stomp-sim) >&2
  fi
  "$SIM_BIN" --port "$SIM_PORT" >"$PERF_LOG.sim" 2>&1 &
  SIM_PID=$!
  for _ in $(seq 1 100); do
    if port_open "$SIM_PORT"; then
      printf 'run-desktop: simulator pid %s on 127.0.0.1:%s\n' "$SIM_PID" "$SIM_PORT" >&2
      return
    fi
    kill -0 "$SIM_PID" 2>/dev/null || die "simulator exited; see $PERF_LOG.sim"
    sleep 0.05
  done
  die "simulator did not listen on 127.0.0.1:$SIM_PORT"
}

# Display choice: prefer an isolated Xvfb, otherwise reuse the existing DISPLAY.
DISPLAY_MODE=""
DISPLAY_VALUE="${DISPLAY:-}"
if command -v xvfb-run >/dev/null 2>&1; then
  DISPLAY_MODE="xvfb-run"
elif command -v Xvfb >/dev/null 2>&1; then
  DISPLAY_MODE="xvfb"
elif [[ -n "${DISPLAY:-}" ]]; then
  DISPLAY_MODE="existing"
else
  die "no display available: neither xvfb-run/Xvfb nor DISPLAY is set"
fi

if [[ "$DISPLAY_MODE" == "xvfb" ]]; then
  display_number=""
  for candidate in $(seq 99 130); do
    if [[ ! -e "/tmp/.X11-unix/X$candidate" ]]; then
      display_number="$candidate"
      break
    fi
  done
  [[ -n "$display_number" ]] || die "could not find a free Xvfb display number"
  Xvfb ":$display_number" -screen 0 1440x900x24 -nolisten tcp >"$PERF_LOG.xvfb" 2>&1 &
  XVFB_PID=$!
  export DISPLAY=":$display_number"
  DISPLAY_VALUE="$DISPLAY"
  for _ in $(seq 1 100); do
    [[ -e "/tmp/.X11-unix/X$display_number" ]] && break
    kill -0 "$XVFB_PID" 2>/dev/null || die "Xvfb exited; see $PERF_LOG.xvfb"
    sleep 0.05
  done
fi

resolve_app_pid() {
  local launcher="$1" app_bin="$2"
  python3 - "$launcher" "$app_bin" <<'PY'
import os
import sys
import time

launcher = int(sys.argv[1])
exe = os.path.realpath(sys.argv[2])


def ppid(pid):
    with open(f"/proc/{pid}/stat", "rb") as handle:
        raw = handle.read()
    return int(raw[raw.rfind(b")") + 2:].split()[1])


for _ in range(200):
    try:
        entries = list(os.scandir("/proc"))
    except OSError:
        entries = []
    for entry in entries:
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        try:
            if os.path.realpath(f"/proc/{pid}/exe") != exe:
                continue
        except OSError:
            continue
        current = pid
        seen = set()
        while current and current not in seen:
            seen.add(current)
            if current == launcher:
                print(pid)
                raise SystemExit(0)
            try:
                current = ppid(current)
            except (OSError, ValueError, IndexError):
                break
    time.sleep(0.05)
raise SystemExit(1)
PY
}

if ((needs_simulator)); then
  start_simulator
fi

PERF_ENV=(env "STOMPSTATION_PERF_LOG=1")
if [[ -n "$TARGET" ]]; then
  PERF_ENV+=("STOMPSTATION_CONNECT=$TARGET")
fi
if [[ "$SCENARIO" == "s1" ]]; then
  # S1 is "no device": never let auto-connect probe a pedal attached to the
  # measurement host (a real StompStation was present on this host).
  PERF_ENV+=("STOMPSTATION_NO_DEVICE=1")
fi
if [[ "$SCENARIO" == "s11" ]]; then
  PERF_ENV+=("STOMPSTATION_READONLY=1")
fi

SPAWN_EPOCH_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"

printf 'run-desktop: launching %s (display %s, target %s)\n' \
  "$APP_BIN" "$DISPLAY_MODE" "${TARGET:-none}" >&2
if [[ "$DISPLAY_MODE" == "xvfb-run" ]]; then
  xvfb-run -a "${PERF_ENV[@]}" "$APP_BIN" >"$PERF_LOG" 2>&1 &
else
  "${PERF_ENV[@]}" "$APP_BIN" >"$PERF_LOG" 2>&1 &
fi
APP_LAUNCH_PID=$!

if ! APP_PID="$(resolve_app_pid "$APP_LAUNCH_PID" "$APP_BIN")"; then
  RUN_ERROR="could not resolve the app pid under launcher $APP_LAUNCH_PID; see $PERF_LOG"
  printf 'run-desktop: %s\n' "$RUN_ERROR" >&2
fi

READINESS_TIMEOUT_S=60
if [[ -n "$APP_PID" ]]; then
  ready=1
  for _ in $(seq 1 $((READINESS_TIMEOUT_S * 20))); do
    if grep -q "perf:$readiness_marker" "$PERF_LOG" 2>/dev/null; then
      ready=0
      break
    fi
    if grep -q "perf:connect-error" "$PERF_LOG" 2>/dev/null; then
      RUN_ERROR="perf connect failed: $(grep -m1 'perf:connect-error' "$PERF_LOG")"
      ready=2
      break
    fi
    if grep -q "window URL: http://127.0.0.1:1420/" "$PERF_LOG" 2>/dev/null; then
      RUN_ERROR="binary is a Tauri dev build (loads the Vite dev URL); rebuild with: cargo build --release --features custom-protocol -p stompstation-desktop"
      ready=4
      break
    fi
    if ! kill -0 "$APP_PID" 2>/dev/null; then
      RUN_ERROR="app exited before perf:$readiness_marker; see $PERF_LOG"
      ready=3
      break
    fi
    sleep 0.05
  done
  if ((ready == 1)); then
    RUN_ERROR="timed out after ${READINESS_TIMEOUT_S}s waiting for perf:$readiness_marker"
  fi
fi

if [[ -z "$RUN_ERROR" ]]; then
  printf 'run-desktop: perf:%s seen, sampling %s ms at %s ms\n' \
    "$readiness_marker" "$DURATION_MS" "$INTERVAL_MS" >&2
  if ! python3 "$HERE/sample-proc.py" --pid "$APP_PID" \
      --duration-ms "$DURATION_MS" --interval-ms "$INTERVAL_MS" \
      --out "$SAMPLES_JSONL"; then
    RUN_ERROR="sample-proc.py failed; see $SAMPLES_JSONL"
  fi
fi

# Terminate the app and collect an exit status where possible.
if [[ -n "$APP_PID" ]] && kill -0 "$APP_PID" 2>/dev/null; then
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
fi
if [[ -n "$APP_LAUNCH_PID" ]]; then
  wait_status=0
  wait "$APP_LAUNCH_PID" 2>/dev/null || wait_status=$?
  APP_EXIT="$APP_EXIT/wait=$wait_status"
fi

if grep -q 'perf:readonly-blocked' "$PERF_LOG" 2>/dev/null; then
  RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }read-only harness blocked a device write"
fi

export PERF_RESULT_JSON="$RESULT_JSON"
export PERF_SAMPLES_JSONL="$SAMPLES_JSONL"
export PERF_LOG_FILE="$PERF_LOG"
export PERF_SCENARIO="$SCENARIO"
export PERF_LABEL="$LABEL"
export PERF_DESCRIPTION="$scenario_description"
export PERF_TARGET="$TARGET"
export PERF_TRANSPORT="$TRANSPORT"
export PERF_FIRMWARE_ARG="$FIRMWARE"
export PERF_DURATION_MS="$DURATION_MS"
export PERF_INTERVAL_MS="$INTERVAL_MS"
export PERF_START_EPOCH_MS="$SPAWN_EPOCH_MS"
export PERF_DISPLAY_MODE="$DISPLAY_MODE"
export PERF_DISPLAY_VALUE="$DISPLAY_VALUE"
export PERF_SIMULATOR="$needs_simulator"
export PERF_APP_BIN="$APP_BIN"
export PERF_APP_EXIT="$APP_EXIT"
export PERF_RUN_ERROR="$RUN_ERROR"
export PERF_SCENARIO_EXIT_TIMEOUT="$READINESS_TIMEOUT_S"

python3 - <<'PY'
import json
import os
import platform
import re
import socket
import statistics
import subprocess
import time

env = os.environ


def stat_block(values):
    values = [value for value in values if value is not None]
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    median = (
        ordered[middle]
        if len(ordered) % 2
        else round((ordered[middle - 1] + ordered[middle]) / 2, 2)
    )
    return {
        "min": min(values),
        "max": max(values),
        "median": median,
        "mean": round(statistics.fmean(values), 2),
        "first": values[0],
        "last": values[-1],
    }


samples_path = env["PERF_SAMPLES_JSONL"]
records = []
parse_error = None
try:
    with open(samples_path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                records.append(json.loads(line))
except OSError as error:
    parse_error = f"could not read samples: {error}"
except json.JSONDecodeError as error:
    parse_error = f"invalid sample JSON: {error}"

markers = {}
connect = {}
with open(env["PERF_LOG_FILE"], encoding="utf-8", errors="replace") as handle:
    log_text = handle.read()
for line in log_text.splitlines():
    match = re.match(r"^perf:([a-z0-9-]+) ts_ms=(\d+)$", line)
    if match:
        markers[match.group(1)] = int(match.group(2))
    match = re.match(r"^perf:connect-ok address=(\S+) firmware=(.*)$", line)
    if match:
        connect = {"address": match.group(1), "firmware": match.group(2)}
    match = re.match(r"^perf:connect-error message=(.*)$", line)
    if match:
        connect = {"error": match.group(1)}

start_epoch_ms = int(env["PERF_START_EPOCH_MS"])
startup = {
    name: {"epoch_ms": value, "offset_ms": value - start_epoch_ms}
    for name, value in markers.items()
}

def git(*args):
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=False
        ).stdout.strip()
    except OSError:
        return ""

cpu_model = ""
try:
    with open("/proc/cpuinfo", encoding="utf-8") as handle:
        for line in handle:
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
except OSError:
    pass

try:
    load_average = list(os.getloadavg())
except OSError:
    load_average = None

failure = env.get("PERF_RUN_ERROR") or parse_error
if not records and not failure:
    failure = "no samples were recorded"
if "first-snapshot" not in markers and env["PERF_SCENARIO"] in ("s2", "s3", "s11") and not failure:
    failure = "startup marker perf:first-snapshot was not observed"

cpu_stats = stat_block([record.get("cpu_ticks") for record in records])
cpu_percent = None
if records and cpu_stats and int(env["PERF_DURATION_MS"]) > 0:
    ticks = cpu_stats["last"] - cpu_stats["first"]
    try:
        clk_tck = os.sysconf("SC_CLK_TCK")
    except (ValueError, OSError):
        clk_tck = 100
    cpu_percent = round(
        ticks / clk_tck / (int(env["PERF_DURATION_MS"]) / 1000.0) * 100.0, 2
    )

result = {
    "schema": "stompstation.perf.desktop/1",
    "scenario": env["PERF_SCENARIO"],
    "label": env["PERF_LABEL"],
    "description": env["PERF_DESCRIPTION"],
    "status": "failed" if failure else "ok",
    "error": failure or None,
    "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(start_epoch_ms / 1000)),
    "duration_ms": int(env["PERF_DURATION_MS"]),
    "interval_ms": int(env["PERF_INTERVAL_MS"]),
    "target": env["PERF_TARGET"] or None,
    "transport": env["PERF_TRANSPORT"] or None,
    "simulator": env["PERF_SIMULATOR"] == "1",
    "device_search": "disabled" if env["PERF_SCENARIO"] == "s1" else "enabled",
    "display": {
        "mode": env["PERF_DISPLAY_MODE"],
        "value": env["PERF_DISPLAY_VALUE"] or None,
        "shared_desktop": env["PERF_DISPLAY_MODE"] == "existing",
        "noisy": env["PERF_DISPLAY_MODE"] == "existing",
    },
    "host": {
        "hostname": socket.gethostname(),
        "tag": socket.gethostname()
        + ("/live-desktop" if env["PERF_DISPLAY_MODE"] == "existing" else "/xvfb")
        + "/linux",
        "os": platform.platform(),
        "kernel": platform.release(),
        "cpu_model": cpu_model,
        "load_average_1m_5m_15m": load_average,
    },
    "build": {
        "binary": os.path.realpath(env["PERF_APP_BIN"]),
        "binary_size": os.path.getsize(env["PERF_APP_BIN"])
        if os.path.exists(env["PERF_APP_BIN"])
        else None,
        "git_sha": git("rev-parse", "HEAD"),
        "git_dirty": bool(git("status", "--porcelain")),
    },
    "startup": {
        "spawn_epoch_ms": start_epoch_ms,
        "markers": startup,
        "connect": connect or None,
        "firmware": env.get("PERF_FIRMWARE_ARG") or connect.get("firmware") or None,
    },
    "samples": {
        "count": len(records),
        "jsonl": os.path.basename(samples_path),
        "start_ts_ms": records[0]["ts_ms"] if records else None,
        "end_ts_ms": records[-1]["ts_ms"] if records else None,
    },
    "summary": {
        key: stat_block([record.get(key) for record in records])
        for key in (
            "rss_kb",
            "pss_kb",
            "cpu_ticks",
            "children",
            "fds",
            "threads",
            "ctx_switches",
            "net_rx_bytes",
            "net_tx_bytes",
        )
    }
    | {
        "cpu_percent_one_core": cpu_percent,
        "cpu_percent_of_machine": round(cpu_percent / (os.cpu_count() or 1), 2)
        if cpu_percent is not None
        else None,
        "sample_duration_ms": records[-1]["ts_ms"] - records[0]["ts_ms"]
        if records
        else 0,
    },
    "app_log": os.path.basename(env["PERF_LOG_FILE"]),
    "exit": env["PERF_APP_EXIT"],
}

with open(env["PERF_RESULT_JSON"], "w", encoding="utf-8") as handle:
    json.dump(result, handle, indent=2)
    handle.write("\n")

print(env["PERF_RESULT_JSON"])
if failure:
    raise SystemExit(1)
PY

printf 'run-desktop: wrote %s\n' "$RESULT_JSON" >&2
