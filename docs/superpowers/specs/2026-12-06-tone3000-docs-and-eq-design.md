# TONE3000, Global EQ, docs, and release polish — design

Date: 2026-12-06
Status: approved

## Intent

Finish the user-facing rough edges around the TONE3000 tab, Global EQ presets,
and the GitHub documentation/release flow without changing the device write
protocol.

## Decisions

- TONE3000 session state self-heals: an expired refresh token clears the stored
  session and returns the user to the Connect panel; a retryable failure leaves
  the session intact and exposes a Reconnect action. The account name is cached
  locally so the session card never falls back to "TONE3000 account" while a
  reconnect is in flight.
- The TONE3000 downloads folder is an app setting stored in the app config
  directory. Changing it moves existing TONE3000 downloads (models, sidecars, and
  paths) to the new folder before the setting is committed. Android keeps the
  app-managed folder because SAF content URIs are not ordinary filesystem paths.
- "My T3K tones" is a fourth bounded list tab inside the TONE3000 view, backed by
  the existing `created` endpoint. Demo mode filters the demo catalog to the
  signed-in demo creator.
- Per-download deletion reuses the existing Rust delete command, with inline
  confirmation in the row.
- Global EQ presets reuse the block-preset file store under the block key
  `global_eq`. A preset captures type, frequency, gain, and Q for all four bands.
  Bypass state is intentionally excluded, matching block presets.
- Release notes receive a generated "Which file do I need?" section ahead of
  GitHub's changelog. README screenshots are recaptured from the desktop app
  connected to the live pedal at 192.168.1.97:8080 (firmware 2.5.3).

## Non-goals

- No TONE3000 upload path.
- No catalog mirroring or bulk downloads.
- No Android SAF-backed custom folder picker.
- No hardware writes during screenshot capture.

## Verification

- Rust unit tests cover download-folder moves and session recovery paths.
- Vitest covers EQ preset capture/apply, the new TONE3000 tab, reconnect action,
  and download deletion.
- `cargo fmt`, targeted `cargo test`, `pnpm lint`, `pnpm test`, and `pnpm build`
  must pass before screenshots are captured.
- Screenshots are inspected for correct view, no toasts, and 1440×900 output.
