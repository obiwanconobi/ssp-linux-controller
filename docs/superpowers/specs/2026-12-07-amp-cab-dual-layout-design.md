# Amp and Cab Block Dual Layout — Design

**Date:** 2026-12-07
**Status:** Approved for implementation (option 2)
**Scope:** The Board inspector for the Amp (`amp`) and Cab (`cab`) blocks. The
Amp room and board pedal shells are out of scope for this pass.

## Intent

The Amp and Cab blocks both expose two parallel lanes, but the inspector renders
them through the generic block editor: one full-width model selector followed by
a stacked firmware group (`Dual Amp` / `Stereo IR`). That group is not the same
thing as "lane B". On real firmware the second-lane group also carries controls
that belong to lane A or to both lanes, so the layout teaches the wrong mental
model.

The new layout must make three things obvious at a glance:

1. The block has two parallel lanes, like the signal flow.
2. Each lane has its own model, type, and lane-specific controls.
3. Stereo placement and cab-wide tone controls are shared, not lane B settings.

## Goals

- Show lane A and lane B side by side in the inspector on desktop.
- Move pan/balance context and truly shared controls out of the lane B group.
- Replace the full-width model selector with a compact, searchable picker in
  each lane header.
- Make the single/dual mode explicit with a mode switch.
- Keep the layout usable on narrow screens without stacking two long forms.
- Preserve control-link (MIDI) badges and menus for lane controls.
- Keep the generic inspector for all other block families.

## Non-goals

- Redesigning the Amp room.
- Changing board pedal shells.
- Changing firmware data paths, write ordering, or coalescing.
- Adding new capture-management features.

## Decisions

- **Option 2** from the design discussion: a dedicated dual-block editor, not a
  CSS reflow of the generic groups.
- **Scope:** block inspectors only. Amp room alignment is a later pass.
- **Pan semantics:** pan A and pan B are per-lane values. They are rendered
  together in a shared "Stereo image" strip because they only make sense as a
  pair.
- **Cab split:** level is cab-wide (shared). IR selection, balance, blend,
  low cut, and high cut are per lane. Pan is the stereo pair.

## Current-state findings

- `Inspector.tsx` renders `block.modelOptions` as a full-width row, then
  `block.controls`, then each `ControlGroup` as a stacked `GroupSection`.
- On the hardware fixture (`fixtures/snapshots/hardware-2.4.4.json`):
  - the amp `nam2` group contains `pan1` and `pan2`;
  - the cab `ir2` group contains `ir`, `lo_cut`, `hi_cut`, `blend`,
    `balance1`, `balance2`, `pan1`, and `pan2`.
- The generic editor therefore shows lane A's pan only inside "Dual Amp", and
  repeats cab-wide controls under "Stereo IR". This is the root cause of the
  "settings which affect both" complaint.
- At widths below 1020 px the Amp room stacks two 640 px-tall cabinets. That is
  not in scope here, but it confirms why the shared/stereo model needs to be
  explicit.

## Layout

### Amp

```text
AMP · Match Brave Hi D 3                      [Presets] [On] [⋯]
[ Single | Dual ]                              NAM · 4 loaded

┌ A · NAM ──────────────────────┐  ┌ B · NAM ───────── [On] ┐
│ Match Brave Hi D 3        ▾  │  │ 64 Vibroverb D 2    ▾ │
│ [NAM | P-NAM]                 │  │ [NAM | P-NAM]         │
│ Gain  Bass  Mid  Treble  Lvl  │  │ Gain  Bass  Mid Treble Lvl
└───────────────────────────────┘  └───────────────────────┘

STEREO IMAGE · affects both lanes
A   L ──────●────────── R   -30
B   L ──────────●────── R   +30
```

### Cab

```text
CAB · Stereo IR                               [Presets] [On] [⋯]
[ Single IR | Stereo pair ]                    2 IRs loaded

┌ IR A ─────────────────────────┐  ┌ IR B ───────────── [On] ┐
│ TJ3 58BND310              ▾   │  │ TJ3 57              ▾  │
│ [Blend] [Balance]             │  │ [Blend] [Balance]      │
│ [Low cut] [High cut]          │  │ [Low cut] [High cut]   │
└───────────────────────────────┘  └────────────────────────┘

SHARED · affects both IRs
[Level -3.5 dB]

STEREO IMAGE · affects both IRs
A   L ──────●────────── R   -20
B   L ──────────●────── R   +20
```

### Compact model picker

Each lane header gets a trigger of the form:

```text
[ Match Brave Hi D 3          NAM  ▾ ]
```

- The capture name is ellipsized; the full name is available via `title` and
  focus.
