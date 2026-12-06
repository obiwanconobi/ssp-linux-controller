# MIDI controller configuration — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the full MIDI setup workflow — channel, six assignable controllers, parameter links and ranges, LEARN, 60-slot PC map, fixed CC reference, and clock status — to StompStation.

**Architecture:** The Rust device core owns discovery, validation, and writes, and exposes one `midi` view model on every `DeviceSnapshot`. Tauri commands forward typed operations through the single-owner actor. React renders a Settings section, a Controllers drawer, a parameter link menu, and a PC-map dialog from that snapshot; the store owns dirty/learn state.

**Tech Stack:** Rust, Tauri 2, React 19, TypeScript, Zustand, Radix UI, Vitest, Playwright, Rust simulator.

**Spec:** `docs/superpowers/specs/2026-12-06-midi-controller-configuration-design.md`

## Global Constraints

- Automated tests use the simulator only; never write to a connected pedal.
- Do not save a preset during a hardware probe. The current preset bundle is the backup.
- Controller discovery must match `type=item`, `item_type=module`, `value=mctrl`; never scan for `item_type=mctrl`.
- Linkable targets are visible continuous controls (`float`, `pfloat`, `number`) with an Inspector row. Exclude PNAM option switches and `root\app\parametric_eq*` bands.
- `lrn` is transient: toggling LEARN must not mark a preset edited. Only a learned `opt1_address` change does.
- Every PC-map write is exactly 60 entries and is conflict-aware; never write a partial array.
- Preset-scope controller edits mark the preset edited; global, channel, PC-map, and fixed-CC state do not.
- Remove the fake "MIDI over USB" toggle; do not add a replacement without a real node.
- Reuse existing design tokens, Radix Dialog/DropdownMenu, and the app's keyboard/focus conventions.
- Keep all user-facing copy plain and specific.

## Review Focus

- LEARN stuck ON when the drawer closes, the preset changes, or Save is pressed — must write OFF and never save an ON flag.
- Another client changes `root\cpst` while the dialog is open — Apply must show Reload/Overwrite and must not silently overwrite.
- A link points at a block hidden by the current model, a discrete switch, an EQ band, or a block outside the current preset — must not render as `Missing` or offer a nonsensical new link.
- A controller already has 3/3 links — linking a fourth parameter must not overwrite an existing link.
- Firmware without `mctrl` nodes — the drawer must degrade to an empty state while channel, PC map, fixed CC, and clock still work.

---

### Task 1: Rust MIDI view model and discovery

**Files:**
- Create: `crates/stomp-device/src/midi.rs`
- Modify: `crates/stomp-device/src/lib.rs`
- Modify: `crates/stomp-device/src/snapshot.rs` (`DeviceSnapshot` field)
- Modify: `crates/stomp-device/src/device.rs` (`state()` call)
- Test: unit tests in `crates/stomp-device/src/midi.rs`

**Interfaces:**
- Produces `MidiView`, `MidiChannelView`, `MidiPcMapView`, `MidiPcMapApplyResult`, `MidiScope`, `MidiControllerView`, `MidiLinkView`, `MidiLinkState`, `MidiTargetView`, `FixedCcView`, `MidiClockView`.
- Produces `pub fn midi_view(store: &NodeStore, chain: &ChainView) -> MidiView`.
- Produces `pub(crate) fn controller_paths(store: &NodeStore) -> Vec<(String, MidiScope, usize, String)>`.
- Produces `pub(crate) fn link_targets(store: &NodeStore, chain: &ChainView) -> Vec<MidiTargetView>`.
- `DeviceSnapshot` gains `#[serde(default)] pub midi: MidiView`.
- `DeviceSnapshot::default()` remains valid.

- [ ] **Step 1: Write the failing discovery test**

