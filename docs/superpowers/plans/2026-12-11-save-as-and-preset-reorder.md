# Save As Button and Library Preset Reorder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Save As button beside the title-bar Save button and drag-and-drop reorder for presets in Library → Presets, persisted to the pedal with `dmove`.

**Architecture:** A shared `SavePresetAsDialog` wraps the existing `PresetNameDialog` and is used by both the title bar and the Patches menu. Library preset reorder uses dnd-kit and a new `reorderPreset` store action. The Rust side gets a generic `Device::move_list_item` plus a `move_preset` wrapper, wired through the actor and Tauri command; the simulator and CLI gain `dmove` support for smoke coverage.

**Tech Stack:** Tauri 2, Rust workspace, React 19, Zustand, dnd-kit, Radix Dialog, Vitest, Bash smoke script.

**Spec:** `docs/superpowers/specs/2026-12-11-save-as-and-preset-reorder-design.md`

## Global Constraints

- Device reorder uses exactly `dmove <listPath>:{"index":from,"index2":to}`. It is password-protected and must go through `request_protected`.
- Firmware may not acknowledge `dmove`. A timeout after sending is not an error; the list must be read back and the moved name must appear at the target index.
- Insert semantics (`arrayMove`) are assumed. Semantics and acknowledgement behavior remain hardware-unverified and must be recorded as such.
- Only named presets are draggable. Empty slots can be drop targets. Select mode disables dragging.
- Reordering must not set `save.edited`, change preset contents, or create an undo entry.
- Save As uses the existing `savePresetAs` action and its duplicate/validation rules. No new save semantics.
- Preset identity is the name. `favorites` and `recent` are not touched by reorder.
- UI test command: `cd apps/desktop/ui && ./node_modules/.bin/vitest run <path>`.
- UI type check: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`.
- Rust test command: `cargo test -p stomp-device`; format with `cargo fmt --all`.

## Review Focus

- **`dmove` with no acknowledgement:** a firmware that sends no reply must still succeed when the readback shows the new order. Covered by Task 2's missing-acknowledgement test.
- **Device that ignores or swaps the move:** the UI must report failure rather than show a false order. Covered by Task 2's did-not-reorder test and Task 5's device-rejection test.
- **Current preset after reorder:** the current preset must stay selected and its slot number must follow its name. Covered by Task 5's demo and device tests.
- **Drop onto an empty slot:** the source preset must land at that index and the intervening slots must shift. Covered by Task 5's demo test with a trailing empty slot.
- **Device failure while the UI already moved rows:** the store must restore the previous order and current index. Covered by Task 5's device-rejection test.

---

### Task 1: Shared Save As dialog and title-bar button

**Files:**
- Create: `apps/desktop/ui/src/components/kit/SavePresetAsDialog.tsx`
- Modify: `apps/desktop/ui/src/components/kit/PresetRail.tsx:48-49, 137-147, 306-321`
- Modify: `apps/desktop/ui/src/components/app/TitleBar.tsx:1-2, 12-16, 132-142`
- Modify: `apps/desktop/ui/src/styles/app.css:229-235, 6674-6686`
- Test: `apps/desktop/ui/src/components/app/TitleBar.test.tsx`

**Interfaces:**
- Produces: `SavePresetAsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void })`.
- Consumes: existing `PresetNameDialog`, `useAppStore().savePresetAs`, `preset.names`, `save.saving`.

- [ ] **Step 1: Write the failing title-bar test**

Create `apps/desktop/ui/src/components/app/TitleBar.test.tsx`:

```tsx
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { TitleBar } from './TitleBar';
import { useAppStore } from '../../stores/useAppStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TitleBar Save As', () => {
  it('disables Save As without a patch and opens the shared dialog with one', async () => {
    useAppStore.setState({
      preset: { current: '', index: 0, names: ['', ''], favorites: [], recent: [] },
      save: { ...useAppStore.getState().save, saving: false, edited: false },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<TitleBar />));
    const button = container.querySelector('[aria-label="Save As"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(true);

    await act(async () => {
      useAppStore.setState({
        preset: { current: 'Patch A', index: 0, names: ['Patch A'], favorites: [], recent: [] },
      });
    });
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('#preset-name')).not.toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/app/TitleBar.test.tsx`

Expected: FAIL because no element with `aria-label="Save As"` exists.

- [ ] **Step 3: Create the shared dialog**

Create `apps/desktop/ui/src/components/kit/SavePresetAsDialog.tsx`:

```tsx
import { useAppStore } from '../../stores/useAppStore';
import { PresetNameDialog } from './PresetNameDialog';

interface SavePresetAsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const SavePresetAsDialog = ({ open, onOpenChange }: SavePresetAsDialogProps) => {
  const preset = useAppStore((state) => state.preset);
  const save = useAppStore((state) => state.save);
  const savePresetAs = useAppStore((state) => state.savePresetAs);

  return (
    <PresetNameDialog
      open={open}
      title="Save patch as"
      description="Save the current edit buffer under a new name. Existing patch names cannot be reused."
      initialName=""
      submitLabel="Save as"
      names={preset.names}
      disabled={save.saving}
      onOpenChange={onOpenChange}
      onSubmit={(name) => savePresetAs(name)}
    />
  );
};
```

- [ ] **Step 4: Use the shared dialog in PresetRail**

In `PresetRail.tsx`, replace the `saveAs: string | null` state with `const [saveAsOpen, setSaveAsOpen] = useState(false);`. Change the menu item to `onSelect={() => setSaveAsOpen(true)}`. Replace the entire `<PresetNameDialog open={saveAs !== null} ... onSubmit={(name) => savePresetAs(name)} />` block with:

```tsx
      <SavePresetAsDialog
        open={saveAsOpen}
        onOpenChange={(open) => {
          setSaveAsOpen(open);
          if (!open) returnToActions();
        }}
      />
```

Import `SavePresetAsDialog` from `./SavePresetAsDialog`, and remove the now-unused `savePresetAs` selector from `PresetRail` (the shared dialog reads it).

- [ ] **Step 5: Add the title-bar button**

In `TitleBar.tsx`:

- Import `CopyPlus` from `lucide-react` and `useState` from `react`.
- Import `SavePresetAsDialog` from `../kit/SavePresetAsDialog`.
- Add `const [saveAsOpen, setSaveAsOpen] = useState(false);`.
- Immediately after the existing Save button, add:

```tsx
        <button
          type="button"
          className="btn btn--sm title-bar__save-as"
          onClick={() => setSaveAsOpen(true)}
          disabled={!preset.current || save.saving}
          aria-label="Save As"
          title="Save As"
        >
          <CopyPlus size={12} />
          <span className="title-bar__save-as-label">Save As</span>
        </button>
```

- Render `<SavePresetAsDialog open={saveAsOpen} onOpenChange={setSaveAsOpen} />` once near the end of the component's returned JSX (before `</header>` is fine; the dialog portals itself).

- [ ] **Step 6: Add the button styles**

In `app.css`, beside `.title-bar__save`:

```css
.title-bar__save-as {
  gap: 5px;
}
```

At the `max-width: 620px` media query, add `.title-bar__save-as` to the icon-only button selector list and `.title-bar__save-as-label` to the hidden-label list, matching `.title-bar__save` / `.title-bar__save-label`.

- [ ] **Step 7: Run the test to verify it passes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/app/TitleBar.test.tsx`

Expected: PASS.

- [ ] **Step 8: Type-check the UI**

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`

Expected: exit 0.

- [ ] **Step 9: Commit**

```bash
git add apps/desktop/ui/src/components/kit/SavePresetAsDialog.tsx \
  apps/desktop/ui/src/components/kit/PresetRail.tsx \
  apps/desktop/ui/src/components/app/TitleBar.tsx \
  apps/desktop/ui/src/components/app/TitleBar.test.tsx \
  apps/desktop/ui/src/styles/app.css
git commit -m "feat(ui): add Save As beside the title bar Save button"
```

---

### Task 2: Rust device move primitive

**Files:**
- Modify: `crates/stomp-device/src/device.rs:968-1011` (after `rename_preset`), `crates/stomp-device/src/device.rs:3279+` (tests)
- Modify: `docs/DEVICE_SAFETY.md:47-50, 166-184`

**Interfaces:**
- Produces:
  - `Device::move_list_item(&mut self, list_path: &str, from: usize, to: usize) -> Result<(), ProtocolError>`
  - `Device::move_preset(&mut self, from: usize, to: usize) -> Result<(), ProtocolError>`
- Consumes: `stomp_protocol::command::dmove`, `preset_state`, `request_protected`, `read_path`.

- [ ] **Step 1: Write the failing device tests**

Add these tests inside the `mod tests` block in `device.rs`:

```rust
    fn preset_list_node(names: &[&str]) -> stomp_protocol::node::Node {
        stomp_protocol::node::Node::new(
            json!({"type":"list","item_type":"pst_pst","value":names,"size":32768})
                .as_object()
                .unwrap()
                .clone(),
        )
    }

    fn preset_device(names: &[&str]) -> Device {
        let mut device = Device::new(ScriptedTransport::new(Vec::new()));
        device.transport.open().unwrap();
        device.nodes.insert(
            stomp_protocol::PRESET_PATH,
            stomp_protocol::node::Node::new(
                json!({"type":"plist","value":names.first().copied().unwrap_or(""),"ref":PRESET_LIST_PATH})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        );
        device.nodes.insert(PRESET_LIST_PATH, preset_list_node(names));
        device
    }

    #[test]
    fn move_preset_inserts_and_reads_back() {
        let updated = format!(
            r#"{PRESET_LIST_PATH}:{{"type":"list","item_type":"pst_pst","value":["Second","Third","First"],"size":32768}}"#
        );
        let steps = vec![
            Step::new(
                command::dmove(PRESET_LIST_PATH, 0, 2).unwrap(),
                reply(updated.clone()),
            ),
            Step::new(command::read(PRESET_LIST_PATH).unwrap(), reply(updated)),
        ];
        let mut device = Device::new(ScriptedTransport::new(steps));
        device.transport.open().unwrap();
        device.nodes.insert(
            stomp_protocol::PRESET_PATH,
            stomp_protocol::node::Node::new(
                json!({"type":"plist","value":"First","ref":PRESET_LIST_PATH})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        );
        device.nodes.insert(
            PRESET_LIST_PATH,
            preset_list_node(&["First", "Second", "Third"]),
        );

        device.move_preset(0, 2).unwrap();
        let names: Vec<String> = device
            .nodes
            .get(PRESET_LIST_PATH)
            .and_then(|node| node.value())
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(names, vec!["Second", "Third", "First"]);
    }

    #[test]
    fn move_preset_tolerates_a_missing_acknowledgement() {
        let updated = format!(
            r#"{PRESET_LIST_PATH}:{{"type":"list","item_type":"pst_pst","value":["Second","Third","First"],"size":32768}}"#
        );
        let steps = vec![
            Step::new(command::dmove(PRESET_LIST_PATH, 0, 2).unwrap(), Vec::new()).dropped(),
            Step::new(command::read(PRESET_LIST_PATH).unwrap(), reply(updated)),
        ];
        let mut device = Device::new(ScriptedTransport::new(steps));
        device.transport.open().unwrap();
        device.nodes.insert(PRESET_LIST_PATH, preset_list_node(&["First", "Second", "Third"]));

        device.move_preset(0, 2).unwrap();
        let names: Vec<String> = device
            .nodes
            .get(PRESET_LIST_PATH)
            .and_then(|node| node.value())
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(names, vec!["Second", "Third", "First"]);
    }

    #[test]
    fn move_preset_rejects_empty_out_of_range_and_non_list_targets() {
        let mut device = preset_device(&["First", "", "Third"]);
        let error = device.move_preset(1, 0).unwrap_err();
        assert!(error.to_string().contains("empty"), "{error}");
        let error = device.move_preset(0, 3).unwrap_err();
        assert!(error.to_string().contains("outside"), "{error}");
        assert!(device.move_preset(0, 0).is_ok());
        let error = device.move_list_item(r"root\app\router", 0, 1).unwrap_err();
        assert!(error.to_string().contains("not a list"), "{error}");
    }

    #[test]
    fn move_preset_reports_a_device_that_did_not_reorder() {
        let original = format!(
            r#"{PRESET_LIST_PATH}:{{"type":"list","item_type":"pst_pst","value":["First","Second","Third"],"size":32768}}"#
        );
        let steps = vec![
            Step::new(command::dmove(PRESET_LIST_PATH, 0, 2).unwrap(), Vec::new()).dropped(),
            Step::new(command::read(PRESET_LIST_PATH).unwrap(), reply(original.clone())),
            Step::new(command::read(PRESET_LIST_PATH).unwrap(), reply(original)),
        ];
        let mut device = Device::new(ScriptedTransport::new(steps));
        device.transport.open().unwrap();
        device.nodes.insert(PRESET_LIST_PATH, preset_list_node(&["First", "Second", "Third"]));

        let error = device.move_preset(0, 2).unwrap_err();
        assert!(error.to_string().contains("did not move"), "{error}");
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stomp-device move_`

Expected: compile error because `move_preset` and `move_list_item` do not exist.

- [ ] **Step 3: Implement the move primitive**

Add after `rename_preset` in `device.rs`:

```rust
    /// Move one slot within a device list.
    ///
    /// The official app uses `dmove <list>:{"index":from,"index2":to}`. The
    /// firmware may not reply to the command, so a timeout after the write is
    /// treated as "no acknowledgement" and the reordered list is read back and
    /// verified instead.
    pub fn move_list_item(
        &mut self,
        list_path: &str,
        from: usize,
        to: usize,
    ) -> Result<(), ProtocolError> {
        let path = normalize_path(list_path);
        let names = self
            .nodes
            .get(&path)
            .filter(|node| node.node_type() == "list")
            .and_then(|node| node.value())
            .and_then(Value::as_array)
            .ok_or_else(|| {
                ProtocolError::InvalidRequest(format!("{list_path} is not a list"))
            })?;
        if from >= names.len() || to >= names.len() {
            return Err(ProtocolError::InvalidRequest(format!(
                "slot {from} or {to} is outside the {} slot list",
                names.len()
            )));
        }
        let moved = names
            .get(from)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                ProtocolError::InvalidRequest("the selected slot is empty".into())
            })?
            .to_string();
        if from == to {
            return Ok(());
        }

        let command_text = command_text(command::dmove(&path, from as i64, to as i64)?)?;
        let sent = self.request_protected(
            &command_text,
            |_| true,
            Duration::from_millis(500),
            Duration::from_millis(100),
        );
        match sent {
            Ok(_) | Err(ProtocolError::Timeout) => {}
            Err(error) => return Err(error),
        }

        for _ in 0..2 {
            let _ = self.read_path(&path, DEFAULT_TIMEOUT);
            let moved_into_place = self
                .nodes
                .get(&path)
                .and_then(|node| node.value())
                .and_then(Value::as_array)
                .and_then(|items| items.get(to))
                .and_then(Value::as_str)
                .is_some_and(|name| name == moved);
            if moved_into_place {
                self.revision += 1;
                return Ok(());
            }
        }
        Err(ProtocolError::Protocol(
            "the device did not move the selected item into the requested slot".into(),
        ))
    }

    pub fn move_preset(&mut self, from: usize, to: usize) -> Result<(), ProtocolError> {
        let list_path = preset_state(&self.nodes)
            .list_path
            .ok_or_else(|| ProtocolError::Unsupported("preset list is unavailable".into()))?;
        self.move_list_item(&list_path, from, to)
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p stomp-device move_`

Expected: four tests pass. The no-acknowledgement and did-not-reorder tests intentionally wait for the 500 ms timeout.

- [ ] **Step 5: Run the full device suite**

Run: `cargo test -p stomp-device`

Expected: all tests pass.

- [ ] **Step 6: Update device safety documentation**

In `docs/DEVICE_SAFETY.md`, amend rule 1 so `root\presets` is written by the bundle importer **and** the order-only `dmove` reorder. Add a new section after `## List deletion`:

```markdown
## Preset reorder

Reorder is an order-only list mutation. It never uploads or rewrites a preset
payload:

```text
dmove <listPath>:{"index":<from>,"index2":<to>}
```

- Only list nodes are accepted; the source slot must be non-empty and both
  indices must be in range. A move to the same slot sends no command.
- The firmware may not acknowledge `dmove`. A timeout after the write is treated
  as no-acknowledgement, then the list is read back and the moved name must be
  at the target index.
- Insert-vs-swap semantics and acknowledgement behavior are hardware-unverified;
  test on a scratch/backed-up list first.
```

- [ ] **Step 7: Format and commit**

```bash
cargo fmt --all
git add crates/stomp-device/src/device.rs docs/DEVICE_SAFETY.md
git commit -m "feat(device): add list and preset move via dmove"
```

---

### Task 3: Simulator, CLI, and smoke coverage

**Files:**
- Modify: `crates/stomp-sim/src/main.rs:933` (`respond_body`)
- Modify: `crates/stomp-cli/src/main.rs:272-289` (around `save-preset`/`preset`), `:414-447` (usage)
- Modify: `scripts/smoke.sh:514-527` (end of script)

**Interfaces:**
- Consumes: `Device::move_preset` from Task 2.
- Produces: simulator `dmove` handling and `stomp move-preset <addr> <from> <to>`.

- [ ] **Step 1: Implement `dmove` in the simulator**

In `respond_body`, before the `write` branch, handle:

```rust
    if let Some(body) = command.strip_prefix("dmove ") {
        let Some((path, payload)) = body.split_once(':') else {
            return Vec::new();
        };
        let path = normalize_path(path);
        let Ok(object) = serde_json::from_str::<Value>(payload) else {
            return Vec::new();
        };
        let from = object.get("index").and_then(Value::as_i64).unwrap_or(-1);
        let to = object.get("index2").and_then(Value::as_i64).unwrap_or(-1);
        if from < 0 || to < 0 {
            return Vec::new();
        }
        let (from, to) = (from as usize, to as usize);
        let Some(node) = state.nodes.get(&path) else {
            return Vec::new();
        };
        if node.node_type() != "list" {
            return Vec::new();
        }
        let Some(items) = node.value().and_then(Value::as_array).cloned() else {
            return Vec::new();
        };
        if from >= items.len() || to >= items.len() {
            return Vec::new();
        }

        let mut items = items;
        let moved = items.remove(from);
        items.insert(to, moved);
        state.nodes.set_value(&path, Value::Array(items));

        if let Some(node) = state.nodes.get_mut(&path) {
            if let Some(used) = node.0.get_mut("used").and_then(Value::as_object_mut) {
                for value in used.values_mut() {
                    let Some(array) = value.as_array_mut() else {
                        continue;
                    };
                    if from < array.len() && to < array.len() {
                        let moved = array.remove(from);
                        array.insert(to, moved);
                    }
                }
            }
        }

        // Keep stored payloads aligned with the moved names. Collect first,
        // remove every entry for this list, then reinsert at the new index.
        let payloads: Vec<(usize, Vec<u8>)> = state
            .payloads
            .iter()
            .filter(|((payload_path, _), _)| payload_path == &path)
            .map(|((_, index), value)| (*index, value.clone()))
            .collect();
        for (index, _) in &payloads {
            state.payloads.remove(&(path.clone(), *index));
        }
        for (index, value) in payloads {
            let next = if index == from {
                to
            } else if from < to && index > from && index <= to {
                index - 1
            } else if to < from && index >= to && index < from {
                index + 1
            } else {
                index
            };
            state.payloads.insert((path.clone(), next), value);
        }

        return state
            .nodes
            .get(&path)
            .map(|node| vec![format!("{path}:{}", Value::Object(node.raw().clone()))])
            .unwrap_or_default();
    }
```

- [ ] **Step 2: Add the CLI command**

In `crates/stomp-cli/src/main.rs`, add beside `save-preset`:

```rust
        "move-preset" => {
            let values: Vec<String> = args.collect();
            if values.len() != 3 {
                usage_exit();
            }
            let mut device = open(&values[0])?;
            device.connect()?;
            device.move_preset(values[1].parse()?, values[2].parse()?)?;
            println!("{}", serde_json::to_string_pretty(&device.state())?);
        }
```

Add `move-preset <addr> <from> <to>` to `usage()` beside `save-preset`.

- [ ] **Step 3: Add the smoke assertion**

Append before the final `echo` lines in `scripts/smoke.sh`:

```bash
echo "== reorder presets with dmove =="
"$CLI" dump "$ADDR" >"$TMP/reorder-before.json" 2>"$TMP/reorder-before.log"
"$CLI" move-preset "$ADDR" 0 2 >"$TMP/reorder-after.json" 2>"$TMP/reorder-after.log"
python3 - "$TMP/reorder-before.json" "$TMP/reorder-after.json" <<'PY'
import json, sys
before = json.load(open(sys.argv[1]))["preset"]
after = json.load(open(sys.argv[2]))["preset"]
assert after["names"][2] == before["names"][0], (before["names"][:4], after["names"][:4])
assert after["names"][0] == before["names"][1], (before["names"][:4], after["names"][:4])
assert after["names"][1] == before["names"][2], (before["names"][:4], after["names"][:4])
assert after["current"] == before["current"], (before["current"], after["current"])
assert after["index"] == after["names"].index(before["current"]), after
print("preset reorder assertion passed")
PY
```

- [ ] **Step 4: Run the smoke script**

Run: `bash scripts/smoke.sh`

Expected: the script prints `preset reorder assertion passed` and ends with `SMOKE PASSED`.

- [ ] **Step 5: Commit**

```bash
cargo fmt --all
git add crates/stomp-sim/src/main.rs crates/stomp-cli/src/main.rs scripts/smoke.sh
git commit -m "test: cover preset dmove reorder in the simulator and CLI"
```

---

### Task 4: Tauri command and UI client method

**Files:**
- Modify: `apps/desktop/src-tauri/src/actor.rs:111-119, 265-299, 726-734`
- Modify: `apps/desktop/src-tauri/src/commands.rs:345-359`
- Modify: `apps/desktop/src-tauri/src/lib.rs:97`
- Modify: `apps/desktop/ui/src/ipc/client.ts:615-616`

**Interfaces:**
- Consumes: `Device::move_preset` from Task 2.
- Produces:
  - Tauri command `move_preset(from: usize, to: usize) -> DeviceSnapshot`
  - `tauriClient.movePreset(from: number, to: number): Promise<RustSnapshot>`
  - `ActorCommand::MovePreset { from, to, reply }`

- [ ] **Step 1: Add the actor variant and write classification**

In `actor.rs`, after `RenamePreset`, add:

```rust
    MovePreset {
        from: usize,
        to: usize,
        reply: Reply<DeviceSnapshot>,
    },
```

Add `| Self::MovePreset { .. }` to the `is_write` match.

- [ ] **Step 2: Add the actor handler**

After the `RenamePreset` handler arm:

```rust
            ActorCommand::MovePreset { from, to, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.move_preset(from, to)
                });
            }
```

- [ ] **Step 3: Add the Tauri command**

In `commands.rs`, after `rename_preset`:

```rust
#[tauri::command]
pub async fn move_preset(
    state: State<'_, AppState>,
    from: usize,
    to: usize,
) -> IpcResult<DeviceSnapshot> {
    state
        .actor
        .call(|reply| ActorCommand::MovePreset { from, to, reply })
        .await
}
```

Register `commands::move_preset` in `lib.rs` beside `commands::rename_preset`.

- [ ] **Step 4: Add the UI client method**

In `client.ts`, after `renamePreset`:

```ts
  movePreset: (from: number, to: number) =>
    invoke<RustSnapshot>('move_preset', { from, to }),
```

- [ ] **Step 5: Verify the Rust side compiles**

Run: `cargo check -p stompstation-desktop --lib`

Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
cargo fmt --all
git add apps/desktop/src-tauri/src/actor.rs \
  apps/desktop/src-tauri/src/commands.rs \
  apps/desktop/src-tauri/src/lib.rs \
  apps/desktop/ui/src/ipc/client.ts
git commit -m "feat: wire preset move through the Tauri actor"
```

---

### Task 5: Store reorder action and tests

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:174` (interface), `:1373` (implementation)
- Modify: `apps/desktop/ui/src/stores/useAppStore.test.ts:64-66` (client mock), `:1005` (after save-as tests)

**Interfaces:**
- Consumes: `tauriClient.movePreset` from Task 4.
- Produces: `reorderPreset(from: number, to: number): void`.

- [ ] **Step 1: Add the client mock**

In the `client` object in `useAppStore.test.ts`, next to `renamePreset`:

```ts
  movePreset: vi.fn(async () => fixture.snapshot),
```

- [ ] **Step 2: Write the failing store tests**

Add after the `saves the current buffer under a new preset name` test:

```ts
  it('reorders demo presets from one slot to another and keeps the current preset', () => {
    useAppStore.setState({
      connection: { ...useAppStore.getState().connection, mode: 'demo' },
      preset: {
        current: 'Second',
        index: 1,
        names: ['First', 'Second', 'Third', ''],
        favorites: [],
        recent: [],
      },
      save: { ...useAppStore.getState().save, edited: false },
    });

    useAppStore.getState().reorderPreset(1, 3);

    const state = useAppStore.getState();
    expect(state.preset.names).toEqual(['First', 'Third', '', 'Second']);
    expect(state.preset.current).toBe('Second');
    expect(state.preset.index).toBe(3);
    expect(state.save.edited).toBe(false);
  });

  it('sends a preset move to the device and applies the returned snapshot', async () => {
    const moved = structuredClone(fixture.snapshot);
    moved.revision += 1;
    const names = [...moved.preset.names];
    const [first] = names.splice(0, 1);
    names.splice(2, 0, first);
    moved.preset.names = names;
    client.movePreset.mockResolvedValue(moved);

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.getState().reorderPreset(0, 2);

    await vi.waitFor(() => expect(client.movePreset).toHaveBeenCalledWith(0, 2));
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      expect(state.preset.names[2]).toBe(first);
      expect(state.preset.current).toBe(fixture.snapshot.preset.current);
    });
  });

  it('restores the preset order when the device rejects a move', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = [...useAppStore.getState().preset.names];
    const current = useAppStore.getState().preset.current;
    client.movePreset.mockRejectedValueOnce(new Error('device rejected move'));

    useAppStore.getState().reorderPreset(0, 2);
    await vi.waitFor(() =>
      expect(useAppStore.getState().toast?.message).toContain('device rejected move'),
    );

    const state = useAppStore.getState();
    expect(state.preset.names).toEqual(before);
    expect(state.preset.current).toBe(current);
  });
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`

Expected: FAIL because `reorderPreset` is not a function.

- [ ] **Step 4: Add the store interface and implementation**

In the `AppStore` interface after `renamePreset`:

```ts
  reorderPreset: (from: number, to: number) => void;
```

After the `renamePreset` implementation:

```ts
  reorderPreset: (from, to) => {
    const { preset, connection } = get();
    const names = preset.names;
    if (
      from === to ||
      from < 0 ||
      to < 0 ||
      from >= names.length ||
      to >= names.length ||
      !names[from]?.trim()
    ) {
      return;
    }

    const reordered = [...names];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    const currentIndex = preset.current ? reordered.indexOf(preset.current) : -1;
    const index = currentIndex >= 0 ? currentIndex : preset.index;
    const before = { names, index: preset.index };

    set((state) => ({
      preset: { ...state.preset, names: reordered, index },
    }));
    get().addActivity(
      'Preset reordered',
      `${moved} · slot ${from + 1} → ${to + 1}`,
      'neutral',
    );

    if (connection.mode !== 'device') return;

    tauriClient
      .movePreset(from, to)
      .then((snapshot) => get().applyDeviceSnapshot(snapshot))
      .catch((error) => {
        set((state) => ({
          preset: { ...state.preset, names: before.names, index: before.index },
        }));
        get().notify(ipcErrorMessage(error), 'bad');
        void get().refreshDevice();
      });
  },
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.test.ts`

Expected: PASS, including the three new tests.

- [ ] **Step 6: Type-check and commit**

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`

Expected: exit 0.

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts apps/desktop/ui/src/stores/useAppStore.test.ts
git commit -m "feat(ui): add reorderPreset store action"
```

---

### Task 6: Sortable Library preset list

**Files:**
- Create: `apps/desktop/ui/src/features/library/PresetSlotList.tsx`
- Create: `apps/desktop/ui/src/features/library/PresetSlotList.test.tsx`
- Modify: `apps/desktop/ui/src/features/library/LibraryView.tsx:1-44, 460-505, 1818-1880`
- Modify: `apps/desktop/ui/src/styles/app.css:4842-4889`
- Modify: `docs/BACKLOG.md` (add row 24)

**Interfaces:**
- Consumes: `reorderPreset` from Task 5.
- Produces: `PresetSlotList` component with props:

```ts
interface PresetSlotListProps {
  names: string[];
  current: string;
  selected: Set<number>;
  selectMode: boolean;
  exporting: number | null;
  onToggleSelect: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onExport: (index: number, name: string) => void;
  onDelete: (index: number, name: string) => void;
}
```

- [ ] **Step 1: Write the failing component test**

Create `apps/desktop/ui/src/features/library/PresetSlotList.test.tsx`:

```tsx
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PresetSlotList } from './PresetSlotList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PresetSlotList', () => {
  it('shows handles for named presets and disables dragging in select mode', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const props = {
      names: ['First', '', 'Third'],
      current: 'Third',
      selected: new Set<number>(),
      selectMode: false,
      exporting: null,
      onToggleSelect: vi.fn(),
      onReorder: vi.fn(),
      onExport: vi.fn(),
      onDelete: vi.fn(),
    };

    await act(async () => root.render(<PresetSlotList {...props} />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(2);
    expect(container.querySelector('[aria-label="Reorder First"]')).not.toBeNull();
    expect(container.textContent).toContain('Current');
    expect(container.textContent).toContain('Empty slot');

    await act(async () => root.render(<PresetSlotList {...props} selectMode />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(3);

    await act(async () => root.unmount());
    container.remove();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/PresetSlotList.test.tsx`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the sortable component**

Create `PresetSlotList.tsx` with:

- The props interface above.
- Imports: `DndContext`, `DragOverlay`, `KeyboardSensor`, `PointerSensor`, `closestCenter`, `useSensor`, `useSensors`, and the drag event types from `@dnd-kit/core`; `SortableContext`, `rectSortingStrategy`, `sortableKeyboardCoordinates`, `useSortable` from `@dnd-kit/sortable`; `CSS` from `@dnd-kit/utilities`; `Download`, `GripVertical`, `Trash2` from `lucide-react`; `useState` from `react`.
- `SortablePresetRow` calls `useSortable({ id: index, disabled: !name || selectMode })` and renders an `<li>` with `setNodeRef`, the transform/transition style, and opacity 0.35 while dragging. Class order: `preset-slot--active`, `preset-slot--selected`, `preset-slot--selectable`, `preset-slot--dragging`.
- In select mode, render the existing checkbox markup (`.selection-check`, disabled when empty). Outside select mode, named rows render a `<button type="button" className="preset-slot__handle" aria-label={`Reorder ${name}`} title="Drag to reorder">` carrying the dnd-kit `attributes` and `listeners`, with a `GripVertical` icon.
- Every row renders `<span className="mono">{String(index + 1).padStart(2, '0')}</span>`, `<span className="preset-slot__name">{name || 'Empty slot'}</span>`, the `Current` chip when `name === current`, and (outside select mode, named rows) the existing export and delete icon buttons with their current aria-labels and disabled/title rules.
- `PresetSlotList` owns `activeIndex`, uses `PointerSensor` with `{ activationConstraint: { distance: 5 } }` and `KeyboardSensor` with `sortableKeyboardCoordinates`, and renders `DndContext` (`closestCenter`, `onDragCancel` clears the active index) wrapping `SortableContext items={names.map((_, index) => index)} strategy={rectSortingStrategy}` and the `<ul className="preset-slot-list">`.
- On drag end, clear `activeIndex`; if `event.over` exists, call `onReorder(Number(event.active.id), Number(event.over.id))` when the indices differ.
- Render `DragOverlay dropAnimation={null}` containing `.preset-slot-drag-overlay` with the active slot number and name when a named preset is being dragged.
```

- [ ] **Step 4: Run the component test to verify it passes**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/PresetSlotList.test.tsx`

Expected: PASS.

- [ ] **Step 5: Wire it into LibraryView**

In `LibraryView.tsx`:

- Import `PresetSlotList` from `./PresetSlotList`.
- Add `const reorderPreset = useAppStore((state) => state.reorderPreset);` beside the other preset selectors.
- Replace the entire `<ul className="preset-slot-list"> ... </ul>` block in the Presets tab with:

```tsx
          <PresetSlotList
            names={preset.names}
            current={preset.current}
            selected={selectedPresets}
            selectMode={selectMode}
            exporting={exportingPreset}
            onToggleSelect={togglePreset}
            onReorder={reorderPreset}
            onExport={(index, name) => void exportPresetRow(index, name)}
            onDelete={(index, name) =>
              setDeleteTarget({
                kind: 'preset',
                index,
                name,
                active: name === preset.current,
              })
            }
          />
```

- [ ] **Step 6: Add the row styles**

In `app.css`:

- Replace `.preset-slot-list li > span:nth-child(2)` with `.preset-slot-list li > .preset-slot__name` and keep its flex/ellipsis rules.
- Add:

```css
.preset-slot__handle {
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
}

.preset-slot__handle:hover {
  background: var(--raised);
  color: var(--text-2);
}

.preset-slot--dragging {
  opacity: 0.35;
}

.preset-slot-drag-overlay {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 260px;
  min-height: 34px;
  padding: 4px 10px;
  border: 1px solid var(--hairline);
  border-radius: 4px;
  background: var(--raised);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  color: var(--text-2);
  font-size: 11px;
}
```

- [ ] **Step 7: Run the UI tests and type check**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/library/PresetSlotList.test.tsx src/components/app/TitleBar.test.tsx src/stores/useAppStore.test.ts`

Expected: PASS.

Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b --pretty false`

Expected: exit 0.

- [ ] **Step 8: Document the feature**

Add a row to `docs/BACKLOG.md`:

```markdown
| 24 | Presets could not be dragged into a new order from Library. | Added: Library → Presets has drag handles (pointer/touch/keyboard); device mode sends the documented `dmove` and verifies by readback. `dmove` semantics and acknowledgement behavior still need a hardware pass on 2.5.3. |
```

- [ ] **Step 9: Commit**

```bash
git add apps/desktop/ui/src/features/library/PresetSlotList.tsx \
  apps/desktop/ui/src/features/library/PresetSlotList.test.tsx \
  apps/desktop/ui/src/features/library/LibraryView.tsx \
  apps/desktop/ui/src/styles/app.css \
  docs/BACKLOG.md
git commit -m "feat(ui): drag preset slots into a new order in Library"
```

---

## Hardware validation after implementation

On the pedal, open Library → Presets, drag one preset from slot 1 to slot 3, and confirm:

1. The title bar still shows the same current preset and its slot number follows the move.
2. A `browse root` or app refresh shows the new name order.
3. Load the moved preset and confirm its contents (chain, block settings), not just its name.
4. Drag the preset back to slot 1 in the same run and confirm the original order is restored.
5. The device did not lose or alter the preset payloads.

If the order becomes a swap instead of an insertion, stop and update `move_list_item` plus the store mapping before shipping.
