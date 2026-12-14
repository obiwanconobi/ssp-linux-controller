# Deferred performance follow-ups — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the four deferred items from `PERFORMANCE-REPORT.md` §10: slow-write conflict ordering, off-actor upload preparation with a one-entry cache, preset-bundle import copies, and the remaining Knob/PresetRail memoisation plus RAF-batched EQ writes.

**Architecture:** Fix the refresh conflict overlay order; move upload file reads, structural validation, gzip, and chunk encoding into `spawn_blocking` command work with a small prepared-upload cache; make bundle import consume owned archive/dependency bytes; add memo boundaries and an rAF batcher on top of the existing store shape.

**Tech Stack:** Rust 2021, Tauri 2 commands, `stomp-device`/`stomp-upload`/`stomp-preset-bundle`, React 19 + TypeScript, Vitest/jsdom.

**Spec:** `docs/superpowers/specs/2026-12-13-deferred-performance-followups-design.md`

## Global Constraints

- Do not change wire bytes, protocol commands, upload ACK ordering, or cancel boundaries.
- Do not change save, dirty, undo/redo, or conflict-resolution semantics.
- Keep the existing validation errors and `Preflight` shape.
- Do not widen upload targets beyond NAM/PNAM/IR/VXAMP capture lists.
- Existing test matrix must stay green: Rust workspace tests, Vitest, typecheck.
- All new code and tests live on `development`; commit once per task.

## Review Focus

- A pending master or EQ write older than 250 ms must still raise and keep its conflict after a refresh.
- A cached prepared upload must not be reused for a different file (mtime/length), target, kind, or slot size; cache misses must fall back to a fresh read and validation.
- Prepared uploads must still reject a wrong list path, wrong list type, out-of-range slot, oversized capture, or invalid name before any write.
- Bundle import must still behave identically for no-dependency, multi-dependency capacity, duplicate-name, occupied-slot, and malformed archives.
- Memo comparators must react to control value/metadata/options changes and preset active/star changes; rAF batching must commit the final value on pointer up and never call after unmount.

---

### Task 1: Keep slow-write master/EQ conflicts across a refresh

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts` (`refreshDevice` conflict application before `overlayPendingMasterEq`)
- Test: `apps/desktop/ui/src/stores/useAppStore.refresh.test.ts`

**Interfaces:**
- Consumes: existing `overlayPendingMasterEq(master, eq, eqEnabled, conflicts)`.
- Produces: no new public API; refresh retains conflicts and applies their local values after the overlay.

- [ ] **Step 1: Write the failing test**

Add to `useAppStore.refresh.test.ts`:

```ts
it('keeps a master conflict after a refresh older than the 250 ms write window', async () => {
  await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));
  useAppStore.getState().setMaster('volume', 66);
  await new Promise((resolve) => setTimeout(resolve, 280));

  const event = structuredClone(fixture.snapshot);
  event.revision = useAppStore.getState().save.revision + 1;
  event.preset.current = useAppStore.getState().preset.current;
  event.master.volume = { ...event.master.volume!, value: 55 };
  useAppStore.getState().applyDeviceSnapshot(event);
  expect(
    useAppStore.getState().conflicts.find((item) => item.id === 'master.volume'),
  ).toMatchObject({ localValue: 66, deviceValue: 55 });

  client.getSnapshot.mockResolvedValueOnce(event);
  await useAppStore.getState().refreshDevice();

  const state = useAppStore.getState();
  expect(
    state.conflicts.find((item) => item.id === 'master.volume'),
  ).toMatchObject({ localValue: 66, deviceValue: 55 });
  expect(state.master.volume).toBe(66);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.refresh.test.ts`
Expected: FAIL — the conflict is gone after `refreshDevice` and the master value reverts to 55.

- [ ] **Step 3: Implement**

In `refreshDevice`, leave the block control/model conflict overlay alone, but remove the master/EQ branches from the loop that runs **before** `overlayPendingMasterEq`. Call `overlayPendingMasterEq` with the raw mapped `master`/`eq`/`eqEnabled`. After it returns, iterate `pendingOverlay.conflicts.values()` and write each retained master/EQ conflict's `localValue` into the mapped slices (same mapping the removed loop used), then store the same conflict list.

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/stores/useAppStore.refresh.test.ts src/stores/useAppStore.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts \
  apps/desktop/ui/src/stores/useAppStore.refresh.test.ts
git commit -m "fix: keep slow-write master and EQ conflicts across refresh"
```

