# Preset LED Colour Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the per-preset footswitch LED colour and let the user change it from the Master strip.

**Architecture:** The Rust snapshot reads `root\app\output\pst\color` and maps it into `master.preset_color`. The UI writes a normalized six-digit hex value through the existing generic `set_control` command, marks the preset dirty, and records a `preset-color` undo/redo operation. A small native colour input over a circular LED swatch provides the picker.

**Tech Stack:** Rust (`stomp-device`, `stomp-sim`, cargo test), React 19 + TypeScript (Vitest/jsdom), CSS in `apps/desktop/ui/src/styles/app.css`.

**Spec:** `docs/superpowers/specs/2026-12-09-preset-led-color-design.md`

## Global Constraints

- The device path is `root\app\output\pst\color`; the value is six hexadecimal digits, no leading `#`.
- The selector is per-preset and must mark the preset dirty.
- The Master strip renders no colour group when the snapshot has no `preset_color`.
- All writes go through the existing `set_control` command using the path returned in the snapshot.
- Hex normalization: trim, strip one optional leading `#`, lowercase, require `^[0-9a-f]{6}$`.
- Do not commit the pre-existing modified `apps/desktop/src-tauri/gen/schemas/acl-manifests.json` or untracked `amp-images/` / `docs/amp-designs.png`.

## Review Focus

- A 3.x firmware snapshot without `preset_color` must hide the control, not render a broken swatch.
- Uppercase or `#`-prefixed input must write lowercase six-digit hex without the `#`.
- An invalid colour string must not reach `set_control`.
- Undo after a colour change must write the previous hex and update the swatch.
- A poll refresh after the write must keep the new colour rather than reverting to a stale value.

---

### Task 1: Read the preset colour into the snapshot

**Files:**
- Modify: `crates/stomp-device/src/snapshot.rs:69-85` (view structs)
- Modify: `crates/stomp-device/src/snapshot.rs:182-200` (`master_view`)
- Modify: `crates/stomp-device/src/snapshot.rs:613-656` (tests)
- Modify: `crates/stomp-sim/src/main.rs:537-541` (simulator master nodes)

**Interfaces:**
- Consumes: existing `NodeStore`, `find_master_base`, `master_view`.
- Produces:
  ```rust
  pub struct PresetColorView {
      pub id: String,
      pub value: String,
  }
  pub struct MasterView {
      pub volume: Option<ControlValue>,
      pub tempo: Option<ControlValue>,
      pub preset_level: Option<ControlValue>,
      pub preset_color: Option<PresetColorView>,
  }
  ```

- [ ] **Step 1: Write the failing snapshot test**

Add this test to the existing test module in `crates/stomp-device/src/snapshot.rs` near the master tests:

```rust
#[test]
fn master_view_reads_the_per_preset_led_colour() {
    let mut store = NodeStore::new();
    put(
        &mut store,
        r"root\app\output\vol",
        json!({"type":"float","value":72.0,"min":0.0,"max":100.0}),
    );
    put(
        &mut store,
        r"root\app\output\pst\color",
        json!({"type":"item","item_type":"color","value":"001cff"}),
    );

    let colour = master_view(&store).preset_color.expect("preset colour");
    assert_eq!(colour.id, r"root\app\output\pst\color");
    assert_eq!(colour.value, "001cff");
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stomp-device master_view_reads_the_per_preset_led_colour`

Expected: FAIL to compile because `preset_color` does not exist on `MasterView`.

- [ ] **Step 3: Implement the snapshot field**

Add `PresetColorView` next to `MasterView`, and add `preset_color` to `MasterView`:

```rust
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PresetColorView {
    pub id: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MasterView {
    pub volume: Option<ControlValue>,
    pub tempo: Option<ControlValue>,
    pub preset_level: Option<ControlValue>,
    pub preset_color: Option<PresetColorView>,
}
```

In `master_view`, after `preset_level`, read the node:

```rust
let color_path = format!("{base}\\pst\\color");
let preset_color = store
    .get(&color_path)
    .and_then(|node| node.value_str())
    .map(|value| PresetColorView {
        id: color_path,
        value: value.to_string(),
    });
```

