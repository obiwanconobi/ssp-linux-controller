# TONE3000 integration — findings and options

Status: **research complete; UI mockup and demo implementation in progress.**
Date: 2026-11-28.

> **Product direction (2026-12-04):** the app now has a top-level TONE3000 tab
> at the end of the navigation that opens on a bounded **Popular Tones** list,
> plus an explicit NAM/IR slot picker on download. There is no TONE3000 upload
> path. The type-filter row was removed because the bounded API page is small;
> filtering it fragmented the view. Full catalog filtering stays in the Select
> flow.
>
> **Implementation status (2026-12-06):** the live OAuth/API client is wired in
> `crates/stomp-tone3000` and the Tauri commands. It activates when
> `STOMPSTATION_TONE3000_CLIENT_ID` is set to a TONE3000 publishable key; without
> a key the tab falls back to the demo catalog. Desktop refresh tokens use the
> OS keyring; Android uses an in-house Android Keystore AES-GCM store for both
> the refresh token and remembered device passwords. The tab now includes
> popular, latest, downloads, and the signed-in user's own `created` tones.
> Downloads can be moved to a user-chosen folder on desktop; moving the folder
> rewrites the stored paths and sidecars. An expired refresh token clears the
> session and returns the user to Connect, and a Reconnect action retries
> transient failures.
>
> **Auth split:** the initial **Connect TONE3000** action uses the Standard OAuth
> flow (no `prompt`) so login alone is enough to load the native popular list.
> **Browse full catalog** runs the Select flow, and a returned `tone_id` opens the
> native tone detail. Confirm with TONE3000 that Standard auth plus the bounded
> trending/latest lists is allowed for StompStation's integration tier.
Scope: let a StompStation user browse TONE3000, download a `.nam` capture to the
phone/desktop running StompStation, and optionally upload it straight to the
StompStation PRO.

This report is technical and product research, not legal advice. TONE3000's
terms are quoted and linked so the project can confirm its classification with
TONE3000 before shipping.

**Method:** reviewed the TONE3000 API documentation and API terms, the MIT
reference integrations at `github.com/tone-3000/t3k-api`, and StompStation's
existing upload, download, auth, and Tauri shell code. Public TONE3000 pages and
endpoints were probed read-only on 2026-11-28; no authenticated requests were
made and no app code was changed.

## 1. Executive summary

TONE3000 is a strong fit for StompStation, but the integration should be
deliberately narrow.

**Recommended v1: the TONE3000 Select flow, backed by a small Rust client.**

- The app opens TONE3000's hosted Select flow in the system browser on desktop
  and in an Android Custom Tab on mobile. TONE3000 owns sign-in, catalog
  browsing, search, filters, and optional audition previews.
- TONE3000 redirects back to a loopback URL on `127.0.0.1` with an authorization
  code and the selected `tone_id`.
- Rust exchanges the code (OAuth 2.0 + PKCE), fetches the tone and its models,
  downloads the chosen `.nam` with the user's Bearer token, validates it with the
  existing `stomp-upload` validator, and either saves it to an app-managed
  TONE3000 library or feeds it straight into the existing upload preflight/queue.
- No separate StompStation account, no secret key in the app, no custom tone
  browser, and no reimplementation of TONE3000 search or audio preview.

**Why not build a full in-app browser first?**

TONE3000's current terms give independent/non-commercial integrations, including
open-source projects, a free tier limited to the OAuth prompt flows
(`select_tone`, `load_tone`) and bounded list endpoints (`created`, `favorited`,
`downloaded`, `trending`, `latest`). The full search/catalog UI is aimed at
commercial agreements, and search is explicitly heavily rate-limited. The Select
flow gives users the NAM catalog without building or maintaining that UI.

**Constraints that shape the design**

- The StompStation NAM slot is **1 MiB** (`NAM_SLOT_SIZE`). Some TONE3000 A2
  models may exceed that. A sampled public A2 model was 294 KB, but sizes vary;
  compatibility must be checked, not assumed.
- TONE3000's API is v1 and its documented types are not always what the live API
  returns. The client must parse leniently.
- The API terms prohibit bulk download, mirroring, caching the catalog, and
  stripping creator/license metadata. One model per explicit user action is the
  safe pattern.
- Android does not use the desktop `keyring` crate. It persists secrets through
  Android Keystore AES-GCM with ciphertext in private preferences, excluded from
  backup and device transfer.
- Android may be connected to a pedal Wi-Fi network without internet. Download
  and upload must be separable: download first, upload later.
- TONE3000 requires branding, attribution, and design-requirements compliance.
  The app currently has no TONE3000 logos, remote-image CSP allowance, or
  "Powered by TONE3000" placement.

**Effort:** roughly **13–19 developer-days** for a production-quality Select
flow (Rust client, loopback auth, desktop/Android token storage, download
library, upload integration, tests, branding). Optional bounded-library, IR, and
Load Tone work adds roughly **5–10 days**.

**Recommendation:** approve Option A for v1; keep Option B (bounded library) and
Option E (Load Tone) as follow-ups; do not build Option C (full in-app search)
without a written TONE3000 agreement.

### At a glance

| Question | Finding |
| --- | --- |
| Can StompStation download a `.nam` from TONE3000? | Yes: Select flow → `tone_id` → tone/models → `model_url` with Bearer |
| Does it need a custom tone browser? | No for v1; TONE3000 hosts browsing/search/preview |
| Does it need a client secret? | No; publishable key + PKCE, tokens per user |
| Can it upload straight to the pedal? | Yes; download to a path and reuse the existing preflight/upload queue |
| Can it work without a pedal connection? | Yes if download and upload are separate; save to the app library first |
| What is the biggest product risk? | TONE3000 classification/rate limits, plus the pedal's 1 MiB NAM slot |
| What is the biggest technical risk? | Android token storage and the browser-return UX; both are solvable |
| What should not be built first? | Custom search/full API; it needs a commercial agreement and much more UI |

**Next decision:** confirm with TONE3000 (a) whether StompStation counts as an
independent/open-source integration or a commercial companion to paid hardware,
(b) production rate limits for a distributed app, and (c) approval of the
integration copy/logo placement. Then run a one-day Select-flow spike before
committing to the full UI.

## 2. What TONE3000 exposes

API base: `https://www.tone3000.com/api/v1`.

The API is REST/JSON, version 1, and may change. The redirect-based flows use
OAuth 2.0 Authorization Code + PKCE; Device Authorization uses the Device
Authorization Grant. All flows issue the same access token. The publishable key
(`t3k_pub_…`) is the OAuth `client_id` and is safe in a client app. The secret
key (`t3k_cs_…`) must never ship in the app.

### 2.1 Integration flows

| Flow | How it works | Returns | Fit for StompStation |
| --- | --- | --- | --- |
| **Select** (`prompt=select_tone`) | TONE3000 hosts sign-in, browsing, filters, and optional previews | `code`, `state`, `tone_id` | **Recommended v1** |
| **Load Tone** (`prompt=load_tone`) | App supplies a known `tone_id`; TONE3000 verifies access and can offer a replacement | `code`, `state`, resolved `tone_id` | Useful later for re-downloading a saved tone |
| **Standard** (no `prompt`) | Connects the account for full API use | `code` | Needed only for a custom browser/library |
| **Device Authorization** | Device shows an 8-character code; user approves at `/activate`; device polls for tokens | tokens | Fallback for headless hardware; **cannot** run Select |

