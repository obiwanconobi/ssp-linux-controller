# Performance

Measured baselines for the performance harness. Numbers are host-tagged and
always committed with the commit, firmware and fixture that produced them; a
number without that context is not a baseline.

For the consolidated before/after report across all three plans, see
[`PERFORMANCE-REPORT.md`](PERFORMANCE-REPORT.md).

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
- **Fixture drift:** `6695ae5` regenerated the snapshot fixture and changed the
  bench to read it directly. The serialized fixture snapshot grew from 6,136 B
  to 21,818 B, so `serialize_snapshot` (and the chain-dependent `midi_view`)
  from the rows below are not comparable to runs on current `HEAD`. See the
  Phase 1 checkpoint for a same-fixture A/B.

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

## Phase 1 checkpoint (2026-12-12, `58d0db9`)

Plan 2 Phase 1 (Tasks 1-9) is the first measured checkpoint after the baseline
above. It covers the change-only snapshot/meters split, the unchanged-revision
UI early-out, single-pass state/view/browse work, the poll and tuner timing
fixes, and hidden-window pacing. No production code changed for this
checkpoint. Results are in the committed
[`scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json);
the raw files are git-ignored.

### Method

```bash
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
scripts/perf/run-desktop.sh --scenario s3 --duration-ms 60000 --short
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario knob-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario eq-drag --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario views --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario library-large --duration-ms 5000
node scripts/perf/run-ui.mjs --scenario idle --duration-ms 10000   # supplementary
scripts/perf/run-external.sh --scenario update
node scripts/perf/compare.mjs \
  --before scripts/perf/baseline/cachyos-x8664/2026-12-12.json \
  --after  scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1.json \
  --allow-mismatch
```

UI scenarios use 5 s to match the committed baseline; the 10 s idle run is
reported separately and is not compared. `--allow-mismatch` is used only
because the committed baseline's top-level firmware string also names the
hardware run (`2.4.4 (simulator); 2.5.3 (usb)`); the s2/s3 target, display and
duration identities match.

Event counts came from two runs through a loopback counting proxy and an
instrumented *copy* of each commit built outside the repository. The only
change was an env-gated line in `Actor::emit` that prints the event name and
serialized payload length; the measured tree is otherwise identical. The
control is `6695ae5` (pre-Phase-1) built and run on the same day as the Phase 1
build.

### Event cadence and payload (`s3`, 60 s idle, simulator)

| Metric | `6695ae5` control | `58d0db9` | Delta |
| --- | ---: | ---: | ---: |
| Poll ticks per minute | 120 | 120 | 0% |
| `device://snapshot` per minute | 120 | 0 (one at connect) | −100% |
| `device://meters` per minute | 0 | 120 | new |
| Snapshot payload | 22,152 B | 22,152 B (connect only) | — |
| Meter payload | — | 44 B | — |
| Steady-state event payload per minute | 2,658,240 B | 5,280 B | −99.8% |
| Device-link TCP (60.7 s) | 1,111,768 B RX / 1,882 B TX | same | 0% |

The proxy counted 30 `browse root` and 120 `read root` commands; a browse tick
also issues a read, so that is 120 poll ticks. The control logged 120 full
snapshots (the install event plus 119 poll snapshots); Phase 1 logged one
install snapshot, one install meters mirror and 119 poll meters events. The
event counts cover the whole app lifetime, so the install event and the final
tick can differ from the proxy window by one. Both builds also emit one
`device://status` at connect (213 B), which the table omits. Device-link bytes
are unchanged because the poll/browse cadence and reads are unchanged: the
saving is local IPC, not wire traffic. These are payload lengths, not Tauri IPC
framing overhead.

### Same-session desktop A/B (`s2`, 60 s)

Because the absolute desktop numbers drifted between the baseline capture and
this checkpoint (see the next table), the primary CPU/RSS comparison is a
rebuild of the pre-Phase-1 commit run under the same desktop state. Its result
is committed as
[`scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1-control.json`](../scripts/perf/baseline/cachyos-x8664/2026-12-12-phase1-control.json):

| Metric | `6695ae5` today | `58d0db9` | Delta |
| --- | ---: | ---: | ---: |
| CPU (% one core) | 30.75% | 26.84% | −12.7% |
| CPU (% machine) | 1.28% | 1.12% | −12.5% |
| RSS median | 689,186 KiB | 669,146 KiB | −2.9% |
| PSS median | 414,906 KiB | 393,414 KiB | −5.2% |
| Context switches | 25,023 | 22,062 | −11.8% |
| FDs / threads | 173 / 83 | 173 / 83 | 0% |
| TCP RX / TX medians | 576,162 / 1,490 B | 576,162 / 1,490 B | 0% |
| Startup `window-ready` / `first-snapshot` / `bootstrap` | 211 / 568 / 935 ms | 202 / 557 / 890 ms | n=1, noise |

Both runs used `DISPLAY=:0` with the shared desktop tagged noisy. The `s3`
Phase 1 run is consistent (27.25% CPU, 668,408 KiB RSS, 20,790 context
switches, identical TCP bytes).

### Committed baseline vs Phase 1 (directional only)

| Metric | 2026-12-12 baseline | Phase 1 | Delta |
| --- | ---: | ---: | ---: |
| CPU (% one core), s2 | 4.35% | 26.84% | +517% |
| CPU (% one core), s3 | 4.23% | 27.25% | +544% |
| RSS median, s2 | 627,468 KiB | 669,146 KiB | +6.6% |
| Context switches, s2 | 2,371 | 22,062 | +830% |
| TCP RX median, s2 | 574,143 B | 576,162 B | +0.4% |

This is **not** a Phase 1 regression and must not be read as one. Rebuilding
`6695ae5` today and running the identical scenario produced 30.75% CPU,
689,186 KiB RSS and 25,023 context switches, i.e. the pre-Phase-1 commit is
already at today's level. The committed baseline's 4.35%/627 MiB were captured
under a different shared-desktop state (the difference is dominated by the
WebKit web process, not the Rust actor; minimizing the window did not remove
it). `compare.mjs` exits 1 on those rows; they are recorded here as a
reproducibility warning, not as a delta. Wire bytes do match (+0.4%), and the
A/B above is the valid CPU/RSS comparison.

### UI interaction (5 s scenarios, n=1)

| Scenario | Commits | Commit time | Long tasks (max) |
| --- | ---: | ---: | ---: |
| `ui:idle` | 11 → 11 | 308.3 → 50.0 ms (−83.8%) | 0 → 0 |
| `ui:knob-drag` | 227 → 229 (+0.9%) | 1,558.5 → 1,650.5 ms (+5.9%) | 0 → 1 (126 ms) |
| `ui:eq-drag` | 101 → 101 | 600.7 → 601.4 ms (+0.1%) | 0 → 0 |
| `ui:views` | 23 → 23 | 472.9 → 495.0 ms (+4.7%) | 6 → 6 (119 → 123 ms) |
| `ui:library-large` | 126 → 126 | 528.2 → 528.1 ms (0%) | 0 → 0 |

Idle commits stay at 11 because the harness deliberately bumps the revision
every tenth tick; the win is the commit time: meter-only ticks now early-out
instead of reverse-mapping a full snapshot. The supplemental 10 s idle run
reported 21 commits, 99.9 ms and no long tasks. The drag, view-switch and
large-library scenarios are unchanged in Phase 1, and the single 126 ms knob
long task is a one-run observation on an unchanged path, so it is not
attributed to this phase. JS heap moved 27.6 → 24.5 MB (−11.2%), but that is
one coarse post-scenario reading, not a leak measurement.

The external update check is unchanged: one `CONNECT` to `api.github.com`, 200,
1,107 B request and 7,658 B response (baseline 1,107 / 7,659 B). It does not
touch the snapshot path.

### View-build benches (same fixture, criterion sample size 10)

| Benchmark | `6695ae5` | `58d0db9` | Delta |
| --- | ---: | ---: | ---: |
| `library_lists` | 41.284 µs | 22.271 µs | −46.1% |
| `midi_view` | 297.18 µs | 175.62 µs | −40.9% |
| `capabilities` | 2.0594 µs | 2.0928 µs | +1.6% (noise) |
| `serialize_snapshot` | 39.819 µs | 40.943 µs | +2.8% (noise) |

These replace the pre-regeneration microbench rows above: 6,136 B → 21,818 B
of fixture snapshot explains the old 12.2 µs `serialize_snapshot` and the old
201.4 µs `midi_view`. Serialisation itself is unchanged, and `capabilities` is
within noise. The two view builds are the Phase 1 win: one MIDI-target index
and one-pass library lists.

### Hidden-window pacing

Hidden windows poll every 5 s with a 30 s browse and emit no snapshot or meters
event; showing the window forces one browse and one full snapshot. This was
verified manually on X11 in Task 9 (`perf:background`, then `perf:foreground`
and `perf:foreground-refresh` 1–2 ms apart). It is **not** measured by this
harness: there is no hidden scenario and no consolidated hidden result.

**Accepted Wayland limitation.** On this host's Wayland session, KWin
minimizes the window compositor-side while GTK/tao and WebKitGTK keep reporting
it visible; the WebView `visibilitychange` bridge is deployed but never fires,
so hidden pacing does not engage under Wayland. The contract works on X11. A
future fix needs a Wayland-specific signal (for example KWin's
active/suspended state) rather than GTK/tao visibility. Do not claim Wayland
coverage.

### Interpretation

- **Material wins:** idle event payload falls from 2.66 MB/min to 5.3 KB/min
  (−99.8%) with the poll cadence unchanged; the same-session desktop A/B shows
  −12.7% CPU, −5.2% PSS and −11.8% context switches; `library_lists` and
  `midi_view` fall 46% and 41%; idle UI commit time falls 84%.
- **No material change:** wire TCP bytes, FDs and threads; knob/eq/views/
  library interactions. Those paths are untouched in Phase 1.
- **Not attributable:** the absolute CPU/RSS/context-switch change against the
  committed baseline, because a rebuild of the baseline commit reproduces the
  shifted numbers; startup markers (n=1); the single knob long task.
- **CI budgets are unchanged.** Keep the 25% / three-sample gate. A future
  checkpoint must run a same-session control when the shared desktop drifts,
  or the tool will report the environment as a regression.

### Limitations

- Shared `:0` desktop, one run per scenario; UI and startup rows are n=1.
- Event counts and payload bytes come from an instrumented build outside the
  repository; they measure payload length, not IPC framing.
- No hidden-window measurement; Wayland hidden pacing is inert (above).
- The desktop binary was rebuilt at `58d0db9` with the committed UI dist; the
  simulator is the deterministic 2.4.4 fixture.

## Phase 2 — UI rendering and startup

Measured on the same `cachyos-x8664` host, shared `:0` display, Phase 2 build
(`a85a0f9` + startup `2c845e1`). Single runs on a noisy desktop; treat as
directional.

| Metric | Plan 1 baseline | Phase 2 | Delta |
|---|---:|---:|---:|
| UI idle commit time (10 s) | 99.9 ms | 31.2 ms | −69% |
| UI idle commits (10 s) | 21 | 20 | −1 (meters still tick) |
| Knob-drag commit time (5 s) | 1494 ms | 1350 ms | −10% |
| Knob-drag commits (5 s) | 228 | 220 | −4% |
| EQ-drag commit time (5 s) | not captured | 604 ms | — |
| EQ-drag long tasks | — | 0 | — |
| S2 one-core CPU (30 s) | baseline run varied 27–31% | 2.36% | not directly comparable (load drift) |
| S2 PSS median | baseline varied | 335 MB | not directly comparable |

What changed: shell selectors now subscribe to primitives (App, StatusBar,
TitleBar, BoardView, PresetRail); the pending Set and sortable context/handle
props are stable so memoised pedal shells actually skip unchanged pedals; the
meter rAF loop no longer restarts on every 2 Hz update; EQ curve paths are
memoised on band values; and the TONE3000 keyring/serial enumeration moved off
the launch path.

Deferred in this phase (documented, not measured): the remaining Knob/PresetRail
row memo work, RAF-throttled EQ drag writes and batched `setEqBands`, ancillary
library/MIDI dialog work, update-check sharing/ETag caching, and the lazy
dialog/icon bundle split. The Wayland `visibilitychange` limitation from Phase 1
still applies (hidden low-cadence works on X11/Windows/macOS only).

## Plan 3 — transport, external HTTP, and transfers

Implemented and test-covered:

- TCP EOF now surfaces as `ConnectionClosed`; a dead socket no longer burns a
  request timeout in a busy loop. Keepalive is 15 s idle / 5 s interval, and
  socket writes have a 3 s deadline.
- Serial writes no longer flush on every command; read timeouts are cached.
- Auto-connect probes candidates by name (no full browse) under a 20 s budget,
  restores a remembered password after the probe, and reports the fully
  refreshed node count. A probe that gets no name answer is rejected instead of
  running a full refresh. Reconnect backoff has jitter, and after three failed
  attempts it rediscovers (DHCP/address change) before restoring the old target
  if discovery fails.
- One mDNS daemon is reused, a failed start is retried, scans exit after the
  first valid pedal plus a 250 ms grace window, and results are deduped. The
  Tauri exit hook awaits `shutdown_discovery`.
- BLE chunk size never exceeds the negotiated payload (MTU 21–22 fixed), and
  scanning is one pass with client-side filtering.
- Android pause fully suspends actor polling, browsing, and reconnects and
  releases the multicast lock; resume reacquires the lock and refreshes.
  Desktop hide keeps the lower-cadence 5 s/30 s policy.
- TONE3000 downloads stream into the destination `.part` file with a 30 s
  idle/response deadline and a streaming size cap. A2 model errors no longer
  silently fall back to A1, and model pages are fetched until a short page.
  Catalog requests are deduped in flight, `5xx` is retryable while `403` is not,
  and flow polling stops when no flow is pending.
- Token refresh is single-flight: only the token that actually failed is
  cleared, a 401/403 from the token endpoint marks the session for reconnect,
  and a transient 5xx stays retryable while keeping the refresh token and the
  session.
- A failed manual connect leaves the current session running instead of
  tearing it down first.
- The frame buffer is capped at 8 MiB and clears its overflow state so one bad
  frame cannot poison later reads; gzip model decode is capped to the slot; IR
  decode stops after 2048 samples; preset-bundle dependencies are moved rather
  than cloned.
- Upload chunks hold raw bytes, not a second hex copy; hex is produced per
  chunk at send time. The padded upload buffer is dropped before chunking and
  progress is coalesced to ~10 Hz. A 2 MiB PNAM measured 22,252 KiB peak RSS
  (`scripts/perf/results/upload-pnam-2mib-20261212T234740Z.json`).

Chaos and stability results (simulator only, release build, 2026-12-12):

| Check | Result |
|---|---|
| Matrix `pass` / `latency` / `loss` | connected and sampled |
| Matrix `blackhole` / `half-open` | refused as expected, no hang |
| Proxy byte accounting | 216,340 bytes target→client in pass mode |
| Reconnect cycles | 10/10 within 30 s bound |
| Reconnect latency | 168–527 ms, median 338 ms |
| FD / thread max during cycles | 241 / 88 |
| Process RSS during cycles | 392–731 MiB (401,908–748,444 KiB) |

`scripts/perf/chaos-proxy.py --self-test` covers all five modes plus SIGTERM.
`scripts/perf/run-chaos.sh --duration-ms N` runs the whole matrix and the
reconnect check. `scripts/perf/run-upload.sh --size-mib 2 --kind pnam` generates
a simulator-only fixture and records peak RSS.

Still open (documented, not claimed): upload preparation and the one-entry
prepared cache are still on the actor thread; preset-upload/streaming-copy work
for preset bundles is not implemented; TONE3000 external traffic was not
re-measured through the recording proxy because it needs an interactive
account; physical Android/phone validation and the full S1–S7 matrix were not
run here. Hardware remains read-only: no write/upload/save/delete/Wi-Fi
scenario was sent to a pedal. The nightly workflow
(`.github/workflows/perf.yml`) records UI replay and desktop simulator
artifacts; it is trend data, not a hard absolute gate.
