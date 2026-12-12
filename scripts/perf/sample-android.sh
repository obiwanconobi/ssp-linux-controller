#!/usr/bin/env bash
# Sample an Android app with `adb` and parse the dumpsys text it emits.
#
# Usage:
#   scripts/perf/sample-android.sh --package pro.stompstation.desktop \
#       --duration-ms 60000 [--interval-ms 1000] [--out samples.jsonl] \
#       [--serial emulator-5554]
#   scripts/perf/sample-android.sh --parse-meminfo FILE
#   scripts/perf/sample-android.sh --parse-cpuinfo FILE \
#       --package pro.stompstation.desktop
#   scripts/perf/sample-android.sh --parse-batterystats FILE \
#       --package pro.stompstation.desktop [--uid 10123]
#   scripts/perf/sample-android.sh --parse-netstats FILE [--uid 10123]
#   scripts/perf/sample-android.sh --parse-am-start FILE
#   scripts/perf/sample-android.sh --self-test
#
# Sampling mode writes one JSON object per line. The record schema is exactly:
#
#   {"ts_ms":0,"pss_kb":0,"rss_kb":0,"java_heap_kb":0,"native_heap_kb":0,
#    "code_kb":0,"graphics_kb":0,"stack_kb":0,"private_other_kb":0,
#    "system_kb":0,"cpu_percent":0.0,"cpu_user_percent":0.0,
#    "cpu_kernel_percent":0.0,"processes":0}
#
# Metrics that a dumpsys snapshot does not expose are null, never zero. The
# process is matched by package name, including Android's `package:remote`
# process names; values from every matching process are summed. Android 17's
# `dumpsys cpuinfo` can omit an app that `top` sees, so the sampler falls back
# to `top -b -n 1 -o PID,%CPU,ARGS` when meminfo found the process but cpuinfo
# did not list it. The fallback has no user/kernel split.
#
# Parse modes print one JSON object and never require a device, so fixture text
# can be checked deterministically. `--self-test` exercises every parser and
# asserts the documented keys.
#
# Exit codes: 0 success, 1 adb/read failure, 3 the package process disappeared
# before the requested window (the JSONL is partial and must not be reported as
# a successful measurement), 130 interrupted.

set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  printf 'sample-android: python3 is required\n' >&2
  exit 2
fi

