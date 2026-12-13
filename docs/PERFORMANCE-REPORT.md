# StompStation performance improvement report

**Date:** 2026-12-13
**Branch:** `perf-improvements`
**Range:** `4711ef1..0dc3702` (77 commits)
**App version:** 0.9.6
**Report status:** complete for the measured scope. Deferred items are listed
explicitly in [Remaining work](#remaining-work); none are claimed as delivered.

This is the consolidated report for the performance program. The detailed,
per-phase working notes and raw baseline data remain in
[`docs/PERFORMANCE.md`](PERFORMANCE.md); this document explains what changed,
what was measured, and what the numbers do and do not prove.

---

## 1. Executive summary

The program had three parts:

1. **A measurement harness** (Plan 1) that could produce host-tagged baselines
   for startup, idle CPU/memory/network, UI interaction, external HTTP,
   Android and read-only hardware.
2. **Core/UI work** (Plan 2) that stopped sending a full snapshot every poll,
   stopped rebuilding unchanged state, narrowed React subscriptions, and moved
   startup work off the launch path.
3. **Transport/external/transfer work** (Plan 3) that removed avoidable
   timeouts, polling and duplicate scans, fixed reconnects, bounded memory in
   downloads/uploads/frames, and added a chaos matrix.

Headline measured results (same host, same simulator, same 60 s session unless
noted):

| Metric | Before | After | Change |
| --- | ---: | ---: | ---: |
| Idle IPC event payload per minute (s3) | 2,658,240 B | 5,280 B | **−99.8%** |
| Idle desktop CPU, same-session A/B (s2) | 30.75% of one core | 26.84% | **−12.7%** |
| Idle PSS, same-session A/B (s2) | 414,906 KiB | 393,414 KiB | **−5.2%** |
| Idle RSS, same-session A/B (s2) | 689,186 KiB | 669,146 KiB | **−2.9%** |
| Context switches, same-session A/B (s2) | 25,023 | 22,062 | **−11.8%** |
| UI idle commit time, 10 s | 99.9 ms | 31.2 ms | **−69%** |
| UI idle commit time, 5 s | 308.3 ms | 50.0 ms | **−83.8%** |
| Knob-drag commit time, 5 s | 1,494 ms | 1,350 ms | **−10%** |
| `library_lists` view build | 41.284 µs | 22.271 µs | **−46.1%** |
| `midi_view` view build | 297.18 µs | 175.62 µs | **−40.9%** |
| Reconnect stability (10 forced link drops) | — | 10/10 within bound | **PASS** |
| Reconnect latency | — | 168–527 ms, median 338 ms | — |
| 2 MiB PNAM upload peak RSS | not previously measured | 22,252 KiB | absolute |
| Device wire bytes (s2/s3, TCP) | 576,162 B RX | 576,162 B RX | **0% (by design)** |

Key qualitative outcomes:

- The device link still polls at the same cadence and sends the same wire
  bytes; the saving is **local IPC and UI work**, not device protocol traffic.
- A dead socket no longer burns a request timeout; reconnect survives an
  address change and adds jitter.
- mDNS and BLE no longer stack scans; Android background now truly suspends
  polling and releases its multicast lock.
- TONE3000 downloads stream to disk with caps and deadlines; token refresh is
  single-flight and distinguishes transient server failures from a dead
  session.
- Upload chunks no longer retain a second hex copy of the payload.
- Frame, gzip, IR decode and preset-bundle sizes are bounded.

---

## 2. Scope and method

### 2.1 What was measured

| Area | Harness | Scenario |
| --- | --- | --- |
| Startup | `scripts/perf/run-desktop.sh` markers | s1 no device; s2/s3 simulator |
| Idle resources | `sample-proc.py` process-tree samples | s2/s3, 60 s; s11 600 s |
| UI work | `scripts/perf/run-ui.mjs` (React store + real views) | idle, knob-drag, eq-drag, views, library-large |
| External HTTP | `scripts/perf/recording-proxy.py` | launch update check |
| Android | `scripts/perf/run-android.sh` | cold start, emulator API 37 |
| Hardware | `scripts/perf/run-hardware-readonly.sh` | USB read-only, 600 s |
| Transport stability | `scripts/perf/chaos-proxy.py`, `run-chaos.sh` | five link modes + reconnect cycles |
| Upload memory | `scripts/perf/run-upload.sh` | 2 MiB synthetic PNAM |
| Microbenchmarks | criterion benches | snapshot views, node store |

### 2.2 Host and environment

| Field | Value |
| --- | --- |
| Host | `cachyos-x8664` |
| OS | CachyOS, Linux 7.3.8-1-cachyos, x86_64 |
| CPU | AMD Ryzen 9 7900X, 12 cores / 24 threads |
| RAM | 62.4 GiB |
| Rust | 1.100.0 |
| Display | live `:0` desktop, shared and noisy; **Xvfb unavailable** |
| Device | deterministic 2.4.4 simulator over TCP |
| Hardware | pedal, firmware 2.5.3, USB, read-only |
| Android | Pixel_10_Pro API 37 emulator, APK 0.9.3 (older than source) |

### 2.3 Statistical honesty

- Process-tree metrics have 60 samples per 60 s run and use medians.
- Startup spans, UI scenarios and external request counts are **n=1**.
- The desktop runs share the live desktop; absolute CPU/RSS drift between
  sessions. The valid CPU/RSS comparison is the same-session rebuild control
  described in §4, not the committed baseline's absolute numbers.
- Microbenchmarks use criterion sample size 10; ±5% is noise on this host.
- A number is only compared to a run captured with the same display mode,
  duration, device fixture and host.

Full method and baseline tables: [`docs/PERFORMANCE.md`](PERFORMANCE.md) and
[`scripts/perf/baseline/cachyos-x8664/2026-12-12.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12.json).

---

## 3. Baseline before optimisation

Captured at `6695ae5` (2026-12-12) on the host above.

### 3.1 Startup (one observation, ms)

| Scenario | Window ready | First snapshot | Bootstrap complete |
| --- | ---: | ---: | ---: |
| s1, no device | 157 | — | 505 |
| s2, simulator | 161 | 516 | 847 |
| s3, simulator | 155 | 511 | 842 |
| s11, USB hardware | 143 | 589 | 915 |
| Android cold | — | — | `am start -W` total 317 |

These are setup milestones, not first paint.

### 3.2 Idle desktop (medians)

| Scenario | RSS | PSS | CPU (% one core) | FDs | Threads |
| --- | ---: | ---: | ---: | ---: | ---: |
| s1, no device | 591.2 MiB | 330.2 MiB | 0.50% | 174 | 93 |
| s2, just connected | 612.8 MiB | 350.6 MiB | 4.35% | 171 | 83 |
| s3, idle connected | 622.2 MiB | 359.7 MiB | 4.23% | 171 | 83 |
| s11, USB hardware | 647.9 MiB | 386.3 MiB | 3.53% | 173 | 83 |

The absolute s2/s3 CPU values above were captured under a lighter desktop
state than later runs; see §4.1 for the controlled comparison.

### 3.3 Idle network

| Scenario | RX median | TX median | Contents |
| --- | ---: | ---: | --- |
| s1 | 7,482 B | 1,050 B | launch update check |
| s2 | 574,143 B | 1,484 B | update check + simulator traffic |
| s3 | 574,142 B | 1,484 B | steady-state simulator link |
| s11 | 0 B | 0 B | USB serial is not TCP |

### 3.4 UI interaction (5 s, n=1)

| Scenario | Commits | Commit time | Long tasks |
| --- | ---: | ---: | ---: |
| idle | 11 | 308.3 ms | 0 |
| knob-drag | 227 | 1,558.5 ms | 0 |
| eq-drag | 101 | 600.7 ms | 0 |
| views | 23 | 472.9 ms | 6 (max 119 ms) |
| library-large | 126 | 528.2 ms | 0 |

### 3.5 Hardware read-only baseline

600 seconds over USB, firmware 2.5.3: 588 samples; RSS settled from 619 MiB at
10 s to 664 MiB at 600 s; PSS 358 → 403 MiB; FDs/threads flat from 30 s
(173/83). The read-only marker was present and no write was attempted.

---

## 4. Plan 2 — core and UI improvements

### 4.1 Snapshot and revision correctness

Before: every 500 ms poll emitted a full `device://snapshot` (≈22 KB), even
when only meters moved. The UI reverse-mapped the whole snapshot and rebuilt
views.

Changed:

- Node store tracks value changes and changed paths (`8302ece`, `1c6fa5a`).
- Meter values are separated from board state (`6cdf66f`).
- Full snapshots are emitted only when non-meter state changes (`9fdc477`,
  `2937693`).
- The UI early-outs on an unchanged applied revision and rolls back failed
  preset bumps (`8546671`).
- Poll timing is recorded after I/O; the actor no longer sleeps through a
  poll (`465d4cb`).
- Hidden windows poll every 5 s, browse every 30 s, and emit nothing
  (`72bb894`, `58d0db9`). Showing the window forces one full browse and
  snapshot. On Wayland the WebView visibility bridge does not fire; that
  limitation is documented, not claimed as fixed.

Measured, s3, 60 s idle, instrumented control vs Phase 1 (`58d0db9`):

| Metric | Before | After | Delta |
| --- | ---: | ---: | ---: |
| Poll ticks/min | 120 | 120 | 0% |
| `device://snapshot`/min | 120 | 0 after connect | −100% |
| `device://meters`/min | 0 | 120 | new |
| Snapshot payload | 22,152 B | 22,152 B (connect only) | — |
| Meter payload | — | 44 B | — |
| Event payload/min | 2,658,240 B | 5,280 B | **−99.8%** |
| Device TCP RX/TX | 1,111,768 / 1,882 B | same | 0% |

The event payload is local IPC payload length, not Tauri framing overhead.

### 4.2 One-pass view and browse construction

Before: `library_lists` repeatedly scanned capture lists; `midi_view` did
repeated controller/target lookups; browse rows were parsed into a temporary
structure and merged into the store.

Changed:

- `library_lists` builds all four lists and cross-references in one pass.
- MIDI targets and preset references are indexed once (`08a3e0c`).
- Chain views are built once per snapshot (`d709fca`).
- Browse responses are parsed into a fresh store once (`3a9380e`).
- Fallback probes are skipped/limited when `read root` only acknowledges
  (`fa4fa40`, `036ee72`).

Same-fixture criterion results:

| Benchmark | Before | After | Delta |
| --- | ---: | ---: | ---: |
| `library_lists` | 41.284 µs | 22.271 µs | **−46.1%** |
| `midi_view` | 297.18 µs | 175.62 µs | **−40.9%** |
| `capabilities` | 2.0594 µs | 2.0928 µs | +1.6% (noise) |
| `serialize_snapshot` | 39.819 µs | 40.943 µs | +2.8% (noise) |

### 4.3 Edit locality and refresh coalescing

Before: any control edit rebuilt the whole snapshot/UI; overlapping refresh
responses could apply out of order; each block editor was fetched
sequentially.

Changed:

- Control edits update only the edited block (`3699729`).
- Block editors are fetched in parallel (`6dba56e`).
- Refreshes are coalesced and stale responses discarded (`500e24b`).
- Pending local writes are overlaid onto refreshes (`9b69501`).
- Refresh dedupe is guarded across sessions and the overlay is shared
  (`2e24d9c`).
- Durable request tokens replace unordered hash comparisons (`11adbec`).

The test suite includes stale-response, generation, pending-overlay and
edit-locality cases. One known minor remains: a refresh that applies existing
conflicts before a shared overlay can drop a >250 ms pending master/EQ conflict.

### 4.4 React subscription and render work

Changed:

- Shell components subscribe to primitive slices instead of the whole store
  (`0e61dc8`); StatusBar has a bail-out test (`58e95e2`).
- Pedal shells are memoised with stable sortable props/ids and a stable pending
  set (`280fbc7`, `a85a0f9`, `060c7ba`, `acae32e`).
- The meter rAF loop no longer restarts on every 2 Hz update; EQ curves are
  memoised on band values (`fc88144`).
- Dialogs are lazy-loaded and icons are no longer all preloaded (`c31b97a`).
- Listeners, timers and coalesced writes are cleaned up (`d668254`).

Measured (Phase 2 checkpoint, 5 s unless noted):

| Metric | Plan 1 baseline | Phase 2 | Delta |
| --- | ---: | ---: | ---: |
| Idle commit time (10 s) | 99.9 ms | 31.2 ms | **−69%** |
| Idle commits (10 s) | 21 | 20 | −1 |
| Knob-drag commit time | 1,494 ms | 1,350 ms | **−10%** |
| Knob-drag commits | 228 | 220 | −4% |
| EQ-drag commit time | baseline 600.7 ms | 604 ms | noise |
| EQ-drag long tasks | 0 | 0 | — |
| Idle commit time (5 s) | 308.3 ms | 50.0 ms | **−83.8%** |
| `library_lists` | 41.284 µs | 22.271 µs | −46.1% |
| `midi_view` | 297.18 µs | 175.62 µs | −40.9% |

The Phase 1 checkpoint saw a single 126 ms knob long task and +5.9% knob commit
time on an unchanged path; this is treated as one-run noise, not a regression
or a win. Phase 2's final knob row is the delivered memoisation result.

### 4.5 Startup path

- Keyring and serial-port enumeration moved off the launch path (`2c845e1`,
  `8b98b64`).
- Release update checks are shared/deferred.
- Dialogs and icons are split out of the initial bundle.

The startup markers were **not recaptured in a clean post-change baseline**.
The Phase 1 run showed window-ready / first-snapshot / bootstrap at
202 / 557 / 890 ms vs the control's 211 / 568 / 935 ms (n=1, noise). No
load-time improvement is claimed from those numbers.

### 4.6 Controlled desktop A/B

Because absolute desktop numbers drifted between sessions, the valid Phase 1
comparison rebuilds the pre-change commit (`6695ae5`) and runs it under the
same desktop state as `58d0db9`:

| Metric | `6695ae5` control | `58d0db9` | Delta |
| --- | ---: | ---: | ---: |
| CPU (% one core) | 30.75% | 26.84% | **−12.7%** |
| CPU (% machine) | 1.28% | 1.12% | −12.5% |
| RSS median | 689,186 KiB | 669,146 KiB | **−2.9%** |
| PSS median | 414,906 KiB | 393,414 KiB | **−5.2%** |
| Context switches | 25,023 | 22,062 | **−11.8%** |
| FDs / threads | 173 / 83 | 173 / 83 | 0% |
| TCP RX / TX | 576,162 / 1,490 B | 576,162 / 1,490 B | 0% |

The committed baseline's 4.35%/4.23% CPU values are not comparable to these
runs; rebuilding the baseline commit today reproduces the higher CPU. This is
recorded as a reproducibility warning, not a Phase 1 regression.

---

## 5. Plan 3 — transport, discovery, external HTTP and transfers

### 5.1 Transport and reconnect

Changed:

- TCP EOF is classified as `ConnectionClosed`; a dead socket no longer spins
  through request timeouts (`de530a1`).
- Socket writes have a 3 s deadline; keepalive is 15 s idle / 5 s interval
  (`de530a1`, `463caef`).
- Serial writes no longer flush after every command; read timeouts are cached
  (`aeb7b88`).
- Auto-connect probes candidates by name under a 20 s total budget, restores a
  remembered password, reports the fully refreshed node count, and rejects a
  port that never answers (`a80d1f9`, `320f154`).
- Reconnect backoff has 0–199 ms jitter and, after three failed attempts,
  rediscovers before restoring the old target (`a80d1f9`, `320f154`).
- A failed manual connect no longer tears down the current session
  (`525718d`); the UI keeps that session after a connect-IPC failure
  (`34162e8`, `0dc3702`).

### 5.2 Discovery and BLE

Changed:

- One mDNS daemon is reused for the process lifetime; a failed start is retried
  on the next scan; results are deduped by host:port; scans exit after the
  first valid pedal plus a 250 ms grace window (`d50ad50`, `320f154`).
- The daemon shutdown is awaited on app exit (`320f154`, `34162e8`).
- BLE chunking never exceeds the negotiated payload, fixing MTU 21–22
  (`71203a7`).
- BLE scanning is a single unfiltered pass with client-side filtering instead
  of a filtered scan followed by a full fallback scan (`9244a3e`).

No mDNS/BLE byte-count baseline exists; the change is verified by tests and by
the absence of repeated daemon/scan construction in the path.

### 5.3 Android lifecycle

Changed:

- Backgrounding now sends a real paused state; the actor stops polling,
  browsing and reconnect timers until resume (`320f154`).
- The multicast lock is released on pause and reacquired on resume
  (`547efa0`).
- TONE3000 foreground state is exchanged on pause/resume.
- Resume performs one full refresh.

The Android APK on the emulator is 0.9.3, older than the 0.9.6 source; the
Android baseline therefore characterizes the older APK and cannot validate the
new pause path on a device. Emulator/adb validation of the pause change was not
run in this workspace.

### 5.4 TONE3000 HTTP

Changed:

- Downloads use a dedicated client with no total-request timeout, a 30 s
  header/body idle deadline, a streaming size cap, and a `.part` file written
  directly to disk (`d97f046`, `320f154`, `525718d`).
- A2 model errors no longer silently fall back to A1; the error propagates and
  a regression test covers it (`d97f046`).
- Model lists page until a short page (`525718d`).
- Catalog requests are deduped in flight (`a68cd4b`).
- Auth checks allow both `tone3000.com` and `www.tone3000.com` for bearer
  forwarding (`525718d`).
- Only retryable errors retry: `RateLimited`, HTTP/IO and 5xx; a 403 is not
  retried (`38c76de`, `f8e27ea`, `525718d`).
- Token refresh is single-flight; only the token that failed is cleared; a
  token-endpoint 401/403 marks reconnect, while a 5xx stays transient and
  retryable even if its body says `invalid_grant` (`64a412a`, `320f154`,
  `34162e8`, `0dc3702`).
- Flow polling stops when no flow is pending (`6e38805`).
- Avatar CSP allows the TONE3000 asset hosts (`38c76de`).

External TONE3000 traffic was **not re-measured** through the recording proxy:
the scenarios need an interactive account and client ID. The launch update
check remained one `CONNECT` to `api.github.com` (1,107 B out / 7,659 B in,
HTTP 200).

### 5.5 Frame, decode and bundle caps

Changed:

- `FrameBuffer` is capped at 8 MiB and clears its overflow state after
  reporting it, so one oversized response cannot poison later reads
  (`f8e27ea`, `320f154`).
- Gzip model decode is capped to the target slot (`f8e27ea`).
- IR decode stops after 2048 samples instead of reading the whole WAV
  (`f8e27ea`).
- Preset-bundle dependencies are moved out of the loaded archive instead of
  cloned; the archive has a 16 MiB cap and per-entry checks
  (`525718d`).
- `scan_captures` precomputes lowercase sort keys
  (`525718d`).

### 5.6 Upload memory and progress

Changed:

- Upload chunks now store raw compressed/raw bytes; hex encoding happens per
  chunk at send time rather than retaining a second full copy. The final
  model chunk and marker still produce the exact legacy wire values
  (`cad9525`).
- The padded model buffer is dropped before chunking (`38c76de`,
  `cad9525`).
- Upload progress is emitted at most every 100 ms unless the integer
  percentage changes; the final ACK is always emitted (`38c76de`).
- Upload and download files are bounded and validated against slot sizes.

Measured with `scripts/perf/run-upload.sh --size-mib 2 --kind pnam` against the
simulator:

| Metric | Value |
| --- | ---: |
| Fixture | 2,097,152 B PNAM |
| Peak RSS | 22,252 KiB |
| Result | PASS |

There is no pre-change RSS capture for the same fixture, so the reported win
is structural (no hex copy; unit test enforces prepared buffers below one
payload plus metadata) plus an absolute memory number, not a percentage.

### 5.7 Chaos and stability matrix

Added:

- `scripts/perf/chaos-proxy.py`: pass, latency, loss, blackhole and half-open
  modes; per-direction byte counts; clean SIGTERM summary; self-test covering
  all modes.
- `scripts/perf/run-chaos.sh`: runs the five-mode matrix against the simulator,
  asserts connected/refused outcomes, then drops/restores the link repeatedly.
- `scripts/perf/chaos-stability.py`: records reconnect latency, FDs, threads
  and RSS.

Committed result (simulator, release build, 2026-12-12):

| Check | Result |
| --- | --- |
| pass / latency / loss | connected and sampled |
| blackhole / half-open | refused as expected, no hang |
| Proxy bytes, pass mode | 216,340 B target→client |
| Reconnect cycles | 10/10 within 30 s bound |
| Reconnect latency | 168–527 ms, median 338 ms |
| FD / thread max | 241 / 88 |
| RSS during cycles | 401,908–748,444 KiB |

The later 50-cycle smoke run (temporary driver, 3 s settle) also completed
50/50 with ~2.8 s median; it is not committed and is not part of the evidence
table above.

### 5.8 CI and nightly

- `.github/workflows/perf.yml` runs the browser performance budgets, UI replay
  scenarios, a 60 s desktop simulator scenario, benchmark compilation, and the
  chaos self-test; it uploads results and fails when artifacts are missing.
- It is trend data, not a hard absolute performance gate.

---

## 6. What did not change

These are deliberate non-changes, important for interpreting the report:

- **Device wire traffic.** Poll/browse cadence and commands are unchanged; the
  s2/s3 TCP bytes match the control exactly. The 99.8% saving is local IPC/UI
  payload, not device bandwidth.
- **Upload wire bytes.** Chunk encoding is produced on demand; the tests assert
  the exact legacy name, data and marker values.
- **Device protocol/state semantics.** Save, undo, preset and conflict
  behaviour were not altered. The one deferred edge is slow-write conflict
  ordering.
- **Hardware state.** No write/upload/save/delete/move/Wi-Fi-credential
  operation was sent to a pedal.

---

## 7. Verification

Run at the final commit unless noted:

- Full Rust workspace: `cargo test --workspace --no-fail-fast` — all green
  (desktop 68 passed, 3 ignored; device 87; protocol 81; tone3000 23; upload
  13; preset-bundle 8; the transport suite is green under the feature sets the
  workspace enables).
- UI: TypeScript build and `vitest run` — **384 passed / 52 files**.
- Formatting: `cargo fmt --all -- --check` clean.
- Clippy: workspace all-targets completes with one pre-existing `stomp-sim`
  loop-index warning; no new warning from this work.
- Harness self-tests: `run-desktop.sh --self-test`, `sample-proc.py
  --self-test`, `compare.mjs --self-test`, `chaos-proxy.py --self-test` pass.
- Characterization fixtures remain strict; the only loosened assertion is the
  expected `Api | Server` match for a 5xx, which still asserts no A1 fallback.
- Release binaries built with `--features custom-protocol`; simulator and CLI
  release builds also used by the harness.

The measurement harness deliberately records failures as failures: failed UI
runs are rejected by the baseline tool, the desktop sampler exits non-zero on
early process exit, and read-only hardware runs fail closed without the
`perf:readonly-on` marker.

---

## 8. Safety and constraints

- **Hardware was read-only.** The only physical-pedal run was 600 s of USB
  connect, poll, browse and snapshot on firmware 2.5.3. The app ran with
  `STOMPSTATION_READONLY=1`; every write command is denied before reaching the
  device, and the run asserts `perf:readonly-on` and the absence of
  `perf:readonly-blocked`.
- All upload/write/chaos testing used the deterministic simulator on loopback.
- No new runtime dependency was added; the only dependency-feature change was
  enabling Tokio's `fs` feature for streamed downloads.
- The generated `apps/desktop/src-tauri/gen/schemas/acl-manifests.json`
  modification predates this work and was left untouched.

---

## 9. Limitations

1. **Shared, noisy desktop.** Xvfb is unavailable on this host, so desktop
   runs share `:0`. Absolute CPU/RSS numbers are directional; only the
   same-session A/B is a controlled comparison.
2. **n=1 for startup, UI scenarios and external requests.** Process-tree
   metrics are the only ones with 60 samples.
3. **Simulator, not pedal, for s1–s3 and chaos.** The simulator is
   deterministic but does not model serial/Wi-Fi latency or radio loss.
4. **No post-change startup baseline.** Keyring/serial lazy loading is
   implemented, but startup markers were not recaptured cleanly; no load-time
   win is claimed.
5. **Wayland hidden-window pacing is inert.** The WebView visibility bridge
   never fires under this KWin/Wayland setup. Hidden pacing works on X11 and is
   documented, not claimed for Wayland.
6. **Android validation gaps.** The emulator APK is 0.9.3, not the changed
   0.9.6 source; the pause/multicast changes were not validated on a device.
7. **External TLS is opaque.** The recording proxy sees CONNECT authority and
   raw bytes only.
8. **TONE3000 traffic was not re-measured.** The download/catalog changes are
   test-covered but lack an end-to-end byte/time measurement with a real
   account.
9. **Upload memory has no before capture.** The absolute 22,252 KiB and the
   no-hex-copy unit evidence are reported; a percentage delta is not invented.
10. **No full S1–S7 or upload/export/import matrix rerun.** The committed
    baseline remains the reference for those scenarios.

---

## 10. Remaining work

Deliberately deferred; not claimed as complete:

- Upload file preparation and the one-entry prepared cache still run on the
  actor thread.
- Preset-bundle upload streaming/copy work is not implemented.
- The slow-write (>250 ms) refresh conflict-ordering edge remains.
- Knob/PresetRail row memoisation and RAF-batched EQ writes remain deferred
  from Plan 2.
- TONE3000 external traffic needs an interactive-account measurement run.
- Android emulator/device validation of the pause/multicast changes.
- A clean-tree startup baseline and a full S1–S7 matrix rerun.
- A hardware soak longer than 10 minutes to judge the recorded ~4% RSS rise.

---

## 11. Reproduction

```bash
# Tests
cargo test --workspace --no-fail-fast
cd apps/desktop/ui && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run

# Microbenchmarks
cargo bench -p stomp-device --bench snapshot -- --sample-size 10
cargo bench -p stomp-protocol --bench nodes -- --sample-size 10

# Desktop scenarios (build once with the embedded UI)
pnpm --dir apps/desktop/ui build
cargo build --release --features custom-protocol -p stompstation-desktop
cargo build --release -p stomp-sim
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
scripts/perf/run-desktop.sh --scenario s3 --duration-ms 60000 --short

# UI replay
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000

# Compare
node scripts/perf/compare.mjs --self-test
node scripts/perf/compare.mjs \
  --before scripts/perf/baseline/cachyos-x8664/2026-12-12.json \
  --after  scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json \
  --allow-mismatch

# Stability and upload memory
python3 scripts/perf/chaos-proxy.py --self-test
scripts/perf/run-chaos.sh --duration-ms 10000 --reconnect-cycles 10
scripts/perf/run-upload.sh --size-mib 2 --kind pnam
```

Results land in `scripts/perf/results/` (git-ignored except the committed
summary JSONs cited here).

---

## 12. Evidence and commit traceability

### 12.1 Stored evidence

- [`docs/PERFORMANCE.md`](PERFORMANCE.md) — baselines, phase notes, method.
- [`scripts/perf/baseline/cachyos-x8664/2026-12-12.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12.json)
  — committed baseline and hardware read-only run.
- [`scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json)
  — Phase 1 checkpoint.
- [`scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1-control.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1-control.json)
  — same-session control.
- [`scripts/perf/results/chaos-matrix-20261212T234434Z.json`](../scripts/perf/results/chaos-matrix-20261212T234434Z.json)
  — five-mode matrix.
- [`scripts/perf/results/chaos-reconnect-20261212T234434Z.json`](../scripts/perf/results/chaos-reconnect-20261212T234434Z.json)
  — reconnect stability.
- [`scripts/perf/results/upload-pnam-2mib-20261212T234740Z.json`](../scripts/perf/results/upload-pnam-2mib-20261212T234740Z.json)
  — upload peak RSS.
- SDD ledgers under `.superpowers/sdd/2026-12-12-performance-*` (local,
  git-ignored) — per-task reviews, rulings and deferred items.

### 12.2 Commit groups

**Plan 1 — harness (`4711ef1..4b7172c`, 13 commits)**

- `e3fa63a` node fixture and read-only dump
- `7dd94ff`, `f94f3e6` criterion microbenchmarks
- `964708b`, `5262b83` UI replay harness
- `f0b7a14`, `3bb5fef` desktop sampler/runner and gates
- `a9d83c5` external recording proxy
- `1226b4b` Android sampler
- `dd0bf03`, `6695ae5` characterization fixtures
- `7b09857` baseline/comparison tooling
- `4b7172c` harness hardening

**Plan 2 — core/UI (`8302ece..ae1482a`, 37 commits)**

- Snapshots/revisions/meters: `8302ece`, `1c6fa5a`, `fa4fa40`, `036ee72`,
  `9fdc477`, `2937693`, `6cdf66f`, `8546671`
- One-pass views/browse: `d709fca`, `08a3e0c`, `3a9380e`
- Poll/tuner/hidden pacing: `465d4cb`, `c39119f`, `72bb894`, `58d0db9`
- Edit locality/refresh: `42a47d9`, `bc1c2c5`, `11adbec`, `3699729`, `6dba56e`,
  `500e24b`, `9b69501`, `2e24d9c`
- React/memo/startup: `0e61dc8`, `58e95e2`, `280fbc7`, `fc88144`, `2c845e1`,
  `a85a0f9`, `060c7ba`, `acae32e`, `8b98b64`, `c31b97a`, `d668254`,
  `ae1482a`
- Checkpoints: `387f941`, `5b7aaae`

**Plan 3 — transport/network/memory (`de530a1..0dc3702`, 27 commits)**

- TCP/serial/BLE/MDNS/Android: `de530a1`, `aeb7b88`, `71203a7`, `463caef`,
  `a80d1f9`, `d50ad50`, `547efa0`, `9244a3e`, `320f154`
- TONE3000/auth/catalog: `d97f046`, `64a412a`, `38c76de`, `a68cd4b`,
  `525718d`, `6e38805`, `34162e8`, `0dc3702`
- Caps/transfer/upload: `f8e27ea`, `cad9525`
- Chaos/nightly/report: `506755a`, `c0cecf0`, `e68fec5`, `63c57f1`,
  `7fc0a9c`, `a09ddd6`, `9070dd2`

The final commit is `0dc3702`; the branch is not merged or pushed.