The Select flow accepts catalog scoping:

- `format=nam` (or `ir`)
- `gears` (underscore-separated, e.g. `amp_amp-cab_pedal`; omit it to show all)
- `architecture=1`, `2`, or `custom` (the pedal supports A1/A2; avoid custom)
- `preview=true` to render audition players in the browser
- `menubar=true` for embedded/in-app browsers
- `locale` (currently `zh-CN` or English)

Use `format` rather than the deprecated `platform`, and `gears` rather than the
singular `gear`. Avoid the deprecated `full-rig` and `ir` gear values; `ir` is a
format.

This is enough to keep TONE3000's catalog UI out of StompStation entirely.

### 2.2 Endpoints needed for a NAM download

| Endpoint | Purpose | Notes |
| --- | --- | --- |
| `GET /oauth/authorize` | Start Select or Load Tone | Browser handles it; loopback redirect |
| `POST /oauth/token` | Exchange code or refresh token | Form-encoded; no client secret |
| `GET /tones/{id}?architecture=2` | Tone metadata | Auth required |
| `GET /models?tone_id={id}&architecture=2&page_size=100` | Model list/download URLs | Auth required; pass architecture explicitly; paginate if needed |
| `GET {model_url}` | Download one model | Bearer token required by contract; may redirect to `files.tone3000.com` |
| `GET /user` | Optional account display | Not needed for a Select-only flow |
| `GET /tones/{id}/download` | Zip of all models | **Partner-only (`403` for normal clients); do not use** |

The select flow's minimal data path is therefore:

```text
GET /oauth/authorize?prompt=select_tone&format=nam&architecture=2&preview=true…
  → redirect_uri?code=…&state=…&tone_id=…
POST /oauth/token
GET /tones/{tone_id}?architecture=2
GET /models?tone_id={tone_id}&architecture=2&page_size=100
GET {model.model_url}   (Authorization: Bearer …)
```

### 2.3 Authentication and session management

- Generate a PKCE `code_verifier` (32 random bytes, base64url) and
  `code_challenge = base64url(SHA-256(verifier))`.
- Generate a random `state`; verify it before exchanging the code.
- Redirect URIs:
  - **Loopback** (`http://127.0.0.1:<port>/callback`, `http://localhost…`,
    `http://[::1]…`, any port) is always accepted. No registration required.
  - Custom schemes (e.g. `stompstation://oauth/callback`) must be registered on
    the TONE3000 key.
- Token response: `access_token`, `refresh_token`, `token_type`, `expires_in`,
  `scope`.
- Exchange the code with form fields `grant_type=authorization_code`, `code`,
  `code_verifier`, `redirect_uri`, and `client_id`; no client secret.
- Refresh with `grant_type=refresh_token`, `refresh_token`, `client_id`.
  Refresh roughly 60 seconds before expiry, use a single-flight refresh, and
  retry an API request once on `401`. Store the rotated refresh token returned by
  every refresh.
- `400 invalid_grant` means the session is over: clear tokens and ask the user to
  reconnect.
- The callback may contain `canceled=true`. If a `code` is still present, the
  user signed in but closed the flow before choosing a tone; exchange and keep
  the tokens. If no code is present, treat it as a cancellation.

### 2.4 Download behavior and live observations

- The documented contract says `model_url` requires the Bearer token. Use it.
- On 2026-11-28, a public tone page exposed its model file as a relative API
  route (`/api/files/models/{id}/{uuid}.nam`) that redirected to a signed
  `https://files.tone3000.com/...nam?verify=…` URL. The documented API
  `model_url` may return a similar relative or absolute URL; treat the redirect
  as short-lived and fetch it when the user asks, not ahead of time.
- When following a redirect to `files.tone3000.com`, do **not** forward the
  Authorization header to the CDN. Reqwest strips sensitive headers on
  cross-host redirects, but the client should still validate the URL and use a
  restrictive redirect policy.
- The downloaded file is raw JSON `.nam` data, **not** gzip. StompStation's
  uploader gzips and pads it for the pedal, so this is the correct input format.
- A sampled public A2 model was 294,425 bytes. Sizes vary by architecture,
  size variant, and capture; the API does not expose exact bytes in the model
  object.
- Live tone responses on 2026-11-28 used a UUID string for `user_id`/`user.id`
  (the docs show `int`) and `sizes: null`; a model payload embedded in a tone
  page used `size: null`. Treat documented types as advisory and parse
  `Option`/leniently.
- Some public endpoints (for example `/tones/trending`) respond without auth, but
  the integration should authenticate the documented user-facing path and must
  not rely on unauthenticated endpoints or scrape the website.

### 2.5 Rate limits

- Default: **100 requests per minute**.
- Search is heavily rate-limited and TONE3000 explicitly recommends Select for
  browsing.
- The docs ask production applications to email `support@tone3000.com`. It is
  not clear whether the 100/min limit is per key, per token, or per IP; a
  distributed app needs this clarified before launch.

### 2.6 Design and commercial requirements

TONE3000's API page defines:

- Design requirements: entry point at the signal block, partnership splash,
  authentication via Select, tone list/detail content requirements, loaded-tone
  branding, full logo vs compact T3K mark, and official logo assets.
- Commercial terms: independent/non-commercial integrations (including open
  source) can use the prompt flows and bounded list endpoints for free, with
  cross-promotion and design compliance. Companies/brands and commercial
  products require an agreement and may use the full API.
- Terms: per-user authenticated delivery only; no bulk download, scraping,
  mirroring, or catalog caching; preserve creator names, metadata, and licenses;
  no white-labeling; "Powered by TONE3000" attribution.

These are covered in detail in section 7.

## 3. What StompStation already has

The existing architecture is a good host for this feature. The Rust core owns
the device protocol and validation; the React/Tauri shell owns the UI.

### 3.1 Upload pipeline

Relevant files:

- `apps/desktop/ui/src/features/library/LibraryView.tsx`
- `apps/desktop/src-tauri/src/actor.rs`
- `apps/desktop/src-tauri/src/commands.rs`
- `crates/stomp-upload/src/lib.rs`

The upload path already does everything needed after a download:

- `preparePending` checks NAM files at **≤ 1 MiB**, PNAM at **≤ 2 MiB**, VXAMP at
  the 12 KiB slot size, and warns about IR truncation.
- `begin_upload` reads a file path, validates the capture
  (`prepare_upload` → `validate_model`), pads/gzips it, chunks it, and drives the
  device ACK loop.
- NAM A1 (flat WaveNet/LSTM weights) and A2 (`SlimmableContainer`/submodels) are
  both supported and hardware-validated.
- The UI has preflight, target/slot selection, progress, cancel, overwrite
  warnings, and an upload queue.
