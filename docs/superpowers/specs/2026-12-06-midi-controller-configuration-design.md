# MIDI controller configuration — design

Date: 2026-12-06
Status: approved by user on 2026-12-06
Approach: A, official-app parity (chosen by the user)

## Intent

StompStation can edit the pedal's sound but cannot configure how the pedal is
controlled. The official VoidX-Control app exposes four related MIDI surfaces:

1. the global MIDI channel;
2. a 60-entry Program Change map;
3. three per-preset and three global assignable controllers, each with a source,
   MIDI CC address or LEARN, and three parameter links with min/max ranges;
4. a read-only fixed-CC reference plus MIDI-clock status.

This project adds all four to StompStation, using the same mental model as the
official app: a controller is configured where you play it, and a parameter can
be linked from the parameter's own menu.

The day-one goal is the complete workflow above. Assign 1–4 (Home F1–F4 quick
controls) is a separate system and is not part of this project. A later phase can
add it once its parameter-level semantics are verified.

## Goals

- Configure the pedal's MIDI channel.
- Configure all six controllers exposed by firmware 2.5.3:
  - `Controller 1/2/3`, stored with each preset;
  - `Global Controller 1/2/3`, stored device-wide.
- Set each controller's source to `MIDI CC` or `Ctrl` (the external expression
  pedal).
- Set a CC address from 32 to 127, or use pedal-side LEARN.
- Show the controller's live position.
- Link up to three continuous parameters per controller, with a 0–100 % range.
- Remove a link without deleting or replacing the target block.
- Edit the 60-entry Program Change map.
- Show the fixed-CC reference and MIDI-clock status.
- Preserve the existing save/dirty model:
  - preset controller edits mark the preset edited;
  - global controller, channel, PC-map, and reference edits do not.
- Degrade honestly when a firmware build does not expose a node.
- Keep the desktop and Android layouts usable and accessible.

## Non-goals

- No Assign 1–4 / Home F1–F4 quick controls.
- No MIDI monitor, MIDI receive, or acting as a USB MIDI interface. The pedal
  performs LEARN; the app only toggles the flag and watches the tree.
- No expression-pedal calibration changes. Calibration stays in Settings →
  Audio & pedal.
- No MIDI-clock configuration. The clock is read-only.
- No custom MIDI CC mapping for the fixed `_cc1..22` nodes. They stay read-only.
- No controller template library, bulk copy between presets, or global controller
  backup/restore.
- No linking of enum, boolean, model/preset selectors, or action rows in v1.
  Continuous controls only: `float`, `pfloat`, and `number`.
- No automatic cleanup of links when a block is removed or replaced. Inactive,
  unsupported, and missing links are surfaced and can be removed by the user.
- No undo/redo integration in v1. The existing device undo stack covers control,
  model, master, EQ, and chain edits; MIDI edits are deliberately excluded until
  the operation model is extended.

## Anti-goals

- A fake or demo-only MIDI toggle. The existing "MIDI over USB" row in Settings
  is not backed by a node and must be removed or replaced with real state.
- Writing a partial `root\cpst` array. Every write is the full 60 entries.
- Silently clearing a controller link, or silently rewriting a link when a block
  is removed.
- Exposing a raw path text box as the primary link UI. Paths are visible for
  diagnostics, but the picker is the normal path.
- Marking a preset dirty for a global setting.
- Making the user leave the board to discover MIDI. The Master strip and the
  parameter menu are first-class entry points; Settings is the overview.

## Constraints and verified firmware facts

Verified from a live read-only `browse root` on 2026-12-06 (firmware 2.5.3,
USB `/dev/ttyACM0`, 694 nodes):

| Item | Path | Shape |
| --- | --- | --- |
| MIDI channel | `root\settings\misc\midi_a` | `enum`, value `"0"`–`"15"`, `desc` "MIDI Address" |
| PC map | `root\cpst` | `ctrl`, `src=midipc`, `ref=root\app\preset`, value is 60 integers |
| MIDI clock | `root\midi_tempo` | `ctrl`, `src=midick`, `ref=root\app\output\tempo_bpm`, value `0.0` on this unit |
| Fixed CC | `root\_cc1` … `root\_cc22` | `ctrl`, `src=midicc`, value is the CC number, `ref` is the target path |
| Global controllers | `root\settings\misc\ctl3`, `ctl4`, `ctl5` | `type=item`, `item_type=module`, value `mctrl`, desc "Global Controller 1/2/3" |
| Preset controllers | `root\app\output\pst\ctl1`, `ctl2`, `ctl3` | same `item_type=module` / value `mctrl` shape, desc "Controller 1/2/3" |
| Controller source | `<controller>\src` | `enum`, options `["Ctrl","MIDI CC"]` |
| Controller address | `<controller>\opt1_address` | `float`, min `32`, max `127`, dec `0` |
| Learn | `<controller>\lrn` | `enum`, options `["ON","OFF"]` |
| Live position | `<controller>\_st` | `float`, 0–100 %, unit `%` |
| Link folder | `<controller>\lnk1`, `lnk2`, `lnk3` | `item_type=vfolder_tc` |
| Link target | `<controller>\lnkN\lnk` | `item_type=link`, value is a parameter path or `""` |
| Link range | `<controller>\lnkN\min`, `\max` | `float`, 0–100 %, unit `%` |