---

### Task 2: Owned bundle reads in `stomp-preset-bundle`

**Files:**
- Modify: `crates/stomp-preset-bundle/src/lib.rs`
- Test: `crates/stomp-preset-bundle/src/lib.rs` (existing `tests` module)

**Interfaces:**
- Produces: `pub fn read_bundle_owned(bytes: Vec<u8>) -> Result<LoadedBundle, BundleError>`.
- Preserves: `pub fn read_bundle(bytes: &[u8]) -> Result<LoadedBundle, BundleError>` for existing callers/tests.
- Internal: `fn read_bundle_from<R: Read + Seek>(source: R) -> Result<LoadedBundle, BundleError>`.

- [ ] **Step 1: Write the failing test**

In the existing `tests` module:

```rust
#[test]
fn owned_bundle_read_matches_the_borrowed_reader() {
    let archive = bundle_bytes();
    let borrowed = read_bundle(&archive).unwrap();
    let owned = read_bundle_owned(archive).unwrap();
    assert_eq!(owned.manifest, borrowed.manifest);
    assert_eq!(owned.preset_bytes, borrowed.preset_bytes);
    assert_eq!(owned.dependencies.len(), borrowed.dependencies.len());
    for (left, right) in owned.dependencies.iter().zip(&borrowed.dependencies) {
        assert_eq!(left.bytes, right.bytes);
        assert_eq!(left.manifest, right.manifest);
    }
}
```

Use the existing bundle-fixture helper in that module; if it is named differently, reuse the helper the other tests already call.

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p stomp-preset-bundle owned_bundle_read_matches_the_borrowed_reader`
Expected: FAIL — `read_bundle_owned` does not exist.

- [ ] **Step 3: Implement**

Split the current body into `read_bundle_from<R: Read + Seek>(source: R)`; keep the `MAX_ARCHIVE_BYTES` checks in both public functions before constructing the cursor. `read_bundle(&[u8])` passes `Cursor::new(bytes)`; `read_bundle_owned(Vec<u8>)` checks `bytes.len()` then passes `Cursor::new(bytes)` so the archive buffer is freed when `read_bundle_from` returns.

- [ ] **Step 4: Run the crate tests**

Run: `cargo test -p stomp-preset-bundle`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-preset-bundle/src/lib.rs
git commit -m "perf: add an owned preset-bundle reader"
```

---

### Task 3: Consume bundle and dependency bytes during import

**Files:**
- Modify: `crates/stomp-device/src/device.rs` (`import_preflight`, `import_bundle`, existing import tests)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (`PreflightPresetImport`, `ImportPresetBundle` handlers)
- Test: `crates/stomp-device/src/device.rs` (existing import tests)

**Interfaces:**
- Changes: `pub fn import_preflight(&mut self, bundle_bytes: Vec<u8>, target_slot: Option<usize>) -> Result<ImportPreflight, ProtocolError>`.
- Changes: `pub fn import_bundle(&mut self, bundle_bytes: Vec<u8>, options: ImportOptions) -> Result<ImportReport, ProtocolError>`.
- Consumes: `read_bundle_owned(Vec<u8>)`.
- Produces: no new public structs.

- [ ] **Step 1: Write the failing test**

Update `import_preset_bundle_uploads_the_pst_and_reads_it_back` so the archive is moved into both calls, and add an owned preflight assertion:

```rust
#[test]
fn import_preset_bundle_uploads_the_pst_and_reads_it_back() {
    let (archive, payload) = simple_bundle();
    // ... existing device/list setup ...
    let preflight = device.import_preflight(archive.clone(), None).unwrap();
    assert!(!preflight.blocked, "{preflight:?}");
    assert_eq!(preflight.preset_name, "Imported Patch");
    assert_eq!(preflight.target_slot, Some(2));
    let report = device
        .import_bundle(
            archive,
            ImportOptions {
                target_slot: 2,
                overwrite_preset: false,
                overwrite_dependencies: false,
            },
        )
        .unwrap();
    assert_eq!(report.preset_name, "Imported Patch");
    assert_eq!(report.target_slot, 2);
}
```

