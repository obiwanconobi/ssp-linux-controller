# Desktop performance harness

Two complementary harnesses measure the frontend and the packaged desktop app:

| Script | Measures |
| --- | --- |
| `run-ui.mjs` (+ `prepare-ui-fixture.mjs`) | Browser-side React/store work against replayed snapshots (long tasks, commits, DOM nodes, heap). |
| `run-desktop.sh` (+ `sample-proc.py`, `summarize-run.py`) | The real Tauri/WebKitGTK release process: startup markers, RSS/PSS, CPU, FDs, threads, context switches, TCP bytes, and the pass/fail gates. |

Both are development tools. The test hooks they rely on are inert unless their
environment variable is set; shipping behaviour does not change.

## Quick start

```bash
# `custom-protocol` embeds the built UI; without it Tauri loads the Vite dev URL.
pnpm --dir apps/desktop/ui build
cargo build --release --features custom-protocol -p stompstation-desktop
cargo build --release -p stomp-sim

python3 scripts/perf/sample-proc.py --self-test
scripts/perf/run-desktop.sh --self-test
scripts/perf/run-desktop.sh --scenario s1 --duration-ms 10000
scripts/perf/run-desktop.sh --scenario s2 --duration-ms 60000
scripts/perf/run-desktop.sh --scenario s3 --short        # 60 s instead of 600 s
python3 scripts/perf/chaos-proxy.py --self-test
scripts/perf/run-chaos.sh --duration-ms 10000            # five link modes + reconnect check
scripts/perf/run-upload.sh --size-mib 2 --kind pnam      # simulator-only upload RSS
```

Results land in `scripts/perf/results/` as `<label>-<UTC timestamp>.json` with
the raw samples next to it as `.jsonl`, plus the app's stderr as `.log`.
`scripts/perf/results/` is git-ignored; commit a copy under `scripts/perf/baseline/`
when a host-tagged baseline is wanted.

## Baselines and comparison

Consolidate the result JSONs into one host-tagged baseline:

```bash
node scripts/perf/baseline.mjs \
  --out scripts/perf/baseline/<host>/<date>.json \
  --scenario s1=scripts/perf/results/s1-....json \
  --scenario s2=scripts/perf/results/s2-....json \
  --scenario ui:idle=/tmp/idle.json \
  --app-version 0.9.6 \
  --note "why this host/run is what it is"
```

`--scenario NAME=PATH` accepts any single raw result (desktop, UI, external or
Android) and copies its medians; it never invents a value. A source must carry
an explicit `"status": "ok"`; a failed run, or a document with no status at
all, is refused. Host/OS/CPU/RAM come from the result's `host` tag plus the
capturing machine, `commit` defaults to `git rev-parse HEAD` (with `dirty`
recorded), and `appVersion` defaults to `apps/desktop/src-tauri/tauri.conf.json`.

Compare two baselines, or two raw results of the same scenario:

```bash
node scripts/perf/compare.mjs --before old.json --after new.json
node scripts/perf/compare.mjs --before old.json --after new.json --allow-mismatch
node scripts/perf/compare.mjs --self-test
```

The script prints a Markdown table with absolute and percentage deltas.
Metrics are compared by **median**, never mean. A metric only gates the exit
code (non-zero) when the change is **more than 25% worse** and each side has at
least **three samples** (`--threshold` changes the percentage). Missing
metrics, zero-valued baselines and single-sample metrics are printed but do not
gate: a 30% move in one startup or UI run is not evidence. A failed scenario is
refused rather than silently compared.

Results that carry scenario arguments must describe the same run: `host.tag`,
`display.mode`, `target`, `firmware` and `requested_duration_ms` are compared
when both sides carry them. A mismatch is refused; `--allow-mismatch` downgrades
it to a prominent warning for a deliberately directional comparison. The UI
result records both `requestedDurationMs` and the actual `durationMs` (the
sampled/measurement span), so a 3 s run is never compared with a 5 s run by
accident.

The baseline schema is `stompstation.perf.baseline/1`:

