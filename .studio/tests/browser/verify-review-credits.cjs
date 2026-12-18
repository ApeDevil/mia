// SPDX-License-Identifier: GPL-3.0-or-later
// Credits in Review, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_OUT=/tmp/review-credits node verify-review-credits.cjs
// A one-bar 4/4 song at 96 BPM plays a deferred microphone take twice and a library sample once. Review lists that
// material in its groups before and after a private render with pending credits. A selection naming the take through
// both clips and its track previews one subject, Cancel writes nothing, Apply marks it external and survives a reload;
// a mixed selection keeps the library's own creator and restriction; Revert returns both to their defaults. Final
// credits refuse an export of that material and confirm the owner's credits once for a master. It creates
// the project "Review credits <time>" in the running workspace.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const out = process.env.MIA_OUT || '';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const DEFERRED = {
  review_status: 'deferred', creator: '', source: 'Microphone take recorded in Mia from Fake microphone', acquired: '2026-12-18',
  method: 'original', evidence: 'Recorded in Mia on 2026-12-18. No authorship, performance, ownership or permission was declared when it was kept.',
  license: 'Not declared', recording_rights: 'Not declared', composition_rights: 'Not declared', attribution: '',
  use: true, modify: true, commercial: false, redistribute: false,
};
const LIBRARY = {
  creator: 'Fixture Library', source: 'Synthetic sample pack', acquired: '2026-01-01', method: 'authorized-local-file',
  evidence: 'Analytic fixture in test source', license: 'CC-BY-4.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', attribution: 'Fixture Library (CC BY)', use: true, modify: true,
  commercial: true, redistribute: false,
};
const R = '#inspector [data-review-credits]';

function tone(seconds, frequency) {
  const rate = 48000, frames = Math.round(rate * seconds), data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * frequency * i / rate)), 44 + i * 2);
  return data.toString('base64');
}

