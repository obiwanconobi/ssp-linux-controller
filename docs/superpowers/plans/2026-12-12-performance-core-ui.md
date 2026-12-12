# Core Snapshot, UI Rendering, and Startup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the idle snapshot rebuild/hash/clone/event cost, stop whole-tree UI re-renders on polls and knob drags, and move non-critical startup work off the launch path — without changing user-visible behaviour.

**Architecture:** `NodeStore` gains a value-change revision and changed-path list. The actor emits a full snapshot only when a non-meter value changed and a small `device://meters` event every poll; it reuses the snapshot a refresh already built. `Device::state()` computes the chain layout once and the UI keeps unchanged slice/block references. The UI store updates only the edited block, coalesces refreshes, and memoises expensive graphs and components. Startup becomes lazy for the keyring, serial ports, dialogs, and the update check.

**Tech Stack:** Rust workspace (stomp-protocol, stomp-device, stomp-transport, Tauri actor), React 19, Zustand, Vitest, Playwright, criterion, the harness from Plan 1.

**Spec:** `docs/superpowers/specs/2026-12-12-performance-improvements-design.md`
**Prerequisite:** `docs/superpowers/plans/2026-12-12-performance-harness.md` complete (fixtures, harness, baseline).

## Global Constraints

- Frozen: outgoing wire bytes/order, all pre-existing `DeviceSnapshot` field values, user-visible behaviour, persisted formats.
- Internal and allowed to change: event cadence/names (additive `device://meters`), revision numbers (monotonicity + change rule tested), caches, allocations.
- Internal IPC payloads may gain additive fields only; no removals/renames.
- Visible polling stays 500 ms with a 2 s TCP browse. Hidden desktop polling is 5 s with a 30 s browse and no events; Android pause/resume is Plan 3.
- Phase 1 (Tasks 1-4) must land as one shippable unit: the Rust meters event and the UI handler ship together. Do not release between Tasks 3 and 4.
- High-frequency control-write replies keep their current full-snapshot shape. No ack/batch IPC refactor in this plan.
- Hardware is read-only. No upload/save/delete/move/Wi-Fi writes.
- Existing suites stay green: `cargo test`, `cargo clippy`, `pnpm build`, `pnpm lint`, `pnpm test`, `test:ui`, `test:startup`, `test:mobile`, `test:a11y`, `test:keyboard`, `test:states`, `test:visual`.
- Commands: `cargo test -p <crate>`; `cd apps/desktop/ui && ./node_modules/.bin/vitest run <path>`; type check `./node_modules/.bin/tsc -b --pretty false`.
- Perf commands come from Plan 1: `scripts/perf/run-desktop.sh`, `node scripts/perf/run-ui.mjs`, `scripts/perf/compare.mjs`.
- Characterisation tests may change only with a reviewed, phase-tagged diff.

## Review Focus

- **Meter-only poll:** a poll whose only changed paths are `root\sys\_meters\*` must still update meters at 500 ms and must not emit a full snapshot or rebuild the board.
- **External board change:** any non-meter node change must emit a full snapshot and bump the actor revision, even when the UI is idle.
- **Local edit during a poll:** an incoming snapshot must not rewind an optimistic control value or break undo grouping; pending-write overlays must still apply.
- **Undo/save/conflict semantics:** the dirty flag, undo stack grouping, conflict detection and save enablement must behave exactly as before.
- **Resume after hidden:** showing/minimising/resuming must refresh immediately, resume meters, and not leave a stale board or a missed reconnect.

---

### Task 1: NodeStore value-change revision

**Files:**
- Modify: `crates/stomp-protocol/src/node.rs`
- Test: inline `#[cfg(test)] mod tests` in `node.rs`

**Interfaces:**
- Produces: `NodeStore::revision() -> u64`; `NodeStore::take_changed() -> Vec<String>` (sorted, clears); serialisation skips both fields.
- Produces: `merge`, `set_value`, `insert`, `remove`, `replace_from_pairs` bump the revision only when a stored value actually changes.

- [ ] **Step 1: Write the failing tests**

Add to `node.rs` tests:

```rust
#[test]
fn identical_merge_does_not_bump_revision() {
    let mut store = NodeStore::new();
    store.merge(r"root\app\amp", &json!({"value": 1, "type": "float"}).as_object().unwrap().clone());
    let revision = store.revision();
    store.take_changed();
    store.merge(r"root\app\amp", &json!({"value": 1}).as_object().unwrap().clone());
    assert_eq!(store.revision(), revision);
    assert!(store.take_changed().is_empty());
}

#[test]
fn changed_merge_records_the_path_once() {
    let mut store = NodeStore::new();
    store.merge(r"root\app\amp", &json!({"value": 1}).as_object().unwrap().clone());
    store.take_changed();
    store.merge(r"root\app\amp", &json!({"value": 2}).as_object().unwrap().clone());
    store.merge(r"root\app\amp", &json!({"value": 3}).as_object().unwrap().clone());
    assert_eq!(store.take_changed(), vec![r"root\app\amp".to_string()]);
    assert!(store.take_changed().is_empty());
}

#[test]
fn replace_from_pairs_only_records_real_changes() {
    let mut store = NodeStore::new();
    store.merge(r"root\a", &json!({"value": 1}).as_object().unwrap().clone());
    store.take_changed();
    store.replace_from_pairs(vec![(r"root\a".into(), json!({"value": 1}))]).unwrap();
    assert!(store.take_changed().is_empty());
    store.replace_from_pairs(vec![(r"root\a".into(), json!({"value": 2}))]).unwrap();
    assert_eq!(store.take_changed(), vec![r"root\a".to_string()]);
}

#[test]
fn revision_state_is_not_serialised() {
    let mut store = NodeStore::new();
    store.merge(r"root\a", &json!({"value": 1}).as_object().unwrap().clone());
    let text = serde_json::to_string(&store).unwrap();
    let restored: NodeStore = serde_json::from_str(&text).unwrap();
    assert_eq!(restored.revision(), 0);
    assert!(restored.take_changed().is_empty());
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stomp-protocol node::tests`
Expected: FAIL — `revision`/`take_changed` do not exist.

