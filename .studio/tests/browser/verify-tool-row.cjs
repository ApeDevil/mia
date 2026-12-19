// SPDX-License-Identifier: GPL-3.0-or-later
// The Studio Tools row on synthetic projects: one persistent row of six grouped tabs between the Timeline and the
// bottom panel, the header without a tool switch, one panel at a time in its tab's tone, click to open and collapse,
// the separator above the row, double-click and Shift+Enter to maximize, Esc after inner actions, Sample Lab in Studio,
// and a Beat Maker draft and the playing song kept through every switch. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-tool-row.cjs
// MIA_SIZES (default 1366x768,1920x1080) are window sizes; MIA_CHROME (87) is subtracted from their height.
// MIA_SCREENSHOTS names a directory outside the repository for screenshots. It creates projects titled
// "Tools row <time>" and "Tools song <time>" and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const TABS = ['keyboard', 'microphone', 'beats', 'bass', 'editor', 'sample', 'mixer'];
const LABELS = ['LYNXtone', 'Voice', 'Beat Maker', 'Bass', 'Clip Editor', 'Sample Lab', 'Mixer'];
const PANELS = {keyboard: '#creative-dock', microphone: '#creative-dock', beats: '#creative-dock', editor: '#detail-dock', sample: '#sample-dock', mixer: '#mixer-dock'};
const SEPARATORS = {keyboard: 'creative', microphone: 'creative', beats: 'creative', editor: 'editor', sample: 'sample', mixer: 'mixer'};
const READY = {keyboard: '#creative-dock [data-dock-keyboard]:not([hidden]) [data-kb-surface]', microphone: '#creative-dock [data-dock-microphone]:not([hidden])',
  beats: '#creative-dock [data-dock-beats]:not([hidden]) [data-beat-circle]', editor: '#detail-dock:not([hidden])', sample: '#sample-dock:not([hidden]) .lab-shell', mixer: '#mixer-dock .mixer-dock-body'};
