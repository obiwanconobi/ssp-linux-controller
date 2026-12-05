# Android Keystore credential storage — design

Date: 2026-12-05
Status: implemented and verified in Waydroid (debug and release), 2026-12-05

## Intent

Persist the TONE3000 refresh token and remembered StompStation device passwords
across Android app restarts, protected at rest by Android Keystore. Today both
secrets go through `credentials.rs`, but the Android branches are stubs: the T3K
token is memory-only and remembered device passwords are discarded.

## Goals

- Encrypt both secrets with an AndroidKeyStore AES-256-GCM key.
- Restore the T3K session and remembered device password after a process restart.
- Keep the existing `load` / `save` / `forget` and `load_tone3000` /
  `save_tone3000` / `forget_tone3000` interfaces unchanged.
- Never write plaintext secrets to disk and never fall back to plaintext.
- Keep secrets out of cloud backup and device-to-device transfer.
- Work with the existing `jni` 0.22 and `ndk-context` dependencies used for the
  Android TLS verifier, on minSdk 24, with R8 release builds.

## Non-goals

- iOS secure storage (the existing memory-only stubs remain).
- Biometric or user-authentication prompts.
- Migrating desktop keyring data.
- Changing the “Remember in OS keyring” UX.
- Encrypting TONE3000 catalog caches or downloads.

## Constraints

- The Android project under `apps/desktop/src-tauri/gen/android` is checked in
  and hand-edited alongside generated files.
- T3K token refreshes must overwrite the stored refresh token.
- Device passwords are keyed by the backend target label
  (`tcp:<host>:<port>` or `serial:<port>@<baud>`), matching the existing
  `credentials::load(&target.label())` call in the device actor.
- Rust calls must work from the main thread at startup and from actor/tokio
  threads on device connection.

## Approaches considered

1. **In-house Keystore bridge — chosen.** Kotlin `SecretStore` using
   AndroidKeyStore AES-256-GCM, ciphertext in private preferences, called from
   Rust via JNI. No new crypto dependency; full control; testable in Waydroid.
2. **AndroidX Security Crypto.** EncryptedSharedPreferences would reduce crypto
   code but the library is deprecated, adds a dependency, and still needs the
   same JNI bridge.
3. **Tauri Stronghold.** Cross-platform vault, but requires vault key/password
   management and is overkill for silent credential restore.

## Design

### Kotlin store

`SecretStore` is a Kotlin `object` in `pro.stompstation.desktop`:

- Keystore alias `stompstation-credentials`, AES key size 256, purpose
  encrypt/decrypt, block mode GCM, no padding, randomized encryption.
- `save(context, name, value): Boolean`, `load(context, name): String?`,
  `delete(context, name): Boolean`, all `@JvmStatic` and synchronized.
- Each value is encrypted with a fresh IV. The stored payload is
  Base64(IV || ciphertext) in private preferences `stompstation_secure`.
- The credential name is used as GCM AAD and is Base64-encoded into the
  preference key, so target labels containing `:` are safe.
- Missing keys or undecryptable data return null/absent and delete the corrupt
  entry. No plaintext fallback.
- Writes use `commit()` so Rust receives a definite success/failure.

Backup rules exclude `stompstation_secure.xml` from both legacy full backup and
API 31+ cloud backup/device transfer. The Keystore key is not backed up, so
backing up ciphertext would only create undecryptable entries.

### Rust bridge

The Android-only branch of `credentials.rs` calls the static Kotlin methods via
JNI:

- Attach the current thread to the JVM from `ndk_context::android_context()`.
- Resolve `SecretStore` through the application context's `ClassLoader`
  (`FindClass` can fail on attached native threads).
- Map errors to the existing `Option`/`Result` contracts. `load*` returns None
  on failure; `save*`/`forget*` return a descriptive `Err` so the UI can warn.
- Names: `tone3000` for the T3K refresh token, `device:<target-label>` for
  remembered passwords.

The desktop keyring implementation and iOS stubs are unchanged.

### Build integration

- Keep `SecretStore` in R8 with
  `-keep,includedescriptorclasses class pro.stompstation.desktop.SecretStore { *; }`
  because JNI references it by name.
- No new external Android dependency is required.

## Failure handling

- App restored to a device without the Keystore key: decryption fails, the
  entry is deleted, and the user signs in / re-enters the password.
- Corrupt ciphertext: same as above.
- JNI or Keystore write failure: save/forget surface an error to the UI; the
  secret is not stored.
- Sign-out and “Forget saved password” delete the corresponding entries.

## Verification

- Build a debug x86_64 APK and exercise the device-password commands through
  the debuggable WebView: save, load, force-stop, relaunch, load again, forget.
- Sign into TONE3000 in Waydroid, force-stop and relaunch, confirm the tab opens
  LIVE without a new browser login; sign out and confirm the entry is gone.
- Build the release x86_64 APK to verify R8 keeps the JNI target and the
  release flow still works.
- Existing frontend and Rust test suites continue to pass.

## Open items

None. The implementation choices above are settled; remaining work is the
Kotlin/Rust/configuration code and verification.
