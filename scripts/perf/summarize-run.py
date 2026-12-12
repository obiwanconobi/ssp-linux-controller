#!/usr/bin/env python3
"""Turn one desktop perf run into the result JSON.

The runner exports ``PERF_*`` variables describing the samples, the app log,
the process exit state, and the requested duration. This module owns the
failure gates so they can be self-tested without launching a GUI:

- no samples / unreadable samples
- missing readiness marker
- sampler reported the process tree disappeared early
- sampled span below 95% of the requested duration (unless an intentional
  early stop is explicitly allowed)
- main process did not exit via a clean SIGTERM/expected shutdown

``duration_ms`` is the **actual sampled span**; ``requested_duration_ms`` keeps
the requested value. A short or crashed run is never reported as ``ok``.
"""

from __future__ import annotations

import json
import os
import platform
import re
import socket
import statistics
import subprocess
import sys
import tempfile
import time

CLEAN_EXITS = {"SIGTERM/wait=0", "SIGTERM/wait=143"}
DURATION_FLOOR = 0.95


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


def _git(*args):
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=False
        ).stdout.strip()
    except OSError:
        return ""


def _read_samples(path):
    records = []
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if line:
                    records.append(json.loads(line))
    except OSError as error:
        return records, f"could not read samples: {error}"
    except json.JSONDecodeError as error:
        return records, f"invalid sample JSON: {error}"
    return records, None


