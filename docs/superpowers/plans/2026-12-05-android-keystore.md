# Android Keystore Credential Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist the TONE3000 refresh token and remembered StompStation device passwords across Android app restarts using Android Keystore encryption.

**Architecture:** A Kotlin `SecretStore` object encrypts values with an AndroidKeyStore AES-256-GCM key and stores ciphertext in private preferences. Rust reaches it over JNI from the Android branch of `credentials.rs`, preserving the existing credential API. Desktop keyring and iOS behavior stay unchanged.

**Tech Stack:** Kotlin, Android Keystore, JNI (`jni` 0.22), `ndk-context`, Tauri Android.

**Spec:** `docs/superpowers/specs/2026-12-05-android-keystore-design.md`

## Global Constraints

- Targets: Android minSdk 24; desktop and iOS behavior unchanged.
- No plaintext secret storage and no plaintext fallback.
- Keystore key alias: `stompstation-credentials`; AES-256-GCM.
- Credential names: `tone3000` and `device:<target-label>`.
- Secrets must be excluded from cloud backup and device transfer.
- R8 must keep `pro.stompstation.desktop.SecretStore`.
- Keep the existing `credentials.rs` public functions and signatures.
- Verify on Waydroid x86_64 with both debug and release APKs.

## Review Focus

- Restored/backed-up ciphertext without the Keystore key must not crash or show garbage; it must read as absent.
- A corrupted preference entry must be removed rather than retried forever.
- R8 release builds must still find `SecretStore` by name through JNI.
- JNI calls from tokio/actor threads must attach correctly and must not require the Android main thread.
- Device-password keys must match the `target.label()` used by `actor.rs` so auto-load works.

---

### Task 1: Kotlin SecretStore and Android configuration

**Files:**
- Create: `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/SecretStore.kt`
- Create: `apps/desktop/src-tauri/gen/android/app/src/main/res/xml/backup_rules.xml`
- Create: `apps/desktop/src-tauri/gen/android/app/src/main/res/xml/data_extraction_rules.xml`
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml`
- Modify: `apps/desktop/src-tauri/gen/android/app/proguard-rules.pro`

**Interfaces:**
- Produces:
  - `SecretStore.save(context: Context, name: String, value: String): Boolean`
  - `SecretStore.load(context: Context, name: String): String?`
  - `SecretStore.delete(context: Context, name: String): Boolean`
  - All static (`@JvmStatic`, `@Synchronized`) on `pro.stompstation.desktop.SecretStore`.

- [ ] **Step 1: Add `SecretStore.kt` with the three static methods and AES-GCM helpers**

Implementation notes:
- Alias `stompstation-credentials`; AES 256, GCM, no padding, randomized IV.
- Store `Base64.NO_WRAP(IV || ciphertext)` in `getSharedPreferences("stompstation_secure", MODE_PRIVATE)`.
- Use the credential name as AAD; Base64-encode the name into the preference key.
- `save`/`delete` use `commit()` and return false on exception.
- `load` returns null on missing/corrupt data and removes the corrupt entry.
- Catch `GeneralSecurityException`; never log secret values.

- [ ] **Step 2: Exclude the preferences file from backup**

`backup_rules.xml`:
```xml
<full-backup-content>
    <exclude domain="sharedpref" path="stompstation_secure.xml"/>
</full-backup-content>
```
`data_extraction_rules.xml` excludes the same path under `<cloud-backup>` and
`<device-transfer>`.

- [ ] **Step 3: Wire the rules into the manifest**

Add `android:fullBackupContent="@xml/backup_rules"` and
`android:dataExtractionRules="@xml/data_extraction_rules"` to `<application>`.

- [ ] **Step 4: Keep `SecretStore` for JNI**

Add to `proguard-rules.pro`:
```text
-keep,includedescriptorclasses class pro.stompstation.desktop.SecretStore { *; }
```

- [ ] **Step 5: Build the debug APK**

Run:
```bash
./scripts/build-android.sh x86_64 debug
```
Expected: build succeeds and produces
`dist/android/stompstation-x86_64-debug.apk`.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src-tauri/gen/android
git commit -m "feat(android): add keystore-backed secret store"
```

---

### Task 2: Rust JNI bridge for Android credentials

