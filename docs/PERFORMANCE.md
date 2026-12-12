# Performance

Measured baselines for the performance harness. Numbers are host-tagged and
always committed with the commit, firmware and fixture that produced them; a
number without that context is not a baseline.

## Microbench baseline

Criterion microbenchmarks over the committed simulator fixtures:

```bash
cargo bench -p stomp-device --bench snapshot -- --sample-size 10
cargo bench -p stomp-protocol --bench nodes -- --sample-size 10
```

- Fixtures: `fixtures/nodes/simulator-2.4.4.json` (294 nodes) and
  `fixtures/snapshots/simulator-2.4.4.json` (one full 2.4.4 snapshot with
  `input`, `midi` and `auth`, 9 blocks, 52 presets). Both come from the
  deterministic simulator; no live device was used. The bench serialises the
  committed snapshot directly; there is no bench-local fill.
- Bench profile: criterion 0.5, bench profile inherits
  `[profile.release]` (`opt-level = "s"`, `lto = true`, `codegen-units = 1`).
- Sample size 10 (10 measurements per benchmark), criterion default warm-up.
  Medians, not means; the outer bounds of the reported interval were within
  ±1.5% of the median except where noted.
- Commit: benches added on top of `e3fa63a` (task 1 head). This file and the
  benches land in the same commit, so use `git log -- crates/*/benches` to
  resolve the SHA of any given baseline row.

### Snapshot views (`stomp-device`)

| Benchmark | Median | What it covers |
| --- | ---: | --- |
| `library_lists` | 40.0 µs | Four capture lists, slot names, active/used flags, preset `used` cross-references |
| `midi_view` | 201.4 µs | Controller discovery, PC map, link targets, fixed CCs, clock — the most expensive derived view |
| `capabilities` | 2.06 µs | `contains` checks over the store plus one `iter` scan |
| `serialize_snapshot` | 12.2 µs | `serde_json::to_string` of the whole `DeviceSnapshot` (what the UI receives per poll) |

### Node store (`stomp-protocol`)

| Benchmark | Median | What it covers |
| --- | ---: | --- |
| `node_get` | 39.3 ns | Normalised-path lookup in a 294-node `IndexMap` |
| `merge_identical` | 1.27 µs | `merge` of the unchanged router field map (store cloned outside the sample) |
| `merge_changed` | 1.26 µs | `merge` after rotating the router's inner slot list (store cloned outside the sample) |
| `replace_294` | 67.2 µs | `replace_from_pairs` with all 294 browse rows rebuilt (pair clone outside the sample) |

`merge_identical`, `merge_changed` and `replace_294` use `iter_batched`, so the
fixture clone and pair rebuild are setup, not sample time, and both merge
benches use the same lifecycle so they differ only in the merged value. Merging
equal and changed fields currently costs the same (both overwrite map entries);
the split exists to catch a future `merge` that diffs before writing.
`node_get` is ~39 ns and therefore dominated by `IndexMap` hashing, not by the
fixture size.

## Release optimisation level: `"s"` vs `3`

Measured on the host below by temporarily switching `[profile.release]`
`opt-level` between `"s"` (committed) and `3`, rebuilding, and rerunning the
same benches and binaries. The bench profile inherits release, so the criterion
medians move with the setting.

| Benchmark | `opt-level = "s"` | `opt-level = 3` | Delta |
| --- | ---: | ---: | ---: |
| `library_lists` | 40.0 µs | 36.9 µs | −7.8% |
| `midi_view` | 201.4 µs | 180.8 µs | −10.2% |
| `capabilities` | 2.06 µs | 1.12 µs | −45.7% |
| `serialize_snapshot` | 12.2 µs | 5.51 µs | −54.9% |
| `node_get` | 39.3 ns | 38.1 ns | −3.0% |
| `merge_identical` | 1.27 µs | 1.27 µs | +0.1% (noise) |
| `merge_changed` | 1.26 µs | 1.26 µs | −0.1% (noise) |
| `replace_294` | 67.2 µs | 49.5 µs | −26.4% |

Release binaries (`cargo build --release -p stompstation-desktop -p stomp-cli
-p stomp-sim`, stripped per profile):

| Binary | `opt-level = "s"` | `opt-level = 3` | Delta |
| --- | ---: | ---: | ---: |
| `stompstation-desktop` | 11,938,456 B (11.4 MiB) | 17,461,912 B (16.7 MiB) | +46.3% |
| `stomp` (CLI) | 2,250,920 B | 2,807,008 B | +24.7% |
| `stomp-sim` | 667,784 B | 764,736 B | +14.5% |