def _read_log(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read(), None
    except OSError as error:
        return "", f"could not read app log: {error}"


def build_result(env):
    samples_path = env["PERF_SAMPLES_JSONL"]
    records, parse_error = _read_samples(samples_path)
    log_text, log_error = _read_log(env["PERF_LOG_FILE"])

    markers = {}
    connect = {}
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

    # Prefer the firmware the device reported on connect; a --firmware label is
    # only a fallback for runs with no device session (s1/external). If both
    # are present and disagree, the result is failed rather than mislabelled.
    reported_firmware = connect.get("firmware") or None
    firmware_arg = env.get("PERF_FIRMWARE_ARG") or None
    firmware = reported_firmware or firmware_arg
    firmware_mismatch = bool(
        reported_firmware
        and firmware_arg
        and firmware_arg != reported_firmware
    )

    start_epoch_ms = int(env["PERF_START_EPOCH_MS"])
    startup = {
        name: {"epoch_ms": value, "offset_ms": value - start_epoch_ms}
        for name, value in markers.items()
    }

    requested_duration_ms = int(env.get("PERF_DURATION_MS", "0"))
    actual_duration_ms = 0
    if records:
        actual_duration_ms = records[-1]["ts_ms"] - records[0]["ts_ms"]
    sample_complete = env.get("PERF_SAMPLE_COMPLETE", "1") != "0"
    allow_early_stop = env.get("PERF_ALLOW_EARLY_STOP", "0") == "1"
    exit_state = env.get("PERF_APP_EXIT", "")

    failures = []
    run_error = env.get("PERF_RUN_ERROR")
    if run_error:
        failures.append(run_error)
    if parse_error:
        failures.append(parse_error)
    if log_error:
        failures.append(log_error)
    if not records and not failures:
        failures.append("no samples were recorded")
    if firmware_mismatch:
        failures.append(
            f"firmware label {firmware_arg!r} does not match the connected "
            f"device's reported firmware {reported_firmware!r}"
        )
    scenario = env["PERF_SCENARIO"]
    if (
        "first-snapshot" not in markers
        and scenario in ("s2", "s3", "s11")
        and not failures
    ):
        failures.append("startup marker perf:first-snapshot was not observed")

    # A normal run has a complete sample window and an app that the runner
    # terminated with SIGTERM. Only evaluate these when nothing else failed, so
    # the error string stays readable.
    if records and not failures:
        if not sample_complete:
            failures.append(
                f"sampler reported the process tree disappeared after "
                f"{actual_duration_ms} ms of the requested {requested_duration_ms} ms"
            )
        if (
            not allow_early_stop
            and requested_duration_ms > 0
            and actual_duration_ms < requested_duration_ms * DURATION_FLOOR
        ):
            failures.append(
                f"sampled {actual_duration_ms} ms of the requested "
                f"{requested_duration_ms} ms (below "
                f"{int(DURATION_FLOOR * 100)}%)"
            )
        if exit_state not in CLEAN_EXITS:
            failures.append(
                f"unexpected app exit: {exit_state or 'unknown'} "
                f"(expected one of {sorted(CLEAN_EXITS)})"
            )

    failures = list(dict.fromkeys(failures))
    error = "; ".join(failures) if failures else None

    cpu_stats = stat_block([record.get("cpu_ticks") for record in records])
    cpu_percent = None
    if records and cpu_stats and actual_duration_ms > 0:
        ticks = cpu_stats["last"] - cpu_stats["first"]
        try:
            clk_tck = os.sysconf("SC_CLK_TCK")
        except (ValueError, OSError):
            clk_tck = 100
        # Divide by the span the samples actually cover, not the requested
        # window: a run that ended early must not understate its CPU use.
        cpu_percent = round(
            ticks / clk_tck / (actual_duration_ms / 1000.0) * 100.0, 2
        )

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

    app_bin = env.get("PERF_APP_BIN", "")
    result = {
        "schema": "stompstation.perf.desktop/1",
        "scenario": scenario,
        "label": env["PERF_LABEL"],
        "description": env["PERF_DESCRIPTION"],
        "status": "failed" if failures else "ok",
        "error": error,
        "started_at": time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime(start_epoch_ms / 1000)
        ),
        "duration_ms": actual_duration_ms,
        "requested_duration_ms": requested_duration_ms,
        "interval_ms": int(env["PERF_INTERVAL_MS"]),
        "target": env["PERF_TARGET"] or None,
        "transport": env["PERF_TRANSPORT"] or None,
        "simulator": env["PERF_SIMULATOR"] == "1",
        "device_search": "disabled" if scenario == "s1" else "enabled",
        "display": {
            "mode": env["PERF_DISPLAY_MODE"],
            "value": env["PERF_DISPLAY_VALUE"] or None,
            "shared_desktop": env["PERF_DISPLAY_MODE"] == "existing",
            "noisy": env["PERF_DISPLAY_MODE"] == "existing",
        },
        "host": {
            "hostname": socket.gethostname(),
            "tag": socket.gethostname()
            + (
                "/live-desktop"
                if env["PERF_DISPLAY_MODE"] == "existing"
                else "/xvfb"
            )
            + "/linux",
            "os": platform.platform(),
            "kernel": platform.release(),
            "cpu_model": cpu_model,
            "load_average_1m_5m_15m": load_average,
        },
        "build": {
            "binary": os.path.realpath(app_bin) if app_bin else None,
            "binary_size": os.path.getsize(app_bin)
            if app_bin and os.path.exists(app_bin)
            else None,
            "git_sha": _git("rev-parse", "HEAD"),
            "git_dirty": bool(_git("status", "--porcelain")),
        },
        "startup": {
            "spawn_epoch_ms": start_epoch_ms,
            "markers": startup,
            "connect": connect or None,
            "firmware": firmware,
        },
        "samples": {
            "count": len(records),
            "jsonl": os.path.basename(samples_path),
            "start_ts_ms": records[0]["ts_ms"] if records else None,
            "end_ts_ms": records[-1]["ts_ms"] if records else None,
            "complete": sample_complete,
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
            "cpu_percent_of_machine": round(
                cpu_percent / (os.cpu_count() or 1), 2
            )
            if cpu_percent is not None
            else None,
            "sample_duration_ms": actual_duration_ms,
        },
        "app_log": os.path.basename(env["PERF_LOG_FILE"]),
        "exit": exit_state,
    }
    return result


def write_result(result, path):
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2)
        handle.write("\n")


def run(argv):
    env = os.environ
    result = build_result(env)
    write_result(result, env["PERF_RESULT_JSON"])
    print(env["PERF_RESULT_JSON"])
    if result["status"] != "ok":
        raise SystemExit(1)
    return 0


