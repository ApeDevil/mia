// SPDX-License-Identifier: GPL-3.0-or-later
// Workspace areas (issue 145) on a synthetic song: each Studio area carries its own subtle tone and a name, text stays
// legible on every area surface, and focus, selection and disabled controls keep their cues there. Run against a
// disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1366x681 node verify-workspace-areas.cjs
// MIA_SHOTS=DIR keeps one screenshot per state (outside the repository). It creates a project titled "Areas <time>".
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

// Runs in the page: colour parsing, compositing over ancestors and WCAG contrast.
const PAGE_HELPERS = () => {
  const parse = value => {
    let m = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
    if (m) return [m[1] / 255, m[2] / 255, m[3] / 255, m[4] === undefined ? 1 : Number(m[4])];
    m = value.match(/^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)/);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    return null;
  };
  const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const backdrop = element => {
    const layers = [];
    for (let e = element; e && e.nodeType === 1; e = e.parentElement) {
      const colour = parse(getComputedStyle(e).backgroundColor);
      if (colour && colour[3] > 0) { layers.push(colour); if (colour[3] >= 1) break; }
    }
    return layers.reverse().reduce((under, top) => over(top, under), [1, 1, 1, 1]);
  };
  const luminance = c => c.slice(0, 3).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const faded = element => { for (let e = element; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 1) return true; return false; };
  globalThis.miaAreaProbe = {parse, backdrop, contrast, faded,
    hex: c => '#' + c.slice(0, 3).map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')};
};

