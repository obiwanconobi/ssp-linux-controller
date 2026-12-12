#!/usr/bin/env python3
"""Read-only reconnect stability check for the desktop app and simulator.

Launches the release desktop binary pointed at a loopback chaos proxy, then
drops and restores the proxy link repeatedly. No device writes are issued.
Records reconnect latency, file descriptors, threads, and RSS from
`sample-proc.py`.
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "scripts/perf/results"


def port_open(port: int) -> bool:
    try:
        socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
        return True
    except OSError:
        return False


def established(port: int) -> int:
    result = subprocess.run(
        ["ss", "-Htn", "state", "established", f"( sport = :{port} )"],
        capture_output=True,
        text=True,
    )
    return len([line for line in result.stdout.splitlines() if line.strip()])


def wait_for(predicate, timeout: float, interval: float = 0.02) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cycles", type=int, default=10)
    parser.add_argument("--outage-ms", type=int, default=1000)
    parser.add_argument("--settle-ms", type=int, default=3000)
    parser.add_argument("--reconnect-bound-ms", type=int, default=30000)
    parser.add_argument("--sim-port", type=int, default=45690)
    parser.add_argument("--proxy-port", type=int, default=46090)
    parser.add_argument(
        "--result", default=str(RESULTS / "chaos-reconnect.json")
    )
    parser.add_argument(
        "--app-log", default=str(RESULTS / "chaos-reconnect-app.log")
    )
    parser.add_argument(
        "--samples", default=str(RESULTS / "chaos-reconnect-samples.jsonl")
    )
    args = parser.parse_args()

    app_binary = Path(
        os.environ.get(
            "STOMPSTATION_BIN", ROOT / "target/release/stompstation-desktop"
        )
    )
    sim_binary = ROOT / "target/release/stomp-sim"
    for binary in (app_binary, sim_binary):
        if not binary.exists():
            raise SystemExit(f"missing release binary {binary}; build with cargo build --release")

    RESULTS.mkdir(parents=True, exist_ok=True)
    log_path = Path(args.app_log)
    log = log_path.open("w")
    sim = proxy = app = sampler = None

    def start_proxy():
        proc = subprocess.Popen(
            [
                sys.executable,
                str(ROOT / "scripts/perf/chaos-proxy.py"),
                "--listen",
                f"127.0.0.1:{args.proxy_port}",
                "--target",
                f"127.0.0.1:{args.sim_port}",
                "--mode",
                "pass",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if not wait_for(lambda: port_open(args.proxy_port), 5):
            proc.kill()
            raise SystemExit("proxy did not listen")
        return proc

    try:
        if port_open(args.sim_port):
            raise SystemExit(
                f"port {args.sim_port} is already in use; stop the other simulator first"
            )
        sim = subprocess.Popen(
            [str(sim_binary), "--port", str(args.sim_port)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if not wait_for(lambda: port_open(args.sim_port), 5):
            raise SystemExit("simulator did not listen")
        proxy = start_proxy()
        env = dict(os.environ)
        env["STOMPSTATION_CONNECT"] = f"tcp:127.0.0.1:{args.proxy_port}"
        env["STOMPSTATION_PERF_LOG"] = "1"
        app = subprocess.Popen(
            [str(app_binary)],
            stdout=log,
            stderr=log,
            env=env,
        )
        deadline = time.monotonic() + 60
        ready = False
        while time.monotonic() < deadline:
            if app.poll() is not None:
                raise SystemExit(f"app exited early with {app.returncode}")
            if "perf:first-snapshot" in log_path.read_text(errors="replace"):
                ready = True
                break
            time.sleep(0.05)
        if not ready:
            raise SystemExit("app never reported first-snapshot")

        sampler = subprocess.Popen(
            [
                sys.executable,
                str(ROOT / "scripts/perf/sample-proc.py"),
                "--pid",
                str(app.pid),
                "--duration-ms",
                str(args.cycles * (args.outage_ms + args.settle_ms + 5000) + 10000),
                "--interval-ms",
                "500",
                "--out",
                args.samples,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        results = []
        for cycle in range(args.cycles):
            proxy.send_signal(signal.SIGTERM)
            proxy.wait(timeout=5)
            proxy = None
            gone = wait_for(lambda: established(args.proxy_port) == 0, 5)
            time.sleep(args.outage_ms / 1000.0)
            restored_at = time.monotonic()
            proxy = start_proxy()
            reconnected = wait_for(
                lambda: established(args.proxy_port) > 0,
                args.reconnect_bound_ms / 1000.0,
            )
            elapsed_ms = int((time.monotonic() - restored_at) * 1000)
            results.append(
                {
                    "cycle": cycle + 1,
                    "socket_closed": gone,
                    "reconnected": reconnected,
                    "reconnect_ms": elapsed_ms if reconnected else None,
                }
            )
            if reconnected:
                time.sleep(args.settle_ms / 1000.0)
            else:
                break
    finally:
        for proc in (sampler, app, proxy, sim):
            if proc is not None and proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
        for proc in (sampler, app, proxy, sim):
            if proc is not None:
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        log.close()

    samples = []
    sample_file = Path(args.samples)
    if sample_file.exists():
        samples = [
            json.loads(line)
            for line in sample_file.read_text().splitlines()
            if line.strip()
        ]
    connected = [row for row in results if row["reconnected"]]
    latencies = [row["reconnect_ms"] for row in connected if row["reconnect_ms"] is not None]
    summary = {
        "cycles_requested": args.cycles,
        "cycles_completed": len(results),
        "reconnected": len(connected),
        "all_within_bound": len(connected) == len(results) == args.cycles,
        "reconnect_ms_min": min(latencies) if latencies else None,
        "reconnect_ms_max": max(latencies) if latencies else None,
        "reconnect_ms_median": sorted(latencies)[len(latencies) // 2] if latencies else None,
        "samples": len(samples),
        "fd_max": max((row["fds"] for row in samples), default=None),
        "thread_max": max((row["threads"] for row in samples), default=None),
        "rss_kb_max": max((row["rss_kb"] for row in samples), default=None),
        "rss_kb_min": min((row["rss_kb"] for row in samples), default=None),
        "result": "PASS" if results and len(connected) == args.cycles else "FAIL",
    }
    Path(args.result).write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))
    return 0 if summary["result"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