def _base_env(tmpdir, *, requested, complete, exit_state, samples, log):
    return {
        "PERF_SAMPLES_JSONL": samples,
        "PERF_LOG_FILE": log,
        "PERF_SCENARIO": "s2",
        "PERF_LABEL": "self-test",
        "PERF_DESCRIPTION": "summarize-run self-test",
        "PERF_TARGET": "tcp:127.0.0.1:45678",
        "PERF_TRANSPORT": "",
        "PERF_FIRMWARE_ARG": "",
        "PERF_DURATION_MS": str(requested),
        "PERF_INTERVAL_MS": "100",
        "PERF_START_EPOCH_MS": "1000000",
        "PERF_DISPLAY_MODE": "xvfb",
        "PERF_DISPLAY_VALUE": ":99",
        "PERF_SIMULATOR": "1",
        "PERF_APP_BIN": "/bin/true",
        "PERF_APP_EXIT": exit_state,
        "PERF_RUN_ERROR": "",
        "PERF_SAMPLE_COMPLETE": "1" if complete else "0",
        "PERF_ALLOW_EARLY_STOP": "0",
        "PERF_RESULT_JSON": os.path.join(tmpdir, "unused.json"),
    }


def _write_log(path):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("perf:window-ready ts_ms=1000100\n")
        handle.write("perf:first-snapshot ts_ms=1000200\n")
        handle.write("perf:bootstrap-complete ts_ms=1000300\n")