exec python3 - "$@" <<'PY'
"""Android adb sampler and dumpsys parsers (standard library only)."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time

MEMINFO_KEYS = [
    "pss_kb",
    "rss_kb",
    "java_heap_kb",
    "native_heap_kb",
    "code_kb",
    "graphics_kb",
    "stack_kb",
    "private_other_kb",
    "system_kb",
]
CPU_KEYS = ["cpu_percent", "cpu_user_percent", "cpu_kernel_percent"]
SAMPLE_KEYS = ["ts_ms", *MEMINFO_KEYS, *CPU_KEYS, "processes"]

APP_SUMMARY_LABELS = {
    "java heap": "java_heap_kb",
    "native heap": "native_heap_kb",
    "code": "code_kb",
    "stack": "stack_kb",
    "graphics": "graphics_kb",
    "private other": "private_other_kb",
    "system": "system_kb",
}

CHECKIN_KEYS = ["wakeups", "wakelocks", "wakelock_time_ms"]
NETSTAT_KEYS = ["rx_bytes", "tx_bytes", "rx_packets", "tx_packets"]
START_KEYS = [
    "status",
    "ok",
    "launch_state",
    "activity",
    "total_ms",
    "wait_ms",
    "this_ms",
    "error",
]

_DURATION_TOKEN = re.compile(r"(\d+)\s*(ms|h|m|s)")
_UID_APP_MARKER = re.compile(r"^u(\d+)a(\d+)$")


def parse_kb(value: str | None) -> int | None:
    if value is None:
        return None
    cleaned = value.replace(",", "").strip()
    if not cleaned or cleaned == "-":
        return None
    try:
        return int(cleaned)
    except ValueError:
        return None


def parse_float(value: str | None) -> float | None:
    if value is None:
        return None
    cleaned = value.strip().replace(",", "")
    if not cleaned:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def parse_duration_ms(text: str | None) -> int | None:
    if not text:
        return None
    total = 0
    found = False
    for number, unit in _DURATION_TOKEN.findall(text):
        found = True
        amount = int(number)
        if unit == "h":
            total += amount * 3_600_000
        elif unit == "m":
            total += amount * 60_000
        elif unit == "s":
            total += amount * 1_000
        else:
            total += amount
    return total if found else None


def parse_meminfo(text: str) -> dict:
    """Parse `dumpsys meminfo <package>`.

    Prefers the per-process `App Summary` block and sums it across every
    process the dumpsys listed. Falls back to the first `TOTAL` row of the
    page table when no App Summary exists (older Android releases).
    """
    result = {key: None for key in MEMINFO_KEYS}
    summaries: list[dict] = []
    in_summary = False

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line.startswith("App Summary"):
            summaries.append({})
            in_summary = True
            continue
        if not in_summary:
            continue
        if not line:
            continue

        totals = re.findall(r"\bTOTAL:\s*([\d,]+)", line)
        if totals:
            summaries[-1]["pss_kb"] = parse_kb(totals[0])
            if len(totals) > 1:
                summaries[-1]["rss_kb"] = parse_kb(totals[1])
            continue

        match = re.match(r"^([A-Za-z][A-Za-z ]*?):\s+([\d,]+)", line)
        if not match:
            continue
        label = match.group(1).strip().lower()
        value = parse_kb(match.group(2))
        key = APP_SUMMARY_LABELS.get(label)
        if key is not None:
            summaries[-1][key] = value

    if summaries:
        for key in MEMINFO_KEYS:
            values = [
                summary[key]
                for summary in summaries
                if summary.get(key) is not None
            ]
            if values:
                result[key] = sum(values)

    if result["pss_kb"] is None or result["rss_kb"] is None:
        # Android < 6 has no App Summary. The main table's TOTAL row is
        # `Pss Total, Private Dirty, Private Clean, SwapPss, Rss Total`.
        match = re.search(
            r"^\s*TOTAL\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)",
            text,
            re.MULTILINE,
        )
        if match:
            if result["pss_kb"] is None:
                result["pss_kb"] = parse_kb(match.group(1))
            if result["rss_kb"] is None:
                result["rss_kb"] = parse_kb(match.group(5))

    return result


def parse_cpuinfo(text: str, package: str) -> dict:
    """Sum the recent CPU figures for every process of `package`.

    `dumpsys cpuinfo` reports a short rolling window. A package that did not
    appear in the window is null, not zero: the process may have been idle or
    the line may have been omitted, and the two cannot be distinguished here.
    """
    result = {
        "cpu_percent": None,
        "cpu_user_percent": None,
        "cpu_kernel_percent": None,
        "processes": 0,
    }
    totals: list[float] = []
    users: list[float] = []
    kernels: list[float] = []
    processes = 0

    for line in text.splitlines():
        match = re.match(
            r"^\s*([0-9]+(?:\.[0-9]+)?)%\s+(\d+)/(.+?):\s+(.+)$", line
        )
        if not match:
            continue
        process = match.group(3).strip()
        if process != package and not process.startswith(package + ":"):
            continue
        processes += 1
        total = parse_float(match.group(1))
        if total is not None:
            totals.append(total)
        details = match.group(4)
        user = re.search(r"([0-9]+(?:\.[0-9]+)?)%\s+user", details)
        kernel = re.search(r"([0-9]+(?:\.[0-9]+)?)%\s+kernel", details)
        if user:
            users.append(float(user.group(1)))
        if kernel:
            kernels.append(float(kernel.group(1)))

    if totals:
        result["cpu_percent"] = round(sum(totals), 2)
    if users:
        result["cpu_user_percent"] = round(sum(users), 2)
    if kernels:
        result["cpu_kernel_percent"] = round(sum(kernels), 2)
    result["processes"] = processes
    return result


def parse_top_cpu(text: str, package: str) -> dict:
    """Fallback CPU parse from `top -b -n 1 -o PID,%CPU,ARGS`.

    Android 17's `dumpsys cpuinfo` can omit an app even while `top` reports
    non-zero CPU for it. The fallback uses the same output shape as
    `parse_cpuinfo`, with user/kernel split unavailable (null).
    """
    result = {
        "cpu_percent": None,
        "cpu_user_percent": None,
        "cpu_kernel_percent": None,
        "processes": 0,
    }
    totals: list[float] = []
    for line in text.splitlines():
        match = re.match(r"^\s*(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+(.+)$", line)
        if not match:
            continue
        process = match.group(3).strip()
        if process != package and not process.startswith(package + ":"):
            continue
        totals.append(float(match.group(2)))
    if totals:
        result["cpu_percent"] = round(sum(totals), 2)
        result["processes"] = len(totals)
    return result


def _uid_markers(uid: int | None) -> set[str]:
    if uid is None:
        return set()
    markers = {str(uid)}
    app_id = uid % 100_000
    if 10_000 <= app_id <= 19_999:
        user = uid // 100_000
        markers.add(f"u{user}a{app_id - 10_000}")
    return markers


def _parse_wakelock_row(fields: list[str]) -> tuple[int, int]:
    """Return (count, duration_ms) from the fields after the wake-lock name.

    Checkin rows carry full, partial, background-partial and window counters.
    Those categories overlap (the partial time is a subset of the full time),
    so summing them would double count. Prefer the full-time counter, then
    fall back to the first category present.
    """
    categories: dict[str, tuple[int, int]] = {}
    index = 0
    while index < len(fields):
        field = fields[index]
        if field in ("f", "p", "bp", "w") and index > 0 and index + 1 < len(fields):
            # Checkin durations are integer milliseconds, not duration text.
            duration = parse_kb(fields[index - 1]) or 0
            count = int(fields[index + 1]) if fields[index + 1].isdigit() else 0
            categories[field] = (count, duration)
            index += 2
        else:
            index += 1
    for marker in ("f", "p", "bp", "w"):
        if marker in categories:
            return categories[marker]
    return 0, 0


def parse_batterystats(text: str, package: str, uid: int | None = None) -> dict:
    """Parse `dumpsys batterystats --charged [--checkin] <package>`.

    Checkin output (`--checkin`) is machine-readable and preferred: the `apk`
    row carries wakeup count, and `wl` rows carry wake-lock counts and times.
    Human-readable output is parsed best-effort from the `All partial wake
    locks` section and any explicit `Wakeups:` line.
    """
    result = {
        "wakeups": None,
        "wakelocks": None,
        "wakelock_time_ms": None,
        "format": None,
    }
    lines = [line for line in text.splitlines() if line.strip()]

    checkin_rows: list[list[str]] = []
    for line in lines:
        if re.match(r"^\d+,", line):
            checkin_rows.append(line.split(","))
    if checkin_rows:
        result["format"] = "checkin"
        target_uid = uid
        if target_uid is None:
            for row in checkin_rows:
                if len(row) >= 6 and row[3] == "uid" and row[5].strip() == package:
                    target_uid = int(row[1]) if row[1].isdigit() else None
                    break
        if target_uid is None:
            # Without a UID, guessing from the first `apk` row would attribute
            # another app's counters. Return nulls instead.
            return result

        wakeups = 0
        wakelocks = 0
        wakelock_time = 0
        saw_wakeups = False
        saw_wakelocks = False
        for row in checkin_rows:
            if len(row) < 5:
                continue
            row_uid = int(row[1]) if row[1].isdigit() else None
            if target_uid is not None and row_uid != target_uid:
                continue
            if row[3] == "apk":
                value = parse_kb(row[4])
                if value is not None:
                    # The checkin format emits one `apk` row per service; the
                    # wakeups field is package-level, so take the maximum
                    # instead of adding duplicates.
                    wakeups = max(wakeups, value)
                    saw_wakeups = True
            elif row[3] == "wl":
                count, duration = _parse_wakelock_row(row[5:])
                wakelocks += count
                wakelock_time += duration
                saw_wakelocks = True
        result["wakeups"] = wakeups if saw_wakeups else None
        result["wakelocks"] = wakelocks if saw_wakelocks else None
        result["wakelock_time_ms"] = wakelock_time if saw_wakelocks else None
        return result

    result["format"] = "human"
    markers = _uid_markers(uid)
    if not markers:
        # Human output has no package column. Without a UID there is no safe
        # way to attribute `All partial wake locks` rows, so report nulls.
        return result
    wakeups = None
    wakeups_match = re.search(r"(?:Wakeup alarms|Wakeups|wakeups)\s*[:=]\s*(\d+)", text)
    if wakeups_match:
        wakeups = int(wakeups_match.group(1))

    wakelock_count = 0
    wakelock_time = 0
    saw_wakelocks = False
    for line in lines:
        lock_match = re.match(
            r"^\s*Wake lock\s+([^:\s]+)\s*:\s*(.*?):\s*"
            r"((?:[0-9]+\s*(?:ms|h|m|s)\s*)+)\((\d+)\s+times?\)",
            line,
        )
        if lock_match:
            marker = lock_match.group(1)
            if markers and marker not in markers:
                continue
            saw_wakelocks = True
            wakelock_count += int(lock_match.group(4))
            wakelock_time += parse_duration_ms(lock_match.group(3)) or 0
            continue
        total_match = re.match(
            r"^\s*Partial wake lock total time:\s*"
            r"((?:[0-9]+\s*(?:ms|h|m|s)\s*)+)\((\d+)\s+times?\)",
            line,
        )
        if total_match:
            saw_wakelocks = True
            wakelock_count += int(total_match.group(2))
            wakelock_time += parse_duration_ms(total_match.group(1)) or 0
            continue
        quoted_match = re.match(
            r'^\s*Wake lock\s+"[^"]+":\s*'
            r"((?:[0-9]+\s*(?:ms|h|m|s)\s*)+)\((\d+)\s+times?\)",
            line,
        )
        if quoted_match:
            saw_wakelocks = True
            wakelock_count += int(quoted_match.group(2))
            wakelock_time += parse_duration_ms(quoted_match.group(1)) or 0

    result["wakeups"] = wakeups
    result["wakelocks"] = wakelock_count if saw_wakelocks else None
    result["wakelock_time_ms"] = wakelock_time if saw_wakelocks else None
    return result


def parse_netstats(text: str, uid: int | None = None) -> dict:
    """Sum `dumpsys netstats detail` counters attributed to one UID.

    Two layouts are supported:

    - Older releases repeat `ident=... uid=N` and `rxBytes=... txBytes=...`
      lines per network identity.
    - Android 17 prints an `mAppUidStatsMap:` table with a
      `uid rxBytes rxPackets txBytes txPackets` header and one integer row per
      UID. The table is the aggregate and is preferred when present.

    Counters are cumulative since boot; callers should subtract two snapshots
    and treat a decrease as a counter reset.
    """
    result = {key: None for key in NETSTAT_KEYS}
    result["entries"] = 0
    if uid is None:
        return result

    current_uid: int | None = None
    legacy_entries = 0
    legacy_rx = legacy_tx = legacy_rx_packets = legacy_tx_packets = 0
    legacy_saw_bytes = False
    entry_has_values = False

    table_entries = 0
    table_rx = table_tx = table_rx_packets = table_tx_packets = 0
    in_app_uid_table = False

    for line in text.splitlines():
        if re.search(
            r"\buid\s+rxBytes\s+rxPackets\s+txBytes\s+txPackets\b", line
        ):
            in_app_uid_table = True
            continue
        if in_app_uid_table:
            row = re.match(
                r"^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$", line
            )
            if row:
                if int(row.group(1)) == uid:
                    table_entries += 1
                    table_rx += int(row.group(2))
                    table_rx_packets += int(row.group(3))
                    table_tx += int(row.group(4))
                    table_tx_packets += int(row.group(5))
                continue
            if line.strip():
                in_app_uid_table = False

        uid_match = re.search(r"\buid=(\d+)\b", line)
        if uid_match:
            current_uid = int(uid_match.group(1))
            entry_has_values = False
        elif re.search(r"\bident=", line):
            # A new interface/identity block without a UID is device-level
            # accounting; it must not inherit the previous UID.
            current_uid = None
            entry_has_values = False

        if current_uid != uid:
            continue
        for key, pattern in (
            ("rx_bytes", r"\brxBytes=(\d+)"),
            ("tx_bytes", r"\btxBytes=(\d+)"),
            ("rx_packets", r"\brxPackets=(\d+)"),
            ("tx_packets", r"\btxPackets=(\d+)"),
        ):
            match = re.search(pattern, line)
            if not match:
                continue
            value = int(match.group(1))
            if not entry_has_values:
                legacy_entries += 1
                entry_has_values = True
            if key == "rx_bytes":
                legacy_rx += value
                legacy_saw_bytes = True
            elif key == "tx_bytes":
                legacy_tx += value
                legacy_saw_bytes = True
            elif key == "rx_packets":
                legacy_rx_packets += value
            else:
                legacy_tx_packets += value

    if table_entries:
        result["rx_bytes"] = table_rx
        result["tx_bytes"] = table_tx
        result["rx_packets"] = table_rx_packets
        result["tx_packets"] = table_tx_packets
        result["entries"] = table_entries
    elif legacy_entries:
        result["rx_bytes"] = legacy_rx if legacy_saw_bytes else None
        result["tx_bytes"] = legacy_tx if legacy_saw_bytes else None
        result["rx_packets"] = legacy_rx_packets
        result["tx_packets"] = legacy_tx_packets
        result["entries"] = legacy_entries
    return result


def parse_am_start(text: str) -> dict:
    """Parse the `am start -W` timing block."""
    result = {key: None for key in START_KEYS}
    result["ok"] = False
    error_lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("Status:"):
            result["status"] = stripped.split(":", 1)[1].strip()
        elif stripped.startswith("LaunchState:"):
            result["launch_state"] = stripped.split(":", 1)[1].strip()
        elif stripped.startswith("Activity:"):
            result["activity"] = stripped.split(":", 1)[1].strip()
        elif stripped.startswith("TotalTime:"):
            result["total_ms"] = parse_kb(stripped.split(":", 1)[1].strip())
        elif stripped.startswith("WaitTime:"):
            result["wait_ms"] = parse_kb(stripped.split(":", 1)[1].strip())
        elif stripped.startswith("ThisTime:"):
            result["this_ms"] = parse_kb(stripped.split(":", 1)[1].strip())
        elif stripped.startswith("Error:"):
            error_lines.append(stripped)
        elif stripped.startswith("Warning:"):
            error_lines.append(stripped)
    if error_lines:
        result["error"] = "; ".join(error_lines)
    result["ok"] = result["status"] == "ok"
    return result


def adb_base(serial: str | None) -> list[str]:
    command = ["adb"]
    if serial:
        command.extend(["-s", serial])
    return command


def adb_shell(serial: str | None, *args: str) -> str:
    command = [*adb_base(serial), "shell", *args]
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=120, check=False
    )
    if completed.returncode != 0:
        message = completed.stderr.strip() or completed.stdout.strip()
        raise RuntimeError(
            f"adb shell {' '.join(args)} failed (exit {completed.returncode}): {message}"
        )
    return completed.stdout


def sample(args: argparse.Namespace) -> int:
    if not args.out:
        print("sample-android: --out is required in sampling mode", file=sys.stderr)
        return 2
    if args.duration_ms is None or args.duration_ms <= 0:
        print("sample-android: --duration-ms must be positive", file=sys.stderr)
        return 2
    if args.interval_ms <= 0:
        print("sample-android: --interval-ms must be positive", file=sys.stderr)
        return 2

    start = time.monotonic()
    next_tick = start
    written = 0
    missing = 0
    last_ts = 0

    def take_sample(handle, ts_ms: int) -> tuple[dict, dict]:
        mem_text = adb_shell(args.serial, "dumpsys", "meminfo", args.package)
        try:
            cpu_text = adb_shell(args.serial, "dumpsys", "cpuinfo")
        except RuntimeError:
            cpu_text = ""
        mem = parse_meminfo(mem_text)
        cpu = parse_cpuinfo(cpu_text, args.package)
        if cpu["processes"] == 0 and mem["pss_kb"] is not None:
            # The process exists (meminfo found it) but this Android image's
            # cpuinfo window omitted it. `top` is the same shell-side source
            # and gives a current per-process percentage.
            try:
                top_text = adb_shell(
                    args.serial, "top", "-b", "-n", "1", "-o", "PID,%CPU,ARGS"
                )
            except RuntimeError:
                top_text = ""
            fallback = parse_top_cpu(top_text, args.package)
            if fallback["processes"]:
                cpu = fallback
        record = {
            "ts_ms": ts_ms,
            **{key: mem[key] for key in MEMINFO_KEYS},
            "cpu_percent": cpu["cpu_percent"],
            "cpu_user_percent": cpu["cpu_user_percent"],
            "cpu_kernel_percent": cpu["cpu_kernel_percent"],
            "processes": cpu["processes"],
        }
        handle.write(json.dumps(record, ensure_ascii=True) + "\n")
        handle.flush()
        return mem, cpu

    try:
        with open(args.out, "w", encoding="utf-8") as handle:
            while True:
                now = time.monotonic()
                elapsed_ms = int((now - start) * 1000)
                if elapsed_ms >= args.duration_ms:
                    break

                mem, cpu = take_sample(handle, elapsed_ms)
                written += 1
                last_ts = elapsed_ms

                if mem["pss_kb"] is None and cpu["processes"] == 0:
                    missing += 1
                else:
                    missing = 0
                if missing >= 3:
                    print(
                        "sample-android: package process disappeared during sampling",
                        file=sys.stderr,
                    )
                    return 3

                next_tick += args.interval_ms / 1000.0
                while True:
                    remaining = next_tick - time.monotonic()
                    if remaining <= 0:
                        break
                    time.sleep(min(remaining, 0.1))

            # Close the window with a sample at (or just past) the requested
            # duration so the sampled span matches the requested span even
            # though dumpsys calls take time.
            if written and last_ts < args.duration_ms:
                final_ts = int((time.monotonic() - start) * 1000)
                mem, cpu = take_sample(handle, final_ts)
                written += 1
                last_ts = final_ts
                if mem["pss_kb"] is None and cpu["processes"] == 0:
                    print(
                        "sample-android: package process disappeared during sampling",
                        file=sys.stderr,
                    )
                    return 3
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(f"sample-android: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("sample-android: interrupted", file=sys.stderr)
        return 130

    print(
        f"sample-android: wrote {written} sample(s) over {last_ts} ms to {args.out}",
        file=sys.stderr,
    )
    return 0


def read_input(path: str) -> str:
    if path == "-":
        return sys.stdin.read()
    with open(path, encoding="utf-8", errors="replace") as handle:
        return handle.read()


def self_test() -> int:
    failures: list[str] = []

    def expect(label: str, actual, expected) -> None:
        if actual != expected:
            failures.append(f"{label}: expected {expected!r}, got {actual!r}")

    meminfo_fixture = """\
