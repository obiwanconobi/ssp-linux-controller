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
  `fixtures/snapshots/simulator-2.4.4.json` (one full 2.4.4 snapshot, 9 blocks,
  52 presets). Both come from the deterministic simulator; no live device was
  used. Bench-local note: the committed snapshot predates the `input` view, so
  the bench fills it from the node fixture via `input_view` — the payload
  measured is the one the app emits today, and the fixture file itself is
  untouched.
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

## Host

| Field | Value |
| --- | --- |
| OS | CachyOS (Linux 7.3.8-1-cachyos) |
| CPU | AMD Ryzen 9 7900X 12-Core (24 logical threads) |
| RAM | 62 GiB |
| Rust | rustc 1.100.0, cargo 1.100.0 |
| Commit | benched on `e3fa63a` + this task's working tree |
| Firmware | none — simulator fixtures only |

## Known limitations

- Single host, single run, sample size 10. Treat ±5% as noise when comparing
  commits; rerun before claiming a regression.
- The desktop cold start is not measured yet. Task 4's process sampler (startup
  markers via `STOMPSTATION_PERF_LOG`) is the source of record once it lands;
  the CLI cold-path proxy above exists only to check that the optimisation
  level does not help or hurt the end-to-end bring-up.
- `serialize_snapshot` measures the typed `DeviceSnapshot`; the UI receives the
  same payload over Tauri IPC, which adds transport and JSON parsing on the
  frontend (covered by the UI harness, not here).
- The hardware-shaped 694-node fixture is not benched yet; it is generated from
  the simulator plus the committed hardware editor fixture (spec, "criterion
  benches"). Add it before using these numbers to justify store-size changes.
