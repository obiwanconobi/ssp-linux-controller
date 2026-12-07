# Amp and Cab Dual Block Layout — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the stacked `Dual Amp` / `Stereo IR` inspector sections with side-by-side lane cards, compact searchable model pickers, and a shared stereo/shared-control strip.

**Architecture:** A pure layout helper classifies a block's controls into lane A, lane B, pan A, pan B, and cab-shared controls. A dedicated `DualBlockEditor` renders those lanes and the shared strip. The generic `Inspector` keeps its existing path for every other block family.

**Tech Stack:** React 19, TypeScript, Zustand, Radix DropdownMenu, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-07-amp-cab-dual-layout-design.md`

## Global Constraints

- Scope is `amp` and `cab` blocks in the Board inspector only. Do not change the Amp room.
- Pan A and pan B are per-lane controls; render them together in the shared stereo strip.
- Cab shared control is `lvl` only. IR selection, balance, blend, low cut, and high cut are per lane.
- Preserve MIDI control-link badges/menus on lane controls.
- No new npm dependency.
- Run commands from `apps/desktop/ui`.

## Review Focus

- Hardware firmware puts `pan1`/`pan2` inside `nam2`: lane A's pan must still appear in the shared strip, not disappear or remain a lane knob.
- Hardware firmware repeats cab cuts/blend in `ir2`: each IR must keep its own copies; only level is shared.
- A blocked or empty model list must leave the picker usable and show the current value.
- Narrow inspector widths must not produce a two-screen stack of lane cards.
- Lane B off must dim/bypass only lane B; lane A and shared controls stay usable.

---

### Task 1: Control layout helper

**Files:**
- Create: `src/lib/dualBlockLayout.ts`
- Test: `src/lib/dualBlockLayout.test.ts`

**Interfaces:**
- Consumes: `Block`, `Control` from `src/types.ts`.
- Produces:
  - `interface DualLaneLayout`
  - `interface DualBlockLayout`
  - `dualBlockLayout(block: Block): DualBlockLayout | null`
  - `formatPan(value: number): string`

- [ ] **Step 1: Write the failing tests**

Cover the demo amp/cab, a hardware-shaped amp with `pan1`/`pan2` in lane B, a hardware-shaped cab with repeated cuts/blend and `balance1`/`balance2`, and a block without a second lane.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/lib/dualBlockLayout.test.ts`
Expected: FAIL because `dualBlockLayout` does not exist.

- [ ] **Step 3: Implement the helper**

Implement canonical name matching (strip non-alphanumerics and lowercase), remove model/type/pan controls, assign `balance1` to A and `balance2` to B, keep blend/cuts with each lane, deduplicate only the cab level, and keep unknown controls in their source lane. Return `null` for non-amp/cab blocks.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run src/lib/dualBlockLayout.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/dualBlockLayout.ts src/lib/dualBlockLayout.test.ts
git commit -m "feat: classify amp and cab dual-lane controls"
```

### Task 2: Extract reusable control fields

**Files:**
- Create: `src/components/kit/ControlField.tsx`
- Modify: `src/components/kit/Inspector.tsx`
- Test: existing suite

**Interfaces:**
- Produces: `Continuous` and `ControlField` components with the current props (control, pending, onChange, size, linkable).
- Consumes: `Knob`, `ControlLinkBadge`, `ControlLinkMenu`, `isLinkableControl`.

- [ ] **Step 1: Move `Continuous` and `ControlField` from `Inspector.tsx` into `ControlField.tsx`**

Keep the rendered markup and class names identical. Export both components.

- [ ] **Step 2: Update `Inspector.tsx` imports and remove the local definitions**

- [ ] **Step 3: Run the existing tests**

Run: `pnpm vitest run`
Expected: PASS; no snapshot or markup changes for other blocks.

- [ ] **Step 4: Commit**

```bash
git add src/components/kit/ControlField.tsx src/components/kit/Inspector.tsx
git commit -m "refactor: share inspector control fields"
```

### Task 3: Compact model picker

**Files:**
- Create: `src/components/kit/dual/ModelPicker.tsx`
- Test: `src/components/kit/dual/ModelPicker.test.tsx`

**Interfaces:**
- Consumes: `Control` not required; props are:
  ```ts
  {
    family: 'amp' | 'cab';
    lane: 'A' | 'B';
    label: string;        // "Model" or "IR"
    value: string;
    options: string[];
    tag?: string;         // "NAM" / "P-NAM" / "IR"
    pending?: boolean;
    onChange: (value: string) => void;
  }
  ```
- Produces: `ModelPicker`, `filterModelOptions(options: string[], query: string): string[]`.

- [ ] **Step 1: Write failing tests for the filter and SSR trigger**

Assert case-insensitive substring filtering, empty query returning all options, and the trigger rendering the current value plus `aria-label` containing the lane.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/components/kit/dual/ModelPicker.test.tsx`
Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the picker**

