# Activity log and preset import design

## Intent

Three support-facing gaps:

1. The diagnostic report copied from the app should include the session activity
   log, so a report sent to support carries the recent device, upload, and
   import history.
2. Activity entries clip their detail to one line. Long error messages must be
   readable in full.
3. Preset bundles published by SONULAB for the StompStation PRO fail to import.

## Root cause of the import failure

The free BT preset bundles declare `"version": "1.5.12"` in `bdinfo.json`.
That value is the official app version, not a bundle-format generation. The
bundle crate requires a `2.x` major version and rejects the archive before any
other validation:

```text
bundle manifest is invalid: unsupported bundle version "1.5.12"; this build imports 2.x bundles
```

All 24 bundles in the local `BT_StompStation PRO` set pass every other check
(manifest shape, archive paths, preset scope, NAM model, IR WAV) once only the
version gate is relaxed.

## Goals

- `Copy report` includes every retained activity entry: time, tone, title, and
  the complete detail text.
- Activity entries with a detail can expand and collapse in place. Expanded
  detail preserves line breaks and wraps instead of clipping.
- A preset bundle exported by the official app with a `1.x` version imports.
- Regression tests cover the version gate, report content, and expansion
  behavior.
- Documentation reflects the accepted version range.

## Non-goals

- No change to the USB/TCP upload protocol or the device-side import sequence.
- No persistence of the activity log across app restarts.
- No telemetry or automatic report upload.
- No hardware run is required for this change; bundle validation and the
  simulator cover the import path.

## Approaches considered

### Activity expansion

- **Per-screen markup**: add expansion state to each of the four lists. Repeats
  behavior and styling, and risks drift.
- **Shared `ActivityList` component** (chosen): one component owns the toggle,
  chevron, accessibility attributes, and layout. Every screen gets the same
  behavior, including the full drawer and the compact utility rail.

### Report assembly

- **Build the report in Rust and pass the log over IPC**: keeps report
  generation in one place, but adds a new command parameter and duplicates the
  activity type across the boundary.
- **Append in the store action** (chosen): all Copy report entry points already
  call `copyDiagnostics`, the activity state is already there, and the same
  path works in the Tauri shell and the browser demo.

### Bundle version gate

- **Remove the version check entirely**: maximally permissive, but gives up a
  cheap guard against a genuinely unknown future format.
- **Accept `1.x` and `2.x`** (chosen): both are known official app generations
  with the same archive shape. The structural checks remain the real safety
  boundary.

## Decisions

- The report activity section is headed `activity log (newest first):` and each
  entry reads `- <time> [<tone>] <title> — <detail>`; entries without a detail
  omit the dash. Multi-line details keep their line breaks.
- Entries without a detail are not expandable and show no chevron.
- The toggle is a real button, uses `aria-expanded`, and has a visible focus
  ring. Collapsed detail is one line with ellipsis; expanded detail uses
  `white-space: pre-wrap` and `overflow-wrap: anywhere`.
- The bundle manifest version must parse to a numeric major of 1 or 2. The
  error message names the accepted range.
- `docs/DEVICE_SAFETY.md` and `docs/DEVELOPMENT.md` describe the accepted
  version range.

## What is left to the builder

- Exact CSS class names and the shared component's file location, following the
  existing `components/kit` conventions.
- Whether the utility rail uses the same component unchanged or a compact prop;
  behavior must remain expandable.
- Test placement and wording.
