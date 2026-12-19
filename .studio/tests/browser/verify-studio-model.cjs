// SPDX-License-Identifier: GPL-3.0-or-later
// The unified Studio interaction model (issue 144) on synthetic projects: the open tool in the address without history
// entries, one tool switch, the selected Track as the tool's target, focus returning to where a tool was opened, the
// song's context (transport position, selection, zoom, scroll, drafts) kept across tools, views and projects, and the
// retired Studio views arriving in the Arrangement. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1280x900 node verify-studio-model.cjs
// It creates projects titled "Model song <time>" and "Model other <time>" and renders the first once.
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .002, decay: .05, sustain: .8, release: .02}), node('vca', 'vca'), node('out', 'amplitude', {level: .5})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};
const WRITES = /^(composition_apply|composition_undo|composition_redo|render|clip_|pattern_|section_|tempo_|instrument_|audio_clip_)/;

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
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
  const inspect = (id = project) => call('composition_inspect', {project_id: id});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const settle = (ms = 250) => page.waitForTimeout(ms);
  const D = '#creative-dock';
  const dock = () => page.evaluate(() => globalThis.miaDockProbe.state());
  const writesSince = from => requests.slice(from).filter(r => r.path === '/api/operation' && WRITES.test(r.operation)).map(r => r.operation);
  const route = () => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || '')));
  const depth = () => page.evaluate(() => history.length);
  const focused = () => page.evaluate(() => { const e = document.activeElement; return e && {action: e.dataset.action || '', value: e.dataset.value || '', track: e.dataset.track ?? null, cls: e.className || '', id: e.id}; });
  const view = () => page.evaluate(() => {
    const scroll = document.getElementById('arrangement-scroll'), grid = scroll?.querySelector('.arrangement-grid');
    return {left: scroll?.scrollLeft ?? null, width: grid?.getBoundingClientRect().width ?? null,
      selected: [...document.querySelectorAll('.music-block[aria-pressed=true]')].map(n => n.dataset.value)};
  });
  const toolButtons = () => page.$$eval('[data-action=creative-dock], #creative-dock [data-dock=tool]', nodes => nodes.filter(n => n.offsetParent).map(n => n.dataset.value));
  const freeLane = async () => {
    if (await page.evaluate(() => { const i = document.getElementById('inspector'), a = document.getElementById('arrangement-scroll').getBoundingClientRect();
      return !i.hidden && i.getBoundingClientRect().left < a.right - 4; })) await page.click('#inspector-toggle');
  };
  const openStudio = async (query, selector = '#arrangement-scroll') => { await page.goto(`${appURL}#studio?${query}`); await page.waitForSelector(selector); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const closedTool = () => page.waitForFunction(() => !document.getElementById('creative-dock') && !/[?&]tool=/.test(location.hash) && document.getElementById('arrangement-scroll'));

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.evaluate(() => { localStorage.removeItem('mia:creative-dock'); localStorage.setItem('mia:snap', JSON.stringify('0')); });
    const stamp = new Date().toISOString().slice(11, 19);

    // ---- Two synthetic songs: a 64-beat Lead line with two Clips (rendered once) and a short second song.
    project = (await call('create', {title: `Model song ${stamp}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const song = project;
    await act('section_append', {name: 'Body', duration: 60});
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 4})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;
    const notes = Array.from({length: 8}, (_, beat) => ({kind: 'note', beat, duration: .25, key: 72, velocity: 100}));
    const pattern = (await act('pattern_create', {name: 'Pulse', duration: 8, events: notes})).changed.id;
    await act('clip_place', {pattern, track, start: 0});
    await act('clip_place', {pattern, track, start: 48});
    const songDetail = await inspect();
    const late = songDetail.project.clips.find(c => c.start === 48).id;
    check('fixture: a 64-beat song with two Clips on one Track', songDetail.project.beats === 64 && songDetail.project.clips.length === 2, JSON.stringify([songDetail.project.beats, songDetail.project.clips.length]));
    const rendered = await call('render', {project_id: project, wait: true});
    check('fixture: the song renders', ['passed', 'review'].includes(rendered.state), JSON.stringify(rendered).slice(0, 200));
    project = (await call('create', {title: `Model other ${stamp}`, kind: 'composition', schema_version: 2, tempo: 100})).project;
    const other = project;
    await act('section_append', {name: 'Body', duration: 12});
    project = song;

    // ---- One Studio entry: the song, no tool, and the address in its old form.
    await openStudio(`project=${song}`);
    await freeLane();
    check('Studio without a view opens the Arrangement of the project', await page.isVisible('#arrangement-scroll') && !(await page.$('[data-action=studio-mode]')));
    check('no tool is open and the address names none', !(await dock()).open && !(await route()).tool && !(await page.$(D)));

    // The song's context: a cued render position, a selected Clip, a zoomed and scrolled timeline.
    const ruler = await page.locator('#arrangement-ruler').boundingBox();
    await page.mouse.click(ruler.x + ruler.width * 0.25, ruler.y + ruler.height / 2);
    await page.waitForFunction(() => globalThis.miaPlaybackProbe.time() > 0, null, {timeout: 30000});
    const cued = await page.evaluate(() => globalThis.miaPlaybackProbe.time());
    for (let i = 0; i < 3; i++) { await page.click('[data-command=zoom_in]'); await settle(150); }
    await page.locator(`.music-block[data-value="${late}"]`).scrollIntoViewIfNeeded();
    await page.click(`.music-block[data-value="${late}"]`);
    await settle(300);
    await page.evaluate(() => { document.getElementById('arrangement-scroll').scrollLeft -= 40; });
    await settle(150);
    const context = await view();
    check('fixture: the timeline is zoomed, scrolled and a Clip is selected', context.left > 0 && context.width > width && same(context.selected, [late]), JSON.stringify(context));
    const sameContext = async label => {
      const now = await view(), time = await page.evaluate(() => globalThis.miaPlaybackProbe.time());
      check(`${label}: selection, zoom, scroll and the transport position stay`, same(now.selected, context.selected) && Math.abs(now.width - context.width) < 1
        && Math.abs(now.left - context.left) < 2 && Math.abs(time - cued) < 1e-3, JSON.stringify({now, context, time, cued}));
    };

    // ---- A tool comes to the selected Track; tools are not history entries.
    let mark = requests.length, entries = await depth();
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector(`${D} [data-dock-keyboard]:not([hidden])`);
    await settle(400);
    let state = await dock();
    check('the Keyboard opens and the address names it', state.open && state.tool === 'keyboard' && (await route()).tool === 'keyboard', JSON.stringify(await route()));
    check('opening a tool adds no history entry', await depth() === entries);
    check('the Keyboard works on the selected Clip\'s Track', /on Track Lead/.test(state.message), state.message);
    check('the insertion point stays where it was', state.anchor === 0, String(state.anchor));
    await sameContext('opening the Keyboard');
    check('each tool is offered once: the action row is the only tool switch', same(await toolButtons(), ['keyboard', 'microphone', 'beats', 'bass']), JSON.stringify(await toolButtons()));
    check('the dock bar names the open tool', (await page.textContent(`${D} [data-dock-title]`)).trim() === 'LYNXtone');
    check('the action of the open tool is pressed', await page.getAttribute('[data-action=creative-dock][data-value=keyboard]', 'aria-expanded') === 'true');

    await page.click('[data-action=creative-dock][data-value=beats]');
    await page.waitForSelector(`${D} [data-dock-beats]:not([hidden])`);
    await settle(400);
    check('switching to the Beat Maker rewrites the address without a history entry', (await route()).tool === 'beats' && await depth() === entries);
    check('the dock bar follows the open tool', (await page.textContent(`${D} [data-dock-title]`)).trim() === 'Beat Maker');
    await sameContext('switching to the Beat Maker');

    await page.click('[data-action=creative-dock][data-value=beats]');
    await closedTool();
    let focus = await focused();
    check('pressing the open tool again closes it and the address forgets it', !(await dock()).open && !(await route()).tool && await depth() === entries);
    check('closing returns the focus to the button that opened the tool', focus.action === 'creative-dock' && focus.value === 'beats', JSON.stringify(focus));
    await sameContext('closing the tool');
    check('opening, switching and closing tools wrote nothing', writesSince(mark).length === 0, writesSince(mark).join());

    // Esc on the dock bar closes the tool and returns the focus.
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector(`${D} [data-dock-keyboard]:not([hidden])`);
    await page.focus(`${D} [data-dock=collapse]`);
    await page.keyboard.press('Escape');
    await closedTool();
    focus = await focused();
    check('Esc on the dock bar closes the tool and returns the focus to its button', focus.action === 'creative-dock' && focus.value === 'keyboard', JSON.stringify(focus));

    // A lane + opens a tool; Close returns the focus to that +.
    await page.focus(`.track-lane[data-track="${track}"] > .lane-create`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-menu');
    await page.click('.create-menu [data-create-tool=keyboard]');
    await page.waitForSelector(`${D} [data-dock-keyboard]:not([hidden])`);
    await settle(300);
    await page.click(`${D} [data-dock=close]`);
    await closedTool();
    focus = await focused();
    check('closing a tool opened from a lane + returns the focus to that +', focus.cls.includes('lane-create') && focus.track === track, JSON.stringify(focus));

    // ---- A keyboard draft survives tools, views and projects.
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await page.waitForSelector(`${D} [data-kb=capture-start]`);
    await page.click(`${D} [data-kb=capture-start]`);
    if ((await page.locator(`${D} [data-kb-mode]`).getAttribute('data-kb-mode')) !== 'on') await page.click(`${D} [data-kb=toggle]`);
    await page.waitForSelector(`${D} [data-kb-mode=on]`);
    for (const code of ['KeyA', 'KeyH']) { await page.keyboard.down(code); await settle(150); await page.keyboard.up(code); await settle(120); }
    await page.click(`${D} [data-kb=capture-stop]`);
    await page.waitForSelector('#draft-lane [data-draft=keyboard][data-draft-state=ready]');
    check('fixture: a keyboard draft of two notes', (await dock()).keyboard?.count === 2, JSON.stringify((await dock()).keyboard));
    await page.keyboard.press('Escape').catch(() => {});

    // ---- Destinations are history; the Arrangement's context survives them. (Focusing the lane + scrolled the timeline to it.)
    await page.evaluate(left => { document.getElementById('arrangement-scroll').scrollLeft = left; }, context.left);
    await settle(150);
    entries = await depth();
    await page.click('#nav [data-value=Library]');
    await page.waitForFunction(() => location.hash.startsWith('#library'));
    check('another destination is a history entry and carries no tool', await depth() === entries + 1 && !(await route()).tool, JSON.stringify(await route()));
    await page.goBack();
    await page.waitForSelector('#arrangement-scroll');
    await page.waitForSelector(`${D} [data-dock-keyboard]:not([hidden])`);
    await settle(400);
    check('Back returns to the Arrangement with its open tool', (await route()).view === 'Arrangement' && (await route()).tool === 'keyboard' && (await dock()).tool === 'keyboard', JSON.stringify(await route()));
    await sameContext('a visit to the Library and Back');
    check('the keyboard draft is still there', (await dock()).keyboard?.count === 2 && Boolean(await page.$('#draft-lane [data-draft=keyboard]')));

    // ---- Switching project: each project keeps its own view of the song; the open tool follows.
    mark = requests.length;
    await page.selectOption('#project', other);
    await page.waitForFunction(id => new URLSearchParams(location.hash.split('?')[1]).get('project') === id && document.getElementById('arrangement-scroll'), other);
    await page.waitForFunction(id => globalThis.miaDockProbe.state().project === id, other);
    await settle(400);
    const fresh = await view();
    check('another project opens fitted with nothing selected', fresh.selected.length === 0 && fresh.left === 0, JSON.stringify(fresh));
    check('the open tool stays open on the other project', (await dock()).open && (await dock()).tool === 'keyboard' && (await route()).tool === 'keyboard');
    check('the other project shows no draft of the first', !(await page.$('#draft-lane [data-draft=keyboard]')));
    await page.selectOption('#project', song);
    await page.waitForFunction(id => new URLSearchParams(location.hash.split('?')[1]).get('project') === id && document.getElementById('arrangement-scroll'), song);
    await page.waitForFunction(id => globalThis.miaDockProbe.state().project === id, song);
    await settle(500);
    const back = await view();
    check('returning to the song restores its selection, zoom and scroll', same(back.selected, context.selected) && Math.abs(back.width - context.width) < 1 && Math.abs(back.left - context.left) < 2,
      JSON.stringify({back, context}));
    check('the song\'s keyboard draft is still there', (await dock()).keyboard?.count === 2);
    check('switching projects wrote nothing', writesSince(mark).length === 0, writesSince(mark).join());

    // ---- A reload or a copied link reopens the tool named in the address.
    await page.click('[data-action=creative-dock][data-value=keyboard]');
    await closedTool();
    await page.evaluate(() => localStorage.removeItem('mia:creative-dock'));
    await openStudio(`view=Arrangement&project=${song}&tool=microphone`);
    await page.reload({waitUntil: 'domcontentloaded'}).catch(() => {});
    await page.waitForSelector(`${D} [data-dock-microphone]:not([hidden])`);
    check('an address with a tool opens it after a reload', (await dock()).tool === 'microphone' && (await route()).tool === 'microphone');
    await page.click(`${D} [data-dock=close]`);
    await closedTool();

    // ---- Retired Studio views (P13) arrive in the Arrangement; verify-studio-parity.cjs checks each place.
    const retired = {Editor: '#detail-dock:not([hidden])', Keyboard: '#keyboard-panel [data-kb-main]', Mixer: '#mixer-dock', Review: '#inspector .review-inspector'};
    for (const [name, selector] of Object.entries(retired)) {
      await openStudio(`view=${name}&project=${song}`, selector);
      check(`#studio?view=${name} arrives in the Arrangement`, (await route()).view === 'Arrangement' && !(await page.$('[data-action=studio-mode]')), JSON.stringify(await route()));
      if (name === 'Keyboard') { await page.click(`${D} [data-dock=close]`); await closedTool(); }
    }
    await openStudio(`view=Mixer&project=${song}&tool=beats`, '#mixer-dock');
    check('a tool named with a retired view is ignored', !(await page.$(D)) && !(await dock()).open);
    await page.click('#mixer-dock [data-action=panel][data-value=mixer]');
    await openStudio(`view=Piano&project=${song}`);
    check('an unknown Studio view opens the Arrangement', (await route()).view === 'Arrangement');
    await page.goto(`${appURL}#home`);
    await page.waitForFunction(() => location.hash.startsWith('#projects'));
    check('the retired #home still resolves to Projects', true);
    check('the six destinations remain', same(await page.$$eval('#nav [data-action=nav]', nodes => nodes.map(n => n.dataset.value)), ['Projects', 'Studio', 'Library', 'Lab', 'Academy', 'Masters']));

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
