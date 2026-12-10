import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = resolve(process.cwd());
const entry = resolve(root, 'index.html');
if (!existsSync(entry)) {
  console.error('index.html is missing.');
  process.exit(1);
}

const port = process.env.STATE_SMOKE_PORT ?? '4184';
const base = `http://127.0.0.1:${port}`;

// This smoke needs the dev-only `window.__stompTest` hook. Run Vite through its
// JS API so a worktree whose node_modules is a symlink can still load the font
// files from the real node_modules directory (the CLI default fs allow list
// rejects paths outside the project root).
const server = await createServer({
  root,
  server: {
    port: Number(port),
    strictPort: true,
    host: '127.0.0.1',
    fs: {
      allow: [root, realpathSync(resolve(root, 'node_modules'))],
    },
  },
});
await server.listen();
let serverLog = '';
server.httpServer?.on('error', (error) => (serverLog += `${error.message}\n`));

const waitForServer = async () => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(base);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`dev server did not start\n${serverLog}`);
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const parseColor = (value) => {
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) return null;
  return match[1]
    .split(',')
    .slice(0, 3)
    .map((part) => Number(part.trim()));
};

const relativeLuminance = ([red, green, blue]) => {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrastRatio = (foreground, background) => {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
};

const summarize = (violations) =>
  violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map((node) => ({
      target: node.target,
      summary: node.failureSummary?.split('\n').slice(0, 3).join(' '),
    })),
  }));

