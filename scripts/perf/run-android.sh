#!/usr/bin/env bash
# Run one Android performance scenario through adb and write the result JSON.
#
# Usage:
#   scripts/perf/run-android.sh --scenario cold|idle|resume [--duration-ms N]
#                               [--interval-ms N] [--serial SERIAL]
#                               [--package pro.stompstation.desktop]
#                               [--label NAME]
#   scripts/perf/run-android.sh --self-test
#
# Scenarios:
#   cold    force-stop, then `am start -W`; default 10 s sample
#   idle    bring the app to the foreground (cold if it was not running);
#           default 60 s sample
#   resume  force-stop, cold-start, HOME, then `am start -W` again; the second
#           start is the warm/resume timing; default 10 s sample
#
# The runner refuses to run when no device/emulator is attached. It never
# writes hardware, only app/UI state (`am force-stop`, `am start`, HOME).
#
# Measurements:
#   - `am start -W` cold and warm timings (`startup.cold`, `startup.warm`)
#   - `dumpsys meminfo` PSS/RSS/heap snapshots
#   - `dumpsys cpuinfo` package CPU
#   - `dumpsys batterystats --charged --checkin` wakeups and wake locks
#   - `dumpsys netstats detail` UID bytes and packets
#   - device model, Android version, build fingerprint, APK SHA-256
#
# Result schema: `stompstation.perf.android/1`, with these top-level keys:
#   schema, scenario, description, status, requested_duration_ms, duration_ms,
#   interval_ms, package, device, app, build, startup, samples, summary,
#   battery, network, raw, app_log, failure, limitations
# `startup.cold`/`startup.warm` hold the `am start -W` total/wait/this times;
# `summary` holds min/max/median/mean/first/last for PSS, RSS, heap and CPU;
# `battery.delta` and `network.delta` hold end-minus-start counters. Raw
# dumpsys text and start output are kept in
# `scripts/perf/results/android-<label>-<stamp>.raw/` for auditing. No new
# dependencies are used: bash, adb, and python3 (standard library).
#
# Exit codes: 0 ok, 1 measurement failed, 2 usage/device/installation problem.
#
# Interaction is not bundled: use `scripts/android-e2e.sh` when a scenario
# needs a UI action (for example a knob drag). These scenarios only launch,
# background/resume, and idle-sample the app.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RESULTS_DIR="$HERE/results"
SAMPLE="$HERE/sample-android.sh"
PKG="${STOMPSTATION_PACKAGE:-pro.stompstation.desktop}"

SCENARIO=""
DURATION_MS=""
INTERVAL_MS="1000"
SERIAL_ARG=""
LABEL=""
SELF_TEST=0

usage() {
  cat <<'EOF'
Run one Android performance scenario through adb.

Usage:
  scripts/perf/run-android.sh --scenario cold|idle|resume [--duration-ms N]
                              [--interval-ms N] [--serial SERIAL]
                              [--package pro.stompstation.desktop]
                              [--label NAME]
  scripts/perf/run-android.sh --self-test

Scenarios and default sample windows:
  cold    10 s   force-stop, then am start -W
  idle    60 s   foreground the app (cold if it was not running)
  resume  10 s   force-stop, cold-start, HOME, then am start -W again

Environment:
  ANDROID_SERIAL         device serial when --serial is not given
  STOMPSTATION_PACKAGE   package name (default pro.stompstation.desktop)
EOF
}

die() {
  printf 'run-android: %s\n' "$*" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
    --scenario) SCENARIO="${2:-}"; shift 2 ;;
    --duration-ms) DURATION_MS="${2:-}"; shift 2 ;;
    --interval-ms) INTERVAL_MS="${2:-}"; shift 2 ;;
    --serial) SERIAL_ARG="${2:-}"; shift 2 ;;
    --package) PKG="${2:-}"; shift 2 ;;
    --label) LABEL="${2:-}"; shift 2 ;;
    --self-test) SELF_TEST=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

scenario_info() {
  case "$1" in
    cold)
      INFO_DURATION_MS=10000
      INFO_DESCRIPTION="cold start after force-stop, then idle resource sampling"
      ;;
    idle)
      INFO_DURATION_MS=60000
      INFO_DESCRIPTION="idle foreground app resource sampling"
      ;;
    resume)
      INFO_DURATION_MS=10000
      INFO_DESCRIPTION="cold start, HOME, warm resume, then idle resource sampling"
      ;;
    *)
      return 1
      ;;
  esac
}

