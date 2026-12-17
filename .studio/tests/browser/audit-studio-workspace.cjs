// SPDX-License-Identifier: GPL-3.0-or-later
// Studio workspace audit (issue 143, piece P0 of program 142): measures how Studio uses the window on synthetic songs at
// desktop parent sizes, inventories every visible control with its action, glyph, tooltip, shortcut and Docs entry, and
// reproduces the layout defects the owner reported. It reports; it asserts nothing about the future layout.
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_AUDIT_OUT=/tmp/studio-audit node audit-studio-workspace.cjs
// MIA_SIZES lists parent (screen) sizes; MIA_CHROME is the browser chrome in CSS pixels taken from the parent's height
// (default 87: a Chromium tab strip and toolbar without a bookmarks bar, maximized, no OS panel). It creates the
// projects "Audit empty <time>" and "Audit song <time>" (rendered) in the running workspace: use a disposable one.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_AUDIT_OUT || path.join(process.cwd(), 'studio-audit');
const chrome = Number(process.env.MIA_CHROME ?? 87);
const theme = process.env.MIA_THEME || 'dark';
const parents = (process.env.MIA_SIZES || '1366x768,1920x1080,2048x1152,3440x1440').split(',').map(s => s.split('x').map(Number));
const shots = process.env.MIA_SCREENSHOTS !== '0';

const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .1}), node('vca', 'vca'), node('out', 'amplitude', {level: .2})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated harmonic tone', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};

const STATES = [
  ['arrangement', {mode: 'Arrangement'}],
  ['arrangement-selected', {mode: 'Arrangement', select: true}],
  ['arrangement-editor', {mode: 'Arrangement', select: true, editor: true}],
  ['dock-keyboard', {mode: 'Arrangement', dock: 'keyboard'}],
  ['dock-microphone', {mode: 'Arrangement', dock: 'microphone'}],
  ['dock-beats', {mode: 'Arrangement', dock: 'beats'}],
  ['editor', {mode: 'Editor'}],
  ['editor-selected', {mode: 'Arrangement', select: true, then: 'Editor'}],
  ['keyboard', {mode: 'Keyboard'}],
  ['mixer', {mode: 'Mixer'}],
  ['mixer-stems', {mode: 'Mixer', buttons: ['Inspect stem set', 'Load selected stems']}],
  ['review', {mode: 'Review'}],
];

