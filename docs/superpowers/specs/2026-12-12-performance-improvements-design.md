# Performance improvements — design

Date: 2026-12-12
Status: proposed
Scope: desktop (Windows/Linux/macOS) and Android apps, Rust core, Tauri shell,
React UI.

## Intent

Make StompStation faster and lighter without changing what it does: lower load
time, CPU, memory, device-link and external network use, and make the UI and
device connection more responsive and stable. Ship only changes that preserve
user-visible behaviour, protocol behaviour, and persisted state semantics.

The work is measurement-led. Every optimisation phase starts from a committed
baseline and ends with a re-measured comparison, so the before/after numbers are
real rather than inferred.

## Goals

- Reduce cold-start time to an interactive board on desktop and Android.
- Reduce idle CPU and wakeups while connected (currently a full view-model
  rebuild, hash, clone and ~20 KB event every 500 ms).
- Reduce UI render work: no whole-tree re-render on every poll or knob tick.
- Reduce device-link traffic and parsing cost while preserving the current
  external-change detection latency.
- Improve connection stability: fail fast, reconnect reliably (including IP
  changes), survive half-open links, and stop wasting radio when backgrounded.
- Reduce peak memory in uploads, downloads, preset bundles, and protocol
  buffering.
- Reduce external HTTP requests and bytes for TONE3000 downloads, catalog
  traffic, and update checks.
- Leave a repeatable performance harness, committed baselines, and CI/nightly
  regression gates behind.

## Non-goals

- No new features or UI redesigns.
- No protocol changes that the pedal can observe (same commands, same payloads
  on the wire, same write ordering).
- No changes to preset/undo/dirty/conflict semantics.
- No change to external-change detection latency while the board is visible.
- No hardware write testing: per `docs/DEVICE_SAFETY.md` the available pedal is
  read-only for this work. All write/upload/throughput scenarios run against
  the simulator; hardware coverage is limited to connects, discovery, reads,
  and idle polling.

## Anti-goals

- A change that makes the app feel snappier by hiding work (e.g. dropping
  snapshots that carry external changes, or delaying a write).
- Optimising a path that the measurements show is not hot.
- "Fixing" a timing bug by changing user-visible timing or retry semantics.
- Rewriting the actor or the store wholesale to chase a ceiling we have not
  measured.

## Constraints

- Existing test matrix must stay green: Rust tests, Vitest, UI, startup,
  mobile, a11y, keyboard, states, visual baselines, simulator smoke.
- Functional equivalence is a hard gate, proven by characterisation tests
  written *before* the refactor (see "Equivalence").
- Hardware is read-only: connect over Wi-Fi/USB/BLE, browse, poll, discover,
  scan, and capture snapshots. No capture uploads, no save/rename/delete/move,
  no Wi-Fi credential writes, no firmware paths.
- Desktop and Android both ship; Linux is the primary automated benchmark host.
  Windows/macOS get correctness coverage and manual spot checks, not a
  committed baseline.
- No new runtime dependencies for shipping code. Test-only benchmark
  dependencies are fine.

## Current state (what the code does today)

Measured/observed on 2026-12-12; browser perf smoke: startup 675 ms, FCP 28 ms,
2,209 DOM nodes, 7.4 MiB JS heap, 0 growth over 3 s.

### Idle connected path (largest steady cost)

- Actor polls every 500 ms; on TCP a full `browse root` runs every 2 s
  (`apps/desktop/src-tauri/src/actor.rs:36-37`).
- Every successful poll calls `Device::state()` (whole view-model rebuild) and
  then `emit_snapshot` (`actor.rs:662-666`). On hardware that is 688-694 nodes,
  12 chain blocks, 14 available blocks, 60 presets, 190 capture slots.
- The rebuild repeats work: chain slots are computed for slots, blocks and
  available blocks; `chain_blocks` serialises a `BlockEditor` per block to get
  `control_revision`; `midi_view` builds the MIDI target index and
  `link_targets` builds it again; `library_lists` scans all slots/references
  per list. Rough estimates: ~65 block-editor builds and ~50k node visits per
  snapshot (`crates/stomp-device/src/device.rs:3040-3090`,
  `crates/stomp-protocol/src/router.rs:311-352`,
  `crates/stomp-device/src/snapshot.rs:364-510`,
  `crates/stomp-device/src/midi.rs:142-210`).