- Duplicate display names are detected after read-back and reported as
  `UploadRejected`; the firmware silently leaves the slot empty for duplicate
  names, so this guard matters.

This means the TONE3000 integration should **download to a path** and then reuse
the existing preflight/upload path, not add a second uploader.

### 3.2 Library and local files

- The Library view has Models & IRs, Presets, Local files, Uploads, and Activity
  tabs.
- Local files are indexed from a user-selected folder with `.nam`, `.pnam`,
  `.wav`, and `.vxamp` support (`scan_captures`).
- Pedal captures can be downloaded to a user-selected path, with an Android
  content-URI bridge for SAF.
- There is no TONE3000 tab, no download index, and no per-file attribution
  metadata.

### 3.3 Storage, platform, and networking

- Desktop keyring is implemented for device passwords
  (`apps/desktop/src-tauri/src/credentials.rs`). Android returns `None`/error;
  mobile secrets currently rely on a session prompt.
- Android has a synchronous `StompAndroid` JavaScript bridge for SAF file
  resolution and save-to-URI (`apps/desktop/ui/src/lib/androidFiles.ts` and
  `MainActivity.kt`).
- `app_data_dir()` is already used for block presets; it is the natural home for
  an app-managed TONE3000 download library.
- The Tauri app uses `tauri-plugin-dialog` and `tauri-plugin-opener`; the opener
  can launch the system browser from Rust without a new capability.
- There is no Rust HTTP client dependency in the Tauri app today. The frontend
  uses `fetch` for the GitHub release check. The CSP currently allows
  `https://api.github.com` for that check but only `img-src 'self' data:` for
  images.
- `tauri.conf.json` CSP would block TONE3000 tone images from
  `https://assets.tone3000.com` until that host is added.

### 3.4 Gaps

| Gap | Impact |
| --- | --- |
| No TONE3000 OAuth client | Need PKCE, loopback, token exchange/refresh |
| No secure mobile token store | Implemented: Android Keystore AES-GCM bridge |
| No app-managed capture library with metadata | Need a download index/sidecars and UI |
| No remote image CSP | Tone images/avatars will be blocked |
| No TONE3000 branding/assets | Design-requirements non-compliance |
| No deep-link plugin | Loopback is the lower-risk auth transport |
| No Rust HTTP client | Add `reqwest` with rustls; do not put tokens in the webview |
| No internet-aware offline flow | Android may be on a pedal network without internet |

## 4. Integration options

### Option 0 — Manual website download (baseline)

The user opens `tone3000.com` in a browser, downloads a `.nam`, then uses the
existing Library file picker.

- **Pros:** zero API work, no key, no terms/design integration beyond a link.
- **Cons:** not "direct"; no tone/model metadata handoff, no one-click upload,
  no attribution in the app, and the user must manage files.
- **Use:** keep as the fallback while the integrated flow is unfinished.

### Option A — Select flow + native download (recommended v1)

The app opens TONE3000's Select flow; TONE3000 returns `tone_id`; the app fetches
tone/models and downloads the selected model.

- **Pros:** least code, matches TONE3000's recommended pattern, broad NAM catalog,
  search/filters/preview handled by TONE3000, free-tier friendly, no secret.
- **Cons:** user leaves the app for the browser; one tone at a time; needs a
  tone-details/model-selection UI; loopback/token storage work.
- **Effort:** 13–19 developer-days.

### Option B — Select + bounded library (phase 2)

After sign-in, add a small in-app library using the explicitly allowed bounded
endpoints: `favorited`, `created`, `downloaded`, `trending`, `latest`. Keep a
persistent "Browse TONE3000" button for the full catalog.

- **Pros:** richer discovery, quick re-download of the user's own/favorite tones,
  satisfies the design requirements' list-view tabs.
- **Cons:** more UI (cards, images, pagination, creator attribution), more API
  calls, and strict "no bulk cache" discipline.
- **Effort:** +5–8 developer-days.

### Option C — Full API / custom search (not v1)

Build the entire tone browser in StompStation using `/tones/search`, `/makes`,
`/tags`, favorites, profiles, etc.

- **Pros:** fully native experience; no browser round trip.
- **Cons:** commercial agreement required for the full API; search is heavily
  rate-limited; large UI and image-loading surface; duplicate effort with
  TONE3000's own catalog.
- **Verdict:** revisit only if TONE3000 approves a commercial/full-API
  integration and the product needs it.

### Option D — Device Authorization (fallback, not primary)

Show a user code and open `https://www.tone3000.com/activate`; poll for tokens.

- **Pros:** no redirect URI, no loopback, works on headless/desktop systems with
  no browser callback; good for a future on-pedal or kiosk integration.
- **Cons:** TONE3000 explicitly says this flow is basic sign-in only and does not
  accept `prompt`; it cannot run Select. The app would then have to build its own
  tone browser/search, which is Option C. It is also intended for products that
  cannot open a browser or receive a redirect, which StompStation can.
- **Verdict:** keep as a fallback/headless option, not the v1 path.

### Option E — Load Tone (later)

Store a `tone_id` alongside a downloaded model or preset. When the user wants to
reload it, run `prompt=load_tone&tone_id=…`; TONE3000 verifies access and offers
a replacement if the tone is private/deleted.

- **Pros:** good "re-download from source" flow; handles removed tones.
- **Cons:** another flow and UI state; not needed for first download.
- **Effort:** +2–3 days after Select is stable.

### Comparison

| Option | Auth UI | Tone browsing | API surface | Terms risk | Effort | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| 0 Manual | TONE3000 website | TONE3000 website | none | low | 0 | Fallback |
| A Select | TONE3000 browser | TONE3000 hosted | minimal | low | 13–19 d | **v1** |
| B Select + library | TONE3000 + app | TONE3000 hosted + app lists | bounded lists | low–medium | +5–8 d | Phase 2 |
| C Full API | app/browser | app | full | high (agreement) | +3–4 wk | Not now |
| D Device auth | app | app | full/search | medium | +2–3 wk | Fallback |
| E Load Tone | TONE3000 browser | TONE3000 hosted | minimal | low | +2–3 d | Later |

## 5. Recommended design

### 5.1 User flow

```text
Amp room NAM lane / Library
  └─ "Browse TONE3000" (T3K mark)
       ├─ first use: partnership splash (full TONE3000 logo + Continue)
       └─ Rust: create PKCE + state, bind 127.0.0.1:<random port>, open browser
            └─ TONE3000 Select flow (format=nam, architecture=2, preview=true)
                 └─ user signs in, browses, picks a tone
                      └─ redirect to http://127.0.0.1:<port>/callback?code&state&tone_id
                           └─ Rust: verify state, exchange code, store refresh token
                                └─ GET /tones/{id} + GET /models
                                     └─ UI: tone details + model selector
                                          ├─ "Save to App"
                                          └─ "Download & upload"
                                               └─ Rust: download model_url (Bearer)
                                                    ├─ cap size, validate .nam
                                                    ├─ save to app library + sidecar
                                                    └─ existing preflight → upload queue
```