Create `midi.rs` tests with a synthetic store containing exactly the live shapes:
`root\app\output\pst\ctl1` and `root\settings\misc\ctl3` as
`{"type":"item","item_type":"module","value":"mctrl","desc":"..."}`. Assert
`midi_view(...).controllers.len() == 6`, scopes are `Preset`/`Global`, and a
`module` node without `value=mctrl` is ignored.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cargo test -p stomp-device midi::tests::discovers_all_six_controllers_from_live_shape`
Expected: FAIL because `midi_view` does not exist.

- [ ] **Step 3: Implement the view model and discovery**

Add the types from the spec. `midi_view` reads `midi_a`, `root\cpst`,
`root\midi_tempo`, `_cc1..22`, and the six `mctrl` modules. Build the target
index from all chain blocks plus `chain.available_blocks`, using
`block_editor(store, path)`. Set `MidiTargetView.active` from chain membership
and visibility, and `linkable` from continuous, non-option, non-EQ controls.
Controller links resolve to `Active`, `Inactive`, `Unsupported`, or `Missing`.
Export `midi` from `lib.rs` and call `midi_view(&self.nodes, &chain)` in
`Device::state()`.

- [ ] **Step 4: Add the remaining view tests**

```rust
#[test]
fn excludes_option_switches_and_parametric_eq_from_link_targets() { /* ... */ }

#[test]
fn resolves_active_inactive_unsupported_and_missing_links() { /* ... */ }

#[test]
fn maps_channel_pc_map_fixed_cc_and_clock() { /* ... */ }

#[test]
fn address_below_32_is_reported_as_not_set() { /* ... */ }

#[test]
fn missing_midi_nodes_yield_an_empty_view_without_panicking() { /* ... */ }
```

- [ ] **Step 5: Run the MIDI and snapshot tests**

Run: `cargo test -p stomp-device midi`
Run: `cargo test -p stomp-device snapshot`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/stomp-device/src/midi.rs crates/stomp-device/src/lib.rs \
  crates/stomp-device/src/snapshot.rs crates/stomp-device/src/device.rs
git commit -m "feat: expose MIDI controller view model"
```

### Task 2: Validated MIDI writes and PC-map conflict handling

**Files:**
- Modify: `crates/stomp-device/src/device.rs`
- Modify: `crates/stomp-device/src/midi.rs`
- Test: `crates/stomp-device/src/device.rs` tests

**Interfaces:**
- Produces `Device::set_midi_channel(&mut self, value: u8) -> Result<(), ProtocolError>`.
- Produces `Device::set_controller_source(&mut self, controller_path: &str, source: &str) -> Result<(), ProtocolError>`.
- Produces `Device::set_controller_address(&mut self, controller_path: &str, value: f64) -> Result<(), ProtocolError>`.
- Produces `Device::set_controller_learn(&mut self, controller_path: &str, on: bool) -> Result<(), ProtocolError>`.
- Produces `Device::set_controller_link(&mut self, controller_path: &str, slot: u8, target: Option<&str>) -> Result<(), ProtocolError>`.
- Produces `Device::set_controller_range(&mut self, controller_path: &str, slot: u8, min: f64, max: f64) -> Result<(), ProtocolError>`.
- Produces `Device::apply_midi_pc_map(&mut self, entries: &[usize], expected_base: Option<&[usize]>, force: bool) -> Result<MidiPcMapApplyResult, ProtocolError>`.
- Produces `midi::pc_entries(store: &NodeStore) -> Option<Vec<usize>>` and `midi::controller_by_path(...)`.

- [ ] **Step 1: Write failing write/validation tests**

Use `ScriptedTransport` and `command::write_value`, matching the existing
device tests. Cover:
`midi_channel_write_is_range_checked`,
`controller_source_requires_a_known_option`,
`controller_address_requires_midi_cc_and_32_to_127`,
`controller_link_rejects_non_linkable_targets`,
`controller_range_rejects_inverted_bounds`,
`pc_map_requires_60_valid_entries`.
Assert exact commands and read-back values, and assert rejected writes send no
transport bytes.

- [ ] **Step 2: Run one test to confirm it fails**

Run: `cargo test -p stomp-device midi_channel_write_is_range_checked`
Expected: FAIL because the setter does not exist.

- [ ] **Step 3: Implement the setters and write the PC-map tests**

Resolve a controller by discovered path and validate its node. Write
`opt1_address` as a float, `src`/`lrn` as strings, link nodes as strings, and
`min`/`max` as floats. Before linking, build `link_targets` from
`self.state().chain`; reject anything not active and linkable. `apply_midi_pc_map`
must `read_path(root\cpst)` before writing, return `Conflict { current, snapshot }`
without writing when `expected_base` differs and `force` is false, write the full
array, then `read_path` again and verify.

Add tests:
`pc_map_conflict_does_not_write`,
`pc_map_force_writes_and_reads_back`,
`pc_map_readback_mismatch_returns_an_error`.

