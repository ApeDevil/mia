// SPDX-License-Identifier: GPL-3.0-or-later
// The Bass loop with its LYNXtone Input: the keys play the bass in the tonal controls' key, Record writes each held
// note into the running loop where it was pressed and as long as it was held, and Add places the loop as Clips. Run:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1600x1000 node verify-bass-input.cjs
// It creates one project titled "Bass <time>" with one native Graph Instrument. MIA_SCREENSHOTS=DIR saves the dock.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1600x1000').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 500)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const bassGraph = () => ({schema_version: 2, channels: 1, duration: 2, output: {node: 'out'}, exposed: [],
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('velocity', 'note-velocity'), node('saw', 'pitched-saw'),
    node('env', 'adsr', {attack: .005, decay: .2, sustain: .7, release: .1}), node('filter', 'tracked-low-pass', {ratio: 1.5, q: 1}),
    node('vca', 'vca'), node('dynamics', 'vca'), node('out', 'gain', {decibels: -12})],
  connections: [wire('pitch', 'saw', 'pitch'), wire('saw', 'filter'), wire('pitch', 'filter', 'pitch'), wire('gate', 'env', 'gate'), wire('filter', 'vca'),
    wire('env', 'vca', 'level'), wire('vca', 'dynamics'), wire('velocity', 'dynamics', 'level'), wire('dynamics', 'out')]});

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await context.addInitScript(value => { try { localStorage.setItem('mia:theme', JSON.stringify(value)); localStorage.removeItem('mia:creative-dock'); localStorage.removeItem('mia:input-open:bass'); } catch {} }, theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text()); });
  page.on('response', response => { if (response.status() === 404 && !response.url().endsWith('/live-graph.wasm')) errors.push(`404 ${response.url()}`); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const L = '#creative-dock [data-bass-loop]';
  const I = '#creative-dock [data-tool-input=bass]';
  const bass = (name, ...args) => page.evaluate(([name, args]) => globalThis.miaDockProbe.bass[name](...args), [name, args]);
  const input = () => bass('input');
  const settle = (ms = 150) => page.waitForTimeout(ms);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.locator('#creative-dock').screenshot({path: path.join(screenshots, `bass-input-${width}x${height}-${theme}-${name}.png`)});
  };
  const codeOf = async keyId => Object.entries((await input()).codes).find(([, id]) => id === keyId)?.[0];

  let project = '';
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    project = (await call('create', {title: `Bass ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const saved = await call('graph_save', {project_id: project, graph_id: 'bass', name: 'Bass', graph: bassGraph()});
    const revision = (await call('composition_inspect', {project_id: project})).revision;
    const instrument = (await call('native_instrument_create', {project_id: project, revision, graph_id: 'bass', graph_revision: saved.revision, owner_id: project,
      name: 'Saw bass', voices: 4, binding: {policy: 'steal'}})).changed.id;
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    check('the Tools row has a Bass tab beside the Beat Maker', await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#tool-row [data-action=creative-dock]')].map(tab => tab.dataset.value);
      return tabs.indexOf('bass') === tabs.indexOf('beats') + 1;
    }));
    await page.keyboard.press('Alt+KeyN');
    await page.waitForSelector(`${L} [data-bass-roll]`);
    await page.waitForSelector(`${I} [data-input-surface] [data-kb-diagram]`);

    const layout = await page.evaluate(([L, I]) => {
      const body = document.querySelector(L).closest('[data-bass-body]').getBoundingClientRect(), panel = document.querySelector(I).getBoundingClientRect();
      const dock = document.querySelector('#creative-dock').getBoundingClientRect();
      return {bodyBottom: body.bottom, inputTop: panel.top, inputBottom: panel.bottom, dockBottom: dock.bottom, inputHeight: panel.height,
        device: document.querySelector(`${I} [data-input-device]`)?.dataset.inputDevice, area: document.querySelector('#creative-dock').dataset.area};
    }, [L, I]);
    check('Alt+N opens the Bass loop with the LYNXtone Input under it, inside the dock', layout.inputTop >= layout.bodyBottom - 1 && layout.inputBottom <= layout.dockBottom + 1
      && layout.inputHeight > 60 && layout.device === 'lynxtone' && layout.area === 'lynxtone', JSON.stringify(layout));

    let state = await input();
    const keys = Object.entries(state.assigned);
    const home = keys.filter(([, action]) => !action.altered);
    check('the keys play scale degrees with lowered neighbours, labelled with note names', home.length >= 8 && keys.some(([, action]) => action.altered)
      && home.every(([, action]) => Number.isInteger(action.key) && action.key >= 24 && action.key < 72), JSON.stringify(keys.slice(0, 6)));
    const tonicId = home.filter(([id]) => id.startsWith('L')).sort((a, b) => a[1].key - b[1].key)[0][0];
    const tonicKey = state.assigned[tonicId].key;

    await page.click(`${I} [data-kb-key="${tonicId}"]`);
    await settle();
    check('a click on a key sounds it and writes nothing', (await bass('loop')).notes.length === 0 && (await bass('history')).length === 0);

    const octaveBefore = await page.locator(`${I} [data-input-octave]`).textContent();
    await page.click(`${I} [data-input=octave-up]`);
    await settle();
    const raised = (await input()).assigned[tonicId]?.key;
    await page.click(`${I} [data-input=octave-down]`);
    await settle();
    check('− and + move the keys an octave', raised === tonicKey + 12 && (await input()).assigned[tonicId]?.key === tonicKey
      && await page.locator(`${I} [data-input-octave]`).textContent() === octaveBefore, JSON.stringify({raised, tonicKey}));

    await page.click(`${I} [data-input=listen]`);
    await settle();
    check('Keys on takes the keyboard', (await input()).listening === true);
    const code = await codeOf(tonicId);
    await page.keyboard.press(code);
    await settle();
    check('with keys on, a key sounds without writing or reaching a Studio shortcut', (await bass('loop')).notes.length === 0 && (await bass('playing')) === false, code);

    await page.click(`${I} [data-input=record]`);
    await page.click(`${I} [data-input=loop]`);
    await page.waitForFunction(() => globalThis.miaDockProbe.bass.playing());
    await settle(500);
    const beats = 4;
    const pressed = await page.evaluate(() => globalThis.miaDockProbe.bass.phase());
    await page.keyboard.down(code);
    await page.waitForTimeout(500);
    await page.keyboard.up(code);
    await settle(200);
    let loop = await bass('loop');
    const note = loop.notes[0];
    const distance = note ? Math.min(Math.abs(note.onset - pressed.fraction * beats), beats - Math.abs(note.onset - pressed.fraction * beats)) : Infinity;
    check('Record writes the held note where it was pressed, snapped to 1/16, as long as it was held', loop.notes.length === 1 && note.key === tonicKey
      && distance <= 0.5 && Math.abs(note.onset * 4 - Math.round(note.onset * 4)) < 1e-6 && note.duration >= 0.75 && note.duration <= 1.5,
      JSON.stringify({pressed, note}));
    check('the loop does not play the new note again in the same pass', (await bass('skipped')).length === 1, JSON.stringify(await bass('skipped')));
    await shot('recorded');

    const other = home.filter(([id]) => id.startsWith('R')).sort((a, b) => a[1].key - b[1].key)[1][0];
    await page.waitForTimeout(300);
    await page.keyboard.down(await codeOf(other));
    await page.waitForTimeout(200);
    await page.keyboard.up(await codeOf(other));
    await settle(200);
    loop = await bass('loop');
    check('a second note joins the loop', loop.notes.length === 2 && loop.notes.some(n => n.key === state.assigned[other].key), JSON.stringify(loop.notes));
    await page.click(`${I} [data-input=loop]`);
    await page.click(`${I} [data-input=record]`);
    await page.click(`${I} [data-input=listen]`);
    await settle();
    check('Stop loop stops the scheduler', (await bass('playing')) === false && (await input()).listening === false);

    await page.click(`${L} [data-bass=undo]`);
    await settle();
    check('Undo takes the last recorded note back', (await bass('loop')).notes.length === 1);
    await page.click(`${L} [data-bass=redo]`);
    await settle();
    check('Redo gives it again', (await bass('loop')).notes.length === 2);

    const lane = await page.evaluate(() => [...document.querySelectorAll('#draft-lane [data-draft]')].map(block => block.dataset.draft));
    check('the loop shows as a draft on the dock lane', lane.includes('bass'), JSON.stringify(lane));

    await page.selectOption(`${L} [name=bass-bars]`, '2');
    await settle();
    check('Bars makes the loop 2 bars and keeps the notes', (await bass('loop')).bars === 2 && (await bass('loop')).notes.length === 2);

    const target = await page.locator(`${L} [name=bass-target]`).inputValue();
    check('Add offers a new Track playing the project Instrument', target === `instrument:${instrument}`, target);
    await page.fill(`${L} [name=bass-repeats]`, '2');
    await page.dispatchEvent(`${L} [name=bass-repeats]`, 'change');
    await page.click(`${L} [data-bass=add]`);
    await page.waitForFunction(() => Boolean(globalThis.miaDockProbe.bass.added()));
    const after = (await call('composition_inspect', {project_id: project})).project;
    const track = (after.tracks || []).find(item => item.instrument === instrument);
    const clips = (after.clips || []).filter(clip => clip.track === track?.id);
    const pattern = (after.patterns || []).find(item => item.id === clips[0]?.pattern);
    check('Add places the loop as 2 Clips of one 2-bar Pattern on a new Track', track && clips.length === 2 && pattern && (pattern.events || pattern.notes || []).length === 2
      && Math.abs(clips[1].start - clips[0].start - 8) < 1e-6, JSON.stringify({track, clips, pattern}));
    await shot('added');

    await page.click(`${L} [data-bass=undo-add]`);
    await page.waitForFunction(() => !globalThis.miaDockProbe.bass.added());
    const undone = (await call('composition_inspect', {project_id: project})).project;
    check('Undo add restores the song without the bass', !(undone.tracks || []).some(item => item.instrument === instrument) && (undone.clips || []).length === 0);

    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector('#creative-dock [data-beat-maker]');
    await settle(300);
    const away = {inputs: await page.locator(I).count(), hidden: await page.locator('#creative-dock [data-dock-bass]').getAttribute('hidden'), notes: (await bass('loop')).notes.length};
    check('switching to the Beat Maker removes the Bass Input and keeps the draft', away.inputs === 0 && away.hidden !== null && away.notes === 2, JSON.stringify(away));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter(result => !result.ok);
    console.log(JSON.stringify({checks: results.length, failed: failed.length, project, results}, null, 1));
    if (failed.length || !results.length) process.exitCode = 1;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