The browser shows a small "You can close this tab and return to StompStation"
page after the callback. The app can show an in-app toast when it resumes and
finds the flow complete. On Android the flow opens a Custom Tab with a
back/close control, so the user returns to StompStation without switching apps
manually. The callback is recorded and its code is exchanged only after
StompStation resumes: Android can freeze the app and cut its network while
Chrome is in front, so exchanging it in the background made the token request
fail. For an automatic return with no tap, add a custom-scheme deep link later
(section 5.2).

### 5.2 Auth transport: loopback vs deep link vs embedded browser

| Transport | How | Pros | Cons | Recommendation |
| --- | --- | --- | --- | --- |
| **Loopback + system browser** | Bind `127.0.0.1:<port>`; open authorize URL in the default browser (Android Custom Tab on mobile); receive callback | No redirect registration; works on Linux/Windows/macOS/Android; AppImage-friendly; OAuth-recommended for native apps | User briefly leaves app; listener dies if app is killed; firewall prompts possible | **v1** |
| **Custom scheme deep link** | `stompstation://oauth/callback`; register scheme with TONE3000 and OS | Auto-returns to app; good mobile UX | Extra plugin/config; Linux/Windows registration/AppImage caveats; Tauri deep-link plugin docs require Rust 1.90 vs the workspace's 1.89 MSRV; custom scheme must be registered | Phase 2, if needed |
| **Embedded webview** | Second `WebviewWindow` with `on_navigation` intercept | Stays in app; persistent browser session | Desktop straightforward; Android needs an extra `TauriActivity`/manifest setup; must isolate the webview from app IPC; more security surface | Optional desktop-only later |
| **Device Authorization** | Show code; user approves on any device | No callback; works headless | Cannot Select; requires custom tone browser; wrong fit for a browser-capable app | Fallback |

The loopback listener should:

- Bind only to `127.0.0.1`, port `0` (OS-assigned), not all interfaces.
- Accept only `GET /callback` (or `/`), parse the query string, and return a
  static HTML page with no reflected query data.
- Enforce a short timeout (e.g. 5 minutes) and close after the first callback.
- Compare `state` before exchanging the code.
- Never log the code or tokens.
- Keep the PKCE verifier and state in memory only.

The system browser is the safest and least invasive choice. TONE3000's own JUCE
reference integration uses the same loopback pattern, and its README explicitly
notes that loopback URIs need no registration.

### 5.3 Rust components

Add a dedicated crate, e.g. `crates/stomp-tone3000`, rather than putting OAuth
and HTTP in `src-tauri`. It can be tested without Tauri and reused by a future
CLI.

Suggested modules:

| Module | Responsibility |
| --- | --- |
| `auth` | PKCE, authorize URL, token exchange, refresh, state checks |
| `loopback` | Bind, accept callback, static response page, timeout |
| `client` | Typed API calls: tone, models, optional user |
| `download` | Bearer download, redirect policy, size cap, validation, atomic save |
| `types` | Lenient serde models for Tone/Model/Token/Error |
| `store` | Download index/sidecars and token-store trait |

Tauri-side integration:

- Add `Tone3000Service` to `AppState` (or a separate managed state) with a
  `Mutex`/async lock around the session and one active flow.
- Commands should return metadata only; the webview never receives tokens.
- Emit progress/state events (`tone3000://flow`, `tone3000://download`) so the
  React UI can stay open while the browser flow completes.
- Reuse `IpcError` with new codes such as `tone3000_auth_required`,
  `tone3000_invalid_grant`, `tone3000_rate_limited`, `tone3000_not_found`,
  `tone3000_model_too_large`, `tone3000_license`, and
  `tone3000_download_failed`.

Proposed commands (names illustrative):

| Command | Purpose |
| --- | --- |
| `tone3000_status` | Configured/connected/expired; optional username |
| `tone3000_begin_select` | Start a Select flow; opens browser; returns immediately |
| `tone3000_cancel_flow` | Close the listener and cancel the pending flow |
| `tone3000_get_tone` | Fetch tone + models for the UI (with selected architecture) |
| `tone3000_download_model` | Download/validate/save one model; optional upload |
| `tone3000_cancel_download` | Cancel an in-flight model download |
| `tone3000_list_downloads` | Read the app-managed library index |
| `tone3000_delete_download` | Delete a saved model and its sidecar |
| `tone3000_sign_out` | Clear tokens; optionally clear account data |

Dependencies:

- `reqwest` with `rustls-tls` (avoid native OpenSSL on Android), `json`, and a
  descriptive `User-Agent`.
- `sha2`, `base64`, and a CSPRNG (`rand`/`getrandom`) for PKCE.
- `url` for authorize/callback handling.
- `serde`/`serde_json`/`thiserror` already fit the workspace style.
- `stomp-upload` for `validate_capture`/`preflight` reuse.
- No TONE3000 secret key anywhere.

### 5.4 Download and storage

Use an app-managed library as the primary destination:

```text
<app_data>/tone3000/
  <tone_id>/
    <model_id>-<sanitized-model-name>.nam
    <model_id>.json          # sidecar: attribution + source metadata
```

Sidecar fields:

```json
{
  "tone_id": 12345,
  "model_id": 67890,
  "tone_title": "…",
  "creator_username": "…",
  "creator_display_name": "…",
  "gear": "amp-cab",
  "format": "nam",
  "license": "t3k",
  "model_name": "…",
  "architecture": "2",
  "content_hash": "nam-content-v1:…",
  "bytes": 294425,
  "downloaded_at": "2026-11-28T…Z",
  "tone_url": "https://www.tone3000.com/tones/…"
}
```

Why a sidecar instead of editing the `.nam`:

- TONE3000 requires preserving creator names, metadata, and license information.
- The `.nam` file's internal `metadata.name` is what the pedal displays.
  Renaming the file does not rename the pedal capture; editing the JSON would
  alter creator metadata and is not acceptable.
- The sidecar lets the app show attribution and license later, and supports
  "View on TONE3000" / re-download.

Other storage rules:

- Primary download goes to app data; optional "Save a copy" uses the existing
  save dialog/SAF bridge.
- On Android, the app data copy is private but persistent; "Save to device"
  copies through the existing cache → content-URI bridge.
- Use unique paths (`tone_id`/`model_id`) to avoid collisions; sanitize names and
  truncate to a safe length.
- Write to a `.part` file, validate, then atomically rename. Delete `.part` on
  failure/cancel.
- Cap the response size (e.g. 8 MiB for NAM, with a separately chosen cap if IRs
  are supported) and abort early if the `Content-Length` exceeds it. HTTP
  transfer compression can make `Content-Length` smaller than the decoded file,
  so enforce the cap on bytes actually read as well. The 1 MiB pedal slot is a
  separate compatibility check.
- Do not store `model_url`; it may be a short-lived signed redirect. Store
  `tone_id`/`model_id` and re-fetch when needed.

### 5.5 Upload integration

Reuse the existing preflight/upload path:

1. After download, call `validate_capture(UploadKind::Nam, bytes)` to catch
   malformed models before saving/uploading.
2. If the user chose "Download & upload", run the same preflight used by the
   Library (`slot`, overwrite warning, target list). Do not invent a second
   upload command.
