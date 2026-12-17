// SPDX-License-Identifier: GPL-3.0-or-later
// Review in the Arrangement (issue #155) on an original synthetic project, at the program's window sizes minus browser
// chrome. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-review-integration.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440), MIA_CHROME (87), MIA_SCREENSHOTS (a directory outside
// the repository). It creates the project "Review <time>" (one sine Track, a note over the first 16 of 24 beats),
// renders it from the project controls, then edits its mix and its tempo, and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(composition_apply|composition_undo|composition_redo|track_mix_edit|production_edit|production_select|render|audio_clip_add|instrument_track_create|tempo_point_set|vocal_take_select|vocal_take_unselect)$/;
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
  const text = id => document.getElementById(id)?.textContent.trim() ?? null;
  const control = document.getElementById('render-control');
  const state = control?.querySelector('[data-render-state]');
  const inspector = document.getElementById('inspector');
  const box = el => { const b = el.getBoundingClientRect(); return {left: b.left, right: b.right, top: b.top, bottom: b.bottom}; };
  const level = document.getElementById('render-level-row');
  return {
    render: state ? {state: state.dataset.renderState, label: state.querySelector('.render-state-long').textContent.trim(), title: state.title,
      action: control.querySelector('[data-action=render-project]')?.textContent.trim() ?? null,
      disabled: Boolean(control.querySelector('[data-action=render-project]')?.disabled),
      inGroup: Boolean(control.closest('.toolbar-group[data-group=project]')), box: box(control)} : null,
    header: {badge: Boolean(document.querySelector('#context-actions .badge')), render: Boolean(document.querySelector('#context-actions [data-action=render-project]')),
      revision: text('context-actions')},
    studioRowPlay: Boolean(document.querySelector('.studio-panel-actions [data-action=render-media]')),
    transport: {playing: text('playing'), kind: text('playback-kind'), play: !document.getElementById('play').disabled,
      cued: document.querySelector('.transport').hasAttribute('data-cued')},
    inspector: {shown: shown(inspector), view: inspector.querySelector('[data-action=inspector-view][aria-pressed=true]')?.dataset.value ?? null,
      review: shown(inspector.querySelector('.review-inspector')),
      reviewState: inspector.querySelector('.review-render-state [data-render-state]')?.dataset.renderState ?? null,
      candidates: inspector.querySelectorAll('.review-candidates li').length,
      sections: [...inspector.querySelectorAll('[data-review-section]')].map(item => item.dataset.reviewSection),
      overflow: inspector.scrollWidth - inspector.clientWidth, jobs: inspector.querySelectorAll('#jobs .job-row').length},
    toggle: document.getElementById('review-toggle')?.getAttribute('aria-pressed') ?? null,
    level: level ? {status: level.dataset.level, historical: level.hasAttribute('data-historical'), path: level.querySelector('path')?.getAttribute('d') ?? null,
      text: level.querySelector('.level-lane small')?.textContent.trim() ?? null, label: level.querySelector('.track-head small')?.textContent.trim() ?? null} : null,
    playhead: document.getElementById('playhead-status')?.textContent.trim() ?? null,
    page: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
    notice: text('notice') || ''};
}

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { if (location.protocol.startsWith('http')) localStorage.setItem('mia:theme', JSON.stringify(value)); }, theme);
  const page = await context.newPage();
  const errors = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409|503)/.test(message.text())) errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 503 && !response.url().endsWith('/api/events')) errors.push(`503 ${response.url()}`); });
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
  const probe = name => page.evaluate(name => globalThis.miaPlaybackProbe[name](), name);
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `review-${theme}-${name}.png`)}); };
  const s = () => page.evaluate(surface);
  const open = async (route = 'Arrangement') => {
    await page.goto('about:blank');
    await page.goto(`${appURL}#studio?view=${route}&project=${project}`);
    await page.waitForSelector('#render-control [data-render-state]', {timeout: 20000});
    await page.waitForTimeout(300);
  };
  const writes = () => operations.filter(name => WRITES.test(name));
  // Reloading the page quickly leaves the previous page's job event stream open for a moment; the server answers a new
  // stream with 503 busy and the page falls back to reading jobs, so only other 503 answers count as errors.
  const overlayOn = async () => {
    if (await page.locator('.overlay-toggle[aria-pressed=true]').count()) return;
    await page.click('.overlay-toggle');
    await page.waitForSelector('#render-level-row');
  };
  const levelSettles = () => page.waitForFunction(() => { const level = document.getElementById('render-level-row')?.dataset.level; return level && !['pending', 'loading'].includes(level); }, null, {timeout: 30000});

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { for (const key of ['mia:inspector-view', 'mia:inspector-collapsed', 'mia:mixer-open', 'mia:detail-open']) localStorage.removeItem(key); });
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Review ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 24});
    await call('graph_save', {project_id: project, graph_id: 'tone', name: 'Tone', graph: sine});
    const instrument = (await act('native_instrument_create', {graph_id: 'tone', owner_id: project, name: 'Tone', voices: 2})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Tone'}})).changed.id;
    const pattern = (await act('pattern_create', {name: 'Hold', duration: 16, events: [{kind: 'note', beat: 0, duration: 16, key: 57, velocity: 110}]})).changed.id;
    await act('clip_place', {pattern, track, start: 0});
    operations.length = 0;

    // ---- Absent: the project controls say so and offer Render; the transport has nothing to offer.
    await open();
    let v = await s();
    check('the render state sits in the Project controls', v.render?.inGroup, JSON.stringify(v.render));
    check('an unrendered project says Not rendered and offers Render', v.render.state === 'absent' && v.render.label === 'Not rendered' && v.render.action === 'Render', JSON.stringify(v.render));
    check('the header keeps only the revision in the Arrangement', !v.header.badge && !v.header.render && /Creative r\d+/.test(v.header.revision), JSON.stringify(v.header));
    check('Play current render left the Studio row for the transport', !v.studioRowPlay);
    await page.waitForFunction(() => globalThis.miaSongProbe.report().state === 'ready', null, {timeout: 30000});
    v = await s();
    check('without a render the transport offers the song live (issue 173)', v.transport.cued && v.transport.play && /^Song · live · R\d+/.test(v.transport.kind), JSON.stringify(v.transport));
    check('without a render the Monitor is unavailable', await page.isDisabled('#song-monitor'));

    // ---- The Review inspector beside the song.
    await page.click('#arrangement-scroll', {position: {x: 5, y: 5}}).catch(() => {});
    await page.keyboard.press('v');
    await page.waitForSelector('#inspector .review-inspector');
    v = await s();
    check('V shows Review in the inspector', v.inspector.shown && v.inspector.view === 'review' && v.toggle === 'true', JSON.stringify(v.inspector));
    check('Review keeps every P0 section', ['render', 'renders', 'activity', 'performances', 'analysis', 'sessions'].every(key => v.inspector.sections.includes(key)), v.inspector.sections);
    check('Review says the project is not rendered', v.inspector.reviewState === 'absent' && v.inspector.candidates === 0);
    check('the arrangement stays in view with Review', await page.isVisible('#arrangement-scroll'));

    // ---- Render from the project controls: queued or running, then current.
    await page.click('#render-control [data-action=render-project]');
    await page.waitForFunction(() => ['running', 'queued', 'current'].includes(document.querySelector('#render-control [data-render-state]')?.dataset.renderState), null, {timeout: 20000});
    v = await s();
    check('a render in progress shows in the project controls', ['running', 'queued', 'current'].includes(v.render.state), JSON.stringify(v.render));
    if (v.render.state !== 'current') check('Render waits while its job runs', v.render.disabled, JSON.stringify(v.render));
    await page.waitForFunction(() => document.querySelector('#render-control [data-render-state]')?.dataset.renderState === 'current', null, {timeout: 240000});
    await page.waitForFunction(() => document.querySelectorAll('#inspector .review-candidates li').length > 0, null, {timeout: 30000});
    v = await s();
    check('the finished render is current and offers Render again', v.render.label === 'Current render' && v.render.action === 'Render again', JSON.stringify(v.render));
    check('Review lists the new render without a reload', v.inspector.reviewState === 'current' && v.inspector.candidates === 1 && v.inspector.jobs >= 1, JSON.stringify(v.inspector));
    const facts = await page.locator('#inspector .review-shown').innerText();
    check('the verification details are in the inspector', /Validation/.test(facts) && /Loudness stage/.test(facts) && /LUFS/.test(facts), facts.slice(0, 300));
    check('Production report and files are reachable from Review', await page.locator('#inspector .review-shown [data-action=render-media]').count() > 0);
    await shot('current');

    // ---- Master playback from the transport, on the arrangement's clock.
    v = await s();
    check('the Monitor offers the current render', /R\d+, current/.test(await page.getAttribute('#song-monitor', 'title')), await page.getAttribute('#song-monitor', 'title'));
    await page.click('#song-monitor');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active() && globalThis.miaPlaybackProbe.time() > .3, null, {timeout: 15000});
    v = await s();
    check('Play starts the master from the transport', v.transport.kind.startsWith('Arrangement') && !v.transport.cued, JSON.stringify(v.transport));
    await page.waitForFunction(() => document.getElementById('arrangement-playhead')?.hidden === false, null, {timeout: 10000});
    check('the playhead follows the current master', /Current render/.test(v.playhead || '') || await page.isVisible('#arrangement-playhead'), v.playhead);
    await page.click('#play');
    await page.waitForFunction(() => !globalThis.miaPlaybackProbe.active());

    // ---- The analysis overlay draws the render level lined up with the beats.
    await overlayOn();
    await levelSettles();
    v = await s();
    check('the overlay draws the current render level', v.level?.status === 'drawn' && !v.level.historical && /Current render/.test(v.level.label), JSON.stringify(v.level));
    const columns = await page.evaluate(() => {
      const row = document.getElementById('render-level-row'), path = row.querySelector('path').getAttribute('d');
      const n = Number(row.querySelector('svg').getAttribute('viewBox').split(' ')[2]);
      return {beats: Number(document.getElementById('arrangement-ruler').dataset.beats),
        values: path.slice(1).split('L').slice(0, n).map(point => 1 - Number(point.split(',')[1]) / 16)};
    });
    const at = beat => columns.values[Math.floor(beat / columns.beats * columns.values.length)];
    const profile = Array.from({length: Math.floor(columns.beats)}, (_, beat) => at(beat).toFixed(2)).join(' ');
    check('the level is loud where the note sounds', [2, 8, 14].every(beat => at(beat) > .1), profile);
    check('the level is silent after the note on the same beats', [18, 21, 23].every(beat => at(beat) < .02), profile);

    // ---- Stale with the same timing: outdated everywhere, the level is kept but marked historical.
    await act('track_mix_edit', {track_id: track, changes: {gain_db: -3}});
    await open();
    await overlayOn();
    await levelSettles();
    v = await s();
    check('an edit after the render makes it outdated', v.render.state === 'stale' && /outdated/.test(v.render.label) && v.render.action === 'Render', JSON.stringify(v.render));
    check('the Monitor names the outdated render', /R\d+, outdated/.test(await page.getAttribute('#song-monitor', 'title')), await page.getAttribute('#song-monitor', 'title'));
    check('an outdated render with the same timing is drawn as historical', v.level.status === 'drawn' && v.level.historical && /Outdated/.test(v.level.label), JSON.stringify(v.level));
    v = await s();
    check('Review lists the render as outdated', v.inspector.reviewState === 'stale', JSON.stringify(v.inspector));
    await shot('stale');

    // ---- Different timing: nothing is drawn or followed that would not line up.
    await act('tempo_point_set', {beat: 8, bpm: 80});
    await open();
    await overlayOn();
    await levelSettles();
    v = await s();
    check('a render with different timing is not drawn', v.level.status === 'differs' && !v.level.path && /different timing/.test(v.level.text), JSON.stringify(v.level));
    await page.click('#song-monitor');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active(), null, {timeout: 15000});
    await page.waitForFunction(() => /different timing/.test(document.getElementById('playhead-status')?.textContent || ''), null, {timeout: 15000})
      .catch(async () => check('the playhead names the different timing', false, await page.evaluate(() => { const n = document.getElementById('playhead-status'); return n && [n.textContent, n.title, document.getElementById('playback-kind').textContent]; })));
    check('the playhead stays hidden for audio with different timing', !(await page.isVisible('#arrangement-playhead')));
    await page.click('#play');

    // ---- Failed: the last render of this revision failed (a job record shown as the server reports it).
    const revision = (await call('project', {project_id: project})).project.revision;
    await page.route('**/api/operation', async route => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.operation !== 'jobs') return route.continue();
      const response = await route.fetch(), json = await response.json();
      json.result = [{id: 'mia-failed-check', project, revision, state: 'failed', error: 'Synthetic failure for this check'}, ...json.result];
      return route.fulfill({response, json});
    });
    await open();
    v = await s();
    check('a failed render of this revision says so', v.render.state === 'failed' && v.render.label === 'Render failed' && /Synthetic failure/.test(v.render.title), JSON.stringify(v.render));
    check('Review shows why it failed', /Synthetic failure/.test(await page.locator('#inspector .review-inspector').innerText()));
    await page.unroute('**/api/operation');

    // ---- Selecting in the song shows the selection; Review comes back with V or its tab.
    await page.click('.music-block[data-command=clip]');
    await page.waitForFunction(() => document.querySelector('#inspector [data-action=inspector-view][aria-pressed=true]')?.dataset.value === 'selection');
    check('selecting a Clip shows its properties', await page.locator('#inspector').innerText().then(text => /Clip/.test(text)));
    await page.click('#inspector [data-action=inspector-view][data-value=review]');
    await page.waitForSelector('#inspector .review-inspector');
    check('the Review tab brings Review back', (await s()).inspector.view === 'review');

    // ---- The retired Review address arrives at the Arrangement with Review in the inspector.
    await page.click('#inspector [data-action=inspector-view][data-value=selection]');
    await open('Review');
    await page.waitForSelector('#inspector .review-inspector');
    check('the old Review address opens Review beside the song', (await s()).inspector.view === 'review' && !/view=Review/.test(page.url())
      && await page.locator('#inspector .review-inspector [data-action=render-project]').count() + await page.locator('#render-control [data-action=render-project]').count() >= 1);

    // ---- Every window size: Review beside the song, nothing overflows or hides a control.
    for (const [width, height] of sizes) {
      await page.setViewportSize({width, height: height - chrome});
      await open();
      await page.waitForSelector('#inspector .review-inspector');
      v = await s();
      check(`${width}×${height}: Review fits beside the song`, v.inspector.shown && v.inspector.overflow <= 1 && v.page <= 1 && await page.isVisible('#arrangement-scroll'), JSON.stringify({o: v.inspector.overflow, p: v.page}));
      check(`${width}×${height}: the project controls are reachable`, v.render.box.right <= width + 1 && v.render.box.left >= 0 && v.render.box.bottom <= height, JSON.stringify(v.render.box));
      await shot(`${width}x${height}`);
    }

    const written = writes();
    check('only the render, the mix edit and the tempo edit were written', written.filter(name => name === 'render').length === 1
      && written.filter(name => !['render', 'track_mix_edit', 'tempo_point_set'].includes(name)).length === 0, written.join(','));
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
    const passed = results.filter(item => item.ok).length;
    console.log(JSON.stringify({passed, failed: results.length - passed, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
