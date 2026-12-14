# Android parity — amp cards, SAF local files, USB-OTG — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the mobile amp cabinet chip, Android SAF folder scanning for the Library, and USB-OTG CDC-ACM transport without changing desktop or protocol behaviour.

**Architecture:** Reuse `ampSkinFor` and the amp CSS variables for a compact mobile chip; extend the existing `StompAndroid` JavascriptInterface with a SAF folder picker/scanner and wire it into `LibraryView`; add a Kotlin `UsbSerialBridge` and a Rust `AndroidSerialTransport` over `android-usb-serial`, then surface USB in Settings and the connection sheet.

**Tech Stack:** React 19 + TypeScript, Kotlin/AndroidX, Rust 2021, `android-usb-serial`, Tauri 2, Vitest/jsdom, Appium emulator suite.

**Spec:** `docs/superpowers/specs/2026-12-13-android-parity-design.md`

## Global Constraints

- Do not change the device wire protocol, upload chunking, or existing Wi-Fi/Bluetooth paths.
- USB permission is requested only when opening a port; scans are read-only and capped at 16 levels / 5000 files.
- SAF scanning returns metadata plus `content://` URIs; copying happens only when a row is selected.
- Keep the `SecretStore` JNI classloader pattern for `UsbSerialBridge`.
- Desktop builds/tests must stay green; the Android build must compile for `x86_64` and `aarch64`.
- Hardware OTG validation is performed on the available phone + cable; emulator coverage covers UI and compile paths.

## Review Focus

- USB permission denied, revoked, or granted after a long delay must return a clear error and leave the actor reconnectable.
- Unplugging USB during read/write must surface as a connection loss, not a busy loop or panic.
- SAF tree access must survive a process restart via persisted permission; a revoked tree must show an error, not an empty list.
- The folder walk must stop at the cap and report `truncated` without following cycles or hidden/system trees.
- Non-amp blocks and empty amp models must not render a cabinet chip; the mobile card remains a 62 px touch target.

---

### Task 1: Mobile amp cabinet chip

**Files:**
- Modify: `apps/desktop/ui/src/features/board/MobileBoard.tsx`
- Modify: `apps/desktop/ui/src/styles/ampSkins.css`
- Test: `apps/desktop/ui/src/features/board/MobileBoard.test.tsx` (new)

**Interfaces:**
- Consumes: `ampSkinFor(model)` from `../../lib/ampSkins`.
- Produces: `.mobile-block-card__cabinet` with `data-amp-skin={skin.id}` and a `aria-hidden` wordmark.

- [ ] **Step 1: Write the failing test**

```tsx
// MobileBoard.test.tsx
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { MobileBoard } from './MobileBoard';
import { useAppStore } from '../../stores/useAppStore';

const ampBlock = (model: string) => ({
  id: 'root\\app\\amp', label: 'Amp', shortName: 'AMP', family: 'amp' as const,
  on: true, fixed: false, link: 'series' as const, model,
  controls: [], groups: [], footswitch: 0,
});

beforeEach(() => {
  useAppStore.setState({ blocks: [ampBlock('Marshall Plexi')], selectedBlockId: null, mobileBoardPane: 'chain' });
});

it('renders a maker cabinet chip on amp cards only', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MobileBoard />));
  const chip = container.querySelector('.mobile-block-card__cabinet');
  expect(chip?.getAttribute('data-amp-skin')).toBe('marshall');
  expect(chip?.textContent?.toLowerCase()).toContain('marshall');

  useAppStore.setState({ blocks: [{ ...ampBlock(''), family: 'drive' }] });
  await act(async () => root.render(<MobileBoard />));
  expect(container.querySelector('.mobile-block-card__cabinet')).toBeNull();

  await act(async () => root.unmount());
  container.remove();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/board/MobileBoard.test.tsx`
Expected: FAIL — no cabinet chip.

- [ ] **Step 3: Implement**

In `MobileBlockCard`, compute `const skin = block.family === 'amp' ? ampSkinFor(block.model ?? block.label) : null;` and render inside the button before the text block:

```tsx
{skin && (
  <span className="mobile-block-card__cabinet" data-amp-skin={skin.id} aria-hidden="true">
    <span className="mobile-block-card__cabinet-brand">{skin.brand}</span>
  </span>
)}
```