- `snapshot_signature` clones the snapshot, zeroes meters, serialises the whole
  clone to JSON, hashes it, then `emit_snapshot` clones again into
  `last_snapshot` and serialises again for the Tauri event
  (`actor.rs:541-553`, `1923-1927`).
- The UI applies every event; `applyDeviceSnapshot` has no unchanged-revision
  early-out and replaces `master`, `input`, `eq`, `lists`, `meters`, `midi`,
  `availableBlocks`, `emptySlots`, `connection` and `save` with new references
  even when content is identical
  (`apps/desktop/ui/src/stores/useAppStore.ts:4223-4504`). Wide selectors and
  no `React.memo` make this a tree-wide render at 2 Hz.
- `Device::state()` is built twice on connect/install/refresh paths
  (`actor.rs:646-666`, `1237-1239`).

### Editing path

- `setControl` deep-clones the entire board for undo on every pointer commit
  (every ~24 ms during a drag) before checking whether an undo entry is needed,
  then rewrites every block object and every control
  (`useAppStore.ts:2119-2198`, `293-304`, `demoDevice.ts:704-719`).
- High-frequency control writes return a full `RustSnapshot` that the UI
  discards; each response is another whole state build and ~20 KB serialise.
- `snapshotOf` is also unconditional in `setMaster`, `setEqBand`,
  `setPresetColor`; `pending` cleanup timers notify subscribers even when the
  entry was already removed (`useAppStore.ts:2199-2203`, `2826-2896`,
  `2973-2995`).
- EQ graph draws 280 points per band plus a combined curve, recomputing ~2,240
  biquad responses per render, with no memo; `MiniEq` recomputes 120 points per
  parent render (`EqGraph.tsx:77-91`, `202-210`,
  `AmpRoomView.tsx:21-34`). EQ dragging writes at raw pointer rate and
  parametric EQ writes frequency and gain as two separate state/IPC passes.
- A full refresh is an N+1 storm: one snapshot then one sequential
  `selectBlock` per block (10-13 IPC round-trips), with no in-flight dedupe or
  stale-response guard (`useAppStore.ts:646-669`, `4127-4204`).

### Load path

- `AppState::default()` constructs `Tone3000Service`, which loads the OS keyring
  and builds the HTTP client before Tauri setup
  (`apps/desktop/src-tauri/src/state.rs:19-26`,
  `tone3000.rs:108`).
- `get_bootstrap` enumerates serial ports synchronously on the main thread
  (`commands.rs:123-163`).
- Launch fires a GitHub release check (no cache, `cache: 'no-store'`), and
  Settings→About fires another on every mount (`App.tsx:123-129`,
  `lib/updates.ts:107-148`, `SettingsView.tsx:369-375`).
- Bundle: initial preloaded JS is ~208 KB gzip (index + radix + dnd + icons),
  CSS ~32 KB gzip, fonts ~296 KiB across 12 woff2 subsets. Modals/drawers are
  eagerly imported; all lucide icons are forced into one eager chunk
  (`vite.config.ts:30`).

### Device connection / stability

- TCP EOF returns `Ok(0)` ("no data"), so a closed socket busy-spins inside
  `read_frame` until the request timeout instead of reporting
  `ConnectionClosed` (`crates/stomp-transport/src/tcp.rs:78-97`,
  `crates/stomp-device/src/device.rs:652-681`).
- No write deadline on TCP or serial; the single actor can block indefinitely
  on one wedged write (`tcp.rs:71-76`, `serial.rs:44-51`,
  `actor.rs:581-591`).
- `last_poll`/`last_browse` are recorded before blocking I/O, so a slow browse
  is immediately due again and can run back-to-back (`actor.rs:646-660`).
- `refresh_full_state` runs the ~17 s fallback path even when `read root`
  succeeded, because it checks `browsed == 0` instead of `received`
  (`device.rs:584-644`).
- Auto-connect opens every mDNS result, up to 8 serial ports and BLE devices
  synchronously; one wrong serial port can cost ~20 s in the worst case and the
  UI cannot cancel (`actor.rs:1038-1174`, `device.rs:529-644`).
- Reconnect only retries `last_target`; an IP/DHCP change is retried forever
  with no rediscovery (`actor.rs:1273-1308`). Backoff has no jitter.
