# Preset LED colour selector design

## Intent

Give the app a way to choose the per-preset footswitch LED colour on the
StompStation PRO. The colour is stored in the preset payload, so changing it
and saving the preset should persist it to the pedal.

## Root cause / current state

The device exposes the colour at:

```text
root\app\output\pst\color
type: item
item_type: color
value: six hex digits, e.g. "001cff"
```

The value is the footswitch LED colour. It already appears inside official
preset bundles (`Brave.zip` and every BT preset), but the app's snapshot and
Master strip ignore it. The simulator does not expose the node either.

## Goals

- Read the current preset colour into the UI snapshot.
- Show a small LED colour swatch in the Master strip, beside Preset level.
- Clicking the swatch opens the platform colour picker.
- Write six hex digits to `root\app\output\pst\color` immediately.
- Mark the preset dirty so the existing Save button persists it.
- Keep the colour change in device undo/redo history.
- Hide the control when firmware does not expose the node.
- Add the node to the simulator and cover the new behavior with tests.

## Non-goals

- Showing every preset's colour in the Patches list. Only the current preset's
  colour is exposed through the node tree; obtaining all colours would require
  downloading every `.pst`.
- A fixed brand palette. The native picker gives the full range.
- Device-conflict arbitration for colour changes. The value is display-only;
  an external change simply refreshes the swatch.
- Batch colour editing or preset-list colour metadata.

## Approaches considered

### Master strip swatch (chosen)

A circular LED swatch next to Preset level. Both are per-preset values, the
control is always visible, and it needs no new dialog. The platform colour
picker handles the full range. Trade-off: the native picker's appearance varies
by OS.

### Patches drawer action

Add "LED colour…" to the patch actions menu and open a custom palette dialog.
Keeps the master strip clean, but is less discoverable and adds more UI code.

### Utility rail card

A larger colour card in the utility rail. More room, but duplicates existing
preset controls and is less visible on mobile.

## Decisions

- The Rust `MasterView` gains a `preset_color` value with `id` and `value`;
  the UI maps it to `master.presetColor` and `master.presetColorId`.
- The write reuses the existing generic `set_control` command with the path
  from the snapshot. The UI validates and normalises the value to six hex
  digits, strips an optional `#`, and writes lowercase.
- The colour is committed immediately. The existing save path persists it.
- Undo/redo uses a new `preset-color` `DeviceOperation`; the operation stores
  the path plus before/after hex values.
- The swatch is a native `<input type="color">` laid over a circular LED
  preview. It is focusable, labelled, and shows the current hex in its
  accessible name.
- If `preset_color` is absent, the Master strip renders no colour group.
- The simulator exposes `root\app\output\pst\color` as `00AA00` so the demo
  shows the control.

## What is left to the builder

- Exact component name, CSS class names, and test placement.
- Swatch size and glow treatment, following the existing Master strip style.
- Whether to extract a tiny colour-normalisation helper for reuse in tests.
