# Launch update notice and Report Bug link — design

**Status:** approved 2026-12-04

## Intent

Let users know when a newer StompStation release is published without making them
open Settings, and give them a one-click path to report a problem in the same
repository.

## Goals

- On launch, compare the installed Tauri app version with the latest published
  GitHub release.
- If the published release is newer, show the standard bottom-right toast once.
- Keep the launch check silent when GitHub is unreachable, rate-limited, or
  returns no comparable release.
- In Settings → About, show a **Report Bug** button next to **View release**
  that opens the repository's GitHub issues page.

## Non-goals

- No in-app installer or auto-download.
- No new notification UI; reuse the existing toast.
- No notification on every Settings visit; the launch check runs once per app
  start.
- No click action on the toast; the About card keeps the navigation button.

## Behavior

- The check runs in the Tauri bootstrap after `bootstrap.version` is known,
  deferred briefly so connection/boot toasts finish first.
- A newer release produces a neutral toast:
  `StompStation v<version> is available — Settings → About`.
- Current, older, unparsable, or failed checks produce nothing.
- **Report Bug** is always visible in the Updates card; **View release** remains
  conditional on a successfully fetched release.
- The browser preview has no installed version, so it skips the launch check.

## Implementation notes

- Reuse `fetchLatestRelease` and `compareVersions` in
  `apps/desktop/ui/src/lib/updates.ts`; add a `findNewerRelease` helper with an
  injectable fetch for tests.
- Generalize the Rust external-link command from release-only to an allowlist of
  this repository's release and issue pages, keeping it from becoming a generic
  URL launcher.
- Open external links with the existing `tauri-plugin-opener` path in the Tauri
  shell; use `window.open` in the browser preview.