Applications Memory Usage (in Kilobytes):
Uptime: 123456 Realtime: 654321

** MEMINFO in pid 4321 [pro.stompstation.desktop] **
                   Pss  Private  Private  SwapPss      Rss     Heap     Heap     Heap
                 Total    Dirty    Clean    Dirty    Total     Size    Alloc     Free
                ------   ------   ------   ------   ------   ------   ------   ------
  Native Heap    12000    11800        0        0    16000    20000    12000     4000
  Dalvik Heap     5000     4900        0        0     6000     7000     4000     2000
         TOTAL    25000    24000      100        0    28000    27000    16000     6000

 App Summary
                       Pss(KB)                        Rss(KB)
                       ------                        ------
           Java Heap:      5000                          6000
         Native Heap:    12000                         16000
                Code:     4000                          8000
               Stack:      200                           200
            Graphics:     3000                          4000
       Private Other:      800                           900
              System:     1000
               TOTAL:    26,000       TOTAL: 35,100
"""
    memory = parse_meminfo(meminfo_fixture)
    expect("meminfo.pss_kb", memory["pss_kb"], 26000)
    expect("meminfo.rss_kb", memory["rss_kb"], 35100)
    expect("meminfo.java_heap_kb", memory["java_heap_kb"], 5000)
    expect("meminfo.native_heap_kb", memory["native_heap_kb"], 12000)
    expect("meminfo.code_kb", memory["code_kb"], 4000)
    expect("meminfo.stack_kb", memory["stack_kb"], 200)
    expect("meminfo.graphics_kb", memory["graphics_kb"], 3000)
    expect("meminfo.private_other_kb", memory["private_other_kb"], 800)
    expect("meminfo.system_kb", memory["system_kb"], 1000)
    expect("meminfo keys", list(memory.keys()), MEMINFO_KEYS)

    fallback_fixture = """\
