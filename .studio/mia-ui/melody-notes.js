// SPDX-License-Identifier: GPL-3.0-or-later
// Audio to Melody in Sample Lab (#30, as a lane since #39): one whistled or hummed line becomes proposed notes, and on
// confirmation ordinary editable notes. Transcription is a separate, explicit action: the analyzer, its worker and the
// plan builder load only when a transcription is requested, so recording, audition and editing never initialise them.
// Analysis runs on this device in a worker; the page stays usable and Cancel terminates the worker. Proposed notes are
// shown and auditioned in their lane; nothing is written until "Add notes" applies one exact-revision composition batch
// (one undo step). The source audio is never changed.
import {escape} from "/ui.js";
import {timingKey} from "/keyboard-panel.js";

export const LIMIT_SECONDS = 30;
const SNAPS = [['', 'Performed timing (no snapping)'], ['1/16', 'Snap to 1/16'], ['1/8', 'Snap to 1/8'], ['1/8T', 'Snap to 1/8 triplets'], ['beat', 'Snap to beats']];
const DIVISION_BEATS = {'1/16': 0.25, '1/8': 0.5, '1/8T': 1 / 3, beat: 1};
// One dynamics for every note, shared with the Sample Lab audition (#43); empty keeps each note's estimated level.
export const DYNAMICS = [['', 'Performed (estimated)'], ['40', 'Soft · 40'], ['80', 'Medium · 80'], ['112', 'Loud · 112']];
const fixed = (value, digits = 2) => Number(value).toFixed(digits);
const short = sha => (sha || '').slice(0, 10);
const stamp = () => new Date().toTimeString().slice(0, 5);

let modules = null, loaded = null;
// The analyzer, its rendering and the plan builder load on the first explicit request only.
export function loadMelody() {
  modules ??= Promise.all([import('/melody-transcriber.js'), import('/melody-plan.js')])
    .then(([transcriber, planner]) => { loaded = {transcriber, planner}; return loaded; });
  return modules;
}
export const melodyModules = () => loaded;

// Starts one transcription in a fresh worker. Returns {done, cancel}: done resolves with the result, or rejects with
// an Error named 'Cancelled' after cancel(). The samples are copied, so the caller's audio is never transferred.
export function transcribe({samples, sampleRate, onProgress = () => {}}) {
  let worker = null, finished = false, reject = null;
  const stop = () => { if (worker) { worker.terminate(); worker = null; } };
  const done = new Promise((resolve, fail) => {
    reject = fail;
    if (samples.length > LIMIT_SECONDS * sampleRate + 1)
      { fail(new Error(`Select at most ${LIMIT_SECONDS} s of audio to transcribe; this lane is ${fixed(samples.length / sampleRate)} s.`)); return; }
    loadMelody().then(() => {
      if (finished) return;
      performance.mark('mia-melody-start');
      worker = new Worker('/melody-worker.js', {type: 'module', name: 'mia-melody'});
      const copy = samples.slice();
      worker.onmessage = ({data}) => {
        if (finished) return;
        if ('progress' in data) { onProgress(data.progress); return; }
        finished = true;
        stop();
        performance.mark('mia-melody-end');
        if (data.error === 'cancelled') { const error = new Error('Transcription cancelled. Nothing was written.'); error.name = 'Cancelled'; fail(error); }
        else if (data.error) fail(new Error(`The transcription failed: ${data.error}. Nothing was written.`));
        else resolve(data.result);
      };
      worker.onerror = event => {
        if (finished) return;
        event.preventDefault?.();
        finished = true;
        stop();
        fail(new Error(`The transcription failed: ${event.message || 'the analyzer could not start'}. Nothing was written.`));
      };
      worker.postMessage({job: 1, samples: copy, sampleRate}, [copy.buffer]);
    }, error => { finished = true; fail(error); });
  });
  return {done, cancel() {
    if (finished) return;
    finished = true;
    stop();
    const error = new Error('Transcription cancelled. Nothing was written.');
    error.name = 'Cancelled';
    reject(error);
  }};
}

