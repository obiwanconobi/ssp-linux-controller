# Network, Stability, External HTTP, and Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the device link fail fast and reconnect reliably, reduce external HTTP traffic, cut peak memory in uploads/downloads, and leave a nightly performance report — with no hardware writes and no user-visible behaviour changes.

**Architecture:** Fix transport EOF/timeout handling, add a bounded auto-connect probe and reconnect rediscovery, reuse the mDNS daemon, correct BLE chunking, and pause Android polling on background. Stream TONE3000 downloads to disk, classify retries, fix token refresh race/cancellation, and dedupe catalog requests. Store upload chunks as raw bytes and hex-encode at send time; cap gzip/frame/decode sizes; stream external downloads to temp files. Finish with a chaos harness, nightly workflow, and a full before/after report.

**Tech Stack:** Rust workspace, Tauri actor, React UI, Python chaos proxy, Playwright/Appium, adb, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-12-performance-improvements-design.md`
**Prerequisites:** Plan 1 (harness/baseline) and Plan 2 (snapshot/UI) complete.

## Global Constraints

- Hardware is read-only. Every write/upload/save/delete/move/Wi-Fi-credential scenario runs against the simulator. Chaos and hardware runs must use a read-only allowlist.
- Wire bytes/order for existing commands stay identical. Upload payload encoding must produce the same `dwrite` values for the same file.
- Snapshot field values and user-visible behaviour stay unchanged. Improvements are in timing, memory, request count, and recovery.
- Internal IPC may gain additive fields only.
- Add `socket2` only if it is already in `Cargo.lock`; otherwise use platform keepalive code or document the omission.
- Existing suites stay green: `cargo test`, `cargo clippy`, `pnpm build`, `pnpm lint`, `pnpm test`, `test:ui`, `test:startup`, `test:mobile`, `test:a11y`, `test:keyboard`, `test:states`, `test:visual`, `scripts/smoke.sh`, `scripts/auth-smoke.sh`.
- Commands: `cargo test -p <crate>`; `cd apps/desktop/ui && ./node_modules/.bin/vitest run <path>`; `scripts/perf/run-desktop.sh`; `node scripts/perf/run-ui.mjs`; `scripts/perf/compare.mjs`.
- No real delays in unit tests; use local listeners, scripted transports, and tokio timeouts.
- Characterisation tests may change only with a reviewed, phase-tagged diff.

## Review Focus

- **Dead/half-open TCP link:** EOF or a stalled peer must surface as a disconnect within the existing strike budget, never a busy loop or an indefinitely blocked actor.
- **Wrong auto-connect candidate:** a machine with several serial ports must not spend minutes probing unrelated devices, and must not connect to the wrong one.
- **Address change:** after a pedal DHCP lease change, reconnect must rediscover instead of retrying the dead address forever.
- **Interrupted download/upload:** a cancelled or failed transfer must leave no visible partial file, no corrupted upload state, and no held transport.
- **Non-retryable external error:** 401/403/404/429 must not be retried as a transient failure, and a 5xx token refresh must not report "session expired".

---

### Task 1: TCP EOF, write deadline, timeout caching

**Files:**
- Modify: `crates/stomp-transport/src/tcp.rs`
- Create: `crates/stomp-transport/tests/tcp.rs`
- Modify: `Cargo.toml` / `crates/stomp-transport/Cargo.toml` only if `socket2` is already in `Cargo.lock`

**Interfaces:**
- Changes: `TcpTransport::read` returns `Err(ProtocolError::ConnectionClosed)` on `Ok(0)`; a timeout still returns `Ok(0)`.
- Changes: `open` sets a write timeout (`3s`) and, when available, keepalive; `read` caches the last read timeout.
- Keepalive dependency: `socket2 = "0.6"` is already in `Cargo.lock`, so adding it directly does not add a new package.

- [ ] **Step 1: Write the failing EOF test**

Create `crates/stomp-transport/tests/tcp.rs`:

```rust
use std::io::Write;
use std::net::TcpListener;
use std::time::Duration;
use stomp_protocol::ProtocolError;
use stomp_transport::{TcpTransport, Transport};

#[test]
fn eof_returns_connection_closed() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket.write_all(b"x").unwrap();
        socket.shutdown(std::net::Shutdown::Both).unwrap();
    });
    let mut transport = TcpTransport::new("127.0.0.1", port);
    transport.open().unwrap();
    let mut buffer = [0u8; 8];
    assert_eq!(transport.read(&mut buffer, Duration::from_millis(200)).unwrap(), 1);
    let error = transport.read(&mut buffer, Duration::from_millis(200)).unwrap_err();
    assert!(matches!(error, ProtocolError::ConnectionClosed), "{error}");
    handle.join().unwrap();
}