Keep the rest of the existing assertions and fixture steps.

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p stomp-device import_preset_bundle_uploads_the_pst_and_reads_it_back`
Expected: FAIL — the methods expect `&[u8]`.

- [ ] **Step 3: Implement**

Change both public signatures to take `Vec<u8>`, call `read_bundle_owned(bundle_bytes)`, and update every test call from `&archive` to `archive.clone()` (or move it where the test no longer needs it). In `import_bundle`, destructure `LoadedBundle { manifest, preset_bytes, dependencies, summary }`; iterate `for dependency in dependencies` by value; compute `same` against `dependency.bytes`, then move `dependency.bytes` into `Resolved` only when `!reuse`, otherwise insert `Vec::new()`. Keep `plan.bytes` as the source length. Update the two actor handlers to read the file with `std::fs::read` and pass the `Vec<u8>` through.

- [ ] **Step 4: Run the import and actor tests**

Run: `cargo test -p stomp-device import`
Run: `cargo test -p stompstation-desktop`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs apps/desktop/src-tauri/src/actor.rs
git commit -m "perf: consume preset bundles and move dependency bytes"
```

---

### Task 4: Prepared-upload primitives in `stomp-device`

**Files:**
- Modify: `crates/stomp-device/src/device.rs`
- Test: `crates/stomp-device/src/device.rs` (upload tests)

**Interfaces:**
- Produces: `pub fn upload_target(&self, kind: UploadKind, target: &str) -> Result<(Vec<String>, usize), ProtocolError>` — list names and slot size after the existing capture-list path/type checks.
- Produces: `pub fn upload_prepared_with_progress<F>(&mut self, prepared: PreparedUpload, target: &str, slot: Option<usize>, on_progress: F) -> Result<Option<UploadResult>, ProtocolError> where F: FnMut(&UploadProgress) -> bool`.
- Preserves: `preflight_upload`, `upload_with_progress`, `upload_named_with_progress` signatures and wire output.
- Internal: `fn verify_upload_published(&mut self, target: &str, result: &Option<UploadResult>) -> Result<(), ProtocolError>` shared by both upload paths.

- [ ] **Step 1: Write the failing tests**

```rust
#[test]
fn prepared_upload_writes_the_same_chunks_as_the_file_path_upload() {
    let prepared = prepare_upload(UploadKind::Nam, RAW, "Progress Test", Some(65536)).unwrap();
    let mut steps = dwrite_steps(&prepared);
    steps.push(read_step());

    let (mut file_device, file_writes) = recording_device(steps.clone());
    file_device.nodes.insert(TARGET, list_node(&["", ""]));
    file_device
        .upload_with_progress(UploadKind::Nam, RAW, "progress.nam", TARGET, Some(0), |_| true)
        .unwrap();

    let (mut prepared_device, prepared_writes) = recording_device(steps);
    prepared_device.nodes.insert(TARGET, list_node(&["", ""]));
    prepared_device
        .upload_prepared_with_progress(prepared, TARGET, Some(0), |_| true)
        .unwrap();

    assert_eq!(write_texts(&prepared_writes), write_texts(&file_writes));
}
```

Add a rejection test using the same two-device pattern: target `root\presets` with a NAM list type must fail before any write; slot `Some(99)` on a two-slot list must fail before any write.

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p stomp-device prepared_upload`
Expected: FAIL — `upload_prepared_with_progress` does not exist.

- [ ] **Step 3: Implement**

Extract the target path/type checks and names/slot-size derivation from `preflight_upload` into `upload_target`; make `preflight_upload` call it and then `preflight(...)`. In `upload_prepared_with_progress`, call `upload_target(prepared.kind, target)`, reject `prepared.raw_bytes > slot_size` for non-IR kinds, resolve `slot` (explicit bounds check, otherwise first empty name), run `list_name_error(prepared.name.trim())`, then `perform_upload`. Extract the readback/duplicate-name verification from `upload_named_with_progress` into `verify_upload_published` and call it from both. Increment `self.revision` as the existing path does.

- [ ] **Step 4: Run the upload suites**

Run: `cargo test -p stomp-device upload`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/stomp-device/src/device.rs
git commit -m "perf: add prepared upload primitives to the device"
```

---

### Task 5: Prepared-upload cache and off-actor command preparation

