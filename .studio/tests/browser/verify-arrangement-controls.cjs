// SPDX-License-Identifier: GPL-3.0-or-later
// Arrangement controls and track headers on synthetic projects at the program's window sizes minus browser chrome.
// Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-arrangement-controls.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440), MIA_CHROME (87), MIA_SCREENSHOTS (a directory outside
// the repository). It creates projects titled "Controls empty <time>", "Controls dense <time>" and "Controls mixed
// <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const GROUPS = ['Transport', 'Timeline', 'Editing', 'Project'];
const TOOLS = ['keyboard', 'microphone', 'beats'];
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

function geometry() {
  const shown = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
  const box = selector => { const el = document.querySelector(selector); if (!shown(el)) return null; const b = el.getBoundingClientRect(); return {top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, width: b.width}; };
  const rows = selector => new Set([...document.querySelectorAll(selector)].filter(el => shown(el) && !el.parentElement.closest('details:not([open])'))
    .map(el => Math.round(el.getBoundingClientRect().top / 12))).size;
  const toolbar = box('.arrangement-tools');
  const controls = [...document.querySelectorAll('.arrangement-tools button, .arrangement-tools select, .arrangement-tools summary')]
    .filter(el => shown(el) && !el.parentElement.closest('details:not([open])'));
  const outside = toolbar ? controls.filter(el => { const b = el.getBoundingClientRect(); return b.left < toolbar.left - 1 || b.right > toolbar.right + 1 || b.top < toolbar.top - 1 || b.bottom > toolbar.bottom + 1; })
    .map(el => el.getAttribute('aria-label') || el.textContent.trim()) : ['no toolbar'];
  const names = [...document.querySelectorAll('.track-header .track-head .name')].filter(shown);
  return {
    switcher: box('.studio-switcher'), toolbar, switcherRows: rows('.studio-switcher button, .studio-switcher select'),
    toolbarRows: rows('.arrangement-tools > .toolbar-group > button, .arrangement-tools > .toolbar-group > label, .arrangement-tools > .toolbar-group > details > summary'),
    groups: [...document.querySelectorAll('.arrangement-tools > .toolbar-group')].map(el => el.getAttribute('aria-label')),
    outside, sectionRow: Boolean(document.querySelector('.studio-center > .section-index')),
    toolEntries: Object.fromEntries(['keyboard', 'microphone', 'beats'].map(id => [id, [...document.querySelectorAll(`[data-action=creative-dock][data-value=${id}]`)].filter(shown).length])),
    headers: [...document.querySelectorAll('.lane-row:not(.create-row) .track-header')].length,
    lanes: [...document.querySelectorAll('.lane-row:not(.create-row)')].length,
    nameWidths: names.map(el => el.getBoundingClientRect().width),
    mixes: [...document.querySelectorAll('.track-header .track-mix')].filter(shown).map(el => ({label: el.getAttribute('aria-label'), text: el.textContent.trim(), width: el.getBoundingClientRect().width})),
    levels: [...document.querySelectorAll('.track-header .track-level')].filter(el => shown(el) && el.getBoundingClientRect().height >= 20).length,
    page: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
    stuck: (() => { const s = document.getElementById('arrangement-scroll'); const h = document.querySelector('.track-header'); if (!s || !h) return null; const before = h.getBoundingClientRect().left; s.scrollLeft = 400; const after = h.getBoundingClientRect().left; s.scrollLeft = 0; return Math.abs(after - before) < 1; })(),
  };
}