Return it in the `MasterView` literal.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cargo test -p stomp-device master_view_reads_the_per_preset_led_colour`

Expected: PASS.

- [ ] **Step 5: Expose the node in the simulator**

In `crates/stomp-sim/src/main.rs`, after the `root\app\output\pst\level` node, add:

```rust
add(
    r"root\app\output\pst\color",
    json!({"type":"item","item_type":"color","value":"00AA00"}),
);
```

- [ ] **Step 6: Run the crate tests**

Run: `cargo test -p stomp-device -p stomp-sim`

Expected: all tests pass.

- [ ] **Step 7: Commit**

```bash
git add crates/stomp-device/src/snapshot.rs crates/stomp-sim/src/main.rs
git commit -m "feat(snapshot): expose the per-preset LED colour"
```

---

### Task 2: Map the colour and write it from the store

**Files:**
- Modify: `apps/desktop/ui/src/ipc/client.ts:52-56` (`RustMaster`)
- Modify: `apps/desktop/ui/src/types.ts:92-104` (`MasterState`)
- Modify: `apps/desktop/ui/src/types.ts:231-282` (`DeviceOperation`)
- Modify: `apps/desktop/ui/src/ipc/mapSnapshot.ts:279-294` (`mapMaster`)
- Modify: `apps/desktop/ui/src/ipc/mapSnapshot.test.ts` (new test)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:201-202` (action interface)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:869-894` (operation merge)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:896-1000` (operation state patch)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:1044-1049` (operation apply)
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:2680-2733` (add `setPresetColor` beside `setMaster`)
- Modify: `apps/desktop/ui/src/stores/useAppStore.test.ts` (new tests)
- Modify: `apps/desktop/ui/src/data/demoDevice.ts:490-499` (`INITIAL_MASTER`)

**Interfaces:**
- Consumes: `set_control` IPC, `MasterState`, `DeviceOperation`.
- Produces:
  ```ts
  export interface RustPresetColor {
    id: string;
    value: string;
  }
  export interface RustMaster {
    volume: RustControlValue | null;
    tempo: RustControlValue | null;
    preset_level: RustControlValue | null;
    preset_color: RustPresetColor | null;
  }
  export interface MasterState {
    // existing fields...
    presetColor?: string;
    presetColorId?: string;
  }
  setPresetColor: (color: string) => void;
  ```
  And a new `DeviceOperation` variant:
  ```ts
  {
    kind: 'preset-color';
    key: string;
    label: string;
    path: string;
    before: string;
    after: string;
  }
  ```

- [ ] **Step 1: Write the failing mapping test**

Add to `apps/desktop/ui/src/ipc/mapSnapshot.test.ts`:

```ts
it('maps the per-preset LED colour', () => {
  const snapshot = structuredClone(fixture.snapshot);
  snapshot.master.preset_color = {
    id: 'root\\app\\output\\pst\\color',
    value: '001cff',
  };

  const mappedColor = mapSnapshot(snapshot, fixture.editors, info, {
    preset,
    connection,
    eq: [],
  });

  expect(mappedColor.master.presetColor).toBe('001cff');
  expect(mappedColor.master.presetColorId).toBe('root\\app\\output\\pst\\color');
});
```

- [ ] **Step 2: Write the failing store tests**

Add these tests near the master-control tests in `apps/desktop/ui/src/stores/useAppStore.test.ts`:

```ts
it('writes the preset LED colour and records an undo step', async () => {
  await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  useAppStore.setState({
    master: {
      ...useAppStore.getState().master,
      presetColor: '00aa00',
      presetColorId: 'root\\app\\output\\pst\\color',
    },
  });

  useAppStore.getState().setPresetColor('#FF0000');

  await vi.waitFor(() =>
    expect(client.setControl).toHaveBeenCalledWith(
      'root\\app\\output\\pst\\color',
      'ff0000',
    ),
  );
  expect(useAppStore.getState().master.presetColor).toBe('ff0000');
  expect(useAppStore.getState().save.edited).toBe(true);
  expect(useAppStore.getState().deviceUndoStack.at(-1)).toMatchObject({
    kind: 'preset-color',
    path: 'root\\app\\output\\pst\\color',
    before: '00aa00',
    after: 'ff0000',
  });

  await useAppStore.getState().undo();

  await vi.waitFor(() =>
    expect(client.setControl).toHaveBeenLastCalledWith(
      'root\\app\\output\\pst\\color',
      '00aa00',
    ),
  );
  expect(useAppStore.getState().master.presetColor).toBe('00aa00');
});

it('rejects an invalid preset LED colour', async () => {
  await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  useAppStore.setState({
    master: {
      ...useAppStore.getState().master,
      presetColor: '00aa00',
      presetColorId: 'root\\app\\output\\pst\\color',
    },
  });
  client.setControl.mockClear();

  useAppStore.getState().setPresetColor('not-a-colour');

  expect(client.setControl).not.toHaveBeenCalled();
  expect(useAppStore.getState().master.presetColor).toBe('00aa00');
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run mapSnapshot useAppStore`