- [ ] **Step 3: Implement the revision**

Add fields with `#[serde(skip)]`:

```rust
#[serde(skip)]
revision: u64,
#[serde(skip)]
changed: std::collections::BTreeSet<String>,
```

Add private `fn record_change(&mut self, path: String)` that increments `revision` and inserts into `changed`. `merge` compares each key against the existing node and records once if any value differs. `set_value` compares the `value` field. `insert` compares the whole node. `remove` records only when a node existed. `replace_from_pairs` builds the new map, records each path whose old/new node differs, then assigns.

- [ ] **Step 4: Run the tests and the protocol suite**

Run: `cargo test -p stomp-protocol`
Expected: PASS, including the new tests and the existing `node_fixture` test.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-protocol/src/node.rs
git commit -m "perf: track value-change revisions in the node store"
```

---

### Task 2: Device change accessor and refresh fallback fix

**Files:**
- Modify: `crates/stomp-device/src/device.rs`
- Test: inline `#[cfg(test)] mod tests` in `device.rs`

**Interfaces:**
- Produces: `Device::take_changed(&mut self) -> Vec<String>` and `Device::store_revision(&self) -> u64`.
- Fixes: `refresh_full_state` runs the nine fallback path probes only when both `browse root` and `read root` produced no data.

- [ ] **Step 1: Write the failing fallback test**

Add a scripted-transport test: `browse root` fails/times out, `read root` succeeds, and the transport records writes. Assert no write contains `root\app\preset` or `root\presets` (the fallback probes), and the call returns `Ok`.