Additional verified facts:

- The three preset controllers are serialized in the stored `.pst` file. A
  read-only export of the current preset contains `root\app\output\pst\ctl1..3`
  and their `src`, `opt1_address`, `lnk1..3`, `min`, `max`, and `lnk` values.
  Global controllers are not in the preset file.
- `lrn` is present in the live tree but **not** in the stored `.pst` export. It
  is transient learn state, not saved preset data. The address that learn
  captures is saved.
- On this unit the PC map is `[0,1,2,…,29,0,0,…]`: PC 0–29 recall presets
  0–29; PC 30–59 all recall preset 0. This is why the UI must warn about
  fallback PCs and offer "Reset to slot order".
- `root\multi1` … `root\multi6` exist as empty `ctrl` nodes. Their purpose is
  not documented and they are not used by this design.
- `ctl4\opt1_address` and `ctl5\opt1_address` read `0.0` even though the node
  min is 32. Treat any value below 32 as "not set"; do not write it back as a
  valid address.
- The official manual 2.0 describes two per-preset controllers and one global
  controller, while firmware 2.5.3 exposes three of each. The UI follows the
  live tree and labels the two scopes; it does not hide nodes the firmware
  exposes.

Both write shapes were verified on 2026-12-06 with reversible USB probes:

1. `write root\cpst:{"value":[60 integers]}` — a no-op write and a real
   PC0→preset-1 change both read back exactly.
2. `write <controller>\lnkN\lnk:{"value":"root\\app\\…"}` and the empty string
   to remove a link — both the preset and global link wrote and read back
   exactly.

The remaining hardware checks are actual MIDI recall (needs a MIDI source),
LEARN with a real CC message (needs a MIDI controller), and save/reload of a
preset controller link in a scratch preset. The reversible probe log is in the
Verification section.

## Approaches considered

### A. Official-app parity — chosen

Settings → MIDI holds channel, fixed CC, clock, and summaries. A **Controllers**
button in the Master strip opens a drawer for six controllers. Every continuous
parameter row in the Inspector gets a ⋮ menu with link/unlink actions. The preset
rail's ⋮ menu gets **MIDI PC…** for the 60-slot map.

Trade-off: the most UI touchpoints and the most state to keep in sync, but it
matches the official app's two-step model (define the controller, then link the
parameter) and puts the actions where a player is already working.

### B. One central MIDI workspace — rejected

Settings → MIDI contains everything, including a controller matrix and a
parameter picker. No per-parameter menus.

Trade-off: fewer touchpoints, simpler mobile layout, but linking a parameter
requires leaving the block editor and finding the controller drawer. It also
diverges from the official app's workflow and makes the preset/global distinction
less obvious.

### C. Fastest core only — rejected

Channel, PC map, and controller source/learn/links through the drawer; defer
per-parameter menus and badges.

Trade-off: quickest to ship, but link assignment is hidden and the feature does
not meet the "like the official app" bar. It also creates a dead-end UX that a
later phase would have to undo.

## User-facing design

The mockups are in [`docs/mockups/midi/`](../../mockups/midi/README.md). Open
`mockup.html` for the self-contained version.

| Screen | Mockup |
| --- | --- |
| Settings → MIDI overview | `midi-settings.png` |
| Controllers drawer | `controllers-drawer.png` |
| Parameter link menu | `link-menu.png` |
| Program change map | `midi-pc-map.png` |
| Learn, full, link states, unsupported firmware | `midi-states.png` |

### Entry points

- **Master strip → Controllers** opens the drawer. The button shows the number of
  active links in the current preset, or a dot when the global tab has links.
- **Preset rail ⋮ → MIDI PC…** opens the PC-map dialog.
- **Settings → MIDI** is the overview and a second entry point to both dialogs.
  It also holds the channel, fixed CC table, and clock status.
- **Inspector → parameter ⋮** opens the link menu for a continuous control.
- Deep links are not required. The command palette can later add
  "Open controllers" and "Open MIDI PC map".

### Settings → MIDI

A new section in the Settings rail, between "Audio & pedal" and "Appearance".
The section contains:

1. **MIDI input** card
   - MIDI address select, values 0–15 with a hint "0 = channel 1".
   - MIDI clock status: "No clock" / "Clock detected" (see clock caveat below).
   - "View fixed CC table" scrolls to the reference card.
2. **Controllers** card
   - Counts: preset controllers, global controllers, active links.
   - "Manage controllers" opens the drawer on the current scope.
   - A line stating that preset controller edits mark the current preset edited.
3. **Program change map** card
   - Summary of the current mapping and a "30 PCs fall back" warning when
     several PCs point at the same preset.
   - "Edit PC map" opens the dialog.
4. **Fixed MIDI CC** card
   - Read-only table of `_cc1..22`, resolved labels, behavior, and target paths.
   - Scrolls inside the section; the Settings page itself does not grow without
     bound.