Add CSS to `ampSkins.css`: a 34×34 px chip with `background: var(--amp-tolex)`, a small grille strip using `var(--amp-grille)`, a faceplate line using `var(--amp-panel)`, and the brand in `var(--amp-brand-ink)` at 6–7 px. Hide it when `prefers-reduced-motion` is irrelevant (no animation) and keep the card’s existing flex layout intact.

- [ ] **Step 4: Run the tests**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/features/board src/lib/ampSkins.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/features/board/MobileBoard.tsx \
  apps/desktop/ui/src/features/board/MobileBoard.test.tsx \
  apps/desktop/ui/src/styles/ampSkins.css
git commit -m "feat(android): add maker cabinet chips to mobile amp cards"
```

---

### Task 2: Kotlin SAF folder picker and scanner

**Files:**
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt`
- Modify: `apps/desktop/src-tauri/gen/android/app/build.gradle.kts`
- Test: Android build (no host unit test)

**Interfaces:**
- Produces on `StompAndroid`:
  - `pickCaptureFolder(): Boolean` — starts `ActivityResultContracts.OpenDocumentTree`; on result, calls `window.__stompOnCaptureFolder(uri)` (empty string on cancel).
  - `scanCaptureTree(uri: String): String` — JSON `{root, files:[{name,relative,kind,size,uri}], truncated}`.
- Adds dependency: `implementation("androidx.documentfile:documentfile:1.0.1")`.

- [ ] **Step 1: Write the failing build check**

Add the two bridge methods to the interface declaration in `apps/desktop/ui/src/lib/androidFiles.ts` first (Task 3 uses them); run `./scripts/build-android.sh x86_64 debug` after Task 2’s Kotlin is in place. Until then the Kotlin build cannot compile against a missing method — this is the RED step for the bridge.

- [ ] **Step 2: Run the Android build**

Run: `./scripts/build-android.sh x86_64 debug`
Expected: FAIL until the Kotlin methods and dependency exist.

- [ ] **Step 3: Implement**

In `MainActivity`:

```kotlin
private val captureFolderLauncher =
  registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
    val webView = contentWebView ?: return@registerForActivityResult
    if (uri == null) {
      webView.evaluateJavascript("window.__stompOnCaptureFolder && window.__stompOnCaptureFolder('')", null)
      return@registerForActivityResult
    }
    try {
      contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } catch (_: SecurityException) {
      // The provider may not offer persistable grants; the current session still works.
    }
    webView.evaluateJavascript(
      "window.__stompOnCaptureFolder && window.__stompOnCaptureFolder(${org.json.JSONObject.quote(uri.toString())})",
      null,
    )
  }
```

Add `@JavascriptInterface fun pickCaptureFolder(): Boolean { contentWebView?.post { captureFolderLauncher.launch(null) }; return true }` and a `scanCaptureTree(uriString: String): String` that:

- parses `Uri.parse`, `DocumentFile.fromTreeUri(this, uri)`;
- recursively walks sorted `listFiles()` with depth ≤ 16 and ≤ 5000 capture files;
- filters `.nam`, `.pnam`, `.wav`, `.vxamp`, `.vxam` case-insensitively;
- builds `relative` by joining names with `/`;
- returns `JSONObject().put("root", tree.name ?: "Android folder").put("files", files).put("truncated", truncated).toString()`;
- returns an empty result rather than throwing on provider errors.

Add the `DocumentFile` dependency to `build.gradle.kts`.

- [ ] **Step 4: Re-run the Android build**

Run: `./scripts/build-android.sh x86_64 debug`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt \
  apps/desktop/src-tauri/gen/android/app/build.gradle.kts