3. Default target by tone gear:
   - `amp`, `amp-cab` → `nam_amp`
   - `pedal`, `outboard`, `experimental` → `nam_drive`
   - let the user override; `cab`/`space` may be either.
4. If the user is in the Amp room, default to the active NAM list and the first
   free slot; show the same overwrite confirmation if occupied.
5. After upload, optionally select the new model in the active NAM lane. This is
   a UI convenience, not required for v1.
6. If no pedal is connected, save to the library and offer "Upload later". Do
   not block browsing/downloading on a device connection.

Compatibility checks before upload:

- NAM > 1 MiB → cannot fit; offer another model/size variant or save only.
- PNAM/VXAMP/other formats → not available from TONE3000; reject with a clear
  message.
- IR → optional phase 2; the app truncates to 2048 samples and expects 48 kHz.
- Duplicate internal name → the existing uploader will report `UploadRejected`;
  show the model name and explain that the pedal already has a capture with that
  display name. Do not rewrite the `.nam` metadata.

### 5.6 UI and branding

Entry points:

- **Amp room, NAM lane:** a compact "TONE3000" button next to the model select,
  carrying the T3K mark. This satisfies the "adding a tone to a signal block"
  entry-point requirement.
- **Library:** a "TONE3000" card/tab next to Models & IRs / Local files, with a
  persistent "Browse TONE3000" button.

Flow UI:

1. **Partnership splash** (first use / signed out): full TONE3000 logo, short
   explanation, "Continue" and "Cancel". Use approved copy; see section 7.
2. **Waiting for TONE3000**: "Complete sign-in and tone selection in your
   browser", with Cancel. Show a "Reopen browser" action if the opener failed.
3. **Tone details**: image, title, gear type, format, creator (username +
   avatar), license, description, "View on TONE3000", model selector.
4. **Model rows**: name, A1/A2, size (if available), compatibility badge
   ("Fits StompStation", "Too large for NAM slot", "IR — 2048 samples"), and
   per-model actions.
5. **Download state**: progress/bytes, cancel; then "Saved to StompStation" or
   "Uploaded to NAM amp slot 07".
6. **TONE3000 downloads list**: saved models with attribution/license, upload,
   save a copy, reveal (desktop), delete.

Branding rules:

- Full TONE3000 logo at entry/first exposure; compact T3K mark in buttons and
  downloaded/loaded rows.
- "Powered by TONE3000" in the TONE3000 tab/panel and in the About/Settings
  section.
- Use official assets from TONE3000's logo ZIP; do not recolor or alter.
- Show creator and license on every tone/model screen; do not strip or hide
  them.
- Render descriptions as text; do not inject HTML. Validate external
  `links`/`tone.url` as `https` and open them with the system browser.
- Do not imply endorsement or an official partnership without written approval.

Tone images/avatars:

- They are served from `https://assets.tone3000.com` in live responses.
- Add that host to `img-src` in `tauri.conf.json` (and optionally
  `https://www.tone3000.com`).
- Handle missing/private images with a T3K placeholder; don't block the flow.

### 5.7 Error handling

| Condition | UX |
| --- | --- |
| Browser closed/no callback | "TONE3000 sign-in was not completed." Retry |
| `state` mismatch | Security error; no token exchange; retry |
| `access_denied` / `canceled=true` | Treat as cancellation, not a failure |
| `canceled=true` with `code` | Exchange, keep tokens, show "No tone selected" |
| Invalid/expired code | "TONE3000 sign-in expired; start again" |
| `invalid_grant` refresh | "TONE3000 session expired; reconnect" |
| 401 after refresh | Retry once, then reconnect |
| 403 (model/tone access) | "This tone is not available to your TONE3000 account" |
| 404 | Tone/model removed; offer Browse again |
| 429 | "TONE3000 is rate-limiting requests; wait and retry" |
| Network/offline | "Connect to the internet to browse TONE3000" |
| Model > 1 MiB | "This model is too large for the StompStation NAM slot" |
| Duplicate name | "The pedal already has a capture with this name" |
| Malformed `.nam` | "TONE3000 returned a file StompStation cannot load" |
| No models | "This tone has no downloadable models" |

### 5.8 Platform notes

**Desktop**

- Keyring is available (Linux Secret Service, macOS Keychain, Windows Credential
  Manager). Store the refresh token/session under service `StompStation`, account
  `tone3000`.
- If keyring is unavailable, keep tokens in memory for the session and tell the
  user they will need to reconnect next launch. Do not silently write plaintext.
- Use the existing `tauri-plugin-opener` to open the system browser.
- Use the existing dialog plugin for "Save a copy" / "Reveal in folder"; remember
  the last folder with `recentPaths`.
- Add the TONE3000 image host to CSP.

**Android**

- `keyring` is not used on Android. Credentials are encrypted with Android
  Keystore AES-GCM and stored as ciphertext in private preferences excluded from
  Android backup/transfer. The same store holds remembered device passwords.
- The app already has `INTERNET`; no new network permission is needed for TONE3000.
- The Select flow opens a Chrome Custom Tab on Android; the callback is served
  by the loopback listener and the tab's back/close control returns to the app.
  The callback code is held in memory and exchanged once the app resumes, so a
  background network freeze cannot break the token request. If the app is
  killed during the browser flow, the callback fails.
- The app data library persists; "Save to device" uses the existing SAF bridge.
- If the phone is on a pedal Wi-Fi network without internet, download first,
  then reconnect to the pedal and upload. Do not require both at once.
- For an automatic return with no back tap, add custom-scheme deep linking in a
  later phase; Tauri's deep-link plugin requires extra manifest/plugin work and a
  Rust 1.90 MSRV bump.

## 6. Security and privacy

### Auth/session

- Use OAuth 2.0 Authorization Code + PKCE (S256); no implicit flow.
- Generate a fresh verifier/state per flow; keep them in memory.
- Verify `state` before exchanging the code; reject mismatches.
- Bind the loopback listener to loopback only; random port; one callback; timeout.
- Do not log authorization codes, tokens, PKCE verifiers, or callback query
  strings. Ensure `copy_diagnostics` redacts them.
- Store only the refresh token/session securely; keep the access token in memory
  where practical.
- Single-flight refresh; retry once on 401; clear on `invalid_grant`.
- On sign-out, delete local tokens and offer to delete TONE3000 downloads/index.
  TONE3000 has no documented revocation endpoint in this API; the user can manage
  access on the TONE3000 site.

### Network

- Use TLS via rustls; set a descriptive User-Agent.
- Validate `model_url`: allow `https`, resolve relative URLs against the API
  base, and do not send the Bearer token to arbitrary hosts.
- Follow a small number of redirects; reqwest strips Authorization on cross-host
  redirects, but enforce a policy/allowlist anyway.
- Set connect/overall timeouts and a response-size cap.
- Treat API JSON as untrusted; parse with `Option` and bounded sizes.

### Files

- Validate `.nam` with `stomp-upload::validate_capture` before upload.
- Write atomically; sanitize paths; never trust the model name as a path.
- Cap download size; reject empty/truncated files.
- Do not execute or interpret model content beyond structural validation.
- Preserve creator/license metadata; store attribution in a sidecar.