```json
{
  "schema": "stompstation.perf.baseline/1",
  "host": {"hostname": "...", "tag": "...", "os": "...", "kernel": "...", "cpu_model": "...", "logical_cpus": 24, "ram_bytes": 0, "display": {}},
  "os": "...",
  "cpu": "...",
  "commit": "...",
  "dirty": false,
  "appVersion": "0.9.6",
  "firmware": "2.4.4 (simulator)",
  "capturedAt": "2026-12-12T00:00:00.000Z",
  "scenarios": {
    "s2": {"label": "s2", "schema": "stompstation.perf.desktop/1", "status": "ok", "samples": 60, "metrics": {"rss_kb": {"median": 0, "n": 60}}}
  },
  "notes": []
}
```

The worked baseline for this host is
`scripts/perf/baseline/cachyos-x8664/2026-12-12.json`; `docs/PERFORMANCE.md`
carries the tables and the limitations that apply to those numbers.

## Scenarios

| ID | Scenario | Target | Default duration |
| --- | --- | --- | --- |
| `s1` | Cold start, no device (connection sheet; hardware probing disabled) | none | 10 s |
| `s2` | Cold start, simulator auto-connect over TCP | `tcp:127.0.0.1:45678` | 60 s |
| `s3` | Idle connected | `tcp:127.0.0.1:45678` | 600 s (`--short`: 60 s) |
| `s11` | Hardware read-only (internal; used by `run-hardware-readonly.sh`) | caller-supplied | 600 s |

`run-desktop.sh` starts `target/release/stomp-sim` when the scenario needs it
(and reuses a simulator already listening on the port). `run-chaos.sh` cycles
the five link modes and then drops/restores the proxy link to measure
reconnects. `run-upload.sh` generates a simulator-only PNAM/NAM fixture and
records the CLI's peak RSS. Download/export scenarios remain unavailable.

Mutating scenario names (containing `upload`, `save`, `write`, `import`, or
`delete`) are refused unless the target host is `127.0.0.1`.

## Display selection

The runner prefers an isolated virtual display, then the current desktop:

1. `xvfb-run` if installed (recorded as `display.mode: "xvfb-run"`).
2. `Xvfb` if installed but `xvfb-run` is not: the runner starts it itself
   (`display.mode: "xvfb"`).
3. The existing `DISPLAY`, for example a Wayland session's XWayland `:0`
   (`display.mode: "existing"`).
4. Otherwise the run fails with a clear message; there is no silent skip.

Mode 3 shares the developer's desktop, so measurements are noisier. The result
JSON records `display.shared_desktop`, `display.noisy`, and a host tag
(`host.tag`, e.g. `cachyos/live-desktop/linux`) so those runs are never
mistaken for isolated baselines.

## Test hooks

| Variable | Effect when set | When unset |
| --- | --- | --- |
| `STOMPSTATION_PERF_LOG=1` | Logs `perf:window-ready`, `perf:first-snapshot`, `perf:bootstrap-complete`, `perf:connect-ok`/`perf:connect-error` with epoch-ms timestamps to stderr. `window-ready` fires during Tauri setup after the main window is created but before the webview has loaded content. `first-snapshot` fires in the device actor's `install` when the first snapshot is emitted, before the UI has applied it. `bootstrap-complete` fires inside `get_bootstrap` after synchronous serial-port enumeration returns, before the response reaches the UI. None of these is a first-paint or "board rendered" marker. | No marker output. |
| `STOMPSTATION_CONNECT=<address>` | The Rust setup hook connects once, before the webview bootstraps. `get_bootstrap` returns `perf_connection: true`; the UI adopts the session with `restoreDevice()` and skips its own auto-connect, so there is exactly one device session. | The UI auto-connects as before. |
| `STOMPSTATION_NO_DEVICE=1` | Auto-connect fails immediately instead of probing mDNS/USB/BLE. S1 sets it so a pedal attached to the measurement host is never touched (discovery timing is therefore not part of S1; the cold start and connection sheet still are). | Auto-connect searches as before. |
| `STOMPSTATION_READONLY=1` | Every actor write command is rejected before reaching the device. The actor logs `perf:readonly-on` at startup (even without `STOMPSTATION_PERF_LOG`) and `perf:readonly-blocked` if a write was attempted. | Writes behave normally. |