Use the existing `ScriptedTransport` + `Step::new` patterns; a browse step with `drop_reply(true)` and a read-root step with a valid reply, then `device.refresh_full_state()`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stomp-device refresh_full_state_skips_probes_after_read_root`
Expected: FAIL — the fallback probes are written.

- [ ] **Step 3: Add the accessors and fix the condition**

```rust
pub fn take_changed(&mut self) -> Vec<String> { self.nodes.take_changed() }
pub fn store_revision(&self) -> u64 { self.nodes.revision() }
```

Change `if browsed == 0 {` before the fallback loop to `if !received {`. Keep the existing "both unanswered" early return.

- [ ] **Step 4: Run the device suite**

Run: `cargo test -p stomp-device`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs
git commit -m "perf: expose node changes and skip dead fallback probes"
```

---

### Task 3: Actor emits change-only snapshots plus meters

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Test: inline `#[cfg(test)] mod tests` in `actor.rs`

**Interfaces:**
- Produces: `const METERS_EVENT: &str = "device://meters"`.
- Produces: `fn is_meter_path(path: &str) -> bool` and `enum PollEmission { Full, MetersOnly, NoChange }` with `fn poll_emission(changed: &[String], store_revision: u64, last_store_revision: u64) -> PollEmission`.
- Produces: `fn stamp_with(&mut self, snapshot: DeviceSnapshot, store_revision: u64, connected: bool, auth_changed: bool) -> DeviceSnapshot`, and `emit_snapshot` uses it instead of `snapshot_signature`.
- Emits: `device://snapshot` only for `PollEmission::Full`; `device://meters` on every successful poll.

- [ ] **Step 1: Write the failing emission tests**

```rust
#[test]
fn meter_paths_are_meters_only() {
    let changed = vec![
        r"root\sys\_meters\_in0".to_string(),
        r"root\sys\_meters\_out1".to_string(),
    ];
    assert_eq!(poll_emission(&changed, 5, 5), PollEmission::MetersOnly);
}

#[test]
fn a_board_path_forces_a_full_snapshot() {
    let changed = vec![r"root\app\amp\gain".to_string()];
    assert_eq!(poll_emission(&changed, 6, 5), PollEmission::Full);
}

#[test]
fn unchanged_store_revision_emits_nothing_but_meters() {
    assert_eq!(poll_emission(&[], 5, 5), PollEmission::NoChange);
}

#[test]
fn stamp_bumps_revision_only_on_a_real_change() {
    let mut actor = test_actor();
    actor.revision = 4;
    actor.last_store_revision = 10;
    actor.last_connected = true;
    let mut snapshot = test_snapshot(); // add this helper next to test_actor()
    snapshot.revision = 0;
    let same = actor.stamp_with(snapshot.clone(), 10, true, false);
    assert_eq!(same.revision, 4);
    let changed = actor.stamp_with(snapshot, 11, true, false);
    assert_eq!(changed.revision, 5);
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: FAIL — helpers do not exist.

- [ ] **Step 3: Implement change-only emission**

In `tick`, after a successful read:

```rust
let changed = device.take_changed();
let store_revision = device.store_revision();
match poll_emission(&changed, store_revision, self.last_store_revision) {
    PollEmission::Full => {
        let snapshot = device.state();
        self.emit_snapshot(snapshot, store_revision);
    }
    PollEmission::MetersOnly | PollEmission::NoChange => {
        let meters = stomp_device::snapshot::meters(device.nodes());
        if let Some(last) = self.last_snapshot.as_mut() { last.meters = meters.clone(); }
        self.emit(METERS_EVENT, meters);
    }
}
```

`emit_snapshot` stamps with `store_revision`, updates `last_store_revision`, stores `last_snapshot`, and emits `device://snapshot`. Remove `snapshot_signature`. On connect/refresh/write, stamp with `device.store_revision()` and the current auth/connected state. Meters are also emitted once after a full snapshot so the next 500 ms bar update is never missed.

- [ ] **Step 4: Run the actor and desktop tests**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: PASS, including the existing stale-generation, backoff and reconnect tests.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: emit full snapshots only when state changes"
```

---

### Task 4: UI meters event and unchanged-revision early-out

**Files:**
- Modify: `apps/desktop/ui/src/ipc/client.ts` (`RustMeters` type)
- Modify: `apps/desktop/ui/src/ipc/events.ts`
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`applyMeters`, early-out)
- Test: `apps/desktop/ui/src/stores/useAppStore.meters.test.ts`

**Interfaces:**
- Produces: `type RustMeters = RustSnapshot['meters']`.
- Produces: store action `applyMeters(meters: RustMeters): void`.
- Changes: `applyDeviceSnapshot` returns early when `snapshot.revision === state.save.revision`, after updating meters only if they differ.

- [ ] **Step 1: Write the failing store test**

```ts
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from './useAppStore';

const fixture = JSON.parse(readFileSync(
  new URL('../../../../../fixtures/snapshots/simulator-2.4.4.json', import.meta.url), 'utf8',
)) as { snapshot: any };

beforeEach(() => {
  const state = useAppStore.getState();
  useAppStore.setState({
    connection: { ...state.connection, mode: 'device', connected: true, connecting: false },
    save: { ...state.save, revision: 0 },
  });
});

describe('meters and unchanged revisions', () => {
  it('applies meters without touching the board', () => {
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    const blocks = useAppStore.getState().blocks;
    useAppStore.getState().applyMeters({ input: [0.5, 0.25], output: [0.75, 0.1] });
    expect(useAppStore.getState().meters.input).toEqual([0.5, 0.25]);
    expect(useAppStore.getState().blocks).toBe(blocks);
  });

  it('ignores a snapshot whose revision did not change', () => {
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    const before = useAppStore.getState();
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot });
    const after = useAppStore.getState();
    expect(after.lists).toBe(before.lists);
    expect(after.blocks).toBe(before.blocks);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.meters.test.ts`
Expected: FAIL — `applyMeters` is not a function; the second test fails on reference identity.

- [ ] **Step 3: Add the event, action, and early-out**

In `client.ts`: `export type RustMeters = RustSnapshot['meters'];`.
In `events.ts`: register `listen<RustMeters>('device://meters', e => useAppStore.getState().applyMeters(e.payload))` and unsubscribe it.
In the store interface and implementation: `applyMeters` sets `meters` only when the tuple values differ.
In `applyDeviceSnapshot`, after the mode/revision guards:

```ts
if (snapshot.revision === state.save.revision) {
  lastDeviceSnapshot = snapshot;
  return;
}
```

Keep the existing `snapshot.revision < state.save.revision` rejection.

- [ ] **Step 4: Run the store suite and the UI smokes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores`
Run: `cd apps/desktop/ui && node scripts/ui-smoke.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/ipc/client.ts apps/desktop/ui/src/ipc/events.ts \
  apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.meters.test.ts
git commit -m "perf: apply meters separately and skip unchanged snapshots"
```

---

### Task 5: Build the snapshot once and the chain layout once

**Files:**
- Modify: `crates/stomp-protocol/src/router.rs` (`chain_blocks_with_layout`, `available_blocks_with_layout`)
- Modify: `crates/stomp-device/src/device.rs` (`state()`)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (reuse the refresh snapshot)
- Test: existing `crates/stomp-device/tests/snapshot_fixture.rs` + new inline router tests

**Interfaces:**
- Produces: `router::chain_blocks_with_layout(store: &NodeStore, layout: &ChainLayout) -> Vec<ChainBlock>` and `router::available_blocks_with_layout(store: &NodeStore, layout: &ChainLayout) -> Vec<Value>`.
- Changes: `Device::state()` calls `load_chain` once and passes the layout to both.
- Changes: actor `tick` uses the `DeviceSnapshot` returned by `refresh_full_state` instead of calling `state()` again.

- [ ] **Step 1: Write the failing router test**

```rust
#[test]
fn layout_variants_match_the_existing_helpers() {
    let store = fixture_node_store();
    let layout = load_chain(&store).expect("router");
    assert_eq!(chain_blocks_with_layout(&store, &layout), chain_blocks(&store));
    assert_eq!(available_blocks_with_layout(&store, &layout), available_blocks(&store));
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stomp-protocol router::tests::layout_variants`
Expected: FAIL — the functions do not exist.

- [ ] **Step 3: Implement the layout variants and reuse**

Move the bodies of `chain_blocks`/`available_blocks` into the `_with_layout` functions; keep the public wrappers loading the layout and delegating.

In `Device::state()`: load the layout once, compute `slots` once, call `chain_blocks_with_layout` and `available_blocks_with_layout`, then `capabilities`. Build `ChainView` with those values.

In `actor::tick`: capture the `Result<DeviceSnapshot, ProtocolError>` from `refresh_full_state` when browsing, and use the returned snapshot for the full emission instead of calling `device.state()` again. On a non-browse poll, call `device.state()` only when `poll_emission` says `Full`. Keep the existing error handling and strike counter unchanged; do not introduce a `?` that changes the tick signature.

- [ ] **Step 4: Run the fixture characterisation and the microbench**

Run: `cargo test -p stomp-device --test snapshot_fixture`
Run: `cargo bench -p stomp-device --bench snapshot -- --sample-size 10`
Expected: PASS and a measurable `library_lists`/state-build reduction versus the Plan 1 baseline.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-protocol/src/router.rs crates/stomp-device/src/device.rs \
  apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: build chain views once per snapshot"
```

---

### Task 6: One MIDI target index and one-pass library lists

**Files:**
- Modify: `crates/stomp-device/src/midi.rs`
- Modify: `crates/stomp-device/src/snapshot.rs`
- Test: existing `snapshot_fixture.rs` + inline tests

**Interfaces:**
- Internal: `midi_view` builds `build_target_index` once and passes it to `link_targets_with_index`.
- Internal: `library_lists` builds `preset_references` once, a `(list_path, capture) -> Vec<preset_index>` map once, and an active-selector map in one store pass.

- [ ] **Step 1: Write the failing library-list test**

Add a test with two capture lists and presets referencing the same capture; assert each `LibraryList` slot's `used_by` contains the preset indexes and that `active` is true only for the selected slot. This pins the current output while the implementation changes.

- [ ] **Step 2: Run the test to verify the current behaviour is captured**

Run: `cargo test -p stomp-device --test snapshot_fixture`
Expected: PASS (the new test passes before the refactor; it is the characterisation net).

- [ ] **Step 3: Refactor for single passes**

In `midi.rs`, build `target_index` once in `midi_view` and pass it to `link_views`/`link_targets`. Keep the public signatures unchanged.

In `snapshot.rs`, replace the per-slot reference scan with:

```rust
let mut used_by: HashMap<(String, String), Vec<usize>> = HashMap::new();
for reference in preset_references(store) { ... }
```

and compute active slots for all lists in one store pass; `find_active_slots` may remain for callers but the new path uses the map.

- [ ] **Step 4: Verify and measure**

Run: `cargo test -p stomp-device`
Run: `cargo bench -p stomp-device --bench snapshot -- --sample-size 10`
Expected: PASS; `library_lists` and `midi_view` medians lower than the Plan 1 baseline.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/midi.rs crates/stomp-device/src/snapshot.rs
git commit -m "perf: index MIDI targets and preset references once"
```

---

### Task 7: Single-pass browse parsing

**Files:**
- Modify: `crates/stomp-device/src/device.rs` (`request`, `handle_lines`, `browse_root`)
- Modify: `crates/stomp-protocol/src/frame.rs` only if a no-copy parse is needed
- Test: inline device tests + the fixture characterisation

**Interfaces:**
- Internal: `request` gains a merge mode so `browse_root` can skip per-line merges and build the new store once.

- [ ] **Step 1: Write the failing test**

Add a test that a browse response is merged into a fresh store exactly once: after `browse_root`, the store equals the parsed response and `take_changed()` reports only paths whose values differ from the previous store.

- [ ] **Step 2: Run it to verify the current double merge**

Run: `cargo test -p stomp-device browse_root`
Expected: the new assertion fails or is not yet expressible; document the current double-merge with a counter if needed.

- [ ] **Step 3: Implement the merge mode**

Add `enum LineMerge { Apply, SkipNodes }`. `request` passes it to `handle_lines`; auth/token handling still runs for both. `browse_root` uses `SkipNodes`, collects `(path, value)` pairs, and calls `replace_from_pairs` once.

- [ ] **Step 4: Verify with the fixture and a dead transport**

Run: `cargo test -p stomp-device`
Run: `cargo test -p stomp-device --test snapshot_fixture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs
git commit -m "perf: parse browse responses into a fresh node store once"
```

---

### Task 8: Fix poll timing, strike resets, and shutdown sleeps

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Modify: `apps/desktop/src-tauri/src/commands.rs` (`read_tuner`)
- Test: inline actor tests and a commands test

**Interfaces:**
- Changes: `last_poll`/`last_browse` are set after the blocking operation returns; `Actor::snapshot()` no longer resets `consecutive_errors`; `tuner_close` no longer sleeps on the actor thread.
- Changes: `read_tuner` reads `TUNER_ON_PATH` every poll, `TUNER_FREQ_PATH`/`TUNER_LEVEL_PATH` only while enabled, and `TUNER_REF_PATH` only on open or when the reference changes; timeouts drop to 150 ms.

- [ ] **Step 1: Write the failing timing tests**

```rust
#[test]
fn poll_timestamps_are_recorded_after_io() {
    // Use a scripted transport whose read delays 50 ms; assert last_poll is
    // >= started + 50 ms, not the pre-call instant.
}

#[test]
fn snapshot_reads_do_not_reset_the_error_strikes() {
    let mut actor = test_actor();
    actor.consecutive_errors = 2;
    let _ = actor.snapshot();
    assert_eq!(actor.consecutive_errors, 2);
}

#[test]
fn tuner_close_does_not_sleep_on_the_actor_thread() {
    // Wrap the close path with a timer or a scripted slow transport and assert
    // it returns in under 20 ms; the tuner-off retry can run on the next tick.
}

#[test]
fn tuner_reads_only_the_enabled_paths() {
    // Scripted transport with the tuner OFF: assert only TUNER_ON_PATH is read.
    // Scripted transport with the tuner ON: assert ON + FREQ + LEVEL are read
    // and REF is not re-read on every poll.
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `tick`, set `self.last_poll = Instant::now()` and (when browsing) `self.last_browse = Instant::now()` after the device call. In `snapshot()`, remove the strike reset; only successful device I/O resets it. In `tuner_close`, replace `thread::sleep(80ms)` with a scheduled retry (a `tuner_close_at` instant checked by `tick` or one extra read on the next poll) so the actor is never parked. In `commands::tuner_poll`, restructure `read_tuner` so an OFF tuner reads only `TUNER_ON_PATH`, an ON tuner reads ON/FREQ/LEVEL, and REF is cached from open; use 150 ms timeouts.

- [ ] **Step 4: Run the actor suite**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/actor.rs
git commit -m "fix: record poll timing after I/O and stop sleeping in the actor"
```

---

### Task 9: Hidden-window low-cadence polling

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs` (`SetForeground`, intervals)
- Modify: `apps/desktop/src-tauri/src/lib.rs` (window events)
- Modify: `apps/desktop/src-tauri/src/commands.rs` if a command wrapper is needed
- Test: inline actor tests

**Interfaces:**
- Produces: `ActorCommand::SetForeground { foreground: bool }` (no reply) and `ActorHandle::set_foreground(bool)`.
- Constants: `HIDDEN_POLL_INTERVAL = 5s`, `HIDDEN_BROWSE_INTERVAL = 30s`; visible stays 500 ms / 2 s.
- Hidden successful polls emit no `device://snapshot` or `device://meters`. Becoming foreground forces an immediate poll + browse and a full snapshot emission.

- [ ] **Step 1: Write the failing tests**

```rust
#[test]
fn hidden_waits_use_the_slow_interval() {
    let mut actor = test_actor();
    actor.device = Some(Device::scripted(Vec::new()));
    actor.foreground = false;
    assert!(actor.wait_duration() >= Duration::from_secs(1));
}

#[test]
fn foreground_transition_requests_an_immediate_refresh() {
    let mut actor = test_actor();
    actor.foreground = false;
    actor.set_foreground(true);
    assert!(actor.foreground);
    assert!(actor.last_poll <= Instant::now());
}
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cargo test -p stompstation-desktop --lib actor::tests`
Expected: FAIL.

- [ ] **Step 3: Implement foreground tracking**

Add `foreground: bool` (default true). `wait_duration` and `tick` choose the interval by foreground. In `handle`, apply `SetForeground`: on true set `last_poll = Instant::now() - 1s` and `last_browse = Instant::now() - 2s` to force the next tick to refresh; on false, leave the last timestamps but suppress emission. In `tick`, only emit when `self.foreground`.

In `lib.rs` setup, call `set_foreground` from a window event handler that computes `window.is_visible() && !window.is_minimized()` on focus/resize; initialise to true. Use a debounce of 100 ms so a resize storm does not spam the actor.

- [ ] **Step 4: Verify with the harness and manually**

Run: `scripts/perf/run-desktop.sh --scenario s2 --duration-ms 30000`
Minimize for 15 s, restore, confirm the board refreshes and meters resume; check the actor log shows one immediate poll.
Expected: no stale board, no missed reconnect.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/actor.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "perf: poll at a low cadence while the window is hidden"
```

---

### Task 10: Phase 1 checkpoint

**Files:**
- Modify: `docs/PERFORMANCE.md`

- [ ] **Step 1: Run the measured scenarios**

```bash
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
scripts/perf/run-desktop.sh --scenario s3 --duration-ms 60000 --short
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 10000
node scripts/perf/compare.mjs --before scripts/perf/baseline/<host>/<date>.json --after <new-results>
```

- [ ] **Step 2: Verify the expected deltas**

Expected: idle snapshot events per minute drop from 120 to only full snapshots on change; meters events stay at 120; idle CPU, bytes and UI commits fall materially; no board/meter behaviour change.

- [ ] **Step 3: Record the results**

Add a "Phase 1" row to `docs/PERFORMANCE.md` with absolute and percentage deltas. Do not tighten CI budgets yet.

- [ ] **Step 4: Commit**

```bash
git add docs/PERFORMANCE.md scripts/perf/results
git commit -m "docs: record phase 1 performance results"
```

---

### Task 11: Preserve unchanged store-slice references

**Files:**
- Modify: `apps/desktop/ui/src/ipc/mapSnapshot.ts` (equality helpers)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`applyDeviceSnapshot`)
- Test: `apps/desktop/ui/src/stores/useAppStore.references.test.ts`

**Interfaces:**
- Produces: `sameMaster`, `sameInput`, `sameEq`, `sameLists`, `sameMidi`, `sameAvailableBlocks`, `sameSlots`, `sameConnection` (structural comparators).
- Changes: `applyDeviceSnapshot` sets an existing slice unchanged when the comparator says equal; `save` only changes when `revision`/flags change.

- [ ] **Step 1: Write the failing reference test**

Apply the simulator fixture at revision N, then apply an equivalent snapshot at revision N+1 with only one block control changed (change the fixture's `chain.blocks[i].control_revision`). Assert `lists`, `availableBlocks`, `master`, `input`, `eq`, `midi`, `emptySlots` keep their previous references; `blocks` changes only for the affected block (Task 12 covers that; here assert the array is new when any block changed).

- [ ] **Step 2: Run it to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.references.test.ts`
Expected: FAIL — slices are replaced every time.

- [ ] **Step 3: Implement structural reuse**

Map each slice once into a local, compare with the current slice, and use the current reference when equal. For `lists`, compare list metadata and every slot field. For `midi`, compare channel, PC map entries, controllers/links, target list, fixed CCs and clock. For `eq`, compare band fields. For `connection`, compare the fields the UI reads; do not reuse when any differ.

- [ ] **Step 4: Run the full store suite and the harness**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores`
Run: `node scripts/perf/run-ui.mjs --scenario idle --duration-ms 10000`
Expected: PASS; idle commits drop versus Task 10's checkpoint.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/ipc/mapSnapshot.ts apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.references.test.ts
git commit -m "perf: preserve unchanged store slices on snapshots"
```

---

### Task 12: Preserve unchanged blocks and update slot positions

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`applyDeviceSnapshot`, `refreshChangedBlocks`)
- Test: `apps/desktop/ui/src/stores/useAppStore.references.test.ts`

- [ ] **Step 1: Write the failing tests**

- Applying a snapshot with one changed `control_revision` leaves every other block object reference-equal.
- Applying a snapshot whose chain order is unchanged but whose slot rows/cols changed updates `slotRow`/`slotCol` and `emptySlots` (this currently does not happen).

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.references.test.ts`
Expected: FAIL on both.

- [ ] **Step 3: Implement per-block reuse**

In the block merge, return the existing `block` when `on`, `fixed`, `link`, `label`, `controlRevision`, `slotRow` and `slotCol` are unchanged; otherwise build a new object for that block only. Set `blocks` to the new array only if at least one block changed. In `refreshChangedBlocks`, map only the fetched path and keep the rest of the array references.

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.references.test.ts
git commit -m "perf: reuse unchanged blocks and sync slot positions"
```

---

### Task 13: Local edits touch only the edited block

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`setControl`, `setMaster`, `setEqBand`, `setPresetColor`, pending cleanup)
- Test: `apps/desktop/ui/src/stores/useAppStore.edit-locality.test.ts`

- [ ] **Step 1: Write the failing tests**

- `setControl` on one block leaves all other block references equal.
- `setControl` does not call `cloneBlocks` when the edit joins an existing undo group (spy on `cloneBlocks` from `demoDevice` via `vi.mock`).
- A pending cleanup timer for an absent id returns the same `pending` array (subscribe and count notifications).

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.edit-locality.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement locality**

Compute `before = snapshotOf(state)` only inside `if (firstInGroup)`. In `blocks.map`, find the target block by id and update only it; return other blocks unchanged. Apply the same lazy snapshot pattern to `setMaster`, `setEqBand` and `setPresetColor`. In every pending cleanup timer, return `current` unchanged when `!current.pending.includes(id)`.

- [ ] **Step 4: Run the store suite and the drag harness**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores`
Run: `node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000`
Expected: PASS; drag commits/allocations fall versus the Plan 1 baseline.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.edit-locality.test.ts
git commit -m "perf: update only the edited block on control changes"
```

---

### Task 14: Coalesce and generation-guard device refreshes

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`collectDevice`, `refreshDevice`)
- Test: `apps/desktop/ui/src/stores/useAppStore.refresh.test.ts`

- [ ] **Step 1: Write the failing tests**

- Two concurrent `refreshDevice()` calls produce one `getSnapshot`/`refresh` call and one `selectBlock` per block (parallel).
- A refresh that resolves after `disconnect()` does not write state.
- A late refresh does not overwrite a newer pending control/master/eq value.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.refresh.test.ts`
Expected: FAIL (sequential selectBlock, no dedupe/guard).

- [ ] **Step 3: Implement**

Add module-level `refreshInFlight: Promise<void> | null` and a `connectionGeneration` counter incremented on connect/disconnect/demo. `refreshDevice` returns the in-flight promise when one exists. Fetch editors with `Promise.allSettled` and map results by path. After the awaits, bail when `connectionGeneration` changed or mode is no longer `device`. Overlay pending write values before `set` using the same helper `applyDeviceSnapshot` uses (extract it rather than duplicating).

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.refresh.test.ts
git commit -m "perf: coalesce refreshes and discard stale responses"
```

---

### Task 15: Narrow selectors and add render boundaries

**Files:**
- Modify: `App.tsx`, `components/kit/StatusBar.tsx`, `components/app/TitleBar.tsx`,
  `components/kit/PresetRail.tsx`, `components/kit/MasterStrip.tsx`,
  `features/board/BoardView.tsx`, `features/stage/StageView.tsx`,
  `features/settings/SettingsView.tsx`, `features/library/LibraryView.tsx`
- Test: `apps/desktop/ui/src/components/kit/StatusBar.test.tsx` (new Profiler test)

- [ ] **Step 1: Write the failing Profiler test**

Mount `StatusBar` under `<Profiler onRender={onRender}>`; set state so `save` is a new object with identical primitives; assert no extra commit after the initial render. Repeat for `connection` with identical fields used by the bar.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit/StatusBar.test.tsx`
Expected: FAIL — whole-object selectors cause a commit.

- [ ] **Step 3: Narrow selectors**

Replace whole-object subscriptions with primitive/derived selectors (`save.saving`, `save.edited`, `save.lastSaved`, `save.revision`, `connection.connected`, `connection.transport`, ...). For the few places that need multiple fields, use `useShallow` from `zustand/react/shallow`. Replace `App`'s `blocks` subscription with `blocks.length`; `BoardView`/`TitleBar` compute counts from the smallest selector or a tiny child. Do not change rendered output.

- [ ] **Step 4: Run unit, visual and a11y smokes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
Run: `node scripts/visual-baselines.mjs`
Run: `node scripts/a11y-smoke.mjs`
Expected: PASS with no baseline changes.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src
git commit -m "perf: narrow store selectors in shell and views"
```

---

### Task 16: Memoise pedals, knobs and rows

**Files:**
- Modify: `components/kit/SignalChain.tsx`, `components/kit/PedalShell.tsx`,
  `components/kit/Knob.tsx`, `components/kit/Inspector.tsx`,
  `components/kit/LevelMeter.tsx`, `components/kit/PresetRail.tsx`,
  `features/library/CaptureTable.tsx`
- Test: `node scripts/perf/run-ui.mjs --scenario knob-drag`; existing component tests

- [ ] **Step 1: Write the failing memo test**

Create `apps/desktop/ui/src/components/kit/PedalShell.memo.test.tsx`: mount `PedalShell` under `<Profiler onRender={onRender}>` with stable props, re-render it with the same props, and assert only the initial commit occurred. This pins the `React.memo` boundary; the whole-chain acceptance uses the perf harness's knob-drag commit count.

- [ ] **Step 2: Run to verify the current whole-chain render**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit/PedalShell.memo.test.tsx`
Expected: FAIL — no memo boundary.

Run: `node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000`
Expected: high commit/render count recorded.

- [ ] **Step 3: Implement**

Wrap `PedalShell`, `SortablePedal`, `Knob`, `LevelMeter`, `PresetRail` rows and capture rows in `React.memo` with structural prop comparison after Tasks 11-13 make block/control references stable. Replace `pending` Set props with `pending.has(block.id)` booleans, stabilise callbacks with `useCallback` or id-taking handlers, and memoise `chainItems`, `EmptyChainSlot` props and `getBlockKnobIds` results. Use a ref for wheel callbacks in `Knob` so native listeners register once.

- [ ] **Step 4: Run tests and the harness**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
Run: `node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000`
Expected: PASS; untouched shells no longer render; frame time improves.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components apps/desktop/ui/src/features
git commit -m "perf: memoise pedal shells, knobs and list rows"
```

---

### Task 17: EQ and meter rendering

**Files:**
- Modify: `components/kit/EqGraph.tsx`, `components/kit/ParametricEqPanel.tsx`,
  `features/amp-room/AmpRoomView.tsx`, `components/kit/LevelMeter.tsx`,
  `stores/useAppStore.ts` (batched EQ action)
- Test: `apps/desktop/ui/src/components/kit/EqGraph.test.tsx` (new), `LevelMeter.test.tsx`

- [ ] **Step 1: Write the failing tests**

- `EqGraph` with unchanged band props recomputes no `bandResponseDb` calls after a parent re-render (spy on `../lib/eq`).
- Ten pointer moves in one animation frame call `onChange` at most once (mock `requestAnimationFrame`).
- `setEqBands` (new store action) updates state once and still issues one write per changed path.
- `LevelMeter` with `active=false` starts no rAF loop and cleans up on unmount; changing the meter tuple restarts the loop at most once.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit/EqGraph.test.tsx src/components/kit/LevelMeter.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

`useMemo` the per-band and combined curve paths on the band values and graph bounds. RAF-throttle `EqGraph` pointer moves and wheel events; keep the final value. Add `setEqBands(patches: Array<{ index: number; field: 'frequency' | 'gain'; value: number }>)` that applies all patches in one `set`, records one undo group, and queues the same per-path coalesced writes. Memoise `EqGraph` and `MiniEq` and compute `MiniEq`'s curve in a memo. In `LevelMeter`, keep levels in refs, start the rAF loop only when `active`, and stop/cancel on cleanup.

- [ ] **Step 4: Run tests and the harness**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
Run: `node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000`
Expected: PASS; EQ drag long tasks/frame time improve.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components/kit/EqGraph.tsx \
  apps/desktop/ui/src/components/kit/ParametricEqPanel.tsx \
  apps/desktop/ui/src/features/amp-room/AmpRoomView.tsx \
  apps/desktop/ui/src/components/kit/LevelMeter.tsx \
  apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/components/kit/EqGraph.test.tsx \
  apps/desktop/ui/src/components/kit/LevelMeter.test.tsx
git commit -m "perf: memoise EQ curves and throttle graph drags"
```

---

### Task 18: Library, MIDI dialogs, timers, and listener cleanup

**Files:**
- Modify: `features/library/LibraryView.tsx`, `features/library/CaptureTable.tsx`,
  `components/app/MidiPcDialog.tsx`, `components/app/MidiControllersDrawer.tsx`,
  `App.tsx`, `components/kit/ControlLinkMenu.tsx`,
  `features/settings/WifiSettings.tsx`, `ipc/client.ts`, `stores/useAppStore.ts`
- Test: existing component tests + new `MidiPcDialog.test.tsx` stability test

- [ ] **Step 1: Write the failing tests**

`MidiPcDialog` open with an unchanged PC map does not reseed its draft when the parent re-renders with a structurally equal `pcMap`; `App` starts the tuner interval only when `tunerOpen || view === 'stage'` and upload ticking only while uploads exist; unmounting `App` before `startDeviceEvents()` resolves unsubscribes every listener; `disconnect()` cancels pending coalesced writes; `WifiSettings` does not start a second request while one is in flight.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/app/MidiPcDialog.test.tsx`
Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/App.events.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

Memoise `LibraryView`'s derived row arrays and capture-row renderer; wrap `CaptureTable` rows in `memo`. Give `MidiPcDialog` a map signature (or rely on Task 11's stable `midi` reference) and only reseed when the signature changes. Mount `MidiControllersDrawer`/dialogs only when open. Gate the tuner/upload intervals on their active state; clear on unmount. Consolidate `useMediaQuery` in `ControlField` through a single coarse-pointer context or a shared hook at the view level. In `startDeviceEvents`, use a disposed flag plus an array of unlisteners and wrap registration in `try/finally` so a partial failure unsubscribes earlier listeners. Add `cancelCoalesced()` to `ipc/client.ts` and call it from `disconnect`/`connectDemo`/connect. Add an in-flight guard and a 10-30 s cadence to `WifiSettings`, using the last snapshot where possible instead of re-reading. Add `loading="lazy"`, `decoding="async"`, width/height to TONE3000 artwork/avatars.

