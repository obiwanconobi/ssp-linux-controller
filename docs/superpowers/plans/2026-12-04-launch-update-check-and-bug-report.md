# Launch Update Notice and Report Bug Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notify the user at launch when a newer GitHub release exists, and add a Report Bug button to Settings → About that opens the repository issues page.

**Architecture:** Reuse the existing GitHub release fetch/compare helpers for a silent launch check that calls the standard toast store. Generalize the existing release-only Rust link command into a project-page allowlist covering releases and issues, then wire a second About button through it.

**Tech Stack:** React 19, Zustand, Tauri 2 (Rust), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-04-launch-update-check-and-bug-report-design.md`

## Global Constraints

- Never fetch or notify without an installed app version.
- Launch checks must fail silently (no error toast).
- External URLs must be allowlisted to this repository's releases and issues
  pages only.
- Existing toast style and duration stay unchanged.

## Review Focus

- GitHub offline or rate-limited at launch: no toast, no blocking error.
- Installed build newer than the published release: no toast.
- Report Bug in the browser preview: opens the issues URL without Tauri.
- Report Bug in the Tauri shell: only issue/release URLs are accepted.
- About card without a fetched release: Report Bug still visible.

---

### Task 1: Launch update notice

**Files:**
- Modify: `apps/desktop/ui/src/lib/updates.ts`
- Modify: `apps/desktop/ui/src/lib/updates.test.ts`
- Modify: `apps/desktop/ui/src/App.tsx`

**Interfaces:**
- Produces: `findNewerRelease(appVersion: string, fetchImpl?: typeof fetch): Promise<LatestRelease | null>`
- Consumes: existing `fetchLatestRelease`, `compareVersions`, `parseVersion`, `useAppStore.notify`

- [ ] **Step 1: Write failing tests** for a newer release, equal/older releases, an unparsable installed version, and a failed fetch returning `null`.
- [ ] **Step 2: Run the tests and verify they fail** because `findNewerRelease` is not exported.
- [ ] **Step 3: Implement `findNewerRelease`** in `updates.ts`; return the release only when `compareVersions(latest.version, appVersion) === 1`, and swallow fetch/compare failures.
- [ ] **Step 4: Wire the Tauri bootstrap in `App.tsx`** to call the helper after `setAppVersion`, deferring 1.5 s, and notify `StompStation v<version> is available — Settings → About` with tone `neutral`.
- [ ] **Step 5: Run the updates tests and typecheck.**
- [ ] **Step 6: Commit.**

### Task 2: Report Bug button and project link command

**Files:**
- Modify: `apps/desktop/ui/src/lib/updates.ts`
- Modify: `apps/desktop/ui/src/ipc/client.ts`
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.tsx`
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.test.tsx`
- Modify: `apps/desktop/src-tauri/src/commands.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`

**Interfaces:**
- Produces: `ISSUES_PAGE` constant; `tauriClient.openProjectPage(url: string)`; Rust `project_page_allowed(url: &str) -> bool` and `open_project_page` command.
- Consumes: existing `isTauriRuntime` browser/Tauri split and `tauri-plugin-opener`.

- [ ] **Step 1: Write a failing Rust test** that accepts release and issue URLs and rejects the repository root, other repositories, and non-GitHub URLs.
- [ ] **Step 2: Run the Rust test and verify it fails** because `project_page_allowed` does not exist.
- [ ] **Step 3: Implement the Rust allowlist and rename the command** from `open_release_page` to `open_project_page`; register it in `lib.rs`.
- [ ] **Step 4: Write a failing Settings test** that finds the Report Bug button in About and expects `window.open(ISSUES_PAGE, '_blank', 'noopener,noreferrer')`.
- [ ] **Step 5: Implement the frontend side**: export `ISSUES_PAGE`, rename the client method, update SettingsView's link helper, and add the always-visible Report Bug button beside View release.
- [ ] **Step 6: Run UI tests, Rust tests, typecheck, and build.**
- [ ] **Step 7: Commit.**
