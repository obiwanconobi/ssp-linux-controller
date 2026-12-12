# Performance Harness and Baseline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make StompStation's performance measurable and regression-safe: committed node fixtures, Rust microbenchmarks, a UI render harness that replays real snapshots, process/network sampling, characterisation tests, and a committed baseline.

**Architecture:** All work is test-only tooling plus inert test hooks. A CLI command dumps the read-only `NodeStore` for benchmark fixtures; criterion benches the expensive view-model functions; a Vite `perf.html` entry mounts the real store and board/EQ components and replays captured snapshots at 2 Hz; Python and Node scripts sample the desktop process and record JSON results; a comparison script reports deltas.

**Tech Stack:** Rust (criterion), TypeScript/React (Vitest, Vite, Playwright CDP), Python 3 (process/network sampling), Bash, Xvfb, adb for Android.

**Spec:** `docs/superpowers/specs/2026-12-12-performance-improvements-design.md`

## Global Constraints

- Hardware is **read-only**: never run an upload, save, rename, delete, move, Wi-Fi credential write, or firmware path against the pedal. Scripts must refuse write scenarios unless the target is `127.0.0.1`.
- Read `docs/DEVICE_SAFETY.md` before any hardware run.
- No shipping behaviour changes in this plan. Test hooks must be inert unless their environment variable is set (`STOMPSTATION_PERF_LOG`, `STOMPSTATION_CONNECT`).
- No new runtime dependencies. Criterion and Playwright are dev-only.
- Existing suites stay green: `cargo test`, `cargo clippy`, `pnpm build`, `pnpm lint`, `pnpm test`, `pnpm test:ui`, `pnpm test:startup`, `pnpm test:visual`.
- Rust test command: `cargo test -p <crate>`. UI test command: `cd apps/desktop/ui && ./node_modules/.bin/vitest run <path>`. Type check: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`.
- Simulator: `cargo run -p stomp-sim -- --port 45678`. Desktop build: `cargo build --release -p stompstation-desktop`.
- Baseline JSON is committed under `scripts/perf/baseline/<host>/<date>.json` and must include host, OS, CPU, build commit, app version, and firmware for hardware runs.
- Fixtures are generated, never hand-edited. Record the command and firmware/transport in `fixtures/README.md`.
- Linux is the automated benchmark host. macOS/Windows numbers are manual and host-tagged.

## Review Focus

- **Wrong process sampled:** the desktop app and its WebKit subprocesses must be aggregated; missing a child understates memory. Covered by Task 4's child-aggregation test.
- **Harness diverges from production:** the UI harness must mount the real store, mappers and components, not a copy. Covered by Task 3's real-store assertions and Task 5's characterisation tests.
- **Benchmark fixture drift:** the node fixture and snapshot fixture must come from the same simulator build/version. Covered by Task 5's fixture-consistency assertion.
- **Test hook leaking into normal launches:** setting no env vars must leave behaviour unchanged. Covered by Task 1/3's "hook inert" checks and the existing startup smoke.
- **Baseline not comparable:** warmups, medians, host metadata and identical scenario arguments must be enforced by the runner. Covered by Task 4/6's baseline-schema test.

---

### Task 1: Node-store fixture and read-only dump command

**Files:**
- Modify: `crates/stomp-cli/src/main.rs` (usage, `nodes` command)
- Modify: `crates/stomp-protocol/src/node.rs` (derive `PartialEq` on `NodeStore`)
- Create: `crates/stomp-protocol/tests/node_fixture.rs`
- Create: `fixtures/nodes/simulator-2.4.4.json`
- Modify: `fixtures/README.md`

**Interfaces:**
- Produces: `stomp nodes <addr> <output.json>` writes `serde_json::to_vec_pretty(&NodeStore)`.
- Produces: fixture file deserialisable as `stomp_protocol::NodeStore`.

- [ ] **Step 1: Write the failing fixture round-trip test**

Create `crates/stomp-protocol/tests/node_fixture.rs`:

```rust
use stomp_protocol::NodeStore;