`STOMPSTATION_READONLY` is only used by `run-hardware-readonly.sh`. The wrapper
verifies the release binary contains that guard string, then fails closed
unless the run's app log contains `perf:readonly-on`; it also fails on
`perf:readonly-blocked`.

The UI separately emits an inert `performance.mark('stomp:board-painted')`
after `BoardView` commits and its first animation frame runs. Plan 3 reads that
mark for a real first-paint number; this plan's baseline does **not** consume it
yet, so do not treat it as a recorded metric.

## `sample-proc.py`

```bash
python3 scripts/perf/sample-proc.py \
  --pid <pid> --duration-ms 60000 --interval-ms 1000 --out run.jsonl
python3 scripts/perf/sample-proc.py --self-test
```

The sampler follows the root pid and all descendants (walking `/proc` for
`PPid`), so shells and `xvfb-run` wrappers are measured as a whole. A crashed
app that is a zombie (still present until its parent reaps it) is treated as
gone. Exit code `3` means the tree disappeared before the requested window;
the JSONL is partial and the summary gate must reject it. One JSON object is
written per sample with exactly these keys:

```json
{"ts_ms":0,"rss_kb":0,"pss_kb":null,"cpu_ticks":0,"children":0,"fds":0,"threads":0,"ctx_switches":0,"net_rx_bytes":0,"net_tx_bytes":0}
```

| Field | Source |
| --- | --- |
| `ts_ms` | Milliseconds since sampling began. |
| `rss_kb` | Sum of `/proc/<pid>/statm` resident pages for the tree. |
| `pss_kb` | Sum of `Pss:` from `/proc/<pid>/smaps_rollup`; `null` when unreadable. |
| `cpu_ticks` | Tree `utime + stime` in `sysconf(_SC_CLK_TCK)` ticks. |
| `children` | Descendant processes, excluding the root. |
| `fds` | Sum of `len(/proc/<pid>/fd)`. |
| `threads` | Tree thread count from `/proc/<pid>/stat`. |
| `ctx_switches` | Voluntary + involuntary context switches from `/proc/<pid>/status`. |
| `net_rx_bytes` / `net_tx_bytes` | Cumulative TCP bytes on sockets owned by the tree, parsed from `ss -tinp`; both `null` when `ss` is unavailable. |

CPU percentage in the result JSON is derived as
`(last cpu_ticks - first cpu_ticks) / CLK_TCK / sampled seconds * 100`, i.e.
percent of one core. `sampled seconds` is the **actual** span covered by the
samples (`duration_ms`, `end_ts_ms - start_ts_ms`), never the requested window;
a run that ended early is rejected, but its CPU figure is still based on what it
actually sampled. The ticks themselves come from `utime + stime` in
`/proc/<pid>/stat` for every process in the tree. Network bytes are cumulative
per open socket, so they dip when sockets close; use them for direction/volume,
not as a monotonic counter.

## Result JSON

`run-desktop.sh` writes `stompstation.perf.desktop/1`:

```json
{
  "schema": "stompstation.perf.desktop/1",
  "scenario": "s2",
  "description": "cold start, simulator auto-connect over TCP",
  "status": "ok",
  "duration_ms": 60028,
  "requested_duration_ms": 60000,
  "target": "tcp:127.0.0.1:45678",
  "simulator": true,
  "device_search": "enabled",
  "display": {"mode": "existing", "value": ":0", "shared_desktop": true, "noisy": true},
  "host": {"hostname": "...", "tag": "host/live-desktop/linux", "os": "...", "kernel": "...", "cpu_model": "...", "load_average_1m_5m_15m": [1, 1, 1]},
  "build": {"binary": "...", "git_sha": "...", "git_dirty": false, "binary_size": 123},
  "startup": {
    "spawn_epoch_ms": 0,
    "markers": {
      "window-ready": {"epoch_ms": 0, "offset_ms": 120},
      "first-snapshot": {"epoch_ms": 0, "offset_ms": 340},
      "bootstrap-complete": {"epoch_ms": 0, "offset_ms": 360}
    },
    "connect": {"address": "tcp:127.0.0.1:45678", "firmware": "2.4.4"}
  },
  "samples": {"count": 61, "jsonl": "s2-....jsonl", "start_ts_ms": 22, "end_ts_ms": 60050, "complete": true},
  "summary": {
    "rss_kb": {"min": 0, "max": 0, "median": 0, "mean": 0, "first": 0, "last": 0},
    "cpu_ticks": {"min": 0, "max": 0, "median": 0, "mean": 0, "first": 0, "last": 0},
    "cpu_percent_one_core": 0,
    "cpu_percent_of_machine": 0,
    "sample_duration_ms": 60000
  },
  "app_log": "s2-....log",
  "exit": "SIGTERM"
}
```

