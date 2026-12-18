// SPDX-License-Identifier: GPL-3.0-or-later
// Track mixing in the headers and the full Mixer in the Arrangement (issue #154), on an original synthetic project at
// the program's window sizes minus browser chrome. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark node verify-track-mixing.cjs
// MIA_SIZES (default 1366x768,1920x1080,2048x1152,3440x1440), MIA_CHROME (87), MIA_SCREENSHOTS (a directory outside
// the repository). It creates and renders the project "Mixing <time>" (two sine Tracks), then adds an Audio Track
// that the render has no stem of, and writes nothing else.
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const theme = process.env.MIA_THEME || 'dark';
const chrome = Number(process.env.MIA_CHROME || 87);
const sizes = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(size => size.split('x').map(Number));
const screenshots = process.env.MIA_SCREENSHOTS;
const WRITES = /^(composition_apply|composition_undo|composition_redo|track_mix_edit|production_edit|production_select|render|audio_clip_add|instrument_track_create|audio_track_create)$/;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const sine = level => ({schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .9, release: .1}), node('vca', 'vca'), node('out', 'amplitude', {level})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]});

function headers() {
  const shown = el => el && el.getClientRects().length && !el.closest('[hidden]');
  return [...document.querySelectorAll('.lane-row:not(.create-row) [data-track-header]')].map(header => {
    const toggle = control => header.querySelector(`[data-action=track-monitor][data-control=${control}]`);
    const arm = header.querySelector('[data-action=track-arm]');
    const level = header.querySelector('[data-track-level]');
    const box = el => { const b = el.getBoundingClientRect(); return {left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height}; };
    return {id: header.dataset.trackHeader, name: header.querySelector('.name strong').textContent,
      nameWidth: header.querySelector('.track-head .name').getBoundingClientRect().width, header: box(header),
      mute: {pressed: toggle('mute').getAttribute('aria-pressed'), disabled: toggle('mute').getAttribute('aria-disabled'), title: toggle('mute').title, box: box(toggle('mute')), shown: shown(toggle('mute'))},
      solo: {pressed: toggle('solo').getAttribute('aria-pressed'), disabled: toggle('solo').getAttribute('aria-disabled'), title: toggle('solo').title, box: box(toggle('solo'))},
      arm: {pressed: arm.getAttribute('aria-pressed'), disabled: arm.getAttribute('aria-disabled'), title: arm.title, box: box(arm)},
      level: {state: level.dataset.level, value: Number(level.style.getPropertyValue('--level') || 0), box: box(level)},
      mix: box(header.querySelector('.track-mix'))};
  });
}

