#!/usr/bin/env node
// Compare two performance result sets and print a Markdown delta table.
//
// Usage:
//   node scripts/perf/compare.mjs --before <json> --after <json> [--threshold PCT]
//                                  [--allow-mismatch]
//   node scripts/perf/compare.mjs --self-test
//
// Inputs may be a committed baseline (`stompstation.perf.baseline/1`), or a
// single raw result from run-desktop.sh / run-ui.mjs / run-external.sh /
// run-android.sh. Comparison uses medians only; missing metrics are reported
// as ignored, and a zero "before" with a non-zero "after" is `n/a` and never
// gates. Documents that carry scenario arguments (host.tag, display.mode,
// target, firmware, requested_duration_ms) must agree, or the comparison is
// refused. `--allow-mismatch` downgrades that refusal to a prominent warning.
//
// Exit codes:
//   0  no gated regression (or fewer than three samples on either side)
//   1  a metric regressed by more than --threshold percent and both sides
//      carry at least three samples
//   2  usage error, unreadable input, or an invalid baseline document
//
// A metric is only gated when both sides have `n >= 3`. Single-run values
// (startup spans, UI scenario aggregates, external request counts) are still
// printed, but a 30% move in one sample is not evidence of a regression.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_THRESHOLD_PCT = 25;
const MIN_GATED_SAMPLES = 3;
const BASELINE_SCHEMA = 'stompstation.perf.baseline/1';
const BASELINE_REQUIRED_KEYS = [
  'host',
  'os',
  'cpu',
  'commit',
  'appVersion',
  'firmware',
  'scenarios',
];

const isRecord = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

const formatNumber = (value) => {
  if (!finite(value)) return '—';
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
};

