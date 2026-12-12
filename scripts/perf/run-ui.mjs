#!/usr/bin/env node
// Drive the browser-side UI performance harness (apps/desktop/ui/perf.html).
//
// 1. Generates the fixture module from fixtures/snapshots/hardware-2.4.4.json.
// 2. Starts the Vite dev server on port 1429 (strict).
// 3. Runs one scenario against the real store + views and prints JSON metrics.
//
// Exits non-zero when the page throws or a scenario assertion fails.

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

const run = async () => {
  const { scenario, durationMs } = parseArgs(process.argv.slice(2));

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
    const before = await readStats();
    const started = Date.now();

    if (scenario === 'idle') {
      await page.evaluate(() => window.__stompPerf.startIdle(500));
      await sleep(durationMs);
      await page.evaluate(() => window.__stompPerf.stop());
    } else if (scenario === 'knob-drag') {
      await page.evaluate(() => window.__stompPerf.startIdle(500));
      const dial = page.locator('.knob__dial').first();
      await dial.waitFor({ state: 'visible' });
      const box = await dial.boundingBox();
      assert(box, 'the first .knob__dial has no bounding box');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      const steps = Math.max(8, Math.round(durationMs / 50));
      for (let step = 1; step <= steps; step += 1) {
        await page.mouse.move(x, y - (step / steps) * 120);
        await sleep(durationMs / steps);
      }
      await page.mouse.up();
      await page.evaluate(() => window.__stompPerf.stop());
    } else if (scenario === 'eq-drag') {
      await setView('eq');
      const handle = page.locator('.eq-graph__handle').first();
      await handle.waitFor({ state: 'visible' });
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
            ? round(afterScroll.lastLongTaskMs)
            : 0,
        heap: afterScroll.heap,
        nodes: afterScroll.nodes,
        durationMs: Date.now() - scrollStarted,
      };
      report(metricsOut, pageErrors, consoleErrors, scrollMoved, scenario);
      return;
    }

    const after = await readStats();
    const metricsOut = {
      scenario,
      commits: after.commits - before.commits,
      commitMs: round(after.commitMs - before.commitMs),
      longTasks: after.longTasks - before.longTasks,
      maxLongTaskMs:
        after.longTasks - before.longTasks > 0 ? round(after.lastLongTaskMs) : 0,
      heap: after.heap,
      nodes: after.nodes,
      durationMs: Date.now() - started,
    };
    report(metricsOut, pageErrors, consoleErrors, scrollMoved, scenario);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    server.kill('SIGTERM');
    if (localDir) rmSync(localDir, { recursive: true, force: true });
  }
};

const report = (metrics, pageErrors, consoleErrors, scrollMoved, scenario) => {
  console.log(JSON.stringify(metrics));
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
    assert(metrics.commits > 4, `knob-drag commits ${metrics.commits} <= 4`);
  } else if (scenario === 'eq-drag' || scenario === 'views') {
    assert(metrics.commits > 0, `${scenario} produced zero React commits`);
  } else if (scenario === 'library-large') {
    assert(scrollMoved, 'local library did not scroll');
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
};

try {
  await run();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