- [ ] **Step 4: Run the device MIDI tests**

Run: `cargo test -p stomp-device midi_`
Run: `cargo test -p stomp-device pc_map`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs crates/stomp-device/src/midi.rs
git commit -m "feat: validate and write MIDI controller settings"
```

### Task 3: Tauri commands and actor wiring

**Files:**
- Modify: `apps/desktop/src-tauri/src/commands.rs`
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`
- Test: `apps/desktop/src-tauri/src/actor.rs` tests

**Interfaces:**
- Produces commands `set_midi_channel`, `set_controller_source`,
  `set_controller_address`, `set_controller_learn`, `set_controller_link`,
  `set_controller_range`, `set_midi_pc_map`.
- Controller commands return `DeviceSnapshot`; `set_midi_pc_map` returns
  `MidiPcMapApplyResult`.
- Produces actor variants `SetMidiChannel`, `SetControllerSource`,
  `SetControllerAddress`, `SetControllerLearn`, `SetControllerLink`,
  `SetControllerRange`, `SetMidiPcMap`.

- [ ] **Step 1: Add the command and actor failing test**

Add an actor test using a scripted device that queues a PC-map read with a
different base and asserts `Conflict` returns without a write. Add a second test
that queues read → write → read and asserts `Applied`.

- [ ] **Step 2: Run the actor test to confirm it fails**

Run: `cargo test -p stompstation-desktop actor::tests::midi_pc_map_conflict`
Expected: FAIL because the command variants do not exist.

- [ ] **Step 3: Implement the commands and actor variants**

Add one `ActorCommand` variant per command. Controller writes use the existing
`write_snapshot` path with `WRITE_COOLDOWN`. PC map uses a dedicated
`write_midi_pc_map` helper that reads/writes through the actor's generation
guard, stamps both nested snapshots, and returns the typed result. Register all
seven commands in `lib.rs`.

- [ ] **Step 4: Run the actor tests and `cargo check`**

Run: `cargo test -p stompstation-desktop actor::tests::midi`
Run: `cargo check -p stompstation-desktop`
Expected: PASS/clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/commands.rs \
  apps/desktop/src-tauri/src/actor.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "feat: add MIDI Tauri commands and actor routing"
```

### Task 4: Simulator nodes and smoke coverage

**Files:**
- Modify: `crates/stomp-sim/src/main.rs`
- Modify: `scripts/smoke.sh`
- Test: simulator tests in `main.rs` and `scripts/smoke.sh`

**Interfaces:**
- Simulator exposes `midi_a`, `root\cpst`, `root\midi_tempo`, `_cc1..22`,
  `settings\misc\ctl3..5`, and `app\output\pst\ctl1..3`.
- Generic `write` already updates nodes; no special write path is required except
  optional `read root` deltas for `lrn`, `opt1_address`, and `_st`.

- [ ] **Step 1: Add failing simulator assertions**

In `main.rs` tests, assert the base node store contains six `mctrl` modules, a
60-entry `cpst`, and a `midi_a` enum. In `scripts/smoke.sh`, add a MIDI block
after the snapshot assertions that checks `snapshot["midi"]["channel"]["value"]`
and six controllers.

- [ ] **Step 2: Run the simulator test/smoke to confirm failure**

Run: `cargo test -p stomp-sim midi`
Run: `./scripts/smoke.sh`
Expected: FAIL because the nodes are absent.

- [ ] **Step 3: Add the nodes and smoke writes**

Add the six controllers with one linked parameter, full `_cc1..22`, identity
`cpst`, and `midi_tempo=0.0`. Add `read root` deltas for controller `_st`,
`lrn`, and `opt1_address` so the 500 ms poll sees learn/address changes. Extend
smoke with channel, source, address, link/unlink, range, and full PC-map
write/read-back assertions.

- [ ] **Step 4: Run the simulator suite**

Run: `cargo test -p stomp-sim`
Run: `./scripts/smoke.sh`
Expected: PASS and the new MIDI assertions print.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-sim/src/main.rs scripts/smoke.sh
git commit -m "test: cover MIDI controller nodes in the simulator"
```

### Task 5: UI types, snapshot mapping, and demo state