#[test]
fn simulator_node_fixture_round_trips() {
    let text = include_str!("../../../fixtures/nodes/simulator-2.4.4.json");
    let store: NodeStore = serde_json::from_str(text).expect("fixture parses");
    assert!(store.len() >= 250, "expected >= 250 nodes, got {}", store.len());
    assert!(store.get(r"root").is_some());
    assert!(store.get(r"root\app\router").is_some());
    let again: NodeStore =
        serde_json::from_str(&serde_json::to_string(&store).unwrap()).unwrap();
    assert_eq!(store, again);
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stomp-protocol --test node_fixture`
Expected: FAIL — `fixtures/nodes/simulator-2.4.4.json` does not exist (or compile error on `PartialEq`).

- [ ] **Step 3: Add the dump command, the derive, and generate the fixture**

In `crates/stomp-cli/src/main.rs` add to the match:

```rust
"nodes" => {
    let address = args.next().unwrap_or_else(usage_exit);
    let output = args.next().unwrap_or_else(usage_exit);
    let mut device = open(&address)?;
    device.connect()?;
    std::fs::write(output, serde_json::to_vec_pretty(device.nodes())?)?;
    eprintln!("wrote {} nodes", device.nodes().len());
}
```

Add `nodes <addr> <output>` to `usage()`. In `node.rs`, add `PartialEq` to the `NodeStore` derive (not `Eq`; it contains `serde_json::Value`).

Generate the fixture against the simulator:

```bash
cargo run -p stomp-sim -- --port 45678 &
cargo run -p stomp-cli --bin stomp -- nodes tcp:127.0.0.1:45678 \
  fixtures/nodes/simulator-2.4.4.json
kill %1
```

Record the generation command in `fixtures/README.md` and state that the fixture is simulator-only.

- [ ] **Step 4: Run the test and the inert-hook check**

Run: `cargo test -p stomp-protocol --test node_fixture`
Expected: PASS.

Run: `cargo run -p stompstation-desktop -- --demo` (or the existing startup smoke `pnpm test:startup`) with no perf env vars.
Expected: launch behaviour unchanged.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-cli/src/main.rs crates/stomp-protocol/src/node.rs \
  crates/stomp-protocol/tests/node_fixture.rs fixtures/nodes/simulator-2.4.4.json \
  fixtures/README.md
git commit -m "test: add node-store fixture and read-only dump command"
```

---

### Task 2: Criterion microbenchmarks

**Files:**
- Modify: `Cargo.toml` (workspace dev dependency `criterion`)
- Modify: `crates/stomp-device/Cargo.toml`
- Modify: `crates/stomp-protocol/Cargo.toml`
- Create: `crates/stomp-device/benches/snapshot.rs`
- Create: `crates/stomp-protocol/benches/nodes.rs`

**Interfaces:**
- Produces: `cargo bench -p stomp-device --bench snapshot` and `cargo bench -p stomp-protocol --bench nodes`.
- Consumes: `fixtures/nodes/simulator-2.4.4.json`, `fixtures/snapshots/simulator-2.4.4.json`.

- [ ] **Step 1: Write the benches and declare them**

`Cargo.toml` workspace dependencies:

```toml
criterion = "0.5"
```

`crates/stomp-device/Cargo.toml`:

```toml
[dev-dependencies]
criterion = { workspace = true }
serde_json = { workspace = true }

[[bench]]
name = "snapshot"
harness = false
```

`crates/stomp-protocol/Cargo.toml`:

```toml
[dev-dependencies]
criterion = { workspace = true }
serde_json = { workspace = true }

[[bench]]
name = "nodes"
harness = false
```

`crates/stomp-device/benches/snapshot.rs` — criterion groups for
`library_lists`, `midi_view`, `capabilities`, and JSON serialisation of the
committed `DeviceSnapshot` fixture. Load the node store and snapshot with
`include_str!("../../../fixtures/...")`. `midi_view` takes the fixture
snapshot's `chain`:

```rust
fn fixture_snapshot() -> DeviceSnapshot {
    #[derive(serde::Deserialize)]
    struct Fixture { snapshot: DeviceSnapshot }
    serde_json::from_str(include_str!(
        "../../../fixtures/snapshots/simulator-2.4.4.json"
    )).unwrap().snapshot
}
```

`crates/stomp-protocol/benches/nodes.rs` — benches for `NodeStore::get`
(normalised path), `merge` of an identical field map, `merge` of a changed
value, and `replace_from_pairs` with 294 pairs.

- [ ] **Step 2: Run the benches to prove they build and produce timings**

Run: `cargo bench -p stomp-device --bench snapshot -- --sample-size 10`
Expected: benchmark report with `library_lists`, `midi_view`, `capabilities`, `serialize_snapshot`.

Run: `cargo bench -p stomp-protocol --bench nodes -- --sample-size 10`
Expected: benchmark report with `node_get`, `merge_identical`, `merge_changed`, `replace_294`.

- [ ] **Step 3: Evaluate the release optimisation level and record the microbench baseline**

Build once with the current `opt-level = "s"` and once with `opt-level = 3` (temporarily change `Cargo.toml`; revert if not chosen). Record binary size, cold-start time (Plan 1 Task 4), and the criterion medians for both. Keep `3` if CPU improves materially and the binary stays within the release-size budget; otherwise keep `"s"` and record why. Create `docs/PERFORMANCE.md` with a "Microbench baseline" section containing the medians, host, and commit. This is a measured decision, not an a-priori change.

- [ ] **Step 4: Run the full affected suites**

Run: `cargo test -p stomp-protocol -p stomp-device`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml Cargo.lock crates/stomp-device/Cargo.toml \
  crates/stomp-protocol/Cargo.toml crates/stomp-device/benches/snapshot.rs \
  crates/stomp-protocol/benches/nodes.rs docs/PERFORMANCE.md
git commit -m "test: add snapshot and node-store microbenchmarks"
```

---

### Task 3: UI performance harness

**Files:**
- Create: `apps/desktop/ui/perf.html`
- Create: `apps/desktop/ui/src/perf/harness.tsx`
- Create: `scripts/perf/prepare-ui-fixture.mjs`
- Create: `scripts/perf/run-ui.mjs`
- Modify: `.gitignore` (generated fixture)
- Modify: `apps/desktop/ui/tsconfig.json` only if the new TS entry is not already included

**Interfaces:**
- Produces: `window.__stompPerf` with
  `{ startIdle(intervalMs: number): void; stop(): void; setView(view: 'board' | 'eq' | 'library'): void; stats(): { commits: number; commitMs: number; longTasks: number; lastLongTaskMs: number; heap: number | null; nodes: number } }`.
- Produces: `scripts/perf/run-ui.mjs --scenario <idle|knob-drag|eq-drag|views> --duration-ms <n>` printing a JSON object and exiting non-zero on assertion failure.
- Consumes: `fixtures/snapshots/hardware-2.4.4.json`.

- [ ] **Step 1: Write the fixture generator and harness**

`scripts/perf/prepare-ui-fixture.mjs` reads the hardware snapshot fixture and writes `apps/desktop/ui/src/perf/fixture.generated.ts`:

```ts
export const snapshot = { ... } as const;
export const editors = { ... } as const;
```

Add `apps/desktop/ui/src/perf/fixture.generated.ts` to `.gitignore`.

`perf.html` loads `/src/perf/harness.tsx`. The harness must import the real `useAppStore`, `mapSnapshot`, `BoardView`, `EqView`, `LibraryView`, and `Profiler`; it must not reimplement mappers or components. On boot it sets the store from the fixture exactly as `connectReal` does (device mode, connected, not connecting, `save.revision = snapshot.revision`) and renders:

```tsx
<Profiler id="perf" onRender={onRender}>{view === 'board' ? <BoardView /> : view === 'eq' ? <EqView /> : <LibraryView />}</Profiler>
```

`startIdle` calls `useAppStore.getState().applyDeviceSnapshot(nextSnapshot())` every `intervalMs` (default 500). `nextSnapshot` alternates a meter-only change (same revision) and, every tenth tick, bumps the revision and one control value. `stats` returns Profiler commit count/duration, `PerformanceObserver` long-task count, `performance.memory.usedJSHeapSize`, and `document.querySelectorAll('*').length`.

- [ ] **Step 2: Write the Playwright runner**

`scripts/perf/run-ui.mjs`:

1. Runs `prepare-ui-fixture.mjs`.
2. Starts `vite --port 1429 --strictPort` from `apps/desktop/ui`.
3. Opens `http://127.0.0.1:1429/perf.html`.
4. Waits for `window.__stompPerf`.
5. Executes the scenario:
   - `idle`: `startIdle(500)`, wait, `stop()`.
   - `knob-drag`: `startIdle(500)`; use Playwright mouse to drag the first `.knob__dial` for 3 s.
   - `eq-drag`: `setView('eq')`; drag the first `.eq-graph` band.
   - `views`: switch board → eq → library → board every 500 ms.
   - `library-large`: `setView('library')` after seeding 240 local entries and the fixture's preset/capture lists; measure a scroll from top to bottom.
6. Prints JSON: `{ scenario, commits, commitMs, longTasks, maxLongTaskMs, heap, nodes, durationMs }`.
7. Exits 1 if the page reports an exception or `commits === 0` for idle/drag scenarios.

- [ ] **Step 3: Run the harness and verify it uses the real store**

Run: `node scripts/perf/run-ui.mjs --scenario idle --duration-ms 3000`
Expected: JSON with `nodes > 1000`, `commits >= 4`, `longTasks` numeric.

Run: `node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 3000`
Expected: JSON with `commits > 4` and no page errors.

- [ ] **Step 4: Verify the generated fixture is ignored and the app build is unchanged**

Run: `git status --porcelain apps/desktop/ui/src/perf`
Expected: only `harness.tsx` is untracked/tracked; `fixture.generated.ts` is ignored.

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false && ./node_modules/.bin/vite build`
Expected: PASS; `dist` contains no `perf.html`.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/perf.html apps/desktop/ui/src/perf/harness.tsx \
  scripts/perf/prepare-ui-fixture.mjs scripts/perf/run-ui.mjs .gitignore
git commit -m "test: add snapshot-replay UI performance harness"
```

---

### Task 4: Desktop process and network sampler

**Files:**
- Create: `scripts/perf/sample-proc.py`
- Create: `scripts/perf/run-desktop.sh`
- Create: `scripts/perf/run-hardware-readonly.sh`
- Create: `scripts/perf/README.md`

**Interfaces:**
- Produces: `sample-proc.py --pid <pid> --duration-ms <n> --interval-ms 1000 --out <file.jsonl>` and `--self-test`.
- Produces: `run-desktop.sh --scenario <s1|s2|s3> [--target tcp:127.0.0.1:45678]`.
- Produces: `run-hardware-readonly.sh --transport <wifi|usb|ble> --duration-ms <n>` with a read-only command allowlist.
- Consumes: simulator on `127.0.0.1:45678`; Xvfb; release desktop binary.

- [ ] **Step 1: Write the sampler with an explicit schema**

Each JSONL record:

```json
{"ts_ms":0,"rss_kb":0,"pss_kb":null,"cpu_ticks":0,"children":0,"fds":0,"threads":0,"ctx_switches":0,"net_rx_bytes":0,"net_tx_bytes":0}
```

Aggregate the pid and all descendants (read `/proc/<pid>/task/*/children` recursively or walk `/proc` for `PPid`). CPU from `/proc/<pid>/stat` utime+stime of the tree. FDs from `len(/proc/<pid>/fd)`. Network from `ss -tinp` filtered to the tree when available; record `null` if `ss` is unavailable. `--self-test` spawns `python3 -c "import time; time.sleep(0.3)"`, samples it, and asserts `rss_kb > 0`, `threads >= 1`, and one child is included when using a wrapper shell.

- [ ] **Step 2: Write the desktop scenario runner**

`run-desktop.sh`:

- Refuses any scenario containing `upload`, `save`, `write`, `import`, or `delete` unless the target host is `127.0.0.1`.
- Starts the simulator when the scenario needs it.
- Starts `xvfb-run -a env STOMPSTATION_PERF_LOG=1 STOMPSTATION_CONNECT="$target" ./target/release/stompstation-desktop`.
- Waits for the window/snapshot readiness marker in the perf log, samples for the scenario duration, sends `SIGTERM`, and writes `scripts/perf/results/<scenario>-<timestamp>.json`.
- Scenario timings: S1 no target (10 s), S2 simulator (60 s), S3 idle (600 s, `--short` for 60 s). Upload/export/download and chaos scenarios belong to the network/memory plan and are not implemented here.

Add `STOMPSTATION_CONNECT` and `STOMPSTATION_PERF_LOG` test hooks in `apps/desktop/src-tauri/src/lib.rs`/`actor.rs` and `apps/desktop/ui/src/App.tsx`: when the env var is set, the commands connect to the target after setup, the bootstrap response carries a `perf_connection` flag, and the UI skips its own auto-connect so there is exactly one session. Log `perf:window-ready`, `perf:first-snapshot`, and `perf:bootstrap-complete` timestamps to stderr. When unset, behaviour is unchanged.

`run-hardware-readonly.sh` reuses the sampler and launches the app against a user-supplied Wi-Fi/USB/BLE target, but never sends a write command: it only connects, polls, browses, discovers, scans, and copies the `get_snapshot` payload. Before launch it prints the transport, firmware, and the read-only policy; it exits non-zero if any write helper is invoked.

- [ ] **Step 3: Run the sampler self-test and one real scenario**

Run: `python3 scripts/perf/sample-proc.py --self-test`
Expected: prints `SELF-TEST PASSED`.

Run: `scripts/perf/run-desktop.sh --scenario s1 --duration-ms 10000`
Expected: a results JSON with `rss_kb`, `cpu_ticks`, `threads`, `fds`, and startup markers.

- [ ] **Step 4: Run the startup smoke to prove the hooks are inert**

Run: `cd apps/desktop/ui && node scripts/startup-smoke.mjs`
Expected: PASS without any perf env vars.

- [ ] **Step 5: Commit**

```bash
git add scripts/perf/sample-proc.py scripts/perf/run-desktop.sh \
  scripts/perf/run-hardware-readonly.sh scripts/perf/README.md \
  apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/src/actor.rs
git commit -m "test: add desktop process sampler and scenario runner"
```

---

### Task 4b: External request recording proxy

**Files:**
- Create: `scripts/perf/recording-proxy.py`
- Create: `scripts/perf/run-external.sh`

**Interfaces:**
- Produces: `recording-proxy.py --listen 127.0.0.1:46100 --record <jsonl>` forwarding HTTP/HTTPS CONNECT requests, recording method, host, path, status, and request/response byte counts.
- Produces: `run-external.sh --scenario <update|about|tone-list|tone-detail|download>` launching the app with the proxy environment and printing request/byte totals.

- [ ] **Step 1: Write the proxy self-test**

`python3 scripts/perf/recording-proxy.py --self-test` starts a local HTTP server, forwards one GET and one 404, and asserts the JSONL records method/path/status/bytes; assert a second self-test run appends without corrupting the file.

- [ ] **Step 2: Implement the proxy and runner**

Use only the Python standard library. For HTTPS, record CONNECT metadata and byte counts (the body is opaque); for TONE3000/API metadata this is enough. `run-external.sh` sets `HTTP_PROXY`/`HTTPS_PROXY` for the app process (or a local hosts/redirect setup for the GitHub URL) and summarises per-scenario request counts and bytes. Document that TLS body inspection is out of scope.

- [ ] **Step 3: Run the self-test**

Run: `python3 scripts/perf/recording-proxy.py --self-test`
Expected: `SELF-TEST PASSED`.

- [ ] **Step 4: Commit**

```bash
git add scripts/perf/recording-proxy.py scripts/perf/run-external.sh
git commit -m "test: record external request counts and bytes"
```

---

### Task 4c: Android measurement wrapper

**Files:**
- Create: `scripts/perf/run-android.sh`
- Create: `scripts/perf/sample-android.sh`

**Interfaces:**
- Produces: `run-android.sh --scenario <cold|idle|resume> --duration-ms <n>`; emits JSON with `am start -W` cold/温 timings, `dumpsys meminfo` PSS, `dumpsys cpuinfo`, `batterystats` wakeups/wakelocks, and `netstats` bytes.
- Refuses to run when no device/emulator is attached, with a clear message.

- [ ] **Step 1: Write the wrapper and a schema check**

`sample-android.sh --self-test` asserts the parser turns fixture text from `dumpsys meminfo`/`cpuinfo` into the documented JSON keys.

- [ ] **Step 2: Implement**

Use `adb shell am force-stop`, `am start -W`, `dumpsys meminfo pro.stompstation.desktop`, `dumpsys cpuinfo`, `dumpsys batterystats --charged`, and `adb shell dumpsys netstats detail`. Drive the app with the existing Appium/CDP scripts where interaction is needed. Record device model, Android version, and build hash.

- [ ] **Step 3: Run on the emulator**

Run: `scripts/perf/run-android.sh --scenario cold --duration-ms 10000`
Expected: JSON with cold-start ms, PSS, and CPU; one idle run with a 60 s sample.

- [ ] **Step 4: Commit**

```bash
git add scripts/perf/run-android.sh scripts/perf/sample-android.sh
git commit -m "test: add Android cold-start and resource sampling"
```

---

### Task 5: Characterisation tests

**Files:**
- Create: `crates/stomp-device/tests/snapshot_fixture.rs`
- Create: `apps/desktop/ui/src/stores/useAppStore.characterization.test.ts`
- Create: `crates/stomp-protocol/tests/node_revision_characterization.rs` (placeholder semantics: values only)

**Interfaces:**
- Consumes: `fixtures/nodes/simulator-2.4.4.json`, `fixtures/snapshots/simulator-2.4.4.json`, `fixtures/snapshots/hardware-2.4.4.json`.
- Produces: golden assertions for `library_lists`, `midi_view`, `master_view`, `input_view`, `eq_view`, `meters`, `capabilities`, `chain_blocks`, and UI store state after applying a snapshot.

- [ ] **Step 1: Write the Rust fixture test**

```rust
use stomp_device::snapshot::*;
use stomp_protocol::router::{available_blocks, chain_blocks};
use stomp_protocol::NodeStore;

#[derive(serde::Deserialize)]
struct SnapshotFixture { snapshot: DeviceSnapshot }

fn node_store() -> NodeStore {
    serde_json::from_str(include_str!("../../../fixtures/nodes/simulator-2.4.4.json")).unwrap()
}

#[test]
fn derived_views_match_the_committed_simulator_snapshot() {
    let store = node_store();
    let expected: SnapshotFixture = serde_json::from_str(include_str!(
        "../../../fixtures/snapshots/simulator-2.4.4.json"
    )).unwrap();
    let expected = expected.snapshot;
    assert_eq!(library_lists(&store), expected.lists);
    assert_eq!(master_view(&store), expected.master);
    assert_eq!(input_view(&store), expected.input);
    assert_eq!(eq_view(&store), expected.eq);
    assert_eq!(meters(&store), expected.meters);
    assert_eq!(midi_view(&store, &expected.chain), expected.midi);
    assert_eq!(capabilities(&store, &expected.chain), expected.capabilities);
    assert_eq!(chain_blocks(&store), expected.chain.blocks);
}
```

If a section legitimately differs because the node fixture and snapshot fixture came from different simulator builds, regenerate both in the same run and record that in `fixtures/README.md`; do not relax the assertion.

- [ ] **Step 2: Write the UI store characterisation test**

```ts
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useAppStore } from './useAppStore';

const fixture = JSON.parse(readFileSync(
  new URL('../../../../../fixtures/snapshots/hardware-2.4.4.json', import.meta.url),
  'utf8',
)) as { snapshot: Record<string, unknown> };

describe('applyDeviceSnapshot characterisation', () => {
  it('maps the hardware fixture into the board state', () => {
    const state = useAppStore.getState();
    useAppStore.setState({
      connection: { ...state.connection, mode: 'device', connected: true, connecting: false },
      save: { ...state.save, revision: 0 },
    });
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot as never);
    const mapped = useAppStore.getState();
    expect(mapped.blocks).toHaveLength(12);
    expect(mapped.preset.names).toHaveLength(60);
    expect(mapped.lists).toHaveLength(5);
    expect(mapped.master.volume).toBe((fixture.snapshot as any).master.volume.value);
    expect(mapped.selectedBlockId).toBe(mapped.blocks[0].id);
  });
});
```

Run it against the current build first and record the actual counts in the test; do not guess. The counts above are the fixture's documented shape and must match.

- [ ] **Step 3: Add the write-bytes characterisation test**

Add to `crates/stomp-device/tests/snapshot_fixture.rs` (or a sibling test) a scripted transport test asserting `set_control`/`set_block`/`set_master`/`edit_chain` produce the exact existing command bytes. Reuse the existing inline tests in `device.rs` as the source of truth; this test exists so later phases cannot change the wire format.

- [ ] **Step 4: Run the characterisation suites**

Run: `cargo test -p stomp-device --test snapshot_fixture`
Expected: PASS.

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.characterization.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/tests/snapshot_fixture.rs \
  apps/desktop/ui/src/stores/useAppStore.characterization.test.ts
git commit -m "test: pin snapshot views, write bytes, and store mapping"
```

---

### Task 6: Baseline capture and report skeleton

**Files:**
- Create: `docs/PERFORMANCE.md`
- Create: `scripts/perf/compare.mjs`
- Create: `scripts/perf/baseline/<host>/<date>.json` (generated on the benchmark host)
- Modify: `scripts/perf/README.md`

**Interfaces:**
- Produces: `node scripts/perf/compare.mjs --before <json> --after <json>` prints a Markdown table with absolute and percentage deltas; exits non-zero only for a >25% regression when both sides have at least three samples.
- Produces: baseline JSON with `{ host, os, cpu, commit, appVersion, firmware, scenarios: { s1: {...}, s2: {...}, ... } }`.

- [ ] **Step 1: Write the comparison script and its self-test**

The self-test feeds two synthetic result sets (one identical, one 30% worse) and asserts: identical exits 0 with `0.0%`; 30% worse exits 1 and names the regressed metric. Use medians, not means, and ignore missing metrics.

- [ ] **Step 2: Extend the baseline report**

Extend `docs/PERFORMANCE.md` (created in Task 2) with sections: Method, Host, Firmware, Scenarios, Startup, Idle CPU/memory/network, Interaction, Upload/download, External HTTP, Stability, Before/after summary, Known limitations. Keep the microbench table from Task 2.

- [ ] **Step 3: Capture the baseline on this machine**

Run (with the simulator, Xvfb installed):

```bash
scripts/perf/run-desktop.sh --scenario s1 --duration-ms 10000
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
scripts/perf/run-desktop.sh --scenario s3 --duration-ms 60000 --short
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario library-large --duration-ms 5000
scripts/perf/run-external.sh --scenario update
scripts/perf/run-external.sh --scenario tone-list
scripts/perf/run-android.sh --scenario cold --duration-ms 10000
scripts/perf/compare.mjs --self-test
```

Expected: a baseline JSON per scenario, microbench medians, and `SELF-TEST PASSED`.

- [ ] **Step 4: Capture a read-only hardware baseline (manual, if the pedal is present)**

Run `scripts/perf/run-hardware-readonly.sh --transport wifi|usb|ble --duration-ms 600000`. The script may only connect, browse, poll, discover, scan, and capture snapshots; it must abort on any command classified as a write. Record firmware and transport in the baseline.

- [ ] **Step 5: Commit**

```bash
git add docs/PERFORMANCE.md scripts/perf/compare.mjs scripts/perf/README.md \
  scripts/perf/baseline
git commit -m "docs: add performance baseline and comparison tooling"
```

---

## Plan 1 completion gate

- `cargo test` and all existing UI smokes pass.
- Fixtures regenerate deterministically against the simulator.
- `run-desktop.sh`, `run-ui.mjs`, and `sample-proc.py` produce documented JSON.
- Baseline is committed with host metadata.
- No hardware writes were performed.
