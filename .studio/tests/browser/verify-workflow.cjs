// SPDX-License-Identifier: GPL-3.0-or-later
// Integrated creative workflow (0.14) browser check: create a v2 draft in Projects, construct a native legato
// Instrument (typed Core operations), compose in Studio's detail editor, meet the arrangement-end refusal and continue by
// appending a Section, render the selected Performance and a neutral alternative, then follow the render through
// Review, the Mixer's stem monitor and navigation to Lab and back. Run against a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=light node verify-workflow.cjs
// It creates the project WF-<width>-<theme>; use a fresh disposable checkout for each full run.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const project = process.env.MIA_PROJECT_ID || `WF-${width}-${theme}`.toUpperCase();
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const node = (id, primitive, parameters = {}) => ({id, primitive, parameters});
const wire = (source, target, port = 'input') => ({source: {node: source}, target: {node: target, port}});
// A monophonic lead whose release (0.3 s) outlasts the gap between notes: legato must not refuse it.
const lead = {schema_version: 2, channels: 1, duration: 2, modulation: [], exposed: [], output: {node: 'out'},
  nodes: [node('pitch', 'note-pitch'), node('gate', 'note-gate'), node('tone', 'pitched-sine'),
    node('env', 'adsr', {attack: .01, decay: .05, sustain: .8, release: .3}), node('vca', 'vca'), node('out', 'amplitude', {level: .25})],
  connections: [wire('pitch', 'tone', 'pitch'), wire('gate', 'env', 'gate'), wire('tone', 'vca'), wire('env', 'vca', 'level'), wire('vca', 'out')]};

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1, colorScheme: theme});
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const errors = [];
  let expectedRefusal = false;   // the deliberate arrangement-end refusal answers 400 with its reason
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !(expectedRefusal && message.text().includes('status of 400'))) errors.push(message.text());
  });
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `workflow-${width}x${height}-${theme}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const call = (operation, args) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const inspect = () => call('composition_inspect', {project_id: project});
  const act = async (operation, args) => call(operation, {project_id: project, revision: (await inspect()).revision, ...args});
  const notice = () => page.locator('#notice').innerText().catch(() => '');
  const waitNotice = async (text, timeout = 30000) => page.waitForFunction(value =>
    document.getElementById('notice')?.textContent.includes(value), text, {timeout}).catch(async error => {
    throw new Error(`waiting for "${text}": ${await notice()} ${error.message}`);
  });
  const composeForm = name => page.locator(`[data-compose-form=${name}]`);
  const submit = name => composeForm(name).evaluate(form => form.requestSubmit());
  const changed = async before => {           // the Core wrote a new revision
    for (let i = 0; i < 100; i++) {
      if ((await inspect()).revision !== before) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`no new revision: ${await notice()}`);
  };
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    check('theme applied', await page.evaluate(() => document.documentElement.dataset.theme) === theme);

    // ---- Projects: a v2 draft from the shared New Project dialog (v2 is its default format).
    await page.click('#nav [data-value=Projects]');
    await page.click('#new-project');
    await page.fill('#new-project-form [name=title]', `Workflow ${width} ${theme}`);
    await page.click('#new-project-form .project-settings summary');
    await page.fill('#new-project-form [name=id]', project);
    await page.click('#new-project-submit');
    await page.waitForFunction(id => location.hash.includes(`project=${id}`), project, {timeout: 20000});
    check('the draft is a v2 score', (await inspect()).project.schema_version === 2);

    // ---- Sound and Instrument: a native legato lead through typed Core operations.
    await call('graph_save', {project_id: project, graph_id: 'lead', name: 'Lead', graph: lead});
    const instrument = (await act('native_instrument_create', {graph_id: 'lead', owner_id: project, name: 'Lead', voices: 1,
      binding: {policy: 'legato'}})).changed.id;
    const track = (await act('instrument_track_create', {instrument_id: instrument, changes: {name: 'Lead'}})).changed.id;

    // ---- Studio from the navigation: the route names a real Studio view (0.14 fix).
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#arrangement-scroll');
    const studioHash = await page.evaluate(() => location.hash);
    check('Studio navigation keeps a valid view and the project', !studioHash.includes('object') && studioHash.includes(`project=${project}`), studioHash);
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    await composeForm('pattern_create').waitFor();
    await composeForm('pattern_create').locator('[name=name]').fill('Motif');
    await composeForm('pattern_create').locator('[name=duration]').fill('8');
    await submit('pattern_create');
    await composeForm('event_add').waitFor();
    for (const [beat, key] of [[0, 60], [1, 64], [2, 67]]) {
      const before = (await inspect()).revision;
      await composeForm('event_add').locator('[name=beat]').fill(String(beat));
      await composeForm('event_add').locator('[name=duration]').fill('0.9');
      await composeForm('event_add').locator('[name=key]').fill(String(key));
      await submit('event_add');
      await changed(before);
      await composeForm('event_add').waitFor();
    }
    check('three notes were added', (await inspect()).project.patterns.at(-1).events.length === 3);

    // ---- The arrangement-end refusal is readable and says how to continue; nothing is written.
    const beforeRefusal = (await inspect()).revision;
    expectedRefusal = true;
    await composeForm('clip_place').locator('[name=track]').selectOption(track);
    await submit('clip_place');
    await waitNotice('append a Section');
    expectedRefusal = false;
    const refusal = await notice();
    check('the refusal names the end of the arrangement', refusal.includes('would end at beat 8') && refusal.includes('beat 4'), refusal);
    check('the refusal has no validation framing', !/validation error|pydantic|input_value/.test(refusal), refusal);
    check('nothing was written by the refusal', (await inspect()).revision === beforeRefusal);
    await shot('refusal');

    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.click('details.section-append summary');
    await composeForm('section_append').locator('[name=name]').fill('Verse');
    await composeForm('section_append').locator('[name=duration]').fill('8');
    await submit('section_append');
    await page.waitForFunction(() => Number(document.querySelector('#arrangement-ruler')?.dataset.beats) === 12);
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    await composeForm('clip_place').waitFor();
    await composeForm('clip_place').locator('[name=track]').selectOption(track);
    const beforePlacement = (await inspect()).revision;
    await submit('clip_place');
    await changed(beforePlacement);
    const placed = (await inspect()).project.clips;
    check('the Pattern is placed after the Section was appended', placed.length === 1 && placed[0].track === track);
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.waitForSelector('.music-block[data-command=clip]');
    await noHorizontalOverflow('Arrangement');

    // ---- Performance and Musical Time through Core; the inspector says when the header tempo is only the start.
    await act('tempo_point_set', {beat: 8, bpm: 120});
    const performance = (await act('performance_create', {name: 'Gentle'})).changed.id;
    await act('directive_add', {performance_id: performance, directive: {target: {kind: 'clip', clip: placed[0].id},
      parameter: 'dynamics.level', value: {mark: 'pp'}, provenance: {source: 'agent', agent: 'verify-workflow'}}});
    await act('performance_select', {performance_id: performance});
    await page.reload();
    await page.waitForSelector('.context-revision');
    await page.locator('.inspector, #inspector').first().waitFor();
    const projectInspector = await page.locator('#inspector').innerText();
    check('the inspector names the Tempo Map', /at the start · 2 tempo points/.test(projectInspector), projectInspector.slice(0, 200));

    // ---- Render the selection from the project controls; the button then says it would render again.
    await page.click('#render-control [data-action=render-project]');
    await page.waitForSelector('#render-control .badge.good', {timeout: 180000});
    check('the project controls report a current render', (await page.locator('#render-control .badge.good').innerText()).includes('Current render'));
    check('the project controls offer to render again', (await page.locator('#render-control [data-action=render-project]').innerText()).trim() === 'Render again');
    const neutral = await call('render', {project_id: project, wait: true, performance: 'neutral'});
    check('the neutral alternative renders', neutral.state === 'passed', JSON.stringify(neutral).slice(0, 300));
    check('the job reports its phases and drawn charts (0.14.1)', neutral.charts === 'available' && neutral.timings?.render > 0,
      JSON.stringify({charts: neutral.charts, timings: neutral.timings}));
    await shot('arrangement-rendered');

    // ---- Review: the current candidate and the outdated alternative, with measurements.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');
    await page.waitForSelector('#inspector .review-candidates li');
    const rows = await page.locator('#inspector .review-candidates > li').allInnerTexts();
    const gentle = rows.find(row => row.includes('Gentle')), neutralRow = rows.find(row => row.includes('Neutral'));
    check('Review lists the selection and the alternative', rows.length === 2 && gentle && neutralRow, rows.map(row => row.split('\n')[0]).join(' / '));
    check('the selection is current and the alternative is named as such', !gentle.includes('Current alternative')
      && neutralRow.includes('Current alternative') && neutralRow.includes('another Performance is selected'), neutralRow);
    check('Review offers to render again', (await page.locator('#render-control [data-action=render-project]').innerText()).trim() === 'Render again');
    check('the candidate is pending artistic acceptance', (await page.locator('#inspector .review-render-state').innerText()).includes('Pending artistic acceptance'));
    await noHorizontalOverflow('Review');
    await shot('review');

    // ---- Mixer: the stem monitor offers the current render, not an older one.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Mixer');
    await page.waitForSelector('#monitor-prepare select[name=run]');
    const offered = await page.locator('#monitor-prepare select[name=run] option:checked').innerText();
    check('the stem monitor offers the current render', offered.includes('current'), offered);
    await noHorizontalOverflow('Mixer');
    await shot('mixer');

    // ---- Lab and back: Studio returns to the same view of the same project.
    await page.click('#nav [data-value=Lab]');
    await page.waitForSelector('[data-action=nav][data-value=Construct]');
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#monitor-prepare');
    const back = await page.evaluate(() => location.hash);
    check('Studio returns to the same project with its Mixer open', back.includes(`project=${project}`) && await page.locator('#mixer-dock #monitor-prepare').count() === 1, back);

    // ---- Masters stays empty: a candidate is not an accepted Master.
    await page.click('#nav [data-value=Masters]');
    await page.waitForTimeout(800);
    check('no Master was accepted', !(await page.locator('#view').innerText()).includes(project));
    // ---- An identical request again: analysis, delivery and charts are reused, and the report shows the charts.
    const again = await call('render', {project_id: project, wait: true});
    check('an identical render reuses its evidence and charts', again.state === 'passed' && again.charts === 'available', JSON.stringify(again).slice(0, 300));
    const report = await page.evaluate(async ([p, run]) => (await fetch('/review?' + new URLSearchParams({project: p, archive: run}))).text(), [project, again.id]);
    check('its report shows the charts of the analyzed audio', /overview\.png/.test(report) && !/being drawn/.test(report), report.slice(0, 200));
    check('no browser errors', errors.length === 0, errors.join(' | '));
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, passed: results.length, results}, null, 1));
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  console.error(JSON.stringify(results, null, 1));
  process.exitCode = 1;
});
