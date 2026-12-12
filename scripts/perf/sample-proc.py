#!/usr/bin/env python3
"""Sample a Linux process tree and emit one JSON object per line.

The sampler follows the pid and every descendant (walking ``/proc`` for
``PPid``), so an app launched through a shell or ``xvfb-run`` is measured as a
whole.  It is deliberately stdlib-only: the performance harness must run on a
plain developer machine and in CI without extra packages.

Record schema (exactly these keys, in this order)::

    {"ts_ms":0,"rss_kb":0,"pss_kb":null,"cpu_ticks":0,"children":0,
     "fds":0,"threads":0,"ctx_switches":0,"net_rx_bytes":0,"net_tx_bytes":0}

- ``ts_ms``: milliseconds since sampling started.
- ``rss_kb``: resident set size of the tree, in KiB.
- ``pss_kb``: proportional set size of the tree, in KiB, or null when no
  ``smaps_rollup`` is readable (for example on hardened kernels).
- ``cpu_ticks``: utime + stime of the tree in clock ticks (``sysconf(_SC_CLK_TCK)``).
- ``children``: number of descendants, excluding the root pid.
- ``fds``: open file descriptors of the tree.
- ``threads``: threads of the tree.
- ``ctx_switches``: voluntary + involuntary context switches of the tree.
- ``net_rx_bytes`` / ``net_tx_bytes``: cumulative TCP bytes for sockets owned by
  the tree, from ``ss -tinp``. Both are null when ``ss`` is unavailable.

Usage::

    sample-proc.py --pid 1234 --duration-ms 60000 --interval-ms 1000 --out run.jsonl
    sample-proc.py --self-test

Exit codes: ``0`` completed the requested window, ``1`` the root pid was never
found or no sample could be written, ``3`` the root pid (or tree) disappeared
before the requested window finished. Exit code ``3`` is deliberate: a partial
sample set is not a successful measurement and the runner must not report it
as ``ok``.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from collections import defaultdict

SCHEMA_KEYS = [
    "ts_ms",
    "rss_kb",
    "pss_kb",
    "cpu_ticks",
    "children",
    "fds",
    "threads",
    "ctx_switches",
    "net_rx_bytes",
    "net_tx_bytes",
]

PAGE_SIZE = os.sysconf("SC_PAGE_SIZE")
CLK_TCK = os.sysconf("SC_CLK_TCK")

STAT_FIELDS_AFTER_COMM = 50  # fields 3..52 after the comm field
_SS_PID = re.compile(r"pid=(\d+)")
_SS_RX = re.compile(r"bytes_received:(\d+)")
_SS_TX = re.compile(r"bytes_sent:(\d+)")


def _read_bytes(path: str) -> bytes | None:
    try:
        with open(path, "rb") as handle:
            return handle.read()
    except OSError:
        return None


def read_stat(pid: int) -> dict | None:
    """Parse the fields we need from ``/proc/<pid>/stat``.

    ``comm`` is wrapped in parentheses and may itself contain spaces and
    parentheses, so split after the final ``)`` instead of using ``split()``.
    """
    raw = _read_bytes(f"/proc/{pid}/stat")
    if raw is None:
        return None
    close = raw.rfind(b")")
    if close < 0:
        return None
    fields = raw[close + 2 :].split()
    if len(fields) < STAT_FIELDS_AFTER_COMM:
        return None
    try:
        return {
            "state": fields[0].decode("ascii", "replace"),
            "ppid": int(fields[1]),
            "utime": int(fields[11]),
            "stime": int(fields[12]),
            "threads": int(fields[17]),
            "rss_pages": int(fields[21]),
        }
    except (IndexError, ValueError):
        return None


def process_table() -> dict[int, dict]:
    table: dict[int, dict] = {}
    try:
        entries = os.scandir("/proc")
    except OSError:
        return table
    with entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            pid = int(entry.name)
            stat = read_stat(pid)
            if stat is not None:
                table[pid] = stat
    return table


def process_tree(root: int, table: dict[int, dict]) -> list[int]:
    children: dict[int, list[int]] = defaultdict(list)
    for pid, stat in table.items():
        children[stat["ppid"]].append(pid)
    seen: set[int] = set()
    stack = [root]
    ordered: list[int] = []
    while stack:
        pid = stack.pop()
        if pid in seen:
            continue
        seen.add(pid)
        ordered.append(pid)
        stack.extend(children.get(pid, ()))
    return ordered


def read_pss_kb(pid: int) -> int | None:
    raw = _read_bytes(f"/proc/{pid}/smaps_rollup")
    if raw is None:
        return None
    for line in raw.splitlines():
        if line.startswith(b"Pss:"):
            parts = line.split()
            if len(parts) >= 2:
                try:
                    return int(parts[1])
                except ValueError:
                    return None
    return None


def count_fds(pid: int) -> int:
    try:
        return len(os.listdir(f"/proc/{pid}/fd"))
    except OSError:
        return 0


def read_ctx_switches(pid: int) -> int:
    raw = _read_bytes(f"/proc/{pid}/status")
    if raw is None:
        return 0
    total = 0
    for line in raw.splitlines():
        if line.startswith((b"voluntary_ctxt_switches:", b"nonvoluntary_ctxt_switches:")):
            parts = line.split()
            if len(parts) >= 2:
                try:
                    total += int(parts[1])
                except ValueError:
                    pass
    return total


def sample_network(pids: set[int], ss_path: str | None) -> tuple[int | None, int | None]:
    """Sum TCP bytes for sockets owned by any pid in ``pids``.

    ``ss -tinp`` prints one socket header line followed by indented TCP-info
    continuation lines that carry ``bytes_sent`` / ``bytes_received``. Process
    owners appear on the header. Returns ``(None, None)`` when ``ss`` is absent
    or fails, so the caller can distinguish "no network data" from zero bytes.
    """
    if ss_path is None:
        return (None, None)
    try:
        completed = subprocess.run(
            [ss_path, "-tinp"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return (None, None)
    if completed.returncode != 0:
        return (None, None)

    rx_total = 0
    tx_total = 0
    socket_pids: set[int] = set()
    rx = 0
    tx = 0

    def commit() -> None:
        nonlocal rx_total, tx_total
        if socket_pids & pids:
            rx_total += rx
            tx_total += tx

    first = True
    for line in completed.stdout.splitlines():
        if first:
            first = False
            continue
        if line[:1].isspace():
            rx += sum(int(value) for value in _SS_RX.findall(line))
            tx += sum(int(value) for value in _SS_TX.findall(line))
            continue
        commit()
        socket_pids = {int(pid) for pid in _SS_PID.findall(line)}
        rx = 0
        tx = 0
    commit()
    return (rx_total, tx_total)


def sample(root: int, ss_path: str | None, started: float) -> dict | None:
    table = process_table()
    # A crashed app is usually a zombie until its parent reaps it. Treat it as
    # gone so a truncated window is never reported as a complete measurement.
    if root not in table or table[root]["state"] == "Z":
        return None
    pids = process_tree(root, table)
    rss_kb = 0
    pss_kb: int | None = None
    cpu_ticks = 0
    threads = 0
    fds = 0
    ctx_switches = 0
    for pid in pids:
        stat = table[pid]
        rss_kb += stat["rss_pages"] * PAGE_SIZE // 1024
        cpu_ticks += stat["utime"] + stat["stime"]
        threads += stat["threads"]
        fds += count_fds(pid)
        ctx_switches += read_ctx_switches(pid)
        pss = read_pss_kb(pid)
        if pss is not None:
            pss_kb = (pss_kb or 0) + pss
    net_rx, net_tx = sample_network(set(pids), ss_path)
    return {
        "ts_ms": int((time.monotonic() - started) * 1000),
        "rss_kb": rss_kb,
        "pss_kb": pss_kb,
        "cpu_ticks": cpu_ticks,
        "children": max(0, len(pids) - 1),
        "fds": fds,
        "threads": threads,
        "ctx_switches": ctx_switches,
        "net_rx_bytes": net_rx,
        "net_tx_bytes": net_tx,
    }


def collect(
    pid: int,
    duration_ms: int,
    interval_ms: int,
    out_path: str,
    ss_path: str | None,
) -> tuple[list[dict], bool]:
    """Sample until the deadline or the root disappears.

    Returns ``(records, complete)``. ``complete`` is false when the process
    tree vanished before the requested window finished, even if some records
    were already written.
    """
    started = time.monotonic()
    deadline = started + duration_ms / 1000.0
    records: list[dict] = []
    complete = True
    with open(out_path, "w", encoding="utf-8") as handle:
        while True:
            now = time.monotonic()
            record = sample(pid, ss_path, started)
            if record is None:
                complete = False
                break
            records.append(record)
            handle.write(json.dumps(record, separators=(",", ":")) + "\n")
            handle.flush()
            if now >= deadline:
                break
            sleep_for = min(interval_ms / 1000.0, deadline - now)
            if sleep_for > 0:
                time.sleep(sleep_for)
    return records, complete


def _validate_records(records: list[dict], expected_children: str) -> None:
    if not records:
        raise AssertionError("no samples were recorded")
    last_ts = -1
    for record in records:
        if list(record.keys()) != SCHEMA_KEYS:
            raise AssertionError(f"unexpected schema keys: {list(record.keys())}")
        if record["ts_ms"] < last_ts:
            raise AssertionError("ts_ms moved backwards")
        last_ts = record["ts_ms"]
        if record["rss_kb"] <= 0:
            raise AssertionError(f"rss_kb was not positive: {record['rss_kb']}")
        if record["threads"] < 1:
            raise AssertionError(f"threads was {record['threads']}")
        for field in ("net_rx_bytes", "net_tx_bytes"):
            if record[field] is not None and not isinstance(record[field], int):
                raise AssertionError(f"{field} is neither int nor null")
    if expected_children == "none":
        if any(record["children"] != 0 for record in records):
            raise AssertionError("direct child unexpectedly reported descendants")
    else:
        if max(record["children"] for record in records) < 1:
            raise AssertionError("wrapper shell child was not included in the tree")


def self_test() -> int:
    ss_path = shutil.which("ss")
    python = sys.executable or "python3"
    failures: list[str] = []
    tmpdir = tempfile.mkdtemp(prefix="sample-proc-selftest-")
    direct_out = os.path.join(tmpdir, "direct.jsonl")
    wrapper_out = os.path.join(tmpdir, "wrapper.jsonl")

    direct = subprocess.Popen([python, "-c", "import time; time.sleep(0.3)"])
    try:
        direct_records, direct_complete = collect(direct.pid, 250, 50, direct_out, ss_path)
        _validate_records(direct_records, "none")
        if not direct_complete:
            raise AssertionError("direct child did not complete its sampling window")
    except AssertionError as error:
        failures.append(f"direct child: {error}")
    finally:
        direct.wait(timeout=5)

    # The trailing `:` keeps the shell alive as the parent; a bare `sh -c cmd`
    # may exec the command in place on dash, leaving no child to observe.
    wrapper = subprocess.Popen(
        ["/bin/sh", "-c", f'{shlex.quote(python)} -c "import time; time.sleep(0.3)"; :']
    )
    try:
        wrapper_records, wrapper_complete = collect(wrapper.pid, 250, 50, wrapper_out, ss_path)
        _validate_records(wrapper_records, "some")
        if not wrapper_complete:
            raise AssertionError("wrapper shell did not complete its sampling window")
    except AssertionError as error:
        failures.append(f"wrapper shell: {error}")
    finally:
        wrapper.wait(timeout=5)

    # A process that exits inside the requested window must be reported as
    # incomplete, even though it produced records.
    early_out = os.path.join(tmpdir, "early.jsonl")
    early = subprocess.Popen([python, "-c", "import time; time.sleep(0.1)"])
    try:
        early_records, early_complete = collect(early.pid, 600, 50, early_out, ss_path)
        if early_complete:
            raise AssertionError("early exit was reported as a complete window")
        if not early_records:
            raise AssertionError("early exit produced no records to mark incomplete")
    except AssertionError as error:
        failures.append(f"early exit: {error}")
    finally:
        early.wait(timeout=5)

    for path in (direct_out, wrapper_out, early_out):
        try:
            os.unlink(path)
        except OSError:
            pass
    try:
        os.rmdir(tmpdir)
    except OSError:
        pass

    if failures:
        for failure in failures:
            sys.stderr.write(f"SELF-TEST FAILED: {failure}\n")
        return 1
    network = "ss" if ss_path else "ss unavailable (network fields null)"
    sys.stdout.write(f"SELF-TEST PASSED ({network})\n")
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Sample a Linux process tree to JSONL")
    parser.add_argument("--pid", type=int, help="root pid to sample")
    parser.add_argument("--duration-ms", type=int, default=10_000)
    parser.add_argument("--interval-ms", type=int, default=1_000)
    parser.add_argument("--out", help="JSONL output path")
    parser.add_argument("--self-test", action="store_true", help="run the built-in self-test")
    args = parser.parse_args(argv)
    if not args.self_test:
        if args.pid is None:
            parser.error("--pid is required unless --self-test is used")
        if not args.out:
            parser.error("--out is required unless --self-test is used")
        if args.duration_ms <= 0:
            parser.error("--duration-ms must be positive")
        if args.interval_ms <= 0:
            parser.error("--interval-ms must be positive")
    return args


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.self_test:
        return self_test()
    ss_path = shutil.which("ss")
    records, complete = collect(args.pid, args.duration_ms, args.interval_ms, args.out, ss_path)
    if not records:
        sys.stderr.write(f"sample-proc: pid {args.pid} was not found; no samples written\n")
        return 1
    sys.stderr.write(
        f"sample-proc: wrote {len(records)} samples to {args.out} "
        f"(interval {args.interval_ms} ms, ss {'available' if ss_path else 'unavailable'})\n"
    )
    if not complete:
        last_ts = records[-1]["ts_ms"]
        sys.stderr.write(
            f"sample-proc: pid {args.pid} disappeared before the requested "
            f"{args.duration_ms} ms; {len(records)} partial samples written "
            f"(last at {last_ts} ms)\n"
        )
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
