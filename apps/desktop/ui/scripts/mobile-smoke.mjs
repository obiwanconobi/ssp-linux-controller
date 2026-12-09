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

const port = process.env.MOBILE_SMOKE_PORT ?? '4188';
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

const androidUserAgent =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: androidUserAgent,
    colorScheme: 'dark',
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem('stomp.theme', 'studio');
    localStorage.setItem('stomp.density', 'comfortable');
    localStorage.setItem('stomp.motion', 'reduced');
    Math.random = () => 0.5;
  });

  await page.goto(`${base}/#board`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.mobile-block-card');
  assert((await page.locator('.mobile-block-card').count()) === 9, 'mobile chain should show nine blocks');
  assert(
    (await page.locator('.mobile-chain .knob').count()) === 0,
    'mobile chain cards must not contain interactive knobs',
  );
  assert(
    (await page.locator('#nav-tab-amp').count()) === 0,
    'Amp room must not be exposed on mobile',
  );
  assert(
    await page.locator('.nav-tab__short').first().isVisible(),
    'mobile tabs should show short labels',
  );
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(pageOverflow <= 2, `mobile board has horizontal overflow (${pageOverflow}px)`);

  // Selecting a block opens the full-height editor; back returns to the chain.
  await page.locator('.mobile-block-card').first().click();
  await page.waitForSelector('.inspector--mobile');
  assert((await page.locator('.mobile-chain').count()) === 0, 'editor should replace the chain pane');
  const editorHeight = await page.locator('.inspector--mobile').boundingBox();
  assert(editorHeight && editorHeight.height > 320, 'mobile editor is not using the available height');

  // The Inspector link menu is a bottom sheet on phones: full width, anchored
  // to the bottom, scrollable, and with 44px rows.
  const phoneViewport = page.viewportSize();
  const mobileLinkTrigger = page.locator('.inspector--mobile .control-link-menu').first();
  assert(await mobileLinkTrigger.isVisible(), 'mobile Inspector has no link-menu trigger');
  const linkTriggerGeometry = await mobileLinkTrigger.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const dial = element
      .closest('.control-field-wrap')
      ?.querySelector('.knob__dial')
      ?.getBoundingClientRect();
    return {
      opacity: Number.parseFloat(getComputedStyle(element).opacity),
      width: box.width,
      height: box.height,
      menu: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      dial: dial
        ? {
            width: dial.width,
            height: dial.height,
            left: dial.left,
            right: dial.right,
            top: dial.top,
            bottom: dial.bottom,
          }
        : null,
    };
  });
  assert(
    linkTriggerGeometry.opacity >= 0.99,
    `mobile link trigger is not visible without hover (opacity ${linkTriggerGeometry.opacity})`,
  );
  assert(linkTriggerGeometry.dial, 'mobile link trigger is not attached to a dial');
  assert(
    linkTriggerGeometry.width < linkTriggerGeometry.dial.width &&
      linkTriggerGeometry.height < linkTriggerGeometry.dial.height,
    `mobile link trigger (${linkTriggerGeometry.width}×${linkTriggerGeometry.height}) is not smaller than its dial (${linkTriggerGeometry.dial.width}×${linkTriggerGeometry.dial.height})`,
  );
  const triggerOverlapX = Math.max(
    0,
    Math.min(linkTriggerGeometry.menu.right, linkTriggerGeometry.dial.right) -
      Math.max(linkTriggerGeometry.menu.left, linkTriggerGeometry.dial.left),
  );
  const triggerOverlapY = Math.max(
    0,
    Math.min(linkTriggerGeometry.menu.bottom, linkTriggerGeometry.dial.bottom) -
      Math.max(linkTriggerGeometry.menu.top, linkTriggerGeometry.dial.top),
  );
  assert(
    triggerOverlapX === 0 || triggerOverlapY === 0,
    `mobile link trigger overlaps its dial (${triggerOverlapX}×${triggerOverlapY})`,
  );

  // The compact trigger is a secondary affordance; a long press on the dial is
  // the primary touch path and must open the same menu.
  const mobileDial = page
    .locator('.inspector--mobile .control-field-wrap .knob__dial')
    .first();
  const mobileDialBox = await mobileDial.boundingBox();
  assert(mobileDialBox, 'mobile Inspector has no dial to long-press');
  await page.mouse.move(
    mobileDialBox.x + mobileDialBox.width / 2,
    mobileDialBox.y + mobileDialBox.height / 2,
  );
  await page.mouse.down();
  await page.waitForTimeout(650);
  await page.mouse.up();
  await page.waitForSelector('.menu--link');
  const linkMenuBox = await page.locator('.menu--link').boundingBox();
  assert(
    linkMenuBox &&
      phoneViewport &&
      Math.abs(linkMenuBox.width - phoneViewport.width) <= 2 &&
      Math.abs(linkMenuBox.y + linkMenuBox.height - phoneViewport.height) <= 2,
    'mobile link menu is not a full-width bottom sheet',
  );
  const linkItemHeights = await page
    .locator('.menu--link .menu__item')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  assert(
    linkItemHeights.length > 0 && linkItemHeights.every((height) => height >= 44),
    'mobile link-menu rows are below the 44px touch target',
  );
  const linkOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(linkOverflow <= 2, `mobile link menu has horizontal overflow (${linkOverflow}px)`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.menu--link', { state: 'detached' });

  // The visible corner trigger still works for people who tap it directly.
  await mobileLinkTrigger.click();
  await page.waitForSelector('.menu--link');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.menu--link', { state: 'detached' });

  await page.locator('.inspector__back-btn').click();
  await page.waitForSelector('.mobile-block-card');

  // The connection sheet is centered, not anchored to the bottom.
  await page.locator('.connection-pill').click();
  await page.waitForSelector('.connection-sheet');
  const sheet = await page.locator('.connection-sheet').boundingBox();
  const viewport = page.viewportSize();
  assert(sheet && viewport, 'connection sheet or viewport missing');
  const centerOffset = Math.abs(sheet.y + sheet.height / 2 - viewport.height / 2);
  assert(centerOffset <= 6, `connection sheet is not centered (${centerOffset}px off)`);
  assert(sheet.width <= viewport.width, 'connection sheet is wider than the viewport');
  assert(
    await page.locator('.connection-sheet__foot').isVisible(),
    'connection sheet footer is not visible',
  );
  await page.locator('.connection-sheet [aria-label="Close connection sheet"]').click();

  // MIDI controllers: the Master strip entry point stays visible at the phone
  // touch target and opens a full-screen sheet.
  const controllersButton = page.locator('.master-strip__controllers');
  assert(await controllersButton.isVisible(), 'mobile Master strip hides the Controllers button');
  const controllersBox = await controllersButton.boundingBox();
  assert(
    controllersBox && controllersBox.height >= 44,
    'mobile Controllers button is below the 44px touch target',
  );
  await controllersButton.click();
  await page.waitForSelector('.midi-drawer');
  const drawerBox = await page.locator('.midi-drawer').boundingBox();
  const mobileViewport = page.viewportSize();
  assert(
    drawerBox && mobileViewport && Math.abs(drawerBox.width - mobileViewport.width) <= 2,
    'mobile MIDI drawer is not full-screen',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  assert((await page.locator('.midi-drawer').count()) === 0, 'Escape did not close the mobile MIDI drawer');

  // The PC map is a full-screen sheet at phone width, with one bank per row.
  await page.locator('#nav-tab-settings').click();
  await page.waitForSelector('.settings-view');
  await page.locator('.settings-nav__item', { hasText: 'MIDI' }).click();
  await page.getByRole('button', { name: 'Edit PC map' }).click();
  await page.waitForSelector('.midi-pc-dialog');
  const pcDialogBox = await page.locator('.midi-pc-dialog').boundingBox();
  assert(
    pcDialogBox &&
      mobileViewport &&
      Math.abs(pcDialogBox.width - mobileViewport.width) <= 2 &&
      Math.abs(pcDialogBox.height - mobileViewport.height) <= 2,
    'mobile PC map dialog is not full-screen',
  );
  assert(
    (await page.locator('.midi-pc__cell').count()) === 60,
    'mobile PC map should show 60 cells',
  );
  assert(
    (await page.locator('.midi-pc__bank').count()) === 20,
    'mobile PC map should show 20 bank rows',
  );
  const pcOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(pcOverflow <= 2, `mobile PC map has horizontal overflow (${pcOverflow}px)`);
  const pcButtonHeights = await page
    .locator('.midi-pc-dialog .btn')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
  assert(
    pcButtonHeights.length > 0 && pcButtonHeights.every((height) => height >= 44),
    'mobile PC map buttons are below the 44px touch target',
  );

  // The preset picker is a full-screen sheet with 44px rows on phones.
  await page.locator('.midi-pc__cell').first().click();
  await page.waitForSelector('.midi-pc-picker');
  const pickerBox = await page.locator('.midi-pc-picker').boundingBox();
  assert(
    pickerBox &&
      mobileViewport &&
      Math.abs(pickerBox.width - mobileViewport.width) <= 2 &&
      Math.abs(pickerBox.height - mobileViewport.height) <= 2,
    'mobile PC preset picker is not a full-screen sheet',
  );
  const pickerHeights = await page
    .locator('.midi-pc-picker__item')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  assert(
    pickerHeights.length > 0 && pickerHeights.every((height) => height >= 44),
    'mobile PC preset rows are below the 44px touch target',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  assert(
    (await page.locator('.midi-pc-picker').count()) === 0,
    'Escape did not close the mobile PC preset picker',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  assert(
    (await page.locator('.midi-pc-dialog').count()) === 0,
    'Escape did not close the mobile PC map',
  );

  // Narrower phone: the tab labels and chain grid must still fit.
  await page.setViewportSize({ width: 360, height: 640 });
  await page.locator('#nav-tab-board').click();
  await page.waitForSelector('.mobile-block-card');
  const narrowOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(narrowOverflow <= 2, `360px mobile board has horizontal overflow (${narrowOverflow}px)`);
  assert(
    (await page.locator('#nav-tab-amp').count()) === 0,
    'Amp room tab reappeared at 360px',
  );

  // A stale mobile deep link must not open the desktop-only amp room.
  await page.goto(`${base}/?mobile-deep=1#amp`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.mobile-block-card');
  assert(
    (await page.evaluate(() => window.location.hash)) === '#board',
    'mobile #amp deep link did not normalize to #board',
  );

  // Landscape phones keep the compact chain + inspector layout.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.signal-chain .pedal');
  assert(
    (await page.locator('.signal-chain .pedal').count()) === 9,
    'landscape phone should use the nine-pedal chain layout',
  );
  assert(
    (await page.locator('#nav-tab-amp').count()) === 0,
    'Amp room tab reappeared in landscape',
  );
  const landscapeOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(
    landscapeOverflow <= 2,
    `landscape phone has horizontal overflow (${landscapeOverflow}px)`,
  );

  assert(errors.length === 0, `mobile page errors:\n${errors.join('\n')}`);
  console.log('MOBILE SMOKE PASSED');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