function measure() {
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  const rect = el => { if (!el) return null; const b = el.getBoundingClientRect(); return {x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height)}; };
  const shown = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
  const visibleRect = el => {
    if (!shown(el)) return null;
    const b = el.getBoundingClientRect();
    let [l, t, r, bo] = [Math.max(0, b.left), Math.max(0, b.top), Math.min(vw, b.right), Math.min(vh, b.bottom)];
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const c = p.getBoundingClientRect(); l = Math.max(l, c.left); t = Math.max(t, c.top); r = Math.min(r, c.right); bo = Math.min(bo, c.bottom); }
    }
    return r > l && bo > t ? {left: l, top: t, right: r, bottom: bo} : null;
  };
  const visibleArea = el => { const v = visibleRect(el); return v ? (v.right - v.left) * (v.bottom - v.top) : 0; };
  const meets = (v, b) => v && b && v.left < b.right - 1 && v.right > b.left + 1 && v.top < b.bottom - 1 && v.bottom > b.top + 1;
  const q = s => document.querySelector(s);
  const regions = Object.fromEntries(Object.entries({
    header: '.app-header', switcher: '.studio-switcher', toolbar: '.arrangement-toolbar, .studio-center > .tools, .studio-center > .composition-toolbar',
    arrangement: '#arrangement-scroll', resources: '#resource-panel', detail: '#detail-dock', dock: '#creative-dock', dockBar: '#creative-dock .creative-dock-bar',
    dockBody: '#creative-dock .creative-dock-body', inspector: '#inspector', transport: '.transport', notice: '#notice', view: '#view',
    piano: '.piano-scroll', keys: '.kb-diagram', axis: '.kb-axis', ring: '.beat-circle',
  }).map(([k, s]) => [k, shown(q(s)) ? rect(q(s)) : null]));
  const musical = ['#arrangement-scroll', '.piano-scroll', '.kb-diagram', '.kb-axis', '.beat-circle', '.lab-lanes', '.stem-lanes', '.take-wave, .kb-take-roll']
    .flatMap(s => [...document.querySelectorAll(s)]).reduce((sum, el) => sum + visibleArea(el), 0);
  const lanes = [...document.querySelectorAll('#arrangement-scroll .track-lane[data-track], #arrangement-scroll .track-lane')];
  const scroller = q('#arrangement-scroll');
  const sb = scroller?.getBoundingClientRect();
  const lanesVisible = sb ? lanes.filter(l => { const b = l.getBoundingClientRect(); return b.top >= sb.top - 1 && b.bottom <= Math.min(sb.bottom, vh) + 1; }).length : 0;
  const se = document.scrollingElement, view = q('#view');
  const transport = q('.transport')?.getBoundingClientRect();
  const interactive = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=slider], [tabindex="0"]')]
    .filter(el => shown(el) && !el.closest('#docs-sheet') && !el.parentElement.closest('details:not([open])'));
  const clipped = [], overlapping = [], offscreen = [], underInspector = [];
  const inspectorBox = shown(q('#inspector')) ? q('#inspector').getBoundingClientRect() : null;
  const label = el => (el.getAttribute('aria-label') || el.title || el.textContent || el.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const key = el => {
    const data = Object.entries(el.dataset).filter(([k]) => !['doc', 'docArea'].includes(k)).slice(0, 2).map(([k, v]) => `${k}=${v}`).join(' ');
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${data ? ' [' + data + ']' : ''}`;
  };
  for (const el of interactive) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const area = b.width * b.height, seen = visibleArea(el);
    let scrollable = false;
    for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)) { scrollable = true; break; } }
    if (seen < area * 0.5) (scrollable ? offscreen : clipped).push({key: key(el), label: label(el), rect: rect(el), visible: Math.round(100 * seen / area)});
    const v = visibleRect(el);
    if (!el.closest('.transport') && meets(v, transport)) overlapping.push({key: key(el), label: label(el)});
    if (!el.closest('#inspector') && meets(v, inspectorBox)) underInspector.push({key: key(el), label: label(el)});
  }
  const statusish = [...document.querySelectorAll('#notice > *, [role=status], [role=alert], .notice, .warning-note, p.error, p.muted.notice, .playback-status, .creative-dock [data-dock-message], .kb-message, .badge.warning')]
    .filter(el => shown(el) && el.textContent.trim() && !el.closest('.app-header, .transport'));
  return {
    inner: {width: innerWidth, height: innerHeight, client: vw, dpr: devicePixelRatio},
    regions,
    musicalShare: Math.round(1000 * musical / (vw * vh)) / 10,
    lanes: {total: lanes.length, fullyVisible: lanesVisible},
    pageScroll: {document: se.scrollHeight - se.clientHeight, horizontal: se.scrollWidth - se.clientWidth, view: view ? view.scrollHeight - view.clientHeight : 0},
    controls: interactive.length, clipped, offscreen, overlapping, underInspector,
    switcherRows: new Set([...document.querySelectorAll('.studio-switcher button, .studio-switcher select')].filter(shown).map(el => Math.round(el.getBoundingClientRect().top / 8))).size,
    status: statusish.map(el => ({key: key(el), text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 90), rect: rect(el)})),
  };
}

async function inventory(page) {
  return page.evaluate(async () => {
    const {TARGETS} = await import('/docs-catalog.js');
    const shown = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
    const docFor = el => {
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        if (p.dataset.doc) return p.dataset.doc;
        const hit = TARGETS.find(([selector]) => { try { return p.matches(selector); } catch { return false; } });
        if (hit) return hit[1];
      }
      return null;
    };
    const region = el => el.closest('.app-header') ? 'header' : el.closest('.transport') ? 'transport' : el.closest('#inspector') ? 'inspector'
      : el.closest('#creative-dock') ? 'dock' : el.closest('#detail-dock') ? 'detail' : el.closest('#resource-panel') ? 'resources'
      : el.closest('.studio-switcher') ? 'switcher' : el.closest('#arrangement-scroll') ? 'lanes' : el.closest('#view') ? 'workspace' : 'other';
    const items = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=button], [role=tab], [role=slider]')]
      .filter(el => shown(el) && !el.closest('#docs-sheet'));
    return items.map(el => {
      const b = el.getBoundingClientRect();
      const name = (el.getAttribute('aria-label') || el.querySelector('.label-text')?.textContent || el.textContent || el.title || el.name || el.closest('label')?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const data = Object.entries(el.dataset).filter(([k]) => !['doc', 'docArea'].includes(k));
      const labelText = el.querySelector('.label-text');
      return {
        region: region(el), tag: el.tagName.toLowerCase(), id: el.id || '', name,
        action: data.slice(0, 2).map(([k, v]) => `${k}=${v}`).join(' '),
        glyph: Boolean(el.querySelector('svg.icon')), label: labelText ? getComputedStyle(labelText).position !== 'absolute' && labelText.getBoundingClientRect().width > 1 : Boolean(el.textContent.trim()),
        tooltip: el.title || el.closest('[title]')?.title || '', shortcut: el.getAttribute('aria-keyshortcuts') || '',
        doc: docFor(el), w: Math.round(b.width), h: Math.round(b.height), disabled: Boolean(el.disabled),
      };
    });
  });
}

async function defects(page, state) {
  return page.evaluate(state => {
    const shown = el => el && el.getClientRects().length && !el.closest('[hidden]');
    const result = {};
    const body = document.querySelector('#creative-dock .creative-dock-body');
    const diagram = document.querySelector('#creative-dock .kb-diagram') || (state === 'keyboard' ? document.querySelector('.kb-diagram') : null);
    if (shown(diagram)) {
      const clip = (body && state.startsWith('dock') ? body : document.getElementById('view')).getBoundingClientRect();
      const bottom = Math.min(clip.bottom, document.querySelector('.transport').getBoundingClientRect().top, innerHeight);
      const keys = [...diagram.querySelectorAll('[data-kb-key]')];
      const cut = keys.filter(k => k.getBoundingClientRect().bottom > bottom + 1);
      const d = diagram.getBoundingClientRect(), axis = diagram.closest('.kb-surface')?.querySelector('.kb-axis')?.getBoundingClientRect();
      result.lynx = {keys: keys.length, belowVisibleEdge: cut.length, diagramTop: Math.round(d.top - clip.top), diagramHeight: Math.round(d.height),
        visibleHeight: Math.round(Math.max(0, bottom - Math.max(d.top, clip.top))), axisHeight: axis ? Math.round(axis.height) : null,
        scrollNeeded: body ? body.scrollHeight - body.clientHeight : null, dockHeight: body ? Math.round(body.getBoundingClientRect().height) : null};
    }
    const ring = document.querySelector('.beat-circle');
    if (shown(ring)) {
      const host = (ring.closest('.creative-dock-body') || ring.parentElement).getBoundingClientRect(), r = ring.getBoundingClientRect();
      const controls = [...document.querySelectorAll('#creative-dock .beat-maker select, #creative-dock .beat-maker input[type=range], #creative-dock .beat-maker .beat-ring-row, #creative-dock .beat-arrange')].filter(shown)
        .map(el => ({key: el.className || el.tagName.toLowerCase(), w: Math.round(el.getBoundingClientRect().width)}));
      result.rings = {ringSize: Math.round(Math.min(r.width, r.height)), hostWidth: Math.round(host.width), hostHeight: Math.round(host.height),
        ringCentreOffset: Math.round(r.left + r.width / 2 - (host.left + host.width / 2)), leftInset: Math.round(r.left - host.left),
        ringShareOfWidth: Math.round(100 * r.width / host.width), widestControl: controls.sort((a, b) => b.w - a.w)[0] || null,
        stretchedControls: controls.filter(c => c.w > host.width * 0.6).length};
    }
    const surface = document.querySelector('#creative-dock .kb-surface, #creative-dock .beat-circle, #creative-dock .take-recorder, #creative-dock [data-dock-recorder]')
      || (state === 'keyboard' ? document.querySelector('.kb-surface') : null);
    if (shown(surface)) {
      const top = surface.getBoundingClientRect().top, scope = surface.closest('.creative-dock-body') || document.getElementById('view');
      const texts = [...scope.querySelectorAll('p, [role=status], output.notice, .notice')].filter(el => shown(el) && el.textContent.trim()
        && !el.closest('button, label, .kb-surface, .beat-circle') && el.getBoundingClientRect().bottom <= top + 1 && el.getBoundingClientRect().height > 0);
      result.notices = {aboveSurface: texts.length, height: Math.round(texts.reduce((h, el) => h + el.getBoundingClientRect().height, 0)),
        surfaceOffset: Math.round(top - scope.getBoundingClientRect().top), texts: texts.map(el => el.textContent.trim().replace(/\s+/g, ' ').slice(0, 80))};
    }
    const toolChoices = {};
    for (const el of document.querySelectorAll('[data-action=creative-dock], #creative-dock [data-dock=tool]')) if (shown(el)) {
      const v = el.dataset.value; toolChoices[v] = (toolChoices[v] || 0) + 1;
    }
    result.toolSelectors = {perTool: toolChoices, duplicated: Object.values(toolChoices).filter(n => n > 1).length};
    const sounds = [...document.querySelectorAll('#creative-dock select, #view select')].filter(shown).map(s => s.name || s.getAttribute('aria-label') || s.closest('label')?.textContent.trim().slice(0, 30) || '');
    result.selects = sounds;
    return result;
  }, state);
}

async function main() {
  fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']});
  const report = {chrome, theme, sizes: {}, inventory: {}, errors: [], fixtures: {}};
  const setup = await browser.newPage();
  const call = (page, operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  await setup.goto(appURL);
  await setup.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
  const stamp = new Date().toISOString().slice(11, 19);
  const empty = (await call(setup, 'create', {title: `Audit empty ${stamp}`, kind: 'composition', schema_version: 2})).project;
  const song = (await call(setup, 'create', {title: `Audit song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 112})).project;
  const act = async (operation, args) => call(setup, operation, {project_id: song, revision: (await call(setup, 'composition_inspect', {project_id: song})).revision, ...args});
  for (const name of ['Intro', 'Verse', 'Chorus', 'Verse 2', 'Chorus 2', 'Outro']) await act('section_append', {name, duration: 16});
  await call(setup, 'graph_save', {project_id: song, graph_id: 'lead', name: 'Lead', graph: lead});
  const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: song, name: 'Lead', voices: 6})).changed.id;
  const names = ['Lead', 'Counter', 'Chords', 'Bass', 'Pad', 'Arp', 'Bells', 'Pluck', 'Low drone', 'Answer'];
  for (const [i, name] of names.entries()) {
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name}})).changed.id;
    const base = [72, 67, 60, 36, 55, 79, 84, 64, 31, 69][i];
    const notes = Array.from({length: 8}, (_, b) => ({kind: 'note', beat: b * 2, duration: 1.5, key: base + [0, 2, 4, 5, 7, 5, 4, 2][b], velocity: 80}));
    const pattern = (await act('pattern_create', {name: `${name} figure`, duration: 16, events: notes})).changed.id;
    for (let start = (i % 3) * 16; start < 96; start += 32) await act('clip_place', {pattern, track, start});
  }
  const rendered = await call(setup, 'render', {project_id: song, wait: true});
  report.fixtures = {empty, song, tracks: names.length, beats: 100, render: rendered.state};
  await setup.close();

  for (const [pw, ph] of parents) {
    const width = pw, height = ph - chrome, sizeKey = `${pw}x${ph}`;
    report.sizes[sizeKey] = {inner: `${width}x${height}`, projects: {}};
    const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
    await context.addInitScript(value => { localStorage.setItem('mia:theme', JSON.stringify(value)); }, theme);
    const page = await context.newPage();
    page.on('pageerror', e => report.errors.push(`${sizeKey}: ${e.message}`));
    for (const [which, project] of [['empty', empty], ['song', song]]) {
      const rows = report.sizes[sizeKey].projects[which] = {};
      for (const [state, how] of STATES) {
        if (which === 'empty' && (how.select || how.editor)) continue;
        await page.goto(`${appURL}#studio?view=${how.mode}&project=${project}`);
        await page.waitForSelector('.studio-switcher', {timeout: 20000});
        await page.waitForTimeout(700);
        await page.evaluate(() => document.getElementById('creative-dock')?.querySelector('[data-dock=close]')?.click());
        if (how.mode === 'Arrangement') await page.waitForSelector('#arrangement-scroll');
        if (how.select) { const block = page.locator('#arrangement-scroll .music-block[data-command=clip]').first(); if (await block.count()) { await block.click(); await page.waitForTimeout(300); } }
        if (how.editor && await page.isVisible('#editor-toggle') && await page.getAttribute('#editor-toggle', 'aria-expanded') !== 'true') { await page.click('#editor-toggle'); await page.waitForTimeout(400); }
        for (const label of how.buttons || []) {
          const button = page.locator(`#view button:has-text("${label}")`).first();
          if (await button.count()) { await button.click(); await page.waitForTimeout(2500); }
        }
        if (how.then) { await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, how.then); await page.waitForTimeout(900); }
        if (how.dock) { await page.click(`[data-action=creative-dock][data-value=${how.dock}]`); await page.waitForSelector('#creative-dock'); await page.waitForTimeout(800); }
        if (how.mode === 'Keyboard') await page.waitForSelector('.kb-diagram', {timeout: 15000}).catch(() => {});
        const m = await page.evaluate(measure);
        m.defects = await defects(page, state);
        rows[state] = m;
        if (which === 'song' && !report.inventory[state]) report.inventory[state] = {size: sizeKey, controls: await inventory(page)};
        if (shots) await page.screenshot({path: path.join(out, `${sizeKey}-${which}-${state}.png`)});
        if (how.dock) await page.evaluate(() => document.querySelector('#creative-dock [data-dock=close]')?.click());
      }
    }
    await context.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(out, 'studio-audit.json'), JSON.stringify(report, null, 1));
  for (const [size, s] of Object.entries(report.sizes)) {
    console.log(`${size} → inner ${s.inner}`);
    for (const [which, rows] of Object.entries(s.projects)) for (const [state, m] of Object.entries(rows))
      console.log(`  ${which.padEnd(5)} ${state.padEnd(20)} music ${String(m.musicalShare).padStart(5)}% lanes ${m.lanes.fullyVisible}/${m.lanes.total} scroll doc ${m.pageScroll.document} view ${m.pageScroll.view} clipped ${m.clipped.length} offscreen ${m.offscreen.length} overlap ${m.overlapping.length} status ${m.status.length}`
        + (m.defects.lynx ? ` lynx cut ${m.defects.lynx.belowVisibleEdge}/${m.defects.lynx.keys}` : '') + (m.defects.rings ? ` ring ${m.defects.rings.ringSize}px ${m.defects.rings.ringShareOfWidth}% off ${m.defects.rings.ringCentreOffset}` : '')
        + (m.defects.notices ? ` notes ${m.defects.notices.aboveSurface}/${m.defects.notices.height}px` : '') + ` rows ${m.switcherRows} under-insp ${m.underInspector.length}`
        + (m.defects.toolSelectors.duplicated ? ` dup-tools ${JSON.stringify(m.defects.toolSelectors.perTool)}` : ''));
  }
  if (report.errors.length) console.log('page errors:', report.errors.join(' | '));
}

main().catch(error => { console.error(error); process.exit(1); });
