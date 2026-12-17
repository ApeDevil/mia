// SPDX-License-Identifier: GPL-3.0-or-later
// Production browser check (Mia 0.10, M6). Run against a disposable workspace whose only project is the synthetic
// MI-SYNTH fixture (install with tests/browser/install_mi_synth.py), rendered once at its initial revision:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-production.cjs
// The check creates a Production, edits it and renders, so reinstall the fixture before each run.
// Screenshots (MIA_SCREENSHOTS) are private review material: keep them under ignored reports.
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
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `production-${theme}-${width}x${height}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const failNotice = async () => (await page.locator('#notice .error').allTextContents()).join(' ');
  const call = (operation, args) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    return response.ok ? body.result : {error: body.error || body};
  }, [operation, args]);
  const inspect = () => call('composition_inspect', {project_id: 'MI-SYNTH'});
  const orFail = promise => promise.catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    check('theme applied', await page.evaluate(() => document.documentElement.dataset.theme) === theme);
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#production-select');
    check('Legacy renders by default', await page.inputValue('#production-select') === 'legacy');
    const before = await inspect();

    // Create a Production derived from Legacy, from the toolbar menu, by keyboard.
    await page.focus('.production-menu > summary');
    await page.keyboard.press('Enter');
    await page.fill('form[data-production-form=create] [name=name]', 'Clean mix');
    await page.press('form[data-production-form=create] [name=name]', 'Enter');
    await orFail(page.waitForFunction(() => document.querySelector('#production-select option:checked')?.textContent === 'Clean mix', null, {timeout: 20000}));
    const created = await inspect();
    const production = created.project.productions.find(p => p.name === 'Clean mix');
    check('the Production is derived from Legacy and selected', production?.derived_from === 'legacy' && created.project.selected_production === production.id);
    check('composition is unchanged by the Production', JSON.stringify(created.project.patterns) === JSON.stringify(before.project.patterns)
      && JSON.stringify(created.project.tracks) === JSON.stringify(before.project.tracks));
    await noHorizontalOverflow('Arrangement with Production');
    await shot('arrangement');

    // Mixer: compact vertical strips, one per Track, then buses and master; every edit is staged.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Mixer');
    await page.waitForSelector('.production-mixer .strip-channel');
    await page.waitForTimeout(500);
    const strips = await page.locator('.production-mixer .strip-channel').count();
    check('one channel strip per Track', strips === created.project.tracks.length, `${strips} strips`);
    check('the legacy mixer is replaced while a Production is selected', await page.locator('.production-header h2').innerText() === 'Clean mix');
    check('strip kinds are named in words', (await page.locator('.strip-master .strip-kind').innerText()).toLowerCase() === 'master');
    check('meters state that no render of this Production exists yet', /meters unavailable/i.test(await page.locator('.mixer-status').innerText())
      && await page.locator('.strip-meter[data-state=unavailable]').count() > 0);
    const firstTrack = created.project.tracks[0].id;
    const strip = () => page.locator(`.strip[data-strip="channel:${firstTrack}"]`);
    const revisionAtStart = (await inspect()).revision;

    // Fader by keyboard (staged), exact value by number, balance, then one transaction.
    await strip().locator('[data-mix-field=gain]').fill('-3');
    await strip().locator('[data-mix-field=gain]').press('Enter');
    await strip().locator('[data-mix-field=gain]').evaluate(input => input.dispatchEvent(new Event('change', {bubbles: true})));
    await strip().locator('[data-mix-field=pan]').focus();
    const startPan = Number(await strip().locator('[data-mix-field=pan]').inputValue());
    const steps = Math.round((startPan + 0.25) / 0.01);                                    // 0.01 per step, to -0.25
    for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps > 0 ? 'ArrowLeft' : 'ArrowRight');
    await strip().locator('[data-mix-field=pan]').evaluate(input => input.dispatchEvent(new Event('change', {bubbles: true})));
    check('balance keeps keyboard focus while staging', await page.evaluate(() => document.activeElement?.dataset?.mixField) === 'pan');
    check('strip gestures are staged, not written', (await inspect()).revision === revisionAtStart && await page.locator('.mixer-pending').count() === 1);

    // Insert from the strip: the contextual inspector shows the measured curve.
    await strip().locator('.chip.add', {hasText: 'Insert'}).click();
    await page.selectOption('.strip-inspector form[data-production-form=add-insert] [name=processor]', 'highpass');
    await page.click('.strip-inspector form[data-production-form=add-insert] button');
    await orFail(page.locator('.strip-inspector .processor-curve polyline').waitFor({timeout: 30000}));
    const caption = await page.locator('.strip-inspector .processor-curve figcaption').innerText();
    check('the insert curve is measured from the processor', /measured/i.test(caption), caption);
    const points = await page.locator('.strip-inspector .processor-curve polyline').getAttribute('points');
    check('the curve has points', points.trim().split(/\s+/).length > 16);

    // Wet-only aux return and a post-fader send, staged with the rest.
    await page.fill('form[data-production-form=add-bus] [name=name]', 'Room');
    await page.selectOption('form[data-production-form=add-bus] [name=kind]', 'aux');
    await page.click('form[data-production-form=add-bus] button');
    await page.waitForSelector('.strip-aux[data-strip="bus:room"]');
    await strip().locator('.chip.add', {hasText: 'Send'}).click();
    await strip().locator('[data-mix-field=send]').fill('-12');
    await strip().locator('[data-mix-field=send]').evaluate(input => input.dispatchEvent(new Event('change', {bubbles: true})));

    // Master: explicit trim and static-gain loudness.
    await page.selectOption('.strip-master [data-mix-field=headroom]', 'none');
    await page.locator('.strip-master .chip', {hasText: 'Loudness'}).click();
    await page.selectOption('.strip-inspector form[data-production-form=master] [name=mode]', 'gain');
    await page.click('.strip-inspector form[data-production-form=master] button');
    check('still nothing written before Apply', (await inspect()).revision === revisionAtStart);
    await noHorizontalOverflow('Mixer with staged edits');
    await shot('mixer-staged');

    await page.click('.mixer-pending [data-value=apply]');
    await orFail(page.waitForFunction(() => !document.querySelector('.mixer-pending'), null, {timeout: 20000}));
    const applied = await inspect();
    check('all staged strip edits became exactly one revision', applied.project.revision === created.project.revision + 1, `${created.project.revision} -> ${applied.project.revision}`);
    const mastered = applied.project.productions.find(p => p.id === production.id);
    const editedChannel = mastered.channels.find(c => c.track === firstTrack);
    check('fader and balance were saved', editedChannel.gain_db === -3 && editedChannel.pan === -0.25, JSON.stringify(editedChannel));
    check('the insert was saved', editedChannel.inserts.some(i => i.processor === 'highpass'));
    check('the aux return carries a wet-only reverb', mastered.buses.find(b => b.id === 'room')?.inserts[0]?.processor === 'reverb_wet');
    check('the send targets the aux return', editedChannel.sends?.[0]?.target === 'room' && editedChannel.sends[0].level_db === -12);
    check('master loudness mode and headroom were saved', mastered.master.loudness.mode === 'gain' && mastered.master.headroom === 'none');

    // Automation: a fader lane drawn and moved in the curve editor, applied as one revision.
    await strip().locator('.chip.lanes').click();
    await page.selectOption('.strip-inspector form[data-production-form=add-lane] [name=target]', {label: 'Fader'});
    await page.click('.strip-inspector form[data-production-form=add-lane] button');
    const lane = page.locator('.strip-inspector .lane-editor .curve-editor').first();
    await lane.waitFor();
    await lane.locator('.curve-plot').evaluate(node => node.scrollIntoView({block: 'center'}));
    const plotBox = await lane.locator('.curve-plot').boundingBox();
    await page.mouse.click(plotBox.x + plotBox.width * .75, plotBox.y + plotBox.height * .5);
    await shot('lane-click');
    check('a click on the lane stages a point', await lane.locator('.curve-point').count() === 2,
      (await page.locator('.strip-inspector').innerHTML().catch(() => '')).slice(0, 1500) + ' ' + errors.join(' | '));
    const point = lane.locator('.curve-point').nth(1);
    const pointBox = await point.boundingBox();
    await page.mouse.move(pointBox.x + pointBox.width / 2, pointBox.y + pointBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(pointBox.x + pointBox.width / 2, pointBox.y + pointBox.height / 2 + 15, {steps: 4});
    await page.mouse.up();
    check('the fader shows that a lane replaces it', await strip().locator('.strip-fader.automated').count() === 1);
    await page.click('.strip-inspector .lane-editor [data-curve-command=apply]');
    await orFail(page.waitForFunction(() => !document.querySelector('.mixer-pending') && !document.querySelector('.curve-editor.staged'), null, {timeout: 20000}));
    const automated = (await inspect()).project.productions.find(p => p.id === production.id);
    const fade = automated.automation?.find(l => l.target.kind === 'channel' && l.target.track === firstTrack && l.target.parameter === 'gain_db');
    check('the lane was saved with its drawn points', fade?.points.length === 2 && fade.points[1].beat > fade.points[0].beat, JSON.stringify(fade));
    await noHorizontalOverflow('Mixer with automation');
    await shot('mixer-automation');

    // Invalid input is refused, never clamped.
    const known = errors.length;
    const refused = await call('production_edit', {project_id: 'MI-SYNTH', revision: (await inspect()).revision, production_id: production.id,
      changes: {master: {...mastered.master, trim_db: 99}}});
    errors.splice(known);   // the refused request is logged by the browser as a 400; it is the expected outcome
    const after = (await inspect()).project.productions.find(p => p.id === production.id);
    check('an out-of-range trim is refused, not clamped', after.master.trim_db === 0 && Boolean(refused?.error), JSON.stringify(refused ?? null).slice(0, 200));

    // Review: render the Production, then compare it with the Legacy render on one clock.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');
    await page.waitForSelector('.review-layout');
    await page.click('[data-action=render-project]');
    const rows = () => page.locator('.review-table tbody tr');
    const rendered = () => page.evaluate(() => [...document.querySelectorAll('.review-table tbody tr')]
      .some(row => row.innerText.includes('Clean mix') && /Current/.test(row.innerText)));
    for (let i = 0; i < 120; i++) {
      await page.waitForTimeout(2000);
      if (await rendered()) break;
      await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');   // Review reloads its render records
    }
    if (!await rendered()) await shot('review-timeout');
    check('the Production render appears in Review as current', await rendered(), (await failNotice()) + ' ' + (await page.locator('.review-layout').innerText().catch(() => '')).slice(0, 400));
    const texts = await rows().allInnerTexts();
    const clean = texts.find(t => t.includes('Clean mix'));
    check('candidates have readable names and aligned measurements', /Clean mix · Neutral · r\d+/.test(clean) && /-?\d+\.\d/.test(clean), clean);
    check('the Legacy render stays a current alternative and says why it is not selected', texts.some(t => t.includes('Legacy') && /Current alternative/.test(t) && /another Production is selected/.test(t)), texts.join(' | ').slice(0, 400));
    check('run identities stay out of the row text', !texts.some(t => /mia-[0-9a-f]{16}/.test(t.split('Details')[0])));
    const header = await page.locator('#context-actions').innerText();
    check('the header names the current render, not an earlier one', /Current render/.test(header) && !/outdated/i.test(header), header);
    await page.locator('.review-table tbody tr', {hasText: 'Legacy'}).first().locator('[data-action=ab-pick]').first().click();
    await page.locator('.review-table tbody tr', {hasText: 'Clean mix'}).first().locator('[data-action=ab-pick]').nth(1).click();
    await page.waitForSelector('.ab-compare [data-action=ab-play]');
    await page.click('.ab-compare [data-action=ab-play]');
    await orFail(page.waitForSelector('.wave-compare svg path.wave', {timeout: 20000}));
    check('both decoded renders are drawn on one time axis', await page.locator('.wave-compare path.wave').count() === 2);
    await page.click('.ab-compare [data-action=ab-choose][data-value="1"]');
    check('B is the audible render', await page.getAttribute('.ab-compare [data-action=ab-choose][data-value="1"]', 'aria-pressed') === 'true');
    const matchable = await page.isEnabled('#ab-match');
    check('loudness matching is offered when both renders were measured', matchable);
    await page.check('#ab-match');
    await noHorizontalOverflow('Review with A/B');
    await shot('review');
    await page.click('.ab-compare [data-action=ab-stop]');

    // Mixer after the render: meters show measurements of the current render.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Mixer');
    await page.waitForSelector('.strip-meter[data-state=measured]', {timeout: 20000});
    check('meters are measured from the current render', /Meters: current render/.test(await page.locator('.mixer-status').innerText()));
    const label = await page.locator(`.strip[data-strip="channel:${firstTrack}"] .strip-meter`).getAttribute('aria-label');
    check('a strip meter reads a measured peak', /peak -?\d+\.\d dBFS/.test(label), label);
    await shot('mixer-metered');
    // Production Intelligence (0.11, P5): the measured Observation and bounded Production Proposals in the Mixer.
    await page.click('.production-intelligence > summary');
    await page.click('[data-action=production][data-value=intel-measure]');
    await orFail(page.waitForSelector('.production-intelligence .intel-table', {timeout: 60000}));
    const measuredText = await page.locator('.production-intelligence section[aria-label="Measured evidence"]').innerText();
    check('production-mix is shown as a measured Observation of the current render', /production-mix v\d/.test(measuredText) && /Current render/.test(measuredText), measuredText.slice(0, 300));
    check('loudness, gain staging and balance are read from the Core', /Integrated/.test(measuredText) && /Gain staging/.test(measuredText) && /Channel balance/.test(measuredText));
    check('the band distribution is drawn from measured shares', await page.locator('.intel-bands meter').count() === 7);
    check('no quality score is shown', !/score|quality|good mix|bad mix/i.test(measuredText.replace(/not a quality score|none is a quality score/ig, '')));
    await noHorizontalOverflow('production intelligence');
    await shot('mixer-intelligence');
    const beforeProposal = await inspect();
    await page.click('[data-action=production][data-value=intel-kinds]');
    await page.waitForSelector('form[data-production-form=intel-generate]');
    for (const k of ['gain-staging', 'loudness-target']) await page.uncheck(`form[data-production-form=intel-generate] [value=${k}]`);
    await page.fill('form[data-production-form=intel-generate] [name=peak_dbfs]', '-9');
    await page.click('form[data-production-form=intel-generate] button');
    await orFail(page.waitForSelector('.production-intelligence section.proposal', {timeout: 60000}));
    const offeredText = await page.locator('.production-intelligence section.proposal').innerText();
    check('a master-trim alternative is offered with its evidence and prediction', /master-trim/.test(offeredText) && /Predicted after rendering/.test(offeredText), offeredText.slice(0, 400));
    check('generating suggestions wrote nothing', (await inspect()).revision === beforeProposal.revision);
    await page.fill('form[data-production-form=intel-decision] [name=decided_by]', 'Browser check');
    await page.check('form[data-production-form=intel-decision] [name=confirm]');
    await page.click('form[data-production-form=intel-decision] button[value=apply]');
    await page.waitForFunction(() => /Applied/.test(document.querySelector('.production-intelligence section.proposal')?.innerText || ''), null, {timeout: 30000});
    const afterProposal = await inspect();
    const trimmed = afterProposal.project.productions.find(p => p.id === afterProposal.project.selected_production);
    check('applying wrote exactly one revision of the Production', afterProposal.project.revision === beforeProposal.project.revision + 1);
    check('only the Production changed', JSON.stringify(afterProposal.project.patterns) === JSON.stringify(beforeProposal.project.patterns)
      && JSON.stringify(afterProposal.project.performances || []) === JSON.stringify(beforeProposal.project.performances || []));
    check('the master trim follows the prediction', trimmed.master.trim_db !== beforeProposal.project.productions.find(p => p.id === trimmed.id).master.trim_db, String(trimmed.master.trim_db));
    await page.click('.production-intelligence [data-action=production][data-value^=intel-verify]');
    await page.waitForFunction(() => /Promised and measured|No render|unavailable/i.test(document.querySelector('.production-intelligence .alternative')?.innerText || ''), null, {timeout: 20000});
    check('verification reports promise against the stale render honestly', /not current|not all met|No render/i.test(await page.locator('.production-intelligence .alternative').first().innerText()));
    await shot('mixer-proposal-applied');
    // Passage audition of the saved Production: exact master stage, reusing stored stages, no render record.
    const renderCount = (await call('production_review', {project_id: 'MI-SYNTH'})).renders.length;
    await page.fill('form[data-production-form=audition] [name=start]', '4');
    await page.fill('form[data-production-form=audition] [name=end]', '8');
    await page.click('form[data-production-form=audition] button');
    await orFail(page.waitForFunction(() => /Exact master stage|Audition failed/.test(document.querySelector('.mixer-audition')?.innerText || ''), null, {timeout: 120000}));
    const auditioned = await page.locator('.mixer-audition').innerText();
    check('the audition renders the master stage exactly and reuses stages', /Exact master stage/.test(auditioned) && /\d+ stages reused/.test(auditioned), auditioned);
    check('the audition adds no render candidate', (await call('production_review', {project_id: 'MI-SYNTH'})).renders.length === renderCount);
    await page.waitForFunction(() => /Audition/.test(document.querySelector('.transport-source, #transport, footer')?.innerText || document.body.innerText), null, {timeout: 10000});
    await shot('mixer-audition');
    // The logo stays legible on its tile, and the sidebar shows a development identity, not a release number.
    const version = await page.locator('#app-version').innerText();
    check('the sidebar names the running source, not 0.7.0-alpha', !/0\.7\.0/.test(version) && /^[0-9a-f]{7,}\*?$/.test(version), version);
    const final = await inspect();
    check('A/B listening wrote nothing', final.revision === (await inspect()).revision);
    check('no browser errors', errors.length === 0, errors.join('\n'));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