function layout() {
  const shown = el => el && el.getClientRects().length && getComputedStyle(el).display !== 'none' && !el.closest('[hidden]');
  const box = selector => { const el = document.querySelector(selector); if (!shown(el)) return null; const b = el.getBoundingClientRect(); return {top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, width: b.width}; };
  const dock = box('#mixer-dock');
  const controls = dock ? [...document.querySelectorAll('#mixer-dock > .section-heading button, #mixer-dock .resize-handle')].filter(shown)
    .filter(el => { const b = el.getBoundingClientRect(); return b.left < dock.left - 1 || b.right > dock.right + 1 || b.top < dock.top - 1 || b.bottom > innerHeight + 1; })
    .map(el => el.getAttribute('aria-label') || el.textContent.trim()) : [];
  return {dock, arrangement: box('#arrangement-scroll'), editor: box('#detail-dock'), toolbar: box('.arrangement-tools'), transport: box('.transport'),
    page: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight, outside: controls,
    toggle: document.getElementById('mixer-toggle')?.getAttribute('aria-expanded'),
    expanded: document.querySelector('[data-action=mixer-expand]')?.getAttribute('aria-pressed') ?? null,
    stemMonitor: Boolean(document.querySelector('#mixer-dock .stem-monitor')), mixerRoot: Boolean(document.querySelector('#mixer-dock #production-mixer-root')),
    status: document.getElementById('mixer-dock-status')?.textContent.trim() ?? null, notice: document.getElementById('notice')?.textContent.trim() ?? ''};
}

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const [firstWidth, firstHeight] = sizes[0];
  const context = await browser.newContext({viewport: {width: firstWidth, height: firstHeight - chrome}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => {
    localStorage.setItem('mia:theme', JSON.stringify(value));
    globalThis.miaMicrophoneRequests = 0;
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { globalThis.miaMicrophoneRequests += 1; throw new DOMException('Not in this check', 'NotAllowedError'); };
  }, theme);
  const page = await context.newPage();
  const errors = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/status of (400|409)/.test(message.text())) errors.push(message.text()); });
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
  const shot = async name => { if (screenshots) await page.screenshot({path: path.join(screenshots, `mixing-${theme}-${name}.png`)}); };
  const byName = (list, name) => list.find(item => item.name === name);
  const open = async () => {
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll', {timeout: 20000});
    await page.waitForFunction(() => document.querySelector('[data-action=track-arm]')?.dataset.tool !== undefined);
    await page.waitForTimeout(300);
  };
  const writes = () => operations.filter(name => WRITES.test(name));

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:mixer-open'); localStorage.removeItem('mia:mixer-expanded'); localStorage.removeItem('mia:detail-open'); });
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Mixing ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 12});
    const tracks = {};
    for (const [name, level, low] of [['Lead', .3, 72], ['Bass', .3, 40]]) {
      await call('graph_save', {project_id: project, graph_id: name.toLowerCase(), name, graph: sine(level)});
      const instrument = (await act('native_instrument_create', {graph_id: name.toLowerCase(), owner_id: project, name, voices: 2})).changed.id;
      tracks[name] = (await act('instrument_track_create', {instrument_id: instrument, changes: {name}})).changed.id;
      const pattern = (await act('pattern_create', {name: `${name} hold`, duration: 16, events: [{kind: 'note', beat: 0, duration: 16, key: low, velocity: 100}]})).changed.id;
      await act('clip_place', {pattern, track: tracks[name], start: 0});
    }
    const rendered = await call('render', {project_id: project, wait: true});
    check('the synthetic song renders with track stems', ['passed', 'review'].includes(rendered.state), JSON.stringify(rendered).slice(0, 200));
    tracks.Takes = (await act('audio_track_create', {name: 'Takes'})).changed.id;
    const revision = (await inspect()).revision;
    operations.length = 0;

    // ---- Before anything is monitored: the headers say what Mute and Solo need instead of simulating them.
    await open();
    let h = await page.evaluate(headers);
    check('every Track header has Mute, Solo, Arm and a level', h.length === 3 && h.every(item => item.mute.shown), JSON.stringify(h.map(item => item.name)));
    check('Mute and Solo act on the live song for the Tracks it plays', ['Lead', 'Bass'].every(name => byName(h, name).mute.disabled === 'false' && byName(h, name).solo.disabled === 'false'
      && /live song/.test(byName(h, name).mute.title)), JSON.stringify(h.map(item => item.mute)));
    check('the Audio Track waits for monitored stems', byName(h, 'Takes').mute.disabled === 'true' && /monitor the stems/.test(byName(h, 'Takes').mute.title), JSON.stringify(byName(h, 'Takes').mute));
    check('the levels are empty while nothing plays', h.every(item => item.level.value === 0) && byName(h, 'Takes').level.state === 'none');
    check('pitched Tracks arm LYNXtone and the Audio Track arms Voice', byName(h, 'Lead').arm.disabled === 'false' && byName(h, 'Takes').arm.disabled === 'false'
      && /LYNXtone/.test(byName(h, 'Lead').arm.title) && /Voice/.test(byName(h, 'Takes').arm.title), JSON.stringify(h.map(item => item.arm)));
    await shot('unmonitored');

    // ---- Mute on a Track the live song cannot play opens the Mixer in place and offers to monitor the stems.
    // aria-disabled controls stay pressable (they explain themselves), so the click is forced past Playwright's check.
    await page.click(`[data-track-header="${tracks.Takes}"] [data-control=mute]`, {force: true});
    await page.waitForSelector('#mixer-dock [data-action=mixer-monitor]');
    await page.waitForFunction(() => /monitor the stems/.test(document.getElementById('notice')?.textContent || ''), null, {timeout: 5000}).catch(() => {});
    let l = await page.evaluate(layout);
    check('Mute without a stem opens the Mixer under the song', l.dock && l.arrangement && l.dock.top >= l.arrangement.bottom - 1 && l.toggle === 'true', JSON.stringify(l));
    check('it says why', /monitor the stems/.test(l.notice), l.notice);
    check('the offer to monitor has the focus', await page.evaluate(() => document.activeElement?.dataset.action === 'mixer-monitor'));
    check('the full Mixer holds the Stem monitor and the production controls', l.stemMonitor && l.mixerRoot);

    // ---- Monitor stems: one press inspects the chosen render and loads its stems on the page's clock.
    await page.click('#mixer-dock [data-action=mixer-monitor]');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.stems()?.ids.length === 2, null, {timeout: 30000});
    h = await page.evaluate(headers);
    check('the monitored Tracks get live Mute and Solo', ['Lead', 'Bass'].every(name => byName(h, name).mute.disabled === 'false' && byName(h, name).level.state === 'live'), JSON.stringify(h.map(item => [item.name, item.mute, item.level])));
    check('a Track without a stem in the render is flagged, not simulated', byName(h, 'Takes').mute.disabled === 'true' && /no stem of this Track/.test(byName(h, 'Takes').mute.title)
      && byName(h, 'Takes').level.state === 'none', JSON.stringify(byName(h, 'Takes')));
    check('the Mixer says the stems are monitored temporarily', /Monitoring 2 stems/.test((await page.evaluate(layout)).status));

    await page.click('#play');
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.active(), null, {timeout: 10000});
    await page.waitForTimeout(900);
    h = await page.evaluate(headers);
    check('both stems show their level while playing', byName(h, 'Lead').level.value > .2 && byName(h, 'Bass').level.value > .2, JSON.stringify(h.map(item => [item.name, item.level.value])));
    check('the Audio Track without a stem shows no level', byName(h, 'Takes').level.value === 0);
    await shot('monitoring');

    await page.click(`[data-track-header="${tracks.Lead}"] [data-control=solo]`);
    await page.waitForTimeout(400);
    h = await page.evaluate(headers);
    let stems = await probe('stems');
    check('Solo isolates its Track', stems.audible[tracks.Lead] === true && stems.audible[tracks.Bass] === false && byName(h, 'Lead').solo.pressed === 'true', JSON.stringify(stems));
    check('the silenced Track\'s level drops to nothing while the soloed one plays', byName(h, 'Bass').level.value === 0 && byName(h, 'Bass').level.state === 'silent' && byName(h, 'Lead').level.value > .2,
      JSON.stringify(h.map(item => [item.name, item.level])));
    check('the Mixer\'s Solo follows the header', await page.evaluate(id => document.querySelector(`#mixer-dock .stem-monitor [data-stem="${id}"][data-monitor=solo]`)?.checked, tracks.Lead));
    await page.click(`[data-track-header="${tracks.Lead}"] [data-control=mute]`);
    await page.waitForTimeout(400);
    stems = await probe('stems');
    check('Mute wins over Solo', stems.audible[tracks.Lead] === false && stems.audible[tracks.Bass] === false, JSON.stringify(stems.audible));
    await page.click(`#mixer-dock .stem-monitor [data-stem="${tracks.Bass}"][data-monitor=solo]`);
    await page.waitForTimeout(400);
    h = await page.evaluate(headers);
    stems = await probe('stems');
    check('Solo in the Mixer shows in the header and several soloed Tracks play together', byName(h, 'Bass').solo.pressed === 'true' && stems.audible[tracks.Bass] === true, JSON.stringify(stems.audible));
    for (const [name, control] of [['Lead', 'mute'], ['Lead', 'solo'], ['Bass', 'solo']]) await page.click(`[data-track-header="${tracks[name]}"] [data-control=${control}]`);
    stems = await probe('stems');
    check('everything is audible again', Object.values(stems.audible).every(Boolean), JSON.stringify(stems));
    await page.click('#play');
    check('monitoring wrote nothing', (await inspect()).revision === revision && !writes().length, JSON.stringify(writes()));

    // ---- Arming points a recording tool at the Track and records nothing.
    await page.click(`[data-track-header="${tracks.Takes}"] [data-action=track-arm]`);
    await page.waitForSelector('#creative-dock [data-dock-title]');
    await page.waitForTimeout(400);
    h = await page.evaluate(headers);
    check('arming the Audio Track opens Voice on it', byName(h, 'Takes').arm.pressed === 'true' && byName(h, 'Lead').arm.pressed === 'false'
      && /Voice/.test(await page.locator('#creative-dock [data-dock-title]').innerText()), JSON.stringify(h.map(item => item.arm)));
    await shot('armed-voice');
    check('the tool takes the Mixer\'s place under the song and the stems keep monitoring', !(await page.evaluate(layout)).dock && (await probe('stems'))?.ids.length === 2);
    check('arming asks for no microphone and starts no recording', await page.evaluate(() => globalThis.miaMicrophoneRequests) === 0);
    await page.click(`[data-track-header="${tracks.Lead}"] [data-action=track-arm]`);
    await page.waitForFunction(id => document.querySelector(`[data-track-header="${id}"] [data-action=track-arm]`)?.getAttribute('aria-pressed') === 'true', tracks.Lead, {timeout: 10000});
    h = await page.evaluate(headers);
    check('arming a pitched Track moves the arm to LYNXtone on it', byName(h, 'Lead').arm.pressed === 'true' && byName(h, 'Takes').arm.pressed === 'false'
      && /LYNXtone/.test(await page.locator('#creative-dock [data-dock-title]').innerText()));
    await page.click(`[data-track-header="${tracks.Lead}"] [data-action=track-arm]`);
    await page.waitForFunction(() => !document.getElementById('creative-dock'), null, {timeout: 10000});
    h = await page.evaluate(headers);
    check('pressing the armed Track again closes the tool and disarms it', h.every(item => item.arm.pressed === 'false'));
    check('arming wrote nothing and recorded nothing', (await inspect()).revision === revision && !writes().length && await page.evaluate(() => globalThis.miaMicrophoneRequests) === 0, JSON.stringify(writes()));

    // ---- Layout at each window size: the Mixer under the song, expanded, and the headers beside the lanes.
    await page.click('#mixer-toggle');
    await page.waitForSelector('#mixer-dock');
    for (const [width, height] of sizes) {
      const label = `${width}x${height}`;
      await page.setViewportSize({width, height: height - chrome});
      await page.waitForTimeout(400);
      l = await page.evaluate(layout);
      h = await page.evaluate(headers);
      check(`${label}: the Mixer and the arrangement share the centre`, l.dock && l.arrangement && l.arrangement.height >= 120 && l.dock.height >= 120 && l.dock.bottom <= (l.transport?.top ?? height - chrome) + 1,
        JSON.stringify({dock: l.dock, arrangement: l.arrangement, transport: l.transport}));
      check(`${label}: the page itself does not scroll`, l.page === 0, l.page);
      check(`${label}: the Mixer's controls are inside it`, !l.outside.length, JSON.stringify(l.outside));
      check(`${label}: Track names keep room beside the controls`, Math.min(...h.map(item => item.nameWidth)) >= 90, JSON.stringify(h.map(item => item.nameWidth)));
      check(`${label}: the controls fit inside each header`, h.every(item => [item.mute.box, item.solo.box, item.arm.box, item.mix, item.level.box].every(b => b.left >= item.header.left - .5 && b.right <= item.header.right + .5 && b.top >= item.header.top - .5 && b.bottom <= item.header.bottom + .5)
        && item.mute.box.width >= 18 && item.level.box.height >= 20), JSON.stringify(h[0]));
      await shot(`${label}-panel`);
      await page.click('[data-action=mixer-expand]');
      await page.waitForTimeout(200);
      l = await page.evaluate(layout);
      check(`${label}: Expand gives the centre to the Mixer and keeps the toolbar and transport`, l.expanded === 'true' && !l.arrangement && l.dock && l.toolbar && l.page === 0 && l.dock.height > 300, JSON.stringify(l));
      await shot(`${label}-expanded`);
      await page.click('[data-action=mixer-expand]');
      await page.waitForTimeout(200);
      l = await page.evaluate(layout);
      check(`${label}: Expand again shows the arrangement`, l.expanded === 'false' && l.arrangement);
    }
    await page.setViewportSize({width: firstWidth, height: firstHeight - chrome});

    // ---- One panel under the song; the keys and the address keep the context.
    await page.click('#editor-toggle');
    await page.waitForFunction(() => !document.getElementById('mixer-dock'), null, {timeout: 5000}).catch(() => {});
    await page.waitForTimeout(200);
    l = await page.evaluate(layout);
    check('the detail editor and the Mixer take turns under the song', l.editor && !l.dock && l.toggle === 'false', JSON.stringify(l));
    await page.locator('#arrangement-scroll').focus();
    await page.keyboard.press('x');
    await page.waitForSelector('#mixer-dock');
    l = await page.evaluate(layout);
    check('X opens the Mixer and closes the editor', l.dock && !l.editor);
    check('the stems stay loaded while the panels change', (await probe('stems'))?.ids.length === 2);
    await page.locator('#arrangement-scroll').focus();
    await page.keyboard.press('x');
    await page.waitForFunction(() => !document.getElementById('mixer-dock'));
    check('X closes the Mixer', !(await page.evaluate(layout)).dock);
    check('the stems keep monitoring with the Mixer closed', (await probe('stems'))?.ids.length === 2 && (await page.evaluate(headers)).some(item => item.mute.disabled === 'false'));

    // ---- The only production change is the explicit one.
    await page.keyboard.press('x');
    await page.waitForSelector('#mixer-dock .stem-monitor [data-monitor=db]');
    await page.evaluate(id => { const range = document.querySelector(`#mixer-dock .stem-monitor [data-stem="${id}"][data-monitor=db]`); range.value = '-3'; range.dispatchEvent(new Event('input', {bubbles: true})); range.dispatchEvent(new Event('change', {bubbles: true})); }, tracks.Lead);
    check('a monitor gain change writes nothing', (await inspect()).revision === revision && !writes().length, JSON.stringify(writes()));
    check('an earlier render offers no production apply, so a monitor setting cannot reach a different score',
      !(await page.locator('#mixer-dock [data-action=monitor-apply]').count()) && /Earlier render/.test((await page.evaluate(layout)).status));
    check('no render job started on its own', !operations.includes('render'));
    check('the page raised no errors', !errors.length, errors.join(' | '));
  } finally {
    const passed = results.filter(item => item.ok).length;
    console.log(JSON.stringify({passed, failed: results.length - passed, results}, null, 1));
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
