#!/usr/bin/env node
// Drive the browser-side UI performance harness (apps/desktop/ui/perf.html).
//
// 1. Generates the fixture module from fixtures/snapshots/hardware-2.4.4.json.
// 2. Starts the Vite dev server on port 1429 (strict).
// 3. Runs one scenario against the real store + views and prints JSON metrics.
//
// Exits non-zero when the page throws or a scenario assertion fails. The JSON
// result is printed only after the assertions pass (`status: "ok"`); a failure
// prints `status: "failed"` with a reason and exits 1.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const uiDir = join(repoRoot, 'apps/desktop/ui');
const requireFromUi = createRequire(join(uiDir, 'package.json'));
const { chromium } = requireFromUi('playwright');

const SCENARIOS = ['idle', 'knob-drag', 'eq-drag', 'views', 'library-large'];
const PORT = 1429;
const BASE = `http://127.0.0.1:${PORT}`;

const parseArgs = (argv) => {
  const options = { scenario: null, durationMs: 3000 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--scenario') {
      options.scenario = argv[index + 1];
      index += 1;
    } else if (arg === '--duration-ms') {
      options.durationMs = Number(argv[index + 1]);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!SCENARIOS.includes(options.scenario)) {
    throw new Error(
      `--scenario must be one of ${SCENARIOS.join(', ')} (received ${options.scenario ?? 'nothing'})`,
    );
  }
  if (!Number.isFinite(options.durationMs) || options.durationMs <= 0) {
    throw new Error(`--duration-ms must be a positive number`);
  }
  return options;
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const waitForServer = async (serverLog) => {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/perf.html`);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await sleep(200);
  }
  throw new Error(`vite did not serve ${BASE}/perf.html\n${serverLog()}`);
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const round = (value) => Math.round(value * 100) / 100;

// The top-level failure handler needs the scenario name even when the error
// happens after parsing; it is filled in at the start of `run`.
let activeScenario = null;
let activeDurationMs = null;

const run = async () => {
  const { scenario, durationMs } = parseArgs(process.argv.slice(2));
  activeScenario = scenario;
  activeDurationMs = durationMs;

  // 1. Fixture module. Keep stdout clean: only the final JSON belongs there.
  const prepare = execFileSync(
    process.execPath,
    [join(repoRoot, 'scripts/perf/prepare-ui-fixture.mjs')],
    { encoding: 'utf8' },
  );
  process.stderr.write(prepare);

  // 2. Vite dev server, serving perf.html from the UI workspace.
  let serverLog = '';
  const server = spawn(
    process.execPath,
    [
      join(uiDir, 'node_modules/vite/bin/vite.js'),
      '--port',
      String(PORT),
      '--strictPort',
      '--host',
      '127.0.0.1',
    ],
    { cwd: uiDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  server.stdout.on('data', (chunk) => (serverLog += chunk));
  server.stderr.on('data', (chunk) => (serverLog += chunk));

  let browser;
  let localDir;
  try {
    await waitForServer(() => serverLog);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto(`${BASE}/perf.html`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__stompPerf));
    await page.waitForSelector('.board-view');
    await page.evaluate(() => document.fonts.ready);

    const readStats = () => page.evaluate(() => window.__stompPerf.stats());
    const setView = async (view) => {
      await page.evaluate((next) => window.__stompPerf.setView(next), view);
      await page.waitForSelector(`.${view}-view`);
    };

    let scrollMoved = false;
    let dragCheck = null;
    // Scenarios that switch views or warm up an idle loop re-baseline here so
    // the reported commits/duration only cover the work under test.
    let measuredFrom = await readStats();
    let measuredStarted = Date.now();

    if (scenario === 'idle') {
      await page.evaluate(() => window.__stompPerf.startIdle(500));
      await sleep(durationMs);
      await page.evaluate(() => window.__stompPerf.stop());
    } else if (scenario === 'knob-drag') {
      await page.evaluate(() => window.__stompPerf.startIdle(500));
      // Idle-only baseline: the drag gate below must beat this, so idle replay
      // alone cannot satisfy it.
      await sleep(1000);
      const idleBaseline = await readStats();
      const dial = page.locator('.knob__dial').first();
      await dial.waitFor({ state: 'visible' });
      const box = await dial.boundingBox();
      assert(box, 'the first .knob__dial has no bounding box');
      const valueBefore = await dial.getAttribute('aria-valuenow');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const dragStarted = Date.now();
      await page.mouse.move(x, y);
      await page.mouse.down();
      const steps = Math.max(8, Math.round(durationMs / 50));
      for (let step = 1; step <= steps; step += 1) {
        await page.mouse.move(x, y - (step / steps) * 120);
        await sleep(durationMs / steps);
      }
      await page.mouse.up();
      const dragElapsed = Date.now() - dragStarted;
      const dragAfter = await readStats();
      const valueAfter = await dial.getAttribute('aria-valuenow');
      await page.evaluate(() => window.__stompPerf.stop());
      dragCheck = {
        valueChanged:
          valueBefore !== null && valueAfter !== null && valueBefore !== valueAfter,
        dragCommits: dragAfter.commits - idleBaseline.commits,
        idleCommitBudget: Math.ceil(dragElapsed / 500) + 2,
      };
    } else if (scenario === 'eq-drag') {
      await setView('eq');
      const handle = page.locator('.eq-graph__handle').first();
      await handle.waitFor({ state: 'visible' });
      // Re-baseline after the view switch: EqView's own mount must not count
      // towards the drag gate.
      measuredFrom = await readStats();
      measuredStarted = Date.now();
      const valueBefore = await handle.getAttribute('aria-valuenow');
      const box = await handle.boundingBox();
      assert(box, 'the first .eq-graph__handle has no bounding box');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      const steps = Math.max(8, Math.round(durationMs / 50));
      for (let step = 1; step <= steps; step += 1) {
        await page.mouse.move(
          x + (step / steps) * 160,
          y - (step / steps) * 60,
        );
        await sleep(durationMs / steps);
      }
      await page.mouse.up();
      const valueAfter = await handle.getAttribute('aria-valuenow');
      dragCheck = {
        valueChanged:
          valueBefore !== null && valueAfter !== null && valueBefore !== valueAfter,
      };
    } else if (scenario === 'views') {
      const sequence = ['eq', 'library', 'board'];
      const switches = Math.max(4, Math.round(durationMs / 500));
      for (let index = 0; index < switches; index += 1) {
        await setView(sequence[index % sequence.length]);
        await sleep(500);
      }
    } else if (scenario === 'library-large') {
      await setView('library');
      await page.getByRole('button', { name: 'Local files' }).click();
      await page.waitForSelector('.local-library');

      localDir = mkdtempSync(join(tmpdir(), 'stomp-perf-local-'));
      for (let index = 0; index < 240; index += 1) {
        writeFileSync(
          join(localDir, `Capture-${String(index).padStart(3, '0')}.nam`),
          '{}',
        );
      }
      await page
        .locator('input[webkitdirectory]')
        .setInputFiles(localDir);
      await page.waitForFunction(() => {
        const folder = document.querySelector('.local-library__folder');
        return Boolean(folder?.textContent?.includes('240 files'));
      });
      await page.waitForFunction(
        () => document.querySelectorAll('.library-table tbody tr').length > 0,
      );
      await page.waitForSelector('.library-table-wrap');

      // Re-baseline after seeding: the scenario measures the scroll itself.
      const seeded = await readStats();
      const scrollStarted = Date.now();
      const wrap = page.locator('.library-table-wrap');
      const metrics = await wrap.evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      }));
      assert(
        metrics.scrollHeight > metrics.clientHeight,
        'local library table is not scrollable',
      );
      const steps = Math.max(10, Math.round(durationMs / 50));
      const maxTop = metrics.scrollHeight - metrics.clientHeight;
      for (let step = 1; step <= steps; step += 1) {
        await wrap.evaluate(
          (element, top) => element.scrollTo(0, top),
          Math.round((maxTop * step) / steps),
        );
        await sleep(durationMs / steps);
      }
      const scrolled = await wrap.evaluate((element) => element.scrollTop);
      scrollMoved = scrolled > 0;
      const afterScroll = await readStats();
      const metricsOut = {
        scenario,
        commits: afterScroll.commits - seeded.commits,
        commitMs: round(afterScroll.commitMs - seeded.commitMs),
        longTasks: afterScroll.longTasks - seeded.longTasks,
        maxLongTaskMs:
          afterScroll.longTasks - seeded.longTasks > 0
            ? round(afterScroll.maxLongTaskMs)
            : 0,
        heap: afterScroll.heap,
        nodes: afterScroll.nodes,
        durationMs: Date.now() - scrollStarted,
      };
      report(metricsOut, pageErrors, consoleErrors, scrollMoved, scenario, dragCheck);
      return;
    }

    const after = await readStats();
    const metricsOut = {
      scenario,
      commits: after.commits - measuredFrom.commits,
      commitMs: round(after.commitMs - measuredFrom.commitMs),
      longTasks: after.longTasks - measuredFrom.longTasks,
      maxLongTaskMs:
        after.longTasks - measuredFrom.longTasks > 0
          ? round(after.maxLongTaskMs)
          : 0,
      heap: after.heap,
      nodes: after.nodes,
      durationMs: Date.now() - measuredStarted,
    };
    report(metricsOut, pageErrors, consoleErrors, scrollMoved, scenario, dragCheck);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    server.kill('SIGTERM');
    if (localDir) rmSync(localDir, { recursive: true, force: true });
  }
};

const report = (metrics, pageErrors, consoleErrors, scrollMoved, scenario, dragCheck) => {
  if (consoleErrors.length > 0) {
    process.stderr.write(`console errors:\n${consoleErrors.join('\n')}\n`);
  }
  const failures = [];
  if (pageErrors.length > 0) {
    failures.push(`page errors:\n${pageErrors.join('\n')}`);
  }
  if (['idle', 'knob-drag', 'eq-drag'].includes(scenario) && metrics.commits === 0) {
    failures.push(`${scenario} produced zero React commits`);
  }
  if (scenario === 'idle') {
    assert(metrics.commits >= 4, `idle commits ${metrics.commits} < 4`);
    assert(metrics.nodes > 1000, `idle nodes ${metrics.nodes} <= 1000`);
    assert(
      Number.isFinite(metrics.longTasks),
      `longTasks is not numeric: ${metrics.longTasks}`,
    );
  } else if (scenario === 'knob-drag') {
    assert(dragCheck?.valueChanged, 'knob-drag did not change the control value');
    assert(
      dragCheck.dragCommits > dragCheck.idleCommitBudget,
      `knob-drag added ${dragCheck.dragCommits} commits, which does not exceed ` +
        `the idle-only commit budget ${dragCheck.idleCommitBudget}`,
    );
    assert(metrics.commits > 4, `knob-drag commits ${metrics.commits} <= 4`);
  } else if (scenario === 'eq-drag') {
    assert(dragCheck?.valueChanged, 'eq-drag did not change the band value');
    assert(metrics.commits > 0, `${scenario} produced zero React commits`);
  } else if (scenario === 'views') {
    assert(metrics.commits > 0, `${scenario} produced zero React commits`);
  } else if (scenario === 'library-large') {
    assert(scrollMoved, 'local library did not scroll');
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
  // Emit the result only after every assertion passed, so a failed run cannot
  // be mistaken for an `ok` baseline by `baseline.mjs`.
  console.log(
    JSON.stringify({
      ...metrics,
      requestedDurationMs: activeDurationMs,
      status: 'ok',
    }),
  );
};

try {
  await run();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.log(
    JSON.stringify({
      scenario: activeScenario,
      status: 'failed',
      requestedDurationMs: activeDurationMs,
      reason,
    }),
  );
  process.stderr.write(`${reason}\n`);
  process.exitCode = 1;
}