- [ ] **Step 4: Run tests and visual smokes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
Run: `node scripts/visual-baselines.mjs`
Run: `node scripts/mobile-smoke.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src
git commit -m "perf: stabilise dialogs, gate idle timers, and clean up listeners"
```

---

### Task 19: Lazy TONE3000/keyring and bootstrap work

**Files:**
- Modify: `apps/desktop/src-tauri/src/tone3000.rs`, `state.rs`, `commands.rs`
- Test: inline `tone3000.rs` tests

**Interfaces:**
- Changes: `Tone3000Service::new()` no longer reads the OS keyring; `load_session_once()` runs on first session use and is called at most once.
- Changes: `get_bootstrap` becomes `async` and enumerates serial ports via `spawn_blocking`, or returns without blocking the main thread.

- [ ] **Step 1: Write the failing lazy-load test**

Add a test-only credential loader counter; construct the service twice, call the session-using path twice, and assert the loader ran once and not during `new()`.

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop --lib tone3000::tests`
Expected: FAIL — `new()` loads immediately.

- [ ] **Step 3: Implement**

Add `session_loaded: std::sync::atomic::AtomicBool` and `fn ensure_session_loaded(&self)`; call it from `access_token`, `status`, `restore_account` and `sign_out`. Guard with a `Mutex` so two concurrent first calls load once. In `commands::get_bootstrap`, make the command `async` and wrap `list_serial_ports()` in `tauri::async_runtime::spawn_blocking` when the port field is kept; otherwise remove the unused enumeration from the bootstrap path and keep `list_serial_ports` for the connection sheet.

- [ ] **Step 4: Run the desktop tests and startup smoke**

Run: `cargo test -p stompstation-desktop`
Run: `cd apps/desktop/ui && node scripts/startup-smoke.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/tone3000.rs apps/desktop/src-tauri/src/state.rs \
  apps/desktop/src-tauri/src/commands.rs
