# Capture-List Drag Reorder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add drag-and-drop reorder to the six Library capture lists (Amps → NAM / Parametric NAM / VXAMP, Drives → NAM / Parametric NAM, IRs), persisted to the pedal through the existing generic `dmove` device primitive.

**Architecture:** Add a generic `move_list_item` Tauri command restricted to the six capture paths, feed a new `reorderCapture` store action, and extract the capture table into a sortable `CaptureTable` using dnd-kit. Demo mode reorders locally; device mode updates optimistically, applies the returned snapshot, and rolls back on failure. The CLI and smoke script prove the moved payload follows the name.

**Tech Stack:** Tauri 2, Rust workspace, React 19, Zustand, dnd-kit, Vitest, Bash smoke script.

**Spec:** `docs/superpowers/specs/2026-12-11-capture-list-reorder-design.md`

## Global Constraints

- The device command is exactly `dmove <listPath>:{"index":from,"index2":to}`, password-protected, and may not acknowledge. `Device::move_list_item` already handles the protected request, timeout tolerance, and whole-list insert-style readback.
- The Tauri command accepts only `root\nam_amp`, `root\nam_drive`, `root\pnam_list`, `root\pnam_drive`, `root\ir_list`, and `root\vxamp_list`. Presets continue to use `move_preset`.
- Only named captures are draggable. Empty slots are drop targets. Select mode disables drag. A non-empty search query disables drag. Lists above 80 rows disable drag because sortable rows must stay mounted.
- Reordering must not set `save.edited`, must not change preset contents, and must not move a capture between lists.
- Active and used-by status follow the capture name, not the slot index. The headline `activeSlot` is recomputed after a local move.
- The table must keep its existing search, Select mode, checkbox, download, rename, delete, active/used-by status, empty-slot display, and virtual-row behavior.
- Do not commit generated `apps/desktop/src-tauri/gen/schemas/acl-manifests.json` churn from Tauri builds.
- Rust test/check: `cargo test -p stompstation-desktop --lib` and `cargo check -p stompstation-desktop --lib`.
- UI test/check: `cd apps/desktop/ui && ./node_modules/.bin/vitest run <path>` and `./node_modules/.bin/tsc -b --pretty false`.
- Smoke: `bash scripts/smoke.sh`.

## Review Focus

- **Filtered table:** with text in the search box, no handles are shown and no hidden row moves. Covered by Task 3's `captureReorderEnabled` test and handle assertions.
- **Select mode:** checkboxes and row-click selection still work, and drag is unavailable. Covered by Task 3's component test.
- **Active/used-by tracking:** moving the active capture updates `activeSlot` and keeps `usedBy` on the moved slot. Covered by Task 2's demo test.
- **Device rejection:** the list, indices, and active slot roll back, and the activity log records a failure rather than a success. Covered by Task 2's rejection test.
- **Payload alignment:** moving a capture into an empty slot carries its stored model payload. Covered by Task 4's smoke download assertion.

---

