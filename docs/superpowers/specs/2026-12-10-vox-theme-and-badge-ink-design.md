# Vox Theme and Number Badge Ink Design

**Date:** 2026-12-10
**Status:** Approved in conversation

## Intent

- Fix invisible signal-chain block numbers in the Cream Tolex theme.
- Add a fourth app theme derived from the Vox amplifier reference: black tolex, burgundy diamond grille, gold piping, cream binding.

## Root cause

`.pedal__number` draws `var(--text-2)` on `var(--canvas)`. `.pedal` locally
redefines `--text-2` to the pedal's family ink. In Cream Tolex the dark-body
families (drive, amp, cab, mod, delay, reverb) therefore draw cream ink on the
cream canvas badge. Confirmed computed styles: the DRIVE badge was
`rgb(247, 226, 216)` on `rgb(233, 226, 210)`.

## Design

- Add a `--badge-ink` theme token, defaulting to the theme-level `--text-2`
  (never the pedal-local override). Badge background stays `--canvas`.
- Add a WCAG contrast assertion for every `.pedal__number` in every theme to
  the visual-states smoke.
- Add `vox` as a token-only theme with the existing architecture (no structural
  CSS): near-black tolex surfaces, burgundy `#5a2521` grille family and cab
  chassis, gold `#c9a45e` accent/piping, cream `#efe6d4` panels and text.
- Use `--texture-grille` for a burgundy diamond lattice in the Amp Room cab
  visual; give cab-family pedals the same burgundy diamond treatment under the
  Vox theme.
- Update the Vox amp skin palette to the same burgundy diamond grille and gold
  piping.
- Widen the Settings theme grid to hold four cards and update the theme tests
  and docs that assume three themes.

## Non-goals

- No new structural CSS skin or per-theme component branches.
- No changes to device communication, persistence formats, or audio paths.