git commit -m "perf: load the keyring and serial ports lazily"
```

---

### Task 20: Defer and share update checks

**Files:**
- Modify: `apps/desktop/ui/src/lib/updates.ts`, `App.tsx`, `features/settings/SettingsView.tsx`
- Test: `apps/desktop/ui/src/lib/updates.test.ts`

- [ ] **Step 1: Write the failing tests**

- Two calls to `findNewerRelease` within 5 minutes share one fetch and one in-flight promise.
- A second call sends `If-None-Match` after a first response with an `ETag`.
- `announceLaunchUpdate` does not fetch before `ready` resolves and caps toast retries at 10.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/updates.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add a module-level `{ at, promise, etag, release }` cache keyed by app version; `fetchLatestRelease` takes an optional ETag and returns `{ release, etag, notModified }`. Keep the 12 s abort. `announceLaunchUpdate` awaits `ready` before starting the fetch (still checks every launch, but off the paint path) and stops retrying the toast after 10 attempts. About uses the same cache and sends a manual check only when the TTL expired, preserving the visible check-on-open behaviour.

- [ ] **Step 4: Run tests and the settings smoke**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/updates.test.ts`
Run: `node scripts/ui-smoke.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/lib/updates.ts apps/desktop/ui/src/App.tsx \
  apps/desktop/ui/src/features/settings/SettingsView.tsx \
  apps/desktop/ui/src/lib/updates.test.ts
git commit -m "perf: defer and share the release update check"
```