async function main() {
  const browser = await chromium.launch();
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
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
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `controls-${theme}-${name}.png`)}); };
  const open = async id => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
    await page.waitForSelector('#arrangement-scroll', {timeout: 20000});
    await page.waitForTimeout(500);
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    const empty = (await call('create', {title: `Controls empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
    const dense = (await call('create', {title: `Controls dense ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    project = dense;
    for (const name of ['Intro', 'Verse', 'Chorus', 'Bridge', 'Verse 2', 'Chorus 2', 'Outro']) await act('section_append', {name, duration: 16});
    const tracks = [];
    for (let i = 0; i < 18; i += 1) tracks.push((await act('audio_track_create', {name: i === 0 ? 'A rather long Track name for the header' : `Track ${i + 1}`})).changed.id);
    const gains = [[0, -6.5, -0.4], [1, 3, 0.25], [2, -12, -1]];
    for (const [i, gain_db, pan] of gains) await act('track_mix_edit', {track_id: tracks[i], changes: {gain_db, pan}});
    const mixed = (await call('create', {title: `Controls mixed ${stamp}`, kind: 'composition', schema_version: 2})).project;
    project = mixed;
    await act('audio_track_create', {name: 'Produced'});
    const created = await act('production_create', {name: 'Night mix', derive: 'legacy'});
    await call('production_select', {project_id: mixed, revision: created.revision, production_id: created.changed.id});

    for (const [width, height] of sizes) {
      const label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      for (const [kind, id] of [['empty', empty], ['dense', dense]]) {
        await open(id);
        const g = await page.evaluate(geometry);
        check(`${label} ${kind}: the Studio switcher keeps one row`, g.switcherRows === 1 && g.switcher.height <= 48, JSON.stringify([g.switcherRows, g.switcher]));
        check(`${label} ${kind}: the Arrangement toolbar keeps one row`, g.toolbarRows === 1 && g.toolbar.height <= 44, JSON.stringify([g.toolbarRows, g.toolbar]));
        check(`${label} ${kind}: the toolbar groups transport, timeline, editing and project controls`, JSON.stringify(g.groups) === JSON.stringify(GROUPS), JSON.stringify(g.groups));
        check(`${label} ${kind}: every toolbar control lies inside the toolbar`, !g.outside.length, JSON.stringify(g.outside));
        check(`${label} ${kind}: song sections need no row of their own`, !g.sectionRow);
        check(`${label} ${kind}: each tool has one entry`, TOOLS.every(tool => g.toolEntries[tool] === 1), JSON.stringify(g.toolEntries));
        check(`${label} ${kind}: the page itself does not scroll`, g.page === 0, g.page);
        if (kind === 'dense') {
          check(`${label}: every Track lane has a header with mix access and a level area`, g.headers === g.lanes && g.lanes === 18 && g.mixes.length === 18 && g.levels === 18,
            JSON.stringify({headers: g.headers, lanes: g.lanes, mixes: g.mixes.length, levels: g.levels}));
          check(`${label}: Track names keep room beside the mix`, Math.min(...g.nameWidths) >= 90, JSON.stringify(g.nameWidths.slice(0, 3)));
          check(`${label}: the header stays at the left while the timeline scrolls`, g.stuck === true);
        }
        await shot(`${label}-${kind}`);
        for (const tool of TOOLS) {
          await page.click(`[data-action=creative-dock][data-value=${tool}]`);
          await page.waitForSelector('#creative-dock [data-dock-title]');
          await page.waitForTimeout(300);
          const open = await page.evaluate(geometry);
          check(`${label} ${kind}: with ${tool} open each tool still has one entry`, TOOLS.every(t => open.toolEntries[t] === 1), JSON.stringify(open.toolEntries));
          check(`${label} ${kind}: with ${tool} open the toolbar keeps one row`, open.toolbarRows === 1, open.toolbarRows);
          await page.click(`[data-action=creative-dock][data-value=${tool}]`);
          await page.waitForFunction(() => !document.querySelector('#creative-dock'));
        }
      }
    }

    await page.setViewportSize({width: 1366, height: 768 - chrome});
    await open(empty);
    const names = await page.$$eval('.studio-tools .dock-action', nodes => nodes.map(n => n.textContent.trim()));
    check('the tool switch names LYNXtone, Voice and Beat Maker', names.join() === 'LYNXtone,Voice,Beat Maker', names.join());
    await page.click('.create-head');
    await page.waitForSelector('.create-menu [data-create-tool]');
    const chooser = await page.$$eval('.create-menu [data-create-tool]', nodes => nodes.map(n => n.textContent.replace(/\s+/g, ' ').trim()));
    check('the lane + opens Voice, LYNXtone or Beat Maker at its position', ['Voice', 'LYNXtone', 'Beat Maker'].every(t => chooser.some(c => c.startsWith(t))), chooser.join(' | '));
    await page.keyboard.press('Escape');

    project = dense;
    await open(dense);
    const quiet = await page.evaluate(() => { const n = document.getElementById('playhead-status'); const b = n.getBoundingClientRect(); return {quiet: n.hasAttribute('data-quiet'), text: n.textContent, title: n.title, w: b.width, h: b.height}; });
    check('an informational playhead state is a dot with its words in the tooltip and for assistive technology', quiet.quiet && quiet.w <= 12 && quiet.h <= 12 && quiet.text && quiet.title === quiet.text, JSON.stringify(quiet));
    const headers = await page.$$eval('.track-header .track-mix', nodes => nodes.slice(0, 3).map(n => [n.innerText.replace(/\s+/g, ' ').trim(), n.getAttribute('aria-label')]));
    check('the header shows saved gain and pan compactly', headers[0][0] === '−6.5 dB L40' && headers[1][0] === '+3 dB R25' && headers[2][0] === '−12 dB L100', JSON.stringify(headers));
    check('the mix control names the Track and its values in words', headers[0][1] === 'Mix of A rather long Track name for the header: gain minus 6.5 dB, pan 40% left', headers[0][1]);

    await page.focus('.lane-row:not(.create-row) .track-head');
    await page.keyboard.press('Tab');
    check('Tab moves from a Track header to its mix control', await page.evaluate(() => document.activeElement?.classList.contains('track-mix')));
    await page.keyboard.press('Enter');
    await page.waitForSelector('#inspector #track-mix input[name=gain_db]');
    await page.waitForTimeout(200);
    const focus = await page.evaluate(() => ({name: document.activeElement?.name, inInspector: Boolean(document.activeElement?.closest('#inspector')), pressed: document.querySelector('.track-header .track-head')?.getAttribute('aria-pressed')}));
    check('Enter on the mix control selects the Track and focuses its gain in the inspector', focus.name === 'gain_db' && focus.inInspector && focus.pressed === 'true', JSON.stringify(focus));
    const before = (await inspect()).revision;
    await page.fill('#track-mix input[name=gain_db]', '-2');
    await page.click('#track-mix button:has-text("Apply mix")');
    await page.waitForFunction(() => document.querySelector('.track-header .track-mix')?.innerText.replace(/\s+/g, ' ').trim().startsWith('−2 dB'), null, {timeout: 10000});
    const after = await inspect();
    check('applying the mix is one revision-checked edit shown in the header', after.revision !== before && after.project.audio_tracks[0].gain_db === -2, after.revision);
    await shot('mix-inspector');

    await page.click('#inspector-toggle');
    await page.waitForTimeout(200);
    check('the inspector can be hidden', await page.evaluate(() => document.getElementById('inspector').hidden));
    await page.click('.lane-row:not(.create-row) .track-mix');
    await page.waitForSelector('#inspector:not([hidden]) #track-mix');
    check('the mix control shows a hidden inspector', true);

    project = mixed;
    await open(mixed);
    await page.click('.track-header .track-mix');
    await page.waitForSelector('#inspector #track-mix');
    const produced = await page.evaluate(() => ({text: document.getElementById('track-mix').textContent, form: Boolean(document.querySelector('#track-mix form')), mixer: Boolean(document.querySelector('#track-mix [data-action=studio-mode][data-value=Mixer]'))}));
    check('with a named Production the Track mix points to the Mixer instead of the legacy form', !produced.form && produced.mixer && produced.text.includes('Night mix'), JSON.stringify(produced));

    await page.click('.section-index > summary');
    const menu = await page.$$eval('.section-index [data-command=jump_section]', nodes => nodes.length);
    check('the sections menu offers the jump list', menu >= 1, menu);
    await page.keyboard.press('Escape');

    const docs = await page.evaluate(async () => {
      const {DOCS, TARGETS} = await import('/docs-catalog.js');
      return ['studio.track-mix', 'studio.arrangement-tools'].every(id => DOCS[id]) && TARGETS.some(([s, id]) => s.includes('.track-mix') && id === 'studio.track-mix');
    });
    check('Docs explain the toolbar groups and the Track mix', docs);
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    const failed = results.filter(r => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ' — ' + r.detail}`);
    console.log(`${results.length - failed.length}/${results.length} checks passed`);
    await browser.close();
    if (failed.length || !results.length) process.exitCode = 1;
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
