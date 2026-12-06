# MIDI controller configuration — UI mockups

Direction: **official-app parity**. Settings → MIDI owns the global channel,
fixed-CC reference, and clock. A **Controllers** drawer on the Master strip owns
the six assignable controllers. Each continuous parameter in the Inspector has a
⋮ menu for linking to a controller. The preset rail's ⋮ menu opens the 60-slot
Program Change map.

| Screen | File |
| --- | --- |
| Settings → MIDI overview | `midi-settings.png` |
| Controllers drawer — preset scope, links, learn | `controllers-drawer.png` |
| Parameter link menu and linked badge | `link-menu.png` |
| Program Change map dialog | `midi-pc-map.png` |
| Learn, full, link states, unsupported firmware | `midi-states.png` |

Open `mockup.html` for the self-contained version. Fonts are local copies of the
app's Inter and JetBrains Mono variable fonts.

## Scope shown

- Three preset controllers (`root\app\output\pst\ctl1..3`) and three global
  controllers (`root\settings\misc\ctl3..5`), all from the live 2.5.3 tree.
- Per-preset controllers are saved with the preset and mark it edited. Global
  controllers, channel, PC map, and reference do not.
- Link target: continuous controls only (`float`, `pfloat`, `number`). Up to
  three links per controller, each with a 0–100 % range. PNAM option switches
  and parametric EQ bands are excluded in v1.
- Existing links resolve to `active`, `inactive`, `unsupported`, or `missing`;
  only `missing` is a data-loss warning.
- LEARN is pedal-side. The app toggles `lrn` and watches the tree; it never
  receives MIDI itself.
- Fixed CC is read-only (`root\_cc1..22`).
- The PC map is a single 60-entry array; Apply writes the whole array after
  read-modify-write validation.

## Design calls shown

- All six controllers are shown, even though manual 2.0 describes two per-preset
  + one global; firmware 2.5.3 exposes three of each and the live tree wins.
- Parametric EQ band controls are excluded from link targets in v1 because they
  are rendered as a graph, not parameter rows. A follow-up can add per-band link
  actions.
- Existing links have four states: active, inactive (not in this preset / model
  hidden), unsupported (discrete/EQ), and missing. Only missing is a broken-link
  warning.
- The PC-map dialog is conflict-aware: if another client changes `root\cpst`
  while it is open, Apply asks Reload or Overwrite rather than merging.

## Deliberately not shown

- Assign 1–4 / Home F1–F4 quick controls.
- Expression-pedal calibration (Settings → Audio & pedal).
- Undo/redo for MIDI edits.
- Any fake "MIDI over USB" toggle.
- Editing the fixed `_cc` assignments.

## Probed after mockup

- `root\cpst` write shape: `write root\cpst:{"value":[60 integers]}` — verified
  with a no-op write and a real PC0→preset-1 change, both read back exactly.
- Link write shape: `write <controller>\lnkN\lnk:{"value":"root\\app\\…"}` and
  empty string to remove — verified for one preset slot and one global slot.
- Source, address, LEARN toggle, and min/max range writes were also read back and
  restored.

The current preset was re-exported afterwards and its stored controller fields
were unchanged. Still unexercised: actual PC recall from a MIDI source, real CC
LEARN, save/reload in a scratch preset, and global-link persistence across a
preset change.

## Implementation status

The drawer, link menu, PC-map dialog, Settings → MIDI overview, and phone
layouts are implemented. Automated coverage lives in the simulator/unit tests;
the Playwright `midi`, `mobile`, and `a11y` smokes contain the MIDI-specific
assertions (keyboard, visual, and performance smokes cover the shared shell).
The four source-driven/persistence checks above are the remaining hardware gate;
see
[`HARDWARE_VALIDATION.md`](../../HARDWARE_VALIDATION.md) and
[`REMAINING_VALIDATION.md`](../../REMAINING_VALIDATION.md#v16--midi-controller-end-to-end).
