// SPDX-License-Identifier: GPL-3.0-or-later
// Studio without its secondary views (issue #156, piece P13 of program #142) on original synthetic projects, at the
// program's window sizes minus browser chrome. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-studio-parity.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440), MIA_CHROME (87), MIA_SCREENSHOTS (a directory outside
// the repository). Per size it creates "Parity <size> <time>" (one sine Track, one Clip), then goes through the retired
// addresses and links, history, shortcuts, Docs and resizing, and the create → edit → mix → review flow in the
// Arrangement: an Event added in the detail editor, a Track mix applied, a render from the project controls and its
// review in the inspector. It writes nothing else.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(event_add|event_edit|event_remove|composition_apply|composition_undo|composition_redo|track_mix_edit|production_edit|production_select|render|audio_clip_add|instrument_track_create|tempo_point_set|vocal_take_select|vocal_take_unselect|create|section_append|graph_save|native_instrument_create|pattern_create|clip_place)$/;
const EXPECTED_WRITES = new Set(['event_add', 'track_mix_edit', 'render']);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const sine = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .9, release: .05}), node('vca', 'vca'), node('out', 'amplitude', {level: .4})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

function surface() {
  const shown = el => Boolean(el && el.getClientRects().length && !el.closest('[hidden]'));
  const inspector = document.getElementById('inspector');
  const switcher = document.querySelector('.studio-switcher');
  const box = el => el ? el.getBoundingClientRect() : null;
  const keys = [...document.querySelectorAll('[data-dock-keyboard] [data-kb-key]')];
  const dock = box(document.querySelector('.creative-dock')), transport = box(document.querySelector('.transport'));
  return {
    hash: location.hash,
    tabs: document.querySelectorAll('[data-action=studio-mode], .studio-switcher .workspace-tabs').length,
    switcherHeight: switcher ? Math.round(switcher.getBoundingClientRect().height) : null,
    switcherOverflow: switcher ? switcher.scrollWidth - switcher.clientWidth : null,
    toolbarHeight: Math.round(document.querySelector('.arrangement-tools')?.getBoundingClientRect().height || 0),
    toggles: ['resources-toggle', 'editor-toggle', 'mixer-toggle', 'review-toggle'].every(id => shown(document.getElementById(id))),
    tools: document.querySelectorAll('.studio-tools [data-action=creative-dock]').length,
    arrangement: shown(document.getElementById('arrangement-scroll')),
    detail: shown(document.getElementById('detail-dock')),
    mixer: shown(document.getElementById('mixer-dock')),
    dockTool: document.querySelector('.creative-dock [data-dock-title]')?.dataset.dockTitle ?? null,
    focused: Boolean(document.querySelector('.studio-center.tool-focused')),
    keys: {total: keys.length, visible: keys.filter(key => { const b = key.getBoundingClientRect(); return b.height > 0 && b.top >= (dock?.top ?? 0) && b.bottom <= Math.min(dock?.bottom ?? innerHeight, transport?.top ?? innerHeight) + 1; }).length},
    inspector: {shown: shown(inspector), view: inspector.querySelector('[data-action=inspector-view][aria-pressed=true]')?.dataset.value ?? null,
      views: [...inspector.querySelectorAll('[data-action=inspector-view]')].map(tab => tab.dataset.value),
      review: shown(inspector.querySelector('.review-inspector')), profile: shown(inspector.querySelector('#keyboard-inspector [data-kb-inspector]')),
      calibrate: Boolean(inspector.querySelector('#keyboard-inspector [data-kb=calibrate]')), importKeymap: Boolean(inspector.querySelector('#keyboard-inspector [data-kb-import=keymap]')),
      legend: Boolean(inspector.querySelector('#keyboard-inspector .kb-legend-box')),
      reviewState: inspector.querySelector('.review-render-state [data-render-state]')?.dataset.renderState ?? null,
      measured: inspector.querySelector('.review-shown .measured')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
      overflow: inspector.scrollWidth - inspector.clientWidth},
    vocal: shown(document.querySelector('#detail-content .vocal-authoring')),
    instruments: shown(document.querySelector('#detail-content .graph-instruments')),
    piano: shown(document.querySelector('#detail-content .piano-roll')),
    render: document.querySelector('#render-control [data-render-state]')?.dataset.renderState ?? null,
    page: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
    pageX: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    notice: document.getElementById('notice')?.textContent.trim() || ''};
}

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const errors = [], operations = [];
  try {
    for (const [width, height] of sizes) {
      const label = `${width}x${height}`;
      const context = await browser.newContext({viewport: {width, height: height - chrome}, deviceScaleFactor: 1, colorScheme: theme});
      await context.addInitScript(value => { if (location.protocol.startsWith('http')) localStorage.setItem('mia:theme', JSON.stringify(value)); }, theme);
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(`${label}: ${error.message}`));
      page.on('console', message => { if (message.type() === 'error' && !/status of (400|409|503)/.test(message.text())) errors.push(`${label}: ${message.text()}`); });
      page.on('response', response => { if (response.status() === 503 && !response.url().endsWith('/api/events')) errors.push(`${label}: 503 ${response.url()}`); });
      page.on('request', request => {
        if (!request.url().endsWith('/api/operation')) return;
        try { operations.push(JSON.parse(request.postData()).operation); } catch { /* not an operation body */ }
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
      const s = () => page.evaluate(surface);
      const shot = async name => {
        if (!screenshots) return;
        fs.mkdirSync(screenshots, {recursive: true});
        await page.screenshot({path: path.join(screenshots, `parity-${label}-${theme}-${name}.png`)});
      };
      const studio = `#studio?view=Arrangement&project=`;
      const settle = () => page.waitForTimeout(350);
      const open = async hash => {
        await page.goto('about:blank');
        await page.goto(`${appURL}${hash}`);
        await page.waitForSelector('#arrangement-scroll', {state: 'attached', timeout: 20000});
        await settle();
      };
      const fromProjects = async hash => {
        await page.goto('about:blank');
        await page.goto(`${appURL}#projects?project=${project}`);
        await page.waitForSelector('#project-results', {timeout: 20000});
        await page.evaluate(hash => { location.hash = hash; }, hash);
        await page.waitForSelector('#arrangement-scroll', {state: 'attached', timeout: 20000});
        await settle();
      };
      const resetPrefs = () => page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key !== 'mia:theme') localStorage.removeItem(key); });

      await page.goto(appURL);
      await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
      await resetPrefs();
      const stamp = new Date().toISOString().slice(11, 19);
      project = (await call('create', {title: `Parity ${label} ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
      await act('section_append', {name: 'Body', duration: 16});
      await call('graph_save', {project_id: project, graph_id: 'tone', name: 'Tone', graph: sine});
      const instrument = (await act('native_instrument_create', {graph_id: 'tone', owner_id: project, name: 'Tone', voices: 2})).changed.id;
      const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Tone'}})).changed.id;
      const pattern = (await act('pattern_create', {name: 'Line', duration: 8, events: [{kind: 'note', beat: 0, duration: 2, key: 60, velocity: 100}]})).changed.id;
      await act('clip_place', {pattern, track, start: 0});
      operations.length = 0;

      // ---- One Studio row: tools, panels and the project; no row of views.
      await open(`${studio}${project}`);
      let v = await s();
      check(`${label}: Studio shows no row of views`, v.tabs === 0, v.tabs);
      check(`${label}: the Studio row keeps the tools, the panel toggles and the project`, v.tools === 3 && v.toggles && await page.isVisible('#project'), JSON.stringify(v));
      check(`${label}: the Studio row is one line and fits`, v.switcherHeight <= 48 && v.switcherOverflow <= 1, `${v.switcherHeight} ${v.switcherOverflow}`);
      check(`${label}: the page itself does not scroll`, v.page <= 0 && v.pageX <= 0, `${v.page} ${v.pageX}`);
      await shot('arrangement');

      // ---- Retired addresses arrive where their work went, without a history entry of their own.
      for (const [view, expect] of [
        ['Editor', x => x.detail && x.arrangement],
        ['Mixer', x => x.mixer && x.arrangement],
        ['Review', x => x.inspector.review && x.inspector.view === 'review' && x.arrangement],
        ['Keyboard', x => x.dockTool === 'keyboard' && x.focused && x.inspector.view === 'keyboard' && x.inspector.profile]]) {
        await resetPrefs();
        await fromProjects(`#studio?view=${view}&project=${project}`);
        if (view === 'Keyboard') await page.waitForSelector('#keyboard-inspector [data-kb-inspector]', {timeout: 15000});
        v = await s();
        const canonical = `${studio}${project}${view === 'Keyboard' ? '&tool=keyboard' : ''}`;
        check(`${label}: the old ${view} address is rewritten to the Arrangement`, v.hash === canonical, v.hash);
        check(`${label}: the old ${view} address arrives at its place in the Arrangement`, expect(v), JSON.stringify(v));
        check(`${label}: no row of views after the old ${view} address`, v.tabs === 0);
        if (view === 'Keyboard') {
          check(`${label}: Full Keyboard shows every key`, v.keys.total === 64 && v.keys.visible === 64, JSON.stringify(v.keys));
          check(`${label}: the keyboard profile keeps calibration, keymap import and the legend`, v.inspector.calibrate && v.inspector.importKeymap && v.inspector.legend, JSON.stringify(v.inspector));
          await shot('full-keyboard');
        }
        await page.goBack();
        await page.waitForFunction(() => location.hash.startsWith('#projects'), null, {timeout: 10000});
        check(`${label}: Back from the old ${view} address returns to Projects`, true);
        await page.goForward();
        await page.waitForSelector('#arrangement-scroll', {state: 'attached', timeout: 20000});
        check(`${label}: Forward returns to the Arrangement`, (await s()).hash.startsWith(studio));
      }

      // ---- The links that named a retired view.
      await resetPrefs();
      await page.goto('about:blank');
      await page.goto(`${appURL}#projects?project=${project}`);
      await page.waitForSelector(`.selected-project [data-action=studio-open][data-value=review], [data-action=studio-open][data-value=review]`, {timeout: 20000});
      await page.click('[data-action=studio-open][data-value=review]');
      await page.waitForSelector('#inspector .review-inspector', {timeout: 20000});
      check(`${label}: Open Review on a project arrives at Review beside the song`, (await s()).arrangement);
      if (!await page.isVisible('[data-action=open-vocal-editor]')) await page.click('#resources-toggle');
      await page.click('[data-action=open-vocal-editor]');
      await page.waitForFunction(() => document.querySelector('#detail-content .vocal-authoring')?.getClientRects().length > 0, null, {timeout: 10000})
        .catch(async error => { console.error(JSON.stringify(await s())); throw error; });
      check(`${label}: Vocal authoring opens in the detail editor`, (await s()).vocal);
      await page.click(`[data-command=track][data-value="${track}"]`);
      await page.waitForSelector('#inspector [data-action=manage-instrument]', {timeout: 10000});
      await page.click('#inspector [data-action=manage-instrument]');
      await page.waitForFunction(() => document.querySelector('#detail-content .graph-instruments')?.getClientRects().length > 0, null, {timeout: 10000});
      check(`${label}: Manage Instrument opens the Instruments in the detail editor`, (await s()).instruments);

      // ---- Create → edit → mix → review in the Arrangement.
      await resetPrefs();
      await open(`${studio}${project}`);
      operations.length = 0;
      const before = (await call('project', {project_id: project})).project.revision;
      await page.dblclick('.arrangement-scroll .music-block[data-command=clip]');
      await page.waitForFunction(() => document.querySelector('#detail-content .piano-roll')?.getClientRects().length > 0, null, {timeout: 10000})
        .catch(async error => { console.error(JSON.stringify(await s()), await page.evaluate(() => document.getElementById('detail-content')?.innerHTML.slice(0, 600))); throw error; });
      check(`${label}: a double-clicked Clip opens its notes beside the song`, (await s()).piano && (await s()).arrangement);
      const add = page.locator('#detail-content form[data-compose-form=event_add]');
      await add.locator('input[name=beat]').fill('4');
      await add.locator('input[name=key]').fill('67');
      await add.locator('button').click();
      await page.waitForFunction(revision => document.querySelector('.context-revision')?.textContent.trim() === `Creative r${revision + 1}`, before, {timeout: 15000}).catch(() => {});
      const edited = (await call('project', {project_id: project})).project, events = edited.patterns.flatMap(item => item.events || []);
      check(`${label}: the Event is added as a new revision`, edited.revision === before + 1 && events.some(event => event.key === 67 && event.beat === 4), `${before} ${edited.revision}`);
      await page.keyboard.press('Escape');
      await page.click('#arrangement-scroll', {position: {x: 5, y: 5}}).catch(() => {});
      await page.keyboard.press('x');
      await page.waitForSelector('#mixer-dock', {timeout: 10000});
      check(`${label}: X opens the Mixer under the song`, (await s()).mixer && (await s()).arrangement);
      await page.click(`[data-track-header] [data-action=track-mix][data-value="${track}"]`);
      await page.waitForSelector('#track-mix form[data-track-mix]', {timeout: 10000});
      await page.fill('#track-mix input[name=gain_db]', '-4');
      await page.click('#track-mix form[data-track-mix] button:has-text("Apply mix")');
      await page.waitForFunction(() => /−4|-4/.test(document.querySelector('[data-track-header] .track-mix')?.textContent || ''), null, {timeout: 15000}).catch(() => {});
      const mixed = (await call('project', {project_id: project})).project.tracks.find(item => item.id === track);
      check(`${label}: the Track mix is applied from the header`, mixed.gain_db === -4, mixed.gain_db);
      await page.click('#render-control [data-action=render-project]');
      await page.waitForFunction(() => document.querySelector('#render-control [data-render-state]')?.dataset.renderState === 'current', null, {timeout: 240000});
      await page.click('#arrangement-scroll', {position: {x: 5, y: 5}}).catch(() => {});
      await page.keyboard.press('v');
      await page.waitForSelector('#inspector .review-inspector', {timeout: 15000});
      await page.waitForFunction(() => document.querySelector('#inspector .review-render-state [data-render-state]')?.dataset.renderState === 'current', null, {timeout: 30000});
      v = await s();
      check(`${label}: V shows the current render in Review`, v.inspector.reviewState === 'current' && v.arrangement, JSON.stringify(v.inspector));
      check(`${label}: Review names every delivery measurement`, /LUFS/.test(v.inspector.measured) && /dBTP/.test(v.inspector.measured) && /LRA/.test(v.inspector.measured) && /PLR/.test(v.inspector.measured) && /correlation/.test(v.inspector.measured), v.inspector.measured);
      check(`${label}: Review fits the inspector`, v.inspector.overflow <= 1, v.inspector.overflow);
      await shot('review');
      const writes = [...new Set(operations.filter(name => WRITES.test(name)))];
      check(`${label}: the flow writes only its edit, its mix and its render`, writes.every(name => EXPECTED_WRITES.has(name)) && writes.length === 3, writes);

      // ---- Shortcuts, Docs and resizing with LYNXtone open.
      await page.click('[data-action=creative-dock][data-value=keyboard]');
      await page.waitForSelector('[data-dock-keyboard] [data-kb-main]', {timeout: 15000});
      v = await s();
      check(`${label}: the inspector offers the keyboard profile while LYNXtone is open`, v.inspector.views.includes('keyboard'), v.inspector.views);
      await page.click('[data-dock=expand][data-tool=keyboard]');
      await page.waitForSelector('#keyboard-inspector [data-kb-inspector]', {timeout: 10000});
      v = await s();
      check(`${label}: Full Keyboard focuses LYNXtone and shows its profile`, v.focused && v.inspector.view === 'keyboard', JSON.stringify(v));
      await page.click('#docs-toggle');
      await page.click('[data-dock=expand][data-tool=keyboard]');
      await page.waitForFunction(() => !document.getElementById('docs-sheet').hidden);
      check(`${label}: Docs explains Full Keyboard`, await page.getAttribute('#docs-sheet [data-docs-entry]', 'data-docs-entry') === 'dock.full-keyboard');
      await page.click('#docs-sheet [data-docs-close]');
      await page.click('#keyboard-inspector h2');
      await page.waitForFunction(() => !document.getElementById('docs-sheet').hidden);
      check(`${label}: Docs explains the keyboard profile`, await page.getAttribute('#docs-sheet [data-docs-entry]', 'data-docs-entry') === 'keyboard.profile');
      await page.click('#docs-sheet [data-docs-close]');
      await page.click('#docs-toggle');
      await page.keyboard.press('Shift+F');
      await settle();
      check(`${label}: Shift+F shows the arrangement again`, !(await s()).focused && (await s()).arrangement);
      for (const [w, h] of sizes) {
        await page.setViewportSize({width: w, height: h - chrome});
        await settle();
        v = await s();
        check(`${label}: resized to ${w}x${h} the page does not scroll and the row fits`, v.page <= 0 && v.pageX <= 0 && v.switcherOverflow <= 1 && v.tabs === 0, JSON.stringify(v));
      }
      await page.setViewportSize({width, height: height - chrome});
      await page.click('[data-action=creative-dock][data-value=keyboard]');
      await settle();
      v = await s();
      check(`${label}: closing LYNXtone returns the inspector to the selection`, v.dockTool === null && v.inspector.view !== 'keyboard', JSON.stringify(v.inspector));
      await context.close();
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, checks: results.length, theme, sizes: sizes.map(size => size.join('x'))}, null, 1));
  } catch (error) {
    console.log(JSON.stringify({ok: false, error: error.message, errors: errors.slice(0, 5), results: results.slice(-5)}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
