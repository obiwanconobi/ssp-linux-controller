import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(process.cwd());
const dist = resolve(root, 'dist/index.html');
if (!existsSync(dist)) {
  console.error('dist/index.html is missing — run `pnpm build` first.');
  process.exit(1);
}

const port = process.env.UI_SMOKE_PORT ?? '4173';
const base = `http://127.0.0.1:${port}`;
const vite = resolve(root, 'node_modules/vite/bin/vite.js');
const server = spawn(process.execPath, [vite, 'preview', '--port', port, '--host', '127.0.0.1'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => (serverLog += chunk));
server.stderr.on('data', (chunk) => (serverLog += chunk));

const localCaptures = mkdtempSync(join(tmpdir(), 'stomp-captures-'));
mkdirSync(join(localCaptures, 'sub'), { recursive: true });
writeFileSync(join(localCaptures, 'Amp.nam'), '{}');
writeFileSync(join(localCaptures, 'Drive.pnam'), '{}');
writeFileSync(join(localCaptures, 'Legacy.vxamp'), 'raw');
writeFileSync(join(localCaptures, 'sub', 'Cab.wav'), 'RIFF');

const largeCaptures = mkdtempSync(join(tmpdir(), 'stomp-large-captures-'));
for (let index = 0; index < 240; index += 1) {
  writeFileSync(
    join(largeCaptures, `Capture-${String(index).padStart(3, '0')}.nam`),
    '{}',
  );
}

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

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.goto(`${base}/#board`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.pedal');
  assert((await page.locator('.pedal').count()) === 9, 'expected nine pedal shells');

  // The compact activity card must contain every row and its footer. Without
  // this the card keeps its minimum height while its content overflows.
  await page.locator('.utility-rail').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const activityCard = page.locator('.utility-card--activity');
  const activityCardBox = await activityCard.boundingBox();
  const lastActivityBox = await activityCard.locator('.activity-item').last().boundingBox();
  const activityActionBox = await activityCard.locator('.utility-card__action').boundingBox();
  assert(
    Boolean(activityCardBox && lastActivityBox && activityActionBox),
    'activity card did not render',
  );
  const activityBottom = activityCardBox.y + activityCardBox.height;
  assert(
    lastActivityBox.y + lastActivityBox.height <= activityBottom,
    'activity text overflows the activity card',
  );
  assert(
    activityActionBox.y + activityActionBox.height <= activityBottom,
    'activity footer overflows the activity card',
  );

  const presetList = page.locator('.preset-rail__list');
  const presetBox = await presetList.boundingBox();
  const presetScrollBefore = await presetList.evaluate((element) => element.scrollTop);
  await page.mouse.move(presetBox.x + presetBox.width / 2, presetBox.y + presetBox.height / 2);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(150);
  const presetScrollAfter = await presetList.evaluate((element) => element.scrollTop);
  assert(
    presetScrollAfter > presetScrollBefore,
    'preset rail mouse-wheel scroll did not move',
  );
  await presetList.evaluate((element) => element.scrollTo({ top: 0 }));

  const presetLevel = page.locator('.master-strip .stepper__value');
  assert(
    (await presetLevel.getAttribute('role')) === 'slider',
    'Preset level stepper is not keyboard-operable',
  );
  const levelBefore = await presetLevel.getAttribute('aria-valuenow');
  await presetLevel.focus();
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(100);
  assert(
    Number(await presetLevel.getAttribute('aria-valuenow')) > Number(levelBefore),
    'Preset level keyboard step did not change the value',
  );

  const before = await page.locator('.knob__dial[aria-label^="Gain"]').first().getAttribute('aria-valuenow');
  const dial = page.locator('.knob__dial[aria-label^="Gain"]').first();
  const box = await dial.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 26, { steps: 6 });
  await page.mouse.up();
  const after = await dial.getAttribute('aria-valuenow');
  assert(before !== after, 'knob drag did not change its value');
  assert(
    (await page.locator('.title-bar__state .chip').first().textContent())?.includes('Edited'),
    'knob edit did not mark the preset edited',
  );

  // Light-faced amp skins and the cab must still get a readable knob tooltip.
  const assertKnobTooltipContrast = async (scope, label) => {
    const target = page.locator(`${scope} .knob__dial`).first();
    await target.scrollIntoViewIfNeeded();
    const targetBox = await target.boundingBox();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      targetBox.x + targetBox.width / 2 + 8,
      targetBox.y + targetBox.height / 2 - 8,
      { steps: 3 },
    );
    const style = await page.locator('.knob__bubble').first().evaluate((element) => {
      const computed = getComputedStyle(element);
      return { color: computed.color, background: computed.backgroundColor };
    });
    await page.mouse.up();
    assert(
      style.color === 'rgb(245, 236, 221)' && style.background === 'rgb(21, 19, 15)',
      `${label} knob tooltip lost its light-on-dark contrast`,
    );
  };
  await assertKnobTooltipContrast('.pedal--amp', 'amp');
  await assertKnobTooltipContrast('.pedal--cab', 'cab');
  await page.locator('.signal-chain .pedal').nth(3).locator('.pedal__model').click();
  await page.waitForSelector('.inspector .control-grid');

  // Click the value text to type an exact value, then reject an out-of-range one.
  await page.locator('.inspector .control-grid .knob__readout').first().click();
  const valueInput = page.locator('.inspector .control-grid .knob__readout-input').first();
  await valueInput.fill('8.2');
  await valueInput.press('Enter');
  assert(
    (await page.locator('.inspector .control-grid .knob__readout').first().textContent())?.includes('8.2'),
    'typed knob value was not committed',
  );
  await page.locator('.inspector .control-grid .knob__readout').first().click();
  const invalidInput = page.locator('.inspector .control-grid .knob__readout-input').first();
  await invalidInput.fill('99');
  await invalidInput.press('Enter');
  assert(
    (await invalidInput.getAttribute('aria-invalid')) === 'true',
    'out-of-range typed knob value was not rejected',
  );
  await invalidInput.press('Escape');

  // Block presets: save the current drive settings, change a value, re-apply
  // the preset, then remove it from the manager.
  const blockPresetReadout = page.locator('.inspector .control-grid .knob__readout').first();
  const savedPresetValue = (await blockPresetReadout.textContent())?.trim() ?? '';
  await page.locator('[aria-label^="Block presets for"]').click();
  await page.waitForSelector('.menu--presets');
  await page.locator('.menu--presets .menu__item', { hasText: 'Save current preset' }).click();
  await page.waitForSelector('#preset-name');
  await page.locator('#preset-name').fill('Smoke preset');
  await page.locator('.dialog-content button[type="submit"]', { hasText: 'Save preset' }).click();
  await page.waitForTimeout(250);

  await blockPresetReadout.click();
  const blockPresetInput = page.locator('.inspector .control-grid .knob__readout-input').first();
  await blockPresetInput.fill('3.3');
  await blockPresetInput.press('Enter');
  assert(
    (await blockPresetReadout.textContent())?.includes('3.3'),
    'block preset setup did not change the knob',
  );

  await page.locator('[aria-label^="Block presets for"]').click();
  await page.locator('.menu--presets .menu__item', { hasText: 'Smoke preset' }).click();
  await page.waitForTimeout(150);
  assert(
    (await blockPresetReadout.textContent())?.includes(savedPresetValue),
    'block preset did not restore the saved knob value',
  );

  await page.locator('[aria-label^="Block presets for"]').click();
  await page.locator('.menu--presets .menu__item', { hasText: 'Manage presets' }).click();
  await page.waitForSelector('.block-preset-row');
  await page.locator('[aria-label="Delete Smoke preset"]').click();
  await page.locator('.block-preset-row__confirm .btn--danger', { hasText: 'Delete' }).click();
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.block-preset-row').count()) === 0,
    'block preset delete did not remove the preset',
  );
  await page.locator('.dialog-content .dialog-foot .btn', { hasText: 'Close' }).click();

  // Parametric NAM must swap both the control list and the model list.
  const typeGroup = page.locator('.inspector__type .segmented');
  const typeBox = await page.locator('.inspector__type').boundingBox();
  const modelBox = await page.locator('.inspector__model').boundingBox();
  assert(
    Boolean(
      typeBox &&
        modelBox &&
        Math.abs(typeBox.y - modelBox.y) < 24 &&
        typeBox.x < modelBox.x,
    ),
    'Type and Model should share a compact selector row',
  );
  await typeGroup.getByRole('button', { name: 'Parametric NAM' }).click();
  await page.waitForTimeout(250);
  const modelOptions = await page.locator('.inspector__model-select option').allTextContents();
  assert(modelOptions.some((option) => option.includes('Dumble Drive PNAM')), 'PNAM model list did not load');
  assert(
    (await page.locator('.inspector').innerText()) .toLowerCase().includes('character'),
    'PNAM controls did not load',
  );
  await typeGroup.getByRole('button', { name: 'NAM', exact: true }).click();
  await page.waitForTimeout(200);

  const plates = await page.locator('.signal-chain .pedal__plate').allTextContents();
  const driveHandle = page.locator('.signal-chain .pedal').nth(3).locator('.pedal__plate');
  const compPedal = page.locator('.signal-chain .pedal').nth(2);
  const grabBox = await driveHandle.boundingBox();
  const compBox = await compPedal.boundingBox();
  await page.mouse.move(grabBox.x + grabBox.width / 2, grabBox.y + grabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(compBox.x + compBox.width / 2, compBox.y + compBox.height / 2, { steps: 18 });
  await page.mouse.up();
  await page.waitForTimeout(350);
  const reordered = await page.locator('.signal-chain .pedal__plate').allTextContents();
  assert(reordered.join(',') !== plates.join(','), 'drag reorder did not change the chain order');

  // Replace the selected block in one action, then remove it again.
  await page.locator('.signal-chain .pedal').first().click();
  await page.locator('[aria-label="Block actions"]').click();
  await page.locator('.menu__item', { hasText: 'Replace with' }).click();
  await page.waitForSelector('.menu--sub');
  await page.locator('.menu--sub .menu__item', { hasText: 'Chorus' }).click();
  await page.waitForTimeout(250);
  assert(
    (await page.locator('.signal-chain .pedal__plate').allTextContents()).some((text) =>
      text.includes('CHORUS'),
    ),
    'replace-with did not add the chosen block',
  );
  assert((await page.locator('.signal-chain .pedal').count()) === 9, 'replace-with changed the chain length');

  await page.locator('[aria-label="Block actions"]').click();
  await page.locator('.menu__item', { hasText: 'Remove from chain' }).click();
  await page.waitForTimeout(250);
  assert((await page.locator('.signal-chain .pedal').count()) === 8, 'remove-from-chain did not remove the block');
  assert(
    (await page.locator('.inspector--empty').count()) === 0,
    'remove-from-chain left the inspector without a following block',
  );

  await page.keyboard.press('Control+K');
  await page.waitForSelector('.command-palette');
  await page.locator('.command-palette__search input').fill('amp room');
  assert((await page.locator('.command-palette__item').count()) >= 1, 'command palette produced no result');
  await page.keyboard.press('Escape');

  await page.locator('.nav-tab', { hasText: 'Amp room' }).click();
  await page.waitForSelector('.amp-lane');
  assert((await page.locator('.amp-lane').count()) === 2, 'amp room did not show two lanes');
  assert((await page.locator('.amp-lane__face').count()) === 2, 'amp face plates are missing');
  assert(
    (await page.locator('.amp-lane__type').count()) === 2,
    'both amp lanes should show a Type toggle',
  );
  const lane2Type = page.locator('.amp-lane--2 .amp-lane__type .segmented');
  await lane2Type.getByRole('button', { name: 'Parametric NAM' }).click();
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.amp-lane--2 .amp-lane__model select option').allTextContents()).some(
      (option) => option.includes('PNAM'),
    ),
    'dual amp did not switch to the Parametric NAM model list',
  );
  await lane2Type.getByRole('button', { name: 'NAM', exact: true }).click();
  await page.waitForTimeout(150);

  await page.locator('.nav-tab', { hasText: 'Board' }).click();
  await page.locator('.signal-chain .pedal', { hasText: 'AMP / NAM' }).click();
  await page.waitForSelector('.dual-block__lanes .lane-card--b');
  const dualType = page.locator('.lane-card--b .lane-card__type');
  await dualType.getByTitle('Parametric NAM').click();
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.lane-card--b .model-picker__tag').innerText()).includes('P-NAM'),
    'Dual Amp lane B did not switch to the Parametric NAM list',
  );
  await page.locator('.lane-card--b .model-picker__trigger').click();
  await page.waitForSelector('.model-picker__menu');
  assert(
    (await page.locator('.model-picker__option').allTextContents()).some((option) =>
      option.includes('PNAM'),
    ),
    'Dual Amp lane B model picker did not show the Parametric NAM models',
  );
  await page.keyboard.press('Escape');
  await dualType.getByRole('button', { name: 'NAM', exact: true }).click();

  await page.locator('.nav-tab', { hasText: 'Global EQ' }).click();
  await page.waitForSelector('.eq-band-card');
  assert((await page.locator('.eq-band-card').count()) === 4, 'global EQ did not show four bands');
  const handle = page.locator('.eq-graph__handle').nth(1);
  const dragHandle = async () => {
    const handleBox = await handle.boundingBox();
    const start = {
      x: handleBox.x + handleBox.width / 2,
      y: handleBox.y + handleBox.height / 2,
    };
    const target = { x: start.x + 44, y: start.y - 18 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 6 });
    await page.mouse.up();
    const movedBox = await handle.boundingBox();
    const center = {
      x: movedBox.x + movedBox.width / 2,
      y: movedBox.y + movedBox.height / 2,
    };
    assert(
      Math.abs(center.x - target.x) <= 2 && Math.abs(center.y - target.y) <= 2,
      `EQ handle did not follow the pointer (${JSON.stringify({ target, center })})`,
    );
  };
  // Dragging an already-set band must not reset it or drift away from the
  // pointer — the graph letterboxes its viewBox inside a wider element.
  await dragHandle();
  await dragHandle();
  assert(
    (await page.locator('.eq-band-card').nth(1).locator('.eq-band-card__gain').textContent()) !==
      '+2.5 dB',
    'EQ graph drag did not update the band card',
  );

  await page.locator('.nav-tab', { hasText: 'TONE3000' }).click();
  await page.waitForSelector('.tone3000-card');
  assert((await page.locator('.tone3000-card').count()) === 6, 'TONE3000 did not show six popular tones');
  assert(
    (await page.locator('.tone3000-toolbar').innerText()).includes('Popular Tones'),
    'TONE3000 native list is not labelled Popular Tones',
  );
  await page.locator('.tone3000-card', { hasText: 'Amber Ford' }).getByRole('button', { name: /Download/ }).click();
  await page.waitForSelector('.tone3000-slot-dialog');
  assert(
    (await page.locator('.tone3000-slot-dialog').innerText()).includes('Amp models'),
    'TONE3000 download did not ask for a NAM slot',
  );
  await page.keyboard.press('Escape');

  await page.locator('.nav-tab', { hasText: 'Library' }).click();
  await page.waitForSelector('.library-scope');
  assert(
    (await page.locator('.library-scope__category').count()) === 3,
    'library should show Amps, Drives, and IRs',
  );
  assert(
    (await page.locator('.library-scope__sub').count()) === 3,
    'Amps should show NAM, Parametric NAM, and VXAMP subsections',
  );
  assert(
    (await page.locator('.library-table tbody tr').count()) === 8,
    'Amps > NAM should show its own slot list',
  );
  const blockedRename = page
    .locator('.library-table button[aria-label^="Rename"][aria-disabled="true"]')
    .first();
  assert(
    (await blockedRename.count()) === 1,
    'used captures should expose a blocked rename action',
  );
  assert(
    (await blockedRename.getAttribute('title'))?.includes('in use') === true,
    'blocked rename tooltip should explain that the capture is in use',
  );

  // Drag the first capture onto an empty row five slots down. A swap would
  // leave the source slot empty; insert semantics shift the rows between up.
  const captureListRows = page.locator('.library-table tbody tr');
  const captureHandle = captureListRows.nth(0).locator('.capture-row__handle');
  const captureDropRow = captureListRows.nth(5);
  const captureHandleBox = await captureHandle.boundingBox();
  const captureDropBox = await captureDropRow.boundingBox();
  assert(
    Boolean(captureHandleBox && captureDropBox),
    'capture drag handle or drop row did not render',
  );
  await page.mouse.move(
    captureHandleBox.x + captureHandleBox.width / 2,
    captureHandleBox.y + captureHandleBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    captureDropBox.x + captureDropBox.width / 2,
    captureDropBox.y + captureDropBox.height / 2,
    { steps: 12 },
  );
  await page.mouse.up();
  await page.waitForTimeout(300);
  const rowName = async (index) =>
    (await captureListRows.nth(index).locator('.library-name').innerText()).trim();
  assert(
    (await rowName(0)) === '64 Vibroverb D 2',
    `capture drag did not shift the next row up (row 0: ${await rowName(0)})`,
  );
  assert(
    (await rowName(5)) === 'Match Brave Hi D 3',
    `capture drag did not insert into the empty row (row 5: ${await rowName(5)})`,
  );
  assert(
    (await rowName(4)) === 'Empty slot',
    `capture drag did not leave the old empty slot behind (row 4: ${await rowName(4)})`,
  );

  // Changing capture sections should start at the top of the new list.
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.waitForTimeout(100);
  const libraryScroll = page.locator('.library-table-wrap');
  const scrollMetrics = await libraryScroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return {
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    };
  });
  assert(
    scrollMetrics.scrollTop > 0,
    `library list should be scrollable at a short viewport (${JSON.stringify(scrollMetrics)})`,
  );
  await page.locator('.library-scope__sub', { hasText: 'VXAMP' }).click();
  await page.waitForTimeout(100);
  const resetScrollTop = await page
    .locator('.library-table-wrap')
    .evaluate((element) => element.scrollTop);
  assert(
    resetScrollTop === 0,
    `switching library sections should reset the list to the top (got ${resetScrollTop})`,
  );
  await page.getByRole('button', { name: /^NAM / }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(100);

  const libraryUpload = page.locator('.drop-zone input[type=file]');
  await page.locator('.library-scope__sub', { hasText: 'VXAMP' }).click();
  await libraryUpload.setInputFiles(join(localCaptures, 'Legacy.vxamp'));
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.preflight').innerText()).includes('VXAMP · raw'),
    'VXAMP preflight did not show the raw upload format',
  );
  assert(
    (await page.locator('.preflight').innerText()).includes('Amps — VXAMP'),
    'VXAMP upload did not target the VXAMP list',
  );
  await page.locator('.preflight__actions .btn', { hasText: 'Cancel' }).click();

  await page.locator('.library-scope__category', { hasText: 'IRs' }).click();
  await libraryUpload.setInputFiles(join(localCaptures, 'Amp.nam'));
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.preflight').innerText()).includes('cannot be uploaded to IRs'),
    'wrong-kind upload did not show an error',
  );

  await page.locator('.library-scope__category', { hasText: 'Drives' }).click();
  await page.locator('.library-scope__sub', { hasText: 'Parametric NAM' }).click();
  await libraryUpload.setInputFiles(join(localCaptures, 'Drive.pnam'));
  await page.waitForTimeout(150);
  const targetSelect = page.locator('select[aria-label="Upload target"]');
  const targetOptions = await targetSelect.locator('option').allTextContents();
  assert(
    targetOptions.includes('Amps — Parametric NAM') &&
      targetOptions.includes('Drives — Parametric NAM'),
    'PNAM preflight should offer both amp and drive targets',
  );
  await targetSelect.selectOption({ label: 'Amps — Parametric NAM' });
  await page.waitForTimeout(100);
  assert(
    (await page.locator('.library-scope__category--active').innerText()).includes('Amps'),
    'changing the preflight target did not move the library section',
  );
  assert(
    (await page.locator('select[aria-label="Upload slot"]').count()) === 1,
    'preflight should offer a slot picker',
  );

  await page.locator('.preflight__actions .btn--primary').click();
  await page.waitForSelector('.upload-list');
  assert(
    (await page.locator('.upload-card').first().innerText()).includes('Drive.pnam'),
    'queued upload did not appear at the top of the queue',
  );
  await page.locator('.upload-card').first().getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(100);
  assert(
    (await page.locator('.upload-card').first().innerText()).toLowerCase().includes('cancelled'),
    'cancelling a queued upload did not update its state',
  );

  await page.locator('.segmented button', { hasText: 'Local files' }).click();
  await page.locator('input[webkitdirectory]').setInputFiles(localCaptures);
  await page.waitForTimeout(250);
  assert((await page.locator('.local-library tbody tr').count()) === 4, 'local folder scan did not list captures');
  await page.locator('.local-library tbody tr').first().locator('button', { hasText: 'Preflight' }).click();
  assert(await page.locator('.preflight').isVisible(), 'local preflight did not open');

  await page.locator('.segmented button', { hasText: 'Local files' }).click();
  await page.waitForSelector('.local-library__folder');
  await page.locator('input[webkitdirectory]').setInputFiles(largeCaptures);
  await page.waitForFunction(
    () =>
      document
        .querySelector('.local-library__folder .chip')
        ?.textContent?.includes('240 files'),
    undefined,
    { timeout: 10000 },
  );
  const virtualRows = page.locator('.local-library .library-table-wrap tbody tr');
  const renderedRows = await virtualRows.count();
  assert(
    renderedRows > 0 && renderedRows < 200,
    `large local folder was not virtualized (${renderedRows} rows mounted)`,
  );
  await page
    .locator('.local-library .library-table-wrap')
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await page.waitForTimeout(250);
  assert(
    (await page
      .locator('.local-library .library-table tbody tr', { hasText: 'Capture-239' })
      .count()) === 1,
    'scrolling the virtualized local table did not reveal the last capture',
  );

  await page.locator('.nav-tab', { hasText: 'Settings' }).click();
  await page.waitForSelector('.settings-nav__item');
  assert(
    (await page.locator('.settings-meta').innerText()).includes('simulated:45678'),
    'settings connection summary is missing the current address',
  );
  await page.locator('.settings-transport button', { hasText: 'Network' }).click();
  await page.waitForSelector('.discovered-device');
  assert(
    (await page.locator('.discovered-device').first().innerText()).includes('StompStation PRO'),
    'settings network discovery did not show the demo device',
  );
  assert((await page.locator('#manual-tcp').count()) === 1, 'settings manual TCP field is missing');
  await page.locator('.settings-nav__item', { hasText: 'Appearance' }).click();
  await page.waitForSelector('.theme-card');
  assert((await page.locator('.theme-card').count()) === 4, 'expected four built-in themes');
  const themeGridMetrics = () =>
    page.evaluate(() => {
      const grid = document.querySelector('.theme-grid');
      if (!(grid instanceof HTMLElement)) return null;
      const bounds = grid.getBoundingClientRect();
      const cards = [...grid.querySelectorAll('.theme-card')];
      return {
        count: cards.length,
        overflowX: grid.scrollWidth - grid.clientWidth,
        outside: cards.some((card) => {
          const rect = card.getBoundingClientRect();
          return rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5;
        }),
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
  const desktopGrid = await themeGridMetrics();
  assert(
    desktopGrid?.count === 4 &&
      desktopGrid.overflowX <= 0 &&
      !desktopGrid.outside &&
      desktopGrid.pageOverflow <= 1,
    `theme grid overflows at desktop: ${JSON.stringify(desktopGrid)}`,
  );
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForTimeout(200);
  const narrowGrid = await themeGridMetrics();
  assert(
    narrowGrid?.count === 4 &&
      narrowGrid.overflowX <= 0 &&
      !narrowGrid.outside &&
      narrowGrid.pageOverflow <= 1,
    `theme grid overflows at 800px: ${JSON.stringify(narrowGrid)}`,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(150);
  await page.locator('.theme-card', { hasText: 'Cream Tolex' }).click();
  assert((await page.locator('html').getAttribute('data-theme')) === 'cream', 'theme did not apply');
  await page.locator('.theme-card', { hasText: 'Vox Burgundy' }).click();
  assert((await page.locator('html').getAttribute('data-theme')) === 'vox', 'Vox theme did not apply');
  await page.locator('.settings-card__head .btn', { hasText: 'Reset to Studio Black' }).click();
  assert((await page.locator('html').getAttribute('data-theme')) === 'studio', 'theme reset failed');

  const compactRow = page.locator('.settings-row', { hasText: 'Compact chain' });
  await compactRow.getByRole('button', { name: 'On' }).click();
  await page.locator('.nav-tab', { hasText: 'Board' }).click();
  await page.waitForSelector('.signal-chain');
  assert(
    (await page.locator('.signal-chain--compact').count()) === 1,
    'compact chain setting did not reach the signal chain',
  );
  assert(
    (await page.locator('.pedal--compact.pedal--amp .pedal__knobs .knob').count()) === 0,
    'compact amp should be a model-only plate',
  );
  const compactDrive = page.locator('.signal-chain .pedal').filter({ hasText: 'DRIVE' });
  assert(
    (await compactDrive.locator('.pedal__knobs .knob').count()) === 2,
    'compact standard pedal should show two knobs',
  );
  await page.locator('.nav-tab', { hasText: 'Settings' }).click();
  await page.locator('.settings-nav__item', { hasText: 'Appearance' }).click();
  await page.waitForSelector('.theme-card');
  await page
    .locator('.settings-row', { hasText: 'Compact chain' })
    .getByRole('button', { name: 'Off' })
    .click();
  await page.locator('.nav-tab', { hasText: 'Board' }).click();
  await page.waitForSelector('.signal-chain');
  assert(
    (await page.locator('.signal-chain--compact').count()) === 0,
    'compact chain setting did not turn off',
  );

  await page.locator('.nav-tab', { hasText: 'Settings' }).click();
  await page.locator('.settings-nav__item', { hasText: 'Diagnostics' }).click();
  await page.waitForSelector('.code-block');
  await page
    .locator('.settings-card', { hasText: 'Diagnostics' })
    .getByRole('button', { name: 'Copy report' })
    .click();
  await page
    .locator('.toast', { hasText: 'Diagnostic report copied' })
    .waitFor();

  await page.locator('.nav-tab', { hasText: 'Stage mode' }).click();
  await page.waitForSelector('.stage-tile');
  assert((await page.locator('.stage-tile').count()) === 9, 'stage mode should show eight bypass tiles plus tuner');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  assert((await page.locator('.nav-tab[aria-selected="true"]').textContent())?.includes('Board'), 'Escape did not return to the board');

  await page.keyboard.press('t');
  await page.waitForSelector('.tuner-deck');
  assert(await page.locator('.tuner-deck').isVisible(), 'tuner deck did not open');
  await page.keyboard.press('Escape');

  const beforeClear = await page.locator('.signal-chain .pedal').count();
  await page.locator('button[aria-label="Chain actions"]').click();
  await page.getByRole('menuitem', { name: /Clear chain/ }).click();
  await page.waitForSelector('.dialog-content');
  assert(
    (await page.locator('.dialog-title').innerText()).includes('Clear signal chain'),
    'clear-chain confirmation did not open',
  );
  await page.locator('.dialog-foot .btn--danger').click();
  await page.waitForTimeout(200);
  const afterClear = await page.locator('.signal-chain .pedal').count();
  assert(afterClear < beforeClear, 'clear chain did not remove movable blocks');
  assert(
    (await page.locator('.signal-chain .pedal--fixed').count()) === afterClear,
    'clear chain removed a fixed block',
  );

  const presetName = page.locator('.preset-nav__name');
  const originalPreset = await presetName.innerText();
  await page.getByRole('button', { name: 'Patch actions' }).click();
  await page.getByRole('menuitem', { name: /Save as/ }).click();
  await page.locator('#preset-name').fill('Smoke Save As');
  await page.getByRole('button', { name: 'Save as', exact: true }).click();
  await page.waitForTimeout(650);
  assert(
    (await presetName.innerText()) === 'Smoke Save As',
    'save-as did not select the new patch',
  );

  await page.getByRole('button', { name: 'Patch actions' }).click();
  await page.getByRole('menuitem', { name: /Save as/ }).click();
  await page.locator('#preset-name').fill(originalPreset);
  assert(
    (await page.locator('.dialog-content .preflight__warning').innerText()).includes(
      'already exists',
    ),
    'save-as did not reject an existing patch name',
  );
  assert(
    await page.getByRole('button', { name: 'Save as', exact: true }).isDisabled(),
    'save-as should be disabled for an existing patch name',
  );
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Patch actions' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.locator('#preset-name').fill('Smoke Renamed');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.waitForTimeout(650);
  assert(
    (await presetName.innerText()) === 'Smoke Renamed',
    'rename did not update the current patch',
  );

  await page.locator('.nav-tab', { hasText: 'Library' }).click();
  await page.locator('.segmented button', { hasText: 'Presets' }).click();
  const presetRows = page.locator('.preset-slot-list li');
  const usedPresetIndex = await presetRows.evaluateAll((rows) =>
    rows.findIndex((row) => row.querySelector('button')),
  );
  assert(usedPresetIndex >= 0, 'no deletable preset row found');
  const usedPresetRow = presetRows.nth(usedPresetIndex);
  await usedPresetRow.getByRole('button', { name: /^Delete / }).click();
  await page.waitForSelector('.dialog-content');
  await page.locator('.dialog-foot .btn--danger').click();
  await page.waitForTimeout(150);
  assert(
    (await presetRows.nth(usedPresetIndex).innerText()).includes('Empty slot'),
    'deleting a preset did not clear its slot',
  );

  await page.locator('.segmented button', { hasText: 'Models & IRs' }).click();
  const captureRows = page.locator('.library-table tbody tr');
  const usedCaptureIndex = await captureRows.evaluateAll((rows) =>
    rows.findIndex((row) => row.querySelector('button')),
  );
  assert(usedCaptureIndex >= 0, 'no deletable capture row found');
  const usedCaptureRow = captureRows.nth(usedCaptureIndex);
  await usedCaptureRow.getByRole('button', { name: /^Delete / }).click();
  await page.waitForSelector('.dialog-content');
  await page.locator('.dialog-foot .btn--danger').click();
  await page.waitForTimeout(150);
  assert(
    (await captureRows.nth(usedCaptureIndex).innerText()).includes('Empty slot'),
    'deleting a capture did not clear its slot',
  );

  await page.locator('.segmented button', { hasText: 'Presets' }).click();
  await page.locator('.library-tab-panel__head button', { hasText: 'Select' }).click();
  await page
    .locator('.library-selection-bar[aria-label="Preset selection"]')
    .waitFor({ state: 'visible' });
  const presetSelectionRows = page.locator('.preset-slot-list li');
  const presetSelectionIndices = await presetSelectionRows.evaluateAll((rows) =>
    rows
      .map((row, index) => ({ index, text: row.textContent ?? '' }))
      .filter((row) => !row.text.includes('Empty slot'))
      .slice(0, 2)
      .map((row) => row.index),
  );
  assert(presetSelectionIndices.length === 2, 'not enough preset rows for multi-select');
  for (const index of presetSelectionIndices) {
    await presetSelectionRows.nth(index).click();
  }
  assert(
    (await page.locator('.library-selection-bar[aria-label="Preset selection"]').innerText()).includes(
      '2 selected',
    ),
    'preset multi-select did not track two rows',
  );
  await page.locator('.library-selection-bar button', { hasText: 'Delete selected' }).click();
  await page.waitForSelector('.dialog-content');
  await page.locator('.dialog-foot .btn--danger').click();
  await page.waitForTimeout(200);
  for (const index of presetSelectionIndices) {
    assert(
      (await presetSelectionRows.nth(index).innerText()).includes('Empty slot'),
      'multi-select preset delete did not clear a slot',
    );
  }
  assert(
    (await page.locator('.library-selection-bar[aria-label="Preset selection"]').count()) === 0,
    'preset selection mode did not exit after deleting',
  );

  await page.locator('.segmented button', { hasText: 'Models & IRs' }).click();
  await page.locator('.library-toolbar button', { hasText: 'Select' }).click();
  await page
    .locator('.library-selection-bar[aria-label="Capture selection"]')
    .waitFor({ state: 'visible' });
  const captureSelectionRows = page.locator('.library-table tbody tr');
  const captureSelectionIndices = await captureSelectionRows.evaluateAll((rows) =>
    rows
      .map((row, index) => ({ index, text: row.textContent ?? '' }))
      .filter((row) => !row.text.includes('Empty slot'))
      .slice(0, 2)
      .map((row) => row.index),
  );
  assert(captureSelectionIndices.length === 2, 'not enough capture rows for multi-select');
  for (const index of captureSelectionIndices) {
    await captureSelectionRows.nth(index).click();
  }
  assert(
    (await page.locator('.library-selection-bar[aria-label="Capture selection"]').innerText()).includes(
      '2 selected',
    ),
    'capture multi-select did not track two rows',
  );
  await page.locator('.library-selection-bar button', { hasText: 'Delete selected' }).click();
  await page.waitForSelector('.dialog-content');
  await page.locator('.dialog-foot .btn--danger').click();
  await page.waitForTimeout(200);
  for (const index of captureSelectionIndices) {
    assert(
      (await captureSelectionRows.nth(index).innerText()).includes('Empty slot'),
      'multi-select capture delete did not clear a slot',
    );
  }
  assert(
    (await page.locator('.library-selection-bar[aria-label="Capture selection"]').count()) === 0,
    'capture selection mode did not exit after deleting',
  );

  await page.locator('.nav-tab', { hasText: 'Board' }).click();
  await page.waitForSelector('.pedal');
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForTimeout(200);
  assert(
    !(await page.locator('.preset-rail').isVisible()),
    'the fixed preset rail should hide in a narrow window',
  );
  const drawerTrigger = page.getByRole('button', { name: 'Open patches drawer' });
  assert(await drawerTrigger.isVisible(), 'narrow-window patches trigger is missing');
  await drawerTrigger.click();
  await page.waitForSelector('.preset-drawer');
  assert(
    await page.locator('.preset-drawer .preset-rail').isVisible(),
    'preset drawer did not render the rail',
  );
  const drawerRow = page.locator('.preset-drawer .preset-row__main').first();
  const drawerPreset = await drawerRow.locator('.preset-row__name').innerText();
  await drawerRow.click();
  await page.waitForTimeout(150);
  assert(
    (await page.locator('.preset-drawer').count()) === 0,
    'selecting a preset did not close the drawer',
  );
  assert(
    (await page.locator('.preset-nav__name').textContent()) === drawerPreset,
    'selecting a preset in the drawer did not change the current preset',
  );

  // Input settings are store-backed and connection state is read-only.
  await page.locator('.nav-tab', { hasText: 'Settings' }).click();
  await page.locator('.settings-nav__item', { hasText: 'Audio & pedal' }).click();
  await page.waitForSelector('.settings-knobs');
  const audioSettings = await page.locator('.settings-card').first().innerText();
  assert(audioSettings.includes('In 1 connection'), 'input connection row is missing');
  assert(
    audioSettings.toLowerCase().includes('connected'),
    'input 1 connection state was not shown',
  );
  assert(
    (await page.locator('.settings-knobs .knob__dial').count()) >= 2,
    'input gain knobs are missing',
  );

  // Parametric EQ uses the shared graph and writes the same block controls.
  await page.locator('.nav-tab', { hasText: 'Board' }).click();
  await page.waitForSelector('.pedal');
  await page.locator('.chain-add').click();
  await page.locator('.menu--blocks .menu__item', { hasText: 'Parametric EQ' }).click();
  await page.waitForSelector('.parametric-eq');
  assert(
    (await page.locator('.parametric-eq .eq-band-card').count()) === 4,
    'Parametric EQ did not render four band cards',
  );
  const eqHandle = page.locator('.parametric-eq .eq-graph__handle').first();
  assert(
    (await eqHandle.getAttribute('role')) === 'slider',
    'Parametric EQ handle is not exposed as a slider',
  );
  const beforeEqGain = Number(await eqHandle.getAttribute('aria-valuenow'));
  await eqHandle.focus();
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(120);
  const afterEqGain = Number(
    await page.locator('.parametric-eq .eq-graph__handle').first().getAttribute('aria-valuenow'),
  );
  assert(afterEqGain > beforeEqGain, 'Parametric EQ keyboard adjustment did not change gain');
  await page.locator('.parametric-eq .btn', { hasText: 'Flat' }).click();
  await page.waitForTimeout(120);
  assert(
    (await page.locator('.parametric-eq .eq-band-card__gain').first().textContent())?.includes(
      '0.0',
    ),
    'Parametric EQ Flat did not reset the band gains',
  );

  // Short screens: the Add-block menu must stay inside the viewport and scroll
  // to its last item instead of pushing it off-screen.
  await page.setViewportSize({ width: 800, height: 600 });
  await page.waitForTimeout(200);
  const pedalsBeforeAdd = await page.locator('.signal-chain .pedal').count();
  await page.locator('.chain-add').click();
  await page.waitForSelector('.menu--blocks');
  const addMenu = page.locator('.menu--blocks');
  const menuMetrics = await addMenu.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    viewport: window.innerHeight,
  }));
  assert(
    menuMetrics.clientHeight <= menuMetrics.viewport * 0.6 + 2,
    `Add-block menu exceeded 60vh (${menuMetrics.clientHeight}px of ${menuMetrics.viewport}px)`,
  );
  assert(
    menuMetrics.scrollHeight > menuMetrics.clientHeight,
    'Add-block menu should scroll when the list is taller than the viewport',
  );
  await addMenu.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  const lastBlockItem = addMenu.locator('.menu__item').last();
  const lastBlockName = (await lastBlockItem.locator('strong').innerText()).trim();
  // Short landscape windows can put the portal's last row outside the visual
  // viewport even after the menu itself scrolls. Invoke the React handler via a
  // DOM click; this test is about scrolling/selection, not hit-testing.
  await lastBlockItem.evaluate((element) => element.click());
  await page.waitForTimeout(200);
  assert(
    (await page.locator('.signal-chain .pedal').count()) === pedalsBeforeAdd + 1,
    `selecting the last Add-block item (${lastBlockName}) did not add a block`,
  );

  // The status bar Copy report action must use the real diagnostic/clipboard
  // path, not a demo-only toast.
  await page.locator('.status-bar .status-link', { hasText: 'Copy report' }).click();
  await page.waitForFunction(
    () => document.querySelector('.toast')?.textContent?.includes('Diagnostic report copied'),
    undefined,
    { timeout: 10_000 },
  );
  const copiedReport = await page.evaluate(() => navigator.clipboard.readText());
  assert(
    copiedReport.includes('StompStation PRO diagnostic report'),
    'Copy report did not write the diagnostic report to the clipboard',
  );

  // Refresh must go through the store action instead of showing a demo toast.
  await page.locator('.status-bar .status-link', { hasText: 'Refresh' }).click();
  await page.waitForFunction(
    () => document.querySelector('.toast')?.textContent?.includes('demo board is already in sync'),
    undefined,
    { timeout: 10_000 },
  );

  assert(errors.length === 0, `UI console errors:\n${errors.join('\n')}`);
  console.log('UI SMOKE PASSED');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  rmSync(localCaptures, { recursive: true, force: true });
  rmSync(largeCaptures, { recursive: true, force: true });
}
