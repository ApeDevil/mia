// SPDX-License-Identifier: GPL-3.0-or-later
// Glyphs (issue 146) on a synthetic song: every glyph sits in the live area of one grid at one optical stroke,
// Studio's places, tools and musical choices carry their own glyphs, compact icon-only controls have a name, a
// tooltip and Docs, and unfamiliar choices keep their words. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x681 node verify-glyphs.cjs
// MIA_SHOTS=DIR keeps one screenshot per state (outside the repository). It creates a project titled "Glyphs <time>".
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1366x681').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const shots = process.env.MIA_SHOTS || '';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 600)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function main() {
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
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
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await call('composition_inspect', {project_id: project})).revision, ...args});
  const settle = (ms = 300) => page.waitForTimeout(ms);
  const shot = async name => { if (shots) await page.screenshot({path: `${shots}/glyphs-${theme}-${width}x${height}-${name}.png`}); };
  const glyph = selector => page.$eval(selector, e => e.querySelector('svg.icon')?.dataset.glyph || '');
  const shown = selector => page.$eval(selector, e => e.querySelector('.label-text')?.textContent.trim() || '');

  // Every visible glyph in the scope: its rendered size is a token size, and an icon-only control is named twice.
  const sweep = async (scope, label) => {
    const found = await page.evaluate(scope => {
      const visible = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && !e.closest('[hidden]'); };
      const icons = [...document.querySelectorAll(`${scope} svg.icon`)].filter(visible);
      const sizes = icons.map(i => Math.round(i.getBoundingClientRect().width));
      const strokes = [...new Set(icons.flatMap(i => [...i.querySelectorAll('.icon-line')].map(p => getComputedStyle(p).strokeWidth)))];
      const compact = [...document.querySelectorAll(`${scope} :is(button, summary)`)].filter(visible)
        .filter(b => b.querySelector('svg.icon') && !b.textContent.trim());
      const unnamed = compact.filter(b => !(b.getAttribute('aria-label') || '').trim() || !(b.title || '').trim())
        .map(b => b.outerHTML.slice(0, 160));
      return {count: icons.length, sizes: [...new Set(sizes)], strokes, compact: compact.length, unnamed};
    }, scope);
    check(`${label}: glyphs are shown`, found.count > 0, JSON.stringify(found));
    check(`${label}: every glyph has a token size`, found.sizes.every(size => [12, 14, 16, 22].includes(size)), found.sizes.join());
    check(`${label}: every glyph draws one optical stroke`, found.strokes.length === 1 && found.strokes[0] === '1.25px', found.strokes.join());
    check(`${label}: every icon-only control has an accessible name and a tooltip`, found.unnamed.length === 0, found.unnamed.join(' | '));
    return found;
  };
  // In Docs mode each compact control explains itself through its own entry or its toolbar's, never only its destination.
  const documented = async (scope, label) => {
    await page.click('#docs-toggle');
    await settle(200);
    const missing = await page.evaluate(async scope => {
      const {documentedTarget} = await import('/docs-mode.js');
      const visible = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && !e.closest('[hidden]'); };
      return [...document.querySelectorAll(`${scope} :is(button, summary)`)].filter(visible)
        .filter(b => b.querySelector('svg.icon') && !b.textContent.trim())
        .filter(b => documentedTarget(b, 'Studio').element === null).map(b => b.getAttribute('aria-label'));
    }, scope);
    await page.click('#docs-toggle');
    await settle(200);
    check(`${label}: every compact control has Docs`, missing.length === 0, missing.join(', '));
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.setItem('mia:studio-panels', JSON.stringify({resources: true, editor: true})); });

    // ---- The registry: one grid, its live area, a consistent optical size, no silent fallback.
    const registry = await page.evaluate(async () => {
      const {GLYPHS, icon} = await import('/glyphs.js');
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-200px;top:0';
      document.body.append(host);
      const outside = [], small = [];
      for (const name of Object.keys(GLYPHS)) {
        host.innerHTML = icon(name);
        const boxes = [...host.querySelectorAll('path')].map(p => p.getBBox());
        const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
        const right = Math.max(...boxes.map(b => b.x + b.width)), bottom = Math.max(...boxes.map(b => b.y + b.height));
        if (left < 1 || top < 1 || right > 23 || bottom > 23) outside.push(`${name} ${[left, top, right, bottom].map(v => v.toFixed(1))}`);
        if (Math.max(right - left, bottom - top) < 10) small.push(`${name} ${Math.max(right - left, bottom - top).toFixed(1)}`);
      }
      host.remove();
      let unknown = '';
      try { icon('no-such-glyph'); } catch (error) { unknown = error.message; }
      return {count: Object.keys(GLYPHS).length, outside, small, unknown};
    });
    check('the registry holds Mia\'s glyphs', registry.count > 60, registry.count);
    check('every glyph stays inside the 1–23 live area of the 24-unit grid', registry.outside.length === 0, registry.outside.join(' | '));
    check('every glyph reaches at least 10 units, so none reads optically smaller', registry.small.length === 0, registry.small.join(' | '));
    check('an unknown glyph name is an error, not a fallback', /no glyph named no-such-glyph/.test(registry.unknown), registry.unknown);

    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Glyphs ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 32});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const notes = Array.from({length: 8}, (_, beat) => ({kind: 'note', beat, duration: .5, key: 67, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Line', duration: 8, events: notes})).changed.id;
    await act('clip_place', {pattern, track, start: 0});

    // ---- Arrangement: places, tools and the toolbar.
    await page.goto(`${appURL}#studio?project=${project}`);
    await page.waitForSelector('#arrangement-scroll .music-block');
    await page.dblclick('#arrangement-scroll .music-block[data-command=clip]');
    await page.waitForSelector('#detail-dock [data-command=roll_fit]');
    await settle(500);
    const panels = {'resources-toggle': 'library', 'editor-toggle': 'notes', 'mixer-toggle': 'mixer', 'review-toggle': 'review'};
    for (const [id, expected] of Object.entries(panels))
      check(`Studio ${id} shows the ${expected} glyph`, await glyph(`#${id}`) === expected);
    const tools = {keyboard: 'lynx', microphone: 'microphone', beats: 'beats'};
    for (const [tool, expected] of Object.entries(tools))
      check(`the ${tool} tool shows the ${expected} glyph with its word`, await glyph(`[data-action=creative-dock][data-value=${tool}]`) === expected
        && Boolean(await shown(`[data-action=creative-dock][data-value=${tool}]`)));
    check('the detail editor toggle shows the notes glyph', await glyph('#editor-toggle') === 'notes');
    check('Fit is a compact glyph with its name', await glyph('[data-command=fit]') === 'fit'
      && await page.getAttribute('[data-command=fit]', 'aria-label') === 'Fit the song');
    check('Time or Bars keeps its word beside the timeline glyph', await glyph('[data-command=toggle_time]') === 'timeline'
      && ['Time', 'Bars'].includes(await shown('[data-command=toggle_time]')));
    check('Snap keeps its word beside the quantize glyph', await page.$eval('#compose-snap', s => s.closest('label').querySelector('svg.icon')?.dataset.glyph
      + '|' + s.closest('label').textContent.trim().startsWith('Snap')) === 'quantize|true');
    for (const [command, expected] of [['roll_fit', 'fit'], ['roll_out', 'zoom-out'], ['roll_in', 'zoom-in'], ['pitch_down', 'pitch-down'], ['pitch_up', 'pitch-up']])
      check(`piano roll ${command} is the compact ${expected} glyph`, await glyph(`[data-command=${command}]`) === expected);
    await sweep('#view', 'Arrangement with the detail editor');
    await documented('#view', 'Arrangement with the detail editor');
    await shot('arrangement');

    // ---- Beat Maker: strokes draw the step they apply, steps carry the subdivision.
    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector('#creative-dock [data-beat=stroke]');
    await settle(400);
    for (const stroke of ['hit', 'accent', 'hold', 'rest'])
      check(`the ${stroke} stroke shows its glyph and its word`, await glyph(`[data-beat=stroke][data-value=${stroke}]`) === stroke
        && Boolean(await shown(`[data-beat=stroke][data-value=${stroke}]`)));
    check('a Ring\'s steps carry the subdivision glyph', await page.$eval('.beat-steps', e => e.querySelector(':scope > svg.icon')?.dataset.glyph) === 'subdivision');
    check('fewer and more steps are compact minus and add', await glyph('[data-beat=steps][data-value="-1"]') === 'minus' && await glyph('[data-beat=steps][data-value="1"]') === 'add');
    await sweep('#creative-dock', 'Beat Maker dock');
    await documented('#creative-dock', 'Beat Maker dock');
    await shot('beats');

    // ---- LYNXtone: sustain and velocity.
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector('#creative-dock [data-kb=sustain-latch]');
    await settle(400);
    check('Sustain latch shows the sustain glyph with its word', await glyph('#creative-dock [data-kb=sustain-latch]') === 'sustain'
      && await shown('#creative-dock [data-kb=sustain-latch]') === 'Sustain latch');
    check('Dynamics shows the velocity glyph', await page.$eval('#creative-dock [name=dynamics]', s => s.closest('label').querySelector('svg.icon')?.dataset.glyph) === 'velocity');
    await sweep('#creative-dock', 'LYNXtone dock');
    await documented('#creative-dock', 'LYNXtone dock');
    await shot('lynxtone');

    // ---- Voice.
    await page.click('[data-action=creative-dock][data-value=microphone]');
    await page.waitForFunction(() => document.getElementById('creative-dock')?.dataset.area === 'voice');
    await settle(400);
    check('the Voice dock title shows the microphone glyph', await glyph('#creative-dock .dock-title') === 'microphone');
    await sweep('#creative-dock', 'Voice dock');
    await documented('#creative-dock', 'Voice dock');
    await shot('voice');
    await page.click('#creative-dock [data-dock=close]');
    await page.waitForFunction(() => !document.getElementById('creative-dock'));

    // ---- Header and the places of the retired Studio views keep the same rules.
    await sweep('.app-header', 'application header');
    for (const view of ['Editor', 'Keyboard', 'Mixer', 'Review']) {
      await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, view);
      await settle(900);
      await sweep('#view', `${view} view`);
    }

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length}, null, 1));
  } catch (error) {
    console.log(JSON.stringify({ok: false, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