** MEMINFO in pid 4321 [pro.stompstation.desktop] **
                   Pss  Private  Private  SwapPss      Rss
                 Total    Dirty    Clean    Dirty    Total
                ------   ------   ------   ------   ------
  Native Heap    12000    11800        0        0    16000
         TOTAL    25000    24000      100        0    28000
"""
    fallback = parse_meminfo(fallback_fixture)
    expect("meminfo fallback pss", fallback["pss_kb"], 25000)
    expect("meminfo fallback rss", fallback["rss_kb"], 28000)
    expect("meminfo fallback java", fallback["java_heap_kb"], None)

    cpu_fixture = """\
Load: 1.20 / 1.10 / 1.00
CPU usage from 10000ms to 0ms ago (2026-12-12 00:00:00.000):
  12.5% 4321/pro.stompstation.desktop: 7.5% user + 5.0% kernel / faults: 120 minor 3 major
   2.0% 4322/pro.stompstation.desktop:remote: 1.0% user + 1.0% kernel
   1.0% 100/logd: 0.5% user + 0.5% kernel
  0.2% 200/surfaceflinger: 0.1% user + 0.1% kernel
  50% TOTAL: 20% user + 25% kernel + 5% iowait
"""
    cpu = parse_cpuinfo(cpu_fixture, "pro.stompstation.desktop")
    expect("cpu.percent", cpu["cpu_percent"], 14.5)
    expect("cpu.user", cpu["cpu_user_percent"], 8.5)
    expect("cpu.kernel", cpu["cpu_kernel_percent"], 6.0)
    expect("cpu.processes", cpu["processes"], 2)

    top_fixture = """\