---

### Task 21: Lazy dialogs and split icons

**Files:**
- Modify: `apps/desktop/ui/src/App.tsx`
- Modify: `apps/desktop/ui/vite.config.ts`
- Test: existing startup/visual smokes + a bundle assertion script

- [ ] **Step 1: Write the failing bundle assertion**

Add to `scripts/perf/run-ui.mjs` or a new `scripts/perf/check-bundle.mjs` a check that `dist/index.html` has no modulepreload for an `icons-*.js` chunk and that the initial JS gzip total is below the recorded baseline. Run it; expect failure.

- [ ] **Step 2: Implement**

Lazy-import `ConnectionSheet`, `MidiControllersDrawer`, `MidiPcDialog`, `CommandPalette`, `ActivityDrawer`, `ShortcutsDialog`, `PresetDrawer` behind `Suspense` (fallback `null`), keeping them mounted only when open where possible. Remove the `icons` manual chunk from `vite.config.ts`; allow Vite to split icons with their importing views. Verify the connection sheet still appears at startup when no device is found.

- [ ] **Step 3: Run the bundle check and smokes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vite build && node ../../../scripts/perf/check-bundle.mjs`
Run: `node scripts/startup-smoke.mjs`
Run: `node scripts/visual-baselines.mjs`
Run: `node scripts/a11y-smoke.mjs`
Expected: PASS; startup/visual unchanged.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/ui/src/App.tsx apps/desktop/ui/vite.config.ts \
  scripts/perf/check-bundle.mjs
git commit -m "perf: lazy-load dialogs and split view icons"
```