async function main() {
  if (out) fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1440, height: 960}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const upload = (project, wav, rights, name) => page.evaluate(async ([project, wav, rights, name]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const body = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
    const response = await fetch('/api/audio-import?' + new URLSearchParams({project}), {method: 'POST', headers: {'Content-Type': 'application/octet-stream',
      'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: `${name}.wav`, rights, name}))}, body});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.result || result;
  }, [project, wav, rights, name]);
  const shot = async name => { if (out) await page.screenshot({path: path.join(out, `review-credits-${name}.png`)}); };
  const text = () => page.locator(R).innerText();
  const group = async name => page.$$eval(`${R} [data-credit-group=${name}] [data-credit-row]`, rows => rows.map(row => row.dataset.creditRow));
  const editorShown = () => page.locator(`${R} [data-credit-editor]`).count();
  const open = async project => {
    await page.goto('about:blank');
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForSelector('#arrangement-scroll');
    if (!await page.locator('#inspector .review-inspector').count()) await page.click('#inspector [data-action=inspector-view][data-value=review]');
    await page.waitForSelector('#inspector [data-review-section=credits]');
    if (!await page.$eval('#inspector [data-review-section=credits]', node => node.open)) await page.click('#inspector [data-review-section=credits] > summary');
    await page.waitForSelector(`${R} [data-credit-group]`, {timeout: 20000});
  };
  try {
    await page.goto(appURL);
    await page.evaluate(() => { try { localStorage.setItem('mia:inspector-view', 'review'); localStorage.removeItem('mia:inspector-collapsed'); } catch {} });
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Review credits ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let state = await call('composition_inspect', {project_id: project});
    if (state.project.beats < 4) await call('section_append', {project_id: project, revision: state.revision, name: 'Bar', duration: 4 - state.project.beats});
    const voice = await upload(project, tone(1, 220), DEFERRED, 'Voice take');
    const library = await upload(project, tone(.5, 330), LIBRARY, 'Library hit');
    const add = (record, track, start, fresh) => ({action: 'audio_clip_add', args: {[fresh ? 'new_track' : 'track']: track, asset: record.id, sha256: record.sha256,
      source_rate: 48000, source_start: 0, source_end: record.frames, start, repeats: 1}});
    state = await call('composition_inspect', {project_id: project});
    await call('composition_apply', {project_id: project, revision: state.revision, steps: [add(voice, 'Voice', 0, true), add(library, 'Library', 1, true)]});
    state = await call('composition_inspect', {project_id: project});
    const tracks = Object.fromEntries(state.project.audio_tracks.map(track => [track.name, track.id]));
    await call('composition_apply', {project_id: project, revision: state.revision, steps: [add(voice, tracks.Voice, 2, false)]});
    state = await call('composition_inspect', {project_id: project});
    check('the one-bar song plays the take twice and the library sample once',
      state.project.beats === 4 && state.project.audio_clips.filter(clip => clip.asset === voice.id).length === 2, JSON.stringify(state.project.audio_clips));

    await open(project);
    let shown = await text();
    check('Review lists the current song\'s material before a render and says nothing is blocked',
      /current song \(not rendered yet\)/.test(shown) && /pending credits; private previews and renders are not blocked/.test(shown), shown);
    const all = [...await group('unresolved'), ...await group('inherited'), ...await group('confirmed')];
    check('every used subject is in exactly one group', all.length === 3 && new Set(all).size === 3 && all.includes(voice.id) && all.includes(library.id) && all.includes('project'), all.join());
    check('the library sample inherits its creator from the asset', (await group('inherited')).includes(library.id)
      && /Fixture Library/.test(await page.locator(`${R} [data-credit-row="${library.id}"]`).innerText()));
    check('the deferred take shows its unresolved permissions and the library its restriction',
      /Permissions unresolved/.test(await page.locator(`${R} [data-credit-row="${voice.id}"]`).innerText())
      && /no-redistribute/.test(await page.locator(`${R} [data-credit-row="${library.id}"]`).innerText()));
    await shot('before-render');

    await page.click('#render-control [data-action=render-project]');
    await page.waitForFunction(() => document.querySelector('#render-control [data-render-state]')?.dataset.renderState === 'current', null, {timeout: 240000});
    await open(project);
    await page.waitForFunction(sel => /render/.test(document.querySelector(sel)?.querySelector('[data-credit-source]')?.textContent || '') &&
      !/not rendered yet/.test(document.querySelector(sel).textContent), R, {timeout: 20000});
    shown = await text();
    check('a private render went ahead with pending credits and Review reads its material', /Material used by the r\d+ render/.test(shown) && /not blocked/.test(shown), shown);

    const before = await call('credits_inspect', {project_id: project});
    await page.check(`${R} [data-credit-subject="${voice.id}"]`);
    await page.check(`${R} [data-credit-track="${tracks.Voice}"]`);
    check('the count follows the selection', /2 selected/.test(await page.locator(`${R} [data-credit-count]`).innerText()));
    await page.click(`${R} [data-credit-action=external]`);
    await page.waitForSelector(`${R} [data-credit-outcome]`);
    const outcomes = await page.$$eval(`${R} [data-credit-outcome]`, rows => rows.map(row => [row.dataset.creditOutcome, row.textContent]));
    check('the take named by its row and its track is one subject edited once', outcomes.length === 1 && outcomes[0][0] === voice.id
      && /Named 2 times/.test(outcomes[0][1]) && /external mark/.test(outcomes[0][1]), JSON.stringify(outcomes));
    await shot('preview');
    await page.click(`${R} [data-credit-cancel]`);
    check('Cancel closes the preview and writes nothing', !await editorShown()
      && (await call('credits_inspect', {project_id: project})).revision === before.revision);

    await page.click(`${R} [data-credit-action=external]`);
    await page.waitForSelector(`${R} [data-credit-apply]:not([disabled])`);
    await page.click(`${R} [data-credit-apply]`);
    await page.waitForSelector(`${R} [data-credit-row="${voice.id}"] [data-credit-marked]`);
    let credits = await call('credits_inspect', {project_id: project});
    const take = credits.subjects.find(s => s.id === voice.id);
    check('Apply marks the take external in one revision without touching its record', credits.revision === before.revision + 1
      && take.marked_external && !take.own && take.material === 'original' && take.permissions.status === 'unresolved', JSON.stringify(take));
    check('the selection is cleared after Apply', /0 selected/.test(await page.locator(`${R} [data-credit-count]`).innerText()));
    await open(project);
    check('the mark persists after a reload', await page.locator(`${R} [data-credit-row="${voice.id}"] [data-credit-marked]`).count() === 1);

    await page.check(`${R} [data-credit-subject="${voice.id}"]`);
    await page.check(`${R} [data-credit-subject="${library.id}"]`);
    await page.click(`${R} [data-credit-action=attribute]`);
    await page.fill(`${R} [data-credit-value=creator]`, 'Street Choir');
    await page.fill(`${R} [data-credit-value=language]`, 'de');
    await page.click(`${R} [data-credit-preview]`);
    await page.waitForSelector(`${R} [data-credit-outcome="${library.id}"]`);
    check('a mixed selection keeps the library\'s own creator and says so',
      /Kept from the asset: creator/.test(await page.locator(`${R} [data-credit-outcome="${library.id}"]`).innerText())
      && !await page.locator(`${R} [data-credit-outcome="${voice.id}"] [data-credit-kept]`).count());
    await shot('mixed');
    await page.click(`${R} [data-credit-apply]`);
    await page.waitForFunction(sel => !document.querySelector(`${sel} [data-credit-editor]`), R);
    credits = await call('credits_inspect', {project_id: project});
    const value = (id, role) => credits.subjects.find(s => s.id === id).items.find(i => i.role === role);
    check('the take takes the new credit and both take the language as exceptions',
      value(voice.id, 'creator').value === 'Street Choir' && value(voice.id, 'creator').origin === 'item'
      && value(library.id, 'language').origin === 'item' && value(library.id, 'creator').value === 'Fixture Library'
      && credits.subjects.find(s => s.id === library.id).permissions.restrictions.join() === 'no-redistribute', JSON.stringify(credits.exceptions));

    await page.check(`${R} [data-credit-subject="${voice.id}"]`);
    await page.check(`${R} [data-credit-subject="${library.id}"]`);
    await page.click(`${R} [data-credit-action=revert]`);
    await page.waitForSelector(`${R} [data-credit-apply]:not([disabled])`);
    await page.click(`${R} [data-credit-apply]`);
    await page.waitForFunction(sel => !document.querySelector(`${sel} [data-credit-editor]`), R);
    credits = await call('credits_inspect', {project_id: project});
    check('Revert clears exceptions and the mark; the asset\'s own credit stays',
      !Object.keys(credits.exceptions).length && !credits.external.length && credits.subjects.find(s => s.id === voice.id).own
      && value(library.id, 'creator').origin === 'asset', JSON.stringify({exceptions: credits.exceptions, external: credits.external}));
    // Final credits for this output: one confirmation of the owner's original material, never of the library's.
    credits = await call('credits_inspect', {project_id: project});
    await call('credit_settings_edit', {project_id: project, revision: credits.revision, defaults: {creator: 'Fixture Owner'}});
    await open(project);
    const F = `${R} [data-final-credits]`;
    await page.waitForSelector(`${F} [data-final-contribution="${voice.id}"]`);
    check('a private output needs nothing more, with credits pending', await page.locator(`${F} [data-final-ready]`).count() === 1
      && !await page.locator(`${F} [data-final-requirement]`).count(), await page.locator(F).innerText());
    check('the library sample is listed as an exception with its own creator',
      /Fixture Library/.test(await page.locator(`${F} [data-final-exception="${library.id}"]`).innerText())
      && !await page.locator(`${F} [data-final-contribution="${library.id}"]`).count());
    const choose = async value => {
      await page.check(`${F} [data-final-intent=${value}]`);
      await page.waitForFunction(([sel, value]) => document.querySelector(`${sel} [data-final-intent=${value}]`)?.checked
        && new RegExp(`this ${value} output`).test(document.querySelector(sel).textContent), [F, value]);
    };
    await choose('export');
    const blocked = await page.$$eval(`${F} [data-final-blocker]`, rows => rows.map(row => row.dataset.finalBlocker));
    check('an export is refused while the take is unresolved and the library forbids redistribution',
      blocked.includes(voice.id) && blocked.includes(library.id) && !await page.locator(`${F} [data-final-confirm]`).count(), blocked.join());
    await shot('final-export');
    await choose('master');
    const asked = await page.$$eval(`${F} [data-final-requirement]`, rows => rows.map(row => row.dataset.finalRequirement));
    check('a master asks only to confirm the owner\'s material', asked.length === 2 && asked.every(kind => kind === 'confirm'), asked.join());
    await page.fill(`${F} [name=decided_by]`, 'Browser fixture');
    await page.check(`${F} [name=confirm]`);
    await page.click(`${F} [data-final-confirm]`);
    await page.waitForSelector(`${F} [data-final-confirmed]`, {timeout: 20000});
    credits = await call('credits_inspect', {project_id: project});
    check('one confirmation confirmed the owner\'s credits and left the exception and every permission as recorded',
      value(voice.id, 'creator').status === 'confirmed' && value('project', 'creator').status === 'confirmed'
      && value(library.id, 'creator').status === 'suggested' && credits.subjects.find(s => s.id === voice.id).permissions.status === 'unresolved'
      && credits.subjects.find(s => s.id === library.id).permissions.restrictions.join() === 'no-redistribute');
    check('the master is ready after one confirmation', await page.locator(`${F} [data-final-ready]`).count() === 1);
    await shot('final-confirmed');
    const after = (await call('composition_inspect', {project_id: project})).revision;
    check('no credit edit changed the score', after === state.revision, `${after} ${state.revision}`);
    await shot('reverted');
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (error) {
    if (!results.some(r => !r.ok)) results.push({name: 'unexpected failure', ok: false, detail: error.stack || error.message});
  } finally {
    await browser.close();
  }
  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({ok: !failed.length, checks: results.length, failed}, null, 1));
  process.exit(failed.length ? 1 : 0);
}

main();