- mDNS creates a daemon/socket per scan and does not await shutdown; boot,
  connection sheet and Settings can scan independently
  (`discovery.rs:77-126`). BLE scans twice (filtered then unfiltered) under a
  global lock; `write_chunk_size` can return 20 bytes for MTU 21-22 where only
  18-19 fit (`ble.rs:20-23`, `162-222`).
- No visibility handling: polling continues at 2 Hz while the window is
  hidden or the Android activity is paused; Android holds a process-wide
  multicast lock until destroy (`MainActivity.kt:49-57`, `138-142`).
- No TCP keepalive; half-open links rely on three poll strikes, which a slow
  browse can stretch to ~12 s.

### External network

- TONE3000 download uses one 20 s total timeout covering body read, and checks
  the size only after buffering the whole file; the Tauri bridge copies the
  buffer again and `fs::write`s it whole
  (`crates/stomp-tone3000/src/client.rs:28-36`, `279-291`,
  `apps/desktop/src-tauri/src/tone3000.rs:498-529`,
  `crates/stomp-tone3000/src/store.rs:19`).
- Tone detail swallows A2 errors and falls back to A1, so one failure can cost
  2 × 20 s; the UI retries any error (including 401/404/429) six times with
  increasing delays (`client.rs:108-117`, `Tone3000View.tsx:521-538`).
- Token refresh is cancelled at 5 s even though the HTTP client allows 20 s;
  transient 5xx during refresh is reported as "session expired"; concurrent
  401s can clear a freshly refreshed token (`tone3000.rs:310-322`, `611-669`).
- Tone3000 mount/resume runs 12-step fixed IPC polling loops even with no flow;
  desktop focus dispatches resume work repeatedly (`Tone3000View.tsx:578-708`,
  `786-801`). Catalog requests have a memory cache but no in-flight dedupe.
- Update checks: no ETag/conditional request, no shared promise/TTL, About
  refetches on every mount; the launch toast retry is unbounded while another
  toast is visible.

### Memory and transfers

- Uploads read the whole file twice (preflight then begin), validate/parse the
  model twice, and hold raw + padded + gzip + two hex representations at once;
  a 2 MiB incompressible PNAM peaks around 10 MiB (`actor.rs:1336,1366`,
  `crates/stomp-upload/src/lib.rs:480-509`).
- Downloads, preset export/import and Tone3000 writes buffer whole files;
  gzip decode has no output cap; `FrameBuffer` has no response-size cap;
  `import_bundle` clones every dependency.
- IR decoding scans the whole WAV even after the first 2048 frames are
  collected; `scan_captures` allocates lowercase keys inside the sort
  comparator.

### Bugs found during the survey (behaviour-neutral fixes)

These are in scope, each with a regression test:

1. TCP EOF busy-spin (above).
2. Browse fallback runs despite a successful `read root`.
3. Poll/browse timestamps recorded before I/O.
4. `Actor::snapshot()` resets the poll error strike counter without device I/O,
   postponing connection-loss detection (`actor.rs:1310-1315`).
5. BLE chunk size floor invalid for MTU 21-22.
6. `tuner_close` sleeps 80 ms on the actor thread (`actor.rs:1742`).
7. Update-check toast retry unbounded; About check not shared/cached.
8. CSP allows only two TONE3000 image hosts while the client accepts any
   absolute avatar URL (`tauri.conf.json:29`, `client.rs:460-463`).
9. `applyDeviceSnapshot` never updates `slotRow`/`slotCol` when chain order is
   unchanged, leaving stale positions after an external move.
10. `refreshDevice` captures `current` before `await`, has no generation guard,
    and does not overlay pending writes, so a late response can overwrite newer
    optimistic state.
11. Event-listener cleanup race: unmounting before `startDeviceEvents()`
    resolves leaks listeners; a partial registration failure leaks earlier
    listeners (`App.tsx:137-148`).
12. `disconnect` does not cancel coalesced writes; a 50 ms timer can fire
    against a closed session (`ipc/client.ts:493-545`).
13. Connect failure discards the previous target/reconnect state; disconnect
    leaves `last_snapshot` stale (`actor.rs:1013-1019`, `1243-1252`).
14. `open_bluetooth_settings` spawns a child and never reaps it
    (`commands.rs:1014-1030`).
15. Tone3000 page/host and error-classification issues listed above
    (pagination, A1 fallback on error, retry storm, refresh cancellation,
    transient 5xx treated as expired, duplicate restore/catalog fetches).
