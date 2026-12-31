// SPDX-License-Identifier: GPL-3.0-or-later
// Recordings in the live song, against a running Mia:
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-song-recordings.cjs
// A synthetic recording holds one short pulse every quarter second, each louder than the one before, so every pulse
// heard says which moment of the recording sounds. The song's signal is captured on the page's audio clock while the
// bottom bar plays a song of this recording alone, enters it in the middle, loops a selection, mutes its Track, moves
// the Audio Clip during playback and plays it with a Beat Track (MIA_BEAT=0 skips the Beat Track, whose sound needs the
// production engines). Listening and hardware are not covered. It creates the project "Song recordings <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/', screenshots = process.env.MIA_SCREENSHOTS || '';
const withBeat = process.env.MIA_BEAT !== '0';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 600)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const RIGHTS = {creator: 'Mia engineering fixture', source: 'Generated pulses', acquired: '2026-01-01', method: 'original',
  evidence: 'Analytic fixture in test source', license: 'CC0-1.0', recording_rights: 'Original procedural signal',
  composition_rights: 'Original procedural signal', use: true, modify: true, commercial: true, redistribute: true};
const SPACING = 0.25, PULSES = 24, LEVEL = 0.5, FIRST = 0.1, RISE = 0.02;
const WRITES = /^(graph_|composition_|clip_|section_|audio_|render|analysis_run)/;
const CAPTURE = `registerProcessor('capture', class extends AudioWorkletProcessor {
  process([input]) { if (input[0]) this.port.postMessage({frame: currentFrame, left: input[0].slice(), right: (input[1] || input[0]).slice()}); return true; }
});`;