#[test]
fn a_read_timeout_is_not_an_eof() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        let (_socket, _) = listener.accept().unwrap();
        std::thread::sleep(Duration::from_millis(150));
    });
    let mut transport = TcpTransport::new("127.0.0.1", port);
    transport.open().unwrap();
    let mut buffer = [0u8; 8];
    assert_eq!(transport.read(&mut buffer, Duration::from_millis(50)).unwrap(), 0);
    handle.join().unwrap();
}
```

- [ ] **Step 2: Run the tests to verify failure**

Run: `cargo test -p stomp-transport --test tcp`
Expected: EOF test FAILS (returns `Ok(0)`).

- [ ] **Step 3: Implement**

In `read`: `Ok(0) => Err(ProtocolError::ConnectionClosed)`. Keep the timeout arm returning `Ok(0)`.
In `open`: `let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));` and, if `socket2` is in `Cargo.lock`, `SockRef::from(&stream).set_keepalive(true)` plus `set_tcp_keepalive(&TcpKeepalive::new().with_time(Duration::from_secs(15)))`; otherwise add a `TODO` comment naming the omitted platform call. Add `last_read_timeout: Option<Duration>` and only call `set_read_timeout` when it changes.

- [ ] **Step 4: Run the transport suite**

Run: `cargo test -p stomp-transport`
Expected: PASS (all existing tests plus the new ones).

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-transport/src/tcp.rs crates/stomp-transport/tests/tcp.rs
git commit -m "fix: report TCP EOF and bound socket writes"
```

---

### Task 2: Serial flush removal and timeout caching

**Files:**
- Modify: `crates/stomp-transport/src/serial.rs`
- Test: existing transport tests; manual read-only USB check

**Interfaces:**
- Changes: `write_all` no longer calls `flush`; `read` only calls `set_timeout` when the value changes; write/read errors map to `Io`/`ConnectionClosed` as today.
- Documents: `serialport` has no write deadline; a true watchdog is out of scope.

- [ ] **Step 1: Write the failing test**

Add a unit test that a `write_all` on an unopened serial transport returns `NotConnected` without touching a handle, and that two consecutive reads with the same timeout set it once. Use a small `#[cfg(test)]` counter helper around the setter if a mock handle is impractical; otherwise assert via a pseudo-terminal when available.

- [ ] **Step 2: Run it to verify failure**

Run: `cargo test -p stomp-transport serial`
Expected: FAIL on the new assertion.

- [ ] **Step 3: Implement**

Store `last_timeout: Option<Duration>`; only call `handle.set_timeout(timeout)` when different. Remove `.and_then(|_| handle.flush())`; map `ErrorKind::TimedOut | WouldBlock | Interrupted` to `Ok(0)` and everything else to `Err(Io(...))`.

- [ ] **Step 4: Verify with the simulator and a read-only USB connection**

Run: `cargo test -p stomp-transport`
Run the app against the pedal over USB with no writes; confirm polling and meters are unaffected.
Expected: PASS; read-only board updates normally.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-transport/src/serial.rs
git commit -m "perf: stop flushing every serial write"
```

---

### Task 3: Bounded auto-connect probe and reconnect rediscovery

**Files:**
- Modify: `crates/stomp-device/src/device.rs` (`connect_probe`)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (`open_target`, `auto_connect`, `schedule_reconnect`, `try_reconnect`)
- Test: inline device and actor tests

**Interfaces:**
- Produces: `Device::connect_probe(&mut self) -> Result<ConnectionInfo, ProtocolError>` (open + optional token/name read, no browse).
- Changes: auto-connect probes candidates with `connect_probe`, a 20 s total budget, a cancellation flag, and a full refresh only after a candidate answers.
- Changes: reconnect adds ±20% jitter and after 3 consecutive failures clears `last_target` and runs discovery once.
- Changes: a failed manual `connect` restores the previous `last_target`/`last_info`/generation; `close_current` clears `last_snapshot`.
- Produces: pure helpers `fn probe_budget_left(started: Instant, now: Instant) -> bool` and `fn should_rediscover(attempts: u32) -> bool` for tests.

- [ ] **Step 1: Write the failing tests**

- `connect_probe` with a scripted transport performs no `browse root` write and returns the device name.
- `should_rediscover(2) == false`, `should_rediscover(3) == true`.
- Backoff with jitter stays within `base..=base + base/5` and under `MAX_BACKOFF`.

- [ ] **Step 2: Run them to verify failure**

Run: `cargo test -p stomp-device connect_probe`
Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: FAIL.

- [ ] **Step 3: Implement**

`Device::connect_probe`: same open/auth/token handling as `connect`, then read `root\sys\_name` with a 1.5 s timeout and return `connection_info()`; no browse, no fallback probes.

Actor: `open_target_probe` uses it; auto-connect loops mDNS → USB (cap 8, existing filter) → BLE, checking `Instant::now()` against `AUTO_CONNECT_BUDGET` and a shared `cancel_auto_connect: Arc<AtomicBool>` before each candidate. On a successful probe, call `refresh_full_state()` once and install. `Target::open` stays unchanged.

Reconnect: after `should_rediscover`, set `last_target = None` and call the discovery path (or queue an `AutoConnect` command) instead of retrying the dead address; add jitter using `SystemTime` nanos modulo 20% of the base delay. Keep the existing cap. Make the call explicit in `try_reconnect` (no recursion): when the attempt threshold is reached, run the same bounded candidate loop used by `auto_connect` with `self.last_password.clone()`.

Manual connect failure: capture the previous target/info/generation before opening; on failure, restore them so the existing session state is not lost. In `close_current`, clear `last_snapshot` so diagnostics do not show a stale disconnected board.

- [ ] **Step 4: Run actor/device tests and time a no-device search**

Run: `cargo test -p stomp-device -p stompstation-desktop`
Run: `scripts/perf/run-desktop.sh --scenario s1 --duration-ms 30000`
Expected: no-device search finishes within the 20 s budget (plus UI overhead), not minutes.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: bound auto-connect probing and rediscover on reconnect"
```