The existing fake "MIDI over USB" toggle is removed. If a real USB-MIDI state
node is discovered later, it can be added as a separate read-only status; it is
not part of this design.

### Controllers drawer

A right-side drawer on desktop (same shell as the activity drawer) and a
full-screen sheet on mobile.

Header: "Controllers", subtitle "Sources, learn, and parameter links. The pedal
performs the learn." Two tabs:

- **This preset** — `root\app\output\pst\ctl1..3`. The scope banner reads:
  "Preset controller changes are saved with “SLO” and mark it edited."
- **Global** — `root\settings\misc\ctl3..5`. The banner reads:
  "Global controllers apply to every preset. Links to blocks that are not in the
  current preset stay stored but do nothing."

Each controller card:

- Header: controller label from the node `desc`, scope chip, source chip,
  `n / 3 links` chip.
- Source segmented control: `Ctrl` / `MIDI CC`.
- Address: integer stepper (and keyboard slider semantics) 32–127, plus a
  `LEARN` button. `MIDI CC` source only.
- Live: a 0–100 % meter from `_st`, labelled "Live". When `Ctrl` is selected,
  the same meter is labelled "Expression".
- Links: one row per occupied slot, plus an "Add link" row when there is an
  empty slot. Each occupied row shows:
  - resolved target label (`Drive · Gain`);
  - target path in mono for diagnostics;
  - min/max range sliders (0–100 %), committed on release/keyboard step;
  - remove button.
- Empty slots are not rendered as three permanent rows; one dashed "Add link"
  button opens the parameter picker. This reduces noise.
- Full controllers show "3 / 3 links" and disable "Add link"; replacing a link
  happens by editing an existing row (choose a new target) or removing one first.
- Link state is explicit:
  - `Active` — normal row; range editable.
  - `Inactive` — "Not in this preset" or "Hidden by this model"; range is kept
    and editable, target can be removed. This is expected for global links.
  - `Unsupported` — "Not linkable in this version" (enum, bool, option switch,
    or EQ band); remove only.
  - `Missing` — "Missing: <last known label>" in the danger color; remove only.
    Links are never silently cleared. This is the only broken-link state.
- If the source is `Ctrl`, hide address and LEARN, and label the live meter
  "Expression". The source is not changed automatically.
- If no preset is selected, the "This preset" tab shows "Select a preset to edit
  its controllers"; the global tab still works.
- If controller nodes are missing, the tab shows an empty-state: "This firmware
  does not expose assignable controllers." The rest of the MIDI page remains.

Parameter picker inside the drawer:

- Search field with block/parameter matching.
- Grouped by block, showing block label and control label.
- Only continuous controls with an Inspector row in the current chain. Exclude
  `pfloat` option switches and the parametric EQ band group (v1).
- Selecting a target writes it to the first empty link slot.
- Shows "Already linked to Controller 1" and prevents duplicate assignment to the
  same controller, but allows the same parameter on another controller.
- If a controller is full, selecting a target opens a replace prompt listing the
  three existing links. Replacing writes the new path into that slot and leaves
  the range at its current values (the UI can offer "reset range" separately).

### Parameter link menu

Every continuous control row in the Inspector gets a small ⋮ button. The menu is
omitted for `pfloat` option switches and for controls rendered by
`ParametricEqPanel`. It is not added to pedal-shell knobs, master controls, or
the stage view. Amp room's large controls are the same amp block controls, so
their links are created from the Inspector; Amp room itself does not get a second
menu.

Menu contents:

- If the parameter has existing links, a top "Active links" section listing each
  controller with its state, range, and a Remove action.
- A "Link to" section:
  - `Controller 1/2/3` (preset scope);
  - a separator and `Global Controller 1/2/3`.
  - Each item shows `n / 3 links used`.
  - A controller at 3/3 is disabled with "full"; a "Manage controllers" action
    opens the drawer.
- Linking writes the path to the first empty slot for that controller and
  defaults `min=0`, `max=100` on a new link only if the current stored range is
  invalid. It does not overwrite a deliberate range.
- Removing writes the empty string to that link's `lnk` node.
- A parameter can be linked to multiple controllers. The control label shows a
  compact badge for the first active link (`C1` or `G2`) plus `+n` when there are
  more. The badge tooltip/aria-label lists every active link.
- Selecting a global controller shows an inline warning: "Global links apply to
  every preset. This target may not exist in another preset." The user confirms
  once per session, not per link.

When the menu opens, the store builds the controller usage from the current
`MidiView`; no extra device read is required.

### Program Change map dialog

A centered modal on desktop and a full-screen sheet on mobile.

- Header: "Program change map", subtitle "PC 0 recalls 01A, PC 59 recalls 20C."
- Summary chips: fallback count, total entries (60).
- A scrollable 20-row grid: bank label + three cells.
  - Each cell shows `PC n`, the bank/letter (`01A`), and the preset name.
  - Empty preset slots are shown as "Empty slot 14" and get a warning color when
    selected.
  - Clicking a cell opens a searchable preset picker; selecting a preset updates
    the local draft only.
  - Duplicate assignments are allowed. If a preset already appears elsewhere,
    the picker shows "Also on PC 4".