if ((SELF_TEST)); then
  bash -n "${BASH_SOURCE[0]}"
  bash -n "$SAMPLE"
  "$SAMPLE" --self-test
  for scenario in cold idle resume; do
    scenario_info "$scenario" || die "scenario table is missing $scenario"
    [[ "$INFO_DURATION_MS" =~ ^[0-9]+$ ]] && ((INFO_DURATION_MS > 0)) \
      || die "bad default duration for $scenario"
    [[ -n "$INFO_DESCRIPTION" ]] || die "missing description for $scenario"
  done
  printf 'RUN-ANDROID SELF-TEST PASSED\n'
  exit 0
fi

[[ -n "$SCENARIO" ]] || die "--scenario is required"
scenario_info "$SCENARIO" || die "--scenario must be one of cold, idle, resume"
: "${DURATION_MS:=$INFO_DURATION_MS}"
DESCRIPTION="$INFO_DESCRIPTION"

[[ "$DURATION_MS" =~ ^[0-9]+$ ]] && ((DURATION_MS > 0)) \
  || die "--duration-ms must be a positive integer"
[[ "$INTERVAL_MS" =~ ^[0-9]+$ ]] && ((INTERVAL_MS > 0)) \
  || die "--interval-ms must be a positive integer"
[[ -n "$LABEL" ]] || LABEL="$SCENARIO"

command -v python3 >/dev/null 2>&1 || die "python3 is required"
command -v adb >/dev/null 2>&1 || die \
  "adb is required; install Android platform-tools or add \$ANDROID_HOME/platform-tools to PATH"
[[ -x "$SAMPLE" ]] || die "missing sampler at $SAMPLE"

# --- device selection -------------------------------------------------------
# An attached emulator is as acceptable as a phone. A stale `adb devices` line
# in an offline/unauthorized state is not acceptable: the run refuses with a
# clear message instead of sampling a dead target.
DEVICES_OUTPUT="$(adb devices -l 2>&1 || true)"
mapfile -t DEVICE_ROWS < <(
  printf '%s\n' "$DEVICES_OUTPUT" |
    awk '/^[^ *]/ && ($2=="device" || $2=="offline" || $2=="unauthorized" || $2=="no") {print $1 " " $2}'
)