16. WifiSettings 1.5 s poll can overlap itself and duplicates actor polling.
17. BLE partial-connect cleanup and mDNS shutdown not awaited.
18. `get_tone` ignores pagination beyond 100 models.

## Approaches considered

### A. Measurement-first, staged program (chosen)

Build the harness and baseline first, then optimise in measured order, with an
independent before/after record per phase. Safe subset of C (change-only
emission, separate meters event, section identities) is included where it is
low-risk and measurable.

Trade-off: the first visible wins arrive later, and the harness costs real
effort. In exchange every claim is evidenced, regressions are caught, and each
phase can be reverted independently.

### B. Hotspot-first pass

Fix the obvious costs immediately (snapshot hashing/clones, store identity
churn, EOF busy-spin, upload buffering) using the existing browser perf smoke
plus code reasoning. Fast, but cannot produce the requested CPU/memory/network/
stability before-and-afters, and the smoke passes even with all current
problems.

### C. Data-flow rework

Replace polling with section-level deltas and adaptive polling, and give the UI
per-slice subscriptions. Highest ceiling, but it moves external-change
detection, conflict handling and revision semantics at once. The risk to
"no functionality change" is the highest of the three, and the benefit over A
is not yet proven by measurement.

**Decision:** A, with C's safe subset. If the measurements show that polling
cadence (rather than per-poll cost) dominates, a follow-up design can evaluate
C with the harness in place.

## Design

### P0 — Measurement harness and baseline

Purpose: a repeatable, committed picture of today's behaviour, usable again
after every phase.

#### Scenarios

| ID | Scenario | Platform |
|---|---|---|
| S1 | Cold start, no device (search then sheet) | desktop, Android |
| S2 | Cold start, simulator auto-connect over TCP | desktop |
| S3 | Idle connected 10 min | desktop + Android emulator + read-only hardware (Wi-Fi/USB/BLE) |
| S4 | Interaction: 5 s knob drag, 5 s EQ drag, view switches, tuner open 60 s | UI harness + Android emulator |
| S5 | Library with 240 local files + 190 device slots; Settings→About; connection sheet | UI harness |
| S6 | Upload 2 MiB PNAM / large NAM to simulator; preset export/import; download | desktop + simulator |
| S7 | External: launch update check, repeated About, TONE3000 list/tone/download | desktop |
| S8 | Chaos: 50/200/500 ms RTT, 2% loss, half-open socket, simulator restart, address change, serial unplug/replug (read-only) | desktop |
| S9 | Android lifecycle: background 5 min, resume, rotation | emulator + physical device read-only |
| S10 | Soak: 8 h idle connected (reduced in CI) | simulator; hardware read-only optional |
| S11 | Hardware read-only: mDNS/USB/BLE discovery and connect, 10 min idle read polling, snapshot payload capture | pedal |

#### Metrics

- Startup: process spawn → window visible → first contentful paint →
  bootstrap interactive → board connected. Timestamps from an opt-in
  `STOMPSTATION_PERF_LOG=1` instrumentation path and `performance.mark`.
- CPU: process user+sys time, % of one core, context switches/wakeups; Rust
  subunit timings from criterion.
- Memory: RSS/PSS sampled at 1 Hz (peak, steady, slope over soak), JS heap,
  WebKit/Android WebView process memory, allocation peaks via heaptrack for the
  desktop process and `dhat` inside Rust benches.
- Device link: bytes/packets/s in both directions, polls and browses per minute,
  snapshot and meters event count/bytes, upload chunk count.
- External network: request count, bytes, duration, status codes for GitHub and
  TONE3000, counted by a local recording proxy for the harness.
- UI: long tasks, frame rate during drags, interaction-to-next-paint latency,
  React commit count/duration, DOM nodes, layout shifts.
- Stability: detection time for a dead link, reconnect attempts and success
  time after restart/address change, failed polls, duplicate/stale writes,
  FD/thread counts, panic/error counts, memory slope over soak.
- Android: `am start -W` cold/温 start, `dumpsys meminfo`,
  `dumpsys cpuinfo`, `batterystats` wakeups/wakelocks, `netstats`.

#### Tooling