**Files:**
- Modify: `apps/desktop/ui/src/types.ts`
- Modify: `apps/desktop/ui/src/ipc/client.ts`
- Modify: `apps/desktop/ui/src/ipc/mapSnapshot.ts`
- Modify: `apps/desktop/ui/src/ipc/mapSnapshot.test.ts`
- Create: `apps/desktop/ui/src/data/midi.ts`
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts`

**Interfaces:**
- Produces `MidiState`, `MidiController`, `MidiLink`, `MidiTarget`,
  `MidiLinkState`, `MidiScope`, `MidiChannel`, `MidiPcMap`, `FixedCc`,
  `MidiClock`, `MidiPcMapApplyResult`.
- Adds `RustMidi*` interfaces and optional `midi?: RustMidi` on `RustSnapshot`.
- Produces `mapMidi(snapshot: RustSnapshot): MidiState`.
- Adds `midi: MidiState` to `AppStore` and `MappedDevice`.
- Produces `INITIAL_MIDI` and `DEMO_MIDI` in `data/midi.ts`.

- [ ] **Step 1: Write failing mapping and store tests**

In `mapSnapshot.test.ts`, add a synthetic `midi` object to a snapshot copy and
assert channel, PC map, six controllers, link states, fixed CC, and clock map
correctly. In `useAppStore.test.ts`, set a snapshot with `midi` and assert
`applyDeviceSnapshot` stores it.

- [ ] **Step 2: Run the tests to confirm failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/ipc/mapSnapshot.test.ts src/stores/useAppStore.test.ts`
Expected: FAIL because the types and mapper are missing.

- [ ] **Step 3: Implement the types, mapper, and initial state**

Mirror the Rust field names with snake_case conversion in `mapMidi`. Default
missing `midi` to empty state. Add `midi` to the demo and empty boot states.
`DEMO_MIDI` should show six controllers, one active link, identity PC map, and
the fixed-CC table so the browser preview exercises the UI.

- [ ] **Step 4: Run the mapping/store tests**

Run: `./node_modules/.bin/vitest run src/ipc/mapSnapshot.test.ts src/stores/useAppStore.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/types.ts apps/desktop/ui/src/ipc/client.ts \
  apps/desktop/ui/src/ipc/mapSnapshot.ts apps/desktop/ui/src/ipc/mapSnapshot.test.ts \
  apps/desktop/ui/src/data/midi.ts apps/desktop/ui/src/stores/useAppStore.ts
git commit -m "feat: map MIDI snapshot into the UI state"
```