---

### Task 3b: Bound the actor command queue

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Test: inline actor tests

**Interfaces:**
- Changes: the actor channel becomes `sync_channel(ACTOR_QUEUE_CAPACITY)` with `ACTOR_QUEUE_CAPACITY = 256`; `call` uses `try_send` and returns `IpcError { code: "busy", retryable: true }` when full; fire-and-forget commands (`SetForeground`) ignore a full queue.
- Preserves: one reply per accepted command; stale-generation checks; no command is silently dropped.

- [ ] **Step 1: Write the failing test**

Fill a test actor's queue to capacity with blocked commands, then assert the next `call` returns a retryable `busy` error instead of growing memory; after draining one, assert the next call succeeds.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop --lib actor::tests::queue_is_bounded`
Expected: FAIL / no capacity limit.

- [ ] **Step 3: Implement**

Switch `ActorHandle::spawn` to `sync_channel`; update `call` and every direct `tx.send` site. Keep `pending_writes` accounting only for accepted writes. Add the capacity constant and the busy error helper.

- [ ] **Step 4: Run the actor suite**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: bound the actor command queue with a retryable busy error"
```

---

### Task 4: Reuse the mDNS daemon and dedupe scans

**Files:**
- Modify: `crates/stomp-transport/src/discovery.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (exit hook)
- Test: inline discovery tests + manual network run

**Interfaces:**
- Changes: one process-wide `ServiceDaemon` behind a `Mutex`/`OnceLock`; concurrent scans serialise with a short timeout; results dedupe through a `HashSet`; a valid result ends the scan after a 250 ms grace window; shutdown is awaited on an explicit `shutdown_discovery()` call.
- Produces: `pub fn shutdown_discovery()` for app exit and tests.

- [ ] **Step 1: Write the failing tests**

- Two concurrent `discover_mdns` calls do not create two daemons and both return within the timeout.
- Results with the same `host:port` appear once.
- With no services, the call returns at or before the timeout and does not panic on a second call.

- [ ] **Step 2: Run them to verify failure**

Run: `cargo test -p stomp-transport discovery`
Expected: FAIL / flaky due to per-call daemons.

- [ ] **Step 3: Implement**

Add the shared daemon and a `SCAN_LOCK`; if a scan is already running, wait for its result (or return a cached recent result) instead of starting a second one. Use a HashSet for dedupe, return after the first valid service plus 250 ms, and `let _ = daemon.shutdown(); daemon.join()` in `shutdown_discovery`. In `lib.rs`, call `shutdown_discovery()` on app exit.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p stomp-transport`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-transport/src/discovery.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "perf: reuse one mDNS daemon and dedupe discovery scans"
```

---

### Task 5: BLE MTU, channel, deadline, and scan fixes

**Files:**
- Modify: `crates/stomp-transport/src/ble.rs`
- Modify: `apps/desktop/src-tauri/src/commands.rs` (`open_bluetooth_settings`)
- Test: inline `ble.rs` tests

**Interfaces:**
- Changes: `write_chunk_size(mtu)` returns `mtu.saturating_sub(3)` for MTU ≥ 20, with a minimum of 1; MTU 0 keeps the conservative default.
- Changes: notification channel is bounded (`sync_channel(64)`) with coalescing/drop of stale notifications; connect/init run under a deadline helper; scans coalesce and sort results by RSSI descending; failed partial connects call `disconnect`.
- Changes: `open_bluetooth_settings` reaps the spawned child instead of leaving a zombie.

- [ ] **Step 1: Write the failing MTU tests**

```rust
#[test]
fn chunk_size_never_exceeds_the_mtu_payload() {
    for mtu in [21u16, 22, 23, 247] {
        assert!(write_chunk_size(mtu) <= usize::from(mtu.saturating_sub(3)), "mtu {mtu}");
    }
}
```

- [ ] **Step 2: Run it to verify failure**

Run: `cargo test -p stomp-transport ble`
Expected: FAIL for MTU 21-22.