- `criterion` benches (test-only dev dependency) in `stomp-protocol` and
  `stomp-device` for `Device::state()`, change signature, `NodeStore` merge/get,
  `midi_view`, `library_lists`, and upload prepare/decode. Two node-store
  fixtures: simulator 294-node and hardware-shaped 694-node (generated from the
  simulator plus the committed hardware editor fixture; no live device needed).
- `scripts/perf/` orchestrator:
  - `run.sh` — starts simulator/app under Xvfb, runs a named scenario, writes
    JSONL + summary JSON.
  - `sample-proc.py` — samples RSS, CPU, FDs, threads, context switches.
  - `run-ui.mjs` — Playwright harness that boots the real store against a
    test-only `perf.html` entry (dev-server build) which replays captured
    hardware snapshots at 2 Hz and performs scripted knob/EQ drags; records CDP
    long tasks, heap, frame timing and React Profiler commits.
  - `chaos-proxy.py` — TCP proxy in front of the simulator to inject latency,
    loss, blackhole and half-open states without changing app code.
  - `compare.mjs` — tolerant comparison of two runs (median, noise band,
    reports % deltas) and a Markdown report skeleton.
  - `baseline/` — committed JSON per version/host, with hardware model,
    firmware, OS and build hash.
- Android: extend the existing Appium/CDP script set with a perf scenario that
  launches with `am start -W`, samples `dumpsys`, drives the existing UI flows,
  and records the same JSON shape.
- CI: keep the current fast smoke as a gate. Add a nightly `perf.yml` job on the
  Linux runner that runs criterion + the extended UI harness + a shortened
  soak and uploads artifacts. Absolute baselines (RSS, CPU, startup) are
  captured manually on a named, host-tagged machine and committed with OS,
  hardware, firmware and build metadata; nightly runs are compared against
  them as trend data, not as a hard failure. Hard nightly failures are limited
  to low-noise, deterministic metrics (DOM nodes, heap-growth budget, criterion
  instruction counts where available, the existing smoke thresholds). Once
  several nightly runs establish the noise distribution, stable metrics can be
  promoted to regression gates with explicit noise bands.

#### Equivalence

Written before any refactor and kept as permanent tests. The contract is
deliberately split into what is frozen and what is internal:

**Frozen (must not change):**

- Wire protocol: identical outgoing bytes, ordering, framing and coalescing
  boundaries for every command. No change to what the pedal observes.
- Snapshot content: every pre-existing `DeviceSnapshot` field carries the same
  value as before whenever a snapshot is emitted for the same device state
  (allowing only reviewed, phase-tagged diffs for the behaviour fixes listed
  below). Additive fields are allowed; removals/renames are not.
- User-visible behaviour: same state after semantically equivalent input,
  same DOM for the fixture scenarios, same dirty/undo/conflict/save semantics.
- Persisted state and preset-bundle formats.

**Internal (allowed to change, still tested for invariants):**

- Event cadence and event names: Phase 1 replaces unchanged-poll snapshots
  with a `device://meters` event. Tests assert "a full snapshot is emitted
  whenever non-meter state changes; meters are delivered at 500 ms", not an
  exact event sequence.
- Revision numbers: tests assert monotonicity and the change/no-change rule,
  not exact values.
- Caches, allocations, IPC timing, derived-view construction.

**Intentional behaviour fixes** (bugs 9, 10, 13, 15 in this document) change
observable state in specific edge cases. Each gets a phase-tagged expected
diff: the old golden is kept as the "before" record, the new golden is reviewed
and committed with the fix, and the characterisation suite reports any
unreviewed diff. Gate wording is therefore "no unreviewed diffs", not
"byte-identical outputs".

Permanent tests:

- Rust characterisation: replay scripted transports/fixtures and compare all
  pre-existing `DeviceSnapshot` fields for connect, idle poll, meter-only poll,
  write, external change, upload and reconnect; assert the change/no-change
  event rule and revision monotonicity; assert exact outgoing command bytes.
- Payload compatibility: additive fields only; the UI ignores unknown fields.
- UI characterisation: apply fixture sequences through the store and assert
  resulting state (deep JSON) and rendered DOM for board, EQ, Library and
  Settings. The baseline expectation is captured from the current build and
  committed; phase-tagged diffs are reviewed.