async function main() {
  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  await context.addInitScript(PAGE_HELPERS);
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
  const shot = async name => { if (shots) await page.screenshot({path: `${shots}/${theme}-${width}x${height}-${name}.png`}); };
  const tone = selector => page.$eval(selector, e => miaAreaProbe.hex(miaAreaProbe.backdrop(e)));
  const area = selector => page.getAttribute(selector, 'data-area');

  // Every visible, enabled text run inside the area reaches the quiet-text contrast on what is actually behind it.
  const legibility = selector => page.$eval(selector, root => {
    const worst = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const e = text.parentElement;
      if (!text.textContent.trim() || !e || e.closest('[hidden],.sr-only,svg,option,:disabled,[aria-disabled=true]')) continue;
      const box = e.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(e).visibility !== 'visible' || parseFloat(getComputedStyle(e).fontSize) === 0 || miaAreaProbe.faded(e)) continue;
      const ink = miaAreaProbe.parse(getComputedStyle(e).color);
      if (!ink) continue;
      const ratio = miaAreaProbe.contrast(ink, miaAreaProbe.backdrop(e));
      if (ratio < 3.5) worst.push(`${e.tagName.toLowerCase()}.${e.className} "${text.textContent.trim().slice(0, 24)}" ${ratio.toFixed(2)}`);
    }
    return worst;
  });
  const named = selector => page.$eval(selector, e => e.tagName === 'HEADER' || Boolean(e.getAttribute('aria-label'))
    || Boolean(e.querySelector('h1,h2,h3,.dock-title')?.textContent.trim()));
  const examine = async (selector, expected, label) => {
    await page.waitForSelector(selector);
    check(`${label}: is the ${expected} area`, await area(selector) === expected, await area(selector));
    check(`${label}: names itself besides its tone`, await named(selector));
    const low = await legibility(selector);
    check(`${label}: text is legible on the ${expected} surfaces`, low.length === 0, low.slice(0, 6).join(' | '));
    return tone(selector);
  };
  // The focus ring and its halo stand out from the area behind the focused control.
  const focusRing = async (selector, label) => {
    await page.keyboard.press('Shift');
    await page.$eval(selector, e => e.focus());
    await page.keyboard.press('Shift');
    const outcome = await page.$eval(selector, e => {
      const style = getComputedStyle(e), ring = miaAreaProbe.parse(style.outlineColor);
      return {visible: e.matches(':focus-visible'), width: parseFloat(style.outlineWidth), ratio: ring && miaAreaProbe.contrast(ring, miaAreaProbe.backdrop(e.parentElement))};
    });
    check(`${label}: keyboard focus shows a ring that stands out`, outcome.visible && outcome.width >= 2 && outcome.ratio >= 3, JSON.stringify(outcome));
  };

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.setItem('mia:studio-panels', JSON.stringify({resources: true, editor: true})); });
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Areas ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    await act('section_append', {name: 'Body', duration: 32});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const notes = Array.from({length: 8}, (_, beat) => ({kind: 'note', beat, duration: .5, key: 67, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Line', duration: 8, events: notes})).changed.id;
    await act('clip_place', {pattern, track, start: 0});

    // ---- Arrangement with its panels: navigation, arrangement, resources, notes, monitor.
    await page.goto(`${appURL}#studio?project=${project}`);
    await page.waitForSelector('#arrangement-scroll .music-block');
    await page.keyboard.press('Tab');
    if (await page.$('#resource-panel[hidden]')) await page.click('#resources-toggle');
    if (await page.$('#detail-dock[hidden]')) await page.click('#editor-toggle');
    await page.click('#arrangement-scroll .music-block');
    await settle();
    const tones = {};
    tones.nav = await examine('.app-header', 'nav', 'application header');
    tones.arrangement = await examine('#view', 'arrangement', 'Arrangement');
    tones.resources = await examine('#resource-panel', 'resources', 'resource panel');
    tones.notes = await examine('#detail-dock', 'notes', 'detail editor');
    tones.monitor = await examine('.transport', 'monitor', 'transport');
    if (await page.$('#inspector:not([hidden])')) check('the inspector is a resources area', await area('#inspector') === 'resources');
    await shot('arrangement');

    // Selection: the inset outline on the selected Clip stands out from the lane behind it.
    const selection = await page.$eval('#arrangement-scroll .music-block[aria-pressed=true]', e => {
      const shadow = getComputedStyle(e).boxShadow, inset = shadow.match(/(rgba?\([^)]*\)|color\([^)]*\)).*inset|inset.*?(rgba?\([^)]*\)|color\([^)]*\))/);
      const ring = inset && miaAreaProbe.parse(inset[1] || inset[2]);
      return {shadow, ratio: ring && miaAreaProbe.contrast(ring, miaAreaProbe.backdrop(e.closest('.track-lane')))};
    });
    check('a selected Clip keeps its inset outline on the Arrangement tone', selection.ratio >= 3, JSON.stringify(selection));
    await focusRing('[data-command=zoom_in]', 'Arrangement toolbar');
    await focusRing('#resource-panel button:not(:disabled)', 'resource panel');
    await focusRing('#volume', 'transport');

    // Disabled controls read quieter than enabled ones and keep their word.
    const disabled = await page.$$eval('#view button:disabled, .transport button:disabled', nodes => nodes.filter(n => n.offsetParent).map(n => {
      const ink = miaAreaProbe.parse(getComputedStyle(n).color), ground = miaAreaProbe.backdrop(n);
      return {label: n.getAttribute('aria-label') || n.title || n.textContent.trim(), ratio: miaAreaProbe.contrast(ink, ground)};
    }));
    check('fixture: some controls are disabled', disabled.length > 0);
    check('disabled controls stay readable yet quieter and keep a name', disabled.every(d => d.ratio >= 2 && d.ratio < 4.5 && d.label), JSON.stringify(disabled.slice(0, 6)));

    // ---- The creative dock takes the tone of its tool.
    const toolAreas = {keyboard: 'lynxtone', microphone: 'voice', beats: 'beats'};
    for (const [tool, expected] of Object.entries(toolAreas)) {
      await page.click(`[data-action=creative-dock][data-value=${tool}]`);
      await page.waitForFunction(value => document.getElementById('creative-dock')?.dataset.area === value, expected);
      await settle(500);
      tones[expected] = await examine('#creative-dock', expected, `creative dock (${tool})`);
      await focusRing('#creative-dock .creative-dock-bar button:not(:disabled)', `creative dock (${tool})`);
      await shot(`dock-${tool}`);
    }
    await page.click('#creative-dock [data-dock=close]');
    await page.waitForFunction(() => !document.getElementById('creative-dock'));

    // ---- The places of the retired Studio views keep their own areas.
    const viewAreas = {Editor: ['#detail-dock', 'notes'], Keyboard: ['#keyboard-inspector', 'lynxtone'], Mixer: ['#mixer-dock', 'mixer'], Review: ['#inspector .review-inspector', 'review']};
    for (const [name, [selector, expected]] of Object.entries(viewAreas)) {
      await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, name);
      await page.waitForSelector(selector, {state: 'visible'});
      await settle(600);
      const seen = await examine(selector, expected, `${name} place`);
      if (!tones[expected]) tones[expected] = seen;
      check(`${name} place: the same area keeps the same tone`, tones[expected] === seen, `${tones[expected]} ${seen}`);
      await shot(`view-${name}`);
    }
    await page.goto(`${appURL}#library`);
    await page.waitForFunction(() => !document.getElementById('view').classList.contains('studio-view'));
    check('outside Studio the workspace has no area tone', !(await area('#view')));

    // ---- Tones: all subtle, neighbours apart, Review on its own.
    check('every area has a tone', Object.keys(tones).length === 10, Object.keys(tones).join());
    const near = [['arrangement', 'resources'], ['arrangement', 'notes'], ['arrangement', 'lynxtone'], ['arrangement', 'voice'], ['arrangement', 'beats'], ['notes', 'beats'], ['notes', 'lynxtone'], ['notes', 'voice']];
    const apart = near.filter(([a, b]) => tones[a] === tones[b]);
    check('areas shown together have different tones', apart.length === 0, JSON.stringify({apart, tones}));
    check('Review has a tone no other area uses', Object.entries(tones).every(([name, value]) => name === 'review' || value !== tones.review), JSON.stringify(tones));

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({ok: true, viewport: `${width}x${height}`, theme, checks: results.length, tones}, null, 1));
  } catch (error) {
    console.log(JSON.stringify({ok: false, error: error.message, results, errors}, null, 1));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