git commit -m "feat(android): add SAF capture-folder picker and scanner"
```

---

### Task 3: Wire SAF scans into the Library

**Files:**
- Modify: `apps/desktop/ui/src/lib/androidFiles.ts`
- Modify: `apps/desktop/ui/src/features/library/LibraryView.tsx`
- Test: `apps/desktop/ui/src/lib/androidFiles.test.ts`

**Interfaces:**
- Produces: `hasAndroidSaf(): boolean`, `pickAndroidCaptureFolder(): Promise<string>`, `parseAndroidScan(raw: string): { root: string; files: AndroidScanFile[]; truncated: boolean }`, `AndroidScanFile { name; relative; kind; size; uri }`.
- `LibraryView` `LocalEntry` gains `uri?: string`.

- [ ] **Step 1: Write the failing tests**

```ts
it('parses and filters an Android tree scan', () => {
  const parsed = parseAndroidScan(JSON.stringify({
    root: 'Captures',
    truncated: false,
    files: [
      { name: 'Amp.nam', relative: 'Amp/Amp.nam', kind: 'nam', size: 12, uri: 'content://tree/Amp.nam' },
      { name: 'note.txt', relative: 'Amp/note.txt', kind: 'nam', size: 1, uri: 'content://tree/note.txt' },
    ],
  }));
  expect(parsed.root).toBe('Captures');
  expect(parsed.files).toHaveLength(1);
  expect(parsed.files[0]).toMatchObject({ kind: 'nam', uri: 'content://tree/Amp.nam' });
});