// Notes that start included: unflagged notes, and notes whose only flag is being between two semitones.
export const defaultInclude = result => new Set(result.notes.filter(n => !n.flags.length || n.flags.every(f => f === 'between-semitones')).map(n => n.index));
export const included = analysis => analysis ? analysis.result.notes.filter(n => analysis.include.has(n.index)) : [];

// Page-local audio of the proposed notes ('notes') or the source with the notes over it ('both').
export async function listenSamples(analysis, what, transpose = 0) {
  const {transcriber} = await loadMelody();
  const original = analysis.samples;
  if (what === 'original') return original;
  const notes = transcriber.renderNotes(included(analysis), {sampleRate: analysis.sampleRate, seconds: analysis.seconds, transpose,
    reference: analysis.result.reference_hz});
  if (what === 'both') for (let i = 0; i < notes.length && i < original.length; i++) notes[i] = 0.6 * original[i] + 0.8 * notes[i];
  return notes;
}

// One summary line of a finished transcription.
export function summary(result) {
  if (result.status !== 'ok') return `No notes: ${result.reason}`;
  const flagged = result.notes.filter(n => n.flags.length).length;
  return `${result.notes.length} notes · ${flagged} flagged · ${result.regions.length} uncertain regions${result.tuning_cents ? ` · tuned ${result.tuning_cents > 0 ? '+' : ''}${result.tuning_cents} cents from A4 = ${result.reference_hz} Hz` : ''}`;
}

export function table(analysis) {
  const {result} = analysis, describeFlag = loaded?.transcriber.describeFlag || (flag => flag);
  if (!result.notes.length) return '';
  return `<details class="melody-notes-list" ${result.notes.length <= 24 ? 'open' : ''}><summary>Proposed notes (${result.notes.length})</summary>
    <table class="intel-table"><thead><tr><th scope="col">Include</th><th scope="col">Note</th><th scope="col">Start</th><th scope="col">Length</th><th scope="col">Cents</th><th scope="col">Confidence</th><th scope="col">Flags</th></tr></thead>
    <tbody>${result.notes.map(n => `<tr data-melody-row="${n.index}" class="${n.flags.length ? 'flagged' : ''}">
      <td><input type="checkbox" data-melody-include="${n.index}" aria-label="Include ${escape(n.name)} at ${fixed(n.onset)} s" ${analysis.include.has(n.index) ? 'checked' : ''}></td>
      <td>${escape(n.name)}</td><td>${fixed(n.onset, 3)} s</td><td>${fixed(n.offset - n.onset, 3)} s</td>
      <td>${n.deviation_cents > 0 ? '+' : ''}${n.deviation_cents}</td><td>${fixed(n.confidence)}</td>
      <td>${n.vibrato ? `vibrato ${n.vibrato.rate_hz} Hz ±${n.vibrato.depth_cents} cents` : ''}${n.flags.map(f => `<span class="badge warning" title="${escape(describeFlag(f))}">${escape(f)}</span>`).join(' ')}</td></tr>`).join('')}</tbody></table></details>`;
}