if ((${#DEVICE_ROWS[@]} == 0)); then
  printf 'run-android: no adb device/emulator is attached.\n' >&2
  printf '  Connect an emulator (for example: emulator -avd Pixel_10_Pro) or a\n' >&2
  printf '  phone, confirm it with `adb devices`, then rerun.\n' >&2
  printf '  With several devices, pass --serial <serial> or set ANDROID_SERIAL.\n' >&2
  exit 2
fi

selected_state() {
  local wanted="$1"
  printf '%s\n' "${DEVICE_ROWS[@]}" | awk -v serial="$wanted" '$1==serial {print $2; exit}'
}

if [[ -n "$SERIAL_ARG" ]]; then
  SERIAL="$SERIAL_ARG"
elif [[ -n "${ANDROID_SERIAL:-}" ]]; then
  SERIAL="$ANDROID_SERIAL"
else
  mapfile -t READY_SERIALS < <(
    printf '%s\n' "${DEVICE_ROWS[@]}" | awk '$2=="device" {print $1}'
  )
  if ((${#READY_SERIALS[@]} == 0)); then
    printf 'run-android: no usable adb device/emulator is attached.\n' >&2
    printf '  Observed: %s\n' "$(printf '%s; ' "${DEVICE_ROWS[@]}")" >&2
    printf '  Authorize the device (accept the RSA prompt) or start an emulator.\n' >&2
    exit 2
  fi
  if ((${#READY_SERIALS[@]} > 1)); then
    printf 'run-android: several adb devices are attached; choose one.\n' >&2
    printf '  %s\n' "${READY_SERIALS[@]}" >&2
    printf '  Pass --serial <serial> or set ANDROID_SERIAL.\n' >&2
    exit 2
  fi
  SERIAL="${READY_SERIALS[0]}"
fi

STATE="$(selected_state "$SERIAL")"
if [[ "$STATE" != "device" ]]; then
  printf 'run-android: adb target %s is not usable (state: %s).\n' \
    "$SERIAL" "${STATE:-not-listed}" >&2
  printf '  Authorize the device (accept the RSA prompt) or start an emulator.\n' >&2
  exit 2
fi

ADB=(adb -s "$SERIAL")
if [[ "$("${ADB[@]}" get-state 2>/dev/null | tr -d '\r')" != "device" ]]; then
  die "adb target $SERIAL did not report state=device"
fi

mkdir -p "$RESULTS_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RESULT_JSON="$RESULTS_DIR/android-$LABEL-$STAMP.json"
SAMPLES_JSONL="$RESULTS_DIR/android-$LABEL-$STAMP.jsonl"
RUN_LOG="$RESULTS_DIR/android-$LABEL-$STAMP.log"
RAW_DIR="$RESULTS_DIR/android-$LABEL-$STAMP.raw"
mkdir -p "$RAW_DIR"

log() {
  printf '%s\n' "$*" | tee -a "$RUN_LOG" >&2
}

adb_shell() {
  "${ADB[@]}" shell "$@"
}

prop() {
  local value
  value="$(adb_shell getprop "$1" 2>/dev/null | tr -d '\r' || true)"
  printf '%s\n' "${value%%$'\n'*}"
}

capture_shell() { # outfile args...
  local out="$1"
  shift
  printf '$ adb -s %s shell %s\n' "$SERIAL" "$*" >>"$RUN_LOG"
  "${ADB[@]}" shell "$@" >"$out" 2>>"$RUN_LOG"
}

process_running() {
  local pids
  pids="$(adb_shell pidof "$PKG" 2>/dev/null | tr -d '\r' || true)"
  [[ -n "$pids" ]]
}

wait_for_process() { # tenths of a second
  local tenths="$1"
  local i
  for ((i = 0; i < tenths; i++)); do
    process_running && return 0
    sleep 0.1
  done
  return 1
}

force_stop() {
  printf '$ adb -s %s shell am force-stop %s\n' "$SERIAL" "$PKG" >>"$RUN_LOG"
  adb_shell am force-stop "$PKG" >/dev/null 2>>"$RUN_LOG" || true
  local i
  for ((i = 0; i < 100; i++)); do
    process_running || return 0
    sleep 0.1
  done
  return 1
}

parse_start() { # role rawfile
  local role="$1"
  local raw="$2"
  local json="$RAW_DIR/start-$role.json"
  if ! "$SAMPLE" --parse-am-start "$raw" >"$json" 2>>"$RUN_LOG"; then
    printf '{}\n' >"$json"
  fi
}

start_activity() { # role
  local role="$1"
  local raw="$RAW_DIR/start-$role.txt"
  printf '$ adb -s %s shell am start -W -n %s\n' "$SERIAL" "$ACTIVITY" >>"$RUN_LOG"
  if ! "${ADB[@]}" shell am start -W -n "$ACTIVITY" >"$raw" 2>>"$RUN_LOG"; then
    printf 'run-android: am start exited non-zero for %s (raw: %s)\n' \
      "$role" "$raw" >>"$RUN_LOG"
  fi
  parse_start "$role" "$raw"
}

# --- device and build metadata ---------------------------------------------
MODEL="$(prop ro.product.model)"
MANUFACTURER="$(prop ro.product.manufacturer)"
ANDROID_VERSION="$(prop ro.build.version.release)"
API_LEVEL="$(prop ro.build.version.sdk)"
BUILD_ID="$(prop ro.build.id)"
BUILD_INCREMENTAL="$(prop ro.build.version.incremental)"
BUILD_FINGERPRINT="$(prop ro.build.fingerprint)"
QEMU="$(prop ro.kernel.qemu)"
KIND="device"
if [[ "$SERIAL" == emulator-* || "$QEMU" == "1" ]]; then
  KIND="emulator"
fi

{
  printf 'serial\t%s\n' "$SERIAL"
  printf 'kind\t%s\n' "$KIND"
  printf 'manufacturer\t%s\n' "$MANUFACTURER"
  printf 'model\t%s\n' "$MODEL"
  printf 'android_version\t%s\n' "$ANDROID_VERSION"
  printf 'api_level\t%s\n' "$API_LEVEL"
  printf 'build_id\t%s\n' "$BUILD_ID"
  printf 'build_incremental\t%s\n' "$BUILD_INCREMENTAL"
  printf 'build_fingerprint\t%s\n' "$BUILD_FINGERPRINT"
} >"$RAW_DIR/device.txt"

# Package presence: this is a hard requirement. Sampling an uninstalled app
# would produce an "ok" run with null PSS, which is not a measurement.
if ! capture_shell "$RAW_DIR/pm-path.txt" pm path "$PKG"; then
  die "pm path failed for $PKG on $SERIAL"
fi
APK_PATH="$(tr -d '\r' <"$RAW_DIR/pm-path.txt" | sed -n 's/^package://p' | head -n1)"
if [[ -z "$APK_PATH" ]]; then
  die "package $PKG is not installed on $SERIAL (pm path returned nothing); install an APK first"
fi

if ! capture_shell "$RAW_DIR/package.txt" dumpsys package "$PKG"; then
  printf 'run-android: warning: dumpsys package failed; version metadata may be null\n' >&2
fi
PKG_TEXT="$(tr -d '\r' <"$RAW_DIR/package.txt" 2>/dev/null || true)"
VERSION_NAME="$(printf '%s\n' "$PKG_TEXT" | sed -n 's/.*versionName=\([^ ]*\).*/\1/p' | head -n1)"
VERSION_CODE="$(printf '%s\n' "$PKG_TEXT" | sed -n 's/.*versionCode=\([0-9][0-9]*\).*/\1/p' | head -n1)"
APP_UID="$(printf '%s\n' "$PKG_TEXT" | sed -n 's/.*userId=\([0-9][0-9]*\).*/\1/p' | head -n1)"
if [[ -z "$APP_UID" ]]; then
  # Android 17's `dumpsys package` no longer prints userId=. The package
  # manager still exposes it through `cmd package list packages -U`.
  APP_UID="$(adb_shell cmd package list packages -U "$PKG" 2>/dev/null |
    tr -d '\r' |
    sed -n 's/^package:[^ ]* uid:\([0-9][0-9]*\).*/\1/p' |
    head -n1 || true)"
fi

APK_SHA=""
if capture_shell "$RAW_DIR/apk-sha.txt" sha256sum "$APK_PATH"; then
  APK_SHA="$(awk 'NR==1 {print $1}' "$RAW_DIR/apk-sha.txt")"
fi
if [[ ! "$APK_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  # Older devices may lack toybox sha256sum; stream the APK through the host.
  if "${ADB[@]}" exec-out cat "$APK_PATH" 2>>"$RUN_LOG" | sha256sum >"$RAW_DIR/apk-sha.txt" 2>>"$RUN_LOG"; then
    APK_SHA="$(awk 'NR==1 {print $1}' "$RAW_DIR/apk-sha.txt")"
  fi
fi
if [[ ! "$APK_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  APK_SHA=""
fi

ACTIVITY="$(adb_shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tr -d '\r' | tail -n1 || true)"
if [[ -z "$ACTIVITY" || "$ACTIVITY" == *"No activity"* || "$ACTIVITY" == *"Error"* ]]; then
  ACTIVITY="$PKG/.MainActivity"
fi

{
  printf 'package\t%s\n' "$PKG"
  printf 'version_name\t%s\n' "$VERSION_NAME"
  printf 'version_code\t%s\n' "$VERSION_CODE"
  printf 'uid\t%s\n' "$APP_UID"
  printf 'apk_path\t%s\n' "$APK_PATH"
  printf 'apk_sha256\t%s\n' "$APK_SHA"
  printf 'activity\t%s\n' "$ACTIVITY"
} >"$RAW_DIR/app.txt"

GIT_SHA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"
GIT_DIRTY="false"
if [[ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no 2>/dev/null || true)" ]]; then
  GIT_DIRTY="true"
fi
{
  printf 'git_sha\t%s\n' "$GIT_SHA"
  printf 'git_dirty\t%s\n' "$GIT_DIRTY"
} >"$RAW_DIR/source.txt"

log "run-android: $SCENARIO — $DESCRIPTION"
log "run-android: device $SERIAL ($KIND), $MANUFACTURER $MODEL, Android $ANDROID_VERSION (API $API_LEVEL)"
log "run-android: package $PKG ${VERSION_NAME:+(version $VERSION_NAME)}, activity $ACTIVITY"
log "run-android: sample window $DURATION_MS ms at ${INTERVAL_MS} ms"

# --- scenario ---------------------------------------------------------------
RUN_ERROR=""
SAMPLE_COMPLETE=1
PROCESS_ALIVE="0"

case "$SCENARIO" in
  cold)
    force_stop || true
    sleep 0.5
    start_activity cold
    if wait_for_process 300; then
      PROCESS_ALIVE="1"
    else
      RUN_ERROR="app process did not start after am start -W"
    fi
    ;;
  idle)
    start_activity observed
    if wait_for_process 300; then
      PROCESS_ALIVE="1"
    else
      RUN_ERROR="app process did not start after am start -W"
    fi
    ;;
  resume)
    force_stop || true
    sleep 0.5
    start_activity cold
    if wait_for_process 300; then
      # Let the cold launch settle before backgrounding it, so HOME exercises
      # a real resume rather than a still-initialising activity.
      sleep 2
      adb_shell input keyevent KEYCODE_HOME >/dev/null 2>>"$RUN_LOG" || true
      sleep 1
      start_activity warm
      if wait_for_process 300; then
        PROCESS_ALIVE="1"
      else
        RUN_ERROR="app process did not resume after HOME"
      fi
    else
      RUN_ERROR="app process did not start before the resume measurement"
    fi
    ;;
esac

case "$SCENARIO" in
  cold)
    if ! grep -q '"ok": true' "$RAW_DIR/start-cold.json" 2>/dev/null; then
      RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }am start did not report Status: ok for the cold start"
    fi
    ;;
  idle)
    if ! grep -q '"ok": true' "$RAW_DIR/start-observed.json" 2>/dev/null; then
      RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }am start did not report Status: ok for the idle start"
    fi
    ;;
  resume)
    if ! grep -q '"ok": true' "$RAW_DIR/start-cold.json" 2>/dev/null; then
      RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }am start did not report Status: ok for the cold start"
    fi
    if ! grep -q '"ok": true' "$RAW_DIR/start-warm.json" 2>/dev/null; then
      RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }am start did not report Status: ok for the warm resume"
    fi
    ;;
esac

# Give the launched UI a moment to settle before the idle window starts.
if [[ -z "$RUN_ERROR" ]]; then
  sleep 1
fi

# --- battery and network snapshots -----------------------------------------
capture_battery() { # outfile
  local out="$1"
  if ! capture_shell "$out" dumpsys batterystats --charged --checkin "$PKG"; then
    printf 'run-android: warning: batterystats checkin failed; retrying human format\n' >&2
    capture_shell "$out" dumpsys batterystats --charged "$PKG" || true
  fi
}

capture_netstats() { # outfile
  local out="$1"
  capture_shell "$out" dumpsys netstats detail || true
}

parse_battery() { # rawfile jsonfile
  local raw="$1"
  local json="$2"
  local args=(--parse-batterystats "$raw" --package "$PKG")
  if [[ -n "$APP_UID" ]]; then
    args+=(--uid "$APP_UID")
  fi
  if ! "$SAMPLE" "${args[@]}" >"$json" 2>>"$RUN_LOG"; then
    printf '{}\n' >"$json"
  fi
}

parse_net() { # rawfile jsonfile
  local raw="$1"
  local json="$2"
  if [[ -z "$APP_UID" ]]; then
    printf '{}\n' >"$json"
    return
  fi
  if ! "$SAMPLE" --parse-netstats "$raw" --uid "$APP_UID" >"$json" 2>>"$RUN_LOG"; then
    printf '{}\n' >"$json"
  fi
}

if [[ -z "$RUN_ERROR" ]]; then
  capture_battery "$RAW_DIR/batterystats-start.txt"
  parse_battery "$RAW_DIR/batterystats-start.txt" "$RAW_DIR/battery-start.json"
  capture_netstats "$RAW_DIR/netstats-start.txt"
  parse_net "$RAW_DIR/netstats-start.txt" "$RAW_DIR/net-start.json"

  printf 'run-android: sampling %s ms at %s ms\n' "$DURATION_MS" "$INTERVAL_MS" >&2
  sample_status=0
  printf '$ sample-android.sh --serial %s --package %s --duration-ms %s --interval-ms %s --out %s\n' \
    "$SERIAL" "$PKG" "$DURATION_MS" "$INTERVAL_MS" "$SAMPLES_JSONL" >>"$RUN_LOG"
  "$SAMPLE" --serial "$SERIAL" --package "$PKG" \
    --duration-ms "$DURATION_MS" --interval-ms "$INTERVAL_MS" \
    --out "$SAMPLES_JSONL" 2>>"$RUN_LOG" || sample_status=$?
  if ((sample_status == 3)); then
    SAMPLE_COMPLETE=0
    RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }package process disappeared during sampling"
  elif ((sample_status != 0)); then
    RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }sample-android.sh failed (exit $sample_status)"
  fi
else
  SAMPLE_COMPLETE=0
fi

capture_battery "$RAW_DIR/batterystats-end.txt"
parse_battery "$RAW_DIR/batterystats-end.txt" "$RAW_DIR/battery-end.json"
capture_netstats "$RAW_DIR/netstats-end.txt"
parse_net "$RAW_DIR/netstats-end.txt" "$RAW_DIR/net-end.json"

if process_running; then
  PROCESS_ALIVE="1"
else
  PROCESS_ALIVE="0"
  RUN_ERROR="${RUN_ERROR:+$RUN_ERROR; }app process was not running after the sample window"
fi

# --- result JSON ------------------------------------------------------------
export PERF_ANDROID_RESULT="$RESULT_JSON"
export PERF_ANDROID_SAMPLES="$SAMPLES_JSONL"
export PERF_ANDROID_LOG="$RUN_LOG"
export PERF_ANDROID_RAW="$RAW_DIR"
export PERF_ANDROID_SCENARIO="$SCENARIO"
export PERF_ANDROID_DESCRIPTION="$DESCRIPTION"
export PERF_ANDROID_PACKAGE="$PKG"
export PERF_ANDROID_REQUESTED_DURATION_MS="$DURATION_MS"
export PERF_ANDROID_INTERVAL_MS="$INTERVAL_MS"
export PERF_ANDROID_SAMPLE_COMPLETE="$SAMPLE_COMPLETE"
export PERF_ANDROID_PROCESS_ALIVE="$PROCESS_ALIVE"
export PERF_ANDROID_RUN_ERROR="$RUN_ERROR"
export PERF_ANDROID_SOURCE_SHA="$GIT_SHA"

summary_status=0
if ! python3 - <<'PY'
import json
import os
import statistics
import sys


def env(name, default=""):
    return os.environ.get(name, default)


def read_tsv(path):
    values = {}
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                line = line.rstrip("\n")
                if not line:
                    continue
                key, _, value = line.partition("\t")
                values[key] = value
    except OSError:
        pass
    return values


def read_json(path):
    try:
        with open(path, encoding="utf-8") as handle:
            value = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def read_samples(path):
    records = []
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                record = json.loads(line)
                if isinstance(record, dict):
                    records.append(record)
    except OSError:
        pass
    except json.JSONDecodeError:
        pass
    return records


def as_int(value):
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def as_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value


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


RAW = env("PERF_ANDROID_RAW")
RESULT = env("PERF_ANDROID_RESULT")
SAMPLES = env("PERF_ANDROID_SAMPLES")
SCENARIO = env("PERF_ANDROID_SCENARIO")
DESCRIPTION = env("PERF_ANDROID_DESCRIPTION")
PACKAGE = env("PERF_ANDROID_PACKAGE")
REQUESTED_DURATION_MS = as_int(env("PERF_ANDROID_REQUESTED_DURATION_MS")) or 0
INTERVAL_MS = as_int(env("PERF_ANDROID_INTERVAL_MS")) or 0
SAMPLE_COMPLETE = env("PERF_ANDROID_SAMPLE_COMPLETE", "0") == "1"
PROCESS_ALIVE = env("PERF_ANDROID_PROCESS_ALIVE", "0") == "1"
RUN_ERROR = env("PERF_ANDROID_RUN_ERROR")

device_raw = read_tsv(os.path.join(RAW, "device.txt"))
app_raw = read_tsv(os.path.join(RAW, "app.txt"))
source_raw = read_tsv(os.path.join(RAW, "source.txt"))

device = {
    "serial": device_raw.get("serial") or None,
    "kind": device_raw.get("kind") or None,
    "manufacturer": device_raw.get("manufacturer") or None,
    "model": device_raw.get("model") or None,
    "android_version": device_raw.get("android_version") or None,
    "api_level": as_int(device_raw.get("api_level")),
    "build_id": device_raw.get("build_id") or None,
    "build_incremental": device_raw.get("build_incremental") or None,
    "build_fingerprint": device_raw.get("build_fingerprint") or None,
}

apk_sha = app_raw.get("apk_sha256") or ""
app = {
    "package": PACKAGE,
    "version_name": app_raw.get("version_name") or None,
    "version_code": as_int(app_raw.get("version_code")),
    "uid": as_int(app_raw.get("uid")),
    "apk_path": app_raw.get("apk_path") or None,
    "apk_sha256": apk_sha or None,
    "activity": app_raw.get("activity") or None,
}
build = {
    "app_version": app["version_name"],
    "version_code": app["version_code"],
    "apk_sha256": app["apk_sha256"],
    "build_hash": f"sha256:{apk_sha}" if apk_sha else None,
    "source_git_sha": source_raw.get("git_sha") or None,
    "source_git_dirty": source_raw.get("git_dirty") == "true",
}

start_files = {
    "cold": os.path.join(RAW, "start-cold.json"),
    "warm": os.path.join(RAW, "start-warm.json"),
    "observed": os.path.join(RAW, "start-observed.json"),
}
starts = []
for role, path in start_files.items():
    data = read_json(path)
    meaningful = bool(
        data.get("status")
        or data.get("error")
        or data.get("total_ms") is not None
        or data.get("launch_state")
    )
    if not meaningful:
        continue
    data = dict(data)
    data["role"] = role
    starts.append(data)

cold = next((item for item in starts if item["role"] == "cold"), None)
warm = next((item for item in starts if item["role"] == "warm"), None)
if cold is None:
    cold = next(
        (
            item
            for item in starts
            if item["role"] == "observed" and item.get("launch_state") == "COLD"
        ),
        None,
    )
if warm is None:
    warm = next(
        (
            item
            for item in starts
            if item["role"] == "observed" and item.get("launch_state") == "WARM"
        ),
        None,
    )

samples = read_samples(SAMPLES)
times = [as_int(sample.get("ts_ms")) for sample in samples]
times = [value for value in times if value is not None]
if times:
    start_ts = times[0]
    end_ts = times[-1]
    duration_ms = max(0, end_ts - start_ts)
else:
    start_ts = None
    end_ts = None
    duration_ms = 0

summary_metrics = [
    "pss_kb",
    "rss_kb",
    "java_heap_kb",
    "native_heap_kb",
    "code_kb",
    "graphics_kb",
    "stack_kb",
    "private_other_kb",
    "system_kb",
    "cpu_percent",
    "cpu_user_percent",
    "cpu_kernel_percent",
    "processes",
]
summary = {}
for key in summary_metrics:
    summary[key] = stat_block(
        [
            as_number(sample.get(key))
            for sample in samples
            if as_number(sample.get(key)) is not None
        ]
    )
summary["sample_duration_ms"] = duration_ms

BATTERY_KEYS = ["wakeups", "wakelocks", "wakelock_time_ms"]
NETWORK_KEYS = ["rx_bytes", "tx_bytes", "rx_packets", "tx_packets"]


def clean_counters(source, keys):
    cleaned = {}
    for key in keys:
        value = source.get(key)
        cleaned[key] = value if isinstance(value, int) else None
    return cleaned


def delta_counters(start, end, keys):
    delta = {}
    reset = False
    for key in keys:
        first = start.get(key)
        second = end.get(key)
        if isinstance(first, int) and isinstance(second, int):
            if second >= first:
                delta[key] = second - first
            else:
                delta[key] = None
                reset = True
        else:
            delta[key] = None
    return delta, reset


battery_start_raw = read_json(os.path.join(RAW, "battery-start.json"))
battery_end_raw = read_json(os.path.join(RAW, "battery-end.json"))
battery_start = clean_counters(battery_start_raw, BATTERY_KEYS)
battery_end = clean_counters(battery_end_raw, BATTERY_KEYS)
battery_delta, battery_reset = delta_counters(
    battery_start, battery_end, BATTERY_KEYS
)
battery = {
    "start": battery_start,
    "end": battery_end,
    "delta": battery_delta,
    "counter_reset": battery_reset,
    "format": battery_start_raw.get("format"),
}

net_start_raw = read_json(os.path.join(RAW, "net-start.json"))
net_end_raw = read_json(os.path.join(RAW, "net-end.json"))
net_start = clean_counters(net_start_raw, NETWORK_KEYS)
net_end = clean_counters(net_end_raw, NETWORK_KEYS)
net_delta, net_reset = delta_counters(net_start, net_end, NETWORK_KEYS)
net_start["entries"] = net_start_raw.get("entries")
net_end["entries"] = net_end_raw.get("entries")
network = {
    "start": net_start,
    "end": net_end,
    "delta": net_delta,
    "counter_reset": net_reset,
}

errors = []
if RUN_ERROR:
    errors.append(RUN_ERROR)
if not samples:
    errors.append("no samples were written")
if not SAMPLE_COMPLETE:
    errors.append("sample window was incomplete")
if samples and REQUESTED_DURATION_MS and duration_ms < REQUESTED_DURATION_MS * 0.95:
    errors.append(
        f"sampled span {duration_ms} ms is below 95% of the requested "
        f"{REQUESTED_DURATION_MS} ms"
    )
if SCENARIO == "cold" and not (cold and cold.get("ok")):
    errors.append("cold start was not measured successfully")
if SCENARIO == "cold" and cold and cold.get("launch_state") != "COLD":
    state = cold.get("launch_state") or "UNKNOWN"
    errors.append(
        f"cold scenario reported LaunchState {state}; "
        "only COLD is accepted because the app must be restarted"
    )
if SCENARIO == "resume":
    if not (cold and cold.get("ok")):
        errors.append("cold start was not measured successfully")
    if not (warm and warm.get("ok")):
        errors.append("warm resume was not measured successfully")
    if warm and warm.get("launch_state") == "COLD":
        errors.append("resume scenario reported LaunchState COLD; the warm measurement is invalid")
if SCENARIO == "idle" and not starts:
    errors.append("idle start was not recorded")
if not PROCESS_ALIVE:
    errors.append("app process was not alive at the end of the run")

limitations = [
    "dumpsys meminfo and dumpsys cpuinfo are snapshots; cpuinfo reports a short recent window, not a continuous trace.",
    "batterystats and netstats counters are cumulative since the last charge/boot; a delta is null when the counter resets.",
    "netstats is filtered to the package UID; traffic from other UIDs and traffic before the run are excluded.",
    "The idle scenario does not force-stop an already-running app; startup.observed records whether the observed launch was cold or warm.",
    "Emulator runs do not characterise physical-phone Wi-Fi/BLE behaviour.",
    "am start -W timing depends on the activity manager and the launch state; startup.cold/startup.warm record the observed LaunchState.",
    "The installed APK version may not match the source checkout; app.version_name, app.apk_sha256 and build.source_git_sha record both so a run is never silently attributed to the checkout.",
]
if app["uid"] is None:
    limitations.append("The package UID could not be read; netstats bytes are unavailable.")
if not battery_start_raw or not battery_end_raw:
    limitations.append("batterystats parsed no counters; wakeups/wakelocks are null.")
if not net_start_raw or not net_end_raw:
    limitations.append("netstats parsed no counters; network bytes are null.")

status = "ok" if not errors else "failed"
result = {
    "schema": "stompstation.perf.android/1",
    "scenario": SCENARIO,
    "description": DESCRIPTION,
    "status": status,
    "requested_duration_ms": REQUESTED_DURATION_MS,
    "duration_ms": duration_ms,
    "interval_ms": INTERVAL_MS,
    "package": PACKAGE,
    "device": device,
    "app": app,
    "build": build,
    "startup": {
        "cold": cold,
        "warm": warm,
        "starts": starts,
    },
    "samples": {
        "count": len(samples),
        "jsonl": os.path.basename(SAMPLES),
        "start_ts_ms": start_ts,
        "end_ts_ms": end_ts,
        "complete": SAMPLE_COMPLETE,
    },
    "summary": summary,
    "battery": battery,
    "network": network,
    "raw": RAW,
    "app_log": os.path.basename(env("PERF_ANDROID_LOG")),
    "failure": "; ".join(errors) if errors else None,
    "limitations": limitations,
}

with open(RESULT, "w", encoding="utf-8") as handle:
    json.dump(result, handle, indent=2, sort_keys=True)
    handle.write("\n")

pss = summary.get("pss_kb")
cpu = summary.get("cpu_percent")
pss_median = pss["median"] if pss else None
cpu_median = cpu["median"] if cpu else None
cold_ms = cold.get("total_ms") if cold else None
warm_ms = warm.get("total_ms") if warm else None
print(
    "run-android: status=%s cold=%s ms warm=%s ms pss_median=%s KiB "
    "cpu_median=%s%%"
    % (status, cold_ms, warm_ms, pss_median, cpu_median),
    file=sys.stderr,
)
sys.exit(0 if status == "ok" else 1)
PY
then
  summary_status=1
fi

printf 'run-android: raw dumpsys %s\n' "$RAW_DIR" >&2
printf 'run-android: wrote %s\n' "$RESULT_JSON" >&2
exit "$summary_status"
