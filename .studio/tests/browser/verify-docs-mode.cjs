// SPDX-License-Identifier: GPL-3.0-or-later
// Docs mode (issue 130) browser check against a running Mia, on a synthetic project it creates (no other project is written):
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-docs-mode.cjs
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [], measurements = {};
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/operation') writes.push(JSON.parse(request.postData() || '{}').operation);
  });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `docs-mode-${width}x${height}-${theme}-${name}.png`)});
  };
  const docsOn = () => page.evaluate(() => document.documentElement.dataset.docs === 'on');
  const sheetTitle = () => page.evaluate(() => {
    const sheet = document.getElementById('docs-sheet');
    return sheet.hidden ? null : sheet.querySelector('h2').textContent;
  });
  const sheetEntry = () => page.getAttribute('#docs-sheet [data-docs-entry]', 'data-docs-entry');
  const toggleDocs = async on => {
    if (await docsOn() !== on) await page.click('#docs-toggle');
    check(`Docs mode turns ${on ? 'on' : 'off'}`, await docsOn() === on
      && await page.getAttribute('#docs-toggle', 'aria-pressed') === String(on));
  };
  const explains = async (selector, entry, name) => {
    const before = writes.length;
    if (await sheetTitle() !== null) await page.click('#docs-sheet [data-docs-close]');
    const target = page.locator(selector).first();
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const at = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(...at);
    check(`${name} opens its sheet instead of acting`, await sheetEntry() === entry && writes.length === before,
      `${await sheetEntry()} · ${writes.slice(before)}`);
    const near = await page.evaluate(([x, y]) => {
      const sheet = document.getElementById('docs-sheet'), s = sheet.getBoundingClientRect();
      const dx = Math.max(s.left - x, 0, x - s.right), dy = Math.max(s.top - y, 0, y - s.bottom);
      return {covers: !dx && !dy, distance: Math.round(Math.hypot(dx, dy)), side: sheet.dataset.side,
        inView: s.left >= 0 && s.top >= 0 && s.right <= innerWidth && s.bottom <= innerHeight};
    }, at);
    check(`${name} is explained beside it, not over it`, near.side && near.inView && !near.covers
      && near.distance <= Math.max(box.width, box.height) / 2 + 12, JSON.stringify(near));
  };
  const visibleText = selector => page.evaluate(sel => (document.querySelector(sel)?.innerText || '').replace(/\s+/g, ' ').trim().length, selector);
  const title = `Docs check ${Date.now().toString(36)}`;
  const shown = selector => page.locator(selector).first().isVisible().catch(() => false);
  const menu = async () => { if (!await shown('#nav [data-value=Studio]')) { await page.click('#docs-sheet [data-docs-close]').catch(() => {}); await explains('#nav-toggle', 'header.nav', 'the menu button'); await page.click('#docs-sheet [data-docs-use]'); await page.waitForSelector('#nav [data-value=Studio]', {state: 'visible'}); } };

  try {
    await page.goto(appURL);
    await page.waitForSelector('#project-search, .projects-empty');
    check('the Docs toggle sits in the header before the theme toggle', await page.evaluate(() => {
      const toggle = document.getElementById('docs-toggle');
      return toggle.closest('.app-header') && toggle.compareDocumentPosition(document.getElementById('theme-toggle')) & Node.DOCUMENT_POSITION_FOLLOWING;
    }));
    check('Docs mode starts off', !await docsOn() && await page.getAttribute('#docs-toggle', 'aria-pressed') === 'false');
    check('the header stays one compact row', (await page.locator('.app-header').boundingBox()).height <= 41
      && await page.evaluate(() => { const h = document.querySelector('.app-header'); return h.scrollWidth <= h.clientWidth + 1; }));

    // ---- A synthetic project, made the normal way, so Studio has a revision to protect.
    await page.click('#new-project');
    await page.waitForFunction(() => document.getElementById('new-project-dialog').open);
    await page.fill('#new-project-name', title);
    await page.click('#new-project-submit');
    await page.waitForFunction(() => location.hash.startsWith('#studio'), null, {timeout: 20000});
    await page.waitForSelector('.studio-body, .arrangement-scroll', {timeout: 20000});
    const projectId = await page.evaluate(() => JSON.parse(localStorage.getItem('mia:recent-projects') || '[]')[0]);
    const revision = () => page.evaluate(async id => {
      const {token} = await (await fetch('/api/session')).json();
      const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
        body: JSON.stringify({operation: 'project', arguments: {project_id: id}})});
      return (await response.json()).result.revision;
    }, projectId);
    const startRevision = await revision();
    check('the synthetic project is open in Studio', Boolean(projectId && startRevision), projectId);
    if (await page.evaluate(() => getComputedStyle(document.getElementById('inspector')).position === 'absolute' && !document.getElementById('inspector').hidden))
      await page.click('#inspector-toggle');
    measurements.studio_text_normal = await visibleText('#view');
    check('normal mode marks nothing', await page.evaluate(() =>
      getComputedStyle(document.getElementById('seek')).outlineStyle !== 'dashed'));
    await shot('studio-normal');

    // ---- Docs on: marks appear across header, workspace and transport.
    const docsStart = writes.length;
    await toggleDocs(true);
    await page.waitForFunction(() => document.querySelectorAll('[data-doc]').length > 10);
    const marked = await page.evaluate(() => [...document.querySelectorAll('[data-doc]')].filter(n => n.getClientRects().length).map(n => n.dataset.doc));
    measurements.studio_marked = marked.length;
    const expected = ['header.new-project', 'transport.seek', 'transport.volume', 'studio.section'];
    for (const [selector, id] of [['#local-status', 'header.local-status'], ['#nav [data-value=Studio]', 'destination.studio'], ['.context-revision', 'studio.revision'], ['#context-actions .badge', 'studio.render-state']])
      if (await shown(selector)) expected.push(id);
    for (const id of expected)
      check(`${id} is marked`, marked.includes(id), marked.join());
    check('marks are a dashed outline in the docs colour', await page.evaluate(() => {
      const style = getComputedStyle(document.getElementById('seek'));
      const probe = document.createElement('i'); probe.style.color = 'var(--docs-mark)'; document.body.append(probe);
      const colour = getComputedStyle(probe).color; probe.remove();
      return style.outlineStyle === 'dashed' && style.outlineColor === colour && style.cursor === 'help';
    }));
    await shot('studio-docs');

    // ---- Buttons, readouts, indicators and the transport explain themselves and do nothing else.
    const hash = await page.evaluate(() => location.hash);
    await explains('#transport-controls button[disabled]', 'transport.controls', 'a disabled play control');
    check('nothing started playing', await page.evaluate(() => document.getElementById('player').paused));
    if (await page.locator('[data-action=render-project]').count()) await explains('[data-action=render-project]', 'studio.render', 'Render');
    if (await shown('#context-actions .badge')) await explains('#context-actions .badge', 'studio.render-state', 'the render state badge');
    await explains('.section-marker', 'studio.section', 'a Section block');
    check('selecting the Section did not happen', !await page.locator('.section-marker[aria-pressed=true]').count());
    if (await shown('#local-status')) await explains('#local-status', 'header.local-status', 'the local status indicator');
    await explains('#current-time', 'transport.time', 'the time readout');
    const seekBefore = await page.inputValue('#seek');
    await explains('#volume', 'transport.volume', 'the volume slider');
    check('the volume did not move', await page.inputValue('#volume') === '.18' || await page.inputValue('#volume') === '0.18', await page.inputValue('#volume'));
    check('the seek position did not move', await page.inputValue('#seek') === seekBefore);
    await menu();
    await explains('#nav [data-value=Library]', 'destination.library', 'a navigation button');
    check('navigation did not happen', await page.evaluate(() => location.hash) === hash);
    await explains('#theme-toggle', 'header.theme', 'the theme toggle');
    check('the theme did not change', await page.evaluate(() => document.documentElement.dataset.theme) === theme);
    await shot('sheet');

    // ---- Sheet navigation: related entries, Back, Close.
    await menu();
    await explains('#nav [data-value=Studio]', 'destination.studio', 'the Studio destination');
    await page.click('#docs-sheet [data-docs-see="studio.arrangement"]');
    check('a related entry opens in the sheet', await sheetEntry() === 'studio.arrangement');
    await page.click('#docs-sheet [data-docs-back]');
    check('Back returns to the previous entry', await sheetEntry() === 'destination.studio');
    await page.click('#docs-sheet [data-docs-close]');
    check('Close hides the sheet', await sheetTitle() === null);

    // ---- Keyboard: Enter explains the focused element, shortcuts stay blocked, Esc closes and then leaves.
    await page.focus('#theme-toggle');
    await page.keyboard.press('Enter');
    check('Enter on a focused control opens its sheet', await sheetEntry() === 'header.theme'
      && await page.evaluate(() => document.activeElement?.id === 'docs-sheet-title'));
    check('the theme did not change on Enter', await page.evaluate(() => document.documentElement.dataset.theme) === theme);
    await page.keyboard.press('Escape');
    check('Esc closes the sheet and returns focus', await sheetTitle() === null && await page.evaluate(() => document.activeElement?.id === 'theme-toggle'));
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Space');
    check('Space does not start playback in Docs mode; it explains the workspace', await page.evaluate(() => document.getElementById('player').paused)
      && await sheetEntry() === 'destination.studio');
    await page.keyboard.press('Shift+?');
    check('the shortcut sheet stays closed in Docs mode', await page.locator('#shortcut-sheet').count() === 0);
    await page.keyboard.press('Escape');
    check('Esc closes the workspace sheet', await sheetTitle() === null && await docsOn());
    await page.keyboard.press('Escape');
    check('Esc with no sheet leaves Docs mode', !await docsOn());
    await page.keyboard.press('Control+d');
    check('Ctrl+D turns Docs mode on', await docsOn() && await page.locator('#docs-toggle[aria-pressed=true]').count() === 1);
    await explains('#theme-toggle', 'header.theme', 'the theme toggle after Ctrl+D');
    await page.keyboard.press('Control+d');
    check('Ctrl+D leaves Docs mode and closes the sheet', !await docsOn() && await sheetTitle() === null);
    await page.keyboard.press('Meta+d');
    check('⌘D turns Docs mode on', await docsOn());
    await page.keyboard.press('Meta+d');
    check('⌘D turns Docs mode off', !await docsOn());

    // ---- Use it now: one action through the sheet, Docs mode stays on.
    await toggleDocs(true);
    await menu();
    await explains('#nav [data-value=Academy]', 'destination.academy', 'the Academy destination');
    await page.click('#docs-sheet [data-docs-use]');
    await page.waitForFunction(() => location.hash.startsWith('#academy'));
    await page.waitForSelector('#academy-panel [data-ac-lesson]');
    check('Use it now navigates and keeps Docs mode on', await docsOn() && await sheetTitle() === null);
    const reads = new Set(['project', 'projects', 'project_catalog', 'jobs', 'presentation_inspect', 'knowledge_scales']);
    check('only reads happened while Docs mode was on', writes.slice(docsStart).every(name => reads.has(name)), writes.slice(docsStart).join());
    check('the project revision is unchanged', await revision() === startRevision);

    // ---- Academy: lesson cards, method and progress explain themselves; nothing starts.
    await page.waitForFunction(() => document.querySelectorAll('#academy-panel [data-doc]').length > 3);
    await explains('.workspace-bar h1', 'destination.academy', 'the workspace title');
    await explains('#academy-panel [data-ac="start"][data-value="sound-and-keys"]', 'academy.lesson', 'a lesson Start button');
    check('the lesson did not start', await page.locator('#academy-panel [data-ac-step]').count() === 0);
    await explains('#academy-panel [data-doc="academy.method"]', 'academy.method', 'the Academy heading');
    check('the method sheet keeps the relocated explanation', /Every lesson starts with sound/.test(await page.textContent('#docs-sheet')));
    await toggleDocs(false);
    measurements.academy_overview_text_normal = await visibleText('#academy-panel');
    check('the Academy overview no longer repeats the method inline', !/Every lesson starts with sound/.test(await page.textContent('#academy-panel')));

    // ---- Normal interaction is restored: a lesson starts and its keyboard is documented in Docs mode.
    await page.click('#academy-panel [data-ac="start"][data-value="sound-and-keys"]');
    await page.waitForSelector('#academy-panel [data-ac-step]');
    check('a lesson starts again in normal mode', true);
    await toggleDocs(true);
    await page.waitForFunction(() => document.querySelector('#academy-panel [data-ac-surface]')?.dataset.doc === 'academy.keyboard');
    const box = await page.locator('#academy-panel [data-ac-surface] [data-kb-diagram]').boundingBox();
    const sounding = () => page.evaluate(() => document.querySelectorAll('#academy-panel .kb-key.down, #academy-panel .kb-key.on, #academy-panel [data-down]').length);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    check('the lesson keyboard opens its sheet and plays nothing', await sheetEntry() === 'academy.keyboard' && await sounding() === 0);
    await explains('#academy-panel .ac-legend', 'academy.legend', 'the marks legend');
    await explains('#academy-panel [data-ac-axis]', 'academy.tonal-axis', 'the Tonal Axis');
    await shot('academy-docs');
    await toggleDocs(false);
    check('turning Docs mode off hides every mark', await page.evaluate(() =>
      getComputedStyle(document.querySelector('#academy-panel [data-ac-surface]')).outlineStyle !== 'dashed'));
    check('turning Docs mode off closes the sheet', await sheetTitle() === null);
    check('the page raised no errors', !errors.length, errors.join(' | '));
  } finally {
    if (process.env.MIA_REPORT) fs.writeFileSync(process.env.MIA_REPORT, JSON.stringify({results, measurements, viewport: `${width}x${height}`, theme}, null, 2));
    console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).map(r => r.name), measurements}, null, 1));
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
