# Capture-list drag reorder design

## Intent

Extend the preset-list drag reorder to the Library's capture lists: Amps → NAM /
Parametric NAM / VXAMP, Drives → NAM / Parametric NAM, and IRs → Cabinet IRs.
Each sub-menu is an independent device list; users should be able to drag a
named capture to a new slot and have the new order persist to the pedal.

The category tabs (Amps / Drives / IRs) and the sub-menu tabs themselves are
not reordered. "Including their sub-menus" means every list under those tabs.

## Current state

- `Device::move_list_item(list_path, from, to)` already implements protected
  `dmove`, tolerates a missing acknowledgement, and verifies the whole list by
  readback with insert-style semantics. `Device::move_preset` is a thin wrapper.
- The simulator's `dmove` handler already moves names, `used` arrays, and stored
  payloads for any list. The smoke script covers preset reorder only.
- The Tauri layer exposes only `move_preset`; there is no generic list command
  or client method.
- `LibraryView` renders the active capture list in a shared `LibraryTable`
  inside the 1.9k-line view. Rows are filtered by the search box and can be
  selected in Select mode. `VirtualRows` virtualizes above 80 rows; current
  firmware lists are at most 60 slots.
- `LibraryList` slots carry `index`, `name`, `used`, `active`, and `usedBy`.
  The active selector is resolved by capture name, so order changes do not
  change which capture is in use. `usedBy` is name-derived.
- Capture lists are addressed by short UI id (`nam_amp`, `ir_list`, …) and
  device path (`root\nam_amp`, `root\ir_list`, …) via `uploadTargetPath`.

## Goals

- Drag-reorder named captures in all six lists, including pointer/touch and
  keyboard drag.
- Preserve the existing table: search, Select mode, checkboxes, download,
  rename, delete, active/used-by status, empty-slot display, and virtual rows.
- Persist the new order to the pedal through a generic Tauri list-move command;
  verify by the device readback already implemented.
- Keep active-slot and used-by status attached to the capture name.
- Keep demo mode fully functional with local list reordering.
- Add smoke coverage that proves a moved capture's stored payload moves with it.

## Non-goals

- Reordering the Amps / Drives / IRs category buttons or their sub-menu tabs.
- Dragging captures between different lists or kinds (NAM into IRs, etc.).
- Reordering while a search filter is active. Drag is unavailable until the
  search is cleared.
- Undo/redo entries for capture reorder.
- Changing upload, download, rename, delete, or preset import behavior.
- Reordering the local-files table or the import-slot picker table.

## Anti-goals

- A device-mode drag must never look successful if the pedal rejected it or
  applied a different order; the UI must roll back and report the error.
- Reordering must never mark the preset edited or imply the preset needs saving.
- Reordering must not change which capture is active or which presets reference
  it. Those follow the name, not the slot index.
- A stale recent-upload highlight must not point at a different capture after a
  move.

## Constraints

- Firmware lists advertise `move=true`; the official command is
  `dmove <listPath>:{"index":from,"index2":to}`. It is password-protected and
  may not acknowledge. The existing `Device::move_list_item` handles this.
- Insert semantics are assumed and hardware-unverified. Reorder must fail
  loudly if the readback differs from the expected insert-style order.
- Search filtering must disable drag; the selected category/sub-menu is the
  full list, so indices map directly when no filter is active.
- The capture table virtualizes above 80 rows. Sortable rows must stay mounted,
  so drag is disabled above that threshold. Current lists are ≤60.
- The Tauri command must accept only the six capture list paths, not arbitrary
  device lists. Presets keep using `move_preset`.
- Reordering is order-only device data; it must not set `save.edited`.

## Approaches considered

### UI: sortable capture table

- **Separate card list for captures**: would duplicate the table and lose the
  shared search/selection/actions behavior.
- **HTML5 drag events on table rows**: no touch or keyboard story, inconsistent
  with the preset and chain drag patterns.
- **dnd-kit sortable table rows** (chosen): reuses the library already used by
  the signal chain and preset list, supports pointer/touch and keyboard, and
  keeps one table. Extract the table into `CaptureTable` so `LibraryView` does
  not grow further.

### Drag rendering