- The trigger opens a searchable popover/portal, grouped as one list with the
  current selection checked and a "N loaded" footer.
- Amp captures show the inferred maker mark from `ampSkinFor`.
- Cab pickers use the "IR" tag.
- Keyboard support: type to search, arrows to move, Enter to choose, Escape to
  close.

### Mode and lane state

- `Single | Dual` (amp) and `Single IR | Stereo pair` (cab) is a segmented
  switch in the dual editor header.
- Lane B has its own On/Off switch. When off, the card dims but stays in place;
  the layout does not reflow.
- The mode switch writes the lane B `onOffId` through the existing
  `setLaneEnabled` action.
- Single mode keeps lane B visible but bypassed. It does not hide the lane.

### Responsive

- Desktop: two lane cards side by side, shared strip below.
- Narrow (`<= 760 px`): an `A | B` segmented switcher with model names; show
  one lane card at a time, keep the shared strip visible.
- The lane switcher is a real tab-like control with `role="tab"` /
  `aria-selected` and keyboard behavior via buttons.

## Control classification

Create `lib/dualBlockLayout.ts`. It takes a `Block` and returns:

```ts
interface DualLaneLayout {
  role: 'A' | 'B';
  title: string;              // "Amp A" / "IR B"
  model: string;
  modelOptions: string[];
  controls: Control[];        // lane-specific knobs/fields, no type/model/pan/shared
  typeControl?: Control;
  enabled: boolean;
  canToggle: boolean;
}

interface DualBlockLayout {
  family: 'amp' | 'cab';
  mode: 'single' | 'dual';
  laneA: DualLaneLayout;
  laneB?: DualLaneLayout;
  panA?: Control;
  panB?: Control;
  shared: Control[];
}
```

Rules:

- Match control names canonically (`lo_cut` and `locut` are the same key).
- Remove model controls (`model`, `pmodel`, `ir`, or the lane's
  `modelControlId`) from lane knobs.
- Remove `type` from lane knobs; expose it as `typeControl`.
- Amp pans: find `pan1`/`pan` for A, then `pan2`/`pan3`/`pan` for B. Search lane
  A controls first, then lane B controls; never assign the same control twice.
- Cab pans: same rule, including `pan1` and `pan2` inside the `ir2` group.
- Cab balances: `balance1` belongs to lane A, `balance2` to lane B. A generic
  `balance` belongs to the lane that owns it.
- Cab shared: `lvl` only. Blend and the cuts stay with the lane whose group owns
  them; the `ir2` group repeats the names for lane B but uses distinct paths.
  Keep both copies instead of deduplicating by name.
- Unknown controls stay in the lane whose group they came from. This is the
  safety net for firmware variants.
- Amps have no shared control list in this pass (only the pan pair).

## Components

- `components/kit/dual/ModelPicker.tsx` — compact trigger + searchable menu.
- `components/kit/dual/LaneCard.tsx` — lane header, model picker, type switch,
  control grid.
- `components/kit/dual/StereoStrip.tsx` — shared cab controls + A/B pan rows.
- `components/kit/dual/DualBlockEditor.tsx` — mode switch, lane grid, narrow
  tabs, shared strip.
- `components/kit/ControlField.tsx` — extract the existing `Continuous` and
  `ControlField` from `Inspector.tsx` so lane cards keep link badges/menus and
  select/bool/text support.
- `Inspector.tsx` — use `DualBlockEditor` for `amp`/`cab`; keep the generic
  selectors/grid/groups for every other family and for non-lane groups.

## Demo and fixtures

- Add a `secondLane` to the demo cab pointing at `CAB_SECOND` so the stereo IR
  layout is testable in the browser demo without hardware.
- Keep the demo amp's existing `secondLane`.

## Testing

- Unit-test `dualBlockLayout` against:
  - demo amp and cab;
  - a hardware-shaped amp where `pan1`/`pan2` live in the `nam2` group;
  - a hardware-shaped cab with repeated `lo_cut`/`hi_cut`/`blend` and
    `balance1`/`balance2` in the stereo group;
  - a block with no second lane.
- SSR-test `ModelPicker` trigger markup and the search filter.
- SSR-test `DualBlockEditor` for two lanes, shared strip, pan rows, disabled
  lane B, and the single/dual switch.
- Verify with `pnpm test`, `pnpm lint`, and a Playwright screenshot pass at
  1440 px and 700 px in the browser demo.
- No new dependency is required; the picker reuses
  `@radix-ui/react-dropdown-menu`.

## Out of scope

- Amp room lane layout and its 1020 px stacking rule.
- Board pedal shell indicators.
- Any changes to the device write protocol.