### Privacy

- Store only the data needed: tokens, downloaded model files, tone/model IDs,
  names, creator, license, and timestamps. Avoid storing email/bio/links.
- No telemetry or analytics for TONE3000 activity.
- Provide "Clear TONE3000 data" (tokens, index, optional files) and per-file
  delete.
- Explain before the first flow that the user will sign in to TONE3000 in their
  browser and that StompStation never sees the password.

### Threat notes

| Threat | Mitigation |
| --- | --- |
| Malicious local process hits the loopback port | State + PKCE; one-shot listener; bind loopback only |
| Authorization code leaked in logs | Never log query strings; redact diagnostics |
| Token theft from disk | OS keyring/Android Keystore; no plaintext fallback |
| Malicious `model_url` exfiltrates token | Validate host; rely on/force cross-host auth stripping |
| Malicious `.nam` crashes pedal | Existing structural validator + slot/size checks |
| Path traversal via model name | Sanitize and use IDs in paths |
| Huge response exhausts memory | Content-Length/cap + streaming abort |
| XSS via tone metadata | Render as text; don't inject HTML; React escapes by default |
| Replay of callback | Single-use code, state check, short listener lifetime |

## 7. Terms, licensing, and compliance

This section is a practical summary, not legal advice. Confirm with TONE3000
before shipping.

### 7.1 Free tier vs commercial

TONE3000's current terms:

- **Independent developers / non-commercial products (including open source):**
  free, provided the integration cross-promotes TONE3000 and follows the design
  requirements. Allowed: OAuth prompt flows (`select_tone`, `load_tone`) and
  bounded list endpoints (`favorited`, `downloaded`, `created`, `trending`,
  `latest`).
- **Companies and brands / commercial products:** a commercial agreement is
  required; the full API (including search/CRUD) is available under that
  agreement, with TONE3000 review/sign-off before launch.
- **Device Authorization:** intended for products that cannot open a browser or
  receive a redirect; then the app may use search and other endpoints with the
  token.

StompStation is MIT/open source, which likely fits the independent tier. But it
is a companion for commercial hardware (Sonulab StompStation PRO), and a
distributor or paid bundle could change the classification. **Ask TONE3000 in
writing.** If they classify it as commercial, the integration needs an agreement
and design review; the full API may then be an option, but it is not required for
the Select flow.

### 7.2 Allowed API surface for the free tier

Safe for v1:

- Select and Load Tone OAuth flows.
- Fetching the selected tone and its models.
- Downloading individual models the user requests.
- Optionally the bounded list endpoints for phase 2.

Avoid without explicit approval:

- `/tones/search` in a custom browser.
- Favorite/unfavorite and other CRUD endpoints.
- Makes/tags/users taxonomy browsing.
- The partner-only zip endpoint `/tones/{id}/download`.
- Bulk/background sync of favorites, downloads, or catalog pages.

### 7.3 Content rules

- **No bulk download, scraping, mirroring, or catalog caching.** Download one
  model when the user asks. Do not prefetch model files.
- **Per-user authenticated delivery.** Use the user's token; never pool accounts
  or proxy through a StompStation account.
- **Do not redistribute** downloaded content or host it for other users.
- **Preserve creator names, tone metadata, and license information.** Display
  them; don't strip or alter them.
- **Respect licenses.** Show the tone's `license` (T3K, CC variants) and link to
  TONE3000's tone-sharing policy. The user is responsible for compliance.
- **No white-labeling.** TONE3000 browsing/tone delivery must be presented as
  TONE3000, with TONE3000 branding.

### 7.4 Branding and design requirements

| Requirement | Implementation |
| --- | --- |
| Entry point at adding/changing a tone | "Browse TONE3000" in the NAM lane and Library |
| Partnership splash before auth | Logo + explanation + Continue (approved copy) |
| Select-flow authentication | System browser Select flow; TONE3000 handles email code |
| Tone list content (if building lists) | Image, gear title/type, format, creator, TONE3000 branding; Favorites/Created/Downloaded tabs; persistent Browse button |
| Loaded tone in signal chain | T3K mark/image/title where space allows; name-based mapping is fragile, so add this when reliable |
| Tone details | Image, title, gear, format, creator, model selector, description |
| Full logo then T3K mark | Full logo at entry/splash; T3K in compact buttons/blocks |
| Official assets | Use TONE3000's logo ZIP; do not recolor/alter |
| Powered by TONE3000 | Text in the TONE3000 panel and About/Settings |
| Cross-promotion | README/product page link, announcement, social launch, demo |

**Copy nuance:** TONE3000's design requirements suggest "has partnered with
TONE3000" copy. The API terms also say not to imply endorsement or an official
partnership without written approval. StompStation is independent. Use neutral
copy such as "StompStation connects to TONE3000, the library of NAM captures and
IRs…" and "Powered by TONE3000", and ask TONE3000 to approve the final wording.

### 7.5 API key handling

- Request a StompStation-owned publishable key (`t3k_pub_…`); ship it in release
  builds. It identifies the integration but is not a secret. Create it at
  TONE3000 → Settings → API Keys, and register only the redirect URIs actually
  used (loopback needs none).
- Allow a build-time override for forks/contributors
  (`STOMPSTATION_TONE3000_CLIENT_ID`); do not commit a personal key.
- Local testing uses the gitignored `.env.local` at the repository root, or an
  exported `STOMPSTATION_TONE3000_CLIENT_ID`. `scripts/install-local.sh` sources
  `.env.local` before compiling, so the key is embedded in the installed binary.
  CI passes the `TONE3000_CLIENT_ID` repository secret into the desktop and
  Android builds.
- Never ship the `t3k_cs_…` secret; the app is a public client and does not need
  it.
- If the key is revoked or the app is misconfigured, show a clear error rather
  than a generic network failure.

### 7.6 Rate limits and scale

- Default 100 requests/minute; production apps should contact
  `support@tone3000.com`.
- A Select flow uses roughly 3 requests per download after the session is
  established (tone, models, model), plus an occasional token refresh, so
  per-user usage is light, but a shared app key may still hit limits.
- Confirm whether limits are per key, per token, or per IP, and request a
  production limit before a wide release.
- Implement 429 handling with a clear message/backoff; do not hammer retries.

### 7.7 Data deletion

- Provide "Disconnect TONE3000" (tokens) and "Clear TONE3000 downloads"
  (index/files) actions.
- On request, remove the user's stored tokens and TONE3000 metadata; downloaded
  files are user-owned but should be deletable.
- Do not retain analytics or user profile data beyond what the UI needs.

## 8. Model compatibility and limits