- Protocol: identical bytes and write ordering for every write command.
- Existing suites remain the outer gate: `cargo test`, `cargo clippy`,
  `pnpm build`, `pnpm lint`, `pnpm test`, `test:ui`, `test:startup`,
  `test:mobile`, `test:a11y`, `test:keyboard`, `test:states`, `test:visual`,
  and `scripts/smoke.sh`/`auth-smoke.sh`.

### Phase 1 — Core snapshot and poll path

- Add change tracking to `NodeStore`: a revision that increments only when a
  merge/replace actually changes a value, excluding meter paths; identical
  values must not bump it.
- Actor emits a full `device://snapshot` only when that revision changes.
  A new lightweight `device://meters` event carries `meters` at the existing
  500 ms cadence, so meter display is unchanged. Initial connect, explicit
  refresh and write replies keep their current snapshot shape.
- Rebuild the state once per successful poll — return it from the refresh
  instead of calling `state()` again; likewise reuse the connect snapshot.
- Remove the clone-and-JSON signature in favour of the store revision (a
  superset of "interesting node changed", so revision bumps remain monotonic
  and no change can be missed; meter-only changes keep it stable).
- Build chain slots once and pass them to block/available/MIDI views; build the
  MIDI target index once; precompute `(list, capture) -> presets` and active
  selectors in one pass; cache derived views keyed by store revision.
- Parse a browse response directly into a fresh store (one pass, no
  merge-then-replace copies); skip the fallback path when `read root` returned
  data; record poll/browse timestamps after I/O completes (bug 3).
- Tuner: read only the paths required for the current tuner state, keep the
  existing 500 ms UI throttle, and never sleep in close.
- **Frontend counterpart in the same phase:** handle `device://meters` with a
  meters-only store update, and make `applyDeviceSnapshot` a no-op when the
  revision is unchanged. Without this, meters would freeze between board
  changes. Phase 1 must land as one shippable unit on both sides.
- Visibility: window show/hide and Android pause/resume commands. Hidden
  desktop polls at a low cadence and emits nothing to the hidden webview;
  Android background pauses polling. Both do an immediate refresh on show and
  leave visible-state behaviour unchanged (500 ms polls, 2 s browse). This is a
  decision to confirm at review: it changes background radio/CPU use, not what
  the user sees when the app is on screen.
- Expected effect: idle polls that find no change become parse+merge only;
  no state build, no hash, no clone, no ~20 KB event. Changed polls build once.

### Phase 2 — Frontend render locality

- `applyDeviceSnapshot`: early-out when the revision is unchanged (meters now
  arrive separately). Keep previous references for every slice whose content is
  equal; prefer additive section revisions from Rust for cheap comparison.
  Handle the `device://meters` event with a meters-only update.
- `setControl`/`setMaster`/`setEqBand`/`setPresetColor`: clone the undo snapshot
  only when a new undo group actually starts; update only the target block and
  control, preserving every other block reference; guard pending cleanup so it
  notifies only when membership changes.
- High-frequency control-write replies keep their current full-snapshot shape
  in this project. `applyDeviceOperation` and preset application consume the
  returned revision, so changing the reply shape would force call-site
  refactors in the same breath as a UI optimisation. The state build itself is
  made cheap in Phase 1. If measurement still shows reply serialisation
  dominating during drags, a dedicated ack/batch command is a separate,
  measured follow-up with its own design.
- Selectors: select primitives or `useShallow` in `App`, `BoardView`,
  `TitleBar`, `PresetRail`, `StatusBar`, `MasterStrip`, `StageView`,
  `SettingsView`, `LibraryView`, `Tone3000View`; isolate meter/tuner data so
  high-frequency updates do not invalidate the shell.
- Memo boundaries: `React.memo` on `PedalShell`, `SortablePedal`, `Knob`,
  `LevelMeter`, `PresetRail` rows, `CaptureTable` rows and dialogs; stable
  callbacks; pass `pending` membership per block rather than a fresh `Set`.
- EQ: memoise curve paths by band values; RAF-throttle pointer moves; batch
  frequency+gain through one store action and (if it can be proven equivalent)
  one Rust batch command issuing the same two writes; memoise `EqGraph` and
  `MiniEq`; subscribe once to wheel events via a ref.
- Refresh: fetch editors with `Promise.allSettled`, dedupe in-flight refreshes
  with a generation token, overlay pending writes, discard stale completions,
  and only re-browse blocks whose `control_revision` changed (bug 10).