### Task 1: Generic Tauri capture-list move command

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs:120-130, 270-285, 738-750`
- Modify: `apps/desktop/src-tauri/src/commands.rs:18-22, 362-375, 1555-1630`
- Modify: `apps/desktop/src-tauri/src/lib.rs:98`
- Modify: `apps/desktop/ui/src/ipc/client.ts:617-620`

**Interfaces:**
- Consumes: `Device::move_list_item(&mut self, list_path: &str, from: usize, to: usize) -> Result<(), ProtocolError>`.
- Produces:
  - `ActorCommand::MoveListItem { list_path: String, from: usize, to: usize, reply: Reply<DeviceSnapshot> }`
  - `move_list_item(list_path: String, from: usize, to: usize) -> IpcResult<DeviceSnapshot>`
  - `tauriClient.moveListItem(listPath: string, from: number, to: number): Promise<RustSnapshot>`
  - `fn is_capture_list_path(path: &str) -> bool`

- [ ] **Step 1: Write the failing allowlist test**

In the `mod tests` block in `commands.rs`, add `is_capture_list_path` to the `use super::{...}` list and add:

```rust
    #[test]
    fn only_allows_capture_list_paths() {
        for path in [
            stomp_protocol::NAM_PATH,
            stomp_protocol::NAM_DRIVE_PATH,
            stomp_protocol::PNAM_PATH,
            stomp_protocol::PNAM_DRIVE_PATH,
            stomp_protocol::IR_PATH,
            stomp_protocol::VXAMP_PATH,
        ] {
            assert!(is_capture_list_path(path), "{path}");
        }
        assert!(!is_capture_list_path(stomp_protocol::PRESET_LIST_PATH));
        assert!(!is_capture_list_path(r"root\app\router"));
        assert!(!is_capture_list_path(r"root\nam_amp\extra"));
    }
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stompstation-desktop --lib only_allows_capture_list_paths`

Expected: compile error because `is_capture_list_path` does not exist.

- [ ] **Step 3: Add the allowlist and command**

In `commands.rs`, extend the protocol import with `IR_PATH`, `NAM_DRIVE_PATH`, `NAM_PATH`, `PNAM_DRIVE_PATH`, `PNAM_PATH`, and `VXAMP_PATH`, then add beside the command functions:

```rust
const CAPTURE_LIST_PATHS: [&str; 6] = [
    NAM_PATH,
    NAM_DRIVE_PATH,
    PNAM_PATH,
    PNAM_DRIVE_PATH,
    IR_PATH,
    VXAMP_PATH,
];

fn is_capture_list_path(path: &str) -> bool {
    CAPTURE_LIST_PATHS.contains(&path)
}
```

Add after `move_preset`:

```rust
#[tauri::command]
pub async fn move_list_item(
    state: State<'_, AppState>,
    list_path: String,
    from: usize,
    to: usize,
) -> IpcResult<DeviceSnapshot> {
    if !is_capture_list_path(&list_path) {
        return Err(IpcError::from(ProtocolError::InvalidRequest(format!(
            "{list_path} is not a supported capture list; reorder is limited to \
             the NAM/PNAM/IR/VXAMP lists"
        ))));
    }
    state
        .actor
        .call(|reply| ActorCommand::MoveListItem {
            list_path,
            from,
            to,
            reply,
        })
        .await
}
```

Register `commands::move_list_item` in `lib.rs` beside `commands::move_preset`.

- [ ] **Step 4: Add the actor variant and handler**

In `actor.rs`, after `MovePreset`:

```rust
    MoveListItem {
        list_path: String,
        from: usize,
        to: usize,
        reply: Reply<DeviceSnapshot>,
    },
```

Add `| Self::MoveListItem { .. }` to `is_write`. Add the handler after `MovePreset`:

```rust
            ActorCommand::MoveListItem {
                list_path,
                from,
                to,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.move_list_item(&list_path, from, to)
                });
            }
```

- [ ] **Step 5: Add the UI client method**

In `client.ts`, after `movePreset`:

```ts
  moveListItem: (listPath: string, from: number, to: number) =>
    invoke<RustSnapshot>('move_list_item', { listPath, from, to }),
```

- [ ] **Step 6: Run the test and compile checks**

Run: `cargo test -p stompstation-desktop --lib only_allows_capture_list_paths`
Expected: PASS.

Run: `cargo check -p stompstation-desktop --lib`
Expected: exit 0.

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`
Expected: exit 0.

- [ ] **Step 7: Commit**

```bash
cargo fmt --all
git add apps/desktop/src-tauri/src/actor.rs \
  apps/desktop/src-tauri/src/commands.rs \
  apps/desktop/src-tauri/src/lib.rs \
  apps/desktop/ui/src/ipc/client.ts
git commit -m "feat: add generic capture-list move command"
```

---

### Task 2: `reorderCapture` store action

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:183-186, 1542-1660`
- Test: `apps/desktop/ui/src/stores/useAppStore.test.ts:64-68, 1085+`

**Interfaces:**
- Consumes: `tauriClient.moveListItem(listPath, from, to)` and `uploadTargetPath(listId)`.
- Produces: `reorderCapture(listId: string, from: number, to: number): void`.

- [ ] **Step 1: Add the client mock**

In the `client` object in `useAppStore.test.ts`, next to `renamePreset`/`deleteListItem`:

```ts
  moveListItem: vi.fn(async () => fixture.snapshot),
