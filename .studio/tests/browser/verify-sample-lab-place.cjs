// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab's Place as Audio Clip past the song end (issue 196, program 193), against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-sample-lab-place.cjs
// In a one-bar 4/4 project at 96 BPM an imported library recording (attested, external, no redistribution) is placed
// at beat 2 three times: the song grows to the end of the bar the placement ends in, in the same revision as the Audio
// Clip, the first Section stays as it was, the credits keep the library's creator, attribution and restriction, and
// one Undo takes back both. It creates one project titled "Lab place <time>" in the running workspace.
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 400)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const RIGHTS = {creator: 'Fixture Library', source: 'Synthetic sample pack', acquired: '2026-01-01', method: 'authorized-local-file',
  evidence: 'Synthetic tone written by the check', license: 'CC-BY-4.0', recording_rights: 'Synthetic', composition_rights: 'Synthetic',
  attribution: 'Fixture Library (CC BY)', use: true, modify: true, commercial: true, redistribute: false};

function tone(seconds) {
  const rate = 48000, frames = rate * seconds, data = Buffer.alloc(44 + frames * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 330 * i / rate)), 44 + i * 2);
  return data.toString('base64');
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1366, height: 900}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const stamp = new Date().toISOString().slice(11, 19);
    const project = (await call('create', {title: `Lab place ${stamp}`, kind: 'composition', schema_version: 2, tempo: 96})).project;
    let state = await call('composition_inspect', {project_id: project});
    if (state.project.beats < 4) await call('section_append', {project_id: project, revision: state.revision, name: 'Bar', duration: 4 - state.project.beats});
    const before = (await call('composition_inspect', {project_id: project})).project;
    check('the song is one bar of 4/4 at 96 BPM', before.beats === 4 && before.tempo === 96, JSON.stringify({beats: before.beats, tempo: before.tempo}));
    const record = await page.evaluate(async ([project, wav, rights]) => {
      const {token} = await fetch('/api/session').then(r => r.json());
      const body = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
      const response = await fetch('/api/audio-import?' + new URLSearchParams({project}), {method: 'POST', headers: {'Content-Type': 'application/octet-stream',
        'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: 'library.wav', rights, name: 'Library hit'}))}, body});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result.result || result;
    }, [project, tone(1), RIGHTS]);

    const lab = '[data-lab-timeline]', header = '.lab-header', inspector = '#inspector';
    await page.goto(`${appURL}#lab?view=Sample&project=${project}&asset=${record.id}`);
    await page.waitForSelector(`${lab} [data-lab-lane=source]`, {timeout: 15000});
    await page.click(`${lab} [data-lab-lane=source]`);
    await page.click(`${header} [data-lab=studio]`);
    await page.waitForSelector(`${inspector} [data-sample-form=place]`);
    check('the panel says placing past the end extends the song and keeps the rights',
      /extends it to the end of that bar/.test(await page.textContent(inspector)) && /keeps its rights and attribution/.test(await page.textContent(inspector)));
    await page.fill(`${inspector} [data-sample-form=place] [name=beat]`, '2');
    await page.fill(`${inspector} [data-sample-form=place] [name=repeats]`, '3');
    await page.click(`${inspector} [data-sample-form=place] button`);
    await page.waitForFunction(() => location.hash.startsWith('#studio'), null, {timeout: 15000});

    state = await call('composition_inspect', {project_id: project});
    const placed = state.project, clip = (placed.audio_clips || [])[0];
    check('three seconds from beat 2 reach beat 6.8, so the song ends at bar 2', placed.beats === 8, placed.beats);
    check('one Section was appended and the first Section is unchanged',
      placed.sections.length === before.sections.length + 1 && JSON.stringify(placed.sections[0]) === JSON.stringify(before.sections[0]), JSON.stringify(placed.sections));
    check('the Audio Clip is placed whole at beat 2, three times', clip && clip.start === 2 && clip.repeats === 3 && clip.asset === record.id, JSON.stringify(clip));

    const credits = await call('credits_inspect', {project_id: project});
    const sample = credits.subjects.find(s => s.id === record.id);
    check('the library recording keeps its creator, attribution and restriction', sample && sample.material === 'external' && !sample.own
      && sample.items.find(i => i.role === 'creator').value === 'Fixture Library' && sample.provenance.attribution === 'Fixture Library (CC BY)'
      && sample.permissions.restrictions.join() === 'no-redistribute', JSON.stringify(sample));
    check('the project reports that it plays material that is not the owner\'s', credits.subjects.find(s => s.id === 'project').material === 'mixed');

    await call('composition_undo', {project_id: project, revision: state.revision});
    const undone = (await call('composition_inspect', {project_id: project})).project;
    check('one Undo takes back the Clip and the extension', undone.beats === 4 && !(undone.audio_clips || []).length
      && JSON.stringify(undone.sections) === JSON.stringify(before.sections), JSON.stringify({beats: undone.beats, sections: undone.sections}));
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