Expected: FAIL because `presetColor` is not mapped and `setPresetColor` is not a store action.

- [ ] **Step 4: Implement the types and mapping**

Add `RustPresetColor` and the `preset_color` field in `client.ts`. Add `presetColor` / `presetColorId` to `MasterState` with a doc comment that it is a six-digit hex string without `#`. Add the `preset-color` variant to `DeviceOperation`.

In `mapMaster`:

```ts
presetColor: snapshot.master.preset_color?.value,
presetColorId: snapshot.master.preset_color?.id,
```

Add `presetColor: '00aa00'` and `presetColorId: 'root\\app\\output\\pst\\color'` to `INITIAL_MASTER`.

- [ ] **Step 5: Implement the store action and undo/redo**

Add `setPresetColor: (color: string) => void` to the store interface.

Add a helper near the other module helpers:

```ts
const normalizePresetColor = (color: string): string | null => {
  const value = color.trim().replace(/^#/, '').toLowerCase();
  return /^[0-9a-f]{6}$/.test(value) ? value : null;
};
```

Implement the action beside `setMaster`:

```ts
setPresetColor: (color) => {
  const state = get();
  const id = state.master.presetColorId;
  const previous = state.master.presetColor;
  if (!id || !previous) {
    get().notify('The preset LED colour is not exposed by this firmware', 'warn');
    return;
  }
  const next = normalizePresetColor(color);
  if (!next) {
    get().notify('Preset LED colour must be six hex digits', 'bad');
    return;
  }
  if (next === previous) return;

  const before = snapshotOf(state);
  const firstInGroup =
    state.lastEdit.key !== 'master.presetColor' || Date.now() - state.lastEdit.at > 600;
  set({
    master: { ...state.master, presetColor: next },
    undoStack: firstInGroup
      ? [...state.undoStack, before].slice(-40)
      : state.undoStack,
    redoStack: firstInGroup ? [] : state.redoStack,
    save: { ...state.save, edited: true },
    pending: state.pending.includes('master.presetColor')
      ? state.pending
      : [...state.pending, 'master.presetColor'],
    lastEdit: { key: 'master.presetColor', at: Date.now() },
  });
  window.setTimeout(() => {
    set((current) => ({
      pending: current.pending.filter((item) => item !== 'master.presetColor'),
    }));
  }, 260);

  if (state.connection.mode === 'device') {
    get().recordDeviceOperation(
      {
        kind: 'preset-color',
        key: 'master.presetColor',
        label: 'Preset LED colour',
        path: id,
        before: previous,
        after: next,
      },
      !firstInGroup,
    );
    coalesce(
      'master.presetColor',
      () => tauriClient.setControl(id, next),
      (message, error) =>
        get().handleWriteFailure('master.presetColor', message, error),
    );
  }
},
```

Add `preset-color` handling to `mergeDeviceOperation`:

```ts
if (top.kind === 'preset-color' && operation.kind === 'preset-color') {
  return { ...top, after: operation.after };
}
```

Add to `operationStatePatch`:

```ts
if (operation.kind === 'preset-color') {
  return {
    master: { ...state.master, presetColor: operation[value] },
  };
}
```

Add to `applyDeviceOperation`:

```ts
} else if (operation.kind === 'preset-color') {
  const snapshot = await tauriClient.setControl(
    operation.path,
    direction === 'undo' ? operation.before : operation.after,
  );
  revision = snapshot.revision;
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run mapSnapshot useAppStore`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/ui/src/ipc/client.ts \
  apps/desktop/ui/src/types.ts \
  apps/desktop/ui/src/ipc/mapSnapshot.ts \
  apps/desktop/ui/src/ipc/mapSnapshot.test.ts \
  apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.test.ts \
  apps/desktop/ui/src/data/demoDevice.ts