| Item | Finding | Design consequence |
| --- | --- | --- |
| NAM A1 | Supported by StompStation (flat WaveNet/LSTM weights) | Show A1 models; can fall back if no A2 |
| NAM A2 | Supported (`SlimmableContainer`/submodels) | Prefer A2 in Select/model list |
| NAM custom | API may expose `custom` | Avoid unless verified on the pedal |
| NAM slot | 1 MiB (`NAM_SLOT_SIZE`) | Check exact bytes before upload; some models won't fit |
| Sample size | 294 KB for one public A2 model | Sizes vary; don't assume all fit |
| PNAM | Not a TONE3000 format | No PNAM download path |
| VXAMP | Not a TONE3000 format | No VXAMP download path |
| IR | TONE3000 has IRs; app truncates to 2048 f32 samples | Optional phase 2; verify sample-rate/truncation |
| Architecture default | Docs say default 2; reference client says omission returns legacy A1+Custom | Pass `architecture` explicitly and test |
| Size metadata | Docs show enum; an observed model payload had `size: null` | Use `Content-Length`/cap and model names; treat size as optional |
| Model names | Internal `metadata.name` controls pedal display name | Duplicate names can be rejected; don't edit metadata |
| Model URL | May be relative and redirect to a signed CDN URL | Resolve, follow, don't forward auth cross-host |
| Content hash | API exposes `content_hash` | Optional dedupe/lookup; don't rely on it for file integrity |

**Recommended UI behavior**

- Fetch A2 models first; if none, fetch A1 (and tell the user).
- Show architecture and size where available; show "Fits / too large" based on
  actual bytes when known.
- If a model is too large, offer "Save anyway" (for use in another NAM host) but
  disable "Upload to StompStation"; suggest choosing another model/size.
- Don't silently substitute a different model.
- For tone details, show `models_count`, `a1_models_count`, `a2_models_count`,
  and `irs_count` if present; they may be the only reliable counts.
- If a tone has no models for the selected architecture, offer the other
  architecture or a different tone.

## 9. Testing and validation plan

### Unit tests

- PKCE known-answer test (verifier → challenge).
- Authorize URL includes the expected params and encodes them once.
- Callback parsing: code/state/tone_id/canceled/error; reject state mismatch.
- Token exchange/refresh request bodies and error mapping.
- Single-flight refresh and one 401 retry.
- Model URL resolution: relative, absolute, redirect, cross-host auth policy.
- Filename sanitization, path construction, atomic write, size cap.
- Sidecar serialization/deserialization; missing/corrupt sidecar handling.
- `validate_capture` integration with a known-good NAM fixture.

### Integration tests

- Mock HTTP server for authorize/token/tone/models/model file; no real network.
- Loopback receiver: spawn, send a GET, assert query captured and response page
  safe; duplicate callback ignored; timeout.
- Download → preflight → simulator upload → read-back, reusing the existing
  simulator.
- Cancellation during download leaves no `.part` and no index entry.
- Rate-limit/403/404/500 responses map to the intended UI errors.

### UI tests

- Splash shows the full logo and Continue/Cancel.
- Waiting state, cancel, retry.
- Tone details render image/title/gear/format/creator/license/model list.
- Model compatibility badges (fits/too large/no models).
- Download progress/cancel; saved/uploaded toasts.
- TONE3000 downloads list; upload/save/delete.
- Error states: offline, expired, canceled, rate-limited, duplicate name.
- Accessibility: keyboard/focus, screen-reader labels, reduced motion.

### Platform/manual validation

- Desktop Linux (AppImage and installed), Windows, macOS: browser opens, loopback
  callback, keyring persistence, save dialog, CSP images.
- Android emulator and physical device: Chrome/Custom Tab, loopback callback,
  Keystore token persistence across restart, SAF save, internet vs pedal Wi-Fi.
- TONE3000 account states: first sign-in, existing session, canceled, expired
  refresh token, revoked access, private/favorited tone, tone with no models,
  A1-only tone, A2-only tone, large model.
- Rate limit behavior with a low limit/mock.
- Security review: no tokens/codes in logs/diagnostics; redirect host policy;
  model validation.

### Test fixtures

- A small valid A1 `.nam`, a valid A2 `.nam`, a malformed stub, and a large
  synthetic file. Use the existing `stomp-upload` tests as the source of truth.
- Do not check real TONE3000 model files into the repo without license clarity;
  use synthetic/owned fixtures.

## 10. Implementation phases and estimates

Estimates assume one developer familiar with the codebase, excluding TONE3000
review/response time.

| Phase | Scope | Estimate |
| --- | --- | --- |
| 0 | Confirm terms/classification/rate limits with TONE3000; get publishable key; Select-flow spike (authorize → callback → token → tone/models/download) | 1–2 days |
| 1 | `stomp-tone3000` crate: PKCE, loopback, token exchange/refresh, client, download, validation, storage; desktop keyring | 3–5 days |
| 2 | Tauri commands/events + first-run splash + waiting state + tone details/model selector | 3–4 days |
| 3 | Download library/index/sidecars + save/export + upload preflight/queue integration + offline flow | 3–4 days |
| 4 | Android Keystore token store + Android SAF/network validation + branding/CSP + tests/docs | 3–4 days |
| **v1 total** | | **13–19 days** |
| 5 (optional) | Bounded library (favorites/created/downloaded/trending/latest), IR support, Load Tone, custom-scheme deep link | +5–10 days |

**Definition of done for v1**

- A user can open TONE3000 from StompStation, sign in, pick a NAM tone, choose a
  model, and either save it to StompStation or upload it to the pedal.
- Tokens persist securely on desktop and Android; refresh works; sign-out clears
  them.
- The app shows creator/license/TONE3000 branding; no metadata is stripped.
- Models are validated and size-checked before upload; errors are actionable.
- One download = one user action; no catalog mirroring/prefetch.
- Tests cover auth, callback, download, validation, upload, and error paths.
- TONE3000 has confirmed the integration classification and copy/design.

## 11. Risks and open questions

### Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| TONE3000 classifies StompStation as commercial | Medium | Needs agreement/design review; launch delay | Ask before building the UI; keep the feature behind a flag |
| Rate limit is per app key and too low at scale | Medium | Downloads fail under load | Confirm with support; request production limit; 429 UX |
| Many A2 models exceed the 1 MiB NAM slot | Medium | Users can't upload popular tones | Show compatibility; prefer lite/feather; offer save-only |
| Loopback return UX on Android is awkward/killed | Medium | Auth failures/support load | Test early; add custom scheme if needed |
| Android token storage is weak | Medium | Token theft on rooted/backed-up devices | Android Keystore AES-GCM; ciphertext excluded from backup; no plaintext |
| `model_url`/auth behavior differs for private tones | Low–Medium | Download 401/403 | Spike with public/private/favorited tones; follow documented contract |
| Architecture default hides A2/A1 tones | Medium | Catalog seems empty/outdated | Pass explicit architecture; test both; offer toggle |
| Design copy/logo rejected | Low | Rework before launch | Get approval early; use official assets |
| Model metadata name collides on pedal | Medium | Upload rejected | Clear error; don't edit metadata; skip if already present |
| Paid/entitlement-gated tones appear | Low | Download 402/403 | Handle entitlement errors; do not bypass |
| Offline pedal Wi-Fi blocks downloads | Medium | Confusing failures | Download-first workflow; offline library; clear network guidance |
| API v1 changes | Low–Medium | Breakage | Isolate client; lenient parsing; error messages; version pin |