const themes = ['studio', 'cream', 'british', 'vox'];

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  const scan = async (label) => {
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    if (results.violations.length > 0) {
      throw new Error(
        `${label}: ${results.violations.length} accessibility violation(s)\n${JSON.stringify(
          summarize(results.violations),
          null,
          2,
        )}`,
      );
    }
  };

  const tokenColors = async (...names) =>
    page.evaluate((tokens) => {
      const probe = document.createElement('span');
      document.body.appendChild(probe);
      const output = {};
      for (const token of tokens) {
        const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
        probe.style.color = raw;
        output[token] = getComputedStyle(probe).color;
      }
      probe.remove();
      return output;
    }, names);

  for (const theme of themes) {
    await page.goto(`${base}/#board`, { waitUntil: 'networkidle' });
    await page.evaluate((value) => localStorage.setItem('stomp.theme', value), theme);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.pedal');
    await page.waitForFunction(() => Boolean(window.__stompTest));
    const appliedTheme = await page.locator('html').getAttribute('data-theme');
    assert(appliedTheme === theme, `${theme}: theme was not applied (${appliedTheme})`);

    // Block numbers must stay legible on every pedal colour. The badge reads a
    // theme-level ink token, not the pedal-local ink, so this covers all families.
    const numbers = await page.evaluate(() =>
      [...document.querySelectorAll('.pedal__number')].map((element) => {
        const style = getComputedStyle(element);
        return {
          text: element.textContent?.trim() ?? '',
          color: style.color,
          background: style.backgroundColor,
        };
      }),
    );
    assert(numbers.length > 0, `${theme}/number: no pedal numbers rendered`);
    for (const number of numbers) {
      const color = parseColor(number.color);
      const background = parseColor(number.background);
      assert(
        color && background,
        `${theme}/number ${number.text}: could not read computed colours`,
      );
      const ratio = contrastRatio(color, background);
      assert(
        ratio >= 4.5,
        `${theme}/number ${number.text}: contrast ${ratio.toFixed(2)} is below 4.5 (${number.color} on ${number.background})`,
      );
    }

    // Focus state: keyboard focus must draw the accent ring.
    await page.keyboard.press('Tab');
    const dial = page.locator('.knob__dial').first();
    await dial.focus();
    const focus = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) return null;
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const probe = document.createElement('span');
      probe.style.color = raw;
      document.body.appendChild(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return {
        visible: element.matches(':focus-visible'),
        shadow: getComputedStyle(element).boxShadow,
        accent,
      };
    });
    assert(focus?.visible, `${theme}/focus: knob did not match :focus-visible`);
    assert(
      focus.shadow.includes(focus.accent),
      `${theme}/focus: focus ring does not use the theme accent (${focus.shadow})`,
    );

    // Pending state: the arc turns amber and remains legible.
    await page.evaluate(() => {
      const store = window.__stompTest.store;
      const pending = store
        .getState()
        .blocks.flatMap((block) => [block, block.secondLane].filter(Boolean))
        .flatMap((block) => block.controls.map((control) => control.id));
      store.setState({ pending });
    });
    await page.waitForSelector('.knob--pending');
    await page.waitForTimeout(180);
    const pendingStroke = await page
      .locator('.knob--pending .knob__arc')
      .first()
      .evaluate((element) => getComputedStyle(element).stroke);
    const { '--amber': amber } = await tokenColors('--amber');
    assert(
      pendingStroke === amber,
      `${theme}/pending: arc stroke ${pendingStroke} is not the amber token ${amber}`,
    );
    await scan(`${theme}/pending`);
    await page.evaluate(() => window.__stompTest.store.setState({ pending: [] }));

    // Conflict state: the bar and conflicted control keep the warning treatment.
    await page.evaluate(() => {
      const store = window.__stompTest.store;
      const state = store.getState();
      const drive = state.blocks.find((block) => block.id === 'drive');
      const gain = drive?.controls.find((control) => control.name === 'gain');
      if (!drive || !gain) throw new Error('demo drive gain control is missing');
      store.setState({
        conflicts: [
          {
            id: gain.id,
            kind: 'control',
            label: gain.label,
            localValue: gain.value,
            deviceValue: Number(gain.value) + 1,
            blockId: drive.id,
            controlId: gain.id,
          },
        ],
        blocks: state.blocks.map((block) =>
          block.id === drive.id
            ? {
                ...block,
                controls: block.controls.map((control) =>
                  control.id === gain.id ? { ...control, conflict: true } : control,
                ),
              }
            : block,
        ),
      });
    });
    await page.waitForSelector('.device-conflict-bar');
    await page.waitForSelector('.knob--conflict');
    const conflictShadow = await page
      .locator('.knob--conflict .knob__dial')
      .first()
      .evaluate((element) => getComputedStyle(element).boxShadow);
    const { '--amber': amberForConflict } = await tokenColors('--amber');
    const amberParts = amberForConflict.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
    const shadowSrgb = conflictShadow.match(/color\(srgb\s+([^/]+)\//)?.[1]
      .trim()
      .split(/\s+/)
      .map(Number);
    const shadowUsesAmber =
      shadowSrgb?.length === 3
        ? amberParts.every(
            (part, index) => Math.abs(shadowSrgb[index] - part / 255) < 0.002,
          )
        : conflictShadow.includes(amberForConflict.replace('rgb(', 'rgba('));
    assert(
      shadowUsesAmber,
      `${theme}/conflict: conflict ring does not use amber (${conflictShadow})`,
    );
    await scan(`${theme}/conflict`);
    await page.evaluate(() =>
      window.__stompTest.store.setState({ conflicts: [], pending: [] }),
    );

    // Error state: a failed write uses the danger tone and remains legible.
    await page.evaluate(() =>
      window.__stompTest.store.getState().notify('Device write failed', 'bad'),
    );
    await page.waitForSelector('.toast--bad');
    const { '--danger': danger } = await tokenColors('--danger');
    const toastIcon = await page
      .locator('.toast--bad svg')
      .first()
      .evaluate((element) => getComputedStyle(element).color);
    assert(
      toastIcon === danger,
      `${theme}/error: toast icon ${toastIcon} is not the danger token ${danger}`,
    );
    await scan(`${theme}/error`);
    await page.locator('.toast__close').click();

    // Compact chain: two knobs per shell and a model-only amp plate.
    await page.evaluate(() => window.__stompTest.store.getState().setCompactChain(true));
    await page.waitForSelector('.signal-chain--compact');
    assert(
      (await page.locator('.pedal--compact.pedal--amp .pedal__knobs .knob').count()) === 0,
      `${theme}/compact: amp is not model-only`,
    );
    assert(
      (await page.locator('.pedal--compact:not(.pedal--amp) .pedal__knobs .knob').count()) > 0,
      `${theme}/compact: standard pedals lost their compact knobs`,
    );
    await scan(`${theme}/compact-chain`);
    await page.evaluate(() => window.__stompTest.store.getState().setCompactChain(false));

    console.log(`PASS ${theme} focused/pending/conflict/error/compact`);
  }

  assert(errors.length === 0, `page errors:\n${errors.join('\n')}`);
  console.log('VISUAL STATES SMOKE PASSED');
} finally {
  await browser?.close();
  await server.close();
}