The same `summary` block carries `pss_kb`, `children`, `fds`, `threads`,
`ctx_switches`, `net_rx_bytes`, and `net_tx_bytes`.

`duration_ms` is the **actual sampled span** (`end_ts_ms - start_ts_ms`);
`requested_duration_ms` keeps the scenario/CLI value. `status` is `failed` and
the script exits non-zero when:

- a readiness marker never appears, or no samples are written;
- the sampler reports the tree disappeared before the window
  (`samples.complete: false`, sampler exit 3);
- the sampled span is below 95% of the requested duration (no scenario uses an
  intentional early stop; `STOMPSTATION_ALLOW_EARLY_STOP=1` is the escape hatch
  for future use);
- the main process did not exit via a clean SIGTERM (`SIGTERM/wait=0` or
  `SIGTERM/wait=143`);
- `perf:readonly-blocked` appears in an `s11` run.

A crashed app is therefore recorded as `status: "failed"`, with the partial
span in `duration_ms`, not as an `ok` run that silently met the requested time.

## Hardware read-only run

```bash
scripts/perf/run-hardware-readonly.sh --transport wifi --target 192.168.1.50:80 --duration-ms 600000
scripts/perf/run-hardware-readonly.sh --transport usb --target /dev/ttyACM0 --duration-ms 600000
scripts/perf/run-hardware-readonly.sh --transport ble --target AA:BB:CC:DD:EE:FF --duration-ms 600000
```

Only connect, poll/browse (`get_snapshot`, `refresh`), discovery/scan, and the
snapshot payload are performed. The wrapper prints transport, firmware, and the
policy before launch. The app runs with `STOMPSTATION_READONLY=1`, which is the
single runtime guard: every actor write command is refused before reaching the
device. The wrapper fails closed unless the app log contains `perf:readonly-on`
from startup, and it exits non-zero if `perf:readonly-blocked` appears. Do not
run this against hardware unless the engagement explicitly allows a read-only
run.

## Stability

`run-chaos.sh` records each mode's outcome and proxy byte counts, then runs
`chaos-stability.py` over the loopback simulator: it drops the proxy link,
restores it, and records reconnect latency, FD/thread counts, and RSS. Results
are simulator-only continuity evidence; they are not a hardware link test.
Hardware remains read-only.

## Interpreting the numbers

- Compare only same-host, same-display-mode runs. A live desktop run and an
  Xvfb run are not comparable.
- Treat single runs as directional. CPU at a 1 s interval is coarse; 60 s or
  longer gives useful medians.
- `s1` samples after the `get_bootstrap` command returns with hardware probing
  disabled (`STOMPSTATION_NO_DEVICE=1`), so it measures cold start through
  bootstrap, not Wi-Fi/USB/BLE discovery. The connection sheet opens after that
  response, so its render is not part of the marker. Discovery timing belongs to
  a run on a host with no pedal attached; on this host the pedal lives at
  `/dev/ttyACM0`.
- `s2`/`s3` sample after `perf:first-snapshot`, which the actor emits when it
  installs the session and emits the first snapshot — before the webview has
  necessarily applied or painted it. The startup markers are not first-paint
  measurements; the inert `stomp:board-painted` mark is for Plan 3.
- The app's launch update check (GitHub) runs during a cold start, so `s1`/`s2`
  network bytes include it. Use a longer idle run (`s3`) for steady-state link
  traffic; the simulator's TCP socket dominates `net_rx_bytes`.
- Run one scenario at a time: concurrent runs share the simulator port and the
  desktop session, and would contaminate each other's samples.