Tasks: 345 total, 1 running
  PID %CPU ARGS
10915 16.0 pro.stompstation.desktop
 1234  0.1 com.android.systemui
"""
    top_cpu = parse_top_cpu(top_fixture, "pro.stompstation.desktop")
    expect("top.cpu.percent", top_cpu["cpu_percent"], 16.0)
    expect("top.cpu.processes", top_cpu["processes"], 1)
    expect("top.cpu.user", top_cpu["cpu_user_percent"], None)

    batterystats_fixture = """\
9,10123,l,uid,10123,pro.stompstation.desktop
9,10123,l,apk,7,pro.stompstation.desktop,com.stompstation.MainActivity,0,4,3
9,10123,l,wl,StompAudio,1200,f,2,3400,p,5,0,w,0
9,10123,l,wl,StompSync,0,f,0,500,p,3,0,w,0
9,1000,l,uid,1000,android
9,1000,l,apk,99,android,com.android.systemui,0,1,1
"""
    battery = parse_batterystats(batterystats_fixture, "pro.stompstation.desktop")
    expect("battery.format", battery["format"], "checkin")
    expect("battery.wakeups", battery["wakeups"], 7)
    # Full-time category for StompAudio (2 acquisitions, 1200 ms), plus the
    # zero full-time category for StompSync.
    expect("battery.wakelocks", battery["wakelocks"], 2)
    expect("battery.wakelock_time_ms", battery["wakelock_time_ms"], 1200)

    human_battery_fixture = """\