it('resolves the folder callback from the Android bridge', async () => {
  window.StompAndroid = {
    resolveFileUri: () => '', cachePathForName: () => '', copyFileToUri: () => true,
    pickCaptureFolder: () => { window.__stompOnCaptureFolder?.('content://tree/root'); return true; },
    scanCaptureTree: () => '',
  };
  await expect(pickAndroidCaptureFolder()).resolves.toBe('content://tree/root');
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/androidFiles.test.ts`
Expected: FAIL — helpers do not exist.

- [ ] **Step 3: Implement**

Extend the `AndroidFileBridge` interface and global `window.__stompOnCaptureFolder`. `parseAndroidScan` validates the JSON object, drops entries whose `kind` is not one of `nam|pnam|ir|vxamp` **or whose name extension is not `.nam`, `.pnam`, `.wav`, `.vxamp`, or `.vxam`** (the test’s `note.txt` must be dropped), and returns the metadata. `pickAndroidCaptureFolder` installs a one-shot resolver, calls `pickCaptureFolder()`, and rejects when the bridge is absent or returns `false`.

In `LibraryView`:

- import the helpers and `resolvePickedFile`;
- `const androidSaf = hasAndroidSaf();`
- show the Local tab when `!mobile || androidSaf`;
- `loadLocalScan`: if the root is an Android `content://` URI, use `scanCaptureTree` + `parseAndroidScan`; otherwise use `tauriClient.scanCaptures`;
- `chooseLocalFolder`: if `androidSaf`, use `pickAndroidCaptureFolder()`; otherwise keep the Tauri dialog;
- `LocalEntry` carries `uri`; `inspectLocal` resolves `entry.uri` with `resolvePickedFile` before `preparePending` and only remembers a directory for real paths.

- [ ] **Step 4: Run the UI tests and typecheck**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/androidFiles.test.ts`
Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/lib/androidFiles.ts apps/desktop/ui/src/lib/androidFiles.test.ts \
  apps/desktop/ui/src/features/library/LibraryView.tsx
git commit -m "feat(android): scan SAF capture trees in the local library"
```

---

### Task 4: Kotlin USB serial bridge

**Files:**
- Create: `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/UsbSerialBridge.kt`
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt`
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml`
- Test: Android build (no host unit test)

**Interfaces:**
- Produces: `object UsbSerialBridge` with `@JvmStatic fun init(context: Context)`, `enumerateJson(): String`, `openDeviceFd(deviceName: String): Int`, `closeDeviceFd(deviceName: String)`.
- Adds `<uses-feature android:name="android.hardware.usb.host" android:required="false" />`.

- [ ] **Step 1: Write the failing build check**

Run `./scripts/build-android.sh x86_64 debug` after adding the Rust side is deferred to Task 5; this task’s RED is the missing Kotlin class referenced by Task 5. Record the current build passing before the change.

- [ ] **Step 2: Implement**

Create `UsbSerialBridge.kt` as an `object` with a `UsbManager`, a `ConcurrentHashMap<String, UsbDeviceConnection>`, a permission `CompletableFuture` map, and a `BroadcastReceiver` for `ACTION_USB_PERMISSION`, `ACTION_USB_DEVICE_ATTACHED`, `ACTION_USB_DEVICE_DETACHED`.

- `init(context)` stores `applicationContext`, registers the receiver with `ContextCompat.registerReceiver(..., RECEIVER_EXPORTED)`.
- `enumerateJson()` mirrors the plugin’s JSON shape: `{"ports": {deviceName: {vid,pid,manufacturer,product,interfaces[]}}}`.
- `openDeviceFd(name)`: request permission with `PendingIntent.FLAG_MUTABLE` on S+, wait up to 30 s, `usbManager.openDevice(device)` **without** claiming interfaces, store the connection, return `connection.fileDescriptor`.
- `closeDeviceFd(name)`: remove and close the connection.
- On detach, close the stored connection.

In `MainActivity.onCreate`, call `UsbSerialBridge.init(applicationContext)` after `super.onCreate(savedInstanceState)`. Add the USB-host `uses-feature` to the manifest.

- [ ] **Step 3: Build**

Run: `./scripts/build-android.sh x86_64 debug`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/UsbSerialBridge.kt \
  apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt \
  apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml
git commit -m "feat(android): add USB serial fd bridge"
```

---

### Task 5: Rust USB transport and enumeration

**Files:**
- Modify: `apps/desktop/src-tauri/Cargo.toml`
- Create: `apps/desktop/src-tauri/src/android_ports.rs`
- Create: `apps/desktop/src-tauri/src/android_usb.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`
- Modify: `apps/desktop/src-tauri/src/commands.rs`
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Test: `apps/desktop/src-tauri/src/android_ports.rs` unit tests

**Interfaces:**
- Produces: `android_ports::parse_ports_json(raw: &str) -> Vec<stomp_transport::PortInfo>` (host-testable).
- Produces (Android only): `android_usb::enumerate_ports() -> Vec<PortInfo>`, `android_usb::AndroidSerialTransport::new(port, baud) -> Self`.
- Consumes: Kotlin `UsbSerialBridge` methods via JNI using the `SecretStore` classloader pattern.
- Actor `Target::Serial` uses `Device::new(android_usb::AndroidSerialTransport::new(...))` on Android.

- [ ] **Step 1: Write the failing parser test**

```rust
#[test]
fn parses_usb_port_metadata() {
    let ports = parse_ports_json(r#"{"ports":{"\/dev\/bus\/usb\/001\/002":{"vid":"0x1A86","pid":"0x7523","manufacturer":"","product":"CH340","interfaces":[{"id":0,"class":255}]}}}"#);
    assert_eq!(ports.len(), 1);
    assert_eq!(ports[0].device, "/dev/bus/usb/001/002");
    assert_eq!(ports[0].description, "CH340");
    assert!(ports[0].usb);
}
```

- [ ] **Step 2: Run to verify failure**

Run: `cargo test -p stompstation-desktop parses_usb_port_metadata`
Expected: FAIL — module/function missing.

- [ ] **Step 3: Implement**

Add `android-usb-serial = { version = "0.1", default-features = false }` under `[target.'cfg(target_os = "android")'.dependencies]`. Add the module declarations in `lib.rs`.

`android_ports.rs` parses the bridge JSON with `serde_json`, tolerating missing strings and interface arrays; returns `PortInfo` with `usb: true`, `device: key`, `description: product or manufacturer or "USB serial"`, and VID/PID strings.

`android_usb.rs`:

- JNI helper `with_bridge` copying `credentials.rs` (`ClassLoader.loadClass("pro.stompstation.desktop.UsbSerialBridge")`).
- `enumerate_ports` calls `enumerateJson`, then `android_ports::parse_ports_json`.
- `AndroidSerialTransport { port: String, baud: u32, handle: Option<SerialPortHandle> }`.
- `open`: `openDeviceFd` → `from_raw_fd` → `NusbTransport::from_device` → `open_port(Arc::new(...), 0)`; set `LineConfig { baud_rate: baud, data_bits: Eight, parity: None, stop_bits: One }`, `set_dtr(true)`, `start_reader`.
- `write_all`: loop `handle.write`; map `Disconnected` to `ConnectionClosed`.
- `read`: poll `handle.try_read` until data or timeout, sleeping 1 ms; map errors.
- `close`: drop the handle, then `closeDeviceFd`.
- `description`: `serial:{port}@{baud}` so the actor and credential labels match.

In `commands.rs`, branch `get_bootstrap`, `list_serial_ports`, and the diagnostics serial list to `android_usb::enumerate_ports()` on Android. In `actor.rs`, branch `Target::open` for `Serial` on Android.

- [ ] **Step 4: Run host tests and the Android build**

Run: `cargo test -p stompstation-desktop parses_usb_port_metadata`
Run: `./scripts/build-android.sh x86_64 debug`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/src/android_ports.rs \
  apps/desktop/src-tauri/src/android_usb.rs apps/desktop/src-tauri/src/lib.rs \
  apps/desktop/src-tauri/src/commands.rs apps/desktop/src-tauri/src/actor.rs
git commit -m "feat(android): add USB-OTG serial transport"
```

---

### Task 6: Surface USB on Android

**Files:**
- Modify: `apps/desktop/ui/src/lib/androidFiles.ts`
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.tsx`
- Modify: `apps/desktop/ui/src/components/app/ConnectionSheet.tsx`
- Test: `apps/desktop/ui/src/features/settings/SettingsView.test.tsx` (optional helper test)

**Interfaces:**
- Produces: `hasAndroidUsb(): boolean` (true when `window.StompAndroid` exists).
- Settings and the connection sheet show the USB segment/panel when `!mobile || hasAndroidUsb()`.

- [ ] **Step 1: Write the failing helper test**

Add to `androidFiles.test.ts`:

```ts
it('detects the Android bridge as USB-capable', () => {
  expect(hasAndroidUsb()).toBe(false);
  window.StompAndroid = { resolveFileUri: () => '', cachePathForName: () => '',
    copyFileToUri: () => true };
  expect(hasAndroidUsb()).toBe(true);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/androidFiles.test.ts`
Expected: FAIL — helper missing.

- [ ] **Step 3: Implement**

Add `hasAndroidUsb` and use it in both views:

- Settings: `const usbAvailable = !mobile || hasAndroidUsb();`; render the USB transport button and panel under `usbAvailable` instead of `!mobile`.
- Connection sheet: same `usbAvailable`; show the USB segment and the `transport === 'usb'` panel when available. Keep the mobile default transport at `network`.
- Do not hide USB on desktop; keep the existing conditions for Bluetooth.

- [ ] **Step 4: Run the UI tests and typecheck**

Run: `cd apps/desktop/ui && ./node_modules/.bin/vitest run src/lib/androidFiles.test.ts src/features/settings`
Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/ui/src/lib/androidFiles.ts apps/desktop/ui/src/lib/androidFiles.test.ts \
  apps/desktop/ui/src/features/settings/SettingsView.tsx \
  apps/desktop/ui/src/components/app/ConnectionSheet.tsx
git commit -m "feat(android): offer USB-OTG in connection settings"
```

---

### Task 7: Android build, emulator smoke, and hardware checklist

**Files:**
- Modify: `docs/ANDROID.md`
- Modify: `docs/BACKLOG.md`
- Test: Android build + CDP/Appium smoke

**Interfaces:**
- No new code interface.

- [ ] **Step 1: Run the Android build**

Run: `./scripts/build-android.sh x86_64 debug`
Expected: PASS; APK at `dist/android/stompstation-x86_64-debug.apk`.

- [ ] **Step 2: Run the emulator smoke**

Run: `./scripts/android-e2e.sh cdp --headless --skip-build`
Expected: PASS; the Local tab and amp chip appear where the fixture has amp blocks.

- [ ] **Step 3: Document the USB-OTG checklist**

In `docs/ANDROID.md`, replace the “not supported yet” bullets for USB and Local files with the implemented behaviour and a manual OTG checklist:

1. Connect the pedal through the OTG cable.
2. Open Settings → Connection → USB, select the pedal port, accept the Android permission dialog.
3. Confirm the board loads and a reversible gate bypass write/readback passes.
4. Unplug mid-poll; confirm Offline and reconnect after replug.
5. Deny permission once; confirm a clear error and that Wi-Fi still works.

Note that SAF tree access is persisted and that a revoked folder shows an error.

- [ ] **Step 4: Run the full verification**

Run: `cargo fmt --all -- --check`
Run: `cargo test --workspace --no-fail-fast`
Run: `cd apps/desktop/ui && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run`
Run: `./scripts/smoke.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/ANDROID.md docs/BACKLOG.md
git commit -m "docs(android): record SAF and USB-OTG support"
```
