// SPDX-License-Identifier: GPL-3.0-or-later
// Performance browser check. Run against a disposable workspace whose only project is the synthetic MI-SYNTH
// fixture (install with tests/browser/install_mi_synth.py), rendered once at its initial revision:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-performance.cjs
// The check creates Performances and directives, so reinstall the fixture before each run.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `perf-${theme}-${width}x${height}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const failNotice = async () => (await page.locator('#notice .error').allTextContents()).join(' ');
  const revision = () => page.evaluate(async () => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation: 'composition_inspect', arguments: {project_id: 'MI-SYNTH'}})});
    return (await response.json()).result;
  });
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    check('theme applied', await page.evaluate(() => document.documentElement.dataset.theme) === theme);
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#performance-select');
    check('neutral is selected by default', await page.inputValue('#performance-select') === 'neutral');

    // Inspector before any Performance: neutral is explained, no authoring offered.
    await page.click('.music-block[data-command=clip][data-value=c-motif-2]');
    await page.waitForSelector('.performance-panel');
    check('neutral explains itself', (await page.locator('.performance-panel').innerText()).includes('exactly as written'));

    // Keyboard: open the Performance menu, create a Performance.
    await page.focus('.performance-menu > summary');
    await page.keyboard.press('Enter');
    await page.fill('form[data-performance-form=performance_create] [name=name]', 'Bright');
    await page.press('form[data-performance-form=performance_create] [name=name]', 'Enter');
    await page.waitForFunction(() => document.querySelector('#performance-select option:checked')?.textContent === 'Bright', null, {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    check('a new Performance is created and selected', true);
    await shot('created');

    // Contextual authoring on the second placement of the motif only.
    await page.click('.music-block[data-command=clip][data-value=c-motif-2]');
    await page.waitForSelector('.performance-author');
    await page.click('.performance-author > summary');
    await page.selectOption('form[data-parameter="dynamics.level"] [name=mark]', 'ff');
    await page.click('form[data-parameter="dynamics.level"] button');
    await page.waitForSelector('.directive-row .badge.good', {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const panel = await page.locator('.performance-panel').innerText();
    check('directive is listed with its realization', panel.includes('Dynamics') && panel.includes('ff') && panel.includes('applied'), panel);
    check('the clip is marked as shaped by the Performance', await page.locator('.music-block[data-value=c-motif-2] .performance-mark').count() === 1);
    check('the other placement is not marked', await page.locator('.music-block[data-value=c-motif-1] .performance-mark').count() === 0);
    const state = await revision();
    check('no Pattern revision was created', state.project.patterns.every(p => p.revision === 1));
    await noHorizontalOverflow('Arrangement with Performance');
    await shot('directive');

    // Articulation on an Instrument without keyswitches is reported as an approximation.
    await page.click('.performance-author > summary').catch(() => {});
    if (!(await page.locator('.performance-author').evaluate(node => node.open))) await page.click('.performance-author > summary');
    await page.selectOption('form[data-parameter=articulation] [name=name]', 'staccato');
    await page.click('form[data-parameter=articulation] button');
    await page.waitForSelector('.directive-row .badge.warning', {timeout: 20000});
    check('articulation without keyswitch is approximated', (await page.locator('.performance-panel').innerText()).includes('approximated'));

    // Performed comparison for one placement of one Event: open the detail editor beside the arrangement.
    await page.click('.music-block[data-command=clip][data-value=c-motif-2]');
    await page.click('[data-action=open-detail]');
    await page.waitForSelector('.piano-event');
    await page.locator('.piano-event').first().click();
    await page.waitForSelector('.performed-compare', {timeout: 20000});
    const table = await page.locator('.performed-compare').innerText();
    check('performed comparison shows authored and performed velocity', table.includes('Authored') && table.includes('112'), table);
    check('event scope offers this placement or every placement', (await page.locator('form[data-parameter=articulation] [name=scope] option').allTextContents()).join('|') === 'This placement|Every placement');
    await shot('compare');

    // A level curve over a Section, entered in the inspector.
    await page.click('.section-marker[data-value="1"]');
    await page.waitForSelector('.performance-author');
    if (!(await page.locator('.performance-author').evaluate(node => node.open))) await page.click('.performance-author > summary');
    await page.fill('form[data-parameter="dynamics.curve"] [name=from]', '-3');
    await page.fill('form[data-parameter="dynamics.curve"] [name=to]', '-12');
    await page.click('form[data-parameter="dynamics.curve"] button');
    await page.waitForFunction(() => (document.querySelector('.performance-panel')?.innerText || '').includes('Level curve') && !document.querySelector('.performance-panel').innerText.includes('checking'), null, {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const curve = await page.locator('.performance-panel').innerText();
    check('a level curve is authored on a Section and reported applied', curve.includes('-12 dB @16') && curve.includes('applied'), curve);
    await shot('curve');

    // Curve editing in the shared graphical editor: staged gestures, keyboard operation, cancel and one revision on Apply.
    const editor = '.directive-row:has-text("Level curve") .curve-editor';
    const revisionBefore = (await revision()).revision;
    const plot = page.locator(`${editor} .curve-plot`);
    await plot.evaluate(node => node.scrollIntoView({block: 'center'}));
    const box = await plot.boundingBox();
    await page.mouse.click(box.x + box.width * .5, box.y + box.height * .5);             // click adds a staged point
    check('a click stages a new point', await page.locator(`${editor} .curve-point`).count() === 3);
    check('staged points are not written', (await revision()).revision === revisionBefore);
    await page.keyboard.press('Escape');                                                 // cancel restores the committed curve
    check('Escape cancels the staged change', await page.locator(`${editor} .curve-point`).count() === 2 && !(await page.locator(editor).getAttribute('class')).includes('staged'));
    await page.locator(`${editor} .curve-point`).nth(1).focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');                   // 0.5 dB per step: -12 -> -9
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Control+z');                                              // staged undo of the last gesture
    check('the selected point shows its staged value', await page.inputValue(`${editor} [data-curve-field=value]`) === '-9');
    await page.click(`${editor} [data-curve-command=apply]`);
    await page.waitForFunction(() => [...document.querySelectorAll('.directive-row')].some(row => row.innerText.includes('-9 dB @16')), null, {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const curveApplied = await revision();
    check('curve points are edited as one revision', curveApplied.revision !== revisionBefore);
    await shot('curve-editor');

    // Expression lanes under each Track: velocity, timing shifts, articulation glyphs and the level curve.
    await page.click('[data-action=performance][data-value=lanes]');
    await page.waitForSelector('.expression-row svg', {timeout: 20000});
    check('expression lanes show beside Tracks', await page.locator('.expression-row').count() >= 4);
    check('articulation is indicated in the lane', await page.locator('.expression-lane .lane-glyph').count() >= 1);
    check('the level curve is drawn', await page.locator('.expression-lane .lane-curve.dyn').count() >= 1);
    await noHorizontalOverflow('Expression lanes');
    await shot('lanes');

    // Duplicate, then select Neutral again: the score is unchanged and the menu offers the copy.
    await page.click('.performance-menu > summary');
    await page.click('form[data-performance-form=performance_duplicate] button');
    await page.waitForFunction(() => document.querySelector('#performance-select option:checked')?.textContent === 'Bright copy', null, {timeout: 20000});
    check('duplicate creates and selects a copy', true);
    await page.selectOption('#performance-select', 'neutral');
    await page.waitForFunction(async () => {
      const {token} = await fetch('/api/session').then(r => r.json());
      const r = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
        body: JSON.stringify({operation: 'composition_inspect', arguments: {project_id: 'MI-SYNTH'}})}).then(r => r.json());
      return r.result.project.selected_performance == null && !document.querySelector('.performance-mark');
    }, null, {timeout: 20000});
    check('neutral can be selected again and the arrangement shows no Performance marks', true);
    const after = await revision();
    check('two Performances exist', after.project.performances.length === 2);

    // Section Append in the toolbar popover.
    await page.click('.section-append > summary');
    await page.fill('form[data-compose-form=section_append] [name=name]', 'Coda');
    await page.fill('form[data-compose-form=section_append] [name=duration]', '8');
    await page.click('form[data-compose-form=section_append] button');
    await page.waitForSelector('.section-marker:has-text("Coda")', {timeout: 20000});
    check('Section Append extends the arrangement', (await revision()).project.beats === 40);
    await noHorizontalOverflow('After Section Append');
    await shot('section-append');

    // Sung phrase: add a DiffSinger voice and phrase through the Core API, then shape breath in the inspector.
    await page.evaluate(async () => {
      const {token} = await fetch('/api/session').then(r => r.json());
      const call = async (operation, args) => {
        const state = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
          body: JSON.stringify({operation: 'composition_inspect', arguments: {project_id: 'MI-SYNTH'}})}).then(r => r.json());
        const result = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
          body: JSON.stringify({operation, arguments: {project_id: 'MI-SYNTH', revision: state.result.revision, ...args}})}).then(r => r.json());
        if (result.error) throw new Error(result.error);
        return result.result;
      };
      const voice = (await call('voice_add', {name: 'Singer', renderer: 'diffsinger', profile: 'chiaki-v1-6'})).changed.id;
      await call('vocal_track_add', {name: 'Voice', voice, phrases: [{id: 'ph-v', start: 32, duration: 4, language: 'de', delivery: 'sung',
        text: 'Weg geh', melody: {syllables: [{id: 's1', text: 'Weg', ipa: ['v', 'eː', 'k']}, {id: 's2', text: 'geh', ipa: ['ɡ', 'eː']}],
          notes: [{id: 'v1', syllable: 's1', beat: 0, duration: 1, pitch: 62}, {id: 'v2', syllable: 's2', beat: 1, duration: 1, pitch: 65}]}}]});
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#performance-select');
    await page.selectOption('#performance-select', {label: 'Bright'});
    await page.waitForFunction(() => document.querySelector('#performance-select option:checked')?.textContent === 'Bright', null, {timeout: 20000});
    await page.click('.music-block[data-command=phrase][data-value=ph-v]');
    await page.waitForSelector('.performance-author');
    await page.click('.performance-author > summary');
    await page.fill('form[data-parameter="vocal.breathiness"] [name=amount]', '40');
    await page.click('form[data-parameter="vocal.breathiness"] button');
    await page.waitForFunction(() => [...document.querySelectorAll('.directive-row')].some(row =>
      row.innerText.includes('Breath') && !row.innerText.includes('checking')), null, {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const sungPanel = await page.locator('.performance-panel').innerText();
    check('breath on a sung phrase is reported applied', sungPanel.includes('+40 @0') && sungPanel.includes('applied'), sungPanel);
    await noHorizontalOverflow('Sung phrase inspector');
    await shot('sung-phrase');

    // Performance Proposal on the sung phrase: inert alternatives, then an explicit browser decision.
    const before = (await revision()).revision;
    await page.click('form[data-performance-form=proposal_generate] button');
    await page.waitForSelector('.performance-proposal', {timeout: 20000}).catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const proposal = await page.locator('.performance-proposal').innerText();
    check('a Performance Proposal lists violet, inert alternatives', proposal.includes('Proposal · not applied') && proposal.includes('breathy'), proposal);
    check('generating a Proposal does not change the score', (await revision()).revision === before);
    await noHorizontalOverflow('Performance Proposal');
    await shot('proposal');
    await page.selectOption('form[data-performance-form=proposal_decide] [name=alternative]', {label: 'vibrato'});
    await page.fill('form[data-performance-form=proposal_decide] [name=decided_by]', 'Browser check');
    await page.check('form[data-performance-form=proposal_decide] [name=confirm]');
    await page.click('form[data-performance-form=proposal_decide] button[value=apply]');
    await page.waitForFunction(() => [...document.querySelectorAll('.directive-row')].some(row => row.innerText.includes('Vibrato') && row.innerText.includes('from a Proposal')), null, {timeout: 20000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const applied = await revision();
    check('applying adds a Proposal-cited directive and no Pattern revision', applied.project.patterns.every(p => p.revision === 1)
      && applied.project.performances.some(p => p.directives.some(d => d.provenance.source === 'proposal')));
    await shot('proposal-applied');
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