Cold path, as a proxy while the desktop startup sampler is not yet in the tree
(no X server/Xvfb on this host): `stomp fixture tcp:127.0.0.1:45678` — process
start, TCP connect, full browse, snapshot build, serialise, write. Median of 7:
356.8 ms at `"s"`, 356.1 ms at `3` (−0.2%, transport-bound). Bare process
startup (`stomp` with no arguments): 0.65 ms vs 0.71 ms, inside noise.

**Decision: keep `opt-level = "s"`.** CPU improves materially — up to −55% on
snapshot serialisation and −26% on browse-row replacement, while node-store
merges show no measurable opt-level effect — but the desktop
binary grows 46% (+5.5 MB). The plan gates adoption on staying within a
release-size budget, and no budget is defined in the repository; Android is a
shipping target and builds with the same release profile, so its APK would
carry the larger library, and Android size/cold start were not measured on this
host. Cold start shows no measurable gain here at all. Revisit
`opt-level = 3` once a release-size budget exists and Android size/cold start
have been measured; the table above is the evidence to decide with, and
`docs/superpowers/plans/2026-12-12-performance-harness.md` keeps the gate.

## Harness baseline (2026-12-12)

The microbench numbers above measure library code. The sections below measure
the packaged release app plus the browser-side UI harness. The record is the
committed baseline JSON
[`scripts/perf/baseline/cachyos-x8664/2026-12-12.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12.json);
the raw result files that produced it are git-ignored and are not part of the
repository. A number without that baseline's host, commit and firmware context
is not a baseline.

### Method

- Harness: `scripts/perf/run-desktop.sh` (s1/s2/s3, process-tree sampling),
  `scripts/perf/run-ui.mjs` (real store and views against replayed snapshots),
  `scripts/perf/run-external.sh` (recording proxy), `scripts/perf/run-android.sh`
  (`am start -W` plus `dumpsys` sampling), and
  `scripts/perf/run-hardware-readonly.sh` (read-only guard around s11).
- Desktop binary: release, `custom-protocol`, app version 0.9.6. Build commit
  `6695ae5`; the capture tree was dirty (an unrelated
  `apps/desktop/src-tauri/gen/schemas/acl-manifests.json` modification plus the
  uncommitted harness files). Each result records the live `git_sha`.
- Device: the deterministic 2.4.4 simulator (`target/release/stomp-sim`) over
  `tcp:127.0.0.1:45678`. The one hardware run is USB read-only.
- Display: **no Xvfb on this host.** `run-desktop.sh` fell back to the live
  desktop at `DISPLAY=:0`, so every desktop result is tagged
  `display.shared_desktop: true` and `display.noisy: true`. Treat desktop
  numbers as directional, not isolated baselines.
- Warm-up: s2/s3 begin sampling after `perf:first-snapshot` (emitted by the
  actor when it installs the session, before the UI necessarily paints it); s1
  after `perf:bootstrap-complete` (returned by `get_bootstrap`, before the UI
  opens the connection sheet). These are not first-paint markers. UI scenarios
  re-baseline after view switches and fixture seeding. Android samples after
  `am start -W` returns.
- Statistics: medians throughout, never means. Process samples are 1 s apart
  (n=60 for a 60 s run). Startup spans, UI scenario aggregates and external
  request counts are one observation each (n=1) and are printed by
  `compare.mjs` but do not gate a regression until three samples exist.
- Consolidation: `node scripts/perf/baseline.mjs --scenario NAME=PATH ...`
  copies the medians from the raw JSONs and refuses failed runs. No measurement
  is hand-entered.

### Host

| Field | Value |
| --- | --- |
| Hostname / tag | `cachyos-x8664` / `cachyos-x8664/live-desktop/linux` |
| OS | CachyOS (Linux 7.3.8-1-cachyos, x86_64) |
| CPU | AMD Ryzen 9 7900X 12-Core (24 logical threads) |
| RAM | 62.4 GiB (66,968,293,376 bytes) |
| Rust | rustc 1.100.0, cargo 1.100.0 |
| Display | existing X display `:0`, shared with the live desktop, noisy |
| Commit | `6695ae5` (dirty tree; see Method) |
| App version | 0.9.6 (desktop); Android APK on the emulator is 0.9.3 |
| Firmware | 2.4.4 simulator; see Firmware |

### Firmware

| Target | Firmware | Transport | Read-only |
| --- | --- | --- | --- |
| Desktop s1 | none (no device; probing disabled) | — | n/a |
| Desktop s2/s3 | 2.4.4 | TCP to `stomp-sim` | n/a |
| Android | app-only measurement, no pedal | emulator | n/a |
| Hardware s11 | 2.5.3 | USB `serial:/dev/ttyACM0@115200` | yes (`STOMPSTATION_READONLY=1`) |

The simulator is deterministic and committed as fixtures. The hardware entry is
the pedal's own reported firmware, captured after connect by the read-only run;
the app log is checked for `perf:readonly-on` before the result is accepted.

### Scenarios

| ID | Command (5 s UI / 10 s s1 / 60 s s2-s3 unless noted) | Target | Samples | Status |
| --- | --- | --- | ---: | --- |
| `s1` | `run-desktop.sh --scenario s1 --duration-ms 10000` | no device | 11 | ok |
| `s2` | `run-desktop.sh --scenario s2 --duration-ms 60000` | simulator | 60 | ok |
| `s3` | `run-desktop.sh --scenario s3 --duration-ms 60000 --short` | simulator | 60 | ok |
| `ui:idle` | `run-ui.mjs --scenario idle --duration-ms 5000` | replayed snapshot | 1 | ok |
| `ui:knob-drag` | `run-ui.mjs --scenario knob-drag --duration-ms 5000` | replayed snapshot | 1 | ok |
| `ui:eq-drag` | `run-ui.mjs --scenario eq-drag --duration-ms 5000` | replayed snapshot | 1 | ok |
| `ui:views` | `run-ui.mjs --scenario views --duration-ms 5000` | replayed snapshot | 1 | ok |
| `ui:library-large` | `run-ui.mjs --scenario library-large --duration-ms 5000` | 240-file local library | 1 | ok |
| `external:update` | `run-external.sh --scenario update` | `api.github.com` via proxy | 1 request | ok |
| `android:cold` | `run-android.sh --scenario cold --duration-ms 10000` | Pixel_10_Pro API 37 emulator | 11 | ok |
| `s11:usb` | `run-hardware-readonly.sh --transport usb --target /dev/ttyACM0 --duration-ms 600000` | pedal, firmware 2.5.3 | 588 | ok |

TONE3000 scenarios (`tone-list`, `tone-detail`, `download`) were not run: they
require `STOMPSTATION_TONE3000_CLIENT_ID` and a connected account. Upload,
export, import and download scenarios are not implemented in this harness and
have no baseline (see Upload/download).

### Startup

One observation per launch, in milliseconds from process spawn (desktop) or
from `am start -W` (Android):

| Scenario | Window ready | First snapshot | Bootstrap complete |
| --- | ---: | ---: | ---: |
| `s1` (no device) | 157 | — | 505 |
| `s2` (simulator) | 161 | 516 | 847 |
| `s3` (simulator) | 155 | 511 | 842 |
| `android:cold` | — | — | `am start -W`: total 317, wait 319 |
| `s11:usb` (hardware) | 143 | 589 | 915 |

The desktop markers measure setup milestones, not a usable window. `window-ready`
fires during Tauri setup after the main window is created but before the webview
has loaded content. `first-snapshot` fires in the actor's `install` when it emits
the first snapshot, before the UI has applied or painted it. `bootstrap-complete`
fires inside `get_bootstrap` after synchronous serial-port enumeration returns,
before that response reaches the UI. The extra ~350 ms from `window-ready` to
`bootstrap-complete` on s1 is therefore setup plus bootstrap work (including
the synchronous serial-port enumeration), not a discovered device and not a
rendered connection sheet (`STOMPSTATION_NO_DEVICE=1`; the sheet opens only
after the UI receives the response). On s2/s3 the actor's first snapshot is emitted
~355 ms after the window marker and bootstrap completes another ~330 ms later;
the board paint is not one of these markers. The UI now emits an inert
`performance.mark('stomp:board-painted')` after `BoardView` first paint for
Plan 3; this baseline does not consume it. Android's `TotalTime` is the
platform's cold-start accounting for the activity; `ThisTime` is absent on API
37. These are single observations: a ±30% move is within run-to-run noise for a
cold start and is not gated by `compare.mjs`.

### Idle CPU/memory/network

Desktop process-tree medians over the sampled window:

| Scenario | RSS | PSS | CPU (% one core) | CPU (% machine) | FDs | Threads |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `s1` (10 s, no device) | 591.2 MiB | 330.2 MiB | 0.50% | 0.02% | 174 | 93 |
| `s2` (60 s, just connected) | 612.8 MiB | 350.6 MiB | 4.35% | 0.18% | 171 | 83 |
| `s3` (60 s, idle connected) | 622.2 MiB | 359.7 MiB | 4.23% | 0.18% | 171 | 83 |
| `s11:usb` (600 s, hardware) | 647.9 MiB | 386.3 MiB | 3.53% | 0.15% | 173 | 83 |

Raw KiB medians are in the baseline JSON. RSS includes shared pages; PSS is the
better per-process figure. The 1 s CPU interval is coarse, and a shared live
desktop adds noise, so the s2/s3 CPU figure (~4.2% of one core) is the useful
comparison point, not an absolute claim.

Network is reported as cumulative TCP bytes on open sockets at each sample, so
it dips when sockets close and is not a monotonic counter:

| Scenario | RX median | TX median | What it contains |
| --- | ---: | ---: | --- |
| `s1` | 7,482 B | 1,050 B | launch update check, no device link |
| `s2` | 574,143 B | 1,484 B | launch update check plus simulator browse/snapshot traffic |
| `s3` | 574,142 B | 1,484 B | steady-state simulator link |
| `s11:usb` | 0 B | 0 B | USB serial is not a TCP socket; only the launch update check was seen (max 7,484 B RX) |

The simulator's snapshot traffic dominates RX. The launch GitHub request is
visible in s1 and the first seconds of s2 but is small relative to the
simulator link.

Android cold (10 s after `am start -W`, emulator):

| Metric | Median | Notes |
| --- | ---: | --- |
| PSS | 144.1 MiB | 147,587 KiB |
| RSS | 292.4 MiB | 299,436 KiB |
| Java heap | 13.5 MiB | 13,868 KiB |
| Native heap | 18.0 MiB | 18,448 KiB |
| CPU | 56% | `top` fallback because API 37 `dumpsys cpuinfo` omits the app; includes startup |
| UID RX / TX over 10 s | 18,449 B / 6,050 B | `dumpsys netstats` delta |
| Wakeups / wake locks | 0 / 0 | `batterystats --checkin` delta; zero is the reported value |

The Android CPU number is deliberately the platform-reported percentage from
`top`; it is not comparable to the Linux `cpu_percent_one_core` above.

### Interaction

Browser-side harness, 5 s scenarios, medians are single-run aggregates:

| Scenario | React commits | Commit time | Long tasks | Max long task | DOM nodes | JS heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `ui:idle` | 11 | 308.3 ms | 0 | 0 ms | 1,859 | 27.6 MB |
| `ui:knob-drag` | 227 | 1,558.5 ms | 0 | 0 ms | 1,871 | 27.6 MB |
| `ui:eq-drag` | 101 | 600.7 ms | 0 | 0 ms | 403 | 27.6 MB |
| `ui:views` | 23 | 472.9 ms | 6 | 119 ms | 403 | 27.6 MB |
| `ui:library-large` | 126 | 528.2 ms | 0 | 0 ms | 356 | 27.6 MB |

`commit time` is the sum of React commit durations reported by the harness, not
wall time. The knob drag issues 227 commits over its 8.4 s window and stays
clear of the idle-only commit budget the scenario asserts. `ui:views` is the
only scenario with long tasks (six, worst 119 ms) because it mounts the EQ,
library and board views in sequence; the other scenarios stay under the 50 ms
long-task threshold. Heap is a single post-scenario reading (the value is
identical across runs because the browser reports it coarsely), not a peak or
a leak measurement.

### Upload/download

Not measured. Upload, export, import and download scenarios belong to the
network/memory plan and are not implemented by this harness. No numbers are
recorded here rather than inventing a proxy measurement. The external HTTP
section covers the only network path this harness drives.

### External HTTP

Recording-proxy result for the launch update check:

| Scenario | Host | Requests | Request bytes | Response bytes | Status | Method |
| --- | --- | ---: | ---: | ---: | --- | --- |
| `external:update` | `api.github.com` | 1 | 1,107 | 7,659 | 200 | CONNECT |

The request is a `CONNECT` tunnel; TLS bodies are never decrypted, so request
and response bytes are raw tunnel bytes. A zero count would be inconclusive
because WebKit may bypass `HTTP_PROXY`; this run did observe the expected host.
The About panel and the launch check share the same endpoint, so About counts
would include the launch check and are not isolated.

### Stability

Stability is **not yet measurable in this plan**. The harness does not record
reconnect time, dead-link detection time, poll/browse rate, or snapshot/`device://meters`
event bytes; injecting latency/loss/blackhole/half-open sockets is scoped to the
chaos proxy in Plan 3 Task 7. The observations below are continuity evidence
from the sampled window (the process stayed alive, FDs/threads were stable, and
memory settled), not a stability measurement.

- Desktop `s2` and `s3` each completed 60 samples over the requested window and
  exited on a clean `SIGTERM` (`SIGTERM/wait=143`). No crash, no sampler gap,
  no early stop.
- RSS moves from 406,224 KiB on the first s2 sample to 634,624 KiB at the end
  and 408,188 → 642,156 KiB on s3. The first sample lands at launch, before the
  webview has rendered, so this is warm-up rather than evidence of a leak. The
  steady-state medians (627,468 KiB vs 637,150 KiB) differ by 1.5%, inside the
  noise of a shared desktop. FDs end at 171 and threads at 83 in both runs.
- The 10-minute hardware read-only run is recorded below. Its process-tree
  samples are the longest stability window in this baseline.
- Android `cold` completed 11 samples and reported `status: ok`; PSS moved from
  156,301 KiB at the first sample to 147,336 KiB at the last, i.e. it settled
  rather than grew.

- The hardware `s11:usb` run held a read-only USB session for 600,026 ms and
  produced 588 samples with a clean `SIGTERM` exit. It performed connect,
  browse/poll and `get_snapshot` only; the app log carried `perf:readonly-on`
  at 24 ms and no `perf:readonly-blocked` line.
- That run's RSS settled slowly: 619 MiB at 10 s, 639 MiB at 60 s, 648 MiB at
  300 s and 664 MiB at the end (median 647.9 MiB), with PSS 358 → 403 MiB over
  the same window. FDs and threads were flat from 30 s on (173/83). This is a
  ~4% RSS rise over nine minutes of steady use; it is recorded, not diagnosed
  as a leak. A longer soak is needed before claiming memory stability on
  hardware.

### Before/after summary

The comparison tool was validated against the baseline itself:

```bash
node scripts/perf/compare.mjs --self-test
node scripts/perf/compare.mjs \
  --before scripts/perf/baseline/cachyos-x8664/2026-12-12.json \
  --after  scripts/perf/baseline/cachyos-x8664/2026-12-12.json
```

`SELF-TEST PASSED` (`COMPARE SELF-TEST PASSED` in the tool output), and the
baseline-vs-itself table prints `0.0%` for every one of the 99 shared metric
rows with exit code 0 (including zero-valued metrics, which are `0.0%` rather
than `n/a` when both sides are zero). That is a check of the tool, not a regression
measurement.

For a real before/after: rerun the same scenario(s) on this host with the same
display mode and duration, consolidate both into baselines, and run
`compare.mjs`. Only a change above 25% with at least three samples per side
should fail the comparison; treat everything else as directional.

### Known limitations

- **Shared, noisy display.** Xvfb is not installed on this host. Desktop runs
  used the live `:0` desktop, so absolute CPU/RSS numbers include whatever else
  the desktop did. Compare only runs captured the same way.
- **Single run per scenario.** Startup spans, all five UI scenarios and the
  external request count are n=1. The process-tree metrics (n=60) are the only
  ones with enough samples to gate regressions today.
- **Simulator, not hardware, for s1-s3.** The 2.4.4 simulator is deterministic
  but does not model the pedal's serial/Wi-Fi latency. The hardware read-only
  pass is the only real-device data point.
- **Android APK is older than the source.** The emulator has 0.9.3 installed;
  the repository is 0.9.6. The APK SHA-256 and version are recorded in the
  baseline, so the Android row characterizes 0.9.3, not a fresh build.
- **External traffic is TLS-opaque.** Only CONNECT authority, status and raw
  tunnel bytes are recorded. A WebView that bypasses the proxy would produce a
  false zero.
- **No upload/download baseline.** Those scenario families are not implemented.
- **Stability is not measured.** Reconnect/detection timing, poll/browse rates
  and snapshot/meters event bytes are absent until the Plan 3 Task 7 chaos
  proxy. The Stability section reports process continuity only.
- **Startup markers are not first paint.** `window-ready`, `first-snapshot` and
  `bootstrap-complete` fire during setup/actor install/`get_bootstrap`; the UI's
  `stomp:board-painted` mark exists for Plan 3 and is not in this baseline.
- **Dirty capture tree.** The measured commit is `6695ae5` but the working tree
  carried an unrelated generated-schema modification and the uncommitted
  harness files. Re-capture the baseline after this commit if a clean tree is
  required for release evidence.
- **Microbench caveat carries over:** single host, sample size 10, ±5% is
  noise; the hardware-shaped 694-node fixture is still not benched.
