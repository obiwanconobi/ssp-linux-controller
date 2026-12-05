# TONE3000 integration — UI mockups

Direction: a **top-level TONE3000 tab at the end of the navigation** that opens
on a **Popular Tones** list, with an explicit **slot picker before downloading**
a `.nam` or `.wav` IR. No TONE3000 upload path.

The app now has the full live client wired: OAuth Select flow via a loopback
callback, bounded trending/latest lists, tone/model lookup, one-model downloads,
local sidecars, and the NAM/IR slot picker. It activates when
`STOMPSTATION_TONE3000_CLIENT_ID` is set to a TONE3000 publishable key. Without
a key, the tab falls back to the demo catalog.

| Screen | File |
| --- | --- |
| TONE3000 tab — popular list | `tone3000-tab.png` |
| Tone details + model picker | `tone-detail-model-picker.png` |
| NAM / IR slot picker | `slot-picker.png` |
| Splash, browser handoff, NAM-lane entry, offline | `flow-states.png` |

Open `mockup.html` for the self-contained version (fonts embedded).

## API assumptions

- The tab uses the authenticated **trending** list on load, with bounded
  pagination. The research doc lists `trending` as an allowed free-tier
  endpoint.
- Initial account connection uses Standard OAuth (no `prompt`); Browse full
  catalog uses the Select flow. This lets login alone reveal the native list.
  Confirm the Standard-flow classification with TONE3000.
- The bounded endpoints return a small curated set. Type filters were removed
  because filtering an already small page fragmented it into near-empty views;
  full catalog filtering stays in TONE3000's browser flow.
- No search endpoint, catalog sync, mirroring or bulk download. “Browse full
  catalog” opens the TONE3000 Select flow in the system browser.

## Decisions in this direction

- TONE3000 is its own top-level view, not a Library sub-tab.
- Default view: **Popular Tones**, with no type-filter row.
- Tone images and creator avatars load from the API when present; the gradient/T3K
  artwork remains the fallback. The Tauri CSP allows
  `https://assets.tone3000.com` and `https://www.tone3000.com` for images.
- Downloading a `.nam` opens a NAM slot picker; downloading a `.wav` IR opens an
  IR slot picker. The selected slot is checked for free space and the pedal size
  limit before the download starts.
- Occupied slots require overwrite confirmation.
- “Save to App” remains available so a phone on the pedal Wi-Fi network can
  download first and upload later.
- The NAM lane keeps a compact T3K entry point with loaded-tone attribution.

T3K marks in the mockup are placeholders; production must use the official
TONE3000 assets and approved copy.