def self_test():
    here = os.path.dirname(os.path.abspath(__file__))
    sampler = os.path.join(here, "sample-proc.py")
    python = sys.executable or "python3"
    failures = []

    with tempfile.TemporaryDirectory(prefix="summarize-run-selftest-") as tmpdir:
        log = os.path.join(tmpdir, "app.log")
        _write_log(log)

        # 1. Dummy process exits early: the sampler must return 3 and the
        #    summary must reject the partial window even though it has records
        #    and the readiness markers were present.
        early_jsonl = os.path.join(tmpdir, "early.jsonl")
        early = subprocess.Popen([python, "-c", "import time; time.sleep(0.4)"])
        sample_status = subprocess.run(
            [
                python,
                sampler,
                "--pid",
                str(early.pid),
                "--duration-ms",
                "2000",
                "--interval-ms",
                "100",
                "--out",
                early_jsonl,
            ],
            capture_output=True,
            text=True,
            check=False,
        ).returncode
        early.wait(timeout=5)
        try:
            if sample_status != 3:
                raise AssertionError(
                    f"sampler exit {sample_status} for an early-exiting process"
                )
            env = _base_env(
                tmpdir,
                requested=2000,
                complete=False,
                exit_state="not-started/wait=0",
                samples=early_jsonl,
                log=log,
            )
            result = build_result(env)
            if result["status"] != "failed":
                raise AssertionError("early crash was reported as ok")
            if result["duration_ms"] >= result["requested_duration_ms"]:
                raise AssertionError("duration_ms kept the requested value")
            if result["requested_duration_ms"] != 2000:
                raise AssertionError("requested_duration_ms was not preserved")
            if "disappeared" not in (result["error"] or ""):
                raise AssertionError(f"error did not mention the early exit: {result['error']}")
        except AssertionError as error:
            failures.append(f"early crash: {error}")

        # 2. Complete run: dummy lives through the window, then the runner's
        #    SIGTERM produces the expected exit state.
        normal_jsonl = os.path.join(tmpdir, "normal.jsonl")
        normal = subprocess.Popen([python, "-c", "import time; time.sleep(3)"])
        sample_status = subprocess.run(
            [
                python,
                sampler,
                "--pid",
                str(normal.pid),
                "--duration-ms",
                "1000",
                "--interval-ms",
                "100",
                "--out",
                normal_jsonl,
            ],
            capture_output=True,
            text=True,
            check=False,
        ).returncode
        normal.terminate()
        normal.wait(timeout=5)
        try:
            if sample_status != 0:
                raise AssertionError(f"sampler exit {sample_status} for a full window")
            env = _base_env(
                tmpdir,
                requested=1000,
                complete=True,
                exit_state="SIGTERM/wait=143",
                samples=normal_jsonl,
                log=log,
            )
            result = build_result(env)
            if result["status"] != "ok":
                raise AssertionError(f"normal run failed: {result['error']}")
            if result["duration_ms"] < 950:
                raise AssertionError(
                    f"normal sampled span was only {result['duration_ms']} ms"
                )
        except AssertionError as error:
            failures.append(f"normal run: {error}")

        # 3. A truncated file that claims completion must still fail the 95%
        #    floor, proving the duration gate is independent of the sampler
        #    exit flag.
        truncated_jsonl = os.path.join(tmpdir, "truncated.jsonl")
        with open(truncated_jsonl, "w", encoding="utf-8") as handle:
            for ts in (0, 100, 200):
                handle.write(
                    json.dumps(
                        {
                            "ts_ms": ts,
                            "rss_kb": 1000,
                            "pss_kb": None,
                            "cpu_ticks": 1,
                            "children": 0,
                            "fds": 5,
                            "threads": 1,
                            "ctx_switches": 1,
                            "net_rx_bytes": 0,
                            "net_tx_bytes": 0,
                        }
                    )
                    + "\n"
                )
        try:
            env = _base_env(
                tmpdir,
                requested=2000,
                complete=True,
                exit_state="SIGTERM/wait=143",
                samples=truncated_jsonl,
                log=log,
            )
            result = build_result(env)
            if result["status"] != "failed":
                raise AssertionError("truncated complete window was reported as ok")
            if "below 95%" not in (result["error"] or ""):
                raise AssertionError(f"duration floor did not fire: {result['error']}")
        except AssertionError as error:
            failures.append(f"truncated window: {error}")

        # 4. CPU percent uses the sampled span, not the requested duration. The
        #    window here covers 500 ms; 50 ticks at the platform clock is 0.5 s
        #    of CPU, so the result must be ~100% of one core, not ~50%.
        cpu_jsonl = os.path.join(tmpdir, "cpu.jsonl")
        with open(cpu_jsonl, "w", encoding="utf-8") as handle:
            for ts, ticks in ((0, 0), (500, 50)):
                handle.write(
                    json.dumps(
                        {
                            "ts_ms": ts,
                            "rss_kb": 1000,
                            "pss_kb": None,
                            "cpu_ticks": ticks,
                            "children": 0,
                            "fds": 5,
                            "threads": 1,
                            "ctx_switches": 1,
                            "net_rx_bytes": 0,
                            "net_tx_bytes": 0,
                        }
                    )
                    + "\n"
                )
        try:
            env = _base_env(
                tmpdir,
                requested=1000,
                complete=True,
                exit_state="SIGTERM/wait=143",
                samples=cpu_jsonl,
                log=log,
            )
            result = build_result(env)
            clk_tck = os.sysconf("SC_CLK_TCK")
            expected = round(50 / clk_tck / 0.5 * 100.0, 2)
            if result["summary"]["cpu_percent_one_core"] != expected:
                raise AssertionError(
                    "cpu percent did not use the actual sampled span: "
                    f"{result['summary']['cpu_percent_one_core']} != {expected}"
                )
        except AssertionError as error:
            failures.append(f"cpu span: {error}")

        # 5. The connected firmware wins over a --firmware label, and a
        #    mismatch fails the result instead of quietly relabelling it.
        connect_log = os.path.join(tmpdir, "connect.log")
        with open(connect_log, "w", encoding="utf-8") as handle:
            handle.write("perf:window-ready ts_ms=1000100\n")
            handle.write("perf:first-snapshot ts_ms=1000200\n")
            handle.write("perf:connect-ok address=tcp:127.0.0.1:45678 firmware=2.4.4\n")
        try:
            env = _base_env(
                tmpdir,
                requested=1000,
                complete=True,
                exit_state="SIGTERM/wait=143",
                samples=normal_jsonl,
                log=connect_log,
            )
            env["PERF_FIRMWARE_ARG"] = "2.5.3"
            result = build_result(env)
            if result["startup"]["firmware"] != "2.4.4":
                raise AssertionError(
                    "connected firmware did not win: "
                    f"{result['startup']['firmware']!r}"
                )
            if "does not match" not in (result["error"] or ""):
                raise AssertionError(
                    f"firmware mismatch was not reported: {result['error']}"
                )
        except AssertionError as error:
            failures.append(f"firmware preference: {error}")

    if failures:
        for failure in failures:
            sys.stderr.write(f"SUMMARIZE SELF-TEST FAILED: {failure}\n")
        return 1
    sys.stdout.write("SUMMARIZE SELF-TEST PASSED\n")
    return 0


def main(argv):
    if argv == ["--self-test"]:
        return self_test()
    if argv:
        sys.stderr.write("usage: summarize-run.py [--self-test]\n")
        return 2
    return run(argv)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