Use `@radix-ui/react-dropdown-menu` with a portal, a compact trigger, a search input, a filtered list, a check mark on the current option, and a "N loaded" footer. Show the inferred maker mark for amp captures with `ampSkinFor`. Disable the trigger while pending.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run src/components/kit/dual/ModelPicker.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/kit/dual/ModelPicker.tsx src/components/kit/dual/ModelPicker.test.tsx
git commit -m "feat: add compact searchable model picker"
```

### Task 4: Lane card, stereo strip, and dual editor

**Files:**
- Create: `src/components/kit/dual/LaneCard.tsx`
- Create: `src/components/kit/dual/StereoStrip.tsx`
- Create: `src/components/kit/dual/DualBlockEditor.tsx`
- Test: `src/components/kit/dual/DualBlockEditor.test.tsx`

**Interfaces:**
- `DualBlockEditor` props:
  ```ts
  {
    block: Block;
    pending: Set<string>;
    linkable: boolean;
    onControl: (id: string, value: number | string | boolean) => void;
    onModel: (model: string) => void;
    onLaneModel: (model: string) => void;
    onLaneEnabled: (enabled: boolean) => void;
    onOpenAmpRoom?: () => void;
  }
  ```
- `LaneCard` props: `lane: DualLaneLayout`, `family`, `pending`, `linkable`, plus change callbacks.
- `StereoStrip` props: `family`, `panA?`, `panB?`, `shared`, `pending`, `onControl`.

- [ ] **Step 1: Write failing SSR tests**

Assert the amp editor renders two `.lane-card` elements, both model names, the stereo strip, and no `DUAL AMP` group label. Assert the cab editor renders "Shared", "affects both IRs", IR A/IR B, shared Level, Blend/Low cut/High cut on both lanes, and two pan rows. Assert a disabled lane B gets `lane-card--off`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/components/kit/dual/DualBlockEditor.test.tsx`
Expected: FAIL because the components do not exist.

- [ ] **Step 3: Implement the components**

`DualBlockEditor` uses `useMediaQuery('(max-width: 760px)')`; wide layouts render both lane cards, narrow layouts render A/B tabs and one lane. The lane B On/Off switch calls `onLaneEnabled`; there is no separate mode switch. `LaneCard` uses `ModelPicker`, a compact NAM/P-NAM segmented switch, and `ControlField` for lane controls. `StereoStrip` renders the shared cab level and A/B pan range inputs with `formatPan`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run src/components/kit/dual/DualBlockEditor.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/kit/dual src/components/kit/dual/DualBlockEditor.test.tsx
git commit -m "feat: add dual lane block editor"
```

### Task 5: Wire into Inspector, demo cab, and styles

**Files:**
- Modify: `src/components/kit/Inspector.tsx`
- Modify: `src/data/demoDevice.ts`
- Modify: `src/styles/app.css`
- Maybe modify: `src/components/kit/Inspector.tsx` header count copy

**Interfaces:**
- Consumes: `DualBlockEditor`, `dualBlockLayout`.
- Produces: no new public API.

- [ ] **Step 1: Add the demo cab `secondLane`**

Point it at `CAB_SECOND`, model `TJ3 57`, `modelControlId: 'cab.ir2.model'`, and `enabled: false`.

- [ ] **Step 2: Render `DualBlockEditor` for amp/cab**

Skip the top selectors, the generic control grid, and the lane group (`block.secondLane.id`) for those families. Keep other groups and the footer. Move the "Open amp room" affordance into the dual editor header.

- [ ] **Step 3: Add the styles**

Add `.dual-block`, `.dual-block__lanes`, `.lane-card`, `.model-picker`, `.stereo-strip`, and narrow-screen rules. Keep studio and cream themes working. Ensure the lane grid is two columns above 760 px and one column below.

- [ ] **Step 4: Run the full unit suite and typecheck**

Run: `pnpm vitest run`
Expected: PASS.

Run: `pnpm lint`
Expected: PASS.

- [ ] **Step 5: Verify in the browser demo**

Start `pnpm dev`, click the Amp and Cab pedals, confirm:
- two lane cards side by side at 1440 px;
- compact model pickers open, search, and select;
- cab shared strip shows Level/Mix once;
- pan rows show A/B;
- at 700 px the A/B switcher appears and the shared strip stays visible.

- [ ] **Step 6: Commit**

```bash
git add src/components/kit/Inspector.tsx src/data/demoDevice.ts src/styles/app.css
git commit -m "feat: use dual lane layout for amp and cab blocks"
```

### Task 6: Final verification

- [ ] **Step 1: Run the full UI test suite**

Run: `pnpm vitest run`
Expected: PASS.

- [ ] **Step 2: Run the typecheck**

Run: `pnpm lint`
Expected: PASS.

- [ ] **Step 3: Run the production build**

Run: `pnpm build`
Expected: PASS.

- [ ] **Step 4: Review the diff**

Run: `git diff --stat` and `git status --short`
Confirm only the intended files changed. Do not stage `amp-images/` or `docs/amp-designs.png`.

- [ ] **Step 5: Commit any remaining verification-only changes**

If no code remains, no commit is needed.
