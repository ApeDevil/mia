// SPDX-License-Identifier: GPL-3.0-or-later
// Melody to notes in Sample Lab (#30): one whistled or hummed line becomes proposed notes, and on confirmation
// ordinary editable notes. Transcription is a separate, explicit action: this panel loads the analyzer and its worker
// only when Transcribe is chosen, so recording, audition and light editing never initialise it. Analysis runs on this
// device in a worker; the page stays usable and Cancel terminates the worker. Proposed notes are only shown and
// auditioned; nothing is written until "Add notes" applies one exact-revision composition batch (one undo step). The
// original audio is never changed.
import {escape} from "/ui.js";
import {describeTake, encodeWav} from "/mic-capture.js";

const LIMIT_SECONDS = 30;
const SNAPS = [['', 'Performed timing (no snapping)'], ['1/16', 'Snap to 1/16'], ['1/8', 'Snap to 1/8'], ['1/8T', 'Snap to 1/8 triplets'], ['beat', 'Snap to beats']];
const DIVISION_BEATS = {'1/16': 0.25, '1/8': 0.5, '1/8T': 1 / 3, beat: 1};
const fixed = (value, digits = 2) => Number(value).toFixed(digits);
const short = sha => (sha || '').slice(0, 10);
const stamp = () => new Date().toTimeString().slice(0, 5);

