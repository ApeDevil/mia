// SPDX-License-Identifier: GPL-3.0-or-later
// Responsive and resizable Studio panels on synthetic projects, at the program's window sizes minus browser chrome:
// the arrangement's share beside each tool, pointer and keyboard resizing kept per tool in this browser, Focus,
// Reset, collapse, side areas folding before the centre, and no hidden, overlapping or unreachable control. Run
// against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-studio-layout.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440) are window sizes; MIA_CHROME (87) is subtracted from
// their height. MIA_SCREENSHOTS names a directory outside the repository for screenshots. It creates projects titled
// "Layout empty <time>" and "Layout song <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const SHARES = {keyboard: 0.4, microphone: 0.55, beats: 0.45};
const READY = {keyboard: '[data-dock-keyboard]:not([hidden]) [data-kb-surface]', microphone: '[data-dock-microphone]:not([hidden])', beats: '[data-dock-beats]:not([hidden]) [data-beat-circle]'};
const WRITES = /^(composition_apply|composition_undo|composition_redo|render|clip_|pattern_|section_|tempo_|instrument_|audio_clip_|track_)/;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
  context.on('request', request => {
    let operation = '';
    try { operation = JSON.parse(request.postData() || '{}').operation || ''; } catch {}
    requests.push({path: new URL(request.url()).pathname, operation});
  });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  let project;
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const D = '#creative-dock';
  const writesSince = from => requests.slice(from).filter(r => r.path === '/api/operation' && WRITES.test(r.operation)).map(r => r.operation);
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('mia:studio-layout') || 'null'));
  let label = '';
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `layout-${label}-${theme}-${name}.png`)}); };

  // The arrangement's part of the centre's shared height, and the geometry every state must keep.
  const split = () => page.evaluate(() => {
    const centre = document.querySelector('.studio-center'), scroll = document.getElementById('arrangement-scroll'), tool = document.getElementById('creative-dock');
    const shown = node => Boolean(node?.getClientRects().length);
    const arrangement = shown(scroll) ? scroll.getBoundingClientRect().height : 0, dock = shown(tool) ? tool.getBoundingClientRect().height : 0;
    return {arrangement, dock, share: arrangement / Math.max(1, arrangement + dock), focused: centre.classList.contains('tool-focused'),
      separator: tool?.querySelector('[data-resize=creative]')?.getAttribute('aria-valuenow') ?? null};
  });
  const sound = async name => {
    const facts = await page.evaluate(() => {
      const viewport = {width: innerWidth, height: innerHeight};
      const transport = document.querySelector('.transport').getBoundingClientRect();
      const studio = document.querySelector('.studio-center')?.getBoundingClientRect();
      const fixed = ['.app-header', '.studio-switcher', '.arrangement-tools', '.creative-dock-bar', '.transport'];
      const hidden = [], covered = [];
      for (const selector of fixed) for (const bar of document.querySelectorAll(selector)) {
        if (!bar.getClientRects().length) continue;
        for (const control of bar.querySelectorAll('button, input, select, output, [role=separator]')) {
          if (!control.getClientRects().length || control.closest('[hidden]') || (control.closest('details:not([open])') && !control.closest('summary')) || getComputedStyle(control).visibility === 'hidden') continue;
          const r = control.getBoundingClientRect();
          if (r.width < 2 || r.height < 2 || r.left < -1 || r.top < -1 || r.right > viewport.width + 1 || r.bottom > viewport.height + 1) { hidden.push(`${selector} ${control.dataset.dock || control.dataset.action || control.id || control.name || control.tagName} ${Math.round(r.left)},${Math.round(r.top)}`); continue; }
          if (r.width < 1 || control.tagName === 'OUTPUT') continue;
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (at && !control.contains(at) && !at.contains(control)) covered.push(`${selector} ${control.dataset.dock || control.dataset.action || control.id || control.tagName} by ${at.className || at.tagName}`);
        }
      }
      return {viewport, pageScrolls: document.scrollingElement.scrollHeight > innerHeight + 1 || document.scrollingElement.scrollWidth > innerWidth + 1,
        studioAboveTransport: !studio || studio.bottom <= transport.top + 1, transportShown: transport.bottom <= innerHeight + 1 && transport.height > 30, hidden, covered};
    });
    check(`${label} ${name}: no page scrolling; the transport stays below the Studio`, !facts.pageScrolls && facts.studioAboveTransport && facts.transportShown, JSON.stringify(facts));
    check(`${label} ${name}: no control of the bars is hidden or covered`, !facts.hidden.length && !facts.covered.length, JSON.stringify({hidden: facts.hidden, covered: facts.covered}));
  };
  const openTool = async tool => {
    await page.click(`[data-action=creative-dock][data-value=${tool}]`);
    await page.waitForSelector(`${D} ${READY[tool]}`);
    await page.waitForFunction(t => document.querySelector('#creative-dock [data-dock-title]')?.dataset.dockTitle === t, tool);
    await settle(300);
  };
  const near = (value, expected, tolerance = 0.03) => Math.abs(value - expected) <= tolerance;

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { for (const key of ['creative-dock', 'studio-layout', 'inspector-width', 'resources-width', 'inspector-collapsed', 'resources-open', 'detail-open']) localStorage.removeItem(`mia:${key}`); });
    const stamp = new Date().toISOString().slice(11, 19);
    const empty = (await call('create', {title: `Layout empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    project = (await call('create', {title: `Layout song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 110})).project;
    const song = project;
    await act('section_append', {name: 'Verse', duration: 32});
    await act('section_append', {name: 'Chorus', duration: 32});
    for (const name of ['Bass', 'Pad', 'Lead', 'Drums', 'Keys', 'Strings', 'Choir', 'FX']) await act('audio_track_create', {name});
    const detail = await inspect();
    check('fixture: a song of over 64 beats with eight Audio Tracks', detail.project.beats >= 64 && (detail.project.audio_tracks || []).length === 8,
      JSON.stringify([detail.project.beats, (detail.project.audio_tracks || []).length]));
    const mark = requests.length;

    for (const [windowWidth, windowHeight] of sizes) {
      label = `${windowWidth}x${windowHeight}`;
      await page.setViewportSize({width: windowWidth, height: windowHeight - chrome});
      for (const [name, id] of [['empty', empty], ['song', song]]) {
        await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
        await page.waitForSelector('#arrangement-scroll');
        await settle(300);
        let now = await split();
        check(`${label} ${name}: the arrangement alone has the whole centre`, now.dock === 0 && now.arrangement > 100 && !now.focused, JSON.stringify(now));
        await sound(`${name} alone`);
        await shot(`${name}-alone`);
        for (const tool of Object.keys(SHARES)) {
          await openTool(tool);
          now = await split();
          check(`${label} ${name}: ${tool} opens with the arrangement at ${SHARES[tool] * 100}%`, near(now.share, SHARES[tool]) || now.arrangement === 120 || now.dock === 160,
            JSON.stringify(now));
          await sound(`${name} ${tool}`);
          await shot(`${name}-${tool}`);
        }
        await page.click('[data-action=creative-dock][data-value=beats]');
        await page.waitForFunction(() => !document.getElementById('creative-dock'));
      }
    }

    // ---- Interaction at the first size: keys, pointer, per-tool memory, focus, reset, collapse, clamping.
    label = `${firstWidth}x${firstHeight}`;
    await page.setViewportSize({width: firstWidth, height: firstHeight - chrome});
    await page.goto(`${appURL}#studio?view=Arrangement&project=${song}`);
    await page.waitForSelector('#arrangement-scroll');
    await openTool('keyboard');
    const separator = `${D} [data-resize=creative]`;
    check('the line between arrangement and tool is a keyboard-operable window splitter', await page.evaluate(s => {
      const n = document.querySelector(s);
      return n.getAttribute('role') === 'separator' && n.tabIndex === 0 && n.getAttribute('aria-orientation') === 'horizontal' && n.getAttribute('aria-controls') === 'creative-dock';
    }, separator));
    await page.focus(separator);
    check('the splitter reports the arrangement share', await page.getAttribute(separator, 'aria-valuenow') === '40');
    let before = await split();
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    await settle(150);
    let now = await split();
    check('ArrowUp gives the tool more room and keeps the focus on the line', now.dock > before.dock + 20 && near(now.share, 0.3)
      && await page.evaluate(s => document.activeElement === document.querySelector(s), separator) && await page.getAttribute(separator, 'aria-valuenow') === '30', JSON.stringify({before, now}));
    check('the proportion is kept for LYNXtone in this browser', (await stored())?.shares?.keyboard === 0.3, JSON.stringify(await stored()));
    await page.keyboard.press('End'); await settle(150);
    now = await split();
    check('End leaves the tool at least its minimum', now.dock >= 159 && await page.getAttribute(separator, 'aria-valuenow') === '90', JSON.stringify(now));
    await page.keyboard.press('Home'); await settle(150);
    now = await split();
    check('Home leaves the arrangement at least its minimum', now.arrangement >= 119, JSON.stringify(now));
    const handle = await page.locator(separator).boundingBox();
    before = await split();
    await page.mouse.move(handle.x + 300, handle.y + 3);
    await page.mouse.down(); await page.mouse.move(handle.x + 300, handle.y + 120, {steps: 6}); await page.mouse.up();
    await settle(150);
    now = await split();
    check('dragging the line down gives the arrangement more room', now.arrangement > before.arrangement + 80, JSON.stringify({before, now}));
    const dragged = (await stored()).shares.keyboard;
    await openTool('microphone');
    check('Voice keeps its own proportion', near((await split()).share, SHARES.microphone));
    await openTool('keyboard');
    check('LYNXtone comes back at its kept proportion', near((await split()).share, dragged, 0.04), JSON.stringify([await split(), dragged]));
    await page.reload();
    await page.waitForSelector(`${D} ${READY.keyboard}`);
    await settle(400);
    check('the proportion survives a reload', near((await split()).share, dragged, 0.04), JSON.stringify(await split()));

    await page.click(`${D} [data-dock=focus]`);
    await settle(200);
    now = await split();
    check('Focus gives the whole centre to the tool and hides the arrangement', now.focused && now.arrangement === 0 && now.dock > 300
      && !(await page.isVisible('.arrangement-tools')), JSON.stringify(now));
    check('Focus keeps the keyboard focus on its button, pressed', await page.evaluate(() => document.activeElement?.dataset.dock === 'focus')
      && await page.getAttribute(`${D} [data-dock=focus]`, 'aria-pressed') === 'true');
    await sound('focused');
    await shot('focused');
    await page.keyboard.press('Shift+F');
    await settle(200);
    now = await split();
    check('Shift+F shows the arrangement again at the kept proportion', !now.focused && near(now.share, dragged, 0.04), JSON.stringify(now));
    await page.keyboard.press('Shift+F');
    await settle(200);
    check('Shift+F focuses the tool', (await split()).focused);
    await page.click(`${D} [data-dock=reset-size]`);
    await settle(200);
    now = await split();
    check('Reset returns LYNXtone to 40% and ends its focus', !now.focused && near(now.share, SHARES.keyboard) && !(await stored()).shares.keyboard, JSON.stringify([now, await stored()]));
    await page.dblclick(separator);
    check('double-clicking the line also resets', near((await split()).share, SHARES.keyboard));
    await page.click(`${D} [data-dock=collapse]`);
    await page.waitForSelector(`${D}.collapsed`);
    now = await split();
    check('a collapsed tool leaves the arrangement nearly the whole centre', now.share > 0.8, JSON.stringify(now));
    await page.click(`${D} [data-dock=collapse]`);
    await page.waitForSelector(`${D}:not(.collapsed) ${READY.keyboard}`);

    await page.setViewportSize({width: firstWidth, height: 520});
    await settle(400);
    now = await split();
    check('a low window keeps the tool its minimum and the arrangement the rest', now.dock >= 159 && now.arrangement >= 0, JSON.stringify(now));
    label = `${firstWidth}x520`;
    await sound('low window');
    await page.setViewportSize({width: firstWidth, height: firstHeight - chrome});
    await settle(400);
    check('restoring the window restores the proportion, not a clamped one', near((await split()).share, SHARES.keyboard), JSON.stringify(await split()));
    label = `${firstWidth}x${firstHeight}`;

    // ---- Side areas fold before the centre, and come back on request.
    await page.click(`${D} [data-dock=close]`);
    await page.waitForFunction(() => !document.getElementById('creative-dock'));
    await page.evaluate(() => { localStorage.setItem('mia:inspector-width', '480'); localStorage.setItem('mia:resources-width', '480'); localStorage.setItem('mia:resources-open', 'true'); localStorage.setItem('mia:inspector-collapsed', 'false'); });
    await page.reload();
    await page.waitForSelector('#arrangement-scroll');
    await settle(300);
    const sides = () => page.evaluate(() => ({inspector: !document.getElementById('inspector').hidden, resources: !document.getElementById('resource-panel').hidden,
      centre: document.querySelector('.studio-center').getBoundingClientRect().width,
      squeezed: [...document.querySelectorAll('[data-squeezed]')].map(n => n.id)}));
    let side = await sides();
    check('at 1366 wide Resources fold first and the centre keeps its room', side.inspector && !side.resources && side.centre >= 560 && side.squeezed.includes('resources-toggle'), JSON.stringify(side));
    await page.click('#resources-toggle');
    await settle(200);
    side = await sides();
    check('Resources open on request and the inspector folds instead', side.resources && !side.inspector && side.squeezed.includes('inspector-toggle'), JSON.stringify(side));
    await sound('resources kept');
    await page.setViewportSize({width: 1920, height: 1080 - chrome});
    await settle(300);
    side = await sides();
    check('at 1920 wide both side areas fit beside the centre', side.resources && side.inspector && !side.squeezed.length, JSON.stringify(side));
    const inspectorLine = '#inspector [data-resize=inspector]';
    await page.focus(inspectorLine);
    const width = Number(await page.getAttribute(inspectorLine, 'aria-valuenow'));
    await page.keyboard.press('ArrowRight');
    await settle(150);
    check('ArrowRight on the inspector line narrows the inspector', Number(await page.getAttribute(inspectorLine, 'aria-valuenow')) === width - 16
      && JSON.parse(await page.evaluate(() => localStorage.getItem('mia:inspector-width'))) === width - 16);
    await page.dblclick(inspectorLine);
    check('double-clicking the inspector line resets its width', JSON.parse(await page.evaluate(() => localStorage.getItem('mia:inspector-width'))) === 298);

    check('resizing, focus and folding wrote nothing to the projects', writesSince(mark).length === 0, JSON.stringify(writesSince(mark)));
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, sizes: sizes.map(s => s.join('x')), theme, checks: results.length}, null, 1));
  } catch (error) {
    console.log(JSON.stringify({ok: false, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