- Toolbar: "Reset to slot order" (sets `PC n → slot n` for all 60), "Discard",
  "Apply map". Apply is disabled when the draft is unchanged.
- Footer: "Apply writes one 60-entry array after read-modify-write validation."
- Closing with a dirty draft asks "Discard change to the PC map?".
- The map is global; applying it does not mark the preset edited.
- The dialog seeds its draft from the snapshot when it opens and keeps that
  array as its base. While the draft is dirty, incoming snapshots do not
  overwrite it; a "Reload from pedal" action discards the draft and re-seeds it.
- Apply sends the draft plus the base. If another client changed `root\cpst`
  while the dialog was open, the command returns a conflict without writing.
  The dialog shows "The PC map changed on the pedal" with **Reload** (discard
  draft) and **Overwrite** (force the draft). It never silently merges or
  last-writer-wins.
- If the node is missing or not a 60-element integer array, the dialog is
  read-only with an explicit error. Do not synthesize a partial array.

### Learn flow

- LEARN is available only when `src = MIDI CC`.
- Clicking LEARN writes `lrn=ON`. The button becomes `STOP LEARN`; a live-region
  message says "Waiting for the first MIDI CC"; the address shows "waiting…".
- The app watches the polled snapshot. When `lrn` becomes `OFF`, learn ends and
  the new address is shown. If the firmware keeps `lrn=ON` after locking the
  address, the user can press STOP LEARN; the app also stops after 60 seconds.
- Starting learn on another controller stops the first one. Closing the drawer,
  switching scope/tab, changing preset, saving, disconnecting, or changing
  source also stops learn.
- `lrn` is transient and is not written into the stored `.pst`; the address it
  captures is. The store remembers the address at learn start and marks the
  preset edited only if the address changes. Toggling LEARN on and off without a
  CC leaves the preset clean.
- If a preset change or Save happens while learn is active, stop learn first.
  This avoids leaving an ON flag in the edit buffer and ensures the learned
  address is flushed before the save.
- The live meter continues to update while learning.
- If the write fails, the button returns to LEARN with an error toast. Do not
  leave the UI in a waiting state.

### Fixed CC reference and clock

- The fixed-CC table is generated from `_cc1..22`, not hard-coded. Known refs get
  friendly labels; unknown refs show the path.
- Behavior:
  - `on_off` refs: "0–63 off · 64–127 on".
  - `root\app\output\vol`: "continuous 0–127".
  - `root\pst_up` / `root\pst_down`: "trigger".
  - Everything else: "target-specific".
- The table is read-only. No editing of `_cc` nodes in v1.
- MIDI clock: show "Clock detected" when `midi_tempo.value > 0`, otherwise "No
  clock". The exact semantics of the value are not documented; the UI also
  exposes the raw value in a tooltip so a future firmware change is diagnosable.
  If the node is absent, hide the row rather than guessing.

### Mobile and Android

- Drawer becomes a full-screen sheet with a sticky header.
- Tabs remain horizontal; each controller card stacks; range sliders go full
  width.
- Parameter link menu becomes a bottom sheet attached to the control row.
- PC map: each bank becomes a full-width row with three compact cells; horizontal
  scrolling is avoided. The preset picker is a full-width sheet.
- Settings → MIDI stacks cards in one column.
- No hover-only affordances. Every control is reachable by keyboard and screen
  reader. Touch targets are at least 44 px on the phone layout.

### Accessibility

- Drawer and dialogs use Radix Dialog: focus trap, Escape, return focus to the
  trigger.
- Controller cards use `fieldset`/`legend` or an equivalent labelled group.
- Source segmented control uses `role="group"` with `aria-pressed`.
- Address stepper exposes `role="spinbutton"` with min/max/step and arrow-key
  support. Range sliders expose `role="slider"` with `aria-valuetext`.
- LEARN is a toggle button with `aria-pressed`; a polite live region announces
  "Waiting for the first MIDI CC" and the learned address.
- Linked badges are text (`C1`, `G2`), not color alone; their accessible name
  includes controller name and range.
- PC cells are buttons with an accessible name like "PC 0, bank 01A, preset
  Brave"; the grid supports arrow-key navigation between cells.
- All new surfaces must pass the existing axe WCAG AA scan in all three themes.

## Data model

The snapshot is the single source of truth. Add a `midi` field to
`DeviceSnapshot`:

```rust
pub struct MidiView {
    pub channel: Option<MidiChannelView>,
    pub pc_map: Option<MidiPcMapView>,
    pub controllers: Vec<MidiControllerView>,
    pub link_targets: Vec<MidiTargetView>,
    pub fixed_cc: Vec<FixedCcView>,
    pub clock: Option<MidiClockView>,
}

pub struct MidiChannelView {
    pub path: String,
    pub value: u8,
    pub min: u8,
    pub max: u8,
}

pub struct MidiPcMapView {
    pub path: String,
    pub entries: Vec<usize>,
    pub preset_count: usize,
}

/// Result of an Apply attempt. A conflict is not an IPC error: the dialog needs
/// the current array to show Reload/Overwrite without losing the draft.
#[serde(tag = "status", rename_all = "snake_case")]
pub enum MidiPcMapApplyResult {
    Applied { snapshot: DeviceSnapshot },
    Conflict { current: Vec<usize>, snapshot: DeviceSnapshot },
}

pub enum MidiScope { Preset, Global }

pub struct MidiControllerView {
    pub path: String,
    pub label: String,
    pub scope: MidiScope,
    pub index: usize,
    pub source: String,
    pub source_options: Vec<String>,
    pub address: Option<ControlValue>,
    pub address_set: bool,
    pub learn: bool,
    pub position: Option<f64>,
    pub links: Vec<MidiLinkView>,
}

pub enum MidiLinkState {
    /// Linkable continuous control in the current chain.
    Active,
    /// Target exists, but is not in this preset or is hidden by the current model.
    Inactive,
    /// Target exists, but is an enum/bool/option switch/EQ band that v1 cannot link.
    Unsupported,
    /// No matching path exists in any known block.
    Missing,
}

pub struct MidiLinkView {
    pub slot: usize,              // 1..3
    pub path: Option<String>,     // stored value, None for empty
    pub target: Option<MidiTargetView>,
    pub min: f64,
    pub max: f64,
    pub state: Option<MidiLinkState>, // None for an empty slot
    pub detail: Option<String>,       // e.g. "Not in this preset", "Model hidden"
}

pub struct MidiTargetView {
    pub path: String,
    pub block: String,
    pub label: String,
    pub kind: String,             // float | pfloat | number | enum | bool | ...
    pub unit: String,
    pub min: f64,
    pub max: f64,
    pub active: bool,             // block is in the current chain and control is visible
    pub linkable: bool,           // visible continuous control that has a menu/badge
}

pub struct FixedCcView {
    pub cc: u8,
    pub path: String,
    pub label: String,
    pub behavior: String,
    pub target_path: String,
    pub available: bool,
}

pub struct MidiClockView {
    pub path: String,
    pub value: f64,
    pub active: bool,
}
```

`ControlValue` is the existing type used by `MasterView` and `InputView`. It
already carries id/path, label, value, min, max, step, and unit, so the address
field reuses it rather than inventing a parallel type.

### Discovery rules

- Channel: `root\settings\misc\midi_a`. Validate that the node is an enum with
  numeric options. Do not hardcode the current value.
- PC map: `root\cpst`. Accept only a 60-element array of integers.
- Controllers:
  - Scan for nodes where `node_type() == "item"` and
    `value_str() == Some("mctrl")` under `root\settings\misc\*` (global) and
    `root\app\output\pst\*` (preset). Do **not** scan for
    `item_type == "mctrl"`: the live nodes use `item_type="module"` and
    `value="mctrl"`. Known paths can be probed first as an optimization, but
    discovery must accept renumbered paths in the same scopes.
  - Sort by node path; use the `desc` field for the label.
  - If a known path is missing, simply omit that controller. Do not invent one.
  - If the firmware exposes a different number of controllers, the UI adapts.
- Controller fields are optional. A controller with a missing `lnk1..3` still
  renders its source/address; links are absent. A controller with a missing
  `_st` hides the live meter.
- Link targets are derived from the current chain:
  - `chain_blocks` gives the block paths and labels.
  - `block_editor` for each block gives controls.
  - A picker target must be visible and `float`, `pfloat`, or `number`.
  - Exclude `pfloat` option switches (`options.len() > 1`): their value is a
    discrete index, not a continuous range. The UI's existing `isOptionControl`
    rule is the same test.
  - Exclude `model`, `pmodel`, and any control whose path resolves to a `link`
    or `mctrl` node.
  - Exclude the parametric EQ band group in v1: paths under
    `root\app\parametric_eq` or `root\app\parametric_eq-*`. Those controls are
    rendered by `ParametricEqPanel`, not as Inspector rows, so they have no
    per-parameter menu or badge. A follow-up can add a link action to each EQ
    band card.
  - Labels use the existing control label; block labels use the chain block
    label. The path is kept for diagnostics.
  - Every target in `link_targets` must have a visible Inspector row and menu;
    that is what keeps the "link from the parameter's own menu" model honest.
- Resolve **existing** links against a broader index built from all known
  blocks (current chain plus the available-block list), including controls that
  are hidden, discrete, or outside the current chain. This gives three distinct
  states instead of one `broken` flag:
  - `Active`: linkable continuous control in the current chain.
  - `Inactive`: target exists but is not in this preset or is hidden by the
    current model. For global links this is expected and not an error.
  - `Unsupported`: target exists but is an enum/bool/option switch or an
    excluded EQ band.
  - `Missing`: no matching block/control exists in any known block.
  Only `Missing` is a broken-link warning; `Inactive` and `Unsupported` links
  are kept and can be removed.
- Fixed CC: traverse `_cc*`, read `value` as the CC number, `ref` as target path.
  Resolve the target label from the current chain index; fall back to a friendly
  path label or the raw path.