- [ ] **Step 3: Implement**

Fix the chunk math. Replace the unbounded channel with a bounded one and ignore `TrySendError::Full` after merging meter/notification payloads where safe. Add `fn with_deadline<T>(future, timeout) -> Result<T, ProtocolError>` using the existing runtime; apply to connect/init. Make `scan_bluetooth` try the scan lock with a short timeout, reuse a recent scan result, and sort by RSSI. Ensure every failed connect path calls `disconnect()`. In `commands::open_bluetooth_settings`, spawn a reaper thread that calls `child.wait()` (or use `Command::status` on platforms where the opener blocks) so no zombie remains.

- [ ] **Step 4: Run the BLE suite**

Run: `cargo test -p stomp-transport ble`
Expected: PASS, including the existing chunk/notification/disconnect tests.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-transport/src/ble.rs
git commit -m "fix: correct BLE chunk sizing and bound BLE state"
```

---

### Task 6: Android background pause and multicast lock

**Files:**
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt`
- Modify: `apps/desktop/src-tauri/src/commands.rs`/`lib.rs` (`set_foreground` command)
- Modify: `apps/desktop/ui/src/App.tsx` (pause/resume bridge)
- Test: emulator lifecycle scenario

**Interfaces:**
- Produces: Tauri command `set_foreground(foreground: bool)` that forwards to `ActorHandle::set_foreground`.
- Changes: `__stompOnPause` calls it with `false`; `__stompOnResume` with `true` before `resumeDevice`. The Android `MulticastLock` is released on pause and reacquired on resume; it is never held while backgrounded.

- [ ] **Step 1: Write the failing UI bridge test**

Add a Vitest test that invoking `window.__stompOnPause()` calls the mocked `tauriClient.setForeground(false)` and `window.__stompOnResume()` calls `setForeground(true)` before resume.

- [ ] **Step 2: Run it to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/App.lifecycle.test.tsx`
Expected: FAIL — the command does not exist.

- [ ] **Step 3: Implement**

Register the command in `lib.rs`; add `setForeground` to `ipc/client.ts`; call it in the lifecycle bridge. In `MainActivity`, move the multicast lock acquisition into `onResume` (or a helper called there) and release in `onPause`; keep `onDestroy` release as a backstop. Android polling then pauses via the actor's foreground state (Plan 2, Task 9).

- [ ] **Step 4: Verify on the emulator**

Run the Android E2E background/resume scenario: background for 5 minutes, resume, confirm an immediate refresh and no duplicate listeners; check `dumpsys batterystats` shows no polling wakeups while backgrounded.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt \
  apps/desktop/src-tauri/src/commands.rs apps/desktop/src-tauri/src/lib.rs \
  apps/desktop/ui/src/App.tsx apps/desktop/ui/src/ipc/client.ts \
  apps/desktop/ui/src/App.lifecycle.test.tsx
git commit -m "perf: pause device polling while Android is backgrounded"
```

---

### Task 7: Chaos harness

**Files:**
- Create: `scripts/perf/chaos-proxy.py`
- Create: `scripts/perf/run-chaos.sh`
- Test: proxy self-test + one full scenario

**Interfaces:**
- Produces: `chaos-proxy.py --listen 127.0.0.1:46000 --target 127.0.0.1:45678 --mode <pass|latency|loss|blackhole|half-open>`; latency/loss accept values.
- Produces: `run-chaos.sh` starts the simulator and proxy, launches the app with `STOMPSTATION_CONNECT=tcp:127.0.0.1:<proxy>`, cycles modes, samples the process, and asserts reconnects within a documented bound.

- [ ] **Step 1: Write the proxy self-test**

`python3 scripts/perf/chaos-proxy.py --self-test` starts two echo servers, forwards bytes through the proxy in each mode, and asserts: pass echoes, latency delays by the configured amount, blackhole drops after connect, half-open keeps the socket open but drops payloads, and the proxy exits cleanly on SIGTERM.

- [ ] **Step 2: Run it to verify it fails**

Run: `python3 scripts/perf/chaos-proxy.py --self-test`
Expected: FAIL — script missing.

- [ ] **Step 3: Implement the proxy and runner**

Use `selectors`/threads, no third-party deps. Track bytes per direction and print a final JSON line. `run-chaos.sh` records: mode, bytes, detection time (first `device://error`/status log), reconnect time, final snapshots, RSS slope; refuses any scenario that would issue a write.

- [ ] **Step 4: Run the chaos matrix against the simulator**

Run: `scripts/perf/run-chaos.sh --duration-ms 30000`
Expected: every mode reconnects after the proxy is restored; the half-open case is detected within the strike budget; no busy CPU loop; JSON results written.

- [ ] **Step 5: Commit**

```bash
git add scripts/perf/chaos-proxy.py scripts/perf/run-chaos.sh
git commit -m "test: add a device-link chaos matrix"
```

---

### Task 8: Phase 4 checkpoint

- [ ] **Step 1: Measure stability**