```

- [ ] **Step 2: Write the failing store tests**

Add after the existing `reorderPreset` tests. Import `LibraryList` from `../types` at the top of the test file.

```ts
  it('reorders a capture list locally and keeps active and used-by status', () => {
    const list: LibraryList = {
      id: 'nam_amp',
      label: 'Amp models',
      kind: 'nam',
      slotSize: 65536,
      activeSlot: 1,
      slots: [
        { index: 0, name: 'First', used: true, active: false, usedBy: [] },
        { index: 1, name: 'Active', used: true, active: true, usedBy: [3] },
        { index: 2, name: 'Third', used: true, active: false, usedBy: [] },
        { index: 3, name: '', used: false, active: false, usedBy: [] },
      ],
    };
    useAppStore.setState({
      connection: { ...useAppStore.getState().connection, mode: 'demo' },
      lists: [list],
      recentUpload: { target: 'nam_amp', slot: 2, name: 'Third' },
      save: { ...useAppStore.getState().save, edited: false },
      activity: [],
    });

    useAppStore.getState().reorderCapture('nam_amp', 1, 3);

    const state = useAppStore.getState();
    const reordered = state.lists[0];
    expect(reordered.slots.map((slot) => slot.name)).toEqual(['First', 'Third', '', 'Active']);
    expect(reordered.slots.map((slot) => slot.index)).toEqual([0, 1, 2, 3]);
    expect(reordered.activeSlot).toBe(3);
    expect(reordered.slots[3].usedBy).toEqual([3]);
    expect(state.recentUpload).toBeNull();
    expect(state.save.edited).toBe(false);
    expect(state.activity[0].title).toBe('Capture reordered');
  });

  it('moves a capture on the device and applies the returned list', async () => {
    const moved = structuredClone(fixture.snapshot);
    moved.revision += 1;
    const list = moved.lists.find((entry) => entry.path === 'root\\nam_amp')!;
    const [first] = list.slots.splice(0, 1);
    list.slots.splice(1, 0, first);
    list.slots.forEach((slot, index) => {
      slot.index = index;
    });
    list.active_slot = list.slots.findIndex((slot) => slot.active);
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.moveListItem.mockResolvedValue(moved);

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.getState().reorderCapture('nam_amp', 0, 1);

    await vi.waitFor(() =>
      expect(client.moveListItem).toHaveBeenCalledWith('root\\nam_amp', 0, 1),
    );
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      const reordered = state.lists.find((entry) => entry.id === 'nam_amp')!;
      expect(reordered.slots[1].name).toBe('Match Brave Hi D 3');
      expect(reordered.activeSlot).toBe(1);
      expect(state.save.revision).toBe(moved.revision);
    });
  });

  it('restores a capture list when the device rejects the move', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = useAppStore.getState().lists.find((entry) => entry.id === 'nam_amp')!;
    const beforeNames = before.slots.map((slot) => slot.name);
    const beforeIndices = before.slots.map((slot) => slot.index);
    const beforeActive = before.activeSlot;
    client.moveListItem.mockRejectedValueOnce(new Error('device rejected reorder'));

    useAppStore.getState().reorderCapture('nam_amp', 0, 1);
    await vi.waitFor(() =>
      expect(useAppStore.getState().toast?.message).toContain('device rejected reorder'),
    );

    const state = useAppStore.getState();
    const after = state.lists.find((entry) => entry.id === 'nam_amp')!;
    expect(after.slots.map((slot) => slot.name)).toEqual(beforeNames);
    expect(after.slots.map((slot) => slot.index)).toEqual(beforeIndices);
    expect(after.activeSlot).toBe(beforeActive);
    expect(state.activity[0].title).toBe('Capture reorder failed');
    expect(state.save.edited).toBe(false);
  });

  it('ignores empty and no-op capture moves', () => {
    const list: LibraryList = {
      id: 'nam_amp',
      label: 'Amp models',
      kind: 'nam',
      slotSize: 65536,
      slots: [
        { index: 0, name: 'First', used: true, active: false, usedBy: [] },
        { index: 1, name: '', used: false, active: false, usedBy: [] },
      ],
    };
    useAppStore.setState({
      connection: { ...useAppStore.getState().connection, mode: 'demo' },
      lists: [list],
    });
    client.moveListItem.mockClear();

    useAppStore.getState().reorderCapture('nam_amp', 1, 0);
    useAppStore.getState().reorderCapture('nam_amp', 0, 0);
    expect(client.moveListItem).not.toHaveBeenCalled();
  });
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`

Expected: FAIL because `reorderCapture` is not a function.

- [ ] **Step 4: Add the interface and implementation**

In the `AppStore` interface, after `renameCapture`:

```ts
  reorderCapture: (listId: string, from: number, to: number) => void;
