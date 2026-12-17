// SPDX-License-Identifier: GPL-3.0-or-later
// Musical Intelligence browser check. Run against a disposable workspace whose only project is the
// synthetic MI-SYNTH fixture (install with tests/browser/install_mi_synth.py), rendered once at its initial revision:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 node verify-understanding.cjs
// The check applies one alternative, so reinstall the fixture before each run.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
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
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `${width}x${height}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const failNotice = async () => (await page.locator('#notice .error').allTextContents()).join(' ');
  const open = async key => {
    const details = page.locator(`details[data-disclosure="${key}"]`).first();
    if (!(await details.evaluate(node => node.open))) await details.locator('summary').click();
  };
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('.music-block[data-command=clip][data-value=c-motif-1]');
    check('arrangement overlay is off by default', await page.locator('.overlay-row').count() === 0);

    // Review first: the render belongs to this exact revision.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');
    await page.click('[data-action=understanding][data-value=realization]');
    await page.waitForSelector('.realization-panel table, .realization-panel .badge.warning', {timeout: 120000});
    const realization = await page.locator('.realization-panel').innerText();
    check('realization measured on the bound render', realization.includes('Measured') && realization.includes('Result'), realization.slice(0, 300));
    check('realization names score and render revisions', /Score [0-9a-f]{12} · render .* of [0-9a-f]{12}/.test(realization));
    await noHorizontalOverflow('Review');
    await shot('review-realization');

    // Studio inspector: contextual Understanding for a Clip.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.click('.music-block[data-command=clip][data-value=c-motif-1]');
    await open('understanding');
    await page.click('#understanding-body [data-action=understanding][data-value=analyse]');
    await page.waitForSelector('#understanding-body .observation[data-method=key-candidates]');
    const understanding = await page.locator('#understanding-body').innerText();
    // Keep the key interpretation as evidence; the Observation is retained, not recomputed.
    await page.click('#understanding-body .observation[data-method=key-candidates] [data-value^="pin:"]');
    await page.waitForFunction(() => document.querySelector('#understanding-body .observation[data-method=key-candidates]')?.innerText.includes('Kept as evidence'));
    check('an Observation can be kept as evidence', true);
    check('inspector shows source revision', /Source: creative r\d+ · [0-9a-f]{12}/.test(understanding));
    check('inspector shows estimated key with category', understanding.includes('Estimated') && /key-candidates/.test(understanding), understanding.slice(0, 600));
    check('inspector shows currency', understanding.includes('Current revision'));
    check('scores are not presented as probabilities', understanding.includes('Not a probability'));
    await noHorizontalOverflow('Arrangement');
    await shot('inspector-understanding');

    // Editor: related material and alternatives for the selected Pattern.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    await page.waitForSelector('details[data-disclosure=related]');
    await open('related');
    await page.click('[data-action=understanding][data-value=related]');
    await page.waitForSelector('.related-list li');
    const related = await page.locator('details[data-disclosure=related]').innerText();
    check('related material finds the exact restatement', related.includes('exact'));
    check('related material finds the transposition', related.includes('transposed') && related.includes('+5 semitones'));
    check('related material labels the category', related.includes('Derived'));
    await shot('editor-related');
    await page.click('[data-action=understanding][data-value=overlay]');
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.waitForSelector('.overlay-row .overlay-mark');
    check('overlay shows related passages once enabled', await page.locator('.overlay-mark').count() >= 3);
    await shot('arrangement-overlay');
    await page.click('[data-action=understanding][data-value=overlay]');
    await page.waitForFunction(() => !document.querySelector('.overlay-row'));

    await page.click('.music-block[data-command=clip][data-value=c-motif-1]');
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Editor');
    await open('alternatives');
    await page.click('[data-action=understanding][data-value=alternatives]');
    await page.waitForSelector('form[data-understanding-form=proposal]');
    await page.check('form[data-understanding-form=proposal] [name=diatonic]');
    await page.fill('form[data-understanding-form=proposal] [name=semitones]', '1');
    await page.selectOption('form[data-understanding-form=proposal] [name=tonic]', '2');
    await page.selectOption('form[data-understanding-form=proposal] [name=scale]', 'natural-minor');
    await page.click('form[data-understanding-form=proposal] button');
    await page.waitForSelector('.proposal .alternative[data-alternative=alt-1]', {timeout: 60000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    const proposal = await page.locator('section.proposal').innerText();
    check('proposal shows the original', proposal.includes('Original'));
    check('proposal shows rationale and constraints', proposal.includes('Meets scale') || proposal.includes('Fails scale'));
    check('proposal states it is not an improvement', /not .*better|not ranked|no claim/i.test(proposal), proposal.slice(0, 400));
    check('proposal shows its source revision', /from r\d+ · [0-9a-f]{12}/.test(proposal));
    check('proposal shows an excluded chromatic alternative outside the scale', proposal.includes('Excluded'));
    await noHorizontalOverflow('Editor alternatives');

    // Preview through the detached subprocess path; the project is not touched.
    const before = await page.evaluate(() => fetch('/api/session').then(r => r.json()).then(() => document.querySelector('.understanding-source')?.textContent));
    // Previews are cached by the deterministic Proposal ID, so a repeated run may find them already rendered;
    // reuse is correct behaviour. Start a new preview where one is offered, otherwise use a rendered one.
    const offers = page.locator('.alternative:not(.original) [data-value^="preview:"]');
    let alternative;
    if (await offers.count()) {
      const offered = offers.first();
      alternative = (await offered.getAttribute('data-value')).split(':').at(-1);
      await offered.click();
    } else {
      alternative = await page.locator('.alternative:not(.original):has(audio)').first().getAttribute('data-alternative');
      check('an existing preview is reused', Boolean(alternative));
    }
    let rendered = false;
    for (let i = 0; i < 90 && !rendered; i++) {
      await page.waitForTimeout(1000);
      const refresh = page.locator(`.alternative[data-alternative="${alternative}"] [data-value^="inspect:"]`);
      if (await refresh.count()) await refresh.click();
      rendered = await page.locator(`.alternative[data-alternative="${alternative}"] audio`).count() > 0;
      const failed = await page.locator(`.alternative[data-alternative="${alternative}"] .badge.warning`).count();
      if (failed) throw new Error('Preview failed: ' + await page.locator(`.alternative[data-alternative="${alternative}"]`).innerText());
    }
    check('preview renders in a detached copy', rendered);
    const audio = await page.locator(`.alternative[data-alternative="${alternative}"] audio`).getAttribute('src');
    const status = await page.evaluate(url => fetch(url).then(r => [r.status, r.headers.get('content-type')]), audio);
    check('preview audio is served by the loopback adapter', status[0] === 200 && /audio/.test(status[1]), JSON.stringify(status));
    const after = await page.evaluate(() => document.querySelector('.understanding-source')?.textContent);
    check('preview leaves the project revision unchanged', before === after, `${before} / ${after}`);
    await shot('editor-alternatives');

    // Explicit decision: apply requires a named decider and confirmation.
    await page.selectOption('form[data-understanding-form=decision] [name=alternative]', alternative);
    await page.fill('form[data-understanding-form=decision] [name=decided_by]', 'Browser verification');
    await page.click('form[data-understanding-form=decision] button[value=apply]');
    check('apply without confirmation is refused', await page.locator('form[data-understanding-form=decision]').count() === 1
      && !(await page.locator('#notice').innerText()).includes('Applied'));
    await page.check('form[data-understanding-form=decision] [name=confirm]');
    await page.click('form[data-understanding-form=decision] button[value=apply]');
    await page.waitForFunction(() => document.querySelector('#notice')?.textContent.includes('Applied as one revision'), null, {timeout: 30000})
      .catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
    await page.click('.music-block[data-command=clip][data-value=c-motif-1]').catch(() => {});

    // The render now belongs to an earlier revision: realization reports unavailable, not a negative.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');
    await page.click('[data-action=understanding][data-value=realization]');
    await page.waitForFunction(() => document.querySelector('.realization-panel')?.innerText.includes('Unavailable'), null, {timeout: 60000});
    check('stale render is reported as unavailable', true);
    await shot('review-unavailable');

    // Back in the Arrangement, the earlier Understanding result is marked as computed from an earlier revision.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Arrangement');
    await page.click('.music-block[data-command=clip][data-value=c-motif-1]');
    await open('understanding');
    await page.waitForSelector('#understanding-body [data-value=currency]');
    await page.click('#understanding-body [data-value=currency]');
    await page.waitForFunction(() => /Current at|Stale: |Unresolved: /.test(document.querySelector('#understanding-body')?.innerText || ''));
    const currency = await page.locator('#understanding-body').innerText();
    check('a new revision that leaves the selection untouched keeps the result current', /Current at [0-9a-f]{12}/.test(currency), currency.slice(0, 300));
    await noHorizontalOverflow('Arrangement after apply');

    // Undo and redo are new validated revisions; the source line follows them.
    const applied = await page.locator('.understanding-source').first().textContent();
    const revisionOf = text => Number((/r(\d+)/.exec(text || '') || [])[1]);
    await page.locator('.arrangement-scroll').first().focus();
    await page.keyboard.press('Control+z');
    await page.waitForFunction(r => Number((/r(\d+)/.exec(document.querySelector('.understanding-source')?.textContent || '') || [])[1]) > r,
      revisionOf(applied), {timeout: 30000}).catch(() => {});
    const undone = await page.locator('.understanding-source').first().textContent().catch(() => '');
    check('undo records a new revision', revisionOf(undone) > revisionOf(applied), `${applied} / ${undone}`);
    await page.keyboard.press('Control+Shift+Z');
    await page.waitForFunction(r => Number((/r(\d+)/.exec(document.querySelector('.understanding-source')?.textContent || '') || [])[1]) > r,
      revisionOf(undone), {timeout: 30000}).catch(() => {});
    const redone = await page.locator('.understanding-source').first().textContent().catch(() => '');
    check('redo records a further revision', revisionOf(redone) > revisionOf(undone), `${undone} / ${redone}`);

    // Retained evidence: the pinned Observation stays as computed and states its currency explicitly.
    await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, 'Review');
    await page.click('.evidence-panel [data-action=understanding][data-value=evidence]');
    await page.waitForSelector('.evidence-panel table tr[data-observation]', {timeout: 30000});
    const evidence = await page.locator('.evidence-panel').innerText();
    check('retained evidence lists the kept key interpretation', evidence.includes('key-candidates') && evidence.includes('Estimated'), evidence.slice(0, 400));
    check('retained evidence names its source revision', /r\d+ · [0-9a-f]{12}/.test(evidence));
    check('retained evidence states currency explicitly', /Current|Historical evidence|Unverified|Unresolved/.test(evidence));
    await page.click('.preview-storage [data-action=understanding][data-value=storage]');
    await page.waitForFunction(() => /preview budget is in use/.test(document.querySelector('.preview-storage')?.innerText || ''), null, {timeout: 30000});
    const storage = await page.locator('.preview-storage').innerText();
    check('preview storage reports use against its budget', /MiB of the [\d.]+ MiB preview budget/.test(storage), storage.slice(0, 300));
    check('preview storage states that nothing is removed automatically', storage.includes('Nothing is removed automatically'));
    // Annotations: status distinguishes placement; attribution never turns an agent assertion into a human one.
    await page.evaluate(async () => {
      const {token} = await fetch('/api/session').then(r => r.json());
      const call = (operation, args) => fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
        body: JSON.stringify({operation, arguments: args})}).then(async r => { const d = await r.json(); if (!r.ok) throw Error(d.error); return d.result; });
      const project_id = 'MI-SYNTH';
      const revision = async () => (await call('composition_inspect', {project_id})).revision;
      await call('annotation_add', {project_id, revision: await revision(), annotation: {kind: 'comment', target: {type: 'section', section: 'mi-a'},
        value: {text: 'Opening statement'}, provenance: {source: 'agent', agent: 'Browser verification agent'}}});
      await call('annotation_add', {project_id, revision: await revision(), annotation: {kind: 'motif', target: {type: 'pattern', pattern: 'motif', pattern_revision: 1},
        value: {label: 'Original figure'}, provenance: {source: 'human'}}});
    });
    await page.click('.annotation-panel [data-action=understanding][data-value=annotations]');
    await page.waitForSelector('.annotation-panel tr[data-annotation]', {timeout: 30000});
    const annotations = await page.locator('.annotation-panel').innerText();
    check('agent annotations are attributed to the agent, never to a person', /Agent · Browser verification agent · not a human decision/.test(annotations), annotations.slice(0, 500));
    check('a person\'s annotation is shown as stated, not authenticated', annotations.includes('Person (stated, not authenticated)'));
    check('annotation status names placement explicitly', /Active in the arrangement|Historical reference: not placed/.test(annotations));
    await noHorizontalOverflow('Review evidence');
    await shot('review-evidence');
    check('no browser errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, results}, null, 1));
  }
}
main().catch(error => { console.error(error.message); process.exit(1); });