Run the S8 chaos matrix; connect/disconnect 50 times via the simulator; change the proxy port to simulate an IP change; record detection/reconnect times, FD/thread counts, and RSS.

- [ ] **Step 2: Verify**

Expected: TCP EOF no longer burns a core; no-device auto-connect stops within budget; reconnect follows the changed address; no FD/thread growth over 50 cycles.

- [ ] **Step 3: Record in `docs/PERFORMANCE.md`** and revert any change with no measured win.

- [ ] **Step 4: Commit**

```bash
git add docs/PERFORMANCE.md scripts/perf/results
git commit -m "docs: record phase 4 stability results"
```

---

### Task 9: Stream TONE3000 downloads to disk

**Files:**
- Modify: `crates/stomp-tone3000/src/client.rs`
- Modify: `crates/stomp-tone3000/src/store.rs`
- Modify: `apps/desktop/src-tauri/src/tone3000.rs`
- Test: `client.rs` mock-server tests

**Interfaces:**
- Produces: `pub struct DownloadedFile { pub path: PathBuf, pub bytes: usize }` and `Tone3000Client::download_model_to(&self, token, url, destination: &Path, max_bytes) -> Result<DownloadedFile, Tone3000Error>`.
- Behaviour: connect timeout 10 s, idle read timeout 30 s per chunk, hard byte cap, write to `<destination>.part`, fsync, rename; no full-file `Vec<u8>`.
- Changes: the Tauri command returns the saved path and size; UI behaviour is unchanged. File/keyring work runs via `spawn_blocking`, not on the async worker.

- [ ] **Step 1: Write the failing streaming test**

Extend the mock server to return a chunked body in multiple writes with a delay; assert the destination file content equals the body, `.part` is gone, a body over `max_bytes` is rejected and removed, and a body that stalls longer than the idle timeout fails without leaving a partial file.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stomp-tone3000 download`
Expected: FAIL — no `download_model_to`.

- [ ] **Step 3: Implement**

Replace the `response.bytes()` path with a loop over `response.chunk().await` under `tokio::time::timeout(DOWNLOAD_IDLE_TIMEOUT, ...)`, checking `Content-Length` first and accumulating bytes while writing. Remove the size-check-after-buffer path. Update the Tauri bridge and store to use the streamed file; keep the existing metadata sidecar.

- [ ] **Step 4: Run the TONE3000 tests and a manual browse/download**

Run: `cargo test -p stomp-tone3000 -p stompstation-desktop`
Manual: browse a tone and download it; verify the file plays/loads and the UI toast matches.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-tone3000/src/client.rs crates/stomp-tone3000/src/store.rs \
  apps/desktop/src-tauri/src/tone3000.rs
git commit -m "perf: stream TONE3000 downloads with caps and idle timeouts"
```

---

### Task 10: Retry classification, A2 fallback, and polling dedupe

**Files:**
- Modify: `crates/stomp-tone3000/src/client.rs` (`get_tone`, pagination, host check, `get_json` cap)
- Modify: `crates/stomp-tone3000/src/loopback.rs` (per-connection read timeout)
- Modify: `apps/desktop/src-tauri/src/tone3000.rs` (`status` restore path)
- Modify: `apps/desktop/ui/src/features/tone3000/Tone3000View.tsx`
- Test: `client.rs`/`loopback.rs` tests + a new `Tone3000View.retry.test.tsx`

**Interfaces:**
- Changes: A2→A1 fallback only when the A2 request succeeded with an empty list; HTTP/IO errors propagate.
- Changes: model pagination follows `page` until the reported total or a 1000-model safety cap; auth is sent for both `tone3000.com` and `www.tone3000.com`; catalog JSON bodies are capped (e.g. 8 MiB).
- Changes: the UI retries only errors with `retryable === true`, at most twice, with cancellation on unmount.
- Changes: flow polling runs only while a flow is pending; resume status uses one handler; download-settings no longer depends on `refreshTick`.
- Changes: a connected session with a missing account name reuses a valid access token; catalog fetch is gated until restore settles; no duplicate `/user` + catalog requests.
- Changes: the OAuth loopback server enforces a 3 s read timeout per connection so a stalled local client cannot hold the 5-minute flow.

- [ ] **Step 1: Write the failing tests**