All partial wake locks:
  Wake lock u0a123 :StompAudio: 1m 2s 345ms (2 times)
  Wake lock 10123:StompSync: 500ms (3 times)
  Wake lock u0a999 :Other: 10s (1 times)
Wakeups: 4
"""
    human_battery = parse_batterystats(
        human_battery_fixture, "pro.stompstation.desktop", uid=10123
    )
    expect("human battery.format", human_battery["format"], "human")
    expect("human battery.wakeups", human_battery["wakeups"], 4)
    expect("human battery.wakelocks", human_battery["wakelocks"], 5)
    expect("human battery.time", human_battery["wakelock_time_ms"], 62345 + 500)

    netstats_fixture = """\
Active interfaces:
  iface=wlan0 ident=[{type=WIFI, subType=COMBINED, networkId="stomp"}]

UID stats:
  ident=[{type=WIFI, subType=COMBINED, networkId="stomp"}] uid=10123 set=DEFAULT tag=0x0
    [1] 2026-12-12T00:00:00.000000
      rxBytes=4096 rxPackets=16 txBytes=8192 txPackets=32
  ident=[{type=MOBILE, subType=COMBINED, networkId="internet"}] uid=10123 set=DEFAULT tag=0x0
    rxBytes=1024 rxPackets=4 txBytes=2048 txPackets=8
  ident=[{type=WIFI, subType=COMBINED, networkId="stomp"}] uid=1000 set=DEFAULT tag=0x0
    rxBytes=999999 rxPackets=1 txBytes=999999 txPackets=1