### Task 6: Store MIDI actions, dirty rules, LEARN, and Save

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts`
- Modify: `apps/desktop/ui/src/stores/useAppStore.test.ts`
- Modify: `apps/desktop/ui/src/ipc/client.ts`

**Interfaces:**
- Produces actions:
  - `setMidiChannel(value: number): void`
  - `setControllerSource(path: string, source: string): void`
  - `setControllerAddress(path: string, value: number): void`
  - `setControllerLearn(path: string, on: boolean): void`
  - `setControllerLink(path: string, slot: number, target: string | null): void`
  - `setControllerRange(path: string, slot: number, min: number, max: number): void`
  - `applyMidiPcMap(entries: number[], expectedBase: number[] | null, force?: boolean): Promise<MidiPcMapApplyResult | null>`
  - `openMidiControllers(scope?: MidiScope): void`, `openMidiPcMap(): void`,
    `setMidiControllersOpen(open: boolean): void`, `setMidiPcOpen(open: boolean): void`
- Produces `tauriClient.setMidiChannel`, `setControllerSource`,
  `setControllerAddress`, `setControllerLearn`, `setControllerLink`,
  `setControllerRange`, `setMidiPcMap`.

- [ ] **Step 1: Write failing store tests for dirty and learn**

Add tests:
`preset_controller_edits_mark_the_preset_edited`;
`global_controller_and_channel_edits_do_not_mark_the_preset_edited`;
`learn_toggle_without_an_address_change_does_not_dirty_the_preset`;
`learned_address_change_marks_a_preset_controller_edited`;
`save_stops_learn_before_calling_save`;
`preset_change_stops_learn_before_switching`;
`pc_map_conflict_keeps_the_draft_and_does_not_apply`.

Mock `tauriClient` methods and use real store state. Assert the exact action
calls and `save.edited`.

- [ ] **Step 2: Run the tests to confirm failure**

Run: `./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`
Expected: FAIL because the actions do not exist.

- [ ] **Step 3: Implement actions and learn tracking**

For preset-scope writes set `save.edited`; for global/channel/PC leave it
unchanged. Track `midiLearnStarts: Map<string, number | null>` when learn turns
on. In `applyDeviceSnapshot`, when a controller's `lrn` becomes false, compare
its address with the start value and set `edited` only for a changed preset
controller. Add `stopMidiLearn()` and await it in `savePreset`/`savePresetAs`;
queue it before `setPreset`. `applyMidiPcMap` calls the typed command, applies
`result.snapshot`, and returns the result for the dialog. In demo mode, update
`midi` locally and return `null`; the dialog treats `null` as applied.

- [ ] **Step 4: Run the store tests**

Run: `./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.test.ts apps/desktop/ui/src/ipc/client.ts
git commit -m "feat: add MIDI store actions and learn lifecycle"
```

### Task 7: Controllers drawer

**Files:**
- Create: `apps/desktop/ui/src/components/app/MidiControllersDrawer.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css`
- Test: `apps/desktop/ui/src/components/app/MidiControllersDrawer.test.tsx`

**Interfaces:**
- Consumes `midi`, `midiControllersOpen`, `setMidiControllersOpen`,
  controller actions, and `openMidiPcMap`.
- Produces `MidiControllersDrawer` with preset/global tabs, source, address,
  LEARN, live meter, link rows, range sliders, remove, and add-link picker.
- Uses `MidiLinkState` copy: active/inactive/unsupported/missing.

- [ ] **Step 1: Write failing drawer tests**

Render the drawer with `DEMO_MIDI` and assert:
- "This preset" and "Global" tabs show three controllers each;
- a `Ctrl` source hides address and LEARN;
- a full controller disables Add link;
- an `Inactive` link shows "Not in this preset", not "Missing";
- clicking Remove calls `setControllerLink(path, slot, null)`;
- closing the drawer while LEARN is ON calls `setControllerLearn(path, false)`.

- [ ] **Step 2: Run the test to confirm failure**

Run: `./node_modules/.bin/vitest run src/components/app/MidiControllersDrawer.test.tsx`
Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the drawer**

Use a Radix Dialog with the existing `.activity-drawer` shell classes plus new
MIDI classes. Keep scope in local state, defaulting to preset. Render a
searchable target picker as a nested dialog or dropdown. Commit range changes on
pointer/keyboard release. Show an empty state when there is no preset or no
`mctrl` nodes.

- [ ] **Step 4: Run the drawer test and lint**

Run: `./node_modules/.bin/vitest run src/components/app/MidiControllersDrawer.test.tsx`
Run: `./node_modules/.bin/tsc -b --pretty false`
Expected: PASS/clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components/app/MidiControllersDrawer.tsx \
  apps/desktop/ui/src/components/app/MidiControllersDrawer.test.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat: add the MIDI controllers drawer"
```

### Task 8: Parameter link menu and linked badges

**Files:**
- Create: `apps/desktop/ui/src/components/kit/ControlLinkMenu.tsx`
- Modify: `apps/desktop/ui/src/components/kit/Inspector.tsx`
- Modify: `apps/desktop/ui/src/styles/kit.css`
- Test: `apps/desktop/ui/src/components/kit/ControlLinkMenu.test.tsx`

**Interfaces:**
- Produces `ControlLinkMenu({ control, className? }: { control: Control; className?: string })`.
- Consumes `midi.controllers`, `setControllerLink`, and `openMidiControllers`.
- `Inspector` renders the menu and badge only for continuous controls where
  `!isOptionControl(control)` and the block is not `root\app\parametric_eq*`.

- [ ] **Step 1: Write failing menu tests**

Render `ControlLinkMenu` with a demo control and assert six controller items,
scope labels, full-controller disabled state, an existing link's Remove action,
and `setControllerLink` called with the first empty slot. Add an Inspector test
that a `pfloat` option switch has no menu.

- [ ] **Step 2: Run the tests to confirm failure**

Run: `./node_modules/.bin/vitest run src/components/kit/ControlLinkMenu.test.tsx`
Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the menu and badges**