- A mock A2 500 does not trigger an A1 request and surfaces an error.
- A mock A2 200 with an empty list triggers one A1 request.
- A 404 from `openSelectedTone` produces one request, not six.
- A pending flow polls; no pending flow produces no `tone3000TakeFlow` calls.
- A model list spanning two pages fetches both pages once.
- A loopback client that opens a socket and sends nothing is closed after ~3 s while the flow remains alive.
- A connected session with a missing account and a valid token fetches `/user` once and the catalog once.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stomp-tone3000 get_tone`
Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/tone3000/Tone3000View.retry.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

Propagate `list_models` errors instead of `unwrap_or_default`; only fall back when `Ok(models) && models.is_empty()`. In the UI, read `error.retryable` from the IPC error (add it to `ipcErrorMessage` consumers), cap retries at 2, and guard with an `AbortController`/cancelled flag. Start the flow poll only when `flowPending`; share the resume handler; remove `refreshTick` from the download-settings effect. Add pagination in `get_tone`; normalize the host check; cap `get_json` with `response.content_length()` and a streaming limit. In `status`, reuse the valid access token and cache the account lookup for a short TTL; the UI waits for the status promise before fetching the catalog. Add a `TcpStream::set_read_timeout` (3 s) to the loopback accepted sockets and close them on timeout.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p stomp-tone3000`
Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/tone3000`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-tone3000/src/client.rs \
  apps/desktop/ui/src/features/tone3000/Tone3000View.tsx \
  apps/desktop/ui/src/features/tone3000/Tone3000View.retry.test.tsx
git commit -m "fix: retry only transient TONE3000 failures"
```

---

### Task 11: Token refresh correctness

**Files:**
- Modify: `apps/desktop/src-tauri/src/tone3000.rs`
- Test: inline `tone3000.rs` tests + mock token server

**Interfaces:**
- Changes: no 5 s timeout around refresh; refresh is single-flight and returns the token; `/user` keeps a short timeout.
- Changes: only `Unauthorized`/invalid_grant/401/403 set `reconnect_required`; 5xx are transient.
- Changes: `force_refresh` only clears the token if it still equals the token that failed.

- [ ] **Step 1: Write the failing tests**

- Two concurrent 401s produce exactly one refresh request, and both retries use the new token.
- A 503 token endpoint leaves `reconnect_required == false` and returns a retryable error.
- A slow refresh completes beyond 5 s without cancellation.
- `force_refresh` after another request already refreshed does not issue a second refresh.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop --lib tone3000::tests`
Expected: FAIL.

- [ ] **Step 3: Implement**

Refactor `access_token(force_failed_token: Option<&str>)` to hold `refresh_lock`, re-check the session, and only clear the failed token. Remove the outer timeout around `access_token`; wrap only `fetch_account`. Classify errors in `token_request`; persist the new refresh token atomically before returning. Set `reconnect_required` only for auth failures.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p stompstation-desktop --lib tone3000::tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/tone3000.rs
git commit -m "fix: single-flight TONE3000 refresh without false expiry"
```

---

### Task 12: Catalog dedupe and avatar hosts

**Files:**
- Modify: `apps/desktop/ui/src/lib/tone3000Cache.ts`, `features/tone3000/Tone3000View.tsx`
- Modify: `apps/desktop/src-tauri/tauri.conf.json` (`img-src`)
- Test: `tone3000Cache.test.ts`

**Interfaces:**
- Changes: cache stores an in-flight promise per key; concurrent list/tone requests share it; failures clear the entry.
- Changes: CSP allows `https://*.tone3000.com` images (or normalises avatar URLs to the two allowed hosts) so accepted avatars load.

- [ ] **Step 1: Write the failing cache test**

Two concurrent `getList` calls with the same key produce one loader call; a failed load is not cached and a later call retries once.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/tone3000Cache.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Store `{ value?, promise?, at }` per key with the existing 5-minute TTL; clear on rejection. Update the CSP `img-src` to the tone3000 wildcard (or rewrite avatar hosts in the client). Verify a tone card with an avatar renders.

- [ ] **Step 4: Run the tests and a manual browse**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/tone3000Cache.test.ts`
Manual: open TONE3000, browse, open a tone; confirm no duplicate requests in the network panel and avatars load.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/lib/tone3000Cache.ts \
  apps/desktop/ui/src/features/tone3000/Tone3000View.tsx \
  apps/desktop/src-tauri/tauri.conf.json
git commit -m "perf: share in-flight TONE3000 requests and allow avatar hosts"
```

---

### Task 13: Upload memory and prepared-file reuse

**Files:**
- Modify: `crates/stomp-upload/src/lib.rs` (`UploadChunk`, `PreparedUpload`, IR/VXAMP/model encoders)
- Modify: `crates/stomp-device/src/device.rs` (`dwrite_ack` call)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (one-entry prepared cache)
- Test: `stomp-upload` tests + actor cache tests

**Interfaces:**
- Produces: `UploadChunk { number: i64, bytes: usize, final_chunk: bool, data: UploadChunkData }` with `UploadChunkData::{Name(String), Data(Vec<u8>), Marker}` and `UploadChunk::wire_value() -> String`.
- Changes: `PreparedUpload` stores compressed/raw bytes, not hex; the device calls `wire_value()` at send time.
- Produces: `PreparedUploadCache` (one entry keyed by path, mtime, len, 60 s TTL) used by preflight→begin; cleared on disconnect.
- Changes: upload progress is emitted at most every 100 ms or when the integer percentage changes, whichever is later; the final ACK/error is always emitted.