"""
    net = parse_netstats(netstats_fixture, 10123)
    expect("net.rx_bytes", net["rx_bytes"], 5120)
    expect("net.tx_bytes", net["tx_bytes"], 10240)
    expect("net.rx_packets", net["rx_packets"], 20)
    expect("net.tx_packets", net["tx_packets"], 40)
    expect("net.entries", net["entries"], 2)
    expect("net keys", list(net.keys()), [*NETSTAT_KEYS, "entries"])

    netstats_table_fixture = """\
  mAppUidStatsMap:
    uid rxBytes rxPackets txBytes txPackets
    10145 265270430 208971 2365523 27770
    10230 28042 204 9041 72
    1000 86743 379 16838 76
  mDevStats:
    15 wlan0 0x0 1000 0 144 2 0 0
"""
    table_net = parse_netstats(netstats_table_fixture, 10230)
    expect("table net.rx_bytes", table_net["rx_bytes"], 28042)
    expect("table net.tx_bytes", table_net["tx_bytes"], 9041)
    expect("table net.rx_packets", table_net["rx_packets"], 204)
    expect("table net.tx_packets", table_net["tx_packets"], 72)
    expect("table net.entries", table_net["entries"], 1)

    start_fixture = """\
Starting: Intent { cmp=pro.stompstation.desktop/.MainActivity }
Status: ok
LaunchState: COLD
Activity: pro.stompstation.desktop/.MainActivity
TotalTime: 1234
WaitTime: 1250
ThisTime: 1200
"""
    start = parse_am_start(start_fixture)
    expect("start.status", start["status"], "ok")
    expect("start.ok", start["ok"], True)
    expect("start.launch_state", start["launch_state"], "COLD")
    expect("start.activity", start["activity"], "pro.stompstation.desktop/.MainActivity")
    expect("start.total_ms", start["total_ms"], 1234)
    expect("start.wait_ms", start["wait_ms"], 1250)
    expect("start.this_ms", start["this_ms"], 1200)
    expect("start keys", list(start.keys()), START_KEYS)

    error_start = parse_am_start(
        "Starting: Intent { cmp=pro.stompstation.desktop/.MainActivity }\n"
        "Error: Activity not started, unable to resolve Intent\n"
    )
    expect("start error.ok", error_start["ok"], False)
    expect(
        "start error.text",
        error_start["error"],
        "Error: Activity not started, unable to resolve Intent",
    )

    record = {
        "ts_ms": 0,
        **{key: memory[key] for key in MEMINFO_KEYS},
        "cpu_percent": cpu["cpu_percent"],
        "cpu_user_percent": cpu["cpu_user_percent"],
        "cpu_kernel_percent": cpu["cpu_kernel_percent"],
        "processes": cpu["processes"],
    }
    expect("sample keys", list(record.keys()), SAMPLE_KEYS)
    expect(
        "sample keys json round-trip",
        list(json.loads(json.dumps(record)).keys()),
        SAMPLE_KEYS,
    )

    if failures:
        for failure in failures:
            print(f"SELF-TEST FAILED: {failure}", file=sys.stderr)
        return 1
    print(
        "SAMPLE-ANDROID SELF-TEST PASSED (meminfo, cpuinfo, batterystats, "
        "netstats, am start)"
    )
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        prog="sample-android.sh",
        description="Sample an Android app through adb and parse dumpsys text.",
    )
    parser.add_argument("--serial")
    parser.add_argument("--package", default="pro.stompstation.desktop")
    parser.add_argument("--uid", type=int)
    parser.add_argument("--duration-ms", type=int)
    parser.add_argument("--interval-ms", type=int, default=1000)
    parser.add_argument("--out")
    parser.add_argument("--parse-meminfo", metavar="FILE")
    parser.add_argument("--parse-cpuinfo", metavar="FILE")
    parser.add_argument("--parse-batterystats", metavar="FILE")
    parser.add_argument("--parse-netstats", metavar="FILE")
    parser.add_argument("--parse-am-start", metavar="FILE")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)

    if args.self_test:
        return self_test()

    try:
        if args.parse_meminfo:
            print(json.dumps(parse_meminfo(read_input(args.parse_meminfo)), indent=2))
            return 0
        if args.parse_cpuinfo:
            parsed = parse_cpuinfo(read_input(args.parse_cpuinfo), args.package)
            print(json.dumps(parsed, indent=2))
            return 0
        if args.parse_batterystats:
            parsed = parse_batterystats(
                read_input(args.parse_batterystats), args.package, args.uid
            )
            print(json.dumps(parsed, indent=2))
            return 0
        if args.parse_netstats:
            print(
                json.dumps(parse_netstats(read_input(args.parse_netstats), args.uid), indent=2)
            )
            return 0
        if args.parse_am_start:
            print(json.dumps(parse_am_start(read_input(args.parse_am_start)), indent=2))
            return 0
    except OSError as error:
        print(f"sample-android: {error}", file=sys.stderr)
        return 1

    return sample(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
PY