**Files:**
- Create: `apps/desktop/src-tauri/src/upload_cache.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (`mod upload_cache;`)
- Modify: `apps/desktop/src-tauri/src/state.rs` (cache field)
- Modify: `apps/desktop/src-tauri/src/actor.rs` (`UploadTargetInfo`, `BeginPreparedUpload`, dispatch, command classification tests)
- Modify: `apps/desktop/src-tauri/src/commands.rs` (`preflight_upload`, `begin_upload`, connect/disconnect cache clears, `parse_upload_kind` unaffected)
- Test: `upload_cache.rs` unit tests; `commands.rs` prepare-helper test

**Interfaces:**
- Produces: `pub(crate) struct UploadPrepCache` with `new(ttl: Duration)`, `store(key, target, kind, slot_size, prepared)`, `take(&key, target, kind, slot_size) -> Option<PreparedUpload>`, `clear()`.
- Produces: `pub(crate) struct UploadPrepKey { path: PathBuf, len: u64, modified: Option<SystemTime> }`, built by `upload_key(path)`.
- Produces: `ActorCommand::UploadTargetInfo { kind, target, reply: Reply<UploadTarget> }` and `ActorCommand::BeginPreparedUpload { id, prepared, target, slot, reply: Reply<UploadCompletion> }`.
- Produces: `#[derive(Debug, Clone, Serialize)] pub struct UploadTarget { pub names: Vec<String>, pub slot_size: usize }`.
- Removes: `ActorCommand::PreflightUpload` and `ActorCommand::BeginUpload` (and their actor methods `preflight`/`begin_upload` file-path bodies).
- Command helpers: `async fn read_upload_key(path: String) -> IpcResult<UploadPrepKey>`, `async fn read_upload_source(path: String) -> IpcResult<(Vec<u8>, String, UploadPrepKey)>`, and `fn prepare_upload_request(kind, raw, file_name, info: UploadTarget, slot) -> IpcResult<(Preflight, PreparedUpload)>`.

- [ ] **Step 1: Write the failing cache and helper tests**

In `upload_cache.rs`:

```rust
const TEST_RAW: &[u8] = br#"{"version":"0.5.4","architecture":"WaveNet","config":{},"weights":[0.0,0.1],"sample_rate":48000,"metadata":{"name":"Cache Test","gear_type":"amp"}}"#;

fn test_key(path: &str, len: u64, secs: u64) -> UploadPrepKey {
    UploadPrepKey {
        path: PathBuf::from(path),
        len,
        modified: Some(SystemTime::UNIX_EPOCH + Duration::from_secs(secs)),
    }
}

fn test_prepared() -> PreparedUpload {
    stomp_upload::prepare_upload(UploadKind::Nam, TEST_RAW, "Cache Test", Some(65536)).unwrap()
}

#[test]
fn cache_takes_only_a_matching_fresh_entry() {
    let cache = UploadPrepCache::new(Duration::from_secs(60));
    let key = test_key("a.nam", 3, 10);
    let prepared = test_prepared();
    cache.store(key.clone(), "root\\nam_amp", UploadKind::Nam, 65536, prepared.clone());
    assert_eq!(cache.take(&key, "root\\nam_amp", UploadKind::Nam, 65536), Some(prepared));
    assert_eq!(cache.take(&key, "root\\nam_amp", UploadKind::Nam, 65536), None);
    cache.store(key.clone(), "root\\nam_amp", UploadKind::Nam, 65536, test_prepared());
    assert_eq!(cache.take(&test_key("a.nam", 4, 10), "root\\nam_amp", UploadKind::Nam, 65536), None);
}

#[test]
fn cache_expires_and_clears() {
    let cache = UploadPrepCache::new(Duration::ZERO);
    cache.store(test_key("a.nam", 1, 1), "root\\nam_amp", UploadKind::Nam, 65536, test_prepared());
    assert_eq!(cache.take(&test_key("a.nam", 1, 1), "root\\nam_amp", UploadKind::Nam, 65536), None);
}
```

In `commands.rs` tests:

