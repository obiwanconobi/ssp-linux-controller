# Deferred performance follow-ups — design

Date: 2026-12-13
Status: approved
Scope: desktop Rust core, Tauri command layer, and React UI.

## Intent

Finish the four work items that `docs/PERFORMANCE-REPORT.md` §10 explicitly
left deferred, without changing protocol bytes, user-visible behaviour, or
save/undo/conflict semantics:

1. slow-write (>250 ms) conflict ordering;
2. upload file preparation and the one-entry prepared cache on the actor
   thread;
3. preset-bundle import copies;
4. remaining Knob/PresetRail memoisation and RAF-batched EQ writes.

## Goals

- A pending master or EQ conflict survives a refresh that lands more than
  250 ms after the write was issued.
- Large upload reads, structural validation, gzip, and chunk encoding run off
  the device actor thread; preflight-to-begin reuses one prepared upload.
- Preset-bundle import stops cloning every dependency and stops keeping the
  source archive alive while dependencies are uploaded.
- Untouched knobs and preset rows skip re-renders; an EQ drag issues at most
  one update per animation frame and always commits the final value.
- Existing Rust, Vitest, UI smoke, axe, keyboard, visual, and simulator suites
  stay green.

## Non-goals

- No protocol or wire-byte changes.
- No new upload targets, formats, or user-facing controls.
- No rewrite of the actor, store, or bundle format.
- No full per-entry streaming zip parser; that is a larger separate design.
- No changes to save, undo/redo, dirty, or conflict-resolution semantics.

## 1. Slow-write conflict ordering

Today `refreshDevice` writes existing master/EQ conflicts into the mapped
device slices, then calls `overlayPendingMasterEq`. The overlay compares the
mapped “device” value (already the local conflict value) with the pending local
value, sees equality, and deletes the conflict.

Fix: pass the raw mapped values to `overlayPendingMasterEq`, then apply the
conflicts the overlay retained (local value wins on screen). Add a regression
test that creates a conflict with a pending write older than 250 ms, refreshes
with the device still on the old value, and asserts the conflict and local
value both survive.

## 2. Upload preparation off the actor thread

The Tauri `preflight_upload` and `begin_upload` commands will:

- read the file with `tauri::async_runtime::spawn_blocking`;
- run structural preflight/prepare off the actor;
- keep a one-entry `PreparedUploadCache` in `AppState`, keyed by
  `(path, mtime, len)` with a 60 s TTL, cleared on connect/disconnect.

Preflight returns the same `Preflight` shape and, on success, stores the
prepared upload and the `slot_size` used. Begin reuses the entry and sends
`ActorCommand::BeginPreparedUpload`; the actor re-checks the target list,
allowed capture path/type, slot bounds, and capture name before performing the
same ACK loop. A cache miss, changed mtime/len, or target/slot-size mismatch
falls back to the existing actor file-path upload, which still validates from
scratch. File deletion after preflight still allows the cached upload.

The prepared path uses a new `Device` method that performs the list/name
checks from prepared metadata (kind, name, source byte length) instead of
re-reading and re-encoding the file. Wire chunks, progress events, cancel
boundaries, and readback verification are unchanged.

## 3. Preset-bundle import copies

`stomp-preset-bundle` gains an owned-reader path so the archive buffer can be
freed after entries are extracted. `Device::import_bundle` consumes the loaded
bundle: dependency bytes move into the resolved plan instead of cloning, and
reused dependencies drop their bytes immediately. `import_preflight` uses the
same owned path. The archive size/entry caps and validation errors are
unchanged.

This removes the duplicate dependency copy and the simultaneous source
archive. It is deliberately not a per-entry streaming parser.

## 4. Memoisation and RAF EQ writes

- `Knob` becomes a memo boundary with a comparator over control content,
  size/pending/stage/label/colour; callback identities are ignored because
  callbacks route by stable control id.
- `PresetRail` extracts a memoised `PresetRow` (name, index, active, starred,
  and stable store actions) so a selection change renders only the old and new
  active rows.
- `EqGraph` is memoised and coalesces pointer/wheel updates through
  `requestAnimationFrame`, keeping the latest value and flushing on pointer
  up, pointer cancel, wheel, unmount, and losing the frame. Curve-path memos
  stay as they are.

Tests pin: Knob/PresetRow skip unchanged re-renders; ten pointer moves in one
frame produce one `onChange`; the final value is committed on pointer up.

## Risks

- Prepared-cache staleness: guarded by path + mtime + length + TTL, target and
  slot-size checks at begin, and a full fallback path.
- Different validation order could change an error message: the actor
  re-checks target/slot/name; structural validation still runs off-thread
  before any actor command.
- Memo comparators can hide a real prop change: tests compare control content
  and row state, not only identity.

## Left to the builder

- Exact cache struct/lock placement and helper names.
- Whether the bundle owned path is a new function or a generic reader.
- RAF helper shape (shared hook vs local refs) and test mocks.
