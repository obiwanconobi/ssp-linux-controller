#!/usr/bin/env python3
"""Record external HTTP(S) request metadata and byte counts.

The performance harness launches the desktop app with ``HTTP_PROXY`` /
``HTTPS_PROXY`` pointing at this script. The proxy forwards plain HTTP requests
and tunnels HTTPS with ``CONNECT``, writing one JSON object per completed
request to a JSONL file:

    {"ts": "...", "scheme": "https", "method": "CONNECT", "host": "...",
     "port": 443, "path": "host:443", "status": 200,
     "request_bytes": 123, "response_bytes": 456, "duration_ms": 7,
     "error": null}

Plain HTTP is parsed so the method, path, status and both byte counts are
recorded. HTTPS is opaque: only the authority, the CONNECT status and the raw
tunnel byte counts are recorded. TLS bodies are never decrypted, so request or
response *content* is out of scope by design.

Nothing about the application response is rewritten. Hop-by-hop connection
headers are replaced with ``Connection: close`` so each connection carries one
request and the response body has an unambiguous end; the status line, body and
application headers are forwarded byte for byte. ``request_bytes`` counts the
bytes forwarded upstream (including headers) and ``response_bytes`` the bytes
returned to the client. For a CONNECT tunnel both counts cover the raw TLS
tunnel, and ``duration_ms`` is the connection lifetime, not time-to-last-byte.

Usage:
    python3 scripts/perf/recording-proxy.py --listen 127.0.0.1:46100 \
        --record run.jsonl
    python3 scripts/perf/recording-proxy.py --summarize run.jsonl \
        [--summary-json summary.json] [--scenario update] \
        [--expected-host api.github.com]
    python3 scripts/perf/recording-proxy.py --self-test

The proxy is best effort for WebKit traffic: the WebView only appears here
when WebKitGTK honours the proxy environment. Rust-side requests (TONE3000)
follow the proxy settings directly. When no request is recorded, the harness
reports zero rather than claiming byte attribution.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import socket
import socketserver
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MAX_HEADER_BYTES = 64 * 1024
MAX_CHUNK_LINE = 8 * 1024
BUFFER_SIZE = 64 * 1024
SOCKET_TIMEOUT_S = 30.0
TUNNEL_TIMEOUT_S = 30.0


def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


class ProtocolError(Exception):
    """A peer sent something the proxy cannot frame."""


class Recorder:
    """Append-only JSONL writer; one lock covers all handler threads."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.lock = threading.Lock()
        self.count = 0
        parent = os.path.dirname(os.path.abspath(path))
        os.makedirs(parent, exist_ok=True)

    def write(self, record: dict) -> None:
        line = json.dumps(record, separators=(",", ":"), ensure_ascii=False)
        with self.lock:
            with open(self.path, "a", encoding="utf-8") as handle:
                handle.write(line + "\n")
                handle.flush()
            self.count += 1