- Fix `slotRow`/`slotCol` updates when order is unchanged (bug 9) and the
  listener/coalescing cleanup bugs (11, 12).
- Expected effect: idle snapshots do not touch the DOM; a knob drag updates one
  shell and one inspector row; EQ drags stay at frame rate.

### Phase 3 — Load time and bundle

- Make TONE3000 keyring/session initialisation lazy (first use or a background
  worker); move serial-port enumeration off the main thread and make bootstrap
  return version/demo/connected immediately.
- Defer the launch update check until after first paint/idle; share one request
  between launch and About with an ETag/conditional GET (same check cadence,
  fewer bytes); cap the toast retry.
- Lazy-load modal/drawer components (`ConnectionSheet`, `MidiControllersDrawer`,
  `MidiPcDialog`, `CommandPalette`, `ActivityDrawer`, `ShortcutsDialog`,
  `PresetDrawer`) and remove the manual `icons` chunk so icons split with their
  views; verify with the visual suite and startup smoke.
- Keep all font subsets initially: they are fetched by unicode-range on demand,
  so they cost package size, not startup; revisit only if measurement shows
  otherwise.
- Measure spawn→window→paint→connected for S1/S2 and Android cold start.

### Phase 4 — Transport and connection stability

- TCP: EOF returns `ConnectionClosed`; enable keepalive; add a write deadline;
  set the read timeout only when it changes; keep `TCP_NODELAY`.
- Serial: remove the per-write flush, set the read timeout only when it
  changes, and map write/read failures to connection loss. `serialport` has no
  write deadline, so a true serial-write watchdog is out of scope; document
  the residual risk and rely on USB removal errors.
- **Transfer worker ownership:** file reads, gzip/encode and temp-file writes
  run on a worker; the actor keeps transport ownership and still pauses
  polling for the duration of a transfer. `DEVICE_SAFETY.md` rule 6 is
  preserved: a transfer owns the transport and disconnect/cancel is only
  applied at a chunk boundary.
- Actor: bound/coalesce the command queue; keep transfer work on a dedicated
  worker so polling and disconnect stay responsive; auto-connect gets a total
  budget, skips the full browse on probes, filters serial candidates by
  VID/PID, and checks a cancellation flag between candidates; reconnect adds
  jitter and rediscovers after N failures (bugs 5-6, 13). No new user-facing
  Cancel control: the flag is set by shutdown, resume, manual connect or
  disconnect, and the reduced per-candidate budget removes the multi-minute
  stall without a UI change.
- mDNS: one long-lived daemon, early return after the first valid service plus
  a grace window, HashSet dedupe, awaited shutdown, shared results across boot/
  sheet/Settings.
- BLE: fix MTU 21-22 chunking, bound the notification channel, add a connect
  deadline, coalesce scans/cache the adapter, sort by RSSI, clean up on partial
  connect failure; add MTU edge tests.
- Android: pause polling and scope the multicast lock to active discovery on
  `onPause`; refresh on resume (bug 16-17).
- Verify with the chaos matrix and the read-only hardware pass; no write tests.

### Phase 5 — External HTTP (TONE3000, updates)

- Stream downloads to a `.part` file with a hard size cap, an idle/read timeout
  instead of one 20 s total timeout, and an atomic rename. Apply the same to
  library moves and preset dependency reads where safe.
- Retry only transient failures, at most twice, with cancellation; never retry
  401/403/404/429 blindly; fall back A2→A1 only on an empty successful list.
- Fix token refresh: no 5 s cancel of the refresh itself; classify 5xx as
  transient; do not clear a token another request just refreshed; persist
  atomically.
- Dedupe catalog/status/flow requests and fixed polling loops; start flow
  polling only while a flow is pending; cap the release-toast retry with ETag
  caching; align CSP image hosts with accepted avatar URLs (bug 7-8, 15).
- Expected effect: downloaded bytes once, no duplicate requests, faster
  recovery on transient failures.

### Phase 6 — Memory and transfer budgets

- Uploads: stat and reject over-size files before reading; read once; carry a
  validated/prepared token from preflight to begin; stream gzip/chunk encoding
  and hex-encode at send time; drop intermediates as soon as possible; coalesce
  progress events to ~10 Hz; stream preset dependencies and downloads to temp
  files; cap gzip decode and `FrameBuffer`; early-break IR decode; precompute
  sort keys in `scan_captures`.