---

### Task 22: Phase 2 and 3 checkpoint

- [ ] **Step 1: Run the interaction and startup scenarios**

```bash
scripts/perf/run-desktop.sh --scenario s1 --duration-ms 10000
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 10000
node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario views --duration-ms 10000
node scripts/perf/compare.mjs --before <phase-1-results> --after <phase-2-results>
```

- [ ] **Step 2: Verify the expected deltas**

Idle board commits at 0 after the initial render; knob drag commits limited to the edited shell/inspector; EQ drag at frame rate; cold-start markers earlier; initial JS gzip smaller.

- [ ] **Step 3: Update the report**

Add Phase 2 and Phase 3 rows to `docs/PERFORMANCE.md`. If a change shows no win, revert it and record the negative result.

- [ ] **Step 4: Commit**

```bash
git add docs/PERFORMANCE.md scripts/perf/results
git commit -m "docs: record phase 2 and 3 performance results"
```

---

## Plan 2 completion gate

- Phase 1 lands as one unit; meters update at 500 ms and board changes always arrive.
- All characterisation tests pass with no unreviewed diffs; wire bytes unchanged.
- Idle UI commits are zero after the first render; drags touch only the edited shell.
- Existing visual/a11y/keyboard/startup/mobile suites pass.
- Before/after numbers recorded for idle, drag, EQ, and startup.