- Clock: `root\midi_tempo`; `active = value > 0.0`.

### Write contract

| Action | Node | Payload | Validation |
| --- | --- | --- | --- |
| Set channel | `root\settings\misc\midi_a` | `{"value":"4"}` | 0–15, option exists |
| Set source | `<controller>\src` | `{"value":"MIDI CC"}` | option exists |
| Set address | `<controller>\opt1_address` | `{"value":42}` | 32–127, source is MIDI CC |
| Learn on/off | `<controller>\lrn` | `{"value":"ON"}` / `"OFF"` | source is MIDI CC |
| Link | `<controller>\lnkN\lnk` | `{"value":"root\\app\\drive\\gain"}` | slot 1–3, target in `link_targets` (active and linkable) |
| Unlink | `<controller>\lnkN\lnk` | `{"value":""}` | slot 1–3; allowed for every state |
| Set range | `<controller>\lnkN\min` / `\max` | `{"value":20}` | 0–100, min ≤ max |
| Set PC map | `root\cpst` | `{"value":[60 integers]}` | exactly 60, each < 60, expected base matches or force=true |

All writes go through the existing `Device::set_value` path, so the actor's
generation guard, read-back check, revision bump, and cooldown apply unchanged.
The new setters are typed and resolve the controller by its discovered path; the
UI never supplies an arbitrary node path.

For `set_controller_range`, write `min` first, then `max`, and re-read both. If
the second write fails, report the partial state; do not pretend the range is
atomic. The UI debounces range writes until pointer/keyboard release.

For `set_midi_pc_map`, read `root\cpst` before the write and compare it with the
dialog's base array. If it differs, do not write: return a typed conflict with
the current array. The dialog offers "Reload from pedal" or "Overwrite". A
forced overwrite skips the base check. After a successful write, read the array
back and verify all 60 entries; if the read-back differs, return a protocol error
and leave the dialog open with the draft intact.

### Dirty and save semantics

- Preset controllers: source, address, link, and range edits mark the current
  preset edited. The existing Save button persists the whole edit buffer,
  including `pst\ctl1..3`.
- `lrn` is transient: it is present in the live tree but not in the stored
  `.pst` export. Toggling LEARN must **not** mark the preset edited by itself.
  When LEARN ends, compare `opt1_address` with its value before learn; only an
  address change marks a preset controller edited. A global controller address
  change never marks the preset edited.
- Before Save, stop any active learn (write `lrn=OFF`) and refresh the address
  snapshot, then save. This prevents an ON flag from entering the save path and
  ensures a newly learned address is included.
- Before a preset change, stop any active learn. A preset change while the
  drawer is open reloads the preset controller cards; the global tab is
  unchanged.
- Global controllers: never mark the preset edited. They are written immediately.
- MIDI channel, PC map, fixed CC (read-only), clock (read-only): global, never
  mark the preset edited.
- The drawer must not cache controller values across snapshots. It renders from
  `state.midi`, so live changes from the pedal or another client win.
- Range writes are coalesced by the UI store (like knob writes) and flushed
  before Save.

### Undo/redo

MIDI edits are intentionally not in the device undo stack in v1. The existing
typed operation model would need a `midi` variant with controller scope, slot,
and before/after values; that is a follow-up. The UI should not advertise undo
for MIDI actions. If a link is removed by mistake, the user can re-link it; the
drawer labels the change in the activity log.

## Architecture and code map

| Concern | Location |
| --- | --- |
| Snapshot view model, discovery, target index | `crates/stomp-device/src/snapshot.rs` |
| Typed validation and writes | `crates/stomp-device/src/device.rs` |
| Tauri commands | `apps/desktop/src-tauri/src/commands.rs` |
| Actor commands and cooldowns | `apps/desktop/src-tauri/src/actor.rs` |
| UI types | `apps/desktop/ui/src/types.ts` |
| IPC client | `apps/desktop/ui/src/ipc/client.ts` |
| Store state/actions, dirty marking, debounce | `apps/desktop/ui/src/stores/useAppStore.ts` |
| Controllers drawer | `apps/desktop/ui/src/components/app/MidiControllersDrawer.tsx` (new) |
| Program change dialog | `apps/desktop/ui/src/components/app/MidiPcDialog.tsx` (new) |
| Parameter link menu/picker | `apps/desktop/ui/src/components/kit/ControlLinkMenu.tsx` (new) |
| Master strip entry point | `apps/desktop/ui/src/components/kit/MasterStrip.tsx` |
| Inspector control rows | `apps/desktop/ui/src/components/kit/Inspector.tsx` |
| Preset rail menu | `apps/desktop/ui/src/components/kit/PresetRail.tsx` |
| Settings → MIDI | `apps/desktop/ui/src/features/settings/SettingsView.tsx` |
| App-level drawer/dialog mount | `apps/desktop/ui/src/App.tsx` |
| Simulator nodes and write behavior | `crates/stomp-sim/src/main.rs` |
| Simulator smoke coverage | `scripts/smoke.sh` |
| Hardware results | `docs/HARDWARE_VALIDATION.md` + this spec's verification log |