// Adding proposed notes to the project: Prepare (exact revision, Core time conversion), Add (one composition_apply)
// and Undo. State lives on the lane: settings, plan and added.
export function createMelodyHandoff({op}) {
  let detail = null;
  async function refresh(project) {
    detail = project ? await op('composition_inspect', {project_id: project}) : null;
    return detail;
  }

  function form(lane) {
    const {planner} = loaded || {};
    if (!detail || !planner) return '<p class="quiet">Reading the project…</p>';
    if (detail.protected || detail.project.schema_version !== 2) return '<p class="quiet">Use an editable v2 project to add the notes; you can still listen to them here.</p>';
    const settings = lane.settings ||= {target: '', anchor: 0, snap: '', transpose: 0, velocity: null, extend: true, name: '', captured: Boolean(lane.placement)};
    const {tracks, instruments} = planner.melodyTargets(detail.project);
    const choices = [...tracks.map(t => [`track:${t.id}`, `Track ${t.name} (${t.instrument})`, t.reason]),
      ...instruments.map(i => [`instrument:${i.id}`, `New Track playing ${i.name}`, i.reason])];
    const usable = choices.filter(c => !c[2]);
    if (!usable.some(c => c[0] === settings.target)) settings.target = usable[0]?.[0] || '';
    if (!usable.length) return `<p class="quiet">This project has no Instrument that can play a melody. Create one in Studio (Instruments) or Sound Lab, or make a sampled Instrument from a kept Recording here; then add the notes.</p>`;
    return `<form class="tools melody-place" data-melody-form="prepare">
      <label>Play on <select name="target" required>${choices.map(([value, label, reason]) =>
        `<option value="${escape(value)}" ${value === settings.target ? 'selected' : ''} ${reason ? 'disabled' : ''}>${escape(label)}${reason ? ' — ' + escape(reason) : ''}</option>`).join('')}</select></label>
      ${lane.placement ? `<label class="choice" title="The notes start where this audio was sung against the song; their performed timing is kept"><input type="checkbox" name="captured" ${settings.captured ? 'checked' : ''}> Where it was sung (${escape(lane.placement.label)})</label>` : ''}
      <label>Insert at beat <input name="anchor" type="number" min="0" step="any" value="${settings.anchor}" ${lane.placement && settings.captured ? 'disabled title="Placed where it was sung"' : 'required'}></label>
      <label>Timing <select name="snap">${SNAPS.map(([value, label]) => `<option value="${value}" ${value === settings.snap ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Octave <select name="transpose">${[-2, -1, 0, 1, 2].map(v => `<option value="${v}" ${v === Number(settings.transpose || 0) ? 'selected' : ''}>${v > 0 ? '+' : ''}${v}</option>`).join('')}</select></label>
      <label>Dynamics <select name="velocity">${DYNAMICS.map(([v, label]) => `<option value="${v}" ${String(settings.velocity ?? '') === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Pattern name <input name="name" maxlength="80" value="${escape(settings.name || `Melody ${stamp()}`)}"></label>
      <label class="choice"><input type="checkbox" name="extend" ${settings.extend ? 'checked' : ''}> Append a Section if the melody passes the end of the arrangement</label>
      <button>Prepare notes</button></form>
      <p class="quiet">Performed timing keeps the timing you played, converted through the project's tempo from the insertion point. Snapping is optional.</p>`;
  }

  function planView(lane) {
    const plan = lane.plan;
    if (!plan) return '';
    const extended = plan.extendBy ? ` The arrangement grows by a Section of ${plan.extendBy} beats.` : '';
    return `<div class="melody-plan" data-melody-plan>
      <p><strong>${plan.events.length} notes</strong> on ${escape(plan.targetLabel)} from beat ${fixed(plan.first, 3)} to ${fixed(plan.last, 3)}, ${escape(plan.timing)}, at project revision <code>${short(plan.revision)}</code>.${extended}</p>
      <p class="${plan.mismatch ? 'take-warning' : 'quiet'}" data-melody-audition>${escape(plan.audition)} Choices: ${escape(plan.choices)}.</p>
      ${plan.earlier ? '<p class="take-warning">These notes come from an earlier version of their source lane, not the current one.</p>' : ''}
      ${plan.captured ? `<p class="quiet" data-melody-captured>${escape(plan.captured)}</p>` : ''}
      ${plan.retimed ? '<p class="take-warning">The Tempo Map changed since this audio was recorded against the song: the notes keep their performed seconds from where it was sung, so they may no longer line up with the music as you heard it.</p>' : ''}
      ${plan.merged.length ? `<p class="quiet">${plan.merged.length} notes snapped onto an earlier note's start and are left out.</p>` : ''}
      ${plan.outside.length ? `<p class="take-warning">${plan.outside.length} notes are left out: ${escape(plan.outside[0].reason)}${plan.outside.length > 1 ? ' and others' : ''}.</p>` : ''}
      <div class="tools"><button type="button" class="primary" data-melody="commit">Add ${plan.events.length} notes to the project</button>
        <button type="button" data-melody="discard-plan">Discard</button></div>
      <p class="quiet">Adds one Pattern and one Clip as a single revision; Undo restores the previous revision.</p></div>`;
  }

  // values: the Prepare form. earlier: the lane comes from an earlier version of its source.
  async function prepare(lane, project, values, {earlier = false} = {}) {
    lane.plan = null; lane.added = null;
    const {planner} = await loadMelody();
    const notes = included(lane.analysis);
    if (!notes.length) throw new Error('Include at least one note.');
    const captured = Boolean(lane.placement) && values.captured === 'on';
    const settings = lane.settings = {target: values.target, anchor: captured ? (lane.settings?.anchor ?? 0) : Number(values.anchor), snap: values.snap, transpose: Number(values.transpose),
      velocity: values.velocity ? Number(values.velocity) : null, extend: values.extend === 'on', name: (values.name || '').trim() || `Melody ${stamp()}`, captured};
    detail = await op('composition_inspect', {project_id: project});
    const revision = detail.revision;
    if (detail.protected || detail.project.schema_version !== 2) throw new Error('Use an editable v2 project to add notes.');
    const [kind, id] = settings.target.split(':');
    if (!id) throw new Error('Choose a Track or an Instrument.');
    let [anchor] = (await op('time_convert', {project_id: project, revision, positions: planner.anchorRequest(settings.anchor)})).positions;
    // Where it was sung (#67): the analysed audio starts `lane.offset` seconds into the take, whose frame `zero` was
    // heard at the placement's beat; the notes start that far from it, converted through Core at this revision.
    let capturedText = '';
    if (captured) {
      const pl = lane.placement;
      const [at] = (await op('time_convert', {project_id: project, revision, positions: [{beat: pl.anchor}]})).positions;
      const seconds = at.seconds + (lane.offset || 0) - pl.zero / pl.sampleRate;
      if (seconds < -1e-9) throw new Error('This audio begins before the start of the song. Select a range from the passage start, or clear “Where it was sung”.');
      [anchor] = (await op('time_convert', {project_id: project, revision, positions: [{seconds: Math.max(0, seconds)}]})).positions;
      settings.anchor = Math.round(anchor.beat * 1e6) / 1e6;
      capturedText = `Placed where it was sung: the analysed audio starts ${((lane.offset || 0) - pl.zero / pl.sampleRate) >= 0 ? `${((lane.offset || 0) - pl.zero / pl.sampleRate).toFixed(3)} s after` : `${(pl.zero / pl.sampleRate - (lane.offset || 0)).toFixed(3)} s before`} ${pl.label} (beat ${pl.anchor}), so the notes start from beat ${settings.anchor}.`;
    }
    const converted = (await op('time_convert', {project_id: project, revision, positions: planner.noteRequests(notes, anchor.seconds)})).positions;
    let beats = converted.map(p => p.beat);
    if (settings.snap) beats = (await op('time_snap', {project_id: project, revision, positions: beats, division: settings.snap, mode: 'nearest'})).positions;
    const pairs = notes.map((_, i) => [beats[2 * i], beats[2 * i + 1]]);
    const track = detail.project.tracks.find(t => t.id === id), instrument = detail.project.instruments.find(i => i.id === id);
    const {result, provenance} = lane.analysis;
    const description = `Melody transcribed on this device from ${provenance.text} by ${result.method.id} v${result.method.version}; `
      + (settings.snap ? `snapped to ${settings.snap}` : 'performed timing kept') + (settings.transpose ? `; transposed ${settings.transpose > 0 ? '+' : ''}${settings.transpose} octave(s)` : '')
      + (settings.velocity ? `; velocity ${settings.velocity} for every note` : '') + '.';
    const built = planner.buildPlan({notes, beats: pairs, anchor: settings.anchor, minimum: DIVISION_BEATS[settings.snap] || 1 / 16,
      transpose: settings.transpose, velocity: settings.velocity, arrangement: detail.project.beats, extend: settings.extend, name: settings.name, description,
      target: kind === 'track' ? {track: id} : {instrument: id, trackName: settings.name}});
    // What was auditioned and what will play (#43): the chosen Instrument, octave and dynamics, stated before Add.
    const plays = kind === 'track' ? track?.instrument : id, playsName = detail.project.instruments.find(i => i.id === plays)?.name || plays;
    const heard = lane.sound?.kind === 'instrument' ? lane.sound : null;
    let audition = '';
    if (!heard) audition = `You auditioned the reference tone; the notes will play on ${playsName}.`;
    else if (heard.ref.source === 'library') audition = `You auditioned ${heard.name} from the Shared library, which is not an Instrument of this project, and Sample Lab cannot add it. The notes will play on ${playsName}; add ${heard.name} to the project first to hear them as auditioned.`;
    else if (heard.ref.id !== plays) audition = `You auditioned ${heard.name}, but the notes will play on ${playsName}.`;
    else audition = `The notes will play on ${heard.name}, the Instrument you auditioned.`;
    lane.plan = {...built, revision, key: lane.analysis.key, earlier, captured: capturedText, retimed: captured && lane.placement.timing !== timingKey(detail.project), targetLabel: kind === 'track' ? `Track ${track?.name || id}` : `a new Track playing ${instrument?.name || id}`,
      notes: notes.length, timing: settings.snap ? `snapped to ${settings.snap}` : 'performed timing', audition, mismatch: Boolean(heard) && (heard.ref.source === 'library' || heard.ref.id !== plays),
      choices: `octave ${settings.transpose > 0 ? '+' : ''}${settings.transpose || 0}, ${settings.velocity ? `velocity ${settings.velocity} for every note` : 'performed dynamics'}`};
    return '';
  }

  async function commit(lane, project) {
    const prepared = lane.plan;
    if (!prepared || prepared.key !== lane.analysis?.key) { lane.plan = null; throw new Error('The prepared notes belong to an earlier transcription. Prepare them again.'); }
    let result;
    try {
      result = await op('composition_apply', {project_id: project, revision: prepared.revision, steps: prepared.steps});
    } catch (error) {
      lane.plan = null;
      await refresh(project).catch(() => {});
      throw new Error(`Nothing was added: ${error.message}. If the project changed, prepare the notes again.`);
    }
    lane.plan = null;
    lane.added = {revision: result.revision, from: prepared.revision, events: prepared.events.length, target: prepared.targetLabel};
    detail = result;
    return `Added ${lane.added.events} notes to ${lane.added.target} as one revision (${short(result.revision)}). The original audio is unchanged.`;
  }

  async function undo(lane, project) {
    if (!lane.added) return '';
    const current = await op('composition_inspect', {project_id: project});
    if (current.revision !== lane.added.revision) { lane.added = null; throw new Error('The project changed after the notes were added; use Undo in Studio.'); }
    detail = await op('composition_undo', {project_id: project, revision: lane.added.revision});
    lane.added = null;
    return 'Undone: the previous revision was restored as a new revision.';
  }

  // The Add to Studio part of a melody lane's inspector.
  function handoff(lane, {openStudio}) {
    if (lane.state !== 'ready' || !lane.analysis?.result.notes.length) return '';
    return `${form(lane)}${planView(lane)}
      ${lane.added ? `<div class="tools melody-added"><button type="button" data-melody="undo">Undo adding the notes</button>${openStudio ? '<button type="button" data-melody="studio">Open Studio</button>' : ''}</div>` : ''}`;
  }

  return {refresh, prepare, commit, undo, handoff, get detail() { return detail; }};
}
