#!/usr/bin/env python3
"""Deterministic TCP chaos proxy for the StompStation simulator.

Modes:
  pass       forward everything
  latency    delay each direction by --delay-ms
  loss       drop ~--loss-pct of reads (simulated packet loss)
  blackhole  accept then close both directions
  half-open  accept, read client bytes, never forward them

The proxy is test tooling only. It never touches a real pedal. It prints one
JSON line with per-direction byte counts when it exits (SIGTERM/SIGINT).
"""
from __future__ import annotations

import argparse
import json
import random
import signal
import socket
import sys
import threading
import time

STOP = threading.Event()
LOCK = threading.Lock()
STATS = {"client_to_target": 0, "target_to_client": 0}


def relay(
    source: socket.socket,
    sink: socket.socket,
    mode: str,
    delay: float,
    loss: float,
    direction: str,
) -> None:
    source.settimeout(0.2)
    try:
        while not STOP.is_set():
            try:
                data = source.recv(65536)
            except socket.timeout:
                continue
            if not data:
                break
            if mode in ("half-open", "blackhole"):
                continue
            if mode == "loss" and random.random() < loss:
                continue
            if mode == "latency" and delay:
                time.sleep(delay)
            sink.sendall(data)
            with LOCK:
                STATS[direction] += len(data)
    except OSError:
        pass
    finally:
        try:
            sink.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(
    client: socket.socket,
    target: tuple[str, int],
    mode: str,
    delay: float,
    loss: float,
) -> None:
    if mode == "blackhole":
        client.close()
        return
    try:
        upstream = socket.create_connection(target, timeout=5)
    except OSError:
        client.close()
        return
    left = threading.Thread(
        target=relay,
        args=(client, upstream, mode, delay, loss, "client_to_target"),
        daemon=True,
    )
    right = threading.Thread(
        target=relay,
        args=(upstream, client, mode, delay, loss, "target_to_client"),
        daemon=True,
    )
    left.start()
    right.start()
    left.join()
    right.join()
    client.close()
    upstream.close()


def serve(
    listen: tuple[str, int],
    target: tuple[str, int],
    mode: str,
    delay: float,
    loss: float,
) -> None:
    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(listen)
    server.listen(16)
    server.settimeout(0.2)
    print(
        f"chaos-proxy {listen[0]}:{listen[1]} -> {target[0]}:{target[1]} mode={mode}",
        file=sys.stderr,
        flush=True,
    )
    try:
        while not STOP.is_set():
            try:
                client, _ = server.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(
                target=handle,
                args=(client, target, mode, delay, loss),
                daemon=True,
            ).start()
    finally:
        server.close()
        with LOCK:
            print(
                json.dumps(
                    {
                        "listen": f"{listen[0]}:{listen[1]}",
                        "target": f"{target[0]}:{target[1]}",
                        "mode": mode,
                        **STATS,
                    }
                ),
                flush=True,
            )


def self_test() -> int:
    def pairs():
        client_in, relay_in = socket.socketpair()
        relay_out, client_out = socket.socketpair()
        for sock in (client_in, relay_in, relay_out, client_out):
            sock.settimeout(1.5)
        return client_in, relay_in, relay_out, client_out

    def run(mode: str, delay: float, loss: float, payload: bytes) -> tuple[bytes, float]:
        client_in, relay_in, relay_out, client_out = pairs()
        thread = threading.Thread(
            target=relay,
            args=(relay_in, relay_out, mode, delay, loss, "client_to_target"),
            daemon=True,
        )
        thread.start()
        started = time.monotonic()
        client_in.sendall(payload)
        try:
            data = client_out.recv(4096)
        except socket.timeout:
            data = b""
        elapsed = time.monotonic() - started
        client_in.close()
        relay_in.close()
        relay_out.close()
        client_out.close()
        thread.join(timeout=1)
        return data, elapsed

    data, _ = run("pass", 0.0, 0.0, b"chaos")
    assert data == b"chaos", "pass mode did not forward"
    data, elapsed = run("latency", 0.2, 0.0, b"slow")
    assert data == b"slow" and elapsed >= 0.1, "latency mode did not delay"
    for mode in ("loss", "half-open"):
        data, _ = run(mode, 0.0, 1.0, b"dropped")
        assert data == b"", f"{mode} forwarded data"

    left, right = socket.socketpair()
    right.settimeout(1.5)
    handle(left, ("127.0.0.1", 9), "blackhole", 0.0, 0.0)
    assert right.recv(4096) == b"", "blackhole did not close the client"
    right.close()

    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    import subprocess

    process = subprocess.Popen(
        [
            sys.executable,
            __file__,
            "--listen",
            f"127.0.0.1:{port}",
            "--target",
            "127.0.0.1:9",
            "--mode",
            "pass",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    time.sleep(0.5)
    process.send_signal(signal.SIGTERM)
    stdout, _ = process.communicate(timeout=5)
    assert process.returncode == 0, f"SIGTERM exited with {process.returncode}"
    summary = json.loads(stdout.strip().splitlines()[-1])
    assert summary["mode"] == "pass", "SIGTERM summary missing"

    print("CHAOS SELF-TEST PASSED")
    return 0


def main() -> int:
    def stop(_signum, _frame):
        STOP.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--listen", default="127.0.0.1:46000")
    parser.add_argument("--target", default="127.0.0.1:45678")
    parser.add_argument(
        "--mode",
        choices=["pass", "latency", "loss", "blackhole", "half-open"],
        default="pass",
    )
    parser.add_argument("--delay-ms", type=float, default=100.0)
    parser.add_argument("--loss-pct", type=float, default=5.0)
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    listen = tuple(args.listen.rsplit(":", 1))
    target = tuple(args.target.rsplit(":", 1))
    serve(
        (listen[0], int(listen[1])),
        (target[0], int(target[1])),
        args.mode,
        args.delay_ms / 1000.0,
        args.loss_pct / 100.0,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