- **Transform table rows** with the standard sorting strategy: risks table
  reflow and misaligned cells.
- **Keep rows static with a `DragOverlay` and a highlighted drop row**
  (chosen): matches the signal-chain approach, avoids table layout surprises,
  and shows the target clearly. The list updates only after the store move.

### Backend command shape

- **Capture-specific `move_capture(listId, from, to)`**: convenient, but
  duplicates the list-path mapping and does not match the generic device layer.
- **Generic `move_list_item(list_path, from, to)` with a six-path allowlist**
  (chosen): mirrors the device API, lets the store pass `uploadTargetPath`, and
  keeps the preset command independent.
- **Reuse `move_preset` for captures**: wrong name and wrong validation surface.

### Filtered-table reorder

- **Reorder the visible subset**: hidden rows shift between the source and
  target, so the visible result is surprising.
- **Clear the search on drag start**: drag always works, but the list changes
  under the pointer.
- **Disable drag while filtering** (chosen): indices map directly, behavior is
  predictable, and the toolbar can explain "Clear search to reorder".

## Decisions

- Extract `CaptureTable` (and its sortable row) into
  `apps/desktop/ui/src/features/library/CaptureTable.tsx`. It keeps the current
  `LibraryTable` markup and props, adds `onReorder(from, to)`, and owns the
  dnd-kit context.
- A GripVertical handle sits in the Name cell before the type dot on named
  rows. Empty rows have no handle but remain droppable. Handles are absent in
  Select mode, when the search query is non-empty, and when the list exceeds
  the virtualization threshold. The toolbar shows "Clear search to reorder"
  when a query is blocking drag.
- dnd-kit uses `PointerSensor` with a 5 px activation distance,
  `KeyboardSensor` with sortable coordinates, `closestCenter`, a sortable
  context over the row slot indices, and a `DragOverlay`. Rows stay in place;
  the row under the pointer gets a drop-target class. On drag end,
  `onReorder(Number(active.id), Number(over.id))` is called only for different
  indices.
- Store action `reorderCapture(listId, from, to)` validates list existence,
  bounds, a non-empty source, and a real move. Demo mode applies an insert-style
  `arrayMove`, reassigns every slot `index` to its new position, recomputes
  `activeSlot` from the first `active` slot, and keeps `active`/`usedBy` on the
  moved slot objects. Device mode applies the same optimistic state, calls
  `tauriClient.moveListItem(uploadTargetPath(listId), from, to)`, applies the
  returned snapshot, and restores the previous list on failure.
- Reorder activity is recorded only after success, with a separate
  `Capture reorder failed` entry on rejection. A matching `recentUpload` highlight
  is cleared on reorder so it cannot point at the wrong capture.
- Tauri adds `ActorCommand::MoveListItem { list_path, from, to, reply }`,
  classified as a write, using `write_snapshot` with `WRITE_COOLDOWN`. The
  `move_list_item` command rejects paths outside the six capture lists. The
  client adds `moveListItem(listPath, from, to)`.
- The CLI adds `move-list-item <addr> <list-path> <from> <to>`. The smoke script
  uses it on `root\nam_amp` after the delete test, moving the named capture into
  the empty slot, then downloads the moved slot to prove the payload followed
  the name. The simulator already moves `used` arrays and payloads.
- Tests: store tests for demo move onto an empty slot with active/used-by
  preservation, device success, and device rejection with rollback; a
  `CaptureTable` component test for handles on named rows only and disabled in
  Select mode / filtered view; the existing device tests continue to cover the
  generic move primitive; smoke covers the CLI and payload move.
- Documentation: extend `docs/DEVICE_SAFETY.md`'s list-reorder section to cover
  capture lists and the payload-move risk; add a `docs/BACKLOG.md` row and bump
  its date; note that capture-list `dmove` still needs a hardware pass.

## What is left to the builder

- Exact class names and overlay styling for the capture rows.
- Whether `CaptureTable` keeps `VirtualRows` unchanged or wraps it; the 80-row
  guard is required either way.
- Exact activity/toast wording.
- Whether the recent-upload highlight is cleared or remapped after a move.
- Test placement and whether the drag-end mapping gets a small pure helper.