const WRITES = /^(composition_apply|composition_undo|composition_redo|render|clip_|pattern_|section_|tempo_|instrument_|audio_clip_|track_)/;
const RINGS = [[0, 1, 2, 3], [.5, 1.5, 2.5, 3.5]];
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
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|404|409)/.test(message.text())) errors.push(message.text()); });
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
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const writesSince = from => requests.slice(from).filter(r => r.path === '/api/operation' && WRITES.test(r.operation)).map(r => r.operation);
  let label = '';
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `tool-row-${label}-${theme}-${name}.png`)}); };
  const tab = id => `#tool-row [data-tool-tab=${id}]`;
  const studio = async id => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${id}`);
    await page.waitForSelector('#arrangement-scroll');
    await page.waitForSelector('#tool-row [data-tool-tab]');
    await settle(300);
  };
  const facts = () => page.evaluate(([PANELS]) => {
    const box = node => { if (!node || !node.getClientRects().length) return null; const r = node.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height}; };
    const row = document.getElementById('tool-row');
    const expanded = [...row.querySelectorAll('[data-tool-tab]')].filter(n => n.getAttribute('aria-expanded') === 'true').map(n => n.dataset.toolTab);
    const shownPanels = Object.entries(PANELS).filter(([, s]) => { const n = document.querySelector(s); return n && n.getClientRects().length && !n.classList.contains('collapsed'); }).map(([id]) => id);
    const active = expanded[0] && row.querySelector(`[data-tool-tab=${expanded[0]}]`), panel = expanded[0] && document.querySelector(PANELS[expanded[0]]);
    return {row: box(row), timeline: box(document.getElementById('arrangement-scroll')), song: box(document.querySelector('#song-transport > .song-transport-controls')),
      transport: box(document.querySelector('.transport')), centre: box(document.querySelector('.studio-center')), expanded, shownPanels,
      panel: box(panel), separator: row.querySelector('[data-resize]')?.dataset.resize || null,
      tones: active && panel ? [getComputedStyle(active).backgroundColor, getComputedStyle(panel).backgroundColor] : null,
      held: [...row.querySelectorAll('[data-held]')].map(n => n.dataset.toolTab), maximized: [...row.querySelectorAll('[data-maximized]')].map(n => n.dataset.toolTab),
      focus: document.activeElement?.dataset.toolTab || document.activeElement?.id || document.activeElement?.tagName};
  }, [PANELS]);
  const open = async id => {
    await page.click(tab(id));
    await page.waitForSelector(READY[id], {timeout: 30000});
    await page.waitForFunction(id => document.querySelector(`#tool-row [data-tool-tab=${id}]`)?.getAttribute('aria-expanded') === 'true', id);
    await settle(300);
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { for (const key of ['creative-dock', 'studio-layout', 'detail-open', 'mixer-open', 'sample-open', 'mixer-expanded', 'panel-maximized', 'editor-height', 'sample-height', 'inspector-view']) localStorage.removeItem(`mia:${key}`); });
    const stamp = new Date().toISOString().slice(11, 19);
    const plain = (await call('create', {title: `Tools row ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    await call('composition_apply', {project_id: plain, revision: (await call('composition_inspect', {project_id: plain})).revision,
      steps: [{action: 'section_append', args: {name: 'Verse', duration: 16}}]});
    await call('audio_track_create', {project_id: plain, revision: (await call('composition_inspect', {project_id: plain})).revision, name: 'Takes'});
    const song = (await call('create', {title: `Tools song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let revision = (await call('composition_inspect', {project_id: song})).revision;
    const instruments = [];
    for (const sound of ['graph-low-punch', 'graph-brass-pin']) {
      const made = await call('graph_instrument_create', {project_id: song, revision, sound_id: sound, sample_pitch: {mode: 'native'}});
      revision = made.revision;
      instruments.push(made.changed.id);
    }
    const steps = [{action: 'section_append', args: {name: 'Beat', duration: 64}}];
    instruments.forEach((id, i) => {
      steps.push({action: 'instrument_track_create', args: {instrument_id: id, changes: {name: `Ring ${i + 1}`}}});
      const track = steps.length - 1;
      steps.push({action: 'pattern_create', args: {name: `Beat · Ring ${i + 1}`, duration: 4, events: RINGS[i].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))}});
      const pattern = steps.length - 1;
      for (let k = 0; k < 16; k++) steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track: {$ref: [track, 'id']}, start: 4 * k}});
    });
    await call('composition_apply', {project_id: song, revision, steps});
    const mark = requests.length;

    // ---- Placement, groups and tones at every size ---------------------------------------------------------------
    for (const [windowWidth, windowHeight] of sizes) {
      label = `${windowWidth}x${windowHeight}`;
      await page.setViewportSize({width: windowWidth, height: windowHeight - chrome});
      await studio(plain);
      const header = await page.evaluate(() => {
        const switcher = document.querySelector('.studio-switcher');
        return {tools: switcher.querySelectorAll('[data-action=creative-dock], #editor-toggle, #mixer-toggle, #sample-toggle').length,
          kept: ['#resources-toggle', '#review-toggle', '.project-select select'].every(s => switcher.querySelector(s)?.getClientRects().length)};
      });
      check(`${label}: the header keeps navigation, Resources, Review and the project, and no tool switch`, header.tools === 0 && header.kept, JSON.stringify(header));
      const row = await page.evaluate(() => {
        const node = document.getElementById('tool-row');
        return {role: node.getAttribute('role'), name: node.getAttribute('aria-label'), labels: [...node.querySelectorAll('[data-tool-tab]')].map(n => n.textContent.trim() || n.getAttribute('title')),
          groups: [...node.children].map(n => n.classList.contains('toolbar-divider') ? '|' : n.dataset.toolTab || n.dataset.resize).join(' '),
          names: [...node.querySelectorAll('[data-tool-tab]')].map(n => n.querySelector('.label-text')?.textContent)};
      });
      check(`${label}: one Tools toolbar of seven tabs in three groups`, row.role === 'toolbar' && row.name === 'Tools' && JSON.stringify(row.names) === JSON.stringify(LABELS)
        && row.groups === 'keyboard microphone beats bass | editor sample | mixer', JSON.stringify(row));
      let now = await facts();
      check(`${label}: collapsed, the row stays directly above the bottom transport under the Timeline, the song controls in that transport`, now.row && now.timeline && now.song
        && now.song.top >= now.transport.top - 1 && now.song.bottom <= now.transport.bottom + 1 && Math.abs(now.row.top - now.timeline.bottom) <= 2 && now.row.bottom <= now.transport.top + 1
        && Math.abs(now.row.bottom - now.centre.bottom) <= 2 && !now.expanded.length && !now.separator, JSON.stringify(now));
      await shot('collapsed');
      for (const id of TABS) {
        await open(id);
        now = await facts();
        check(`${label}: ${id} opens its panel directly under the row, the only panel and the only open tab`, JSON.stringify(now.expanded) === JSON.stringify([id])
          && JSON.stringify([...new Set(now.shownPanels.map(p => PANELS[p]))]) === JSON.stringify([PANELS[id]]) && now.panel && Math.abs(now.panel.top - now.row.bottom) <= 2 && now.panel.bottom <= now.transport.top + 1, JSON.stringify(now));
        check(`${label}: ${id}'s tab takes its panel's tone`, now.tones && now.tones[0] === now.tones[1] && now.tones[0] !== 'rgba(0, 0, 0, 0)', JSON.stringify(now.tones));
        check(`${label}: the separator above the row belongs to ${id}`, now.separator === SEPARATORS[id], now.separator);
        await shot(id);
      }
      await page.click(tab('mixer'));
      await page.waitForFunction(() => !document.getElementById('mixer-dock'));
    }

    // ---- Interaction at the first size ---------------------------------------------------------------------------
    label = `${firstWidth}x${firstHeight}`;
    await page.setViewportSize({width: firstWidth, height: firstHeight - chrome});
    await studio(plain);
    await open('editor');
    await page.click(tab('editor'));
    await settle(150);
    check('a click on the open tab waits for a double-click before it acts', (await facts()).expanded.includes('editor'));
    await page.waitForSelector('#detail-dock[hidden]', {state: 'attached'});
    let now = await facts();
    check('then it collapses the panel and the row stays', !now.expanded.length && now.row && Math.abs(now.row.bottom - now.centre.bottom) <= 2, JSON.stringify(now));

    await page.dblclick(tab('editor'));
    await page.waitForFunction(() => document.querySelector('.studio-center')?.classList.contains('editor-maximized'));
    await settle(200);
    now = await facts();
    check('a double-click opens the Clip Editor maximized: the Timeline hides, the row and the bottom song transport stay', now.expanded[0] === 'editor' && !now.timeline && now.row && now.song
      && now.maximized.includes('editor'), JSON.stringify(now));
    await page.dblclick(tab('editor'));
    await page.waitForFunction(() => document.querySelector('.studio-center') && !document.querySelector('.studio-center').classList.contains('editor-maximized'));
    await settle(400);
    now = await facts();
    check('a second double-click restores the Timeline and keeps the panel open', now.expanded[0] === 'editor' && now.timeline && !now.maximized.length, JSON.stringify(now));

    const handle = await page.locator('#tool-row > [data-resize=editor]').boundingBox();
    const before = (await facts()).panel.height;
    await page.mouse.move(handle.x + 300, handle.y + handle.height / 2);
    await page.mouse.down(); await page.mouse.move(handle.x + 300, handle.y - 30, {steps: 6}); await page.mouse.up();
    await settle(200);
    now = await facts();
    check('dragging the line above the row resizes the open panel and is kept in this browser', now.panel.height > before + 20
      && Number(await page.evaluate(() => localStorage.getItem('mia:editor-height'))) > before + 20, JSON.stringify({before, after: now.panel.height}));
    await page.focus('#tool-row > [data-resize=editor]');
    await page.keyboard.press('ArrowDown'); await settle(150);
    check('the line is a keyboard-operable separator', (await facts()).panel.height < now.panel.height && await page.getAttribute('#tool-row > [data-resize=editor]', 'aria-controls') === 'detail-dock');

    await page.focus(tab('beats'));
    await page.keyboard.press('Shift+Enter');
    await page.waitForSelector(READY.beats);
    await page.waitForFunction(() => document.querySelector('.studio-center')?.classList.contains('tool-focused'));
    now = await facts();
    check('Shift+Enter on a tab opens the tool focused with the Tools row still shown', now.expanded[0] === 'beats' && !now.timeline && now.row && now.maximized.includes('beats'), JSON.stringify(now));
    await page.dblclick(tab('beats'));
    await page.waitForFunction(() => document.querySelector('.studio-center') && !document.querySelector('.studio-center').classList.contains('tool-focused'));
    check('a double-click on the focused tool restores the Timeline', (await facts()).timeline !== null);
    await page.dblclick(tab('mixer'));
    await page.waitForFunction(() => document.querySelector('.studio-center')?.classList.contains('mixer-expanded'));
    check('a double-click on the Mixer expands it', (await facts()).maximized.includes('mixer'));
    await page.dblclick(tab('mixer'));
    await page.waitForFunction(() => document.querySelector('.studio-center') && !document.querySelector('.studio-center').classList.contains('mixer-expanded'));

    await page.focus('#mixer-dock [data-action=mixer-expand]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('mixer-dock'));
    await settle(200);
    check('Esc inside the Mixer collapses it and returns the focus to its tab', (await facts()).focus === 'mixer', JSON.stringify(await facts()));
    await open('sample');
    check('Sample Lab in Studio shows the selected lane in the inspector', await page.isVisible('#inspector [data-lab-inspector]'));
    await page.focus(tab('sample'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#sample-dock[hidden]', {state: 'attached'});
    check('Esc on the open tab collapses its panel', !(await facts()).expanded.length);
    await page.keyboard.press('Enter');
    await page.waitForSelector(READY.sample);
    await page.click('#review-toggle');
    await page.waitForSelector('#inspector [data-action=inspector-view][data-value=review][aria-pressed=true]', {timeout: 30000});
    await settle(500);
    check('Review takes the inspector back from Sample Lab and keeps it after the repaint', !(await page.$('#inspector [data-lab-inspector]'))
      && await page.isVisible('#sample-dock .lab-shell'));
    await page.click(tab('sample'));
    await page.waitForSelector('#sample-dock[hidden]', {state: 'attached'});

    // ---- Drafts and playback through every switch ----------------------------------------------------------------
    await studio(song);
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 120000});
    await open('beats');
    await page.click('#creative-dock [data-beat=add-ring]');
    await settle(300);
    await page.evaluate(() => globalThis.miaDockProbe.setAnchor(8));
    await settle(200);
    const draft = await page.evaluate(() => JSON.stringify(globalThis.miaDockProbe.beats.rhythm()));
    check('fixture: the Beat Maker holds an unsaved draft of two Rings', JSON.parse(draft).rings.length >= 2, draft);
    await page.click('#song-play');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().playing, null, {timeout: 20000});
    const started = await page.evaluate(() => ({origin: globalThis.miaSongProbe.report().origin, number: globalThis.miaSongProbe.report().number}));
    for (const id of ['keyboard', 'editor', 'sample', 'mixer', 'microphone', 'beats', 'bass']) {
      await open(id);
      const playing = await page.evaluate(() => globalThis.miaSongProbe.report());
      check(`the song keeps playing from the same start through the switch to ${id}`, playing.playing && playing.origin === started.origin, JSON.stringify({id, playing: playing.playing, origin: playing.origin, started}));
    }
    const after = await page.evaluate(() => ({rhythm: JSON.stringify(globalThis.miaDockProbe.beats.rhythm()), anchor: globalThis.miaDockProbe.state().anchor}));
    check('the Beat Maker draft and the insertion point survive every switch', after.rhythm === draft && after.anchor === 8, JSON.stringify(after));
    await page.click(tab('beats'));
    await page.waitForFunction(() => !document.getElementById('creative-dock'));
    await open('beats');
    check('collapsing the tool from its tab keeps the draft in the page', JSON.stringify(await page.evaluate(() => globalThis.miaDockProbe.beats.rhythm())) === draft);
    await page.click('#song-stop');

    check('the Tools row writes nothing to any project', writesSince(mark).length === 0, writesSince(mark).join(', '));
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    console.log(JSON.stringify({theme, passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok), last: results.at(-1)?.name}, null, 2));
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
