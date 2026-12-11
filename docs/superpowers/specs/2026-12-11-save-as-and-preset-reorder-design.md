# Save As button and Library preset reorder design

## Intent

Two workflow gaps in the desktop UI:

1. Saving a patch under a new name is only reachable from the Patches rail's
   overflow menu. The title bar already has a Save button; it should have a
   Save As button beside it that opens the same dialog.
2. The Library → Presets tab lists every preset slot but cannot reorder them.
   Reordering matters because slot order defines the footswitch bank order, and
   the device exposes `dmove` for exactly this. Users should be able to drag a
   preset to a new slot in the Library, with the change persisted to the pedal
   when connected.

## Current state

- `TitleBar` calls `savePreset()` from its Save button. The Patches menu in
  `PresetRail` has a "Save as…" item that opens `PresetNameDialog` and calls
  `savePresetAs(name)`. The dialog state and configuration live inside
  `PresetRail`.
- `LibraryView` renders the Presets tab from `preset.names` as a flat grid of
  slot rows (`preset-slot-list`). There is no reorder action.
- The device protocol supports `dmove <listPath>:{"index":from,"index2":to}`.
  `stomp-protocol` already has `command::dmove`, but no app code uses it and
  `stomp-sim` does not implement it.
- The legacy protocol notes state that `root\presets` advertises `move=true`,
  is 60 slots, and the official app reorders with `dmove`. Every NAM/PNAM/IR/
  VXAMP capture list is also `move=true`, so a generic list move serves both.
- `dmove` response behavior and exact semantics have not been exercised by this
  app. The legacy notes describe move/reorder semantics, distinct from the
  unexplained `dswap` verb, so insert-style ordering is assumed and verified by
  reading the list back.

## Goals

- Add a Save As button next to the title bar Save button that opens the same
  popup and commits through the existing `savePresetAs` store action.
- Share one Save As dialog component between the title bar and the Patches
  menu so the two entry points cannot drift.
- Allow drag-and-drop reorder of named presets in Library → Presets, including
  pointer/touch and keyboard drag.
- Persist the order in demo mode (local preset state) and device mode (send
  `dmove` to the pedal, verify by readback, refresh the snapshot).
- Keep favorites and recent entries correct; they are keyed by preset name.
- Keep the current preset selected by name and recompute its slot index.
- Build the Rust move as a generic `move_list_item(list_path, from, to)` so
  capture-list reorder can reuse it later.
- Cover the new behavior with Rust, simulator/smoke, and UI tests.

## Non-goals

- Drag reorder in the NAM/PNAM/IR capture tables. The backend is generic, but
  the capture-table UI is out of scope for this change.
- Drag reorder in the Patches rail. Only Library → Presets gets the UI.
- Undo/redo entries for reordering.
- Changes to save, rename, delete, import, or export semantics.
- Bank grouping, move-up/move-down menu actions, or a new sort control.
- Reordering empty slots directly. Empty slots may be drop targets.

## Anti-goals

- A device-mode drag must never look successful if the pedal did not apply it;
  the UI must revert and report the failure.
- Dragging must not trigger row actions (export/delete) or change the selected
  preset's contents.
- Reordering must not mark the patch dirty or imply a save is needed.
- The Save As button must not bypass the existing name validation or duplicate
  name rejection.

## Constraints

- `dmove` is a password-protected command; it must go through the existing
  `request_protected` token path.
- The firmware may not acknowledge `dmove` with a node line. The client must
  tolerate a timeout after sending, then read the list and verify the result.
- Presets are identified by name throughout the UI (`favorites`, `recent`,
  `preset.current`), so reorder changes indices but not identities.
- The list contains empty slots. Only slots with a non-empty name can be
  dragged.
- Radix dialogs and dnd-kit are already dependencies; dnd-kit is already used
  by `SignalChain`.
- The Library Presets tab has no search filter, so a drop maps directly to
  source/target slot indices.
- The simulator must keep names, `used` arrays, and stored payloads aligned
  when a move happens.

## Approaches considered

### Save As dialog

- **Duplicate the dialog in `TitleBar`**: straightforward, but copies the
  title, description, validation wiring, and disabled rules, and the two copies
  will drift.