- Add a peak-RSS assertion for a 2 MiB PNAM in the Rust test/harness (currently
  only prepared-chunk bytes are asserted).
- Expected effect: peak upload memory drops from ~10 MiB toward raw + one
  chunk buffer; downloads no longer scale with file size in RAM.

### Phase 7 — Verify, report, gate

- Re-run the full scenario matrix on the same host/firmware; produce
  `docs/PERFORMANCE.md` with before/after tables, method, hardware/firmware/OS,
  and known limitations. Commit baseline JSON for the release.
- Set final CI/nightly budgets from the observed distribution (median + noise
  band), not aspirational numbers. Keep the existing smoke thresholds unless a
  measured improvement justifies tightening.
- Keep the harness runnable by a developer with no pedal (simulator + UI
  fixture) and document the read-only hardware pass.

## Sequencing and gates

1. **P0 harness + characterisation + baseline** — gate: baseline committed,
   characterisation tests pass on the unmodified app.
2. **Phase 1 core snapshot/poll + its UI counterpart** — gate: equivalence
   suite passes with only reviewed diffs; idle CPU/event bytes measured and
   reported. This phase is the smallest shippable unit that keeps meters live.
3. **Phase 2 frontend locality** — gate: visual/state/a11y suites unchanged;
   drag frame rate and commit counts reported. It can be reverted independently
   because Phase 1 already handles the meters event and unchanged revisions.
4. **Phase 3 load/bundle** — gate: startup smoke/visual unchanged; cold-start
   medians reported.
5. **Phase 4 stability** — gate: chaos matrix passes; detection/reconnect times
   reported; no writes to hardware.
6. **Phase 5 external HTTP** — gate: request/byte counts reported; manual
   TONE3000 browse/download parity.
7. **Phase 6 memory/transfers** — gate: peak RSS and upload/download parity on
   the simulator; format tests still green.
8. **Phase 7 report and CI gates** — gate: full matrix green; before/after
   report reviewed.

Phases 4 and 5 are independent of 1-3 and can run in parallel once P0 exists.
Any phase that shows no measured win is reverted rather than kept.

## Risks and mitigations

- **Behaviour drift.** Characterisation tests plus the full suite; internal
  changes only; no wire-format changes; per-phase rollback.
- **Measurement noise.** Fixed host/viewport, warmups, medians of >= 3,
  relative deltas, deterministic instruction counts where possible, committed
  baseline tied to hardware/OS/build.
- **Android emulator ≠ phone.** Emulator for regression; one physical-device
  read-only pass for the headline numbers.
- **Hardware firmware variance.** Record model/firmware/transport; treat
  hardware numbers as a separate series from simulator numbers.
- **Accidental hardware write.** Harness refuses write/upload scenarios when
  the target is hardware; hardware runs use a read-only command allowlist.
- **A change that only helps one transport.** Report per transport; do not
  generalise a TCP win to BLE.

## Decisions and assumptions

- Treat the user's answer to the hardware question as approval of approach A.
- Hardware is read-only for this work; write/upload/throughput validation stays
  on the simulator unless the user later authorises specific hardware writes.
- Both desktop and Android are in scope; Linux is the automated benchmark host.
  Committed absolute baselines are tied to the named host that produced them;
  nightly trends are compared separately.
- Hidden-window policy (decided 2026-12-12): **low cadence**. Desktop polls
  every few seconds while hidden, emits nothing to the hidden webview, and
  refreshes immediately on show. Android fully pauses on background and
  refreshes on resume. Visible behaviour remains 500 ms polls and a 2 s browse.
- Internal IPC payloads may gain additive fields and a new meters event; no
  existing field/event is removed or renamed.
- High-frequency control-write replies keep their current shape; the state
  build behind them becomes cheaper. Any ack/batch command is a separate,
  measured follow-up.
- The existing browser perf smoke stays a gate; heavier scenarios run nightly
  or manually, not on every PR.

## Left to the builder

- Exact harness file layout, implementation language for helpers, and how the
  UI harness is built/bundled (dev server vs a separate perf build).
- Which benchmark metrics are stable enough for default CI versus nightly.
- The precise caching/invalidations inside `Device::state()` once the
  characterisation tests define equivalence boundaries.
- Whether a Rust batch-write command is worth it for EQ after measuring the
  two-write path.
- Exact CI budget numbers, derived from the baselines.