New Tauri commands:

```text
set_midi_channel(value: u8)
set_controller_source(controller_path: String, source: String)
set_controller_address(controller_path: String, value: f64)
set_controller_learn(controller_path: String, on: bool)
set_controller_link(controller_path: String, slot: u8, target: Option<String>)
set_controller_range(controller_path: String, slot: u8, min: f64, max: f64)
set_midi_pc_map(entries: Vec<usize>, expected_base: Option<Vec<usize>>, force: bool)
  -> MidiPcMapApplyResult
```

Except for `set_midi_pc_map`, each returns `DeviceSnapshot`, matching the
existing command style. The actor adds one `ActorCommand` variant per command
and routes it through `write_snapshot` with the standard write cooldown. Learn
may use the standard cooldown; no special long cooldown is required.
`set_midi_pc_map` uses a dedicated actor handler: read the current array, compare
with `expected_base`, return `Conflict` without writing if it differs (unless
`force`), otherwise write, read back, and return `Applied`. It still goes through
the actor's generation guard and cooldowns.

## Phasing

### Release 1 — day one

1. Rust `MidiView` discovery and snapshot tests.
2. Typed channel, controller source/address/learn/link/range, and PC-map writes.
3. Simulator nodes and smoke coverage.
4. Settings → MIDI section (channel, clock, summaries, fixed CC table).
5. Controllers drawer with both scopes, learn, links, range, parameter picker.
6. Parameter ⋮ menu and linked badges.
7. MIDI PC dialog with draft/apply/reset.
8. Mobile drawer/sheet layouts and accessibility pass.
9. Remaining hardware checks: actual PC recall, real CC LEARN, and save/reload
   in a scratch preset. The node-level write probes already pass.
10. Visual baselines and documentation.

### Release 2 — follow-ups

- Assign 1–4 / Home F1–F4 quick controls, after parameter-level semantics are
  verified.
- Undo/redo for MIDI edits.
- Linkable enum/bool controls if the firmware supports controller ranges for
  them.
- Link repair after block replace/remove (e.g., "relink to the new block").
- MIDI monitor if the hardware exposes MIDI input to the app over USB.
- Global controller backup/restore.
- Preset bundle validation of controller links (the `.pst` already carries
  them; this is about warnings on import).

## Verification

### Hardware probes (completed 2026-12-06)

The current preset was exported read-only before probing. Every probe used the
live edit buffer, read the node back, and restored the original value. No Save
was issued. A fresh export after the probes confirmed the stored `.pst` still has
`ctl1\lnk3\lnk=""`, `min=0`, `max=100`, and `opt1_address=32`.

| Probe | Result |
| --- | --- |
| Channel `midi_a` 0 → 1 → 0 | PASS — read back `"1"`, then `"0"` |
| Source `MIDI CC` → `Ctrl` → `MIDI CC` | PASS — read back each value |
| Address 32 → 33 → 32 | PASS — read back `33.0`, then `32.0` |
| Learn `OFF` → `ON` → `OFF` | PASS — read back `"ON"`, then `"OFF"` |
| Preset link `""` → `root\app\drive\gain` → `""` | PASS — read back the path, then empty |
| Preset range 0/100 → 20/80 → 0/100 | PASS — read back both values |
| Global link `""` → `root\app\drive\gain` → `""` | PASS — read back the path, then empty |
| PC map identical 60-entry write | PASS — read back identical |
| PC map PC0 → preset 1 → original map | PASS — read back the changed and restored arrays |
| Final live readback | PASS — channel 0, source MIDI CC, address 32, learn OFF, link empty, range 0/100, PC map original |

Still requiring hardware before the claim is complete:

1. **Actual PC recall.** Send PC 0 from a MIDI source after changing it to a
   different preset and confirm the pedal recalls that preset. The node write
   and read-back already pass; this checks the firmware's consumer.
2. **Real CC LEARN.** Send one CC from a MIDI controller while `lrn=ON` and
   confirm the address locks and the live position moves.
3. **Save/reload.** In a scratch preset, link a parameter, Save, switch away,
   return, and verify the link survives. The stored `.pst` already carries the
   controller fields; this checks the save path.
4. **Global link persistence.** Confirm a global link survives a preset change
   and a reconnect. The node writes and read-back pass; no preset was saved.

If one of these remaining probes fails, the corresponding UI action is disabled
with a specific error. The node-level write shapes are no longer guessed.

### Rust

- `midi_view` discovers 3 preset + 3 global controllers from a synthetic store
  matching the live node shapes.
- Missing `midi_a`, missing `cpst`, missing controller fields, and address `0`
  are handled without panics.
- Link resolution produces `Active`, `Inactive`, `Unsupported`, and `Missing`
  for the four cases; a hidden control is `Inactive`, not `Missing`.
- PNAM `pfloat` option switches and parametric EQ bands are not in
  `link_targets`; an existing link to one resolves as `Unsupported`.
- Fixed CC resolves on/off, volume, and preset-up/down refs.
- Validation rejects: channel > 15, address < 32 or > 127, source unknown, learn
  on `Ctrl`, link slot 0/4, link to a non-continuous control, range min > max,
  PC map not exactly 60, PC entry > 59.
