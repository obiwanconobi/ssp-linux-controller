#!/usr/bin/env node
// Consolidate one or more perf result JSONs into a host-tagged baseline.
//
// Usage:
//   node scripts/perf/baseline.mjs --out scripts/perf/baseline/<host>/<date>.json \
//     --scenario s1=scripts/perf/results/s1-....json \
//     --scenario s2=scripts/perf/results/s2-....json \
//     [--scenario ui:idle=/tmp/idle.json] \
//     [--app-version 0.9.6] [--firmware "2.4.4 (simulator)"] \
//     [--note "text"]
//   node scripts/perf/baseline.mjs --self-test
//
// The builder never invents a measurement. Each scenario metrics block is
// copied from the source document's medians (or from an existing summary
// median); a failed source run is refused instead of being recorded as a
// baseline. Host, OS, CPU and RAM come from the result's host tag plus the
// capturing machine; commit comes from the commit each result recorded (with
// git HEAD only as a fallback), and app version from tauri.conf.json.
//
// Output schema: `stompstation.perf.baseline/1`
//   { schema, host, os, cpu, commit, dirty, appVersion, firmware,
//     capturedAt, scenarios, notes }

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { cpus, totalmem, release, type as osType, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { normaliseDocument, validateBaseline } from './compare.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const BASELINE_SCHEMA = 'stompstation.perf.baseline/1';

const isRecord = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/**
 * Every source result must carry an explicit `status: "ok"`. A missing status
 * is not an `ok` run: older or truncated tools printed metrics before their
 * assertions, so the absence of a status must never be accepted as a baseline.
 */
const assertSourceOk = (doc, label) => {
  if (!isRecord(doc) || doc.status !== 'ok') {
    const seen = isRecord(doc) ? JSON.stringify(doc.status ?? null) : 'not an object';
    throw new Error(
      `${label} has status ${seen}; only an explicit "ok" result can be a baseline`,
    );
  }
};

const readDefaultAppVersion = () => {
  const confPath = resolve(
    repoRoot,
    'apps/desktop/src-tauri/tauri.conf.json',
  );
  const conf = readJson(confPath);
  if (typeof conf.version !== 'string' || conf.version.length === 0) {
    throw new Error(`no version field in ${confPath}`);
  }
  return conf.version;
};

const readGit = () => {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();
  const status = execFileSync('git', ['status', '--porcelain'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();
  return { commit, dirty: status.length > 0 };
};

// Prefer the commit each result recorded. Falling back to the builder's HEAD
// could silently label a run with a commit it never ran on.
const deriveGit = (documents, override) => {
  if (override) return { commit: override, dirty: false };
  const recorded = new Map();
  for (const doc of documents) {
    const sha = doc.build?.git_sha ?? doc.build?.source_git_sha;
    if (typeof sha !== 'string' || sha.length === 0) continue;
    const dirty = Boolean(
      doc.build?.git_dirty ?? doc.build?.source_git_dirty ?? false,
    );
    recorded.set(sha, (recorded.get(sha) ?? false) || dirty);
  }
  if (recorded.size === 0) return readGit();
  if (recorded.size > 1) {
    throw new Error(
      `source results were captured on different commits: ${[...recorded.keys()].join(', ')}`,
    );
  }
  const [[commit, dirty]] = [...recorded.entries()];
  return { commit, dirty };
};

const parseArgs = (argv) => {
  const options = {
    out: null,
    scenarios: [],
    appVersion: null,
    firmware: null,
    notes: [],
    commit: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      options.out = argv[index + 1];
      index += 1;
    } else if (arg === '--scenario') {
      const value = argv[index + 1];
      const equals = value?.indexOf('=') ?? -1;
      if (equals <= 0) {
        throw new Error('--scenario must be NAME=PATH');
      }
      options.scenarios.push({
        name: value.slice(0, equals),
        path: value.slice(equals + 1),
      });
      index += 1;
    } else if (arg === '--app-version') {
      options.appVersion = argv[index + 1];
      index += 1;
    } else if (arg === '--firmware') {
      options.firmware = argv[index + 1];
      index += 1;
    } else if (arg === '--commit') {
      options.commit = argv[index + 1];
      index += 1;
    } else if (arg === '--note') {
      options.notes.push(argv[index + 1]);
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.out) throw new Error('--out is required');
  if (options.scenarios.length === 0) {
    throw new Error('at least one --scenario NAME=PATH is required');
  }
  for (const entry of options.scenarios) {
    if (!entry.name || !entry.path) {
      throw new Error('--scenario must be NAME=PATH');
    }
  }
  return options;
};

const deriveHost = (documents) => {
  const tagged = documents.find((doc) => isRecord(doc.host))?.host;
  const display = documents.find((doc) => isRecord(doc.display))?.display;
  const cpuModel =
    (isRecord(tagged) ? tagged.cpu_model : null) ??
    cpus()[0]?.model ??
    'unknown';
  return {
    hostname: (isRecord(tagged) ? tagged.hostname : null) ?? hostname(),
    tag: (isRecord(tagged) ? tagged.tag : null) ?? null,
    os:
      (isRecord(tagged) ? tagged.os : null) ??
      `${osType()} ${release()}`,
    kernel: (isRecord(tagged) ? tagged.kernel : null) ?? release(),
    cpu_model: cpuModel,
    logical_cpus: cpus().length,
    ram_bytes: totalmem(),
    display: display ?? null,
  };
};

const deriveFirmware = (documents, override) => {
  if (override) return override;
  const values = new Map();
  for (const doc of documents) {
    const firmware = doc.startup?.firmware;
    if (typeof firmware === 'string' && firmware.length > 0) {
      const transport = doc.transport ?? 'simulator';
      values.set(`${firmware} (${transport})`, true);
    }
  }
  if (values.size === 0) return 'none (no device connected)';
  return [...values.keys()].join('; ');
};

const buildBaseline = (options) => {
  const sources = options.scenarios.map((entry) => {
    const doc = readJson(entry.path);
    assertSourceOk(doc, entry.path);
    const normalised = normaliseDocument(doc);
    const keys = Object.keys(normalised.scenarios);
    if (keys.length !== 1) {
      throw new Error(
        `${entry.path} normalised to ${keys.length} scenarios; pass raw ` +
          'scenario results, not a pre-existing baseline',
      );
    }
    const scenario = normalised.scenarios[keys[0]];
    if (scenario.status !== 'ok') {
      throw new Error(
        `${entry.path} has status ${JSON.stringify(scenario.status)}; ` +
          'a failed run is not a baseline',
      );
    }
    return { name: entry.name, path: entry.path, doc, scenario };
  });

  const documents = sources.map((source) => source.doc);
  const host = deriveHost(documents);
  const git = deriveGit(documents, options.commit);
  const appVersion = options.appVersion ?? readDefaultAppVersion();

  const scenarios = {};
  for (const source of sources) {
    if (source.name in scenarios) {
      throw new Error(`duplicate scenario name: ${source.name}`);
    }
    const { scenario, doc, path } = source;
    scenarios[source.name] = {
      label: scenario.label,
      schema: scenario.schema,
      status: scenario.status,
      description: scenario.description,
      source: basename(path),
      samples: scenario.samples,
      metrics: scenario.metrics,
      meta: scenario.meta,
      build: isRecord(doc.build) ? doc.build : null,
      device: isRecord(doc.device) ? doc.device : null,
    };
  }

  const baseline = {
    schema: BASELINE_SCHEMA,
    host,
    os: host.os,
    cpu: host.cpu_model,
    commit: git.commit,
    dirty: git.dirty,
    appVersion,
    firmware: deriveFirmware(documents, options.firmware),
    capturedAt: new Date().toISOString(),
    scenarios,
    notes: options.notes,
  };
  validateBaseline(baseline);
  return baseline;
};

const selfTest = () => {
  const fakeDesktop = {
    schema: 'stompstation.perf.desktop/1',
    scenario: 's2',
    label: 's2',
    description: 'cold start, simulator auto-connect over TCP',
    status: 'ok',
    transport: null,
    display: { mode: 'existing', value: ':0', shared_desktop: true },
    host: {
      hostname: 'test-host',
      tag: 'test-host/live-desktop/linux',
      os: 'Linux-test',
      kernel: '7.0.0-test',
      cpu_model: 'Test CPU',
    },
    build: { git_sha: 'deadbeef', git_dirty: true, binary_size: 1 },
    startup: {
      markers: {
        'window-ready': { offset_ms: 100 },
        'first-snapshot': { offset_ms: 300 },
      },
      firmware: '2.4.4',
    },
    samples: { count: 60 },
    summary: {
      rss_kb: { median: 500 },
      cpu_percent_one_core: 4.5,
    },
  };
  const normalised = normaliseDocument(fakeDesktop);
  assert.equal(normalised.scenarios.s2.metrics.rss_kb.median, 500);
  assert.equal(normalised.scenarios.s2.metrics.rss_kb.n, 60);
  assert.equal(
    normalised.scenarios.s2.metrics.startup_window_ready_ms.n,
    1,
  );

  // A baseline must carry host metadata; the schema check rejects a partial
  // document before it can be committed.
  assert.throws(
    () =>
      validateBaseline({
        host: 'test-host',
        os: 'test-os',
        cpu: 'test-cpu',
        commit: 'deadbeef',
        appVersion: '0.0.0',
        scenarios: { s2: { metrics: {} } },
      }),
    /missing required key\(s\): firmware/,
  );

  // A source without an explicit status is not an ok run. A failed run is
  // likewise refused, even when it happens to carry metrics.
  assert.throws(
    () => assertSourceOk({ schema: 'stompstation.perf.desktop/1' }, 'missing.json'),
    /status null; only an explicit "ok"/,
  );
  assert.throws(
    () => assertSourceOk({ status: 'failed' }, 'failed.json'),
    /status "failed"; only an explicit "ok"/,
  );
  assert.doesNotThrow(() => assertSourceOk({ status: 'ok' }, 'ok.json'));

  process.stdout.write('BASELINE SELF-TEST PASSED\n');
};

const main = () => {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--self-test') {
    selfTest();
    return;
  }
  const options = parseArgs(argv);
  const baseline = buildBaseline(options);
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(baseline, null, 2)}\n`);
  process.stderr.write(
    `baseline: wrote ${options.out} (${Object.keys(baseline.scenarios).length} scenarios)\n`,
  );
};

try {
  main();
} catch (error) {
  process.stderr.write(
    `baseline: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
}