class BufferedReader:
    """Minimal buffered reader over a socket, preserving exact bytes."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self.buffer = bytearray()

    def _fill(self) -> bool:
        data = self.sock.recv(BUFFER_SIZE)
        if not data:
            return False
        self.buffer.extend(data)
        return True

    def read_until(self, delimiter: bytes, limit: int = MAX_HEADER_BYTES) -> bytes | None:
        while True:
            index = self.buffer.find(delimiter)
            if index >= 0:
                end = index + len(delimiter)
                chunk = bytes(self.buffer[:end])
                del self.buffer[:end]
                return chunk
            if len(self.buffer) > limit:
                raise ProtocolError(f"header exceeded {limit} bytes without {delimiter!r}")
            if not self._fill():
                if not self.buffer:
                    return None
                raise ProtocolError("connection closed in the middle of a header")

    def read_exact(self, size: int) -> bytes:
        while len(self.buffer) < size:
            if not self._fill():
                raise ProtocolError(f"connection closed with {size - len(self.buffer)} bytes outstanding")
        chunk = bytes(self.buffer[:size])
        del self.buffer[:size]
        return chunk

    def read_some(self) -> bytes:
        """Return buffered bytes first, then whatever the socket yields (b"" EOF)."""
        if self.buffer:
            chunk = bytes(self.buffer)
            self.buffer.clear()
            return chunk
        return self.sock.recv(BUFFER_SIZE)


def parse_header_block(block: bytes) -> tuple[str, list[tuple[str, str]]]:
    head = block[:-4] if block.endswith(b"\r\n\r\n") else block
    lines = head.split(b"\r\n")
    try:
        first_line = lines[0].decode("iso-8859-1")
    except UnicodeDecodeError as error:  # pragma: no cover - latin-1 cannot fail
        raise ProtocolError(f"undecodable request line: {error}") from error
    pairs: list[tuple[str, str]] = []
    for raw in lines[1:]:
        if not raw:
            continue
        name, separator, value = raw.partition(b":")
        if not separator:
            raise ProtocolError("malformed header line")
        pairs.append((name.decode("iso-8859-1"), value.strip().decode("iso-8859-1")))
    return first_line, pairs


def header_values(pairs: list[tuple[str, str]], name: str) -> list[str]:
    wanted = name.lower()
    return [value for key, value in pairs if key.lower() == wanted]


def last_header(pairs: list[tuple[str, str]], name: str) -> str | None:
    values = header_values(pairs, name)
    return values[-1] if values else None


def request_body_mode(pairs: list[tuple[str, str]]) -> tuple[str, int]:
    transfer_encoding = ",".join(header_values(pairs, "transfer-encoding")).lower()
    if "chunked" in transfer_encoding:
        return "chunked", 0
    content_length = last_header(pairs, "content-length")
    if content_length is not None:
        try:
            length = int(content_length)
        except ValueError as error:
            raise ProtocolError(f"invalid Content-Length: {content_length!r}") from error
        if length < 0:
            raise ProtocolError("negative Content-Length")
        return ("length", length) if length else ("none", 0)
    return "none", 0


def response_status(block: bytes) -> int:
    first_line, _ = parse_header_block(block)
    parts = first_line.split(" ", 2)
    if len(parts) < 2 or not parts[0].startswith("HTTP/"):
        raise ProtocolError(f"malformed status line: {first_line!r}")
    try:
        return int(parts[1])
    except ValueError as error:
        raise ProtocolError(f"malformed status code: {parts[1]!r}") from error


def parse_authority(authority: str, default_port: int) -> tuple[str, int]:
    authority = authority.strip()
    if authority.startswith("["):
        end = authority.find("]")
        if end < 0:
            raise ProtocolError(f"malformed IPv6 authority: {authority!r}")
        host = authority[1:end]
        remainder = authority[end + 1 :]
        port_text = remainder[1:] if remainder.startswith(":") else ""
    elif authority.count(":") == 1:
        host, _, port_text = authority.partition(":")
    else:
        return authority, default_port
    if not port_text:
        return host, default_port
    try:
        port = int(port_text)
    except ValueError as error:
        raise ProtocolError(f"invalid port in authority {authority!r}") from error
    if not 0 < port <= 65535:
        raise ProtocolError(f"port out of range in authority {authority!r}")
    return host, port


def response_body_mode(status: int, method: str, pairs: list[tuple[str, str]]) -> tuple[str, int]:
    if method.upper() == "HEAD" or status in (204, 304):
        return "none", 0
    if status == 101:
        return "tunnel", 0
    if 100 <= status < 200:
        return "none", 0
    transfer_encoding = ",".join(header_values(pairs, "transfer-encoding")).lower()
    if "chunked" in transfer_encoding:
        return "chunked", 0
    content_length = last_header(pairs, "content-length")
    if content_length is not None:
        try:
            length = int(content_length)
        except ValueError as error:
            raise ProtocolError(f"invalid response Content-Length: {content_length!r}") from error
        if length < 0:
            raise ProtocolError("negative response Content-Length")
        return ("length", length) if length else ("none", 0)
    return "eof", 0


def pump_chunked(reader: BufferedReader, send, add_bytes) -> None:
    """Forward a chunked stream byte for byte, including trailers."""
    while True:
        line = reader.read_until(b"\r\n", limit=MAX_CHUNK_LINE)
        if line is None:
            raise ProtocolError("connection closed before a chunk size")
        send(line)
        add_bytes(len(line))
        size_text = line[:-2].split(b";", 1)[0].strip()
        try:
            size = int(size_text, 16)
        except ValueError as error:
            raise ProtocolError(f"invalid chunk size: {size_text!r}") from error
        if size == 0:
            while True:
                trailer = reader.read_until(b"\r\n", limit=MAX_CHUNK_LINE)
                if trailer is None:
                    raise ProtocolError("connection closed in chunk trailers")
                send(trailer)
                add_bytes(len(trailer))
                if trailer == b"\r\n":
                    return
        data = reader.read_exact(size)
        send(data)
        add_bytes(size)
        terminator = reader.read_exact(2)
        send(terminator)
        add_bytes(2)


def relay_until_eof(reader: BufferedReader, send, add_bytes) -> None:
    while True:
        data = reader.read_some()
        if not data:
            return
        send(data)
        add_bytes(len(data))


class ProxyServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address: tuple[str, int], recorder: Recorder) -> None:
        super().__init__(address, ProxyHandler)
        self.recorder = recorder


class ProxyHandler(socketserver.BaseRequestHandler):
    server: ProxyServer

    def handle(self) -> None:
        client = self.request
        client.settimeout(SOCKET_TIMEOUT_S)
        reader = BufferedReader(client)
        started = time.monotonic()
        record = {
            "ts": utc_now(),
            "scheme": "http",
            "method": None,
            "host": None,
            "port": None,
            "path": None,
            "status": None,
            "request_bytes": 0,
            "response_bytes": 0,
            "duration_ms": 0,
            "error": None,
        }
        try:
            block = reader.read_until(b"\r\n\r\n")
            if block is None:
                return
            first_line, pairs = parse_header_block(block)
            parts = first_line.split(" ")
            if len(parts) < 3:
                raise ProtocolError(f"malformed request line: {first_line!r}")
            method, target, version = parts[0], parts[1], parts[2]
            record["method"] = method.upper()
            if method.upper() == "CONNECT":
                self._handle_connect(client, target, record)
            else:
                self._handle_http(client, reader, method, target, version, pairs, record)
        except ProtocolError as error:
            record["error"] = str(error)
            self._try_send_error(client, 400, "Bad Request", record)
        except OSError as error:
            record["error"] = error.strerror or str(error)
        finally:
            record["duration_ms"] = round((time.monotonic() - started) * 1000, 3)
            if record["method"]:
                if record["error"] is None and record["status"] is None:
                    record["error"] = "connection closed before a response"
                self.server.recorder.write(record)

    def _try_send_error(self, client: socket.socket, status: int, reason: str, record: dict) -> None:
        if record["status"] is not None:
            return
        body = f"{reason}\n".encode("ascii")
        response = (
            f"HTTP/1.1 {status} {reason}\r\n"
            "Content-Type: text/plain\r\n"
            f"Content-Length: {len(body)}\r\n"
            "Connection: close\r\n"
            "\r\n"
        ).encode("ascii") + body
        try:
            client.sendall(response)
            record["status"] = status
            record["response_bytes"] += len(response)
            if record["error"] is None:
                record["error"] = reason
        except OSError:
            pass

    def _handle_http(
        self,
        client: socket.socket,
        reader: BufferedReader,
        method: str,
        target: str,
        version: str,
        pairs: list[tuple[str, str]],
        record: dict,
    ) -> None:
        if target.startswith(("http://", "https://")):
            parts = urlsplit(target)
            scheme = parts.scheme.lower()
            if scheme != "http":
                raise ProtocolError(f"unsupported proxy scheme {scheme!r}; HTTPS uses CONNECT")
            if not parts.hostname:
                raise ProtocolError("absolute request URI has no host")
            host = parts.hostname
            port = parts.port or 80
            path = parts.path or "/"
            if parts.query:
                path += "?" + parts.query
        else:
            host_header = last_header(pairs, "host")
            if not host_header:
                raise ProtocolError("origin-form request without a Host header")
            host, port = parse_authority(host_header, 80)
            path = target

        record["scheme"] = "http"
        record["host"] = host
        record["port"] = port
        record["path"] = path

        forwarded: list[bytes] = [f"{method} {path} {version}".encode("iso-8859-1")]
        has_host = False
        for name, value in pairs:
            lowered = name.lower()
            if lowered == "host":
                has_host = True
            elif lowered in {
                "connection",
                "keep-alive",
                "proxy-connection",
                "proxy-authorization",
                "te",
                "upgrade",
            }:
                continue
            forwarded.append(f"{name}: {value}".encode("iso-8859-1"))
        if not has_host:
            default_port = "" if port == 80 else f":{port}"
            forwarded.append(f"Host: {host}{default_port}".encode("iso-8859-1"))
        forwarded.append(b"Connection: close")
        head = b"\r\n".join(forwarded) + b"\r\n\r\n"

        body_mode, body_length = request_body_mode(pairs)

        def add_request_bytes(size: int) -> None:
            record["request_bytes"] += size

        def add_response_bytes(size: int) -> None:
            record["response_bytes"] += size

        upstream: socket.socket | None = None
        try:
            upstream = socket.create_connection((host, port), timeout=SOCKET_TIMEOUT_S)
            upstream.settimeout(SOCKET_TIMEOUT_S)
            upstream.sendall(head)
            record["request_bytes"] += len(head)
            if body_mode == "length":
                data = reader.read_exact(body_length)
                upstream.sendall(data)
                record["request_bytes"] += len(data)
            elif body_mode == "chunked":
                pump_chunked(reader, upstream.sendall, add_request_bytes)

            upstream_reader = BufferedReader(upstream)
            while True:
                response_block = upstream_reader.read_until(b"\r\n\r\n")
                if response_block is None:
                    raise ProtocolError("origin closed before sending a response")
                status = response_status(response_block)
                client.sendall(response_block)
                record["response_bytes"] += len(response_block)
                record["status"] = status
                if 100 <= status < 200 and status != 101:
                    continue
                break

            mode, length = response_body_mode(
                status, method, parse_header_block(response_block)[1]
            )
            if mode == "length":
                data = upstream_reader.read_exact(length)
                client.sendall(data)
                record["response_bytes"] += len(data)
            elif mode == "chunked":
                pump_chunked(upstream_reader, client.sendall, add_response_bytes)
            elif mode == "eof":
                relay_until_eof(upstream_reader, client.sendall, add_response_bytes)
            elif mode == "tunnel":
                self._relay_tunnel(client, upstream, record)
        except OSError as error:
            record["error"] = error.strerror or str(error)
            self._try_send_error(client, 502, "Bad Gateway", record)
        finally:
            if upstream is not None:
                try:
                    upstream.close()
                except OSError:
                    pass

    def _handle_connect(self, client: socket.socket, authority: str, record: dict) -> None:
        host, port = parse_authority(authority, 443)
        record["scheme"] = "https"
        record["host"] = host
        record["port"] = port
        record["path"] = authority

        upstream: socket.socket | None = None
        try:
            upstream = socket.create_connection((host, port), timeout=SOCKET_TIMEOUT_S)
            upstream.settimeout(TUNNEL_TIMEOUT_S)
            client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            record["status"] = 200
            self._relay_tunnel(client, upstream, record)
        except OSError as error:
            record["error"] = error.strerror or str(error)
            self._try_send_error(client, 502, "Bad Gateway", record)
        finally:
            if upstream is not None:
                try:
                    upstream.close()
                except OSError:
                    pass

    def _relay_tunnel(self, client: socket.socket, upstream: socket.socket, record: dict) -> None:
        counters = {"request": 0, "response": 0}
        lock = threading.Lock()

        def relay(source: socket.socket, sink: socket.socket, key: str) -> None:
            try:
                while True:
                    data = source.recv(BUFFER_SIZE)
                    if not data:
                        break
                    with lock:
                        counters[key] += len(data)
                    sink.sendall(data)
            except OSError:
                pass
            finally:
                try:
                    sink.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

        to_origin = threading.Thread(
            target=relay, args=(client, upstream, "request"), daemon=True
        )
        to_client = threading.Thread(
            target=relay, args=(upstream, client, "response"), daemon=True
        )
        to_origin.start()
        to_client.start()
        to_origin.join()
        to_client.join()
        record["request_bytes"] += counters["request"]
        record["response_bytes"] += counters["response"]


def load_records(path: str) -> tuple[list[dict], list[str]]:
    records: list[dict] = []
    errors: list[str] = []
    try:
        with open(path, encoding="utf-8") as handle:
            for number, line in enumerate(handle, start=1):
                line = line.strip()
                if not line:
                    continue
                try:
                    records.append(json.loads(line))
                except json.JSONDecodeError as error:
                    errors.append(f"line {number}: {error}")
    except OSError as error:
        errors.append(str(error))
    return records, errors


def summarize(
    records: list[dict],
    scenario: str | None = None,
    record_path: str | None = None,
    expected_hosts: list[str] | None = None,
) -> dict:
    hosts: dict[str, dict[str, int]] = {}
    methods: dict[str, int] = {}
    statuses: dict[str, int] = {}
    request_bytes = 0
    response_bytes = 0
    error_count = 0
    for record in records:
        request_bytes += int(record.get("request_bytes") or 0)
        response_bytes += int(record.get("response_bytes") or 0)
        host = record.get("host") or "unknown"
        bucket = hosts.setdefault(host, {"requests": 0, "request_bytes": 0, "response_bytes": 0})
        bucket["requests"] += 1
        bucket["request_bytes"] += int(record.get("request_bytes") or 0)
        bucket["response_bytes"] += int(record.get("response_bytes") or 0)
        method = record.get("method") or "UNKNOWN"
        methods[method] = methods.get(method, 0) + 1
        status = record.get("status")
        key = "error" if status is None else str(status)
        statuses[key] = statuses.get(key, 0) + 1
        if record.get("error"):
            error_count += 1
    expected = {
        host: any(record.get("host") == host for record in records)
        for host in (expected_hosts or [])
    }
    # `baseline.mjs` accepts only an explicit ok result. A recorded error or an
    # expected host that never appeared makes this run unusable as a baseline.
    status = "failed" if error_count or not all(expected.values()) else "ok"
    return {
        "schema": "stompstation.perf.external/1",
        "scenario": scenario,
        "status": status,
        "record": record_path,
        "requests": len(records),
        "request_bytes": request_bytes,
        "response_bytes": response_bytes,
        "errors": error_count,
        "methods": methods,
        "statuses": statuses,
        "hosts": hosts,
        "expected_hosts": expected,
    }


def print_summary(summary: dict) -> None:
    print(
        f"external summary: {summary['requests']} request(s), "
        f"{summary['request_bytes']} request bytes, "
        f"{summary['response_bytes']} response bytes"
    )
    for host, bucket in sorted(summary["hosts"].items()):
        print(
            f"  {host}: {bucket['requests']} request(s), "
            f"{bucket['request_bytes']} B out, {bucket['response_bytes']} B in"
        )
    if summary["expected_hosts"]:
        for host, seen in summary["expected_hosts"].items():
            state = "observed" if seen else "NOT observed"
            print(f"  expected host {host}: {state}")
    if summary["errors"]:
        print(f"  records with errors: {summary['errors']}")


def self_test() -> int:
    failures: list[str] = []
    tmpdir = tempfile.mkdtemp(prefix="recording-proxy-selftest-")
    record_path = os.path.join(tmpdir, "records.jsonl")
    servers: list[tuple[ProxyServer, threading.Thread]] = []
    target_server: ThreadingHTTPServer | None = None
    echo_listener: socket.socket | None = None
    echo_thread: threading.Thread | None = None

    class TargetHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - stdlib naming
            if self.path == "/ok":
                body = b"hello-proxy"
                self.send_response(200)
            else:
                body = b"not found"
                self.send_response(404)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            pass

    def start_proxy() -> int:
        recorder = Recorder(record_path)
        server = ProxyServer(("127.0.0.1", 0), recorder)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        servers.append((server, thread))
        return server.server_address[1]

    def stop_proxy(server: ProxyServer, thread: threading.Thread) -> None:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    def wait_for_records(count: int, timeout: float = 5.0) -> list[dict]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            records, _ = load_records(record_path)
            if len(records) >= count:
                return records
            time.sleep(0.02)
        return load_records(record_path)[0]

    def raw_http(proxy_port: int, raw: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", proxy_port), timeout=5) as sock:
            sock.sendall(raw)
            chunks: list[bytes] = []
            while True:
                data = sock.recv(BUFFER_SIZE)
                if not data:
                    break
                chunks.append(data)
        return b"".join(chunks)

    try:
        target_server = ThreadingHTTPServer(("127.0.0.1", 0), TargetHandler)
        target_server.daemon_threads = True
        target_port = target_server.server_address[1]
        target_thread = threading.Thread(target=target_server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        target_thread.start()

        # Phase 1: one 200 and one 404 through the proxy.
        proxy_port = start_proxy()
        request = (
            f"GET http://127.0.0.1:{target_port}/ok HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{target_port}\r\n"
            "Connection: close\r\n\r\n"
        ).encode("ascii")
        response = raw_http(proxy_port, request)
        if b"200 OK" not in response or not response.endswith(b"hello-proxy"):
            raise AssertionError(f"200 response was not forwarded intact: {response!r}")
        missing = (
            f"GET http://127.0.0.1:{target_port}/missing HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{target_port}\r\n"
            "Connection: close\r\n\r\n"
        ).encode("ascii")
        response = raw_http(proxy_port, missing)
        if b"404" not in response or not response.endswith(b"not found"):
            raise AssertionError(f"404 response was not forwarded intact: {response!r}")

        first_batch = wait_for_records(2)
        if len(first_batch) != 2:
            raise AssertionError(f"expected 2 records, got {len(first_batch)}")
        ok_record, missing_record = first_batch
        if (ok_record.get("method"), ok_record.get("path"), ok_record.get("status")) != (
            "GET",
            "/ok",
            200,
        ):
            raise AssertionError(f"200 record mismatch: {ok_record}")
        if (missing_record.get("method"), missing_record.get("path"), missing_record.get("status")) != (
            "GET",
            "/missing",
            404,
        ):
            raise AssertionError(f"404 record mismatch: {missing_record}")
        for record in first_batch:
            if record.get("host") != "127.0.0.1" or record.get("port") != target_port:
                raise AssertionError(f"host/port not recorded: {record}")
            if not record.get("request_bytes") or not record.get("response_bytes"):
                raise AssertionError(f"byte counts not recorded: {record}")
        stop_proxy(*servers.pop())

        # Phase 2: a second proxy appends to the same file.
        proxy_port = start_proxy()
        response = raw_http(proxy_port, request)
        if b"200 OK" not in response:
            raise AssertionError("append phase did not forward the request")
        appended = wait_for_records(3)
        if len(appended) != 3:
            raise AssertionError(f"expected 3 records after append, got {len(appended)}")
        if appended[:2] != first_batch:
            raise AssertionError("append changed the earlier records")

        # Phase 3: CONNECT tunnels raw bytes and records metadata and counts.
        echo_listener = socket.create_server(("127.0.0.1", 0))
        echo_port = echo_listener.getsockname()[1]

        def echo() -> None:
            try:
                connection, _ = echo_listener.accept()
            except OSError:
                return
            with connection:
                while True:
                    data = connection.recv(BUFFER_SIZE)
                    if not data:
                        return
                    connection.sendall(data)

        echo_thread = threading.Thread(target=echo, daemon=True)
        echo_thread.start()
        with socket.create_connection(("127.0.0.1", proxy_port), timeout=5) as sock:
            sock.sendall(
                f"CONNECT 127.0.0.1:{echo_port} HTTP/1.1\r\nHost: 127.0.0.1:{echo_port}\r\n\r\n".encode(
                    "ascii"
                )
            )
            header = b""
            while b"\r\n\r\n" not in header:
                data = sock.recv(BUFFER_SIZE)
                if not data:
                    break
                header += data
            if b"200 Connection Established" not in header:
                raise AssertionError(f"CONNECT was not accepted: {header!r}")
            payload = b"ping-tunnel"
            sock.sendall(payload)
            echoed = b""
            while len(echoed) < len(payload):
                data = sock.recv(BUFFER_SIZE)
                if not data:
                    break
                echoed += data
            if echoed != payload:
                raise AssertionError(f"tunnel did not echo bytes: {echoed!r}")
            sock.shutdown(socket.SHUT_WR)
        records = wait_for_records(4)
        if len(records) != 4:
            raise AssertionError(f"expected 4 records after CONNECT, got {len(records)}")
        tunnel_record = records[-1]
        if (tunnel_record.get("method"), tunnel_record.get("host"), tunnel_record.get("port")) != (
            "CONNECT",
            "127.0.0.1",
            echo_port,
        ):
            raise AssertionError(f"CONNECT metadata mismatch: {tunnel_record}")
        if tunnel_record.get("status") != 200:
            raise AssertionError(f"CONNECT status mismatch: {tunnel_record}")
        if int(tunnel_record.get("request_bytes") or 0) < len(payload):
            raise AssertionError(f"CONNECT request bytes too small: {tunnel_record}")
        if int(tunnel_record.get("response_bytes") or 0) < len(payload):
            raise AssertionError(f"CONNECT response bytes too small: {tunnel_record}")

        summary = summarize(records, expected_hosts=["127.0.0.1"])
        if summary["requests"] != 4 or summary["request_bytes"] <= 0 or summary["response_bytes"] <= 0:
            raise AssertionError(f"summary totals are wrong: {summary}")
        if not summary["expected_hosts"].get("127.0.0.1"):
            raise AssertionError("summary did not report the expected host")

        records_after, load_errors = load_records(record_path)
        if load_errors:
            raise AssertionError(f"record file is not valid JSONL: {load_errors}")
        if len(records_after) != 4:
            raise AssertionError("record file lost entries after reload")
    except AssertionError as error:
        failures.append(str(error))
    finally:
        for server, thread in servers:
            stop_proxy(server, thread)
        if target_server is not None:
            target_server.shutdown()
            target_server.server_close()
        if echo_listener is not None:
            try:
                echo_listener.close()
            except OSError:
                pass

    try:
        os.unlink(record_path)
        os.rmdir(tmpdir)
    except OSError:
        pass

    if failures:
        for failure in failures:
            sys.stderr.write(f"SELF-TEST FAILED: {failure}\n")
        return 1
    print("SELF-TEST PASSED (http 200/404, jsonl append, https connect metadata)")
    return 0


def parse_listen(value: str) -> tuple[str, int]:
    if value.startswith("["):
        end = value.find("]")
        if end < 0 or not value[end + 1 :].startswith(":"):
            raise argparse.ArgumentTypeError("--listen must be HOST:PORT")
        host = value[1:end]
        port_text = value[end + 2 :]
    else:
        host, separator, port_text = value.rpartition(":")
        if not separator:
            raise argparse.ArgumentTypeError("--listen must be HOST:PORT")
    try:
        port = int(port_text)
    except ValueError as error:
        raise argparse.ArgumentTypeError("--listen port must be an integer") from error
    if not 0 <= port <= 65535:
        raise argparse.ArgumentTypeError("--listen port must be 0-65535")
    return host, port


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Record external HTTP(S) request metadata and byte counts"
    )
    parser.add_argument("--listen", help="address to listen on, HOST:PORT")
    parser.add_argument("--record", help="JSONL file to append records to")
    parser.add_argument("--summarize", metavar="JSONL", help="summarize an existing record file")
    parser.add_argument("--summary-json", help="write the summary as JSON to this path")
    parser.add_argument("--scenario", help="scenario name stored in the summary")
    parser.add_argument(
        "--expected-host",
        action="append",
        default=[],
        help="host the scenario expects to see (repeatable)",
    )
    parser.add_argument("--self-test", action="store_true", help="run the built-in self-test")
    args = parser.parse_args(argv)
    if args.self_test:
        return args
    if args.summarize:
        return args
    if not args.listen or not args.record:
        parser.error("--listen and --record are required unless --summarize or --self-test is used")
    return args


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.self_test:
        return self_test()
    if args.summarize:
        records, errors = load_records(args.summarize)
        summary = summarize(
            records,
            scenario=args.scenario,
            record_path=args.summarize,
            expected_hosts=args.expected_host,
        )
        if errors:
            summary["load_errors"] = errors
        print_summary(summary)
        if args.summary_json:
            parent = os.path.dirname(os.path.abspath(args.summary_json))
            os.makedirs(parent, exist_ok=True)
            with open(args.summary_json, "w", encoding="utf-8") as handle:
                json.dump(summary, handle, indent=2, sort_keys=True)
                handle.write("\n")
        return 0

    host, port = parse_listen(args.listen)
    recorder = Recorder(args.record)
    server = ProxyServer((host, port), recorder)

    def stop(signum, frame) -> None:  # noqa: ANN001, ARG001
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    address, actual_port = server.server_address[:2]
    print(
        f"recording-proxy: listening on {address}:{actual_port}, "
        f"recording to {args.record}",
        flush=True,
    )
    try:
        server.serve_forever(poll_interval=0.1)
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        server.server_close()
        print(
            f"recording-proxy: stopped; {recorder.count} request(s) recorded",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