- PC map stale base returns a conflict without writing; `force=true` writes.
- PC map read-back mismatch produces an error.
- Controller discovery does not depend on `root\multi1..6`.

### Simulator and smoke

Add the MIDI nodes to the simulator and cover:

- snapshot contains six controllers and the PC map;
- channel write/readback;
- source, address, learn, link, unlink, range writes;
- PC map full-array write/readback;
- invalid link rejected without a write;
- link state (active/inactive/unsupported/missing) after a block removal, if the
  simulator can remove the block.

`scripts/smoke.sh` must add these cases and keep the existing suite green.

### UI tests

- Store: preset source/address/link/range edits set `save.edited`; global
  controller/channel/PC edits do not.
- Store: LEARN on/off without an address change does not set `save.edited`; an
  address change during learn does. Save stops learn first.
- Store: PC draft is local until Apply; Discard restores; Apply sends one array;
  a stale base shows the conflict prompt and does not write.
- Store: learn cleanup on drawer close, preset change, save, disconnect, and
  timeout.
- Component: drawer tabs, full controller disables Add link, each link state
  (inactive/unsupported/missing) shows the right copy and Remove, source `Ctrl`
  hides address/LEARN.
- Component: parameter menu lists six controllers, disables full ones, links and
  unlinks, shows badges; PNAM switches and EQ bands are absent from pickers.
- Component: PC dialog reset-to-slot-order, duplicate hint, empty-slot warning,
  conflict prompt.
- Playwright: open the drawer from the Master strip; link a parameter; open the
  PC map from the preset rail; apply a map; keyboard-only path; mobile sheet.
- Accessibility: axe scan with the drawer and PC dialog open in all themes.
- Visual: add baselines for the new screens; update the visual test list.

### Documentation

- `docs/DEVELOPMENT.md` project status row for MIDI.
- `docs/HARDWARE_VALIDATION.md` probe results.
- `docs/mockups/midi/README.md` with the design direction and probe results.
- README feature bullet only after hardware validation.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Actual PC recall does not follow `cpst` | Node write/read-back passes; test with a MIDI source before claiming parity |
| Controller response to a link is not exercised | Link write/read-back passes; test with a real CC and a linked parameter |
| Learn does not auto-clear | Show STOP LEARN and 60 s timeout; always write OFF on close/preset change |
| Six controllers vs manual's three | Follow the live tree; label scopes; degrade if fewer nodes exist |
| Preset controller edits are not persisted on Save | Probe scratch preset save/reload before release |
| Global links go dormant on other presets | Warning in the drawer and link menu; inactive/unsupported/missing states shown, never cleared |
| `midi_tempo` semantics differ | Show raw value in a tooltip and label the state conservatively |
| PC entries have no "none" value | Do not offer "unmapped"; every PC maps to a slot. Document the limitation |
| Snapshot growth affects polling | Add only a small vector; measure the performance smoke test |
| Android layout overflows | Full-screen sheets, stacked cards, compact PC rows; mobile smoke + visual checks |

## Open questions for the builder / user

1. **Controller count.** Firmware 2.5.3 exposes six controllers, but the manual
   describes two per-preset + one global. The design shows all six; confirm that
   is the desired default rather than hiding "unused" ones.
2. **Clock state.** `midi_tempo` reads `0.0` with no clock attached. Whether a
   nonzero value means "clock active" or is a tempo estimate is unverified.
3. **PC map "none".** No sentinel for an unmapped PC was observed. The design
   does not offer "No preset" and maps every PC to a slot. If the firmware
   supports a sentinel, this becomes a follow-up.
4. **Remaining hardware probes.** PC recall, real CC LEARN, save/reload, and
   global-link persistence still need a MIDI source and/or a scratch preset.

## Review resolutions (2026-12-06)

- Controller discovery matches the live shape (`type=item`, `item_type=module`,
  `value=mctrl`), not `item_type=mctrl`.
- Link resolution has four states. Existing links to hidden, discrete, or
  out-of-preset parameters are not reported as missing.
- `pfloat` option switches and parametric EQ bands are not picker targets in v1;
  existing links to them resolve as `Unsupported`.
- `lrn` is transient, not stored in `.pst`; toggling it does not dirty the
  preset. Only a learned address change does.
- PC-map Apply is conflict-aware and returns a typed conflict, not a silent
  last-writer-wins write.

## What is left to the builder

- Choose exact Radix primitives and CSS classes consistent with the existing
  kit; the mockups show hierarchy and interaction, not production markup.
- Decide whether the Controller drawer mounts at the App level or inside
  BoardView; the App level is preferred so Settings can open it too.
- Pick the exact target-search ranking (prefix match, then substring, then block
  label) and whether to show recently used parameters first.
- Decide whether the PC grid uses roving tabindex or a simpler tab sequence based
  on the existing keyboard test conventions.
- Run the remaining hardware probes (PC recall, real CC LEARN, save/reload,
  global-link persistence) and record the results before calling the feature
  fully hardware-validated.