Use Radix DropdownMenu. Show active links first, then preset and global link
options with `n / 3`. Disable full controllers and include a "Manage controllers"
item. Compute the badge text (`C1`, `G2`, `+n`) from existing links. Wrap the
continuous control field in `control-field-wrap` so the badge and trigger do not
shift the knob.

- [ ] **Step 4: Run the menu test and lint**

Run: `./node_modules/.bin/vitest run src/components/kit/ControlLinkMenu.test.tsx`
Run: `./node_modules/.bin/tsc -b --pretty false`
Expected: PASS/clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components/kit/ControlLinkMenu.tsx \
  apps/desktop/ui/src/components/kit/ControlLinkMenu.test.tsx \
  apps/desktop/ui/src/components/kit/Inspector.tsx \
  apps/desktop/ui/src/styles/kit.css
git commit -m "feat: link parameters to MIDI controllers"
```

### Task 9: PC-map dialog and preset-rail entry point

**Files:**
- Create: `apps/desktop/ui/src/components/app/MidiPcDialog.tsx`
- Modify: `apps/desktop/ui/src/components/kit/PresetRail.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css`
- Test: `apps/desktop/ui/src/components/app/MidiPcDialog.test.tsx`

**Interfaces:**
- Consumes `midi.pcMap`, `midiPcOpen`, `setMidiPcOpen`, `applyMidiPcMap`,
  `preset.names`.
- Produces a 20-bank × 3 grid with per-cell preset picker, "Reset to slot order",
  "Discard", "Apply", and a conflict state with Reload/Overwrite.

- [ ] **Step 1: Write failing PC-dialog tests**

Assert:
- 60 cells are rendered;
- changing a cell creates a draft and Apply sends one 60-entry array;
- Reset to slot order fills `0..59`;
- a conflict result shows Reload/Overwrite and does not clear the draft;
- an empty preset slot is labelled "Empty slot N".

- [ ] **Step 2: Run the test to confirm failure**

Run: `./node_modules/.bin/vitest run src/components/app/MidiPcDialog.test.tsx`
Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the dialog and rail item**

Use a Radix Dialog. Keep `draft` and `base` local. Pass `base` to
`applyMidiPcMap`. On conflict, show the two actions; Overwrite calls with
`force=true`; Reload re-seeds from the returned current array. Add "MIDI PC…"
to the PresetRail current-patch menu and set `midiPcOpen`.

- [ ] **Step 4: Run the dialog test and lint**

Run: `./node_modules/.bin/vitest run src/components/app/MidiPcDialog.test.tsx`
Run: `./node_modules/.bin/tsc -b --pretty false`
Expected: PASS/clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components/app/MidiPcDialog.tsx \
  apps/desktop/ui/src/components/app/MidiPcDialog.test.tsx \
  apps/desktop/ui/src/components/kit/PresetRail.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat: add the MIDI program change map dialog"
```

### Task 10: Settings → MIDI section

**Files:**
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css`
- Test: `apps/desktop/ui/src/features/settings/SettingsView.test.tsx`

**Interfaces:**
- Adds `Section` value `'midi'`, a Settings rail item, and a MIDI card group.
- Consumes `midi`, `setMidiChannel`, `openMidiControllers`, `openMidiPcMap`.
- Removes the fake "MIDI over USB" toggle from `Audio & pedal`.

- [ ] **Step 1: Write failing Settings tests**

Navigate to Settings → MIDI and assert:
- the channel select writes `setMidiChannel`;
- the fixed-CC table is derived from `midi.fixedCc`;
- "Manage controllers" calls `openMidiControllers`;
- "Edit PC map" calls `openMidiPcMap`;
- the fake "MIDI over USB" row is gone.

- [ ] **Step 2: Run the test to confirm failure**

Run: `./node_modules/.bin/vitest run src/features/settings/SettingsView.test.tsx`
Expected: FAIL because the section does not exist.

- [ ] **Step 3: Implement the section**

Add the `midi` section after Audio & pedal. Render channel, clock, controller
summary, PC-map summary with fallback warning, and a scrollable fixed-CC table.
Use existing `.settings-card`, `.settings-row`, and `.ref-table` patterns. Wire
buttons to the store. Remove the fake MIDI toggle.

- [ ] **Step 4: Run the Settings test and lint**

Run: `./node_modules/.bin/vitest run src/features/settings/SettingsView.test.tsx`
Run: `./node_modules/.bin/tsc -b --pretty false`
Expected: PASS/clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/features/settings/SettingsView.tsx \
  apps/desktop/ui/src/features/settings/SettingsView.test.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat: add Settings MIDI overview"
```