```rust
#[test]
fn prepare_upload_request_rejects_a_malformed_model_before_any_actor_call() {
    let info = UploadTarget {
        names: vec![String::new()],
        slot_size: 1_048_576,
    };
    let error = prepare_upload_request(
        UploadKind::Nam,
        b"not a nam".to_vec(),
        "bad.nam".into(),
        info,
        Some(0),
    )
    .unwrap_err();
    assert!(error.to_string().contains("NAM"));
}
```

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop upload_cache`
Run: `cargo test -p stompstation-desktop prepare_upload_request`
Expected: FAIL — modules/functions do not exist.

- [ ] **Step 3: Implement**

Add the cache module and `AppState.upload_cache: Arc<UploadPrepCache>` (`UploadPrepCache` is `Default` or `new(Duration::from_secs(60))`). Add the two actor commands and dispatch: `UploadTargetInfo` calls `device.upload_target(kind, &target)` and maps it into `UploadTarget`; `BeginPreparedUpload` calls a new actor method that performs the same generation/`upload_active`/cancel/emit wrapper as the old `begin_upload`, but calls `device.upload_prepared_with_progress(prepared, &target, slot, ...)`.

In `commands.rs`, implement the helpers with `tauri::async_runtime::spawn_blocking`. `preflight_upload` reads the source, asks the actor for `UploadTarget`, prepares off-thread, stores the cache entry keyed by the source key + target/kind/slot size, and returns the preflight. `begin_upload` first gets `UploadTargetInfo`, then tries `cache.take`; on hit it sends `BeginPreparedUpload` with the cached prepared; on miss it reads the source, prepares, and sends the prepared upload. Clear the cache in `connect`, `auto_connect`, `reconnect`, and `disconnect`. Update the actor read-only/mutating command test arrays and counts.

- [ ] **Step 4: Run the Rust suites and simulator smoke**

Run: `cargo test -p stompstation-desktop -p stomp-device -p stomp-upload`
Run: `scripts/smoke.sh`
Expected: PASS; upload bytes on the simulator match the pre-change run.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/upload_cache.rs \
  apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/src/state.rs \
  apps/desktop/src-tauri/src/actor.rs apps/desktop/src-tauri/src/commands.rs
git commit -m "perf: prepare uploads outside the device actor"
```

---

### Task 6: Memoise Knobs and preset rows

**Files:**
- Modify: `apps/desktop/ui/src/components/kit/Knob.tsx`
- Modify: `apps/desktop/ui/src/components/kit/PresetRail.tsx`
- Test: `apps/desktop/ui/src/components/kit/Knob.memo.test.tsx`
- Test: `apps/desktop/ui/src/components/kit/PresetRow.memo.test.tsx`

**Interfaces:**
- Produces: `export const Knob = memo(KnobView, knobPropsEqual)` (named component may stay internal).
- Produces: `export const PresetRow = memo(PresetRowView)` with props `{ name: string; index: number; active: boolean; starred: boolean; onSelect: (index: number) => void; onToggleFavorite: (name: string) => void; onRename: (name: string) => void; onDelete: (row: { name: string; index: number }) => void }`.
- Preserves: Knob props/classes/ARIA and PresetRail DOM/classes.

- [ ] **Step 1: Write the failing memo tests**

`Knob.memo.test.tsx`:

```tsx
it('skips a re-render when the control content is unchanged', async () => {
  const control = { id: 'gate.thresh', name: 'thresh', label: 'Threshold',
    kind: 'float' as const, value: -18, min: -60, max: 0, step: 0.1, unit: 'dB' };
  let renders = 0;
  const onChange = () => {};
  await act(async () => root.render(
    <Profiler id="knob" onRender={() => { renders += 1; }}>
      <Knob control={control} onChange={onChange} />
    </Profiler>,
  ));
  await act(async () => root.render(
    <Profiler id="knob" onRender={() => { renders += 1; }}>
      <Knob control={{ ...control }} onChange={() => {}} />
    </Profiler>,
  ));
  expect(renders).toBe(1);

  await act(async () => root.render(
    <Profiler id="knob" onRender={() => { renders += 1; }}>
      <Knob control={{ ...control, value: -12 }} onChange={onChange} />
    </Profiler>,
  ));
  expect(renders).toBe(2);

  await act(async () => root.render(
    <Profiler id="knob" onRender={() => { renders += 1; }}>
      <Knob control={{ ...control, value: -12, options: ['A', 'B'] }} onChange={onChange} />
    </Profiler>,
  ));
  expect(renders).toBe(3);
});
```