async function main() {
  const browser = await chromium.launch({args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']});
  const page = await (await browser.newContext({viewport: {width: 1920, height: 960}, bypassCSP: true})).newPage();
  const errors = [], operations = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/api/operation')) operations.push(JSON.parse(request.postData()).operation); });
  const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    if (!response.ok) throw new Error(`${operation}: ${body.error}`);
    return body.result;
  }, [operation, args]);
  const report = () => page.evaluate(() => globalThis.miaSongProbe.report());
  const wait = ms => page.waitForTimeout(ms);
  const open = async project => {
    await page.goto('about:blank');
    await page.goto(`${appURL}#studio?view=Arrangement&project=${project}`);
    await page.waitForFunction(() => ['ready', 'unsupported', 'partial'].includes(globalThis.miaSongProbe?.report().state), null, {timeout: 60000});
    await page.evaluate(async source => {
      const ctx = globalThis.miaSongProbe.context();
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([source], {type: 'text/javascript'})));
      const node = new AudioWorkletNode(ctx, 'capture', {numberOfInputs: 1, numberOfOutputs: 0});
      globalThis.heard = [];
      node.port.onmessage = ({data}) => globalThis.heard.push(data);
      globalThis.miaSongProbe.signal().connect(node);
      globalThis.captureNode = node;
    }, CAPTURE);
  };
  const listen = () => page.evaluate(() => { globalThis.heard.length = 0; });
  // Pulses heard since listen(): {at: audio-clock seconds, index: which pulse of the recording, balance: right/left}.
  const pulses = async () => {
    const found = await page.evaluate(() => {
      const rate = globalThis.miaSongProbe.context().sampleRate, out = [];
      let run = null;
      for (const {frame, left, right} of globalThis.heard) for (let i = 0; i < left.length; i++) {
        const t = (frame + i) / rate;
        if (Math.abs(left[i]) > 0.03) {
          run ??= {at: t, left: [], right: []};
          run.left.push(left[i]); run.right.push(right[i]); run.last = t;
        } else if (run && t - run.last > 0.003) { out.push(run); run = null; }
      }
      const middle = values => [...values].sort((a, b) => a - b)[values.length >> 1];
      return out.map(item => ({at: item.at, level: middle(item.left), balance: middle(item.right) / middle(item.left), seconds: item.last - item.at}));
    });
    return found.map(item => ({...item, index: Math.round((item.level / LEVEL - FIRST) / RISE)}));
  };
  const inOrder = (heard, zero, tolerance = 0.0015) => heard.length > 0 && heard.every(p => Math.abs(p.at - (zero + p.index * SPACING)) < tolerance);
  const press = id => page.click(`#${id}`);
  const shown = list => JSON.stringify(list.map(p => [p.index, +p.at.toFixed(4), +p.level.toFixed(3)]));

  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const project = (await call('create', {title: `Song recordings ${new Date().toISOString().slice(11, 19)}`, kind: 'composition', schema_version: 2, tempo: 120})).project;
    const kept = await page.evaluate(async ([project, rights, SPACING, PULSES, FIRST, RISE]) => {
      const rate = 44100, frames = Math.round(SPACING * PULSES * rate), data = new DataView(new ArrayBuffer(44 + frames * 2));
      const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
      text(0, 'RIFF'); data.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
      data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
      text(36, 'data'); data.setUint32(40, frames * 2, true);
      for (let i = 0; i < frames; i++) { const k = Math.floor(i / (SPACING * rate)), t = i / rate - k * SPACING; data.setInt16(44 + i * 2, t < 0.02 ? Math.round(32767 * (FIRST + RISE * k)) : 0, true); }
      const {token} = await fetch('/api/session').then(r => r.json());
      const response = await fetch(`/api/audio-import?project=${encodeURIComponent(project)}`, {method: 'POST', body: data.buffer,
        headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': token, 'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename: 'pulses.wav', rights, name: 'Pulses'}))}});
      return (await response.json()).result;
    }, [project, RIGHTS, SPACING, PULSES, FIRST, RISE]);
    let {revision, project: score} = await call('composition_inspect', {project_id: project});
    const apply = async steps => { ({revision} = await call('composition_apply', {project_id: project, revision, steps})); };
    await apply([{action: 'section_append', args: {name: 'Take', duration: 16 - score.beats}},
      {action: 'audio_clip_add', args: {new_track: 'Take', asset: kept.id, sha256: kept.sha256, source_rate: kept.sample_rate, source_start: 0, source_end: kept.frames, start: 0}}]);
    score = (await call('composition_inspect', {project_id: project})).project;
    const clip = score.audio_clips[0], track = score.audio_tracks[0].id;

    // ---- A song of one recording, not rendered --------------------------------------------------------------------
    await open(project);
    check('a song of one recording is ready to play without a render', (await report()).state === 'ready' && !(await page.isDisabled('#song-play')), await page.textContent('#song-state'));
    const quiet = operations.length;
    await listen(); await press('song-play'); await wait(2600);
    let zero = (await report()).origin, heard = await pulses();
    check('Play in the bottom bar sounds the recording from its start, each moment once and in time', inOrder(heard, zero) && heard[0].index === 0 && new Set(heard.map(p => p.index)).size === heard.length && heard.length >= 9, shown(heard));
    check('a mono recording sounds at the same level on both sides', heard.every(p => Math.abs(p.balance - 1) < 0.01), JSON.stringify(heard.map(p => p.balance)));
    if (screenshots) { fs.mkdirSync(screenshots, {recursive: true}); await page.screenshot({path: path.join(screenshots, 'song-recordings.png')}); }

    // ---- Pause, stop and entering in the middle -------------------------------------------------------------------
    await press('song-play'); await wait(120); await listen(); await wait(700);
    check('Pause silences the recording', (await pulses()).length === 0 && (await report()).recordingVoices === 0);
    await listen(); await press('song-play'); await wait(900);
    zero = (await report()).origin; heard = await pulses();
    check('Play after Pause goes on inside the recording, in time', inOrder(heard.slice(1), zero) && heard[0].index >= 9, shown(heard));

    // ---- An edit while it sounds ----------------------------------------------------------------------------------
    await press('song-stop'); await listen(); await press('song-play'); await wait(600);
    zero = (await report()).origin;
    await page.focus(`#arrangement-scroll .music-block[data-value="${clip.id}"]`);
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction(() => globalThis.miaSongProbe.report().updates >= 1, null, {timeout: 15000});
    await wait(1500);
    const after = await report();
    const moved = (await call('composition_inspect', {project_id: project})).project.audio_clips[0].start;
    heard = await pulses();
    const shift = moved * 0.5, late = heard.filter(p => p.at > after.lastUpdate.at + 0.05);
    check('an Audio Clip moved while it plays sounds from its new place at once, and only there', shift > 0 && inOrder(late, after.origin + shift, 0.003) && late.length >= 3, `moved ${moved} ${shown(heard)}`);
    check('one voice sounds after the edit', after.recordingVoices === 1, String(after.recordingVoices));
    await press('song-stop');
    revision = (await call('composition_inspect', {project_id: project})).revision;
    await apply([{action: 'audio_clip_edit', args: {clip_id: clip.id, changes: {start: 0}}}]);
    await open(project);

    // ---- Loop and Mute --------------------------------------------------------------------------------------------
    await page.evaluate(() => {
      const from = document.querySelector('[name=song-range-from]'), to = document.querySelector('[name=song-range-to]');
      from.value = '1'; to.value = '1';
      to.dispatchEvent(new Event('change', {bubbles: true}));
    });
    await wait(200);
    if (await page.getAttribute('#song-mode-selection', 'aria-pressed') !== 'true') await press('song-mode-selection');
    if (await page.getAttribute('#song-loop', 'aria-pressed') !== 'true') await press('song-loop');
    check('bar 1 is selected and looped', await page.evaluate(() => { const {range} = globalThis.miaSongProbe.report(); return range.loop && range.mode === 'selection' && range.range.end === 4; }), JSON.stringify((await report()).range) + await page.textContent('#song-range-text'));
    await listen(); await press('song-play'); await wait(4700);
    const begun = (await report()).begun; heard = await pulses();
    const turn = heard.map((p, i) => ({...p, expected: begun + i * SPACING, want: i % 8}));
    check('a looped bar repeats its part of the recording without a gap or a double', heard.length >= 17 && turn.every(p => p.index === p.want && Math.abs(p.at - p.expected) < 0.0015), shown(heard));
    check('the live mix offers Mute for the recording’s Track', await page.locator(`[data-track-header="${track}"] button:has-text("M")`).first().isEnabled());
    await page.locator(`[data-track-header="${track}"] button:has-text("M")`).first().click();
    await wait(200); await listen(); await wait(700);
    check('Mute silences the recording while the song plays on', (await pulses()).length === 0 && (await report()).playing);
    await press('song-stop');
    check('playing wrote and rendered nothing', !operations.slice(quiet).some(op => /^(render|analysis_run|graph_)/.test(op)), operations.slice(quiet).join());

    // ---- With a Beat Track ----------------------------------------------------------------------------------------
    if (withBeat) {
      revision = (await call('composition_inspect', {project_id: project})).revision;
      const made = await call('graph_instrument_create', {project_id: project, revision, sound_id: 'graph-low-punch', sample_pitch: {mode: 'native'}});
      revision = made.revision;
      await apply([{action: 'instrument_track_create', args: {instrument_id: made.changed.id, changes: {name: 'Beat'}}},
        {action: 'pattern_create', args: {name: 'Beat', duration: 4, events: [0, 1, 2, 3].map(beat => ({kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))}},
        {action: 'clip_place', args: {pattern: {$ref: [1, 'id']}, pattern_revision: 1, track: {$ref: [0, 'id']}, start: 0}}]);
      await open(project);
      const state = await report();
      check('the recording and the beat are both live', state.state === 'ready' && state.playable.length === 2, state.text);
      await press('song-play'); await wait(1500);
      const log = await page.evaluate(() => globalThis.miaSongProbe.log());
      const take = log.find(item => item.id.startsWith('audio:')), beat = log.find(item => !item.id.startsWith('audio:') && item.at === 0);
      check('the recording and the first beat start on the same moment of the audio clock', take && beat && Math.abs(take.when - beat.when) < 1e-9, JSON.stringify([take, beat]));
      await press('song-stop');
    }
    check('no page errors', !errors.length, errors.join(' | '));
  } finally {
    await browser.close();
  }
}
main().then(() => { console.log(JSON.stringify({ok: true, checks: results.length})); })
  .catch(error => { console.log(JSON.stringify({ok: false, error: error.message.slice(0, 1200), passed: results.filter(r => r.ok).map(r => r.name)}, null, 1)); process.exit(1); });