### Task 11: App integration, responsive layout, and end-to-end checks

**Files:**
- Modify: `apps/desktop/ui/src/App.tsx`
- Modify: `apps/desktop/ui/src/components/kit/MasterStrip.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css`
- Modify: `apps/desktop/ui/scripts/ui-smoke.mjs` (or add `scripts/midi-smoke.mjs`)
- Modify: `apps/desktop/ui/package.json` if adding a script
- Modify: `docs/DEVELOPMENT.md`, `docs/HARDWARE_VALIDATION.md`,
  `docs/mockups/midi/README.md` as needed

**Interfaces:**
- Mounts `MidiControllersDrawer` and `MidiPcDialog` at App level.
- Adds a `Controllers` button to `MasterStrip` with active-link count and
  `openMidiControllers()`.
- Adds responsive full-screen layout and keyboard/focus behavior.

- [ ] **Step 1: Add the failing Playwright flow**

Add a smoke that opens the Controllers drawer from the Master strip, asserts the
preset/global tabs, opens the parameter link menu from the Inspector, and opens
the PC-map dialog from the preset rail menu. Assert the drawer/dialog close with
Escape and restore focus.

- [ ] **Step 2: Run the smoke to confirm failure**

Run: `./node_modules/.bin/tsc -b --pretty false`
Run: `node scripts/ui-smoke.mjs`
Expected: FAIL because the buttons/mounts are missing.

- [ ] **Step 3: Wire the App-level surfaces and Master button**

Render both surfaces once in `App.tsx`. Add the Master button. Use existing
Dialog focus behavior. Add responsive CSS for phone widths: full-screen drawer,
stacked controller cards, one-bank PC rows, and bottom-sheet link menu.

- [ ] **Step 4: Run the full hardware-free suite**

Run:
`cargo fmt --all --check`
`cargo clippy --workspace --all-targets -- -D warnings`
`cargo test --workspace`
`./scripts/smoke.sh`
`cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`
`./node_modules/.bin/vitest run`
`./node_modules/.bin/vite build`
`node scripts/ui-smoke.mjs`
`node scripts/mobile-smoke.mjs`
`node scripts/a11y-smoke.mjs`
`node scripts/keyboard-smoke.mjs`
`node scripts/visual-states-smoke.mjs`
`node scripts/performance-smoke.mjs`
Expected: all PASS.

- [ ] **Step 5: Update baselines and docs, then commit**

Run: `node scripts/visual-baselines.mjs --update`
Inspect the new/changed screenshots, update `docs/DEVELOPMENT.md` project status,
and add the remaining hardware checks (PC recall, real CC LEARN, save/reload,
global-link persistence) to `docs/HARDWARE_VALIDATION.md`/`REMAINING_VALIDATION.md`.

```bash
git add apps/desktop/ui/src/App.tsx \
  apps/desktop/ui/src/components/kit/MasterStrip.tsx \
  apps/desktop/ui/src/styles/app.css apps/desktop/ui/package.json \
  apps/desktop/ui/scripts apps/desktop/ui/visual-baselines \
  docs/DEVELOPMENT.md docs/HARDWARE_VALIDATION.md docs/REMAINING_VALIDATION.md
git commit -m "feat: integrate MIDI controller configuration"
```

## Self-review against the spec

- **Channel:** Task 1 view model, Task 2 write, Task 10 UI.
- **Controllers:** Task 1 discovery, Task 2 writes, Task 7 drawer.
- **LEARN:** Task 2 toggle, Task 6 lifecycle, Task 7 button.
- **Links/ranges:** Task 1 states/targets, Task 2 validation, Task 8 menu, Task 7 drawer.
- **PC map:** Task 2 conflict-aware write, Task 9 dialog.
- **Fixed CC/clock:** Task 1 view, Task 10 table/status.
- **Dirty/save:** Task 6 tests and actions.
- **PNAM/EQ exclusions and four link states:** Tasks 1, 7, 8.
- **Mobile/a11y:** Task 11.
- **Hardware probes:** The reversible node probes are already logged; the four
  remaining checks are listed in Task 11 and the spec.
