# TONE3000, Global EQ, docs, and release polish — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Ship the approved TONE3000, Global EQ, README, and release-flow changes.

**Architecture:** Existing Tauri commands and the `stomp-tone3000` crate keep
ownership of TONE3000 auth and files; React views call them through
`tauriClient`. Global EQ presets reuse the block-preset JSON storage already
implemented in Rust. README and workflow changes stay in `.github/` and `docs/`.

**Tech Stack:** Rust/Tauri, React/TypeScript, Vitest, GitHub Actions, gh CLI.

**Spec:** `docs/superpowers/specs/2026-12-06-tone3000-docs-and-eq-design.md`

## Global Constraints

- Never write to the pedal during screenshot capture.
- No TONE3000 secret key or refreshed access token is written to disk.
- Downloads move only within TONE3000's own folder structure.
- All new user-facing copy stays concise and plain-language.

## Review Focus

- A stale refresh token should land on Connect, not a dead Disconnect button.
- Changing the downloads folder must not orphan existing downloads.
- Deleting one download must not remove unrelated files.
- Applying an EQ preset must not touch bypass or per-preset state.
- Release notes must name the correct asset for each platform.

---

### Task 1: TONE3000 session recovery and reconnect

**Files:** `apps/desktop/src-tauri/src/tone3000.rs`,
`apps/desktop/src-tauri/src/commands.rs`, `apps/desktop/src-tauri/src/lib.rs`,
`apps/desktop/ui/src/ipc/client.ts`,
`apps/desktop/ui/src/features/tone3000/Tone3000View.tsx`,
`apps/desktop/ui/src/features/tone3000/Tone3000View.live.test.tsx`

**Interfaces:**
- Produces `Tone3000Service::reconnect() -> Tone3000Status`
- Produces `tauriClient.tone3000Reconnect(): Promise<Tone3000Status>`

- [x] Add Rust tests for invalid-grant clearing and resume status.
- [x] Implement `reconnect`, invalid-grant session clearing, and the command.
- [x] Add account caching, resume refresh, and a Reconnect button in React.
- [x] Run Vitest and Rust tests.

### Task 2: Configurable TONE3000 downloads folder

**Files:** `crates/stomp-tone3000/src/store.rs`,
`apps/desktop/src-tauri/src/tone3000.rs`,
`apps/desktop/src-tauri/src/commands.rs`, `apps/desktop/src-tauri/src/lib.rs`,
`apps/desktop/ui/src/ipc/client.ts`,
`apps/desktop/ui/src/features/tone3000/Tone3000View.tsx`,
`apps/desktop/ui/src/features/settings/SettingsView.tsx`

**Interfaces:**
- Produces `store::move_downloads(from: &Path, to: &Path) -> Result<usize>`
- Produces commands `tone3000_download_settings()` and
  `tone3000_set_downloads_dir(directory: String)`
- Produces `Tone3000DownloadSettings { downloadsDir, defaultDownloadsDir }`

- [x] Add a store test that moves files and sidecars.
- [x] Persist the folder setting, move existing downloads, and wire commands.
- [x] Add Change/Open controls to the TONE3000 downloads card.
- [x] Add Settings → TONE3000 with account and folder controls.
- [x] Run targeted tests.

### Task 3: My T3K tones and per-download delete

**Files:** `apps/desktop/ui/src/features/tone3000/Tone3000View.tsx`,
`apps/desktop/ui/src/features/tone3000/Tone3000View.test.tsx`,
`apps/desktop/ui/src/features/tone3000/Tone3000View.live.test.tsx`

**Interfaces:**
- Consumes existing `tone3000List('created')` and
  `tone3000DeleteDownload(id)`.

- [x] Add tests for the created list and row deletion.
- [x] Add the fourth tab, empty/loading states, and inline delete confirmation.
- [x] Run Vitest.

### Task 4: Global EQ preset saving

**Files:** `apps/desktop/ui/src/lib/eqPresets.ts`,
`apps/desktop/ui/src/lib/eqPresets.test.ts`,
`apps/desktop/ui/src/components/kit/EqPresetsMenu.tsx`,
`apps/desktop/ui/src/features/eq/EqView.tsx`,
`apps/desktop/ui/src/stores/useAppStore.ts`, `apps/desktop/ui/src/types.ts`

**Interfaces:**
- Produces `captureEqPreset(bands, name): BlockPreset`
- Produces `prepareEqPreset(bands, preset): { bands, changes }`
- Produces store action `applyEqPreset(preset: BlockPreset): void`
- Adds DeviceOperation kind `eq-preset`

- [x] Write capture/apply tests.
- [x] Implement capture/prepare and the store action.
- [x] Add the Presets menu with save, recall, manage, delete, and open folder.
- [x] Run Vitest.

### Task 5: README, release notes, and docs

**Files:** `README.md`, `docs/SCREENSHOTS.md`, `docs/TONE3000_INTEGRATION.md`,
`.github/workflows/build.yml`, `.github/release-download-guide.md`

- [x] Rewrite Android install and screenshot intros.
- [x] Add TONE3000 feature bullet, safety wording, and remove the top legacy line.
- [x] Add the release download guide to both release jobs.
- [x] Update integration status and screenshot captions.

### Task 6: Rebuild, verify, and recapture screenshots

- [x] Run `cargo fmt`, `cargo test --workspace`, `pnpm lint`, `pnpm test`, `pnpm build`.
- [x] Build the Tauri app with the current UI.
- [x] Launch against `192.168.1.97:8080` and capture Board, Amp room, Global EQ,
  Library, Settings, Appearance, Stage, Tuner, TONE3000, and Cream theme.
- [x] Inspect every capture, then replace `docs/screenshots/*.png`.
- [x] Re-run the UI smoke and report results.