- [ ] **Step 1: Write the failing tests**

- For a fixed model and chunk, `wire_value()` equals the old `UploadChunk.value` bytes (including the final `gz` tail and marker).
- A 2 MiB incompressible PNAM's `buffered_bytes()` is below 2× `payload_bytes` (hex is not retained).
- Preflight populates the cache; deleting the file before begin still succeeds (proves reuse); a changed mtime misses the cache.
- Existing A1/A2/PNAM/IR/VXAMP upload tests remain byte-identical.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stomp-upload -p stomp-device upload`
Expected: FAIL.

- [ ] **Step 3: Implement**

Change the chunk representation and special-case name/final/marker at `wire_value()` time. Hex-encode in `Device::upload_named_with_progress` when building `dwrite_ack`. Drop `padded` immediately after gzip; drop `payload` after moving chunks. Add the actor cache around `preflight_upload`/`begin_upload`, with a `Mutex<Option<CachedUpload>>`; clear on disconnect/new preflight/TTL. Keep cancel boundaries unchanged.

- [ ] **Step 4: Run the upload suites and measure peak RSS**

Run: `cargo test -p stomp-upload -p stomp-device -p stompstation-desktop`
Run `scripts/perf/run-upload.sh --size-mib 2 --kind pnam` (add this script in this task; it generates a structurally valid PNAM fixture in a temp directory, runs `stomp upload` against the simulator under `/usr/bin/time -v`, and records max RSS). The generated fixture is simulator-only and must never be sent to hardware.
Expected: PASS; peak RSS materially below the baseline for the same file.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-upload/src/lib.rs crates/stomp-device/src/device.rs \
  apps/desktop/src-tauri/src/actor.rs scripts/perf/run-upload.sh
git commit -m "perf: store upload chunks as bytes and reuse preflight"
```

---

### Task 13b: Prepare upload files off the actor thread

**Files:**
- Modify: `apps/desktop/src-tauri/src/commands.rs` (`preflight_upload`, `begin_upload`)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (accept prepared bytes/prepared uploads)
- Test: inline actor tests + upload characterisation

**Interfaces:**
- Produces: `ActorCommand::PreflightUploadData { kind, file_name, raw: Vec<u8>, target, slot, reply }` and `ActorCommand::BeginPreparedUpload { id, prepared: stomp_upload::PreparedUpload, target, slot, reply }`.
- Changes: the async Tauri commands read the file and run structural validation with `spawn_blocking`, then send the prepared data to the actor. The actor keeps transport ownership and pauses polling exactly as before.
- Preserves: the same validation errors, preflight shape, ACK state machine, cancel boundaries and wire bytes.

- [ ] **Step 1: Write the failing test**

Add an actor test that `BeginPreparedUpload` with a prepared fixture writes the same chunk values as the existing `BeginUpload` path, and a command-layer test that a validation error returns before any actor command is sent (use a mock actor/counter).

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: FAIL — commands do not exist.

- [ ] **Step 3: Implement**

In the commands, use `tauri::async_runtime::spawn_blocking` to read the file, derive the file name, and call the same `stomp_upload::prepare_*`/validation functions the actor used. Send the resulting bytes/prepared object. Delete the file-path variants once both commands are migrated. Keep the upload cache from Task 13 in the command layer (keyed by path+mtime+len).

- [ ] **Step 4: Run the upload suites and the simulator smoke**

Run: `cargo test -p stompstation-desktop -p stomp-device -p stomp-upload`
Run: `scripts/smoke.sh`
Expected: PASS; upload bytes identical on the simulator.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/commands.rs apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: prepare upload files outside the device actor"
```

---

### Task 14: Transfer caps and decode limits

**Files:**
- Modify: `crates/stomp-upload/src/lib.rs` (`decode_downloaded_model`, `decode_ir`)
- Modify: `crates/stomp-protocol/src/frame.rs` (`FrameBuffer` cap)
- Modify: `apps/desktop/src-tauri/src/commands.rs` (`scan_captures` sort keys)
- Modify: `crates/stomp-preset-bundle/src/lib.rs` (archive/dependency cap)
- Test: inline tests in each crate

**Interfaces:**
- Produces: `MAX_FRAME_BYTES = 8 * 1024 * 1024` (reject with `ProtocolError::Protocol`), gzip decode `.take(slot_size + slack)`, IR decode stops after 2048 samples, preset bundle reads/writes reject archives above `MAX_BUNDLE_BYTES` (e.g. 256 MiB), `import_bundle` moves dependency bytes instead of cloning them, and `scan_captures` precomputes lowercase sort keys.

- [ ] **Step 1: Write the failing tests**

- A `FrameBuffer` that receives more than `MAX_FRAME_BYTES` without a NUL returns an error instead of growing.
- A gzip payload that expands beyond the slot limit returns an error.
- IR decoding of a long WAV stops reading after 2048 samples (instrument a counting reader or measure that it succeeds with a truncated reader).
- `scan_captures` order matches case-insensitive precomputed keys on a mixed-case fixture.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stomp-protocol frame`
Run: `cargo test -p stomp-upload decode`
Expected: FAIL / missing assertions.