git commit -m "feat(ui): map and write the preset LED colour"
```

---

### Task 3: Add the LED swatch and picker to the Master strip

**Files:**
- Create: `apps/desktop/ui/src/components/kit/PresetColorPicker.tsx`
- Create: `apps/desktop/ui/src/components/kit/PresetColorPicker.test.tsx`
- Modify: `apps/desktop/ui/src/components/kit/MasterStrip.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css` (Master strip section)

**Interfaces:**
- Consumes: `master.presetColor`, `setPresetColor`, `pending`.
- Produces:
  ```ts
  export interface PresetColorPickerProps {
    value: string; // six hex digits, no '#'
    pending?: boolean;
    onChange: (color: string) => void;
  }
  export const PresetColorPicker: (props: PresetColorPickerProps) => JSX.Element;
  ```

- [ ] **Step 1: Write the failing picker test**

Create `apps/desktop/ui/src/components/kit/PresetColorPicker.test.tsx`:

```tsx
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PresetColorPicker } from './PresetColorPicker';

describe('PresetColorPicker', () => {
  it('shows the current colour and emits normalized hex', async () => {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () =>
      root.render(<PresetColorPicker value="00aa00" onChange={onChange} />),
    );

    const swatch = container.querySelector('.preset-color__swatch') as HTMLElement;
    expect(swatch.style.getPropertyValue('--preset-color')).toBe('#00aa00');

    const input = container.querySelector('input[type="color"]') as HTMLInputElement;
    expect(input.value).toBe('#00aa00');

    await act(async () => {
      input.value = '#FF0000';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith('ff0000');
    await act(async () => root.unmount());
    container.remove();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run PresetColorPicker`

Expected: FAIL because `./PresetColorPicker` does not exist.

- [ ] **Step 3: Implement the picker**

Create `apps/desktop/ui/src/components/kit/PresetColorPicker.tsx`:

```tsx
import type { CSSProperties } from 'react';

export interface PresetColorPickerProps {
  value: string;
  pending?: boolean;
  onChange: (color: string) => void;
}

export const PresetColorPicker = ({
  value,
  pending = false,
  onChange,
}: PresetColorPickerProps) => {
  const color = `#${value}`;
  return (
    <label
      className="preset-color"
      style={{ '--preset-color': color } as CSSProperties}
      title={`Preset LED colour ${color}`}
    >
      <span className="preset-color__swatch" aria-hidden="true" />
      <input
        type="color"
        className="preset-color__input"
        value={color}
        disabled={pending}
        aria-label={`Preset LED colour ${color}`}
        onChange={(event) => {
          const next = event.target.value.replace(/^#/, '').toLowerCase();
          if (/^[0-9a-f]{6}$/.test(next)) onChange(next);
        }}
      />
    </label>
  );
};
```

- [ ] **Step 4: Run the picker test**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run PresetColorPicker`

Expected: PASS.

- [ ] **Step 5: Add the swatch to the Master strip**

Import `PresetColorPicker` and `setPresetColor` in `MasterStrip.tsx`. After the Preset level group and before the Tempo group, add:

```tsx
{master.presetColor && master.presetColorId && (
  <div className="master-strip__group master-strip__color">
    <span className="eyebrow">LED</span>
    <PresetColorPicker
      value={master.presetColor}
      pending={pending.has('master.presetColor')}
      onChange={(color) => setPresetColor(color)}
    />
  </div>
)}
```

- [ ] **Step 6: Add the CSS**

Add to `apps/desktop/ui/src/styles/app.css` in the Master strip section:

```css
.master-strip__color {
  align-items: flex-start;
}

.preset-color {
  position: relative;
  display: inline-flex;
  width: 30px;
  height: 30px;
  border-radius: 50%;
}

.preset-color__swatch {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 1px solid var(--hairline);
  background: var(--preset-color);
  box-shadow:
    0 0 8px color-mix(in srgb, var(--preset-color) 55%, transparent),
    inset 0 0 0 2px rgba(0, 0, 0, 0.18);
}

.preset-color__input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
}

.preset-color__input:disabled {
  cursor: wait;
}

.preset-color:focus-within .preset-color__swatch {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
```

- [ ] **Step 7: Run the UI checks**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run`

Expected: all tests pass.

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`

Expected: no TypeScript errors.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/ui/src/components/kit/PresetColorPicker.tsx \
  apps/desktop/ui/src/components/kit/PresetColorPicker.test.tsx \
  apps/desktop/ui/src/components/kit/MasterStrip.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat(ui): add the preset LED colour picker"
```

---

## Final Verification

- [ ] `cargo test --workspace`
- [ ] `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
- [ ] `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`
- [ ] Confirm `git status --short` shows only the intended files plus the pre-existing modifications.
