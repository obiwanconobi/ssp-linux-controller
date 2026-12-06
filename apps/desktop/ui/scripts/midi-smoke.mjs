import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(process.cwd());
const dist = resolve(root, 'dist/index.html');
if (!existsSync(dist)) {
  console.error('dist/index.html is missing — run `pnpm build` first.');
  process.exit(1);
}

const port = process.env.MIDI_SMOKE_PORT ?? '4186';
const base = `http://127.0.0.1:${port}`;
const vite = resolve(root, 'node_modules/vite/bin/vite.js');
const server = spawn(process.execPath, [vite, 'preview', '--port', port, '--host', '127.0.0.1'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => (serverLog += chunk));
server.stderr.on('data', (chunk) => (serverLog += chunk));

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
  throw new Error(`preview server did not start\n${serverLog}`);
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const focusedAriaLabel = (page) =>
  page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.goto(`${base}/#board`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.pedal');

  // 1. The Master strip exposes a Controllers entry point that opens the drawer.
  const controllersButton = page.getByRole('button', { name: /^Controllers/ });
  assert(await controllersButton.isVisible(), 'Master strip has no Controllers button');
  assert(
    (await page.locator('.master-strip__controllers-count').textContent())?.trim() === '1',
    'Master Controllers button should show one active preset link',
  );
  assert(
    (await page.locator('.master-strip__controllers-dot').count()) === 1,
    'Master Controllers button should mark stored global links',
  );
  await controllersButton.click();
  await page.waitForSelector('.midi-drawer');
  assert(
    (await page.locator('.midi-drawer .dialog-title').textContent())?.includes('Controllers'),
    'controllers drawer did not open',
  );
  assert(
    (await page.locator('.midi-tabs button').count()) === 2,
    'controllers drawer should show This preset and Global tabs',
  );
  assert(
    (await page.locator('.midi-tabs button[aria-selected="true"]').textContent())?.trim() ===
      'This preset',
    'controllers drawer should default to the This preset tab',
  );
  assert(
    (await page.locator('.midi-card').count()) === 3,
    'This preset tab should show three controller cards',
  );

  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  assert(
    (await page.locator('.midi-drawer').count()) === 0,
    'Escape did not close the controllers drawer',
  );
  assert(
    (await focusedAriaLabel(page)).startsWith('Controllers'),
    'closing the controllers drawer did not return focus to the Master Controllers button',
  );

  // 2. A continuous Inspector control exposes a link menu with six controllers.
  const linkTrigger = page.locator('.control-link-menu').first();
  await linkTrigger.hover();
  await linkTrigger.focus();
  await linkTrigger.click();
  await page.waitForSelector('.menu [data-controller-path]');
  assert(
    (await page.locator('.menu [data-controller-path]').count()) === 6,
    'parameter link menu should list six controllers (3 preset + 3 global)',
  );
  assert(
    (await page.locator('.menu [data-controller-path] strong').allTextContents()).join(',').includes(
      'Global Controller',
    ),
    'parameter link menu should include global controllers',
  );
  await page.keyboard.press('Escape');
  await page.locator('.menu [data-controller-path]').first().waitFor({ state: 'detached' });
  assert(
    (await page.locator('.menu [data-controller-path]').count()) === 0,
    'Escape did not close the parameter link menu',
  );

  // 3. The preset rail's patch actions menu opens the 60-cell PC-map dialog.
  await page.getByRole('button', { name: 'Patch actions' }).click();
  await page.getByRole('menuitem', { name: /MIDI PC/ }).click();
  await page.waitForSelector('.midi-pc-dialog');
  assert(
    (await page.locator('.midi-pc-dialog .dialog-title').textContent())?.includes(
      'Program change map',
    ),
    'PC map dialog did not open',
  );
  assert(
    (await page.locator('.midi-pc__cell').count()) === 60,
    'PC map dialog should show 60 cells',
  );
  assert(
    (await page.locator('.midi-pc__summary').textContent())?.includes('60 entries'),
    'PC map summary should report 60 entries',
  );

  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  assert(
    (await page.locator('.midi-pc-dialog').count()) === 0,
    'Escape did not close the PC map dialog',
  );
  assert(
    (await focusedAriaLabel(page)) === 'Patch actions',
    'closing the PC map dialog did not return focus to the patch actions button',
  );

  // 4. Below 860px the board preset rail is hidden and the Patches drawer is
  // the visible rail. Focus must return to that drawer's trigger, not the
  // hidden board one.
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForSelector('.title-bar__presets', { state: 'visible' });
  await page.locator('.title-bar__presets').click();
  const drawerPatchActions = page.locator('.preset-drawer [aria-label="Patch actions"]');
  await drawerPatchActions.waitFor({ state: 'visible' });
  await drawerPatchActions.click();
  await page.getByRole('menuitem', { name: /MIDI PC/ }).click();
  await page.waitForSelector('.midi-pc-dialog');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return (
      active instanceof HTMLElement &&
      active.getAttribute('aria-label') === 'Patch actions' &&
      active.closest('.preset-drawer') !== null
    );
  });
  assert(
    await page.evaluate(() => {
      const hidden = document.querySelector(
        '.board-workbench .preset-rail [aria-label="Patch actions"]',
      );
      return hidden !== document.activeElement;
    }),
    'PC map focus return landed on the hidden board preset rail',
  );

  await page.locator('.preset-drawer [aria-label="Close patches drawer"]').click();
  await page.waitForSelector('.preset-drawer', { state: 'detached' });

  // 5. Settings is another drawer opener; Escape must return there, not to the
  // Master strip.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#nav-tab-settings').click();
  await page.waitForSelector('.settings-view');
  await page.locator('.settings-nav__item', { hasText: 'MIDI' }).click();
  const settingsManage = page.getByRole('button', { name: 'Manage controllers' });
  await settingsManage.click();
  await page.waitForSelector('.midi-drawer');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return (
      active instanceof HTMLElement &&
      active.textContent?.trim() === 'Manage controllers' &&
      active.closest('.settings-view') !== null
    );
  });

  // 6. The Inspector's "Manage controllers" item returns focus to its stable
  // link-menu trigger, not the menu item that unmounted.
  await page.locator('#nav-tab-board').click();
  await page.waitForSelector('.pedal');
  const inspectorLinkTrigger = page.locator('.control-link-menu').first();
  await inspectorLinkTrigger.click();
  await page.getByRole('menuitem', { name: /Manage controllers/ }).click();
  await page.waitForSelector('.midi-drawer');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.classList.contains('control-link-menu');
  });
  assert(
    (await focusedAriaLabel(page)).startsWith('Link '),
    'drawer opened from the Inspector did not return focus to the link-menu trigger',
  );

  assert(errors.length === 0, `MIDI smoke console errors:\n${errors.join('\n')}`);
  console.log('MIDI SMOKE PASSED');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