- [ ] **Step 3: Implement**

Add the caps and early breaks. In `FrameBuffer::push`, cap growth and return `ProtocolError::Protocol("frame exceeds maximum size")` (update call sites). Wrap `GzDecoder` with `.take(limit)` and check the decompressed length. Break the IR loop once `samples.len() == IR_LENGTH`. In `import_bundle`, move `dependency.bytes` out of the loaded bundle instead of cloning; in export, verify while writing to the destination and enforce the archive cap. In `scan_captures`, map to `(lowercase, entry)` before sorting.

- [ ] **Step 4: Run the affected suites**

Run: `cargo test -p stomp-protocol -p stomp-upload -p stomp-preset-bundle -p stompstation-desktop`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-upload/src/lib.rs crates/stomp-protocol/src/frame.rs \
  apps/desktop/src-tauri/src/commands.rs crates/stomp-preset-bundle/src/lib.rs
git commit -m "fix: cap frame, gzip, and bundle sizes and stop excess reads"
```

---

### Task 15: Phase 5 and 6 checkpoint

- [ ] **Step 1: Measure external and memory scenarios**

Run: `scripts/perf/run-upload.sh --size-mib 2 --kind pnam`
Run a TONE3000 list/tone/download through the recording proxy; record request count/bytes and peak RSS.
Run the chaos matrix and record stability metrics.
Run `scripts/perf/compare.mjs` against the plan baseline.

- [ ] **Step 2: Verify**

Expected: one streaming write per download, no duplicate catalog requests, fewer retries on non-retryable errors, lower upload peak RSS, bounded frames/gzip, no write failures on the simulator.

- [ ] **Step 3: Update `docs/PERFORMANCE.md`** and revert any change without a measured win.

- [ ] **Step 4: Commit**

```bash
git add docs/PERFORMANCE.md scripts/perf/results scripts/perf/run-upload.sh
git commit -m "docs: record phase 5 and 6 results"
```

---

### Task 16: Nightly performance workflow

**Files:**
- Create: `.github/workflows/perf.yml`
- Modify: `scripts/perf/README.md`

- [ ] **Step 1: Write the workflow**

Schedule nightly; install Rust, Node, pnpm, Xvfb, Playwright; build the simulator and the release desktop binary; run `cargo bench` (no strict comparison), the UI harness scenarios, a 60 s idle scenario, and the chaos self-test; upload the JSON results as artifacts. Fail only on harness self-tests, the existing browser perf smoke, and missing artifacts. Do not run hardware scenarios.

- [ ] **Step 2: Validate the workflow locally where possible**

Run the same command sequence manually (`scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000`, `node scripts/perf/run-ui.mjs --scenario idle`).
Expected: all steps succeed and produce artifacts.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/perf.yml scripts/perf/README.md
git commit -m "ci: add a nightly performance run"
```

---

### Task 17: Final verification and report

**Files:**
- Modify: `docs/PERFORMANCE.md`
- Create/modify: `scripts/perf/baseline/<host>/<date>.json`

- [ ] **Step 1: Run the full matrix**

- `cargo test`, `cargo clippy`, `cargo fmt --all -- --check`
- All UI suites: build, lint, Vitest, UI, startup, mobile, a11y, keyboard, states, visual
- Simulator smoke and auth smoke
- S1/S2/S3/S4/S5/S6/S7 scenarios and the chaos matrix
- Android emulator lifecycle and cold-start measurements
- Read-only hardware pass: Wi-Fi + USB + BLE connect, discovery, 10 min idle read polling, snapshot capture (no writes)

- [ ] **Step 2: Confirm the hard gates**

No wire-byte changes, no unreviewed characterisation diffs, no dirty/undo/save/conflict changes, no hardware writes, no new runtime dependency except the allowed keepalive case.

- [ ] **Step 3: Write the final report**

Fill every section of `docs/PERFORMANCE.md` with absolute and percentage before/after values, host/firmware metadata, limitations (serial write deadline not implemented, emulator vs phone), and the baseline JSON path. State which optimisations were reverted for lack of a measured win.

- [ ] **Step 4: Commit and tag the baseline**

```bash
git add docs/PERFORMANCE.md scripts/perf/baseline
git commit -m "docs: publish the performance before/after report"
```

---

## Plan 3 completion gate

- TCP EOF and write stalls no longer freeze the actor; auto-connect is bounded; reconnect survives an address change.
- mDNS/BLE scans no longer stack; Android stops polling in the background.
- TONE3000 downloads stream with caps and only transient errors retry; token refresh is single-flight.
- Upload peak RSS is reduced and byte-identical on the wire; frame/gzip/bundle sizes are capped.
- Nightly performance artifacts and a final before/after report exist.
- No hardware writes were performed.