```

After `renameCapture`'s implementation:

```ts
  reorderCapture: (listId, from, to) => {
    const { lists, connection } = get();
    const list = lists.find((item) => item.id === listId);
    if (
      !list ||
      from === to ||
      from < 0 ||
      to < 0 ||
      from >= list.slots.length ||
      to >= list.slots.length ||
      !list.slots[from]?.used
    ) {
      return;
    }

    const before = list;
    const slots = [...list.slots];
    const [moved] = slots.splice(from, 1);
    slots.splice(to, 0, moved);
    const reordered = slots.map((slot, index) => ({ ...slot, index }));
    const activeSlot = reordered.find((slot) => slot.active)?.index;
    const detail = `${moved.name} · ${list.label} slot ${from + 1} → ${to + 1}`;
    const next = { ...list, slots: reordered, activeSlot };

    set((state) => ({
      lists: state.lists.map((entry) => (entry.id === listId ? next : entry)),
      recentUpload:
        state.recentUpload?.target === listId ? null : state.recentUpload,
    }));

    if (connection.mode !== 'device') {
      get().addActivity('Capture reordered', detail, 'neutral');
      return;
    }

    tauriClient
      .moveListItem(uploadTargetPath(listId), from, to)
      .then((snapshot) => {
        get().applyDeviceSnapshot(snapshot);
        get().addActivity('Capture reordered', detail, 'neutral');
      })
      .catch((error) => {
        set((state) => ({
          lists: state.lists.map((entry) => (entry.id === listId ? before : entry)),
        }));
        get().notify(ipcErrorMessage(error), 'bad');
        get().addActivity('Capture reorder failed', detail, 'warn');
        void get().refreshDevice();
      });
  },
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`

Expected: PASS, including the four capture tests.

- [ ] **Step 6: Type-check and commit**

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`
Expected: exit 0.

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts apps/desktop/ui/src/stores/useAppStore.test.ts
git commit -m "feat(ui): add reorderCapture store action"
```

---

### Task 3: Sortable capture table

**Files:**
- Create: `apps/desktop/ui/src/features/library/captureMeta.ts`
- Create: `apps/desktop/ui/src/features/library/CaptureTable.tsx`
- Create: `apps/desktop/ui/src/features/library/CaptureTable.test.tsx`
- Modify: `apps/desktop/ui/src/features/library/LibraryView.tsx:1-44, 60-78, 283-458, 1334-1366`
- Modify: `apps/desktop/ui/src/styles/app.css:4465-4555`

**Interfaces:**
- Consumes: `reorderCapture(listId, from, to)` from Task 2.
- Produces:
  - `captureReorderEnabled(list: LibraryList | undefined, query: string, selectMode: boolean): boolean`
  - `CaptureTable` props:

```ts
interface CaptureTableProps {
  list?: LibraryList;
  query: string;
  recentUpload: { target: string; slot: number; name: string } | null;
  presetNames: string[];
  targetLabel: string;
  selectMode: boolean;
  selected: Set<number>;
  onToggleSelect: (index: number) => void;
  onDelete: (slot: LibrarySlot) => void;
  onRename: (slot: LibrarySlot) => void;
  onDownload: (slot: LibrarySlot) => void;
  onReorder: (from: number, to: number) => void;
}
```

- [ ] **Step 1: Write the failing component test**

Create `CaptureTable.test.tsx`:

```tsx
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { CaptureTable, captureReorderEnabled } from './CaptureTable';
import type { LibraryList } from '../../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeList = (count: number): LibraryList => ({
  id: 'nam_amp',
  label: 'Amp models',
  kind: 'nam',
  slotSize: 65536,
  activeSlot: 0,
  slots: Array.from({ length: count }, (_, index) => ({
    index,
    name: `Capture ${index}`,
    used: true,
    active: index === 0,
    usedBy: [],
  })),
});