- **Shared `SavePresetAsDialog` component** (chosen): one component wraps
  `PresetNameDialog` with the established configuration; both entry points pass
  only `open`/`onOpenChange`. Smallest surface with no duplication.
- **Global store flag with a single app-level dialog**: centralizes instance
  count, but adds dialog state to the store for a purely local interaction and
  complicates focus return.

### Reorder interaction

- **HTML5 drag events**: no touch support and no keyboard story; inconsistent
  with the existing chain.
- **dnd-kit sortable** (chosen): already installed and used by the signal
  chain, supports pointer and keyboard sensors, and provides drop targeting
  without browser drag ghosts.
- **Move up/down buttons only**: accessible but not the requested interaction;
  could be added later as a fallback.

### Device persistence

- **Local-only reorder**: the next poll or reconnect would restore the pedal's
  order, so the feature would appear broken.
- **`dmove` with readback verification** (chosen): matches the official app's
  command, is one small write, and can be verified immediately.
- **Download and re-upload every preset payload**: theoretically portable but
  transfers many 32 KiB payloads and risks partial failure; rejected.

## Decisions

- `SavePresetAsDialog` wraps `PresetNameDialog` with title "Save patch as", the
  existing description and submit label, an empty initial name, the current
  preset names, disabled while `save.saving`, and `savePresetAs` as the submit
  handler. `PresetRail` uses it for its menu item; `TitleBar` renders its own
  instance with local open state.
- The title bar button sits immediately after Save, uses the existing Save As
  icon (CopyPlus), and is disabled when no preset is current or a save is in
  flight. It is hidden to an icon-only button at the same breakpoint as the
  Save label.
- The Library presets list becomes a dnd-kit sortable grid. Each named row gets
  a drag-handle button; empty rows render without a handle but remain drop
  targets. Pointer activation requires a 5 px drag. Select mode disables drag.
  The keyboard sensor uses sortable coordinates.
- On drop, `reorderPreset(from, to)` is called with list indices. It validates
  bounds, rejects no-ops and empty sources, and computes the new names with
  insert-style `arrayMove`.
- Demo mode applies the reordered names locally, recomputes
  `preset.index = names.indexOf(preset.current)` (leaving it unchanged when the
  current name is absent), records a "Preset reordered" activity entry, and
  does not touch `save.edited`.
- Device mode applies the same optimistic state, calls a new `move_preset`
  Tauri command, applies the returned snapshot, and on failure restores the
  previous names/index, notifies with the error, and refreshes the device.
- Rust adds a public `Device::move_list_item(list_path, from, to)` that:
  validates the node is a list, the source slot is named, and both indices are
  in range; sends `dmove` through the protected request path; treats a timeout
  after sending as "no acknowledgement"; reads the list back (retrying once if
  needed) and requires the moved name at the target index; then increments the
  revision. A thin `move_preset` resolves the preset list path from
  `preset_state` and delegates.
- The actor gets a `MovePreset` write command, the Tauri command accepts
  `from`/`to`, and `lib.rs` registers it. The `stomp` CLI gets
  `move-preset <address> <from> <to>`.
- The simulator implements `dmove`: it moves the list name, every `used` array
  entry, and stored payload entries for that list, then returns the updated
  list line. A smoke-script step moves a preset and asserts the new order and
  current index.
- Tests: Rust device tests for validation, successful move + readback, empty
  slot rejection, and no-op; a store test for demo move/current-index
  behavior; a UI test for the title bar Save As entry point. The existing
  smoke script covers the simulator and end-to-end device readback.
- Documentation records that preset reorder is implemented and that `dmove`
  semantics/response still need a hardware pass on 2.5.3.

## What is left to the builder

- Exact CSS class names and drag-state styling for the handle, dragging row,
  and overlay.
- Whether the sortable row is a small extracted component or inline in
  `LibraryView`.
- Exact activity/toast wording.
- Test placement and whether the TitleBar test mounts the full shell or only
  the component.
- Whether to expose the CLI move for capture lists at the same time; the
  device method is generic, but only the preset command is required.