export function createMelodyPanel(container, {op, audition, openStudio}) {
  let project = null, sources = {}, chosen = null, worker = null, job = 0, state = 'idle', progress = 0, message = '';
  let analysed = null;   // {key, kind, label, seconds, samples, sampleRate, result, include: Set, provenance}
  let detail = null, plan = null, added = null, urls = [], modules = null;
  let settings = {target: '', anchor: 0, snap: '', transpose: 0, extend: true, name: ''};

  const url = blob => {
    const next = URL.createObjectURL(blob);
    urls.push(next);
    while (urls.length > 3) URL.revokeObjectURL(urls.shift());
    return next;
  };
  const load = async () => {
    // The analyzer, its rendering and the plan builder load on the first explicit request only.
    modules ??= Promise.all([import('/melody-transcriber.js'), import('/melody-plan.js')])
      .then(([transcriber, planner]) => ({transcriber, planner}));
    return modules;
  };
  const stopWorker = () => { if (worker) { worker.terminate(); worker = null; } };
  const source = () => sources[chosen] || null;
  const say = text => { message = text; const box = container.querySelector('[data-melody-message]'); if (box) box.textContent = text; };

  function reset(text = '') {
    stopWorker();
    job++;
    analysed = null; plan = null; added = null;
    state = 'idle'; progress = 0; message = text;
  }

  async function transcribe() {
    const current = source();
    if (!current || !project) return;
    reset();
    const mine = job;
    state = 'loading';
    draw();
    let audio;
    try {
      if (current.seconds > LIMIT_SECONDS + 1e-6) throw new Error(`Select at most ${LIMIT_SECONDS} s of audio to transcribe; the selection is ${fixed(current.seconds)} s.`);
      [audio] = await Promise.all([current.load(), load()]);
    } catch (error) {
      if (mine !== job) return;
      state = 'idle'; message = `Nothing was transcribed: ${error.message}`; draw(); return;
    }
    if (mine !== job || !container.isConnected) return;
    state = 'analysing';
    performance.mark('mia-melody-start');
    draw();
    worker = new Worker('/melody-worker.js', {type: 'module', name: 'mia-melody'});
    const samples = audio.samples.slice();
    worker.onmessage = ({data}) => {
      if (data.job !== mine || mine !== job) return;
      if ('progress' in data) {
        progress = data.progress;
        const meter = container.querySelector('[data-melody-progress]');
        if (meter) meter.value = progress;
        return;
      }
      stopWorker();
      performance.mark('mia-melody-end');
      if (data.error) {
        state = 'idle';
        message = data.error === 'cancelled' ? 'Transcription cancelled. Nothing was written.' : `The transcription failed: ${data.error}. Nothing was written.`;
        draw();
        return;
      }
      const result = data.result;
      analysed = {key: current.key, kind: current.kind, label: current.label, seconds: audio.samples.length / audio.sampleRate,
        samples: audio.samples, sampleRate: audio.sampleRate, result, provenance: current.provenance,
        include: new Set(result.notes.filter(n => !n.flags.length || n.flags.every(f => f === 'between-semitones')).map(n => n.index))};
      state = 'ready';
      message = result.status === 'ok' ? '' : `${result.reason} Nothing was written.`;
      void refreshDetail().then(redraw);
    };
    worker.onerror = event => {
      if (mine !== job) return;
      event.preventDefault?.();
      stopWorker();
      state = 'idle';
      message = `The transcription failed: ${event.message || 'the analyzer could not start'}. Nothing was written.`;
      draw();
    };
    worker.postMessage({job: mine, samples, sampleRate: audio.sampleRate}, [samples.buffer]);
  }

  function cancel() {
    if (state !== 'analysing' && state !== 'loading') return;
    reset('Transcription cancelled. Nothing was written.');
    draw();
  }

  async function refreshDetail() {
    if (!project) return;
    try { detail = await op('composition_inspect', {project_id: project.id}); } catch (error) { detail = null; say(error.message); }
  }

  const included = () => analysed ? analysed.result.notes.filter(n => analysed.include.has(n.index)) : [];

  async function listen(what) {
    if (!analysed) return;
    const {transcriber} = await load();
    const original = analysed.samples, rate = analysed.sampleRate;
    let samples;
    if (what === 'original') samples = original;
    else {
      const notes = transcriber.renderNotes(included(), {sampleRate: rate, seconds: analysed.seconds, transpose: settings.transpose,
        reference: analysed.result.reference_hz});
      if (what === 'both') for (let i = 0; i < notes.length && i < original.length; i++) notes[i] = 0.6 * original[i] + 0.8 * notes[i];
      samples = notes;
    }
    const label = {original: 'Melody source · original', notes: 'Melody · proposed notes', both: 'Melody · original with notes'}[what];
    audition(label, url(encodeWav(describeTake({sampleRate: rate, samples}))));
  }

  async function prepare(values) {
    plan = null; added = null;
    const {planner} = await load();
    const notes = included();
    if (!notes.length) throw new Error('Include at least one note.');
    settings = {target: values.target, anchor: Number(values.anchor), snap: values.snap, transpose: Number(values.transpose),
      extend: values.extend === 'on', name: values.name.trim() || `Melody ${stamp()}`};
    detail = await op('composition_inspect', {project_id: project.id});
    const revision = detail.revision;
    if (detail.protected || detail.project.schema_version !== 2) throw new Error('Use an editable v2 project to add notes.');
    const [kind, id] = settings.target.split(':');
    if (!id) throw new Error('Choose a Track or an Instrument.');
    const [anchor] = (await op('time_convert', {project_id: project.id, revision, positions: planner.anchorRequest(settings.anchor)})).positions;
    const converted = (await op('time_convert', {project_id: project.id, revision, positions: planner.noteRequests(notes, anchor.seconds)})).positions;
    let beats = converted.map(p => p.beat);
    if (settings.snap) beats = (await op('time_snap', {project_id: project.id, revision, positions: beats, division: settings.snap, mode: 'nearest'})).positions;
    const pairs = notes.map((_, i) => [beats[2 * i], beats[2 * i + 1]]);
    const track = detail.project.tracks.find(t => t.id === id), instrument = detail.project.instruments.find(i => i.id === id);
    const source = analysed.provenance;
    const description = `Melody transcribed on this device from ${source.text} by ${analysed.result.method.id} v${analysed.result.method.version}; `
      + (settings.snap ? `snapped to ${settings.snap}` : 'performed timing kept') + (settings.transpose ? `; transposed ${settings.transpose > 0 ? '+' : ''}${settings.transpose} octave(s)` : '') + '.';
    const built = planner.buildPlan({notes, beats: pairs, anchor: settings.anchor, minimum: DIVISION_BEATS[settings.snap] || 1 / 16,
      transpose: settings.transpose, arrangement: detail.project.beats, extend: settings.extend, name: settings.name, description,
      target: kind === 'track' ? {track: id} : {instrument: id, trackName: settings.name}});
    plan = {...built, revision, key: analysed.key, job, targetLabel: kind === 'track' ? `Track ${track?.name || id}` : `a new Track playing ${instrument?.name || id}`,
      firstLabel: anchor.bar_beat ?? '', notes: notes.length, timing: settings.snap ? `snapped to ${settings.snap}` : 'performed timing'};
    return '';
  }

  async function commit() {
    if (!plan || plan.job !== job || !analysed || plan.key !== analysed.key) { plan = null; throw new Error('The prepared notes belong to an earlier transcription. Prepare them again.'); }
    const prepared = plan;
    let result;
    try {
      result = await op('composition_apply', {project_id: project.id, revision: prepared.revision, steps: prepared.steps});
    } catch (error) {
      plan = null;
      await refreshDetail();
      throw new Error(`Nothing was added: ${error.message}. If the project changed, prepare the notes again.`);
    }
    plan = null;
    added = {revision: result.revision, from: prepared.revision, events: prepared.events.length, target: prepared.targetLabel};
    detail = result;
    return `Added ${added.events} notes to ${added.target} as one revision (${short(result.revision)}). The original audio is unchanged.`;
  }

  async function undo() {
    if (!added) return '';
    const current = await op('composition_inspect', {project_id: project.id});
    if (current.revision !== added.revision) { added = null; throw new Error('The project changed after the notes were added; use Undo in Studio.'); }
    detail = await op('composition_undo', {project_id: project.id, revision: added.revision});
    added = null;
    return 'Undone: the previous revision was restored as a new revision.';
  }

  // ---- Drawing ----------------------------------------------------------------------------------------------

  function roll() {
    const {result, seconds} = analysed;
    const notes = result.notes, contour = result.contour.filter(p => p[1] !== null);
    const keys = [...notes.map(n => n.key), ...contour.map(p => p[1])];
    if (!keys.length && !result.regions.length) return '';
    const low = Math.floor(Math.min(...keys, 127)) - 2, high = Math.max(Math.ceil(Math.max(...keys, 0)) + 2, low + 12);
    const W = 600, H = 150, x = s => (W * s / Math.max(seconds, 1e-6)).toFixed(1), y = k => (H - 8 - (H - 16) * (k - low) / (high - low)).toFixed(1);
    const lane = Math.max(3, (H - 16) / (high - low) - 1);
    const grid = [];
    for (let k = Math.ceil(low); k <= high; k++) if (k % 12 === 0) grid.push(`<path class="melody-grid" d="M0 ${y(k)}H${W}"/><text class="melody-label" x="2" y="${Number(y(k)) - 2}">C${k / 12 - 1}</text>`);
    const path = [];
    let open = false;
    for (const [t, k] of result.contour) {
      if (k === null) { open = false; continue; }
      path.push(`${open ? 'L' : 'M'}${x(t)} ${y(k)}`);
      open = true;
    }
    return `<svg class="chart melody-roll" data-melody-roll viewBox="0 0 ${W} ${H}" role="img"
        aria-label="Proposed notes over ${fixed(seconds)} seconds: ${notes.length} notes, ${result.regions.length} uncertain regions">
      ${grid.join('')}
      ${result.regions.map(r => `<rect class="melody-region" data-melody-region="${escape(r.kind)}" x="${x(r.start)}" y="0" width="${Math.max(1.5, x(r.end) - x(r.start))}" height="${H}"><title>${escape(r.reason)} (${fixed(r.start)}–${fixed(r.end)} s)</title></rect>`).join('')}
      <path class="melody-contour" d="${path.join('')}"><title>Measured pitch</title></path>
      ${notes.map(n => `<rect class="melody-note${analysed.include.has(n.index) ? '' : ' excluded'}${n.flags.length ? ' flagged' : ''}" data-melody-note="${n.index}"
        x="${x(n.onset)}" y="${(Number(y(n.key)) - lane / 2).toFixed(1)}" width="${Math.max(2, x(n.offset) - x(n.onset))}" height="${lane.toFixed(1)}">
        <title>${escape(n.name)} · ${fixed(n.onset)}–${fixed(n.offset)} s${n.flags.length ? ' · ' + escape(n.flags.join(', ')) : ''}${analysed.include.has(n.index) ? '' : ' · excluded'}</title></rect>`).join('')}
    </svg>
    <p class="legend quiet"><span class="key note"></span>Proposed note (dashed: flagged) · <span class="key region"></span>Uncertain: no note offered · <span class="key contour"></span>Measured pitch. Select a note to include or exclude it.</p>`;
  }

  function table(describeFlag) {
    const {result} = analysed;
    if (!result.notes.length) return '';
    return `<details class="melody-notes-list" ${result.notes.length <= 24 ? 'open' : ''}><summary>Proposed notes (${result.notes.length})</summary>
      <table class="intel-table"><thead><tr><th scope="col">Include</th><th scope="col">Note</th><th scope="col">Start</th><th scope="col">Length</th><th scope="col">Cents</th><th scope="col">Confidence</th><th scope="col">Flags</th></tr></thead>
      <tbody>${result.notes.map(n => `<tr data-melody-row="${n.index}" class="${n.flags.length ? 'flagged' : ''}">
        <td><input type="checkbox" data-melody-include="${n.index}" aria-label="Include ${escape(n.name)} at ${fixed(n.onset)} s" ${analysed.include.has(n.index) ? 'checked' : ''}></td>
        <td>${escape(n.name)}</td><td>${fixed(n.onset, 3)} s</td><td>${fixed(n.offset - n.onset, 3)} s</td>
        <td>${n.deviation_cents > 0 ? '+' : ''}${n.deviation_cents}</td><td>${fixed(n.confidence)}</td>
        <td>${n.vibrato ? `vibrato ${n.vibrato.rate_hz} Hz ±${n.vibrato.depth_cents} cents` : ''}${n.flags.map(f => `<span class="badge warning" title="${escape(describeFlag(f))}">${escape(f)}</span>`).join(' ')}</td></tr>`).join('')}</tbody></table></details>`;
  }

  function placementForm(planner) {
    if (!detail) return '<p class="quiet">Reading the project…</p>';
    if (detail.protected || detail.project.schema_version !== 2) return '<p class="quiet">Use an editable v2 project to add the notes; you can still listen to them here.</p>';
    const {tracks, instruments} = planner.melodyTargets(detail.project);
    const choices = [...tracks.map(t => [`track:${t.id}`, `Track ${t.name} (${t.instrument})`, t.reason]),
      ...instruments.map(i => [`instrument:${i.id}`, `New Track playing ${i.name}`, i.reason])];
    const usable = choices.filter(c => !c[2]);
    if (!usable.some(c => c[0] === settings.target)) settings.target = usable[0]?.[0] || '';
    if (!usable.length) return `<p class="quiet">This project has no Instrument that can play a melody. Create one in Studio or Sound Lab, then add the notes.</p>`;
    const snap = settings.snap;
    return `<form class="tools melody-place" data-melody-form="prepare">
      <label>Play on <select name="target" required>${choices.map(([value, label, reason]) =>
        `<option value="${escape(value)}" ${value === settings.target ? 'selected' : ''} ${reason ? 'disabled' : ''}>${escape(label)}${reason ? ' — ' + escape(reason) : ''}</option>`).join('')}</select></label>
      <label>Insert at beat <input name="anchor" type="number" min="0" step="any" value="${settings.anchor}" required></label>
      <label>Timing <select name="snap">${SNAPS.map(([value, label]) => `<option value="${value}" ${value === snap ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Octave <select name="transpose">${[-2, -1, 0, 1, 2].map(v => `<option value="${v}" ${v === settings.transpose ? 'selected' : ''}>${v > 0 ? '+' : ''}${v}</option>`).join('')}</select></label>
      <label>Pattern name <input name="name" maxlength="80" value="${escape(settings.name || `Melody ${stamp()}`)}"></label>
      <label class="choice"><input type="checkbox" name="extend" ${settings.extend ? 'checked' : ''}> Append a Section if the melody passes the end of the arrangement</label>
      <button>Prepare notes</button></form>
      <p class="quiet">Performed timing keeps the timing you played, converted through the project's tempo from the insertion point. Snapping is optional.</p>`;
  }

  function planView() {
    if (!plan) return '';
    const extended = plan.extendBy ? ` The arrangement grows by a Section of ${plan.extendBy} beats.` : '';
    return `<div class="melody-plan" data-melody-plan>
      <p><strong>${plan.events.length} notes</strong> on ${escape(plan.targetLabel)} from beat ${fixed(plan.first, 3)} to ${fixed(plan.last, 3)}, ${escape(plan.timing)}, at project revision <code>${short(plan.revision)}</code>.${extended}</p>
      ${plan.merged.length ? `<p class="quiet">${plan.merged.length} notes snapped onto an earlier note's start and are left out.</p>` : ''}
      ${plan.outside.length ? `<p class="take-warning">${plan.outside.length} notes are left out: ${escape(plan.outside[0].reason)}${plan.outside.length > 1 ? ' and others' : ''}.</p>` : ''}
      <div class="tools"><button type="button" data-melody="commit">Add ${plan.events.length} notes to the project</button>
        <button type="button" data-melody="discard-plan">Discard</button></div>
      <p class="quiet">Adds one Pattern and one Clip as a single revision; Undo restores the previous revision.</p></div>`;
  }

  function draw() {
    if (!project || (!Object.keys(sources).length && state === 'idle' && !analysed)) { container.hidden = true; container.innerHTML = ''; return; }
    container.hidden = false;
    const current = source();
    const choose = Object.keys(sources).length > 1 ? `<fieldset class="melody-sources"><legend>Transcribe from</legend>${Object.entries(sources).map(([kind, item]) =>
      `<label class="choice"><input type="radio" name="melody-source" value="${kind}" ${kind === chosen ? 'checked' : ''}> ${escape(item.label)}</label>`).join('')}</fieldset>` : '';
    const describe = current ? `<p class="muted">${escape(current.label)} · ${fixed(current.seconds)} s${current.seconds > LIMIT_SECONDS ? ` · select at most ${LIMIT_SECONDS} s` : ''}</p>` : '';
    let body = '';
    if (state === 'loading' || state === 'analysing') body = `<div class="tools"><span>${state === 'loading' ? 'Preparing audio…' : 'Transcribing on this device…'}</span>
      <progress data-melody-progress max="1" value="${progress}"></progress><button type="button" data-melody="cancel">Cancel</button></div>`;
    else body = `<div class="tools"><button type="button" data-melody="transcribe" ${current && current.seconds <= LIMIT_SECONDS ? '' : 'disabled'}>${analysed ? 'Transcribe again' : 'Transcribe melody'}</button></div>`;
    if (analysed && state === 'ready') {
      const {result} = analysed;
      const flagged = result.notes.filter(n => n.flags.length).length;
      const stale = analysed.key !== current?.key ? '<p class="take-warning">These notes come from an earlier selection or edit. Transcribe again to use the current one.</p>' : '';
      body += `${stale}<div class="melody-result" data-melody-status="${escape(result.status)}">
        <p>${result.status === 'ok' ? `<span class="badge proposal">Proposed · not added</span> ${result.notes.length} notes · ${flagged} flagged · ${result.regions.length} uncertain regions${result.tuning_cents ? ` · tuned ${result.tuning_cents > 0 ? '+' : ''}${result.tuning_cents} cents from A4 = ${result.reference_hz} Hz` : ''}` : `<span class="badge warning">No notes</span> ${escape(result.reason)}`}</p>
        ${roll()}
        ${currentModules ? table(currentModules.transcriber.describeFlag) : ''}
        <div class="tools"><button type="button" data-melody="listen" data-value="original">Listen to original</button>
          ${result.notes.length ? `<button type="button" data-melody="listen" data-value="notes">Listen to notes</button>
          <button type="button" data-melody="listen" data-value="both">Listen to both</button>` : ''}</div>
        ${result.notes.length && !stale && currentModules ? placementForm(currentModules.planner) + planView() : ''}
        </div>`;
    }
    if (added) body += `<div class="tools melody-added"><button type="button" data-melody="undo">Undo adding the notes</button>${openStudio ? '<button type="button" data-melody="studio">Open Studio</button>' : ''}</div>`;
    container.innerHTML = `<h2>Melody to notes</h2>
      <p class="muted">Turns one whistled or hummed melody into editable notes, on this device. Nothing is analysed until you choose Transcribe, and nothing is written until you add the notes. The audio stays unchanged.</p>
      ${!project.editable ? `<p>${escape(project.reason || 'Adding notes needs an editable project.')}</p>` : ''}
      ${choose}${describe}${body}<p role="status" class="muted" data-melody-message>${escape(message)}</p>`;
  }
  let currentModules = null;
  const redraw = async () => { if (modules) currentModules = await modules; draw(); };

  const busy = async task => {
    try { const text = await task(); if (text !== undefined) message = text; } catch (error) { message = error.message; }
    await redraw();
  };
  container.addEventListener('click', event => {
    const target = event.target.closest('[data-melody]');
    const note = event.target.closest('[data-melody-note]');
    if (note && analysed) {
      const index = Number(note.dataset.melodyNote);
      analysed.include.has(index) ? analysed.include.delete(index) : analysed.include.add(index);
      plan = null;
      void redraw();
      return;
    }
    if (!target) return;
    const action = target.dataset.melody;
    if (action === 'transcribe') void transcribe().then(redraw);
    if (action === 'cancel') cancel();
    if (action === 'listen') void busy(async () => { await listen(target.dataset.value); return ''; });
    if (action === 'commit') { target.disabled = true; void busy(commit); }
    if (action === 'discard-plan') { plan = null; message = 'Prepared notes discarded. Nothing was written.'; void redraw(); }
    if (action === 'undo') void busy(undo);
    if (action === 'studio') void openStudio?.();
  });
  container.addEventListener('change', event => {
    // Placement choices survive redraws (and the octave applies to Listen to notes) before Prepare is chosen.
    const field = event.target.closest('[data-melody-form=prepare]') && event.target.name;
    if (field) {
      const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
      settings = {...settings, [field]: ['anchor', 'transpose'].includes(field) ? Number(value) : value};
      plan = null;
      const box = container.querySelector('[data-melody-plan]');
      if (box) box.remove();
      return;
    }
    if (event.target.name === 'melody-source') { chosen = event.target.value; plan = null; void redraw(); }
    const include = event.target.dataset?.melodyInclude;
    if (include !== undefined && analysed) {
      const index = Number(include);
      event.target.checked ? analysed.include.add(index) : analysed.include.delete(index);
      plan = null;
      void redraw();
    }
  });
  container.addEventListener('submit', event => {
    if (event.target.dataset.melodyForm !== 'prepare') return;
    event.preventDefault();
    event.stopPropagation();
    void busy(() => prepare(Object.fromEntries(new FormData(event.target))));
  });

  return {
    // project: {id, editable, reason}. A different project discards the transcription and any prepared notes.
    setProject(next) {
      if (project?.id === next?.id && project?.editable === next?.editable) return;
      if (project?.id !== next?.id) { reset(); sources = {}; chosen = null; detail = null; }
      project = next;
      void redraw();
    },
    // kind: 'take', 'recording' or 'edit' (the Audio Editor's edited sequence). source: {key, label, seconds, load() -> {samples, sampleRate}, provenance: {text}} or null.
    // A changed selection cancels a running transcription; a finished one stays, marked as from an earlier selection.
    setSource(kind, next) {
      const previous = sources[kind];
      if (previous?.key === next?.key) { if (next) sources[kind] = next; return; }
      if (next) sources[kind] = next; else delete sources[kind];
      if (!sources[chosen]) chosen = sources.edit ? 'edit' : sources.take ? 'take' : sources.recording ? 'recording' : null;
      // A new take, or the first edit of a source, becomes the default; a later edit keeps the artist's choice.
      if (next && kind === 'take') chosen = sources.edit ? chosen : 'take';
      if (next && kind === 'edit' && !previous) chosen = 'edit';
      if ((state === 'analysing' || state === 'loading') && previous && chosen === kind) reset('The selection changed: the transcription was cancelled. Nothing was written.');
      plan = null;
      void redraw();
    },
    dispose() { reset(); for (const item of urls) URL.revokeObjectURL(item); urls = []; },
    get state() { return state; },
  };
}