`PresetRow.memo.test.tsx`: same shape, render the same row twice with fresh callback identities and assert one commit; then flip `active` and assert two; then flip `starred` and assert three.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit/Knob.memo.test.tsx src/components/kit/PresetRow.memo.test.tsx`
Expected: FAIL — the components render on every parent commit / `PresetRow` is not exported.

- [ ] **Step 3: Implement**

Wrap `Knob` in `memo` with `knobPropsEqual` comparing `size`, `pending`, `stage`, `hideLabel`, `color`, `label`, and every rendered `Control` field (`id`, `name`, `label`, `kind`, `value`, `min`, `max`, `step`, `defaultValue`, `unit`, `decimals`, `pfloat`, `displayMin`, `displayMax`, `conflict`, and the `options` array by content). Ignore `onChange`, `format`, and `onLongPress` identity; callbacks route by stable control id and the control comparison covers rendered metadata changes.

Extract the current row JSX into `PresetRow` wrapped in `memo`, with the callbacks above. In `PresetRail`, memoise `selectRow`, `renameRow`, and `deleteRow` with `useCallback` and pass them to rows.

- [ ] **Step 4: Run the UI tests and typecheck**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit`
Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/components/kit/Knob.tsx \
  apps/desktop/ui/src/components/kit/Knob.memo.test.tsx \
  apps/desktop/ui/src/components/kit/PresetRail.tsx \
  apps/desktop/ui/src/components/kit/PresetRow.memo.test.tsx
git commit -m "perf: memoise knobs and preset rows"
```

---

### Task 7: rAF-batch EQ graph updates

**Files:**
- Create: `apps/desktop/ui/src/lib/rafBatch.ts`
- Modify: `apps/desktop/ui/src/components/kit/EqGraph.tsx`
- Test: `apps/desktop/ui/src/lib/rafBatch.test.ts`
- Test: `apps/desktop/ui/src/components/kit/EqGraph.raf.test.tsx`

**Interfaces:**
- Produces: `export function createRafBatcher<T>(flush: (value: T) => void, raf = requestAnimationFrame, caf = cancelAnimationFrame): { schedule(value: T): void; flush(): void; cancel(): void }`.
- Preserves: `EqGraph` props and rendered SVG; `onChange` fires at most once per frame for pointer/wheel moves and once more with the final value on pointer up.

- [ ] **Step 1: Write the failing tests**

`rafBatch.test.ts`:

```ts
it('flushes only the latest value once per frame', () => {
  let cb: FrameRequestCallback | null = null;
  const raf = (fn: FrameRequestCallback) => { cb = fn; return 1; };
  const caf = () => {};
  const seen: number[] = [];
  const batch = createRafBatcher<number>((value) => seen.push(value), raf, caf);
  for (let i = 0; i < 10; i += 1) batch.schedule(i);
  expect(seen).toEqual([]);
  cb!(0);
  expect(seen).toEqual([9]);
});
```

Add a `flush()` test and a `cancel()` test.

`EqGraph.raf.test.tsx`: mount `EqGraph` with a fixture band set, polyfill `setPointerCapture`, fire `pointerdown` on a handle, dispatch three `pointermove` events in one frame, run the captured rAF callback, and assert `onChange` was called once with the last frequency/gain; fire `pointerup` with a pending move and assert a final call.

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/rafBatch.test.ts src/components/kit/EqGraph.raf.test.tsx`
Expected: FAIL — `rafBatch` does not exist / `onChange` fires per event.

- [ ] **Step 3: Implement**

Add `createRafBatcher` with a pending flag, latest value, and cancel. In `EqGraph`, keep `onChange` in a ref updated each render, create one batcher in a `useRef`, schedule `{ index, patch }` for pointer moves and `{ index, patch: { q } }` for wheel events, flush on pointer up/cancel, and cancel on unmount. Wrap `EqGraph` in `memo` with a comparator over `bands` content, `selected`, bounds, `ariaLabel`, and `className`; ignore callback identity (inputs equal means behaviour is equal).

- [ ] **Step 4: Run the UI tests and the EQ perf harness**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/components/kit src/lib`
Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b`
Run: `node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000`
Expected: PASS; fewer EQ-drag long tasks than the recorded baseline.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/lib/rafBatch.ts apps/desktop/ui/src/lib/rafBatch.test.ts \
  apps/desktop/ui/src/components/kit/EqGraph.tsx \
  apps/desktop/ui/src/components/kit/EqGraph.raf.test.tsx
git commit -m "perf: rAF-batch EQ graph updates"
```

---

## Final verification

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo test --workspace --no-fail-fast`
- [ ] `cd apps/desktop/ui && ./node_modules/.bin/tsc -b`
- [ ] `cd apps/desktop/ui && ./node_modules/.bin/vitest run`
- [ ] `scripts/smoke.sh`
- [ ] Confirm the four tasks are committed on `development` and the working tree contains only pre-existing unrelated changes.