### Open questions

1. Does StompStation qualify as an independent/open-source integration or a
   commercial companion to paid hardware?
2. Is the 100 req/min limit per app key, per user token, or per IP? What
   production limit is available?
3. What exactly does `List Models` return for `model_url` (relative, absolute,
   `r2://`), and does it always redirect to `files.tone3000.com`? Does a Bearer
   token work through the redirect for private tones?
4. Does omitting `architecture` in Select really default to A2, or to legacy
   A1+Custom as the reference client says? Which should StompStation use for its
   A1/A2-capable pedal?
5. What proportion of A2 standard models exceed 1 MiB? Which size labels
   (`lite`, `feather`, `nano`) reliably fit?
6. Does loopback OAuth work reliably on the target Android WebView/Chrome
   versions, including when the app is backgrounded?
7. Is a custom-scheme deep link required for approval/UX, or is system-browser
   loopback acceptable?
8. Which Android secure-storage approach is preferred: in-house Keystore bridge,
   `tauri-plugin-secure-keystore`, or another reviewed plugin?
9. What exact copy/logo placement does TONE3000 approve for an independent
   integration (given the "partnered" vs "no endorsement" tension)?
10. Does TONE3000 allow downloading a tone's model for later offline upload, or
    is that considered caching? (The terms allow user-requested downloads; confirm
    the offline library interpretation.)
11. Are IRs supported for this pedal's 2048-sample slot, and what happens to
    longer TONE3000 IRs?
12. Is there a token revocation endpoint, or is local deletion sufficient for
    sign-out?

## 12. Recommendation and next steps

1. **Confirm terms and scale first.** Email TONE3000 support with the project
   description, expected user count, and the Select-only plan. Ask about
   independent vs commercial classification, production rate limits, and
   approved copy/logo usage.
2. **Run a one-day spike.** Use a throwaway publishable key and a small Rust
   binary to complete a Select flow via loopback, exchange the code, fetch a
   tone/models, and download one model. Record the exact `model_url` shape,
   redirect/auth behavior, model sizes, and A1/A2 counts.
3. **Prototype the loopback + Rust client** in a `stomp-tone3000` crate, with
   mock-server tests. Keep tokens out of the webview.
4. **Build the UI around Select**, not a custom browser: splash, waiting state,
   tone details/model selector, download/upload actions.
5. **Reuse the existing upload path** and add an app-managed download library
   with attribution sidecars.
6. **Add Android Keystore storage and CSP image allowance**, then validate on a
   physical device and an isolated pedal Wi-Fi network.
7. **Ship behind a feature flag** until TONE3000 confirms compliance; keep the
   manual website + file-picker path as a fallback.

Do not ship the integration until the classification, rate limit, branding, and
content-handling expectations are confirmed in writing.

## 13. References

TONE3000:

- API documentation: <https://www.tone3000.com/api>
- API terms: <https://www.tone3000.com/api/terms>
- Terms of service: <https://www.tone3000.com/terms>
- Privacy policy: <https://www.tone3000.com/privacy>
- Tone sharing policy: <https://www.tone3000.com/guides/tone-sharing-guidelines#tone-sharing-policy>
- Logo assets: <https://www.tone3000.com/TONE3000%20Logos.zip>
- Example integrations (MIT): <https://github.com/tone-3000/t3k-api>
  - Electron OAuth/token/model reference:
    `electron/src/main/oauth.ts`, `electron/src/main/tokenStore.ts`,
    `electron/src/renderer/src/tone3000-client.ts`
  - Android WebView/Keystore reference:
    `android/app/src/main/java/com/example/tone3000/t3k/AuthManager.kt`,
    `.../TokenStore.kt`
  - JUCE loopback reference:
    `juce/Source/T3K/LoopbackServer.cpp`, `juce/README.md`

StompStation code:

- `apps/desktop/ui/src/features/library/LibraryView.tsx` — upload/download UI,
  preflight, 1 MiB NAM check, library tabs.
- `apps/desktop/src-tauri/src/actor.rs` — preflight/upload/download actor paths.
- `apps/desktop/src-tauri/src/commands.rs` — current Tauri command surface.
- `crates/stomp-upload/src/lib.rs` — NAM validation, gzip/pad, slot sizes.
- `crates/stomp-protocol/src/lib.rs` — `NAM_SLOT_SIZE` (1 MiB), chunk size.
- `apps/desktop/src-tauri/src/credentials.rs` — desktop keyring; Android stubs.
- `apps/desktop/ui/src/lib/androidFiles.ts` and
  `apps/desktop/src-tauri/gen/android/app/src/main/java/pro/stompstation/desktop/MainActivity.kt`
  — SAF content-URI bridge.
- `apps/desktop/src-tauri/tauri.conf.json` — CSP and plugins.
- `apps/desktop/src-tauri/capabilities/default.json` — capabilities.
- `apps/desktop/ui/src/ipc/client.ts` — typed IPC client.
- `docs/AUTHENTICATION.md` — existing security/token-handling patterns.
- `docs/DEVELOPMENT.md` — architecture and current status.

Tauri:

- Deep linking (platform caveats, Rust 1.90 minimum):
  <https://v2.tauri.app/plugin/deep-linking/>
- Opener: <https://v2.tauri.app/plugin/opener/>
- Multi-window on mobile: <https://v2.tauri.app/learn/mobile-multiwindow/>

## Appendix A — Example authorize URL

```text
https://www.tone3000.com/api/v1/oauth/authorize
  ?client_id=t3k_pub_…
  &redirect_uri=http%3A%2F%2F127.0.0.1%3A49152%2Fcallback
  &response_type=code
  &code_challenge=…
  &code_challenge_method=S256
  &state=…
  &prompt=select_tone
  &format=nam
  &architecture=2
  &preview=true
```

For an embedded browser, add `menubar=true`. For an IR flow, use `format=ir` and
the IR destination. For Load Tone, replace `prompt` with `load_tone` and add
`tone_id`.

## Appendix B — Callback shape

```text
http://127.0.0.1:49152/callback
  ?code=…
  &state=…
  &tone_id=12345
```

Possible variants:

- `canceled=true` with no `code`: user closed before signing in.
- `canceled=true` with `code`: user signed in but did not choose a tone; exchange
  the code and keep the session.
- `error=access_denied`: user declined.
- Missing/mismatched `state`: reject and do not exchange.

## Appendix C — Proposed storage sidecar

```json
{
  "tone_id": 12345,
  "model_id": 67890,
  "tone_title": "Example Tone",
  "creator_username": "example_creator",
  "creator_display_name": "Example Creator",
  "gear": "amp-cab",
  "format": "nam",
  "license": "t3k",
  "model_name": "Example Model",
  "architecture": "2",
  "content_hash": "nam-content-v1:…",
  "bytes": 294425,
  "downloaded_at": "2026-11-28T15:05:00Z",
  "tone_url": "https://www.tone3000.com/tones/…"
}
```

The `.nam` file itself must remain untouched. The sidecar is the app's
attribution/license record and the source for "View on TONE3000" and re-download.