const props = (list: LibraryList) => ({
  list,
  query: '',
  recentUpload: null,
  presetNames: ['Preset 1'],
  targetLabel: 'Amps — NAM',
  selectMode: false,
  selected: new Set<number>(),
  onToggleSelect: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onDownload: vi.fn(),
  onReorder: vi.fn(),
});

describe('captureReorderEnabled', () => {
  it('requires a full, unfiltered, unselected list of at most 80 rows', () => {
    expect(captureReorderEnabled(makeList(60), '', false)).toBe(true);
    expect(captureReorderEnabled(makeList(81), '', false)).toBe(false);
    expect(captureReorderEnabled(makeList(60), 'capture', false)).toBe(false);
    expect(captureReorderEnabled(makeList(60), '', true)).toBe(false);
    expect(captureReorderEnabled(undefined, '', false)).toBe(false);
  });
});

describe('CaptureTable', () => {
  it('shows handles on named rows only and disables them while filtering or selecting', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const list = makeList(2);
    list.slots.push({ index: 2, name: '', used: false, active: false, usedBy: [] });

    await act(async () => root.render(<CaptureTable {...props(list)} />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(2);
    expect(container.textContent).toContain('Empty slot');

    await act(async () =>
      root.render(<CaptureTable {...props(list)} query="Capture 0" />),
    );
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);

    await act(async () =>
      root.render(<CaptureTable {...props(list)} selectMode />),
    );
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(3);

    await act(async () => root.unmount());
    container.remove();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/CaptureTable.test.tsx`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Create the shared capture metadata**

Create `captureMeta.ts`:

```ts
import type { LibrarySlotStatus } from '../../lib/libraryStatus';

export const KIND_LABEL: Record<string, string> = {
  nam: 'NAM',
  pnam: 'PNAM',
  ir: 'IR',
  vxamp: 'VXAMP',
};

export const SLOT_STATUS: Record<LibrarySlotStatus, { label: string; chip: string }> = {
  active: { label: 'Active', chip: 'chip--good' },
  'in-use': { label: 'In use', chip: 'chip--warn' },
  loaded: { label: 'Loaded', chip: '' },
  free: { label: 'Free', chip: 'chip--muted' },
};
```

- [ ] **Step 4: Implement `CaptureTable`**

Move the existing `LibraryTable` markup and behavior into `CaptureTable.tsx` with these additions:

- The exported helper:

```ts
export const captureReorderEnabled = (
  list: LibraryList | undefined,
  query: string,
  selectMode: boolean,
): boolean =>
  Boolean(list && !selectMode && !query.trim() && list.slots.length <= 80);
```

- A `SortableCaptureRow` rendered by `useSortable({ id: slot.index, disabled: !slot.used || !reorderEnabled })`. It renders the existing `<tr>` markup: checkbox in Select mode, type dot, name or "Empty slot", the status chip via `SLOT_STATUS`, target label (from the new `targetLabel` prop instead of `targetDef`), slot number, and the existing download/rename/delete buttons with their current labels and rules.
- Use a stable row key: `${list.id}:${slot.name}` for named rows and `${list.id}:empty:${slot.index}` for empty rows, so a reorder does not remount every row and lose keyboard focus.
- A named row with reorder enabled renders a `<button type="button" className="capture-row__handle" aria-label={`Reorder ${slot.name}`} title="Drag to reorder">` carrying the dnd-kit `attributes`/`listeners` and a `GripVertical` icon, inside the `.library-name` span before the type dot.
- The table wrapper is a `DndContext` with `PointerSensor` distance 5, `KeyboardSensor` with `sortableKeyboardCoordinates`, `closestCenter`, and `stayInPlace` sorting strategy. `onDragStart` records `activeIndex`; `onDragOver` records `overIndex`; `onDragEnd` clears both and calls `onReorder(Number(active.id), Number(over.id))` when they differ. `onDragCancel` clears both.
- A `DragOverlay` renders `.capture-row-drag-overlay` with the active slot number and name.
- A `SortableContext` over `rows.map((slot) => slot.index)` wraps the existing `VirtualRows` rendering. The `overIndex` row gets `capture-row--over`.
- Keep the existing empty states: missing list, and no rows matching the search.

- [ ] **Step 5: Wire `CaptureTable` into `LibraryView`**

- Import `CaptureTable` from `./CaptureTable` and `KIND_LABEL` from `./captureMeta`.
- Remove the local `LibraryTable` definition and the local `KIND_LABEL`/`SLOT_STATUS` constants.
- Remove now-unused `Pencil`, `Download`, and `Trash2` imports from `LibraryView` (they move to `CaptureTable`); keep `HardDrive` and `VirtualRows` for the other Library tables.
- Add `const reorderCapture = useAppStore((state) => state.reorderCapture);`.
- Replace the `<LibraryTable ... />` call with:

```tsx
            <CaptureTable
              key={activeList?.id ?? 'library-list'}
              list={activeList}
              query={query}
              recentUpload={recentUpload}
              presetNames={preset.names}
              targetLabel={activeTargetLabel}
              selectMode={selectMode}
              selected={selectedCaptures}
              onToggleSelect={toggleCapture}
              onReorder={(from, to) => {
                if (activeList) reorderCapture(activeList.id, from, to);
              }}
              onDelete={(slot) => {
                if (!activeList) return;
                setDeleteTarget({
                  kind: 'capture',
                  listId: activeList.id,
                  listLabel: activeList.label,
                  index: slot.index,
                  name: slot.name,
                  active: slot.active,
                });
              }}
              onRename={(slot) => {
                if (!activeList) return;
                setRenameTarget({
                  listId: activeList.id,
                  listLabel: activeList.label,
                  index: slot.index,
                  name: slot.name,
                  usedBy: slot.usedBy ?? [],
                });
                setRenameName(slot.name);
              }}
              onDownload={(slot) => void downloadCapture(slot)}
            />
```

- In the toolbar, after the search field, add when filtering:

```tsx
              {query.trim() && (
                <span className="library-toolbar__hint">Clear search to reorder</span>
              )}
```

- [ ] **Step 6: Add the styles**

In `app.css`, add:

```css
.capture-row__handle {
  display: grid;
  place-items: center;
  width: 18px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted-2);
  cursor: grab;
  touch-action: none;
}

.capture-row__handle:hover {
  background: var(--raised);
  color: var(--text-2);
}

.capture-row--over {
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  box-shadow: inset 0 -2px 0 var(--accent);
}

.capture-row-drag-overlay {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 260px;
  min-height: 38px;
  padding: 6px 12px;
  border: 1px solid var(--hairline);
  border-radius: 4px;
  background: var(--raised);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  color: var(--text-2);
  font-size: 12px;
}

.library-toolbar__hint {
  color: var(--muted);
  font-size: 10px;
}
```

- [ ] **Step 7: Run the UI checks**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/CaptureTable.test.tsx`
Expected: PASS.

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/CaptureTable.test.tsx src/stores/useAppStore.test.ts src/features/library/PresetSlotList.test.tsx`
Expected: PASS.

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`
Expected: exit 0.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/ui/src/features/library/captureMeta.ts \
  apps/desktop/ui/src/features/library/CaptureTable.tsx \
  apps/desktop/ui/src/features/library/CaptureTable.test.tsx \
  apps/desktop/ui/src/features/library/LibraryView.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat(ui): drag capture rows into a new order"
```

---

### Task 4: CLI, smoke coverage, and documentation

**Files:**
- Modify: `crates/stomp-cli/src/main.rs:241-291, 414-447`
- Modify: `scripts/smoke.sh:514-542`
- Modify: `docs/DEVICE_SAFETY.md:186-210`
- Modify: `docs/BACKLOG.md:7, 36`

**Interfaces:**
- Consumes: `Device::move_list_item`.
- Produces: `stomp move-list-item <addr> <list-path> <from> <to>` and a smoke payload-alignment assertion.

- [ ] **Step 1: Add the CLI command and usage**

Add beside `move-preset` in `crates/stomp-cli/src/main.rs`:

```rust
        "move-list-item" => {
            let values: Vec<String> = args.collect();
            if values.len() != 4 {
                usage_exit();
            }
            let mut device = open(&values[0])?;
            device.connect()?;
            device.move_list_item(&values[1], values[2].parse()?, values[3].parse()?)?;
            println!("{}", serde_json::to_string_pretty(&device.state())?);
        }
```

Add `move-list-item <addr> <list-path> <from> <to>` to `usage()`.

- [ ] **Step 2: Add the smoke assertion**

Append after the existing NAM delete assertion and before the preset reorder step:

```bash
echo "== reorder a capture into an empty slot =="
"$CLI" dump "$ADDR" >"$TMP/capture-before.json" 2>"$TMP/capture-before.log"
"$CLI" move-list-item "$ADDR" 'root\nam_amp' 1 0 >"$TMP/capture-after.json" 2>"$TMP/capture-after.log"
python3 - "$TMP/capture-before.json" "$TMP/capture-after.json" <<'PY'
import json, sys
before = next(l for l in json.load(open(sys.argv[1]))["lists"] if l["path"] == r"root\nam_amp")
after = next(l for l in json.load(open(sys.argv[2]))["lists"] if l["path"] == r"root\nam_amp")
assert after["slots"][0]["name"] == before["slots"][1]["name"], (before["slots"][:3], after["slots"][:3])
assert after["slots"][1]["name"] == "", (before["slots"][:3], after["slots"][:3])
assert after["slots"][1]["used"] is False, after["slots"][:3]
print("capture reorder assertion passed")
PY

"$CLI" download-list-item "$ADDR" 'root\nam_amp' 0 "$TMP/moved-capture.nam" >"$TMP/moved-capture.json" 2>"$TMP/moved-capture.log"
python3 - "$TMP/moved-capture.json" "$TMP/moved-capture.nam" <<'PY'
import json, sys
result = json.load(open(sys.argv[1]))
assert result["name"] == "64 Vibroverb D 2", result
data = json.load(open(sys.argv[2]))
assert data["metadata"]["name"] == "64 Vibroverb D 2", data.get("metadata")
print("moved capture payload assertion passed")
PY
```

- [ ] **Step 3: Update device-safety documentation**

In `docs/DEVICE_SAFETY.md`, rename `## Preset reorder` to `## List reorder` and extend it:

- Say the same order-only `dmove` applies to the six capture lists.
- Add: "The stored capture payload must move with the name. After the first hardware capture move, download the moved slot and load a preset that references it; confirm the payload, not just the name order."
- Keep the existing readback/swap and hardware-unverified notes.

- [ ] **Step 4: Update the backlog**

In `docs/BACKLOG.md`, bump `Last updated` to `2026-12-11` and add:

```markdown
| 25 | Capture lists could not be reordered from Library. | Added: drag handles on named rows in every Amps/Drives/IRs sub-menu; device mode sends the generic `dmove` and verifies by readback. `dmove` semantics and capture payload movement still need a hardware pass on 2.5.3. |
```

- [ ] **Step 5: Run the smoke suite**

Run: `bash scripts/smoke.sh`

Expected: `capture reorder assertion passed`, `moved capture payload assertion passed`, `preset reorder assertion passed`, and `SMOKE PASSED`.

- [ ] **Step 6: Commit**

```bash
cargo fmt --all
git add crates/stomp-cli/src/main.rs scripts/smoke.sh docs/DEVICE_SAFETY.md docs/BACKLOG.md
git commit -m "test: cover capture reorder in the simulator and CLI"
```

---

## Hardware validation after implementation

On the pedal:

1. Move a NAM capture and an IR capture to new slots, then refresh or reconnect and confirm the order.
2. Download the moved slots and confirm the payloads match the captures.
3. Load a preset that references a moved capture and confirm it still resolves and sounds correct.
4. Drag the captures back to their original slots.
5. If the pedal swaps instead of inserts, the app reports an error and restores the order; stop and report the observed order.