const formatPercent = (value) => {
  if (!finite(value)) return 'n/a';
  const rounded = Math.abs(value) < 0.05 ? 0 : value;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)}%`;
};

export const validateBaseline = (doc) => {
  const missing = BASELINE_REQUIRED_KEYS.filter((key) => {
    const value = doc[key];
    return value === undefined || value === null || value === '';
  });
  if (missing.length > 0) {
    throw new Error(
      `baseline is missing required key(s): ${missing.join(', ')}`,
    );
  }
  if (!isRecord(doc.scenarios) || Object.keys(doc.scenarios).length === 0) {
    throw new Error('baseline.scenarios must be a non-empty object');
  }
  if (!isRecord(doc.host) && typeof doc.host !== 'string') {
    throw new Error('baseline.host must be an object or a string');
  }
  return doc;
};

// { name: { median, n } } -> only finite medians survive.
const cleanMetrics = (metrics) => {
  if (!isRecord(metrics)) return {};
  const out = {};
  for (const [name, entry] of Object.entries(metrics)) {
    if (!isRecord(entry) || !finite(entry.median)) continue;
    out[name] = {
      median: entry.median,
      n: finite(entry.n) ? entry.n : 1,
    };
  }
  return out;
};

const scenarioFromMetrics = (label, doc, metrics, metadata = {}) => ({
  label,
  schema: doc.schema ?? null,
  status: doc.status ?? 'ok',
  description: doc.description ?? null,
  samples: metadata.samples ?? null,
  metrics: cleanMetrics(metrics),
  meta: metadata.meta ?? {},
});

const desktopScenario = (doc) => {
  const summary = isRecord(doc.summary) ? doc.summary : {};
  const samples = isRecord(doc.samples) ? doc.samples : {};
  const n = finite(samples.count) ? samples.count : 1;
  const metrics = {};
  const add = (name, entry) => {
    if (isRecord(entry) && finite(entry.median)) {
      metrics[name] = { median: entry.median, n };
    }
  };
  for (const name of [
    'rss_kb',
    'pss_kb',
    'fds',
    'threads',
    'ctx_switches',
    'net_rx_bytes',
    'net_tx_bytes',
  ]) {
    add(name, summary[name]);
  }
  if (finite(summary.cpu_percent_one_core)) {
    metrics.cpu_percent_one_core = {
      median: summary.cpu_percent_one_core,
      n,
    };
  }
  if (finite(summary.cpu_percent_of_machine)) {
    metrics.cpu_percent_of_machine = {
      median: summary.cpu_percent_of_machine,
      n,
    };
  }
  // Startup markers are one observation per process launch.
  const markers = isRecord(doc.startup?.markers) ? doc.startup.markers : {};
  for (const [marker, name] of [
    ['window-ready', 'startup_window_ready_ms'],
    ['first-snapshot', 'startup_first_snapshot_ms'],
    ['bootstrap-complete', 'startup_bootstrap_complete_ms'],
  ]) {
    const offset = markers[marker]?.offset_ms;
    if (finite(offset)) metrics[name] = { median: offset, n: 1 };
  }
  return scenarioFromMetrics(doc.label ?? doc.scenario, doc, metrics, {
    samples: n,
    meta: {
      requested_duration_ms: doc.requested_duration_ms ?? null,
      display: doc.display ?? null,
      target: doc.target ?? null,
      firmware: doc.startup?.firmware ?? null,
    },
  });
};

const uiScenario = (doc) => {
  const metrics = {};
  for (const [name, key] of [
    ['commits', 'commits'],
    ['commit_ms', 'commitMs'],
    ['long_tasks', 'longTasks'],
    ['max_long_task_ms', 'maxLongTaskMs'],
    ['heap_bytes', 'heap'],
    ['dom_nodes', 'nodes'],
    ['window_ms', 'durationMs'],
  ]) {
    if (finite(doc[key])) metrics[name] = { median: doc[key], n: 1 };
  }
  return scenarioFromMetrics(doc.scenario, doc, metrics, {
    samples: 1,
    meta: { requested_duration_ms: doc.requestedDurationMs ?? doc.durationMs ?? null },
  });
};

const externalScenario = (doc) => {
  const metrics = {};
  for (const name of ['requests', 'request_bytes', 'response_bytes']) {
    if (finite(doc[name])) metrics[name] = { median: doc[name], n: 1 };
  }
  return scenarioFromMetrics(`external:${doc.scenario}`, doc, metrics, {
    samples: 1,
  });
};

const androidScenario = (doc) => {
  const summary = isRecord(doc.summary) ? doc.summary : {};
  const samples = isRecord(doc.samples) ? doc.samples : {};
  const n = finite(samples.count) ? samples.count : 1;
  const metrics = {};
  const add = (name, entry) => {
    if (isRecord(entry) && finite(entry.median)) {
      metrics[name] = { median: entry.median, n };
    }
  };
  for (const name of ['pss_kb', 'rss_kb', 'java_heap_kb', 'native_heap_kb']) {
    add(name, summary[name]);
  }
  if (isRecord(summary.cpu_percent) && finite(summary.cpu_percent.median)) {
    metrics.cpu_percent = { median: summary.cpu_percent.median, n };
  }
  for (const [name, entry] of [
    ['cold_total_ms', doc.startup?.cold?.total_ms],
    ['cold_wait_ms', doc.startup?.cold?.wait_ms],
    ['warm_total_ms', doc.startup?.warm?.total_ms],
  ]) {
    if (finite(entry)) metrics[name] = { median: entry, n: 1 };
  }
  const batteryDelta = doc.battery?.delta;
  const networkDelta = doc.network?.delta;
  if (isRecord(batteryDelta)) {
    for (const [name, value] of Object.entries(batteryDelta)) {
      if (finite(value)) metrics[`battery_${name}`] = { median: value, n: 1 };
    }
  }
  if (isRecord(networkDelta)) {
    for (const [name, value] of Object.entries(networkDelta)) {
      if (finite(value)) metrics[`network_${name}`] = { median: value, n: 1 };
    }
  }
  return scenarioFromMetrics(`android:${doc.scenario}`, doc, metrics, {
    samples: n,
    meta: {
      device: doc.device ?? null,
      app: doc.app ?? null,
    },
  });
};

export const normaliseDocument = (doc) => {
  if (!isRecord(doc)) throw new Error('result document is not a JSON object');
  if (doc.schema === BASELINE_SCHEMA) {
    validateBaseline(doc);
    const scenarios = {};
    for (const [key, entry] of Object.entries(doc.scenarios)) {
      if (!isRecord(entry)) {
        throw new Error(`baseline scenario ${key} is not an object`);
      }
      scenarios[key] = {
        label: entry.label ?? key,
        schema: entry.schema ?? null,
        status: entry.status ?? 'ok',
        description: entry.description ?? null,
        samples: entry.samples ?? null,
        metrics: cleanMetrics(entry.metrics),
        meta: isRecord(entry.meta) ? entry.meta : {},
      };
    }
    return { kind: 'baseline', metadata: doc, scenarios };
  }
  if (doc.schema === 'stompstation.perf.desktop/1') {
    return {
      kind: 'desktop',
      metadata: doc,
      scenarios: { [doc.label ?? doc.scenario]: desktopScenario(doc) },
    };
  }
  if (doc.schema === 'stompstation.perf.android/1') {
    return {
      kind: 'android',
      metadata: doc,
      scenarios: { [`android:${doc.scenario}`]: androidScenario(doc) },
    };
  }
  if (doc.schema === 'stompstation.perf.external/1') {
    return {
      kind: 'external',
      metadata: doc,
      scenarios: { [`external:${doc.scenario}`]: externalScenario(doc) },
    };
  }
  if (isRecord(doc) && typeof doc.scenario === 'string' && 'commits' in doc) {
    return {
      kind: 'ui',
      metadata: doc,
      // Matches the `ui:<scenario>` keys baseline.mjs uses, so a raw UI result
      // can be compared against a committed baseline.
      scenarios: { [`ui:${doc.scenario}`]: uiScenario(doc) },
    };
  }
  throw new Error(
    `unrecognised result document (schema ${JSON.stringify(doc.schema ?? null)})`,
  );
};

const firstPresent = (...values) =>
  values.find(
    (value) => value !== undefined && value !== null && value !== '',
  ) ?? null;

const objectMode = (value) => (isRecord(value) ? value.mode ?? null : null);

/**
 * The scenario arguments that make two results comparable. Fields that a
 * document does not carry are left null and are not enforced on that side.
 */
const comparableIdentity = (normalised, scenarioKey) => {
  const doc = normalised.metadata ?? {};
  const scenario = normalised.scenarios[scenarioKey] ?? {};
  const meta = isRecord(scenario.meta) ? scenario.meta : {};
  const host = isRecord(doc.host) ? doc.host : {};
  const startup = isRecord(doc.startup) ? doc.startup : {};
  return {
    'host.tag': firstPresent(host.tag, isRecord(meta.host) ? meta.host.tag : null),
    'display.mode': firstPresent(
      objectMode(doc.display),
      objectMode(meta.display),
      objectMode(host.display),
    ),
    target: firstPresent(doc.target, meta.target),
    firmware: firstPresent(
      meta.firmware,
      startup.firmware,
      typeof doc.firmware === 'string' ? doc.firmware : null,
    ),
    requested_duration_ms: firstPresent(
      doc.requested_duration_ms,
      meta.requested_duration_ms,
      doc.requestedDurationMs,
    ),
  };
};

const COMPARABLE_FIELDS = [
  'host.tag',
  'display.mode',
  'target',
  'firmware',
  'requested_duration_ms',
];

export const compare = (beforeDoc, afterDoc, options = {}) => {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD_PCT;
  if (!finite(threshold) || threshold <= 0) {
    throw new Error('threshold must be a positive number');
  }
  const before = normaliseDocument(beforeDoc);
  const after = normaliseDocument(afterDoc);

  for (const [side, set] of [
    ['before', before],
    ['after', after],
  ]) {
    for (const [key, scenario] of Object.entries(set.scenarios)) {
      if (scenario.status !== 'ok') {
        throw new Error(
          `${side} scenario ${key} has status ${JSON.stringify(scenario.status)}; ` +
            'a failed run cannot be compared',
        );
      }
    }
  }

  const rows = [];
  const regressions = [];
  const unmatchedScenarios = [];
  const unmatchedMetrics = [];
  const mismatches = [];

  for (const [scenarioKey, beforeScenario] of Object.entries(
    before.scenarios,
  )) {
    const afterScenario = after.scenarios[scenarioKey];
    if (!afterScenario) continue;
    const beforeIdentity = comparableIdentity(before, scenarioKey);
    const afterIdentity = comparableIdentity(after, scenarioKey);
    for (const field of COMPARABLE_FIELDS) {
      const beforeValue = beforeIdentity[field];
      const afterValue = afterIdentity[field];
      if (beforeValue === null || afterValue === null) continue;
      if (beforeValue !== afterValue) {
        mismatches.push(
          `${scenarioKey}: ${field} ${JSON.stringify(beforeValue)} -> ${JSON.stringify(afterValue)}`,
        );
      }
    }
  }

  if (mismatches.length > 0 && !options.allowMismatch) {
    throw new Error(
      'comparison documents have different scenario arguments: ' +
        `${mismatches.join('; ')}. Re-run one side with the same host, ` +
        'display mode, target, firmware and duration, or pass --allow-mismatch ' +
        'to compare anyway.',
    );
  }

  for (const [scenarioKey, beforeScenario] of Object.entries(
    before.scenarios,
  )) {
    const afterScenario = after.scenarios[scenarioKey];
    if (!afterScenario) {
      unmatchedScenarios.push(scenarioKey);
      continue;
    }
    const metricNames = [
      ...Object.keys(beforeScenario.metrics),
      ...Object.keys(afterScenario.metrics).filter(
        (name) => !(name in beforeScenario.metrics),
      ),
    ];
    for (const metric of metricNames) {
      const beforeMetric = beforeScenario.metrics[metric];
      const afterMetric = afterScenario.metrics[metric];
      if (!beforeMetric || !afterMetric) {
        unmatchedMetrics.push(`${scenarioKey}/${metric}`);
        continue;
      }
      const delta = afterMetric.median - beforeMetric.median;
      let deltaPct = null;
      if (beforeMetric.median !== 0) {
        deltaPct = (delta / beforeMetric.median) * 100;
      } else if (afterMetric.median === 0) {
        // 0 -> 0 is no change, not an undefined percentage.
        deltaPct = 0;
      }
      const gated =
        finite(deltaPct) &&
        deltaPct > threshold &&
        beforeMetric.n >= MIN_GATED_SAMPLES &&
        afterMetric.n >= MIN_GATED_SAMPLES;
      const row = {
        scenario: scenarioKey,
        metric,
        before: beforeMetric.median,
        after: afterMetric.median,
        delta,
        deltaPct,
        beforeN: beforeMetric.n,
        afterN: afterMetric.n,
        gated,
      };
      rows.push(row);
      if (gated) regressions.push(row);
    }
  }

  for (const scenarioKey of Object.keys(after.scenarios)) {
    if (!(scenarioKey in before.scenarios)) {
      unmatchedScenarios.push(`${scenarioKey} (after only)`);
    }
  }

  rows.sort((left, right) => {
    const scenarioOrder =
      Object.keys(before.scenarios).indexOf(left.scenario) -
      Object.keys(before.scenarios).indexOf(right.scenario);
    if (scenarioOrder !== 0) return scenarioOrder;
    return left.metric.localeCompare(right.metric);
  });

  const lines = [];
  if (mismatches.length > 0) {
    lines.push(
      '> **WARNING: comparison arguments differ.** ' +
        'Treat this comparison as directional only:',
    );
    for (const mismatch of mismatches) {
      lines.push(`> - ${mismatch}`);
    }
    lines.push('');
  }
  lines.push(
    '| Scenario | Metric | Before | After | Delta | Delta % | n before/after | Verdict |',
  );
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const row of rows) {
    const verdict = row.gated ? `**REGRESSION > ${threshold}%**` : '';
    lines.push(
      `| ${row.scenario} | ${row.metric} | ${formatNumber(row.before)} | ` +
        `${formatNumber(row.after)} | ${formatNumber(row.delta)} | ` +
        `${formatPercent(row.deltaPct)} | ${row.beforeN}/${row.afterN} | ${verdict} |`,
    );
  }
  if (rows.length === 0) {
    lines.push('| — | — | — | — | — | — | — | no shared metrics |');
  }
  if (unmatchedScenarios.length > 0) {
    lines.push('');
    lines.push(
      `Scenarios present on only one side (ignored): ${unmatchedScenarios.join(', ')}`,
    );
  }
  if (unmatchedMetrics.length > 0) {
    lines.push(
      `Metrics present on only one side (ignored): ${unmatchedMetrics.join(', ')}`,
    );
  }
  lines.push('');
  if (regressions.length > 0) {
    for (const row of regressions) {
      lines.push(
        `REGRESSION: ${row.scenario} / ${row.metric} ${formatPercent(row.deltaPct)} ` +
          `(${formatNumber(row.before)} -> ${formatNumber(row.after)}, ` +
          `n=${row.beforeN}/${row.afterN})`,
      );
    }
  } else {
    lines.push(
      `No gated regression (threshold ${threshold}%, ` +
        `minimum ${MIN_GATED_SAMPLES} samples per side).`,
    );
  }

  return {
    markdown: `${lines.join('\n')}\n`,
    rows,
    regressions,
    mismatches,
    unmatchedScenarios,
    unmatchedMetrics,
    exitCode: regressions.length > 0 ? 1 : 0,
  };
};

const parseArgs = (argv) => {
  const options = {
    before: null,
    after: null,
    threshold: DEFAULT_THRESHOLD_PCT,
    allowMismatch: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--before') {
      options.before = argv[index + 1];
      index += 1;
    } else if (arg === '--after') {
      options.after = argv[index + 1];
      index += 1;
    } else if (arg === '--threshold') {
      options.threshold = Number(argv[index + 1]);
      index += 1;
    } else if (arg === '--allow-mismatch') {
      options.allowMismatch = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.before || !options.after) {
    throw new Error('--before and --after are both required');
  }
  return options;
};

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error.message}`);
  }
};

