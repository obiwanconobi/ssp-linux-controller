# Vox Theme and Badge Ink Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every signal-chain block number legible in Cream Tolex and add the Vox Burgundy theme.

**Architecture:** A `--badge-ink` theme token decouples the badge from the pedal-local ink override. Vox is a fourth token-only theme; the existing `--texture-grille` token carries the burgundy diamond lattice into the Amp Room cab and a theme-scoped rule dresses cab pedals.

**Tech Stack:** React 19 + TypeScript, CSS custom properties in `apps/desktop/ui/src/styles/`, Vitest, Playwright smokes.

**Spec:** `docs/superpowers/specs/2026-12-10-vox-theme-and-badge-ink-design.md`

## Global Constraints

- Themes stay token-only; no per-theme component branches.
- Do not commit the pre-existing modified `apps/desktop/src-tauri/gen/schemas/acl-manifests.json` or untracked `amp-images/` / `docs/amp-designs.png`.
- Every theme must keep the axe WCAG AA scan green.
- Badge text contrast must be at least 4.5:1 against the badge background.

## Review Focus

- A dark-family pedal in Cream Tolex must show a dark number on the cream badge.
- The badge fix must not change the badge background in any theme.
- The fourth theme card must fit the Settings grid at desktop and narrow widths.
- The Vox cab treatment must not leak into the other themes.
- The Vox theme must pass the same focus, pending, conflict, error, and compact checks as the existing themes.

---

### Task 1: Badge ink token and contrast regression

**Files:**
- Modify: `apps/desktop/ui/src/styles/tokens.css`
- Modify: `apps/desktop/ui/src/styles/kit.css`
- Test: `apps/desktop/ui/scripts/visual-states-smoke.mjs`

**Interfaces:**
- Produces: CSS token `--badge-ink` (an opaque colour resolved at `:root`, safe to inherit under `.pedal`).

- [ ] **Step 1: Add the failing contrast assertion**

In `visual-states-smoke.mjs`, after `await page.waitForFunction(() => Boolean(window.__stompTest));`, read every `.pedal__number`, convert `color` and `backgroundColor` to sRGB, and assert `contrast >= 4.5` with the label `${theme}/number ${text}`.

- [ ] **Step 2: Run it to verify Cream fails**

Run: `pnpm test:states`
Expected: FAIL — cream/number reports a ratio near 1.1 for DRIVE/AMP/CAB/MOD/DELAY/REVERB.

- [ ] **Step 3: Add the token and use it**

In `tokens.css` `:root`, add `--badge-ink: var(--text-2);`. In `kit.css`
`.pedal__number`, replace `color: var(--text-2)` with `color: var(--badge-ink)`.

- [ ] **Step 4: Run the states smoke again**

Run: `pnpm test:states`
Expected: PASS for studio, cream, and british.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/styles/tokens.css apps/desktop/ui/src/styles/kit.css apps/desktop/ui/scripts/visual-states-smoke.mjs docs/superpowers/specs/2026-12-10-vox-theme-and-badge-ink-design.md docs/superpowers/plans/2026-12-10-vox-theme-and-badge-ink.md
git commit -m "fix(ui): keep block numbers legible on every pedal colour"
```

### Task 2: Vox Burgundy theme

**Files:**
- Modify: `apps/desktop/ui/src/types.ts` (`ThemeId`)
- Modify: `apps/desktop/ui/src/theme/themes.ts`
- Modify: `apps/desktop/ui/src/styles/tokens.css`
- Modify: `apps/desktop/ui/src/styles/kit.css`
- Modify: `apps/desktop/ui/src/styles/ampSkins.css`
- Modify: `apps/desktop/ui/src/styles/app.css`
- Modify: `apps/desktop/ui/src/components/app/CommandPalette.tsx`
- Modify: `apps/desktop/ui/scripts/ui-smoke.mjs`
- Modify: `apps/desktop/ui/scripts/a11y-smoke.mjs`
- Modify: `apps/desktop/ui/scripts/visual-states-smoke.mjs`

**Interfaces:**
- Produces: `ThemeId` includes `'vox'`; `THEMES` has a fourth `ThemeDefinition` with `id: 'vox'`.

- [ ] **Step 1: Register the theme**

Add `'vox'` to `ThemeId` and to the `loadAppearance` whitelist. Append:

```ts
{
  id: 'vox',
  name: 'Vox Burgundy',
  description: 'Black tolex, burgundy diamond grille, gold piping.',
  mode: 'dark',
  swatches: ['#141210', '#1c1917', '#c9a45e', '#79c98f', '#f2e9d8'],
  chassis: '#5a2521',
}
```

- [ ] **Step 2: Add the token set**

Append a `[data-theme='vox']` block after `[data-theme='british']` with:

- `--canvas: #141210`, `--surface: #1c1917`, `--raised: #25211e`, `--raised-2: #2d2824`
- `--hairline: #423a33`, `--hairline-soft: #332d28`
- `--text: #f2e9d8`, `--text-2: #d9cdb9`, `--muted: #a99c89`, `--muted-2: #8a7e6e`
- `--accent: #c9a45e`, `--accent-soft: #6b5226`, `--amber: #ddb15f`
- `--led: #79c98f`, `--led-dark: #2f6847`, `--danger: #d56757`, `--danger-soft: #5b2b26`, `--info: #74a9c7`
- `--panel: #efe6d4`, `--panel-ink: #221c17`, `--panel-line: #c8bca6`
- `--tooltip-bg: #0f0d0c`, `--tooltip-ink: #f5ecd9`
- `--drive: #6b2a25`, `--drive-ink: #f3ddd3`
- `--mod: #3d4a3c`, `--mod-ink: #d8e5d0`
- `--delay: #383b50`, `--delay-ink: #d9ddef`
- `--reverb: #4b3a4c`, `--reverb-ink: #e9dfec`
- `--cab: #5a2521`, `--cab-ink: #efe3cb`
- `--utility: #2d2926`, `--utility-ink: #e9dfcc`
- The three shadow tokens from Studio Black.
- `--texture-tolex`: dark weave over `#262220 → #12100e`.
- `--texture-grille`: two 45° gold `rgba(201, 164, 94, 0.42)` line repeats at `1px / 9px`, a soft highlight, and `linear-gradient(160deg, #662b25, #471a17)`.
- `--texture-brushed` and `--texture-panel` warmed to the palette.