**Files:**
- Modify: `apps/desktop/src-tauri/src/credentials.rs`

**Interfaces:**
- Consumes: `SecretStore.load/save/delete` from Task 1.
- Produces: the existing public credential functions on Android:
  - `load(address: &str) -> Option<String>`
  - `save(address: &str, password: &str) -> Result<(), String>`
  - `forget(address: &str) -> Result<(), String>`
  - `load_tone3000() -> Option<String>`
  - `save_tone3000(token: &str) -> Result<(), String>`
  - `forget_tone3000() -> Result<(), String>`

- [ ] **Step 1: Add an Android-only JNI helper module**

Implementation notes:
- Use `ndk_context::android_context()` and `JavaVM::from_raw`.
- Attach the current thread, get the application context `JObject`, call
  `getClassLoader`, then `loadClass("pro.stompstation.desktop.SecretStore")`.
- Call `load` with signature
  `(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;`,
  `save` with `(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Z`,
  and `delete` with `(Landroid/content/Context;Ljava/lang/String;)Z`.
- Convert returned JString to Rust String; treat null as None.
- Map JNI/Java failures to a descriptive `Err(String)` for writes and `None`
  for reads.
- Keep the desktop `#[cfg(not(any(android, ios)))]` implementation and replace
  only the Android arm; leave iOS stubs memory-only.

- [ ] **Step 2: Add the name mapping**

- `tone3000` for T3K.
- `device:<address>` for remembered device passwords.

- [ ] **Step 3: Compile for Android**

Run:
```bash
cargo tauri android build --debug --apk --target x86_64
```
Expected: Rust/JNI code compiles for `x86_64-linux-android`.

- [ ] **Step 4: Verify device-password round trip in Waydroid**

Use an x86_64 debug build with WebView debugging:
1. Install and launch the debug APK.
2. Authorize adb in Waydroid if needed, forward the WebView devtools socket:
   `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`.
3. Through CDP, invoke:
   - `save_device_password({address:"test:keystore", password:"s3cret"})`
   - `load_device_password({address:"test:keystore"})` → `s3cret`
4. Force-stop the app, relaunch, invoke load again → still `s3cret`.
5. Invoke `forget_device_password`; load → null.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/credentials.rs
git commit -m "feat(android): bridge credential storage to keystore"
```

---

### Task 3: TONE3000 persistence and sign-out verification

**Files:**
- Modify: `docs/ANDROID.md` (what works / known limitations)
- Modify: `docs/TONE3000_INTEGRATION.md` (Android token storage status)

**Interfaces:**
- Consumes: Android `save_tone3000` / `load_tone3000` / `forget_tone3000` from Task 2.

- [ ] **Step 1: Verify T3K persistence**

1. Sign into TONE3000 in the Waydroid app; confirm the tab goes LIVE.
2. Force-stop the app and relaunch.
3. Open TONE3000; confirm it loads the live catalog without a browser login.
4. Press Disconnect; force-stop/relaunch; confirm it is signed out.

- [ ] **Step 2: Verify token refresh persists**

Wait for or force a token refresh (or restart after expiry) and confirm the new
refresh token still restores the session after another restart.

- [ ] **Step 3: Update documentation**

Record that Android now uses Android Keystore-backed storage for the T3K refresh
token and remembered device passwords, and note the no-backup behavior.

- [ ] **Step 4: Run existing tests**

```bash
cargo test -p stompstation-desktop --lib
cargo fmt --check
pnpm --dir apps/desktop/ui test
```
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add docs/ANDROID.md docs/TONE3000_INTEGRATION.md
git commit -m "docs: record Android keystore credential storage"
```

---

### Task 4: Release/R8 verification and local Waydroid APK

**Files:** none.

- [ ] **Step 1: Build the release x86_64 APK**

```bash
./scripts/build-android.sh x86_64 release
```

- [ ] **Step 2: Verify the release flow**

Repeat the T3K persistence test and device-password round trip on the release
APK. This proves R8 kept `SecretStore` and the JNI method signatures.

- [ ] **Step 3: Confirm no plaintext secrets in app data**

Use adb root or the Waydroid data directory to confirm the preferences file
contains only Base64 ciphertext, never the T3K token or password plaintext.