const selfTest = () => {
  const baseline = {
    schema: BASELINE_SCHEMA,
    host: { hostname: 'test-host', tag: 'test-host/xvfb/linux' },
    os: 'test-os',
    cpu: 'test-cpu',
    commit: 'deadbeef',
    appVersion: '0.0.0',
    firmware: 'simulator',
    scenarios: {
      s1: {
        label: 's1',
        status: 'ok',
        metrics: {
          rss_kb: { median: 100, n: 5 },
          cpu_percent_one_core: { median: 2, n: 5 },
          startup_window_ready_ms: { median: 120, n: 1 },
        },
      },
      s2: {
        label: 's2',
        status: 'ok',
        metrics: {
          rss_kb: { median: 200, n: 60 },
          zero_baseline: { median: 0, n: 5 },
          only_before: { median: 1, n: 5 },
        },
      },
    },
  };

  // 1. Identical documents: every shared metric is 0.0% and the exit is 0.
  const identical = compare(baseline, structuredClone(baseline));
  assert.equal(identical.exitCode, 0, 'identical baseline must exit 0');
  assert.ok(
    identical.markdown.includes('| 0.0% |'),
    'identical comparison must print 0.0%',
  );
  assert.equal(identical.regressions.length, 0);
  assert.equal(identical.rows.length, 6, 'six shared metrics expected');
  // 0 -> 0 renders as 0.0%, not n/a: the baseline-vs-itself run must not show
  // undefined percentages for legitimately zero metrics.
  assert.ok(
    identical.markdown.includes('| zero_baseline | 0 | 0 | 0 | 0.0% |'),
    'a zero metric must report 0.0% against itself',
  );

  // 2. A 30% regression with five samples on each side: exit 1, metric named.
  const worse = structuredClone(baseline);
  worse.scenarios.s1.metrics.rss_kb.median = 130;
  const regressed = compare(baseline, worse);
  assert.equal(regressed.exitCode, 1, 'a 30% regression must exit 1');
  assert.equal(regressed.regressions.length, 1);
  assert.equal(regressed.regressions[0].metric, 'rss_kb');
  assert.ok(
    regressed.markdown.includes('REGRESSION: s1 / rss_kb +30.0%'),
    'regressed metric must be named',
  );

  // 3. Fewer than three samples never gates, even at +30%.
  const lowSample = structuredClone(baseline);
  lowSample.scenarios.s1.metrics.startup_window_ready_ms.median = 999;
  const lowSampleResult = compare(baseline, lowSample);
  assert.equal(
    lowSampleResult.exitCode,
    0,
    'a single-sample regression must not gate',
  );
  assert.ok(lowSampleResult.markdown.includes('| +732.5% |'));

  // 4. Missing metrics are ignored: the after side drops one metric and adds
  //    another, so the comparison still succeeds with no regression.
  const partial = structuredClone(baseline);
  delete partial.scenarios.s2.metrics.only_before;
  partial.scenarios.s2.metrics.only_after = { median: 5, n: 5 };
  const partialResult = compare(baseline, partial);
  assert.equal(partialResult.exitCode, 0);
  assert.ok(
    partialResult.unmatchedMetrics.includes('s2/only_after'),
    'one-sided metrics must be reported as ignored',
  );

  // 5. Baseline schema is enforced.
  const broken = structuredClone(baseline);
  delete broken.cpu;
  assert.throws(
    () => normaliseDocument(broken),
    /missing required key\(s\): cpu/,
    'a baseline without cpu must be rejected',
  );
  assert.throws(
    () => compare(baseline, { ...structuredClone(baseline), scenarios: {} }),
    /scenarios must be a non-empty object/,
  );

  // 6. A failed scenario is refused rather than silently compared.
  const failedRaw = {
    schema: 'stompstation.perf.desktop/1',
    scenario: 's2',
    label: 's2',
    status: 'failed',
    summary: { rss_kb: { median: 1 } },
    samples: { count: 1 },
  };
  assert.throws(
    () => compare(failedRaw, failedRaw),
    /status "failed"/,
    'a failed run must not be compared',
  );

  // 7. Raw result documents normalise into the same shape as a baseline.
  const rawDesktop = normaliseDocument({
    schema: 'stompstation.perf.desktop/1',
    scenario: 's2',
    label: 's2',
    status: 'ok',
    requested_duration_ms: 60000,
    startup: {
      markers: {
        'window-ready': { offset_ms: 120 },
        'first-snapshot': { offset_ms: 340 },
        'bootstrap-complete': { offset_ms: 360 },
      },
      firmware: '2.4.4',
    },
    samples: { count: 60 },
    summary: {
      rss_kb: { median: 500 },
      pss_kb: { median: 300 },
      cpu_percent_one_core: 4.5,
      cpu_percent_of_machine: 0.2,
      fds: { median: 100 },
      threads: { median: 80 },
    },
  });
  assert.equal(rawDesktop.scenarios.s2.metrics.rss_kb.n, 60);
  assert.equal(rawDesktop.scenarios.s2.metrics.startup_window_ready_ms.n, 1);
  assert.equal(rawDesktop.scenarios.s2.meta.firmware, '2.4.4');

  const rawUi = normaliseDocument({
    scenario: 'idle',
    commits: 11,
    commitMs: 300,
    longTasks: 0,
    maxLongTaskMs: 0,
    heap: 1,
    nodes: 100,
    durationMs: 5000,
  });
  assert.ok(
    rawUi.scenarios['ui:idle'],
    'a raw UI result must use the ui:<scenario> key',
  );

  // 8. Scenario arguments must match. A different host or requested duration
  //    is refused unless --allow-mismatch explicitly downgrades it.
  const otherHost = structuredClone(baseline);
  otherHost.host = { hostname: 'other-host', tag: 'other-host/xvfb/linux' };
  assert.throws(
    () => compare(baseline, otherHost),
    /different scenario arguments: .*host\.tag/,
    'a different host tag must be refused',
  );
  const allowedMismatch = compare(baseline, otherHost, {
    allowMismatch: true,
  });
  assert.equal(allowedMismatch.exitCode, 0);
  assert.ok(
    allowedMismatch.markdown.includes('WARNING: comparison arguments differ'),
    '--allow-mismatch must print a prominent warning',
  );
  assert.equal(allowedMismatch.mismatches.length, 2, 's1 and s2 host tags differ');

  const uiBefore = {
    scenario: 'idle',
    status: 'ok',
    commits: 11,
    commitMs: 300,
    longTasks: 0,
    maxLongTaskMs: 0,
    heap: 1,
    nodes: 100,
    durationMs: 5000,
    requestedDurationMs: 5000,
  };
  const uiAfter = { ...uiBefore, requestedDurationMs: 3000 };
  assert.throws(
    () => compare(uiBefore, uiAfter),
    /requested_duration_ms 5000 -> 3000/,
    'a different requested UI duration must be refused',
  );

  process.stdout.write('COMPARE SELF-TEST PASSED\n');
};

const main = () => {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--self-test') {
    selfTest();
    return;
  }
  const options = parseArgs(argv);
  const result = compare(readJson(options.before), readJson(options.after), {
    threshold: options.threshold,
    allowMismatch: options.allowMismatch,
  });
  process.stdout.write(
    `<!-- ${basename(options.before)} -> ${basename(options.after)} -->\n`,
  );
  process.stdout.write(result.markdown);
  process.exitCode = result.exitCode;
};

// Only run the CLI when this file is the entry point; baseline.mjs imports
// `normaliseDocument` from here.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `compare: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