- [ ] **Step 3: Dress the cabs**

In `kit.css`, add `[data-theme='vox'] .pedal--cab` with the same two 45° gold line repeats at `1px / 9px` plus `linear-gradient(180deg, #662b25, #4e1f1a 62%, #3c1714)` and `border-color: #2b100e`. In `ampSkins.css`, change the `vox` skin grille to the same lattice and set `--amp-piping: #c9a45e`.

- [ ] **Step 4: Fit the fourth card and fix the theme icon**

Change `.theme-grid` to `grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));`. In `CommandPalette.tsx`, import `themeById` and use `themeById(theme).mode === 'light' ? Moon : Sun`.

- [ ] **Step 5: Update the smoke expectations**

Add `'vox'` to the theme arrays in `a11y-smoke.mjs` and `visual-states-smoke.mjs`. In `ui-smoke.mjs`, expect four theme cards and click through `Vox Burgundy`, asserting `data-theme="vox"`, then reset.

- [ ] **Step 6: Run the checks**

Run: `pnpm lint && pnpm test && pnpm build`
Expected: PASS.

Run: `pnpm test:states && pnpm test:a11y && pnpm test:ui`
Expected: PASS, including the badge contrast check under Vox.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/ui/src/types.ts apps/desktop/ui/src/theme/themes.ts apps/desktop/ui/src/styles/tokens.css apps/desktop/ui/src/styles/kit.css apps/desktop/ui/src/styles/ampSkins.css apps/desktop/ui/src/styles/app.css apps/desktop/ui/src/components/app/CommandPalette.tsx apps/desktop/ui/scripts/ui-smoke.mjs apps/desktop/ui/scripts/a11y-smoke.mjs apps/desktop/ui/scripts/visual-states-smoke.mjs
git commit -m "feat(ui): add the Vox Burgundy theme"
```

### Task 3: Baselines and docs

**Files:**
- Modify: `apps/desktop/ui/scripts/visual-baselines.mjs`
- Create: `apps/desktop/ui/visual-baselines/vox-*.png`
- Modify: `README.md`, `docs/DEVELOPMENT.md`

- [ ] **Step 1: Cover Vox in the visual baselines**

Add `'vox'` to the `themes` array and run `pnpm test:visual:update` (after `pnpm build`). This also refreshes the cream board badge and every Settings baseline for the fourth card.

- [ ] **Step 2: Verify the baselines**

Run: `pnpm test:visual`
Expected: PASS for all four themes and all eight views.

- [ ] **Step 3: Update docs**

Change the theme lists in `README.md` and `docs/DEVELOPMENT.md` from three to four and name Vox Burgundy.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/ui/scripts/visual-baselines.mjs apps/desktop/ui/visual-baselines README.md docs/DEVELOPMENT.md
git commit -m "test(ui): cover the Vox theme in visual baselines"
```
