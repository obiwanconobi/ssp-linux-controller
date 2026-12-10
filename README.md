# StompStation

> **Disclaimer:** This is an independent, open-source project. It is not
> affiliated with, endorsed by, or supported by Sonulab. The software may
> contain bugs and is provided “as is”; use it at your own risk, particularly
> when writing to hardware. Review [`docs/DEVICE_SAFETY.md`](docs/DEVICE_SAFETY.md)
> before use.

[![Build and release](https://github.com/obiwanconobi/ssp-linux-controller/actions/workflows/build.yml/badge.svg)](https://github.com/obiwanconobi/ssp-linux-controller/actions/workflows/build.yml)
[![Latest release](https://img.shields.io/github/v/release/obiwanconobi/ssp-linux-controller?display_name=tag&sort=semver)](https://github.com/obiwanconobi/ssp-linux-controller/releases/latest)

Pedalboard-first controller for the **Sonulab StompStation PRO** guitar
multi-effects pedal, built with Rust, Tauri, React, and TypeScript. It connects
over Wi-Fi, Bluetooth LE, or USB, edits the signal chain and block parameters
live, uploads NAM, Parametric NAM (`.pnam`), IR, and legacy VXAMP files, and
keeps a live view of the pedal. The same Rust core and React UI also build as an
Android app.

## Features

- **Live pedalboard.** Connect over Wi-Fi with mDNS discovery, over Bluetooth LE,
  over USB serial, or with a manual `host:port`; parameter and router edits reach
  the pedal immediately.
- **Wi-Fi setup.** Read the pedal's network state and set its SSID and password
  from Settings over USB or Bluetooth, including spaces, punctuation, quotes,
  and accented characters.
- **Full chain editing.** Add, remove, replace, move, and link blocks, toggle
  bypass, and clear the chain. Fixed amp/delay/reverb slots stay protected.
- **Amp room and tone tools.** Dual NAM lanes, standard and Parametric NAM
  models, dual IRs, Global EQ and in-chain parametric EQ, tuner, tempo/tap, and
  preset level.
- **Presets and captures.** Browse and save presets, rename and delete captures,
  export/import preset bundles, and manage NAM A1/A2, PNAM, IR, and VXAMP
  libraries with preflight validation before every upload.
- **TONE3000 integration.** Connect your account, browse popular and latest
  tones, see the tones you uploaded to TONE3000, and download NAM or IR models
  into the app or straight to a pedal slot. Choose your downloads folder, review
  saved models, and delete downloads without leaving the app.
- **Global EQ presets.** Save, recall, and manage reusable four-band curves
  alongside the existing per-block presets.
- **Performance views.** Stage mode, tuner deck, pinned master strip, command
  palette, and keyboard shortcuts for playing rather than clicking.
- **Desktop and Android.** Windows, Linux, and macOS, plus an arm64 Android app
  over Wi-Fi/TCP with responsive phone and tablet layouts.
- **Safety-first writes.** Preflight checks, read-back verification, and
  destructive-action confirmations; a deterministic simulator and demo mode let
  you explore every surface without hardware.
- **Accessible and themeable.** Studio Black, Cream Tolex, British Green, and
  Vox Burgundy themes; WCAG AA scans, keyboard paths for every pointer gesture,
  and reduced motion support.

## Screenshots

Captured at 1440 × 900 from the desktop app connected to a StompStation PRO
over Wi-Fi (firmware 2.5.3). See the [full gallery](docs/SCREENSHOTS.md) for
more views.

| | |
| --- | --- |
| ![Board](docs/screenshots/board.png) | ![Amp room](docs/screenshots/amp-room.png) |
| **Board** — preset rail, full-width chain, focused inspector, pinned master. | **Amp room** — dual NAM lanes, cabinet, EQ preview, A/B compare. |
| ![Global EQ](docs/screenshots/global-eq.png) | ![Library](docs/screenshots/library.png) |
| **Global EQ** — direct-manipulation curve + four numeric band cards. | **Library** — models, IRs, preflight, and the visible upload queue. |
| ![Stage](docs/screenshots/stage.png) | ![Tuner](docs/screenshots/tuner-deck.png) |
| **Stage mode** — glanceable preset, bypass tiles, master, tempo, tuner. | **Tuner deck** — note, cents, frequency, reference, input level. |
| ![Cream theme](docs/screenshots/board-cream.png) | ![TONE3000 settings](docs/screenshots/settings-tone3000.png) |
| **Cream Tolex** — the same layout, a different finish. | **TONE3000 settings** — account session and download folder. |

## Download and install

**Latest release:** [github.com/obiwanconobi/ssp-linux-controller/releases/latest](https://github.com/obiwanconobi/ssp-linux-controller/releases/latest)

Each release page starts with a **Which file do I need?** table for Windows,
Linux, macOS, and Android.

### Desktop

| Platform | Packages |
| --- | --- |
| Windows x64 | NSIS installer (`.exe`) and MSI (`.msi`) |
| Linux x64 | Debian package (`.deb`) and AppImage |
| macOS x64 (Intel) | `.dmg` and zipped `.app` |
| macOS arm64 (Apple Silicon) | `.dmg` and zipped `.app` |

The Linux AppImage is larger than the Windows bundle because it embeds
GTK/WebKitGTK. macOS builds are ad-hoc signed but not notarized, so Gatekeeper
requires right-clicking the app and choosing **Open** (or removing the
quarantine attribute) on first launch.

### Android

For Android 8.0+ on a 64-bit (arm64) phone or tablet.

1. Download `StompStation_<version>_arm64-v8a.apk` from the
   [latest release](https://github.com/obiwanconobi/ssp-linux-controller/releases/latest).
2. Open the APK and allow installs from your browser or file manager if Android
   asks.
3. Launch StompStation and pick your pedal on the same Wi-Fi network, or connect
   over Bluetooth.

[Obtainium](https://github.com/ImranR98/Obtainium) users can add
`https://github.com/obiwanconobi/ssp-linux-controller` as an app and receive
updates automatically. If you installed a locally built debug APK before,
uninstall it once; Android cannot update across signing keys.

### Build from source

See the [development guide](docs/DEVELOPMENT.md#install-locally) for desktop
build and local-install instructions, and [`docs/ANDROID.md`](docs/ANDROID.md)
for the Android toolchain and signing setup.

## Quick start

1. Connect the pedal and your computer or phone to the same Wi-Fi network. On
   desktop you can connect over USB instead; phones can use Bluetooth LE or
   Wi-Fi.
2. Launch StompStation. Desktop scans mDNS for a VoidX device first, then probes
   USB serial ports, then scans Bluetooth; Android scans Wi-Fi and Bluetooth. If
   nothing is found, the connection sheet opens.
3. Choose the discovered device, pick the USB port or Bluetooth pedal, or enter
   a manual `host:port` (the pedal's normal TCP service uses port `8080`).
4. Edits apply to the pedal live. **Save** persists the live chain and
   parameters into the current preset; it stays disabled until something is
   dirty.

To try the app without hardware, launch it with `--demo` (or
`STOMPSTATION_DEMO=1`) to use the in-process simulator. In the browser preview,
`Ctrl/⌘+K` opens the command palette, `1`–`7` switch views, `T` opens the
tuner, and `Space` bypasses the selected block.

The live TONE3000 tab activates when `STOMPSTATION_TONE3000_CLIENT_ID` is set to
a TONE3000 publishable key at build or launch time. Without a key the tab uses
the built-in demo catalog; no TONE3000 request is made. For local installs, copy
`.env.example` to `.env.local`; `scripts/install-local.sh` sources it before
building.

## Hardware safety

Device writes are real. Every release is tested against the simulator and the
project's hardware validation checklist before it is published, and the write
paths are read back and verified. Firmware and device state can still vary, so
read [`docs/DEVICE_SAFETY.md`](docs/DEVICE_SAFETY.md) before your first hardware
write. It documents the tested format and list invariants, the recovery
playbook, and the single soft-brick incident that shaped them. Use scratch slots
for upload testing and keep the pedal's update path available.

## Troubleshooting

- **No device found on launch.** Check that the pedal and computer are on the
  same network, or open the connection sheet and pick the USB port.
  `/dev/ttyACM0` needs the udev rule in
  `packaging/linux/70-stompstation.rules` if access is denied.
- **Wi-Fi connects but commands time out.** Close other clients before
  reconnecting on older firmware; firmware 2.5.3 allows several network readers,
  but writes are not coordinated between clients.
- **Save is disabled.** It enables only when the preset is dirty. A board
  refresh does not clear the dirty flag.
- **Parametric NAM looks empty.** A PNAM block needs an active `pmodel`;
  changing the model rebrowses the editor so its controls appear.
- **Android finds nothing.** Vendor Wi-Fi stacks sometimes block multicast even
  with a MulticastLock. Enter the pedal's IP manually.
- **The router SSID has punctuation or spaces.** Connect over USB or Bluetooth,
  open Settings → Connection → Wi-Fi network, and enter the SSID there. The
  pedal's own keypad, and some older app builds, restrict the character set.

More troubleshooting and simulator instructions are in the
[development guide](docs/DEVELOPMENT.md#troubleshooting).

## Documentation

| Guide | Contents |
| --- | --- |
| [Development guide](docs/DEVELOPMENT.md) | Architecture, project status, build, tests, simulator, release pipeline |
| [Screenshots](docs/SCREENSHOTS.md) | Full gallery of interface and hardware surfaces |
| [Android](docs/ANDROID.md) | Android build, install, signing, local-network notes |
| [Bluetooth LE](docs/BLUETOOTH.md) | BLE protocol, platform setup, no-adapter behavior, hardware checklist |
| [Android UI testing](docs/ANDROID_UI_TESTING.md) | Appium/CDP harness, selectors, extension recipes |
| [Device safety](docs/DEVICE_SAFETY.md) | Read before any hardware write; recovery playbook |
| [Hardware validation](docs/HARDWARE_VALIDATION.md) | Differential results and the hardware checklist |
| [Remaining validation](docs/REMAINING_VALIDATION.md) | The step-by-step remaining hardware pass |
| [Firmware 2.5.3](docs/FIRMWARE_2.5.3.md) | Firmware verification and client-side changes |
| [TONE3000 integration](docs/TONE3000_INTEGRATION.md) | Account auth, bounded catalog lists, downloads, and compliance notes |
| [Legacy Python client](Legacy/README.md) | Original GTK client, protocol reference, and tests |
| [Third-party notices](NOTICE.md) | Dependency licenses and privacy notes |

## Project status

StompStation is in active development. Core flows — gate writes, preset save,
chain editing, Wi-Fi discovery, Parametric NAM editing, and basic NAM
A2/PNAM/IR/VXAMP uploads — have been exercised on firmware 2.4.4 and 2.5.3.
Chain move/link, EQ writes, upload cancel/overwrite paths, physical-phone
Android validation, and long idle polling remain open. The detailed status
matrix, hardware results, and known gaps are in the
[development guide](docs/DEVELOPMENT.md#project-status).

## Legacy Python client

The original GTK4/libadwaita client remains available under [`Legacy/`](Legacy/README.md)
as the protocol reference and a fallback during the port. Nothing in the Tauri
app requires Python at runtime.

## Contributing

Issues and pull requests are welcome. Start with the
[development guide](docs/DEVELOPMENT.md), and run the hardware-free test matrix
before opening a PR. Never run new writes against hardware without reading
[`docs/DEVICE_SAFETY.md`](docs/DEVICE_SAFETY.md) first.

## License

StompStation is [MIT licensed](LICENSE). Third-party dependency licenses and
privacy notes are listed in [`NOTICE.md`](NOTICE.md).
