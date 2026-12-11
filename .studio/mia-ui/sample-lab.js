// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab (#39): a track-based workspace for recorded audio. The original take or Recording, its edited sequence
// and every transformation of them are lanes under one time ruler (lab-timeline.js); a compact header carries the
// primary actions (Record, Import, Transform, Keep or Save, Add to Studio); the shared inspector shows the selected
// lane's properties and the forms of the chosen action; the shared transport plays one lane at a time.
//
// Lanes are page-local experiments (lab-lanes.js), never Studio Tracks. Nothing is written until the artist keeps a
// take, saves a named Sample or adds material to Studio, each through the existing Core operations with their
// ownership checks and exact revisions. Analysis and transformation run only when asked for.
import {escape, icon, token as designToken} from "/ui.js";
import {createAcousticEvidence} from "/acoustic-evidence.js";
import {createTakeRecorder, dbfs, hasUnkeptTake} from "/take-recorder.js";
import {movePlacement, placementOf} from "/capture-placement.js";
import {LIMIT_SECONDS, createMelodyHandoff, defaultInclude, included, listenSamples, melodyModules, summary as melodySummary,
  table as melodyTable, transcribe as transcribeMelody} from "/melody-notes.js";
import {clock, createLabTimeline, dropDraft, hasUnsavedEdits, moveDraft} from "/lab-timeline.js";
import * as model from "/lab-lanes.js";
import * as edit from "/audio-edit.js";
import {describeTake, encodeWav, lightVariation} from "/mic-capture.js";

// A page reload or close would lose an unkept take, unsaved edits or lanes: ask first. Switching workspace keeps them.
let guarded = false;
const guardUnload = () => {
  if (guarded) return;
  guarded = true;
  window.addEventListener('beforeunload', event => { if (hasUnkeptTake() || hasUnsavedEdits()) { event.preventDefault(); event.returnValue = ''; } });
};
const EDITOR_SECONDS = 60;
// Derived lanes of each source, kept for this page across navigation: source key -> {lanes, saved}.
const sessions = new Map();
// The inspector belongs to the app shell; the newest Sample Lab owns its listeners.
let inspectorListeners = null;

const number = (name, label, value, extra = '') => `<label>${label} <input required name="${name}" type="number" step="1" min="0" value="${value}" ${extra}></label>`;
const text = (name, label) => `<label>${label} <input required name="${name}"></label>`;
const seconds = (frames, rate) => (frames / rate).toFixed(3);
const short = sha => (sha || '').slice(0, 12);
const stamp = () => new Date().toTimeString().slice(0, 5);
const assetRef = asset => ({id: asset.id, sha256: asset.sha256, frames: asset.frames, sample_rate: asset.sample_rate, name: asset.name});

// intent (#67): a voice take recorded against the song opens for one route ('edit', 'melody' or 'instrument'), with
// its chosen pass selected. playOnKeyboard(instrumentId): plays a sampled Instrument made here on the Keyboard.
export async function mountSampleLab(root, {op, token, projects, project, assetId, chooseProject, audition, openStudio, chart, transport, inspector, revealInspector = () => {},
  intent = null, playOnKeyboard = null}) {
  guardUnload();
  inspectorListeners?.abort();
  inspectorListeners = new AbortController();
  const listening = {signal: inspectorListeners.signal};
  root.innerHTML = `<div class="lab-shell">
    <div class="lab-header" role="toolbar" aria-label="Sample Lab">
      <label class="lab-field" title="Project"><span class="lab-field-name">Project</span><select name="owner"><option value="">Select a project</option>${projects.map(p =>
        `<option value="${escape(p.id)}" ${p.id === project ? 'selected' : ''}>${escape(p.title || p.id)}</option>`).join('')}</select></label>
      <label class="lab-field" title="Source audio"><span class="lab-field-name">Source</span><select name="source" data-lab-source></select></label>
      <span class="toolbar-divider"></span>
      <span class="lab-record-slot" data-take-recorder></span>
      <button type="button" data-lab="import" title="Register an authorized local audio file in this project">${icon('import')}<span>Import</span></button>
      <span class="toolbar-divider"></span>
      <button type="button" data-lab="transform" title="Derive a new lane from the selected lane: Audio to Sound or Audio to Melody">${icon('branch')}<span>Transform</span></button>
      <button type="button" data-lab="save"></button>
      <button type="button" data-lab="studio" title="Add the selected material to the project in Studio">${icon('send')}<span>Add to Studio</span></button>
    </div>
    <p role="status" class="lab-status muted" data-message></p>
    <section class="lab-timeline surface" data-lab-timeline hidden></section>
    <div data-lab-empty></div>
    <p class="quiet lab-footnote" data-lab-footnote hidden>Lanes, edits and previews live in this page: they survive switching project or workspace, and reloading or closing the page discards them (Mia asks first). Keep, Save and Add to Studio are the only actions that write.</p>
  </div>`;
  const message = root.querySelector('[data-message]'), owner = root.querySelector('[name=owner]');
  const sourceSelect = root.querySelector('[data-lab-source]'), empty = root.querySelector('[data-lab-empty]');
  const say = value => { message.textContent = value || ''; };

  const upload = async (blob, filename, rights, name) => {
    const response = await fetch('/api/audio-import?' + new URLSearchParams({project: owner.value}), {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': (await token).token,
        'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename, rights, ...(name ? {name} : {})}))}, body: blob});
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    return data.result;
  };
  const decodeAudio = async (query, rate) => {
    const response = await fetch('/audio?' + new URLSearchParams(query));
    if (!response.ok) throw Error('The selected audio could not be read.');
    const decoded = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await response.arrayBuffer());
    const samples = new Float32Array(decoded.length);
    for (let c = 0; c < decoded.numberOfChannels; c++) { const data = decoded.getChannelData(c); for (let i = 0; i < data.length; i++) samples[i] += data[i] / decoded.numberOfChannels; }
    return {samples, sampleRate: decoded.sampleRate};
  };

  // Decoded audio with its channels kept apart (a stereo Instrument realization for the monitor deck).
  const decodeChannels = async (query, rate) => {
    const response = await fetch('/audio?' + new URLSearchParams(query));
    if (!response.ok) throw Error('The realized audio could not be read.');
    const bytes = await response.arrayBuffer();
    const decoded = await new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes);
    return {channels: Array.from({length: decoded.numberOfChannels}, (_, c) => decoded.getChannelData(c).slice()), sampleRate: decoded.sampleRate, bytes: bytes.byteLength};
  };

  // ---- State.
  let rows = [], detail = null, active = null, take = null, busy = false, mode = null, file = null;
  let segments = null, measured = null, candidates = [], selectedMarker = null, selectedSegment = null, repeats = 2;
  let pendingSteps = [], route = 'sound', recipeOp = 'pitch-shift';
  let pendingIntent = intent, createdInstrument = null;
  // Where the open source was recorded against the song (#67), when it was, in this project.
  const placement = () => { const key = timeline.state()?.source.key; const value = key && placementOf(key); return value && value.project === owner.value ? value : null; };
  function placementFacts() {
    const value = placement();
    if (!value) return [];
    return [['Captured', `against the song at ${escape(value.label)} (beat ${value.anchor}): take frame ${value.zero.toFixed(1)} is that beat${value.offset ? `, adjusted ${value.offset > 0 ? '+' : ''}${value.offset} ms` : ''}`],
      ['Placed pass', `pass ${value.pass.index + 1}: frames ${value.pass.start}–${value.pass.end} (${clock(value.pass.start / value.sampleRate)}–${clock(value.pass.end / value.sampleRate)})`]];
  }
  // Applies a voice take's route once its source is open: the chosen pass is selected on the original.
  function applyIntent() {
    const value = placement();
    if (!pendingIntent || !value) return;
    const route_ = pendingIntent;
    timeline.select('source');
    timeline.setRange('source', value.pass.start, value.pass.end);
    if (route_ === 'melody') { mode = 'transform'; route = 'melody'; pendingIntent = null; say(`Pass ${value.pass.index + 1} is selected. Transcribe it on this device; Add notes then places them where you sang (${value.label}).`); }
    else if (route_ === 'instrument') {
      if (active?.kind === 'take') { mode = 'save'; say(`Pass ${value.pass.index + 1} is selected. Keep the take first; then the sampled Instrument is made from the pass.`); }
      else { mode = 'studio'; pendingIntent = null; say(`Pass ${value.pass.index + 1} is selected. Make a sampled Instrument of it below (choose its root key), then play it on the Keyboard.`); }
    } else { pendingIntent = null; say(`Pass ${value.pass.index + 1} is selected. Edits make an edited sequence; the Arrangement shows it at the same position.`); }
    drawHeader(); drawInspector();
  }
  const acoustic = createAcousticEvidence({op});
  const melody = createMelodyHandoff({op});
  const protectedProject = () => Boolean(detail?.protected);
  const writable = () => Boolean(detail && !detail.protected && detail.project.schema_version === 2);
  const session = () => {
    const key = timeline.source?.key;
    if (!key) return {lanes: [], saved: null};
    if (!sessions.has(key)) sessions.set(key, {lanes: [], saved: null});
    return sessions.get(key);
  };
  const derived = () => session().lanes;
  const findLane = id => derived().find(lane => lane.id === id) || null;

  const timeline = createLabTimeline(root.querySelector('[data-lab-timeline]'), {transport,
    onChange: () => { refreshLanes(); drawHeader(); drawInspector(); },
    onSelect: () => { mode = mode === 'import' ? mode : null; drawHeader(); drawInspector(); },
    onNote: (laneId, index) => {
      const lane = findLane(laneId);
      if (lane?.analysis) {
        lane.analysis.include.has(index) ? lane.analysis.include.delete(index) : lane.analysis.include.add(index);
        notesChanged(lane);
        refreshLanes();
        drawInspector();
      }
    }});

  // Tests only (#67): the timeline's state and an exact-frame range selection, as the Range tool makes one.
  globalThis.miaSampleLabProbe = Object.freeze({state: () => timeline.state(), setRange: (target, first, last) => timeline.setRange(target, first, last),
    placement: () => placement(), mode: () => mode, route: () => route});
  const recorder = createTakeRecorder(root.querySelector('[data-take-recorder]'), {
    onTake: next => {
      const previous = take;
      take = next;
      if (previous && previous !== next) { dropDraft(previous.key); sessions.delete(previous.key); }
      if (next && previous !== next) { active = {kind: 'take'}; openTake(next); }
      else if (!next && active?.kind === 'take') { active = null; timeline.setSource(null); }
    },
    onChange: () => {
      if (!root.isConnected) return;
      // The recorder's own outcomes (denied permission, a cancelled or failed recording, the take limit) go to the status line.
      if (recorder?.message) { say(recorder.message); recorder.clearMessage(); }
      drawSources(); drawHeader(); drawEmpty();
    },
    keep: keepTake,
  });

  function openTake(current) {
    timeline.setSource({key: current.key, kind: 'take', label: 'Microphone take', name: 'Microphone take', samples: current.samples,
      sampleRate: current.sampleRate, editable: true});
    refreshLanes();
    timeline.select(timeline.state()?.edited ? 'sequence' : 'source');
    drawAll();
    applyIntent();
  }
  async function openRecording(record) {
    active = {kind: 'recording', asset: record};
    segments = null; measured = null; candidates = []; selectedMarker = null; selectedSegment = null; pendingSteps = [];
    if (!record.rights.use) { timeline.setSource(null); drawAll(); return; }
    const [decoded, segmentData] = await Promise.all([decodeAudio({project: owner.value, audio_asset: record.id}, record.sample_rate),
      op('audio_segments', {project_id: owner.value, asset_id: record.id, expected: record.sha256})]);
    if (!root.isConnected || active?.asset !== record) return;
    segments = segmentData;
    timeline.setSource({key: `asset:${owner.value}:${record.id}:${record.sha256}`, kind: 'recording', label: record.name, name: record.name,
      samples: decoded.samples, sampleRate: decoded.sampleRate, asset: record, project: owner.value,
      url: '/audio?' + new URLSearchParams({project: owner.value, audio_asset: record.id}),
      editable: record.channels === 1 && record.frames <= EDITOR_SECONDS * record.sample_rate});
    refreshLanes();
    drawAll();
  }

  // Including or excluding a note changes the shared proposal of every Instrument variation: their prepared plans are
  // withdrawn and their Instrument previews follow (coalesced).
  function notesChanged(lane) {
    for (const item of derived()) if (item.analysis && item.analysis === lane.analysis) { item.plan = null; requestRealization(item); }
  }

  // ---- Lanes for the timeline.
  const keyOf = lane => lane.id === 'source' ? 'source' : lane.id === 'sequence' ? timeline.state()?.key : `${lane.id}:${lane.version || 0}`;
  const isStale = lane => model.stale([{id: 'source'}, {id: 'sequence'}, ...derived()], lane, keyOf);
  const laneName = id => id === 'source' ? (active?.kind === 'take' ? 'Microphone take' : active?.asset?.name || 'Original') : id === 'sequence' ? 'Edited sequence' : findLane(id)?.name || id;
  const sequenceShown = () => {
    const state = timeline.state();
    return Boolean(state?.source.editable && (state.edited || derived().some(lane => lane.parent === 'sequence') || session().saved));
  };
  function refreshLanes() {
    const state = timeline.state();
    if (!state) return;
    const rate = state.source.sampleRate, list = [{id: 'source', kind: 'source'}];
    if (sequenceShown()) list.push({id: 'sequence', kind: 'sequence', parent: 'source'});
    const all = model.ordered([...list, ...derived()]);
    const saved = session().saved;
    const describe = lane => {
      if (lane.id === 'source') return {...lane, name: laneName('source'), glyph: 'recording', family: 'f-audio', seconds: state.source.samples.length / rate,
        relation: active?.kind === 'take' ? 'Original take · in this page' : active?.asset?.category === 'recording' ? 'Original Recording · kept' : `Sample · ${active?.asset?.category || 'kept'}`,
        badge: active?.kind === 'take' ? 'Not kept' : '', badgeTone: active?.kind === 'take' ? 'warning' : '',
        title: 'The original audio. It never changes; edits and transformations are separate lanes.',
        markers: [...(segments?.markers || []).map(m => ({frame: m.frame, kind: 'marker', title: `Marker ${m.name || ''} · frame ${m.frame}`})),
          ...candidates.map(frame => ({frame, kind: 'candidate', title: 'Machine transient candidate (estimate)'}))],
        markerRate: active?.asset?.sample_rate || rate};
      if (lane.id === 'sequence') return {...lane, name: 'Edited sequence', glyph: 'slice', family: 'f-audio', seconds: state.seconds,
        relation: `${state.slices} ${state.slices === 1 ? 'slice' : 'slices'} of the original · sequence time`,
        badge: saved && saved.key === state.key ? `Saved · ${saved.asset.name}` : state.edited ? 'Not saved' : 'Unedited', badgeTone: saved && saved.key === state.key ? 'good' : ''};
      const stale = isStale(lane), domain = model.timeDomain([{id: 'source'}, {id: 'sequence', kind: 'sequence', parent: 'source'}, ...derived()], lane.id);
      const base = {...lane, stale, relation: `${lane.kind === 'sound' ? model.ROUTES.sound : model.ROUTES.melody} · from ${laneName(lane.parent)}`, title: domain.text};
      if (lane.kind === 'sound') return {...base, glyph: 'waves', family: 'f-audio', badge: lane.busy ? 'Processing' : stale ? 'Earlier version' : lane.saved ? `Saved · ${lane.saved.name}` : lane.route === 'local' ? 'Listening only' : 'Preview',
        badgeTone: stale ? 'warning' : lane.saved ? 'good' : '', key: `${lane.id}:${lane.version || 0}`,
        media: () => lane.url ? {url: lane.url, frames: lane.samples.length, rate: lane.sampleRate, label: lane.name, offset: lane.offset || 0} : null,
        pcm: () => lane.samples ? {channels: [lane.samples], sampleRate: lane.sampleRate, offset: lane.offset || 0} : null,
        unavailable: 'This transformation is still being processed.'};
      if (lane.kind === 'melody') {
        const analysis = lane.analysis, result = analysis?.result;
        const sound = melodySound(lane);
        return {...base, glyph: 'pattern', family: 'f-intent', offset: lane.offset, seconds: lane.offset + (analysis?.seconds || lane.seconds || 0),
          // The header leads with what plays the notes, so the Instrument stays visible when the line is truncated.
          relation: `${sound.label}${sound.state && sound.state !== 'ready' ? ` (${sound.stateText})` : ''} · ${base.relation}`, title: `${sound.title} · ${domain.text}`,
          key: `${lane.id}:${sound.key}`, pcm: () => melodyPcm(lane), sound,
          notes: result?.notes || [], regions: result?.regions || [], contour: result?.contour || [], include: analysis?.include,
          busy: lane.state === 'analysing' ? `Transcribing on this device… ${Math.round(100 * (lane.progress || 0))}%` : '', progress: lane.progress,
          empty: result && !result.notes.length ? `No notes: ${result.reason || 'nothing held a clear pitch'}` : '',
          badge: lane.state === 'analysing' ? 'Transcribing' : lane.added ? 'Added to Studio' : stale ? 'Earlier version' : 'Proposed · not added',
          badgeTone: stale ? 'warning' : lane.added ? 'good' : 'proposal', media: () => melodyMedia(lane),
          unavailable: lane.state === 'analysing' ? 'Notes can be heard once the transcription is finished.' : sound.unavailable || 'This melody has no included notes to play.'};
      }
      if (lane.kind === 'evidence') {
        const items = lane.items, notes = items?.['note-candidates']?.observation?.result?.notes || [];
        return {...base, relation: `Detailed acoustic analysis · from ${laneName(lane.parent)}`, glyph: 'observe', family: 'f-intent', offset: lane.offset,
          seconds: lane.offset + lane.seconds, listenable: false, monitorReason: 'Core estimates: nothing to hear', busy: lane.state === 'analysing' ? lane.progressText || 'Analysing in Core…' : '',
          notes: notes.map((n, index) => ({index, key: n.pitch_midi, onset: n.onset, offset: n.offset, name: `MIDI ${n.pitch_midi}`, flags: []})),
          contour: items?.['pitch-contour']?.observation?.result?.contour?.points || [], onsets: (items?.onsets?.observation?.result?.onsets || []).map(o => o.seconds),
          badge: lane.state === 'analysing' ? 'Analysing' : 'Estimates', badgeTone: 'proposal'};
      }
      return base;
    };
    timeline.setLanes(all.map(describe).map(lane => ({...lane, peaks: lane.peaks})));
  }
  // ---- What a melody lane sounds like (#43): the quick reference tone on this device, or an actual Instrument
  // realized offline by Core (melody_audition). The note proposal is shared and never changed by either.
  const includedKey = lane => lane.analysis ? [...lane.analysis.include].sort((a, b) => a - b).join(',') : '';
  const auditionSettings = lane => ({transpose: Number(lane.settings?.transpose || 0), velocity: lane.settings?.velocity ?? null});
  // The realization the lane's current choices ask for: the notes, the Instrument identity and the audition settings.
  function wantedKey(lane) {
    const {transpose, velocity} = auditionSettings(lane);
    return [lane.analysis?.key || '', includedKey(lane), transpose, velocity ?? 'performed', lane.sound?.kind === 'instrument' ? `${lane.sound.ref.source}:${lane.sound.ref.id}:${lane.sound.digest}` : 'reference'].join('|');
  }
  function melodySound(lane) {
    const chosen = lane.sound?.kind === 'instrument' ? lane.sound : null;
    const {transpose, velocity} = auditionSettings(lane);
    const settings = [transpose ? `octave ${transpose > 0 ? '+' : ''}${transpose}` : '', velocity ? `velocity ${velocity}` : ''].filter(Boolean).join(', ');
    if (!chosen) return {kind: 'reference', label: 'Reference tone', key: `reference|${includedKey(lane)}|${transpose}|${velocity ?? 'p'}`, state: 'ready',
      title: `Quick reference tone on this device (not an Instrument)${settings ? `, ${settings}` : ''}`};
    const realization = lane.realization, current = realization?.wanted === wantedKey(lane);
    // A change waiting for its (coalesced) request counts as pending: the earlier preview stays heard until the new one is ready.
    const scheduled = !current && realizeTimers.has(lane.id);
    const state = !realization ? (scheduled ? 'pending' : 'needed') : realization.status === 'pending' || scheduled ? 'pending'
      : realization.status === 'failed' && current ? 'failed' : current ? 'ready' : 'stale';
    const earlier = realization?.status === 'ready' ? realization : realization?.previous;
    const held = state === 'pending' && earlier?.status === 'ready' ? earlier : null;
    const stateText = {needed: 'preview not rendered', pending: held ? 'rendering… earlier preview heard' : 'rendering…', failed: 'preview failed', stale: 'earlier preview'}[state] || '';
    if (held) return {kind: 'instrument', label: chosen.name, state, stateText, settings, held,
      key: `instrument|${held.result.key}`, title: `${chosen.name}: the earlier preview plays until the new one is ready`, unavailable: ''};
    return {kind: 'instrument', label: chosen.name, state, stateText, settings,
      key: state === 'ready' ? `instrument|${realization.result.key}` : `instrument|${state}|${wantedKey(lane)}`,
      title: `${chosen.name} (${chosen.collection}, ${chosen.engine}) realized offline by Core${settings ? `, ${settings}` : ''}`,
      unavailable: state === 'ready' ? '' : state === 'pending' ? `The ${chosen.name} preview is still rendering.` : state === 'failed' ? `The ${chosen.name} preview failed: ${realization.error}`
        : state === 'stale' ? `The ${chosen.name} preview is from earlier notes or settings: render it again to hear this version.` : `Render the ${chosen.name} preview first.`};
  }
  function referenceSamples(lane) {
    const analysis = lane.analysis;
    if (!analysis || !melodyModules()) return null;
    const {transpose, velocity} = auditionSettings(lane), key = `${includedKey(lane)}|${transpose}|${velocity ?? 'p'}`;
    if (lane.notesAudio?.key !== key) {
      if (lane.notesAudio?.url) URL.revokeObjectURL(lane.notesAudio.url);
      const notes = analysis.result.notes.filter(n => analysis.include.has(n.index)).map(n => velocity ? {...n, velocity} : n);
      const samples = melodyModules().transcriber.renderNotes(notes, {sampleRate: analysis.sampleRate, seconds: analysis.seconds, transpose,
        reference: analysis.result.reference_hz});
      lane.notesAudio = {key, samples, url: null};
    }
    return lane.notesAudio;
  }
  function melodyPcm(lane) {
    const sound = melodySound(lane);
    if (sound.kind === 'instrument') {
      const realization = sound.held || (sound.state === 'ready' ? lane.realization : null);
      return realization?.channels ? {channels: realization.channels, sampleRate: realization.sampleRate, offset: lane.offset} : null;
    }
    const audio = referenceSamples(lane);
    return audio && audio.samples.length ? {channels: [audio.samples], sampleRate: lane.analysis.sampleRate, offset: lane.offset} : null;
  }
  function melodyMedia(lane) {
    const sound = melodySound(lane);
    if (sound.kind === 'instrument') {
      const realization = sound.held || (sound.state === 'ready' ? lane.realization : null);
      if (!realization) return null;
      const result = realization.result;
      return {url: '/audio?' + new URLSearchParams(result.audio), frames: result.frames, rate: result.sample_rate, label: `${lane.name} · ${sound.label}`, offset: lane.offset};
    }
    const audio = referenceSamples(lane);
    if (!audio) return null;
    audio.url ||= URL.createObjectURL(encodeWav(describeTake({sampleRate: lane.analysis.sampleRate, samples: audio.samples})));
    return {url: audio.url, frames: audio.samples.length, rate: lane.analysis.sampleRate, label: `${lane.name} · reference tone`, offset: lane.offset};
  }

  // ---- Actual Instruments for a melody (#43): listed by Core with exact identities and diagnostics, realized offline
  // on an explicit choice, coalesced while settings change. A newer request supersedes an older one; a cancelled or
  // superseded result is discarded, so a stale preview never replaces the current choice.
  let instrumentList = null, instrumentFilter = '';
  async function loadInstruments(force = false) {
    if (!owner.value) { instrumentList = null; return null; }
    if (!force && instrumentList?.project === owner.value && !instrumentList.error) return instrumentList;
    try {
      const result = await op('melody_instruments', {project_id: owner.value});
      instrumentList = {project: owner.value, revision: result.revision, rows: result.instruments, limits: result.limits};
    } catch (error) { instrumentList = {project: owner.value, rows: [], error: error.message}; }
    return instrumentList;
  }
  const instrumentRow = ref => instrumentList?.rows.find(row => row.source === ref.source && row.id === ref.id) || null;
  const realizeTimers = new Map();
  function chooseSound(lane, value) {
    if (!value || value === 'reference') {
      lane.sound = {kind: 'reference'};
      clearTimeout(realizeTimers.get(lane.id));
      realizeTimers.delete(lane.id);
      if (lane.realization?.status === 'pending') lane.realization = lane.realization.previous || null;
      refreshLanes();
      return 'The melody plays the quick reference tone. The Instrument preview stays identified as earlier until you choose it again.';
    }
    const [source, ...rest] = value.split(':'), ref = {source, id: rest.join(':')};
    const row = instrumentRow(ref);
    if (!row) throw new Error('This Instrument is no longer listed. Choose again.');
    if (!row.available) throw new Error(`${row.name} ${row.reason}.`);
    lane.sound = {kind: 'instrument', ref, name: row.name, engine: row.engine, collection: row.collection, digest: row.digest, cached: row.cached};
    // Add to Studio starts from the auditioned Instrument when it belongs to the project (a new Track playing it).
    if (source === 'project' && !lane.plan && !lane.added) lane.settings = {...(lane.settings || {}), target: `instrument:${row.instrument_id}`};
    requestRealization(lane, 0);
    refreshLanes();
    return `Rendering ${row.name} offline in Core… The notes are not transcribed again.`;
  }
  function requestRealization(lane, delay = 400) {
    clearTimeout(realizeTimers.get(lane.id));
    if (lane.sound?.kind !== 'instrument' || !lane.analysis) return;
    realizeTimers.set(lane.id, setTimeout(() => { realizeTimers.delete(lane.id); void realize(lane); }, delay));
  }
  async function realize(lane) {
    const wanted = wantedKey(lane);
    if (lane.realization?.wanted === wanted && lane.realization.status !== 'failed') return;
    const notes = included(lane.analysis).map(n => ({key: n.key, onset: n.onset, offset: n.offset, velocity: n.velocity ?? null}));
    const previous = lane.realization?.status === 'ready' ? lane.realization : lane.realization?.previous || null;
    const job = {wanted, status: 'pending', started: performance.now(), previous, instrument: lane.sound.name};
    lane.realization = job;
    refreshLanes();
    if (lane.id === timeline.state()?.lane) drawInspector();
    if (!notes.length) { Object.assign(job, {status: 'failed', error: 'Include at least one note.'}); refreshLanes(); return; }
    try {
      const {transpose, velocity} = auditionSettings(lane);
      performance.mark('mia-melody-audition-start');
      const result = await op('melody_audition', {project_id: owner.value, instrument: lane.sound.ref, notes, transpose,
        ...(velocity ? {velocity} : {}), ...(lane.sound.digest ? {expected: lane.sound.digest} : {})});
      if (lane.realization !== job || !findLane(lane.id)) return;
      const decoded = await decodeChannels(result.audio, result.sample_rate);
      if (lane.realization !== job || !findLane(lane.id)) return;
      performance.mark('mia-melody-audition-ready');
      Object.assign(job, {status: 'ready', result, channels: decoded.channels, sampleRate: decoded.sampleRate, previous: null,
        elapsed: Math.round(performance.now() - job.started)});
      say(`${result.instrument.name} preview ${result.reused ? 'reused (identical realization)' : `rendered in ${result.render_seconds.toFixed(2)} s`}. The notes were not transcribed again.`);
    } catch (error) {
      if (lane.realization !== job) return;
      Object.assign(job, {status: 'failed', error: error.message});
      // An Instrument that changed since it was chosen is listed again, so the choice shows its current state.
      if (/changed since it was chosen|no Instrument/.test(error.message)) await loadInstruments(true);
      say(`The ${job.instrument} preview failed: ${error.message}`);
    }
    refreshLanes();
    drawHeader();
    if (lane.id === timeline.state()?.lane) drawInspector();
  }
  function cancelRealization(lane) {
    const waiting = realizeTimers.has(lane.id);
    clearTimeout(realizeTimers.get(lane.id));
    realizeTimers.delete(lane.id);
    if (lane.realization?.status !== 'pending') { if (waiting) refreshLanes(); return waiting ? 'Preview request cancelled. Nothing was written.' : ''; }
    lane.realization = lane.realization.previous || null;
    refreshLanes();
    return 'Preview cancelled: its result will be discarded. Nothing was written.';
  }
  // A second realization of the same note proposal on another Instrument: no transcription, the same notes.
  function addVariation(lane) {
    const id = model.nextId(), family = derived().filter(item => item.analysis === lane.analysis).length + 1;
    const copy = {id, kind: 'melody', parent: lane.parent, parentKey: lane.parentKey, offset: lane.offset, seconds: lane.seconds, state: 'ready',
      analysis: lane.analysis, name: `${lane.name.replace(/ · variation \d+$/, '')} · variation ${family}`, provenance: lane.provenance, created: Date.now(),
      variantOf: lane.variantOf || lane.id, settings: {...(lane.settings || {}), target: lane.settings?.target || ''}, sound: {kind: 'reference'}};
    session().lanes = model.add(derived(), copy);
    refreshLanes();
    timeline.select(id);
    return `Added ${copy.name}: the same notes as ${lane.name}, ready for another Instrument. Including or excluding a note changes both.`;
  }

  // The audio of a lane, for transformations: samples, rate, the Core recipe that reproduces it (or null when it
  // exists only in the page), its position on the ruler, and a provenance sentence.
  // A time range on the ruler (#43) selects the passage of the chosen lane that lies under it, in that lane's own frames.
  const spanFrames = (span, offset, rate, length) => {
    if (!span) return null;
    const first = Math.max(0, Math.round((span.start - offset) * rate)), last = Math.min(length, Math.round((span.end - offset) * rate));
    if (last - first < 2) throw new Error(`The time range ${clock(span.start)}–${clock(span.end)} does not cover this lane's audio. Move the range or choose another lane.`);
    return [first, last];
  };
  function laneAudio(id) {
    const state = timeline.state();
    if (!state) throw new Error('Open a source first.');
    const rate = state.source.sampleRate, asset = active?.kind === 'recording' ? active.asset : null, span = state.span;
    if (id === 'source') {
      const selection = state.selection;
      const range = selection?.kind === 'range' && (selection.lane === 'source' || !state.edited) ? [selection.first, Math.min(selection.last, state.source.samples.length)]
        : spanFrames(span, 0, rate, state.source.samples.length);
      const [first, last] = range || [0, state.source.samples.length];
      return {samples: state.source.samples.subarray(first, last), sampleRate: rate, offset: first / rate, key: 'source',
        spec: asset ? {asset: assetRef(asset), start: first, end: last, steps: []} : null,
        label: range ? `${laneName('source')} ${clock(first / rate)}–${clock(last / rate)}` : laneName('source'),
        provenance: asset ? `Recording ${asset.name} (${asset.id}, sha256 ${short(asset.sha256)}, frames ${first}–${last})`
          : `a microphone take that was not kept (${seconds(last - first, rate)} s${range ? `, ${clock(first / rate)}–${clock(last / rate)}` : ''})`};
    }
    if (id === 'sequence') {
      const describe = `${state.slices} ${state.slices === 1 ? 'slice' : 'slices'}, ${state.seconds.toFixed(3)} s, edge fades ${(state.fadeFrames / rate * 1000).toFixed(1)} ms`;
      const whole = state.assembled(), part = spanFrames(span, 0, rate, whole.length);
      const [first, last] = part || [0, whole.length];
      const within = part ? `, sequence time ${clock(first / rate)}–${clock(last / rate)}` : '';
      // A range of the edited sequence is the sequence step followed by a Core trim of exactly those frames.
      return {samples: part ? whole.subarray(first, last) : whole, sampleRate: rate, offset: first / rate, key: state.key,
        label: part ? `Edited sequence ${clock(first / rate)}–${clock(last / rate)}` : 'Edited sequence',
        spec: asset ? {asset: assetRef(asset), start: 0, end: asset.frames, steps: [state.step(), ...(part ? [{op: 'trim', start: first, end: last}] : [])]} : null,
        provenance: asset ? `an Audio Editor sequence of Recording ${asset.name} (${asset.id}, sha256 ${short(asset.sha256)}; ${describe}${within})`
          : `an Audio Editor sequence of a microphone take that was not kept (${describe}${within})`};
    }
    const lane = findLane(id);
    if (!lane || lane.kind !== 'sound') throw new Error('Select a lane with audio: the original, the edited sequence or an Audio to Sound result.');
    if (!lane.samples) throw new Error('This lane is still being processed.');
    const part = spanFrames(span, lane.offset || 0, lane.sampleRate, lane.samples.length);
    if (!part) return {samples: lane.samples, sampleRate: lane.sampleRate, offset: lane.offset, key: `${lane.id}:${lane.version || 0}`, label: lane.name, spec: lane.spec,
      provenance: `${lane.name} (${lane.describe}) of ${lane.provenance}`};
    const [first, last] = part;
    if (lane.spec?.steps.some(item => item.op === 'resample')) throw new Error('This lane changes its sample rate, so a time range of it cannot be reproduced exactly in Core. Transform the whole lane, or a range of its source.');
    const seconds_ = `${clock(first / lane.sampleRate)}–${clock(last / lane.sampleRate)} of the lane`;
    return {samples: lane.samples.subarray(first, last), sampleRate: lane.sampleRate, offset: (lane.offset || 0) + first / lane.sampleRate,
      key: `${lane.id}:${lane.version || 0}`, label: `${lane.name} ${clock((lane.offset || 0) + first / lane.sampleRate)}–${clock((lane.offset || 0) + last / lane.sampleRate)}`,
      spec: lane.spec ? model.chain(lane.spec, [{op: 'trim', start: first, end: last}]) : null,
      provenance: `${seconds_} ${lane.name} (${lane.describe}) of ${lane.provenance}`};
  }

  // ---- Transformations: each result is a new lane below its source; the source never changes.
  async function addSound(parentId, {steps = null, variation = null}) {
    const parent = laneAudio(parentId);
    const id = model.nextId();
    const base = {id, kind: 'sound', parent: parentId, parentKey: parent.key, offset: parent.offset, provenance: parent.provenance, created: Date.now()};
    if (variation) {
      if (variation.playbackRate !== 1 && !(variation.playbackRate >= .25 && variation.playbackRate <= 4)) throw new Error('Playback rate must be between 0.25 and 4.');
      const varied = lightVariation(describeTake({sampleRate: parent.sampleRate, samples: parent.samples}), variation);
      const parts = [variation.gainDb ? `${variation.gainDb > 0 ? '+' : ''}${variation.gainDb} dB` : '', variation.fadeIn ? `fade in ${variation.fadeIn} s` : '',
        variation.fadeOut ? `fade out ${variation.fadeOut} s` : '', variation.playbackRate !== 1 ? `rate ×${variation.playbackRate}` : ''].filter(Boolean);
      const lane = {...base, route: 'local', variation, describe: `quick variation: ${parts.join(', ') || 'unchanged'}`, name: `Variation · ${parts[0] || 'unchanged'}`,
        samples: varied.samples, sampleRate: parent.sampleRate, peaks: edit.peaks(varied.samples), seconds: varied.samples.length / parent.sampleRate,
        url: URL.createObjectURL(encodeWav(varied)), from: {samples: parent.samples, sampleRate: parent.sampleRate}, version: 0};
      session().lanes = model.add(derived(), lane);
      refreshLanes();
      timeline.select(id);
      return `Quick variation added as a lane for listening. It exists only in this page.`;
    }
    if (!parent.spec) throw new Error('Keep the take first: Core recipes (pitch shift, time stretch, reverse and more) run on a kept Recording.');
    const spec = model.chain(parent.spec, steps);
    const lane = {...base, route: 'core', steps, spec, busy: true, describe: steps.map(model.describeStep).join(' → '),
      name: steps.map(model.describeStep).join(' → '), sampleRate: parent.sampleRate, seconds: parent.samples.length / parent.sampleRate};
    session().lanes = model.add(derived(), lane);
    refreshLanes();
    timeline.select(id);
    try {
      const result = await op('audio_transform', {project_id: owner.value, asset_id: spec.asset.id, expected: spec.asset.sha256,
        recipe: {start: spec.start, end: spec.end, steps: spec.steps}});
      if (!findLane(id)) return 'Preview cancelled.';
      const decoded = await decodeAudio(result.audio, spec.asset.sample_rate);
      if (!findLane(id)) return 'Preview cancelled.';
      Object.assign(lane, {busy: false, samples: decoded.samples, sampleRate: decoded.sampleRate, peaks: edit.peaks(decoded.samples),
        seconds: decoded.samples.length / decoded.sampleRate, url: '/audio?' + new URLSearchParams(result.audio), sha256: result.sha256});
      refreshLanes();
      return `Preview added as a lane: ${lane.name}. Nothing was saved; Save as Sample keeps it.`;
    } catch (error) {
      session().lanes = derived().filter(item => item.id !== id);
      refreshLanes();
      throw error;
    }
  }
  // Adjusts a quick variation in place (#43): a deliberate change of the lane's own listening settings, recomputed on the
  // device from the audio it was made from. A playing combination swaps only this lane's audio.
  function adjustVariation(lane, variation) {
    if (lane.route !== 'local' || !lane.from) throw new Error('Only quick variations can be adjusted here; Core recipes make a new preview lane.');
    if (!(variation.playbackRate >= .25 && variation.playbackRate <= 4)) throw new Error('Playback rate must be between 0.25 and 4.');
    const varied = lightVariation(describeTake({sampleRate: lane.from.sampleRate, samples: lane.from.samples}), variation);
    const parts = [variation.gainDb ? `${variation.gainDb > 0 ? '+' : ''}${variation.gainDb} dB` : '', variation.fadeIn ? `fade in ${variation.fadeIn} s` : '',
      variation.fadeOut ? `fade out ${variation.fadeOut} s` : '', variation.playbackRate !== 1 ? `rate ×${variation.playbackRate}` : ''].filter(Boolean);
    if (lane.url?.startsWith('blob:')) URL.revokeObjectURL(lane.url);
    Object.assign(lane, {variation, describe: `quick variation: ${parts.join(', ') || 'unchanged'}`, name: `Variation · ${parts[0] || 'unchanged'}`,
      samples: varied.samples, peaks: edit.peaks(varied.samples), seconds: varied.samples.length / lane.sampleRate,
      url: URL.createObjectURL(encodeWav(varied)), version: (lane.version || 0) + 1});
    refreshLanes();
    return `Variation updated (version ${lane.version}). ${timeline.audibleLane ? 'The combination keeps playing; only this lane changed.' : ''}`.trim();
  }
  async function addMelody(parentId) {
    const parent = laneAudio(parentId), seconds_ = parent.samples.length / parent.sampleRate;
    if (seconds_ > LIMIT_SECONDS + 1e-6) throw new Error(`Audio to Melody transcribes at most ${LIMIT_SECONDS} s; this lane is ${seconds_.toFixed(2)} s. Select a shorter range on the original.`);
    const id = model.nextId();
    // A take recorded against the song (#67): the lane's audio keeps its frames on the take, so its notes can be placed
    // where they were sung. A transformation that changes length or rate (a Core recipe) loses that alignment.
    const captured = placement(), aligned = captured && (parentId === 'source' || parentId === 'sequence' || findLane(parentId)?.route === 'local' && findLane(parentId)?.variation?.playbackRate === 1);
    const lane = {id, kind: 'melody', parent: parentId, parentKey: parent.key, offset: parent.offset, seconds: seconds_, state: 'analysing', progress: 0,
      name: `Melody · ${stamp()}`, provenance: parent.provenance, created: Date.now(),
      placement: aligned ? {anchor: captured.anchor, zero: captured.zero, sampleRate: captured.sampleRate, label: captured.label, timing: captured.timing} : null};
    session().lanes = model.add(derived(), lane);
    refreshLanes();
    timeline.select(id);
    const job = transcribeMelody({samples: parent.samples, sampleRate: parent.sampleRate, onProgress: value => {
      lane.progress = value;
      if (findLane(id)) { refreshLanes(); const meter = inspector.querySelector('[data-melody-progress]'); if (meter) meter.value = value; }
    }});
    lane.job = job;
    try {
      const result = await job.done;
      lane.job = null;
      if (!findLane(id)) return '';
      lane.analysis = {key: `${id}:${parent.key}`, samples: parent.samples.slice(), sampleRate: parent.sampleRate, seconds: seconds_, result,
        include: defaultInclude(result), provenance: {text: parent.provenance}};
      lane.state = 'ready';
      await melody.refresh(owner.value).catch(() => {});
      refreshLanes();
      drawHeader();
      drawInspector();
      return result.status === 'ok' ? `Proposed notes added as a lane below ${laneName(parentId)}. Nothing was written.` : `${result.reason} Nothing was written.`;
    } catch (error) {
      lane.job = null;
      session().lanes = derived().filter(item => item.id !== id);
      refreshLanes();
      drawHeader();
      drawInspector();
      throw error;
    }
  }
  async function addEvidence() {
    const state = timeline.state(), asset = active?.asset;
    if (active?.kind !== 'recording' || !asset) throw new Error('Detailed acoustic analysis runs on a kept Recording.');
    const region = state.region && state.selection?.kind === 'range' ? state.region : [0, asset.frames];
    const id = model.nextId();
    const lane = {id, kind: 'evidence', parent: 'source', parentKey: 'source', region, offset: region[0] / asset.sample_rate,
      seconds: (region[1] - region[0]) / asset.sample_rate, state: 'analysing', name: 'Acoustic analysis (pYIN)', created: Date.now()};
    session().lanes = model.add(derived(), lane);
    refreshLanes();
    timeline.select(id);
    try {
      const done = await acoustic.analyse({owner: owner.value, asset, selection: region, progress: value => { lane.progressText = value; say(value); refreshLanes(); }});
      lane.items = acoustic.current({owner: owner.value, asset, selection: region});
      lane.state = 'ready';
      if (findLane(id)) { refreshLanes(); drawHeader(); drawInspector(); }
      return done;
    } catch (error) {
      session().lanes = derived().filter(item => item.id !== id);
      refreshLanes();
      drawHeader();
      drawInspector();
      throw error;
    }
  }
  function removeLane(id) {
    const lane = findLane(id);
    session().lanes = model.remove(derived(), id);
    lane?.job?.cancel();
    clearTimeout(realizeTimers.get(id));
    if (lane?.url?.startsWith('blob:')) URL.revokeObjectURL(lane.url);
    if (lane?.notesAudio) URL.revokeObjectURL(lane.notesAudio.url);
    if (timeline.audibleLane === id && transport.active()) transport.toggle();
    timeline.select(lane?.parent || 'source');
    refreshLanes();
  }

  // ---- Keeping and saving.
  async function keepTake({blob, filename, name, rights, take: kept, sequenceName}) {
    if (busy) throw Error('Wait for the current Sample Lab action to finish.');
    const state = timeline.state(), edits = state?.source.key === kept.key ? state : null;
    const record = await upload(blob, filename, rights, name);
    const assetKey = `asset:${owner.value}:${record.id}:${record.sha256}`;
    // The take's edits and lanes continue on the kept Recording, whose audio is the take in the PCM24 working encoding.
    moveDraft(kept.key, assetKey);
    movePlacement(kept.key, assetKey);
    if (sessions.has(kept.key)) { sessions.set(assetKey, sessions.get(kept.key)); sessions.delete(kept.key); }
    let failure = null, text = '';
    await send(async () => {
      rows = await op('audio_list', {project_id: owner.value});
      await openRecording(rows.find(row => row.id === record.id) || record);
      if (edits?.edited && sequenceName) {
        try { return 'Take kept as a private project Recording. ' + (await saveSequence(sequenceName)).text; }
        catch (error) { failure = error; }
      }
      text = failure ? `Take kept as a private project Recording, but the edited sequence was not saved: ${failure.message} The edits remain in their lane.`
        : 'Take kept as a private project Recording. Its original stays unchanged; transformations of it can now be saved as Samples.';
      return text;
    });
    mode = null;
    drawAll();
    // A route from the dock (#67) continues on the kept Recording, e.g. Create Instrument after keeping.
    applyIntent();
  }
  // Reproduces the edited sequence in Core as a named Sample and checks it against the page-local preview.
  async function saveSequence(name) {
    const state = timeline.state(), target = active.asset;
    const result = await op('audio_transform', {project_id: owner.value, asset_id: target.id, expected: target.sha256,
      recipe: {start: 0, end: target.frames, steps: [state.step()]}, name});
    const preview = state.assembled();
    const saved = await decodeAudio({project: owner.value, audio_asset: result.id}, target.sample_rate);
    let difference = saved.samples.length === preview.length ? 0 : Infinity;
    for (let i = 0; i < preview.length && difference < Infinity; i++) difference = Math.max(difference, Math.abs(saved.samples[i] - preview[i]));
    session().saved = {key: state.key, asset: result};
    timeline.markSaved();
    rows = await op('audio_list', {project_id: owner.value});
    refreshLanes();
    const verdict = difference <= 3e-7 ? 'It matches the edited preview within the PCM 24-bit encoding' : `Warning: it differs from the edited preview by up to ${difference.toFixed(7)}`;
    return {result, difference, text: `Saved Sample ${result.name} (${result.frames} frames). ${verdict}. The source stays unchanged.`};
  }
  async function saveLane(lane, name) {
    const spec = lane.spec;
    const result = await op('audio_transform', {project_id: owner.value, asset_id: spec.asset.id, expected: spec.asset.sha256,
      recipe: {start: spec.start, end: spec.end, steps: spec.steps}, name});
    lane.saved = result;
    rows = await op('audio_list', {project_id: owner.value});
    refreshLanes();
    return `Saved Sample ${result.name} (${result.frames} frames, sha256 ${short(result.sha256)}). Its recipe pins ${spec.asset.name} and every step; the source stays unchanged.`;
  }

  // ---- Busy work and messages.
  const send = async task => {
    if (busy) return;
    busy = true;
    const controls = [owner, sourceSelect, ...root.querySelectorAll('.lab-header button:not(:disabled)'), ...inspector.querySelectorAll('input:not(:disabled), select:not(:disabled), button:not(:disabled)')]
      .filter(control => !control.dataset.labCancel);
    for (const control of controls) control.disabled = true;
    say('Working…');
    try { say(await task() || ''); } catch (error) { say(error.message); }
    finally {
      busy = false;
      for (const control of controls) if (control.isConnected) control.disabled = false;
      drawHeader();
    }
  };

  // ---- Drawing.
  function drawAll() { drawSources(); drawHeader(); drawEmpty(); drawInspector(); }
  function drawSources() {
    const options = [];
    if (take) options.push(`<option value="take" ${active?.kind === 'take' ? 'selected' : ''}>Microphone take · not kept</option>`);
    for (const row of rows) options.push(`<option value="asset:${escape(row.id)}" ${active?.asset?.id === row.id ? 'selected' : ''}>${escape(row.name)} · ${escape(row.category)}</option>`);
    sourceSelect.innerHTML = `<option value="">${owner.value ? (rows.length || take ? 'Choose audio' : 'No audio yet') : 'Select a project first'}</option>${options.join('')}`;
    sourceSelect.disabled = !owner.value;
  }
  // What Keep / Save and Add to Studio do for the selected lane, or why they are unavailable.
  function intents() {
    const state = timeline.state(), laneId = state?.lane, lane = findLane(laneId);
    let save = {label: 'Save', enabled: false, why: 'Open a source to keep or save it.'};
    let studio = {enabled: false, why: 'Select a kept Recording, a saved Sample or finished notes to add them to Studio.'};
    if (!state) return {save, studio};
    const locked = protectedProject() ? 'This reference project is protected.' : '';
    // Everything in a take's session is page-local: keeping the take (and its edited sequence) is the one way to save.
    if (active?.kind === 'take') save = {label: 'Keep take', icon: 'keep', enabled: !locked, why: locked || 'Keep the take in the project, with its ownership declarations'};
    else if (laneId === 'sequence') {
      const saved = session().saved?.key === state.key;
      save = {label: saved ? 'Saved' : 'Save', icon: 'keep', enabled: !locked && !saved && state.edited, why: locked || (saved ? 'This edited sequence is saved.' : 'Save the edited sequence as a new immutable Sample')};
    } else if (laneId === 'source') {
      const range = state.selection?.kind === 'range' && (state.selection.lane === 'source' || !state.edited);
      save = {label: range ? 'Save range' : 'Kept', icon: 'keep', enabled: !locked && range && active.asset.rights.modify,
        why: locked || (range ? 'Extract the selected range as a new Sample' : 'This Recording is kept. Select a range to extract it as a Sample.')};
    } else if (lane?.kind === 'sound') {
      if (lane.route === 'local') save = {label: 'Save', icon: 'keep', enabled: false, why: 'Quick variations are for listening only. Keep the take and use a Core recipe to save a transformation.'};
      else save = {label: lane.saved ? 'Saved' : 'Save', icon: 'keep', enabled: !locked && !lane.saved && !lane.busy, why: locked || (lane.saved ? `Saved as ${lane.saved.name}` : 'Save this transformation as a new immutable Sample')};
    } else if (lane?.kind === 'melody') save = {label: 'Save', enabled: false, why: 'Proposed notes are kept by adding them to Studio.'};
    if (!writable()) studio = {enabled: false, why: protectedProject() ? 'This reference project is protected.' : 'Use an editable v2 project to add material to Studio.'};
    else if (laneId === 'source' && active?.kind === 'recording') studio = {enabled: active.asset.rights.use, why: 'Place the original (or its selected range) as an Audio Clip, or make a sampled Instrument'};
    else if (laneId === 'sequence' && session().saved?.key === state.key) studio = {enabled: true, why: 'Place the saved edited sequence or make an Instrument from it'};
    else if (lane?.kind === 'sound' && lane.saved) studio = {enabled: true, why: 'Place the saved Sample or make an Instrument from it'};
    else if (lane?.kind === 'melody' && lane.state === 'ready' && lane.analysis?.result.notes.length) studio = {enabled: true, why: 'Add the included notes to a Track'};
    else if (active?.kind === 'take') studio = {enabled: false, why: 'Keep the take first, then add it or its results to Studio.'};
    else if (laneId === 'sequence' || lane?.kind === 'sound') studio = {enabled: false, why: 'Save it as a Sample first.'};
    return {save, studio};
  }
  function drawHeader() {
    const state = timeline.state(), {save, studio} = intents();
    const saveButton = root.querySelector('[data-lab=save]'), studioButton = root.querySelector('[data-lab=studio]');
    const transformButton = root.querySelector('[data-lab=transform]'), importButton = root.querySelector('[data-lab=import]');
    saveButton.innerHTML = `${icon(save.icon || 'keep')}<span>${escape(save.label)}</span>`;
    saveButton.title = save.why;
    saveButton.disabled = busy || !save.enabled;
    studioButton.title = studio.why;
    studioButton.disabled = busy || !studio.enabled;
    const lane = findLane(state?.lane);
    const transformable = state && (state.lane === 'source' || state.lane === 'sequence' || lane?.kind === 'sound' && !lane.busy);
    transformButton.disabled = busy || !transformable;
    transformButton.title = transformable ? `Derive a new lane from ${state.span ? `the time range ${clock(state.span.start)}–${clock(state.span.end)} of ` : ''}${laneName(state.lane)}: Audio to Sound or Audio to Melody` : 'Select a lane with audio to transform it';
    importButton.disabled = busy || !owner.value || protectedProject();
    for (const [button, name] of [[transformButton, 'transform'], [saveButton, 'save'], [studioButton, 'studio'], [importButton, 'import']]) button.setAttribute('aria-expanded', String(mode === name));
    root.querySelector('[data-lab-footnote]').hidden = !state;
  }
  function drawEmpty() {
    if (!owner.value) { empty.innerHTML = '<section class="empty lab-empty"><h2>No project selected</h2><p>Select a project to record a take or open its recorded audio.</p></section>'; return; }
    if (timeline.state()) { empty.innerHTML = ''; return; }
    if (active?.kind === 'recording' && !active.asset.rights.use) { empty.innerHTML = `<section class="empty lab-empty"><h2>${escape(active.asset.name)}</h2><p>Playback and transformation need use permission for this audio. Its provenance is in the inspector.</p></section>`; return; }
    if (recorder.state === 'recording' || recorder.state === 'requesting') { empty.innerHTML = '<section class="empty lab-empty"><p>Recording… The take appears here as the original lane when you stop.</p></section>'; return; }
    empty.innerHTML = `<section class="empty lab-empty"><h2>Start with sound</h2>
      <p>Record a short whistle or hum, import an authorized file, or choose registered audio as the source. It becomes the original lane; edits and transformations appear as lanes below it on one time ruler.</p>
      ${rows.length ? `<p class="quiet">This project has ${rows.length} registered ${rows.length === 1 ? 'recording or sample' : 'recordings and samples'}: choose one under Source.</p>` : ''}</section>`;
  }

  // ---- The inspector: properties of the selected lane, and the forms of the chosen action.
  const facts = entries => `<dl class="lab-facts">${entries.filter(([, value]) => value !== '' && value != null).map(([term, value]) => `<dt>${escape(term)}</dt><dd>${value}</dd>`).join('')}</dl>`;
  const form = (action, content, label, extra = '') => `<form class="tools lab-form" data-sample-form="${action}" ${extra}>${content}<button>${label}</button></form>`;
  const disclosure = (summary, body, open = false) => body ? `<details class="lab-details" ${open ? 'open' : ''}><summary>${summary}</summary>${body}</details>` : '';
  function drawInspector() {
    if (!root.isConnected || !inspector) return;
    const active_ = document.activeElement, focus = inspector.contains(active_) ? (active_.name ? `[name="${active_.name}"]` : active_.dataset?.lab ? `[data-lab="${active_.dataset.lab}"]` : null) : null;
    const state = timeline.state();
    let body = '';
    if (mode === 'import') body = importPanel();
    else if (!owner.value) body = '<p class="quiet">Select a project to work with recorded audio.</p>';
    else if (!state) body = active?.kind === 'recording' ? recordingPanel(null) : `<p class="quiet">Record a take, import a file or choose a source. The inspector then shows the selected lane.</p>`;
    else {
      const laneId = state.lane, lane = findLane(laneId);
      if (mode === 'transform') body = transformPanel(state);
      else if (laneId === 'source') body = active?.kind === 'take' ? takePanel(state) : recordingPanel(state);
      else if (laneId === 'sequence') body = sequencePanel(state);
      else if (lane?.kind === 'sound') body = soundPanel(lane);
      else if (lane?.kind === 'melody') body = melodyPanel(lane);
      else if (lane?.kind === 'evidence') body = evidencePanel(lane);
    }
    inspector.innerHTML = `<div class="resize-handle" data-resize="inspector" title="Drag to resize inspector"></div>
      <div class="lab-inspector" data-lab-inspector><div class="inspector-label">Sample Lab</div>${body}
      <p role="status" class="muted" data-inspector-message></p></div>`;
    if (focus) inspector.querySelector(focus)?.focus({preventScroll: true});
  }
  function heading(title, kind, glyph, family = 'f-audio') {
    return `<div class="lab-inspector-head ${family}">${icon(glyph)}<div><h2>${escape(title)}</h2><p class="eyebrow">${escape(kind)}</p></div></div>`;
  }
  function takePanel(state) {
    const current = take, rate = current.sampleRate, warnings = [];
    if (current.silent) warnings.push('This take is silent. Check the microphone input or level, then record again.');
    if (current.clipped) warnings.push(`${current.clipped} samples reached full scale (clipping). Move away from the microphone or lower its input level.`);
    const edited = state.edited ? `${state.slices} ${state.slices === 1 ? 'slice' : 'slices'} · ${state.seconds.toFixed(3)} s` : null;
    return `${heading('Microphone take', 'Original · not kept', 'recording')}
      ${facts([['Length', `${(current.frames / rate).toFixed(2)} s`], ['Format', `${rate} Hz · mono`], ['Peak', dbfs(current.peak)], ['Input', escape(current.device || 'default microphone')],
        ['Lifetime', 'In this page until you keep or discard it'], ...placementFacts()])}
      ${warnings.map(value => `<p class="take-warning" role="alert">${escape(value)}</p>`).join('')}
      ${mode === 'save' || mode === 'keep' ? `<h3>Keep the take</h3>${recorder.keepForm({edited})}`
        : `<div class="tools"><button type="button" class="primary" data-lab="save">${icon('keep')}<span>Keep take…</span></button><button type="button" data-take="discard">Discard take</button></div>`}
      ${regionNote(state)}${monitorSection('source')}`;
  }
  // A sampled Instrument just made here can be played on the Arrangement's Keyboard (#67).
  function instrumentReady() {
    if (!createdInstrument || createdInstrument.project !== owner.value || !playOnKeyboard) return '';
    return `<div class="kb-added surface" data-lab-instrument-ready><p>Instrument ${escape(createdInstrument.name)} is in the project.</p>
      <div class="tools"><button type="button" class="primary" data-lab="play-instrument" data-value="${escape(createdInstrument.id)}">${icon('keys')}<span>Play it on the Keyboard</span></button></div></div>`;
  }
  function regionNote(state) {
    const selection = state.selection, rate = state.source.sampleRate;
    if (state.span && !(selection?.kind === 'range' && (selection.lane === 'source' || !state.edited))) return `<p class="quiet">Time range ${clock(state.span.start)}–${clock(state.span.end)} selected across lanes: Transform uses the part of the selected lane under it.</p>`;
    if (selection?.kind === 'range') return `<p class="quiet">Range ${clock(selection.first / rate)}–${clock(selection.last / rate)} selected on the ${selection.lane === 'source' ? 'original' : 'edited lane'}${selection.lane === 'source' || !state.edited ? ': Transform and Add to Studio use it.' : '.'}</p>`;
    return '';
  }
  function recordingPanel(state) {
    const asset = active.asset, rate = asset.sample_rate;
    const region = state?.region || [0, asset.frames];
    const provenance = disclosure('Provenance and permissions', `<dl>${Object.entries(asset.rights).map(([field, value]) =>
      `<dt>${escape(field.replaceAll('_', ' '))}</dt><dd>${escape(String(value))}</dd>`).join('')}</dl><p class="quiet">${escape(asset.id)} · sha256 ${escape(asset.sha256)}</p>`);
    const head = `${heading(asset.name, asset.category === 'recording' ? 'Original Recording · kept' : `${asset.category} · kept`, 'recording')}
      ${facts([['Length', `${seconds(asset.frames, rate)} s`], ['Format', `${rate} Hz · ${asset.channels === 1 ? 'mono' : 'stereo'}`], ['License', escape(asset.license)],
        ['Origin', asset.source_asset ? `Derived from ${escape(rows.find(row => row.id === asset.source_asset)?.name || asset.source_asset)}` : 'Imported or recorded'],
        ['Editing', state?.source.editable ? 'Edits make an edited sequence lane' : `Listening and transformation; editing opens mono audio up to ${EDITOR_SECONDS} s`], ...(state ? placementFacts() : [])])}`;
    if (!state) return head + provenance;
    if (mode === 'studio') return head + instrumentReady() + studioPanel(asset, region);
    if (mode === 'save') return head + `<h3>Save range as Sample</h3>${form('extract', `<label>Sample name <input name="name" maxlength="120" required value="${escape(asset.name)} · ${seconds(region[1] - region[0], rate)} s"></label>`, 'Save range as Sample')}
      <p class="quiet">Saves frames ${region[0]}–${region[1]} as a new immutable Sample with an empty recipe; the Recording stays unchanged.</p>`;
    const ready = asset.rights.use;
    return `${head}${regionNote(state)}
      ${form('region', number('start', 'Start frame', region[0], `max="${asset.frames}"`) + number('end', 'End frame', region[1], `max="${asset.frames}"`), 'Select range')}
      ${ready && segments ? disclosure('Markers and slices', segmentMarkup(region)) : ''}
      ${ready && segments ? disclosure('Loop and source tempo', loopMarkup(region)) : ''}
      ${monitorSection('source')}
      ${ready ? disclosure('Measurements', `${form('analyze', `<input type="hidden" name="start" value="${region[0]}"><input type="hidden" name="end" value="${region[1]}">
         <label>Transient sensitivity <input type="number" name="sensitivity" min=".01" max=".95" step=".01" value=".12"></label>`, 'Measure first 8 seconds of range')}
         ${measured ? `<p>Peak ${measured.peak.map(x => x.toFixed(3)).join(' / ')} · RMS ${measured.rms.map(x => x.toFixed(3)).join(' / ')} · spectral centroid ${measured.centroid?.toFixed(0) ?? 'unavailable'} Hz</p>
         <p>Transient candidates (frames) ${measured.candidate_frames.slice(0, 32).join(', ') || 'none'}.</p>${chart({profile: measured}, 'spectrogram')}${chart({profile: measured}, 'spectrum')}` : ''}`, Boolean(measured)) : ''}
      ${provenance}`;
  }
  function sequencePanel(state) {
    const rate = state.source.sampleRate, item = state.slice, saved = session().saved;
    const total = edit.length(state.sequence), gaps = total - state.sequence.placements.reduce((sum, p) => sum + p.end - p.start, 0);
    const asset = active?.kind === 'recording' ? active.asset : null, savedHere = saved?.key === state.key;
    let saving = '';
    if (asset && mode === 'save' && !savedHere) saving = `<h3>Save as Sample</h3>${form('save-sequence', `<label>Sample name <input name="name" maxlength="120" required value="${escape(asset.name)} · edited"></label>`, 'Save edited sequence as Sample')}
      <p class="quiet">Saving makes a new immutable Sample from this Recording and the exact slice order, gaps and fades; the Recording stays unchanged and these edits stay editable here.</p>`;
    else if (asset && mode === 'studio' && savedHere) saving = studioPanel(saved.asset, [0, saved.asset.frames]);
    else if (active?.kind === 'take') saving = `<p class="quiet">To keep the edited sequence, keep the take: the Keep form names the edited sequence, and Mia saves the original take and a Sample made from these edits.</p>
      <div class="tools"><button type="button" class="primary" data-lab="save">${icon('keep')}<span>Keep take…</span></button></div>`;
    return `${heading('Edited sequence', `Audio edit of ${laneName('source')} · page-local`, 'slice')}
      ${facts([['Slices', String(state.slices)], ['Length', clock(state.seconds)], ['Gaps', gaps > 0 ? `${(gaps / rate).toFixed(3)} s of silence` : 'none'],
        ['Time', 'Sequence time: positions follow the edits; shading on the original shows the regions used'], ['Saved', savedHere ? `${escape(saved.asset.name)} (sha256 ${short(saved.asset.sha256)})` : saved ? 'An earlier version was saved' : 'Not yet']])}
      ${item ? `<form class="tools lab-form" data-sample-form="slice-edit" aria-label="Selected slice"><span>Selected slice</span>
        <label>Source start (s) <input name="start" type="number" step="0.001" min="0" max="${seconds(state.sequence.frames, rate)}" value="${seconds(item.start, rate)}" required></label>
        <label>Source end (s) <input name="end" type="number" step="0.001" min="0" max="${seconds(state.sequence.frames, rate)}" value="${seconds(item.end, rate)}" required></label>
        <label>Position (s) <input name="at" type="number" step="0.001" min="0" value="${seconds(item.at, rate)}" required></label>
        <button>Apply</button></form>` : '<p class="quiet">Select a slice for exact source start, end and position.</p>'}
      ${regionNote(state)}
      ${monitorSection('sequence')}
      ${disclosure('Edge fades', `${form('fade', `<label>Edge fade (ms) <input name="fade" type="number" min="0" max="50" step="0.5" value="${state.fadeMs}" required></label>`, 'Set fades')}
        <p class="quiet">Each slice edge that is not a seamless continuation fades over this time to avoid clicks. The source regions stay exact; the fade belongs to the edited sequence.</p>`)}
      ${saving}${asset && !savedHere && mode !== 'save' ? `<div class="tools"><button type="button" data-lab="save" ${protectedProject() || !state.edited ? 'disabled' : ''}>${icon('keep')}<span>Save as Sample…</span></button></div>` : ''}
      ${savedHere && mode !== 'studio' ? `<div class="tools"><button type="button" data-lab="open-saved" data-value="${escape(saved.asset.id)}">Open ${escape(saved.asset.name)} as source</button></div>` : ''}`;
  }
  function ancestry(lane) {
    return model.lineage([{id: 'source'}, {id: 'sequence', parent: 'source'}, ...derived()], lane.id).map(item => escape(laneName(item.id))).join(' → ');
  }
  function staleNote(lane) {
    if (!isStale(lane)) return '';
    return `<p class="take-warning">Made from an earlier version of ${escape(laneName(lane.parent))}. It stays a valid alternative of that version and was not changed by later edits.</p>
      <div class="tools"><button type="button" data-lab="recompute" data-value="${escape(lane.id)}">${icon('restart')}<span>Make again from the current ${escape(laneName(lane.parent).toLowerCase())}</span></button></div>`;
  }
  function soundPanel(lane) {
    const domain = model.timeDomain([{id: 'source'}, {id: 'sequence', kind: 'sequence', parent: 'source'}, ...derived()], lane.id);
    const actions = lane.route === 'local'
      ? '<p class="quiet">A quick variation made in the page from audio that is not kept. It is for listening and comparing; keep the take and use a Core recipe to save a transformation.</p>'
      : lane.saved ? (mode === 'studio' ? studioPanel(lane.saved, [0, lane.saved.frames]) : `<p>Saved as <strong>${escape(lane.saved.name)}</strong> (sha256 ${short(lane.saved.sha256)}).</p>
        <div class="tools"><button type="button" data-lab="studio">${icon('send')}<span>Add to Studio…</span></button><button type="button" data-lab="open-saved" data-value="${escape(lane.saved.id)}">Open as source</button></div>`)
      : lane.busy ? `<div class="tools"><span>Processing in Core…</span><button type="button" data-lab="remove" data-lab-cancel="1" data-value="${escape(lane.id)}">Cancel</button></div>`
      : `<h3>Save as Sample</h3>${form('save-lane', `<input type="hidden" name="lane" value="${escape(lane.id)}"><label>Sample name <input name="name" maxlength="120" required value="${escape(laneName('source'))} · ${escape(lane.name)}"></label>`, 'Save as Sample', protectedProject() ? 'hidden' : '')}
        <p class="quiet">Saving runs the same recipe again in Core and registers an immutable Sample that pins its source and every step.</p>`;
    return `${heading(lane.name, `${model.ROUTES.sound} · ${lane.route === 'local' ? 'quick variation in the page' : 'Core recipe preview'}`, 'waves')}
      ${facts([['From', ancestry(lane)], ['Source', escape(lane.provenance || '')], ['Steps', escape(lane.describe)], ['Length', lane.samples ? clock(lane.seconds) : 'processing'], ['Time', escape(domain.text)],
        ['Recipe', lane.spec ? `${escape(lane.spec.asset.name)} frames ${lane.spec.start}–${lane.spec.end}, ${lane.spec.steps.length} ${lane.spec.steps.length === 1 ? 'step' : 'steps'}` : 'page-local, not reproducible in Core']])}
      ${staleNote(lane)}${lane.route === 'local' && lane.from ? adjustForm(lane) : ''}${actions}
      ${monitorSection(lane.id)}
      <div class="tools"><button type="button" data-lab="transform" ${lane.busy ? 'disabled' : ''}>${icon('branch')}<span>Transform this result…</span></button>
        <button type="button" data-lab="remove" data-value="${escape(lane.id)}" ${model.children(derived(), lane.id).length || lane.busy ? 'disabled title="Remove the lanes derived from this one first"' : ''}>${icon('delete')}<span>Remove lane</span></button></div>`;
  }
  // Temporary listening controls of a lane (#43): never part of the lane, its recipe, Save or Add to Studio.
  function monitorSection(laneId) {
    const row = timeline.monitorRows().find(item => item.id === laneId);
    if (!row || row.silentLane) return '';
    const db = row.db || 0;
    return disclosure(`Monitor · ${row.state === 'audible' ? 'in All lanes' : escape(row.reason)}`, `<div class="tools lab-monitor-controls">
      <label class="stem-knob">Monitor gain (dB) <input type="range" min="-24" max="6" step=".5" value="${db}" data-lab-gain="${escape(laneId)}"><output data-lab-gain-value>${db > 0 ? '+' : ''}${db}</output></label>
      <label class="choice"><input type="checkbox" data-lab-monitor="mute" data-lane="${escape(laneId)}" ${row.mute ? 'checked' : ''}> Mute</label>
      <label class="choice"><input type="checkbox" data-lab-monitor="solo" data-lane="${escape(laneId)}" ${row.solo ? 'checked' : ''}> Solo</label></div>
      <p class="quiet">Heard when the monitor plays All lanes. Temporary listening only: it changes nothing in the lane, Save or Add to Studio.</p>`);
  }
  function soundSection(lane) {
    const list = instrumentList?.project === owner.value ? instrumentList : null;
    if (!list) { void loadInstruments().then(() => { if (timeline.state()?.lane === lane.id) drawInspector(); }); }
    const sound = melodySound(lane), {transpose, velocity} = auditionSettings(lane);
    const chosen = lane.sound?.kind === 'instrument' ? lane.sound : null, row = chosen ? instrumentRow(chosen.ref) : null;
    const value = chosen ? `${chosen.ref.source}:${chosen.ref.id}` : 'reference';
    const match = item => !instrumentFilter || `${item.name} ${item.engine} ${item.collection}`.toLowerCase().includes(instrumentFilter.toLowerCase());
    const options = collection => (list?.rows || []).filter(item => item.collection === collection && (match(item) || `${item.source}:${item.id}` === value))
      .map(item => `<option value="${escape(`${item.source}:${item.id}`)}" ${`${item.source}:${item.id}` === value ? 'selected' : ''} ${item.available ? '' : 'disabled'}>${escape(item.name)} · ${escape(item.engine)}${item.available ? '' : ` — ${escape(item.reason)}`}</option>`).join('');
    const project = options('Project'), library = options('Shared library');
    const realization = lane.realization, result = realization?.status === 'ready' ? realization.result : sound.held?.result;
    let status = '';
    if (chosen) {
      if (sound.state === 'pending') status = `<div class="tools"><span class="badge proposal">Rendering ${escape(chosen.name)} in Core…</span>${sound.held ? '<small>The earlier preview plays until it is ready.</small>' : ''}<button type="button" data-lab="cancel-realize" data-lab-cancel="1" data-value="${escape(lane.id)}">Cancel</button></div>`;
      else if (sound.state === 'failed') status = `<p class="take-warning" role="alert">${escape(realization.error)}</p><div class="tools"><button type="button" data-lab="realize" data-value="${escape(lane.id)}">${icon('render')}<span>Try again</span></button></div>`;
      else if (sound.state === 'stale' || sound.state === 'needed') status = `<p class="quiet">${sound.state === 'stale' ? 'The preview below is from earlier notes or settings and is not heard.' : 'Not rendered yet.'}</p><div class="tools"><button type="button" class="primary" data-lab="realize" data-value="${escape(lane.id)}">${icon('render')}<span>Render preview</span></button></div>`;
      if (result) status += facts([['Preview', `${escape(result.instrument.name)} · ${result.reused ? 'reused identical realization' : `rendered in ${result.render_seconds.toFixed(2)} s`}${realization?.elapsed != null && realization.status === 'ready' ? ` · ready ${realization.elapsed} ms after the request` : ''}`],
        ['Length', `notes end ${clock(result.notes_end)} · realized ${clock(result.duration)} with ${result.tail_seconds.toFixed(2)} s release tail`],
        ['Level', result.peak_dbfs == null ? 'silent' : `peak ${result.peak_dbfs} dBFS`], ['Identity', `<code>${short(result.key)}</code> · ${escape(result.realization)}${result.realization === 'deterministic' ? '' : ' (not cached)'}`]]);
      if (row?.rights && ['unclear', 'unregistered'].includes(row.rights.state)) status += `<p class="take-warning">Rights: ${escape(row.rights.text)}.</p>`;
      else if (row?.rights && row.rights.state !== 'none') status += `<p class="quiet">Rights: ${escape(row.rights.text)}.</p>`;
      if (row && !row.available) status += `<p class="take-warning">${escape(row.name)} ${escape(row.reason)}.</p>`;
      if (row && row.digest !== chosen.digest) status += `<p class="take-warning">${escape(chosen.name)} changed in the project since it was chosen. Choose it again to hear its current version.</p>`;
      if (result) status += disclosure('Limitations', `<ul class="quiet">${result.limitations.map(item => `<li>${escape(item)}</li>`).join('')}</ul>`);
    } else status = '<p class="quiet">A plain tone on this device for checking pitch and timing, not an Instrument. Choose an Instrument to hear the melody played by it; Core renders it offline.</p>';
    return `<h3>Sound</h3>
      <div class="tools lab-sound">
        <label>Played by <select name="melody-sound" data-melody-sound><option value="reference" ${value === 'reference' ? 'selected' : ''}>Reference tone · quick, on this device</option>
          ${project ? `<optgroup label="Project Instruments">${project}</optgroup>` : ''}${library ? `<optgroup label="Shared library">${library}</optgroup>` : ''}</select></label>
        <label>Find <input type="search" name="instrument-filter" data-instrument-filter placeholder="Filter Instruments" value="${escape(instrumentFilter)}"></label>
        <label>Octave <select name="audition-transpose">${[-2, -1, 0, 1, 2].map(v => `<option value="${v}" ${v === transpose ? 'selected' : ''}>${v > 0 ? '+' : ''}${v}</option>`).join('')}</select></label>
        <label>Dynamics <select name="audition-velocity">${[['', 'Performed (estimated)'], ['40', 'Soft · 40'], ['80', 'Medium · 80'], ['112', 'Loud · 112']].map(([v, label]) =>
          `<option value="${v}" ${String(velocity ?? '') === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div>
      ${list?.error ? `<p class="take-warning">The Instrument list could not be read: ${escape(list.error)}</p>` : !list ? '<p class="quiet">Reading Instruments…</p>' : !(list.rows || []).length ? '<p class="quiet">No Instruments are available. Create one in Studio or Sound Lab, or make a sampled Instrument from a kept Recording.</p>' : ''}
      ${status}
      <div class="tools"><button type="button" data-lab="melody-variation" data-value="${escape(lane.id)}">${icon('duplicate')}<span>Add Instrument variation</span></button></div>
      <p class="quiet">Octave and dynamics apply to this audition and to Add to Studio. The notes, their timing and confidence stay unchanged.</p>`;
  }
  function adjustForm(lane) {
    const v = lane.variation || {};
    return disclosure('Adjust variation', `${form('adjust-variation', `<input type="hidden" name="lane" value="${escape(lane.id)}">
      <label>Gain (dB) <input name="gainDb" type="number" step="0.5" min="-24" max="24" value="${v.gainDb ?? 0}" required></label>
      <label>Fade in (s) <input name="fadeIn" type="number" step="0.01" min="0" max="5" value="${v.fadeIn ?? 0}" required></label>
      <label>Fade out (s) <input name="fadeOut" type="number" step="0.01" min="0" max="5" value="${v.fadeOut ?? 0}" required></label>
      <label>Playback rate <input name="playbackRate" type="number" step="0.01" min="0.25" max="4" value="${v.playbackRate ?? 1}" required></label>`, 'Apply to this lane')}
      <p class="quiet">Recomputed on this device from the audio the variation was made from. While All lanes loops, only this lane changes.</p>`);
  }
  function melodyPanel(lane) {
    const analysis = lane.analysis;
    const head = `${heading(lane.name, `${model.ROUTES.melody} · on this device`, 'pattern', 'f-intent')}`;
    if (lane.state === 'analysing') return `${head}${facts([['From', ancestry(lane)]])}
      <div class="tools"><span>Transcribing on this device…</span><progress data-melody-progress max="1" value="${lane.progress || 0}"></progress>
        <button type="button" data-lab="remove" data-lab-cancel="1" data-value="${escape(lane.id)}">Cancel</button></div>
      <p class="quiet">Nothing is written. The page stays usable while the worker runs.</p>`;
    const result = analysis.result;
    return `${head}
      ${facts([['From', ancestry(lane)], ['Source', escape(analysis.provenance.text)], ['Result', `${result.status === 'ok' ? '<span class="badge proposal">Proposed · not added</span> ' : ''}${escape(melodySummary(result))}`],
        ['Time', `${escape(model.timeDomain([{id: 'source'}, {id: 'sequence', kind: 'sequence', parent: 'source'}, ...derived()], lane.id).text)} · note times count from ${clock(lane.offset)} on the ruler`], ['Method', `${escape(result.method.id)} v${result.method.version}`]])}
      ${staleNote(lane)}
      ${lane.variantOf ? `<p class="quiet">An Instrument variation: it shares the notes of ${escape(laneName(lane.variantOf))}.</p>` : ''}
      ${soundSection(lane)}
      ${monitorSection(lane.id)}
      <p class="legend quiet"><span class="key note"></span>Proposed note (dashed: flagged) · <span class="key region"></span>Uncertain: no note offered · <span class="key contour"></span>Measured pitch. Click a note in its lane to include or exclude it.</p>
      <div class="tools"><button type="button" data-melody="listen" data-value="original">Listen to source</button>
        ${result.notes.length ? `<button type="button" data-melody="listen" data-value="notes" title="Reference tone">Listen to notes</button><button type="button" data-melody="listen" data-value="both" title="Source with the reference tone">Listen to both</button>` : ''}</div>
      ${melodyTable(analysis)}
      ${result.notes.length ? `<h3>Add to Studio</h3>${mode === 'studio' || lane.plan || lane.added ? melody.handoff(lane, {openStudio}) : `<div class="tools"><button type="button" class="primary" data-lab="studio">${icon('send')}<span>Add notes to Studio…</span></button></div>`}` : ''}
      <div class="tools"><button type="button" data-lab="remove" data-value="${escape(lane.id)}">${icon('delete')}<span>Remove lane</span></button></div>`;
  }
  function evidencePanel(lane) {
    const asset = active?.asset;
    if (!asset) return '';
    return `${heading(lane.name, 'Detailed acoustic analysis · Core estimates', 'observe', 'f-intent')}
      ${facts([['From', ancestry(lane)], ['Interval', `frames ${lane.region[0]}–${lane.region[1]} of ${escape(asset.name)}`], ['Time', `Source time from ${clock(lane.offset)}`]])}
      ${lane.state === 'analysing' ? '<p>Analysing in Core…</p>' : acoustic.section({detail, asset, selection: lane.region, owner: owner.value, writable: writable()})}
      <div class="tools"><button type="button" data-lab="remove" data-value="${escape(lane.id)}" ${lane.state === 'analysing' ? 'disabled' : ''}>${icon('delete')}<span>Remove lane</span></button></div>`;
  }
  function transformPanel(state) {
    let audio = null, problem = '';
    try { audio = laneAudio(state.lane); } catch (error) { problem = error.message; }
    const title = `Transform ${laneName(state.lane)}`;
    if (!audio) return `${heading(title, 'Choose a route', 'branch')}<p>${escape(problem)}</p>`;
    const length = audio.samples.length / audio.sampleRate;
    const core = Boolean(audio.spec) && !protectedProject() && active?.asset?.rights.modify !== false;
    const routes = `<fieldset class="lab-routes"><legend>Route</legend>
      <label class="choice"><input type="radio" name="route" value="sound" ${route === 'sound' ? 'checked' : ''}> <strong>${model.ROUTES.sound}</strong> <small>audio processing, Samples and sampled Instruments</small></label>
      <label class="choice"><input type="radio" name="route" value="melody" ${route === 'melody' ? 'checked' : ''}> <strong>${model.ROUTES.melody}</strong> <small>pitch and notes you can edit and add to a Track</small></label></fieldset>`;
    let body = '';
    if (route === 'sound') {
      if (core) {
        const defaults = model.RECIPES[recipeOp].defaults;
        body = `<p class="quiet">Runs an existing Core recipe on ${escape(audio.label)} without saving. The result appears as a lane below; ${audio.spec.steps.length ? `it continues this lane's recipe (${audio.spec.steps.length} ${audio.spec.steps.length === 1 ? 'step' : 'steps'}); ` : ''}Save as Sample keeps it.</p>
          ${pendingSteps.length ? `<ol class="lab-steps">${pendingSteps.map((item, i) => `<li>${escape(model.describeStep(item))} <button type="button" data-lab="remove-step" data-value="${i}" aria-label="Remove step ${i + 1}">${icon('delete')}</button></li>`).join('')}</ol>` : ''}
          <form class="tools lab-form" data-sample-form="add-step"><label>Operation <select name="operation">${Object.entries(model.RECIPES).map(([key, value]) => `<option value="${key}" ${key === recipeOp ? 'selected' : ''}>${value.label}</option>`).join('')}</select></label>
            ${Object.entries(defaults).map(([key, value]) => `<label>${key.replaceAll('_', ' ')} <input name="${key}" type="number" step="${['db', 'semitones', 'speed'].includes(key) ? 'any' : '1'}" value="${value}" required></label>`).join('')}
            <button>Add step</button></form>
          <div class="tools"><button type="button" class="primary" data-lab="run-sound" ${pendingSteps.length ? '' : 'disabled'}>${icon('branch')}<span>Preview as new lane</span></button></div>`;
      } else {
        body = `<p class="quiet">${protectedProject() ? 'This reference project is protected, so Core recipes cannot run here.' : 'This audio exists only in the page (an unkept take or its edits). Keep the take to use pitch shift, time stretch, reverse and the other Core recipes.'} A quick variation (gain, fades, playback rate) can still be made in the page for listening.</p>
          ${form('variation', `<label>Gain (dB) <input name="gainDb" type="number" step="0.5" min="-24" max="24" value="0" required></label>
            <label>Fade in (s) <input name="fadeIn" type="number" step="0.01" min="0" max="5" value="0" required></label>
            <label>Fade out (s) <input name="fadeOut" type="number" step="0.01" min="0" max="5" value="0" required></label>
            <label>Playback rate <input name="playbackRate" type="number" step="0.01" min="0.25" max="4" value="1" required></label>`, 'Preview as new lane')}
          <p class="quiet">Playback rate changes pitch and length together.</p>`;
      }
    } else {
      const pyin = active?.kind === 'recording' && state.lane === 'source';
      body = `<p class="quiet">Turns one whistled or hummed line of ${escape(audio.label)} (${length.toFixed(2)} s) into proposed notes in a lane below. Nothing is written until you add the notes to Studio.</p>
        <div class="tools"><button type="button" class="primary" data-lab="run-melody" ${length > LIMIT_SECONDS + 1e-6 ? 'disabled' : ''}>${icon('pattern')}<span>Transcribe on this device</span></button></div>
        ${length > LIMIT_SECONDS + 1e-6 ? `<p class="take-warning">Select at most ${LIMIT_SECONDS} s: drag a range on the original.</p>` : ''}
        ${disclosure('Detailed acoustic analysis (pYIN)', pyin
          ? `<p class="quiet">The heavier Core analysis of the kept Recording: pitch contour, note candidates, onsets, tempo and key estimates, and a transcription Proposal. It runs on the original (or its selected range) only.</p>
             <div class="tools"><button type="button" data-lab="run-evidence" ${derived().some(item => item.kind === 'evidence' && item.state === 'analysing') ? 'disabled title="An analysis is already running"' : ''}>${icon('observe')}<span>Analyse in Core</span></button></div>`
          : `<p class="quiet">Available for the original lane of a kept Recording: it analyses the registered audio itself, not page-local edits or previews.${active?.kind === 'recording' ? ' Select the original lane to use it.' : ' Keep the take first.'}</p>`)}`;
    }
    return `${heading(title, `${clock(length)} · ${escape(audio.spec ? 'kept audio' : 'page-local audio')}`, 'branch')}${routes}${body}
      <div class="tools"><button type="button" data-lab="close-mode">Close</button></div>`;
  }
  function importPanel() {
    if (protectedProject()) return '<p>This reference project is protected: choose another project to import audio.</p>';
    return `${heading('Import a recording', 'Authorized local audio', 'add')}
      ${form('import', `<label data-drop>Audio file or drop here <input name="file" type="file" accept=".wav,.flac,.mp3"></label>
         ${text('creator', 'Creator')}${text('source', 'Source')}
         <label>Acquired <input required name="acquired" type="date"></label>
         <label>Method <select name="method"><option value="original">Original</option><option value="authorized-local-file">Authorized local file</option><option value="authorized-local-render">Authorized local render</option></select></label>
         ${text('evidence', 'Rights evidence')}${text('license', 'License')}${text('recording_rights', 'Recording rights')}
         ${text('composition_rights', 'Composition rights')}<label>Attribution <input name="attribution"></label>
         ${['use', 'modify', 'commercial', 'redistribute'].map(name => `<label class="choice"><input type="checkbox" name="${name}"> Allow ${name}</label>`).join('')}`, 'Register recording')}
      <p class="quiet">The original bytes are kept unchanged with their rights declaration; Mia works on a PCM copy.</p>
      <div class="tools"><button type="button" data-lab="close-mode">Close</button></div>`;
  }
  // Add to Studio for kept audio: an Audio Clip of the range, or a one-sample Instrument.
  function studioPanel(target, region) {
    const project_ = detail.project;
    const sampleInstruments = project_.instruments.filter(item => item.engine === 'sfizz' && item.sample_pitch && item.assets.length === 1);
    const trackChoices = project_.tracks.map(t => `<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('');
    const destinations = sampleInstruments.flatMap(item => [[item.id, `All tracks using ${item.name || item.id}`],
      ...project_.tracks.filter(t => t.instrument === item.id).map(t => [`${item.id}:${t.id}`, `Variation for ${t.name}`])]);
    const hidden = `<input type="hidden" name="target" value="${escape(target.id)}"><input type="hidden" name="first" value="${region[0]}"><input type="hidden" name="last" value="${region[1]}">`;
    return `<h3>Add to Studio</h3><p class="quiet">Uses ${escape(target.name)}${region[0] || region[1] !== target.frames ? `, frames ${region[0]}–${region[1]}` : ''} (${seconds(region[1] - region[0], target.sample_rate)} s). Each action is one revision-checked edit; nothing else changes.</p>
      ${form('place', `${hidden}<label>Audio track <select name="track"><option value="">New audio track</option>${(project_.audio_tracks || []).map(t => `<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('')}</select></label>
        <label>Start beat <input name="beat" type="number" min="0" step="any" value="0" required></label>
        <label>Production repeats <input name="repeats" type="number" min="1" max="16" value="1" required></label>`, 'Place as Audio Clip')}
      ${(project_.audio_clips || []).length ? form('replaceClip', `${hidden}<label>Audio Clip to replace <select name="clip" required><option value="">Choose a Clip</option>
        ${project_.audio_clips.map(c => `<option value="${escape(c.id)}">${escape(project_.audio_tracks.find(t => t.id === c.track)?.name || c.id)} · beat ${c.start}</option>`).join('')}</select></label>`, 'Replace Clip source') : ''}
      ${disclosure('Make a sampled Instrument', `${form('instrument', `${hidden}<label>Instrument name <input name="name" maxlength="120" value="${escape(selectedSegment && target.id === active?.asset?.id ? selectedSegment.name : target.name)}" required></label>
        <label>Assign to <select name="track_id"><option value="">Create without assignment</option>${trackChoices}</select></label><label>Pitch mapping <select name="mode"><option value="native">Native pitch</option><option value="chromatic">Chromatic</option></select></label><label>Root MIDI key <input name="root_key" type="number" min="0" max="127" value="60" required></label><label>Tune in cents <input name="tune_cents" type="number" step="any" min="-100" max="100" value="0" required></label>`, 'Create one-sample Instrument')}
        <p class="quiet">A chromatic Instrument plays melodies; Audio to Melody notes can then be added to a Track that uses it.</p>
        ${destinations.length ? form('replace', `${hidden}<label>Instrument replacement scope <select name="destination" required><option value="">Choose destination</option>
          ${destinations.map(([id, label]) => `<option value="${escape(id)}">${escape(label)}</option>`).join('')}</select></label>`, 'Apply sample replacement') : ''}`, true)}
      <div class="tools"><button type="button" data-lab="close-mode">Close</button></div>`;
  }
  function segmentMarkup(region) {
    const asset = active.asset, marker = segments.markers.find(item => item.id === selectedMarker);
    const derivedRow = selectedSegment && rows.find(item => item.name === selectedSegment.name && item.source_asset === asset.id &&
      item.recipe?.start === selectedSegment.start && item.recipe.end === selectedSegment.end && item.recipe.steps.length === 0);
    const frames = [...new Set([0, ...segments.markers.map(m => m.frame), asset.frames])].sort((a, b) => a - b);
    const button = (label, action, value = '') => `<button type="button" data-sample="${action}" data-value="${escape(String(value))}">${escape(label)}</button>`;
    const duration = (start, end) => ((end - start) / asset.sample_rate).toFixed(3);
    const locked = protectedProject();
    return `<div class="tools">${segments.markers.map(m => button((m.name || 'Marker') + ' · ' + m.frame, 'choose-marker', m.id)).join('')}</div>
      ${marker ? `<p>Selected marker at frame ${marker.frame}</p><div class="tools">${button('Select around marker', 'visit-marker', marker.id)}${locked ? '' : button('Remove marker', 'remove-marker', marker.id)}</div>` : ''}
      ${locked ? '' : form('marker', number('frame', 'Marker frame', marker?.frame ?? region[0]) +
        `<label>Marker name <input name="name" maxlength="120" value="${escape(marker?.name || '')}"></label>
         <label>Snap <select name="snap"><option value="">Exact frame</option><option value="candidate">Nearest candidate</option></select></label>
         ${marker ? `<label class="choice"><input type="checkbox" name="id" value="${escape(marker.id)}"> Move selected marker</label>` : ''}`, 'Save marker')}
      ${locked ? '' : candidates.map(frame => `<div class="tools"><span>Candidate at frame ${frame}</span>${button('Accept candidate', 'accept', frame)}${button('Reject candidate', 'reject', frame)}</div>`).join('')}
      <div class="tools">${segments.slices.map(item => button(item.name + ' · ' + duration(item.start, item.end) + ' s', 'choose-slice', item.id)).join('')}</div>
      ${selectedSegment ? `<p>${escape(selectedSegment.name)} · frames ${selectedSegment.start}–${selectedSegment.end} · ${duration(selectedSegment.start, selectedSegment.end)} s</p>
        <p class="quiet">${escape(asset.id)} · ${escape(asset.sha256)}${selectedSegment.predecessor ? ' · Parent ' + escape(selectedSegment.predecessor) : ''}</p>
        <div class="tools">${button('Audition slice', 'play-slice', selectedSegment.id)}${derivedRow ? button('Open derived Sample', 'open-derived', derivedRow.id) : ''}</div>` : ''}
      ${locked ? '' : form('slice', `<label>Slice name <input name="name" maxlength="120" required></label>` +
        number('first', 'Slice first frame', region[0]) + number('last', 'Slice end frame', region[1]) +
        (selectedSegment ? `<label class="choice"><input type="checkbox" name="predecessor" value="${escape(selectedSegment.id)}"> Variation of selected slice</label>` : ''), 'Retain slice')}
      ${!locked && segments.markers.length ? disclosure('Extract between markers', `<div class="tools">${frames.slice(0, -1).map((frame, i) => button(`Retain ${frame}–${frames[i + 1]}`, 'marker-slice', i)).join('')}</div>`) : ''}`;
  }
  function loopMarkup(region) {
    const asset = active.asset;
    return `${asset.rights.modify ? form('loop', number('first', 'Loop first frame', region[0]) + number('last', 'Loop end frame', region[1]) +
        `<label>Audition repeats <input name="repeats" type="number" min="2" max="16" required value="${repeats}"></label>`, 'Audition loop') : ''}
      ${protectedProject() ? '' : form('tempo', `<label>Confirmed source BPM <input name="tempo" type="number" min="20" max="400" step="any" value="${segments.confirmed_tempo ?? ''}"></label>`, 'Save source tempo')}
      ${segments.confirmed_tempo ? `<p>Confirmed ${segments.confirmed_tempo} BPM · ${((region[1] - region[0]) / asset.sample_rate * segments.confirmed_tempo / 60).toFixed(3)} beats in the selected range</p>` : ''}`;
  }

  // ---- Actions.
  const args = () => ({project_id: owner.value, asset_id: active.asset.id, expected: active.asset.sha256});
  const targetArgs = values => {
    const target = rows.find(row => row.id === values.target) || active.asset;
    return {target, args: {project_id: owner.value, asset_id: target.id, expected: target.sha256}, region: [Number(values.first), Number(values.last)]};
  };
  const segmentEdit = async (action, changes) => {
    segments = await op('audio_segments_edit', {...args(), revision: segments.revision, action, changes});
  };
  const preview = async (spec, label) => {
    const result = await op('audio_transform', {...args(), recipe: spec});
    if (root.isConnected) audition(label, result.audio);
  };
  const handlers = {
    async import(values, element) {
      const chosen = file || element.elements.file.files[0];
      if (!chosen) throw Error('Choose or drop a local recording.');
      const {creator, source, acquired, method, evidence, license, recording_rights, composition_rights, attribution} = values;
      const rights = {creator, source, acquired, method, evidence, license, recording_rights, composition_rights, attribution};
      for (const field of ['use', 'modify', 'commercial', 'redistribute']) rights[field] = values[field] === 'on';
      const result = await upload(chosen, chosen.name, rights);
      file = null;
      mode = null;
      rows = await op('audio_list', {project_id: owner.value});
      await openRecording(rows.find(row => row.id === result.id) || result);
      return 'Original and working audio registered to this project.';
    },
    region(values) { timeline.setRange('source', Number(values.start), Number(values.end)); return ''; },
    async analyze(values) {
      const start = Number(values.start), end = Math.min(Number(values.end), start + active.asset.sample_rate * 8);
      measured = await op('audio_measure', {...args(), start, end, sensitivity: Number(values.sensitivity)});
      candidates = measured.candidate_frames.slice(0, 32).filter(frame => !segments.markers.some(marker => marker.frame === frame));
      refreshLanes();
    },
    async marker(values) {
      let frame = Number(values.frame);
      if (values.snap === 'candidate') {
        if (!candidates.length) throw Error('Generate transient candidates before using candidate snap.');
        frame = candidates.reduce((nearest, next) => Math.abs(next - frame) < Math.abs(nearest - frame) ? next : nearest);
      }
      const existing = values.id || null;
      await segmentEdit(existing ? 'marker_edit' : 'marker_add', {...(existing ? {id: existing} : {}), frame, name: values.name});
      selectedMarker = existing || segments.markers.at(-1).id;
      refreshLanes();
    },
    async slice(values) {
      await segmentEdit('slice_save', {name: values.name, start: Number(values.first), end: Number(values.last),
        ...(values.predecessor ? {predecessor: values.predecessor} : {})});
      selectedSegment = segments.slices.at(-1);
      timeline.setRange('source', selectedSegment.start, selectedSegment.end);
      return 'Retained slice saved.';
    },
    async tempo(values) { await segmentEdit('confirm_tempo', {tempo: values.tempo ? Number(values.tempo) : null}); },
    async loop(values) {
      const interval = [Number(values.first), Number(values.last)], count = Number(values.repeats);
      await preview({start: interval[0], end: interval[1], steps: [{op: 'repeat', count}]}, 'Repeated selection');
      repeats = count;
      timeline.setRange('source', ...interval);
    },
    'add-step'(values) {
      pendingSteps.push(model.step(values.operation, values));
      if (pendingSteps.length > model.LIMITS.steps) { pendingSteps.pop(); throw new Error(`A recipe runs at most ${model.LIMITS.steps} steps.`); }
      return '';
    },
    'adjust-variation'(values) {
      const lane = findLane(values.lane);
      if (!lane) throw new Error('This lane was removed.');
      return adjustVariation(lane, {gainDb: Number(values.gainDb), fadeIn: Number(values.fadeIn), fadeOut: Number(values.fadeOut), playbackRate: Number(values.playbackRate)});
    },
    variation(values) {
      return addSound(timeline.state().lane, {variation: {gainDb: Number(values.gainDb), fadeIn: Number(values.fadeIn), fadeOut: Number(values.fadeOut), playbackRate: Number(values.playbackRate)}})
        .then(text => { mode = null; return text; });
    },
    'slice-edit'(values) { timeline.updateSlice(values); return ''; },
    fade(values) { timeline.setFade(Number(values.fade)); return ''; },
    async 'save-sequence'(values) { const done = await saveSequence(values.name.trim()); mode = null; return done.text; },
    async 'save-lane'(values) { const done = await saveLane(findLane(values.lane), values.name.trim()); mode = null; return done; },
    async extract(values) {
      const [first, last] = timeline.state().region;
      const result = await op('audio_transform', {...args(), recipe: {start: first, end: last, steps: []}, name: values.name.trim()});
      rows = await op('audio_list', {project_id: owner.value});
      mode = null;
      return `Saved Sample ${result.name} (frames ${first}–${last}). The Recording stays unchanged.`;
    },
    async place(values) {
      const {target, region} = targetArgs(values);
      const current = await op('composition_inspect', {project_id: owner.value});
      const direction = values.track ? {track: values.track} : {new_track: target.name};
      await op('audio_clip_add', {project_id: owner.value, revision: current.revision, ...direction, asset: target.id,
        sha256: target.sha256, source_rate: target.sample_rate, source_start: region[0], source_end: region[1], start: Number(values.beat), repeats: Number(values.repeats)});
      if (root.isConnected) await openStudio();
    },
    async instrument(values) {
      const {target, args: targetArguments} = targetArgs(values);
      const current = await op('composition_inspect', {project_id: owner.value});
      const pitch = values.mode === 'native' ? {mode: 'native'} : {mode: 'chromatic', root_key: Number(values.root_key), tune_cents: Number(values.tune_cents)};
      let instrumentTarget = targetArguments;
      const region = [Number(values.first), Number(values.last)];
      if (target.id === active?.asset?.id && selectedSegment && region[0] === selectedSegment.start && region[1] === selectedSegment.end) {
        const sample = await op('audio_slice_sample', {...targetArguments, slice_id: selectedSegment.id});
        instrumentTarget = {project_id: owner.value, asset_id: sample.id, expected: sample.sha256};
      }
      const made = await op('audio_instrument_create', {...instrumentTarget, revision: current.revision, sample_pitch: pitch, name: values.name,
        ...(values.track_id ? {track_id: values.track_id} : {})});
      createdInstrument = made?.changed?.id ? {id: made.changed.id, name: values.name, project: owner.value} : null;
      detail = await op('composition_inspect', {project_id: owner.value});
      await melody.refresh(owner.value);
      await loadInstruments(true);
      return values.track_id ? 'Instrument created and assigned.' : 'Instrument created. Assign it to an instrumental track in Studio, or add notes to a new Track playing it.';
    },
    async replaceClip(values) {
      const {target, region} = targetArgs(values);
      const current = await op('composition_inspect', {project_id: owner.value});
      await op('audio_clip_edit', {project_id: owner.value, revision: current.revision, clip_id: values.clip,
        changes: {asset: target.id, sha256: target.sha256, source_rate: target.sample_rate, source_start: region[0], source_end: region[1]}});
      return 'Audio Clip source replaced with the pinned selection.';
    },
    async replace(values) {
      const {args: targetArguments} = targetArgs(values);
      const current = await op('composition_inspect', {project_id: owner.value});
      const [instrument_id, track_id] = values.destination.split(':');
      await op('audio_instrument_replace', {...targetArguments, revision: current.revision, instrument_id,
        ...(track_id ? {scope: 'track', track_id} : {scope: 'shared'})});
      return 'Sample dependency updated. Earlier production revisions retain their source.';
    },
    transcribe(values, element) { return acoustic.transcribe({owner: owner.value, values, form: element}); },
    'transcribe-decide'(values) { return acoustic.decide({owner: owner.value, values}); },
    async prepare(values) {
      const lane = findLane(timeline.state().lane);
      return melody.prepare(lane, owner.value, values, {earlier: isStale(lane)});
    },
  };

  async function chooseProjectNow(id) {
    chooseProject(id || null);
    active = null; take = recorder.take; detail = null; rows = []; mode = null;
    if (timeline.state()?.source.kind === 'recording') timeline.setSource(null);
    await load();
  }
  // Reads the project's audio and composition, then (re)opens the current source.
  async function load(openId = null) {
    if (!owner.value) {
      recorder.setProject(null);
      timeline.setSource(null);
      drawAll();
      return;
    }
    [rows, detail] = await Promise.all([op('audio_list', {project_id: owner.value}), op('composition_inspect', {project_id: owner.value})]);
    if (!root.isConnected) return;
    recorder.setProject({id: owner.value, editable: !detail.protected, reason: 'This reference project is protected: choose another project to record a take.'});
    void melody.refresh(owner.value).catch(() => {});
    instrumentList = null;
    void loadInstruments();
    take = recorder.take;
    const wanted = openId && rows.find(row => row.id === openId);
    if (wanted) await openRecording(wanted);
    else if (take && (!active || active.kind === 'take')) { active = {kind: 'take'}; openTake(take); }
    else if (timeline.state()?.source.kind === 'take' && !take) timeline.setSource(null);
    drawAll();
  }

  // ---- Events.
  root.addEventListener('change', event => {
    if (event.target === owner) send(() => chooseProjectNow(owner.value));
    if (event.target === sourceSelect) send(async () => {
      const value = sourceSelect.value;
      mode = null;
      if (value === 'take' && take) { active = {kind: 'take'}; openTake(take); }
      else if (value.startsWith('asset:')) await openRecording(rows.find(row => row.id === value.slice(6)));
      else { active = null; timeline.setSource(null); drawAll(); }
    });
  });
  root.addEventListener('click', event => {
    const action = event.target.closest('.lab-header [data-lab]')?.dataset.lab;
    if (!action || busy) return;
    headerAction(action);
  });
  function headerAction(action) {
    const state = timeline.state();
    if (action === 'transform') { mode = mode === 'transform' ? null : 'transform'; pendingSteps = []; }
    else if (action === 'import') mode = mode === 'import' ? null : 'import';
    else if (action === 'save') {
      // A take keeps from its original lane: the Keep form there names the edited sequence too.
      if (active?.kind === 'take' && state?.lane !== 'source') timeline.select('source');
      mode = 'save';
    } else if (action === 'studio') mode = 'studio';
    if (mode) revealInspector();
    drawHeader();
    drawInspector();
    inspector.querySelector('form input:not([type=hidden]), form select, [data-lab=run-sound], [data-lab=run-melody]')?.focus({preventScroll: true});
  }
  inspector.addEventListener('change', event => {
    if (!root.isConnected) return;
    if (event.target.name === 'route') { route = event.target.value; drawInspector(); return; }
    if (event.target.name === 'operation' && event.target.closest('[data-sample-form=add-step]')) { recipeOp = event.target.value; drawInspector(); return; }
    const lane = findLane(timeline.state()?.lane);
    const monitorToggle = event.target.dataset?.labMonitor;
    if (monitorToggle) { timeline.setMonitor(event.target.dataset.lane, {[monitorToggle]: event.target.checked}); return; }
    if (lane?.kind === 'melody' && event.target.name === 'melody-sound') {
      try { say(chooseSound(lane, event.target.value)); } catch (error) { say(error.message); }
      drawInspector();
      return;
    }
    if (lane?.kind === 'melody' && (event.target.name === 'audition-transpose' || event.target.name === 'audition-velocity')) {
      const value = event.target.value;
      lane.settings = {...(lane.settings || {}), ...(event.target.name === 'audition-transpose' ? {transpose: Number(value)} : {velocity: value ? Number(value) : null})};
      lane.plan = null;
      requestRealization(lane);
      refreshLanes();
      drawInspector();
      return;
    }
    const field = event.target.closest('[data-melody-form=prepare]') && event.target.name;
    if (field && lane) {
      const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
      lane.settings = {...lane.settings, [field]: ['anchor', 'transpose'].includes(field) ? Number(value) : field === 'velocity' ? (value ? Number(value) : null) : value};
      lane.plan = null;
      // Octave and dynamics are shared with the audition: its preview follows them.
      if (field === 'transpose' || field === 'velocity') { requestRealization(lane); refreshLanes(); }
      inspector.querySelector('[data-melody-plan]')?.remove();
      if (field === 'captured') drawInspector();
      return;
    }
    const include = event.target.dataset?.melodyInclude;
    if (include !== undefined && lane?.analysis) {
      const index = Number(include);
      event.target.checked ? lane.analysis.include.add(index) : lane.analysis.include.delete(index);
      notesChanged(lane);
      refreshLanes();
      drawInspector();
    }
  }, listening);
  inspector.addEventListener('input', event => {
    if (!root.isConnected) return;
    const gain = event.target.dataset?.labGain;
    if (gain) {
      timeline.setMonitor(gain, {db: Number(event.target.value)}, {notify: false});
      const output = event.target.parentElement.querySelector('[data-lab-gain-value]');
      if (output) output.textContent = `${Number(event.target.value) > 0 ? '+' : ''}${event.target.value}`;
      return;
    }
    if (event.target.matches?.('[data-instrument-filter]')) {
      instrumentFilter = event.target.value;
      drawInspector();
      inspector.querySelector('[data-instrument-filter]')?.focus({preventScroll: true});
    }
  }, listening);
  inspector.addEventListener('submit', event => {
    if (!root.isConnected) return;
    const values = Object.fromEntries(new FormData(event.target));
    if (event.target.dataset.takeForm === 'keep') {
      event.preventDefault();
      const state = timeline.state();
      void recorder.save(values, {edited: Boolean(state?.edited && state.source.kind === 'take')}).catch(error => say(`The take was not kept: ${error.message}`));
      return;
    }
    const action = event.target.dataset.sampleForm || (event.target.dataset.melodyForm === 'prepare' ? 'prepare' : null);
    if (!action || !handlers[action]) return;
    event.preventDefault();
    send(async () => { const done = await handlers[action](values, event.target); drawInspector(); return done; });
  }, listening);
  inspector.addEventListener('click', event => {
    if (!root.isConnected) return;
    const labAction = event.target.closest('[data-lab]');
    const sample = event.target.closest('[data-sample]');
    const melodyAction = event.target.closest('[data-melody]');
    const takeAction = event.target.closest('[data-take]')?.dataset.take;
    if (labAction?.dataset.lab === 'cancel-realize') { say(cancelRealization(findLane(labAction.dataset.value))); drawInspector(); return; }
    if (labAction?.dataset.labCancel) { removeLane(labAction.dataset.value); say('Cancelled. Nothing was written.'); drawInspector(); drawHeader(); return; }
    if (busy) return;
    if (takeAction === 'discard') { recorder.discard(timeline.state()?.edited); mode = null; drawAll(); return; }
    if (labAction) {
      const action = labAction.dataset.lab, state = timeline.state();
      if (['save', 'studio', 'transform', 'import'].includes(action)) { headerAction(action); return; }
      if (action === 'close-mode') { mode = null; drawHeader(); drawInspector(); return; }
      if (action === 'play-instrument' && playOnKeyboard) { void playOnKeyboard(labAction.dataset.value); return; }
      if (action === 'realize') { const lane = findLane(labAction.dataset.value); if (lane) { if (lane.realization?.status === 'failed') lane.realization = lane.realization.previous || null; void realize(lane); } return; }
      if (action === 'melody-variation') { try { say(addVariation(findLane(labAction.dataset.value))); } catch (error) { say(error.message); } drawInspector(); drawHeader(); return; }
      if (action === 'remove-step') { pendingSteps.splice(Number(labAction.dataset.value), 1); drawInspector(); return; }
      if (action === 'remove') { try { removeLane(labAction.dataset.value); say('Lane removed. Nothing was written.'); } catch (error) { say(error.message); } drawInspector(); drawHeader(); return; }
      if (action === 'open-saved') { send(async () => { rows = await op('audio_list', {project_id: owner.value}); await openRecording(rows.find(row => row.id === labAction.dataset.value)); return 'Opened the saved Sample as the source. The previous source and its lanes stay available under Source.'; }); return; }
      if (action === 'run-sound') { const steps = pendingSteps.slice(); send(async () => { const done = await addSound(state.lane, {steps}); pendingSteps = []; mode = null; drawInspector(); return done; }); return; }
      // Transcription runs in a worker: Sample Lab stays usable, and the lane's Cancel stops it.
      if (action === 'run-melody') { const parent = state.lane; mode = null; drawHeader(); say('Transcribing on this device…'); addMelody(parent).then(say, error => say(error.message)); return; }
      if (action === 'run-evidence') { mode = null; drawHeader(); say('Analysing in Core…'); addEvidence().then(say, error => say(error.message)); return; }
      if (action === 'recompute') {
        const lane = findLane(labAction.dataset.value);
        if (lane.kind === 'melody') addMelody(lane.parent).then(say, error => say(error.message));
        else if (lane.route === 'local') send(() => addSound(lane.parent, {variation: lane.variation}));
        else send(() => addSound(lane.parent, {steps: lane.steps}));
        return;
      }
    }
    if (melodyAction) {
      const lane = findLane(timeline.state()?.lane), action = melodyAction.dataset.melody;
      if (!lane) return;
      if (action === 'listen') send(async () => {
        const samples = await listenSamples(lane.analysis, melodyAction.dataset.value, lane.settings?.transpose || 0);
        timeline.audition({original: 'melody source', notes: 'proposed notes', both: 'source with notes'}[melodyAction.dataset.value], samples, lane.analysis.sampleRate);
      });
      // A refused commit withdraws its plan, so the inspector is redrawn either way.
      const redrawn = async task => { try { return await task(); } finally { refreshLanes(); drawInspector(); } };
      if (action === 'commit') { melodyAction.disabled = true; send(() => redrawn(() => melody.commit(lane, owner.value))); }
      if (action === 'discard-plan') { lane.plan = null; say('Prepared notes discarded. Nothing was written.'); drawInspector(); }
      if (action === 'undo') send(() => redrawn(() => melody.undo(lane, owner.value)));
      if (action === 'studio') void openStudio();
      return;
    }
    if (!sample) return;
    const command = sample.dataset.sample;
    const marker = segments?.markers.find(item => item.id === sample.dataset.value);
    const segment = segments?.slices.find(item => item.id === sample.dataset.value);
    const redraw = async () => { refreshLanes(); drawInspector(); };
    if (command === 'choose-marker') { selectedMarker = marker.id; drawInspector(); }
    if (command === 'visit-marker') {
      const half = Math.round(active.asset.sample_rate / 2);
      timeline.setRange('source', Math.max(0, marker.frame - half), Math.min(active.asset.frames, marker.frame + half));
    }
    if (command === 'remove-marker') send(async () => { await segmentEdit('marker_remove', {id: marker.id}); selectedMarker = null; await redraw(); });
    if (command === 'accept') send(async () => {
      const frame = Number(sample.dataset.value);
      await segmentEdit('marker_add', {frame, name: 'Transient'});
      candidates = candidates.filter(item => item !== frame);
      selectedMarker = segments.markers.at(-1).id;
      await redraw();
    });
    if (command === 'reject') { candidates = candidates.filter(item => item !== Number(sample.dataset.value)); redraw(); }
    if (command === 'open-derived') send(async () => { await openRecording(rows.find(row => row.id === sample.dataset.value)); });
    if (command === 'play-slice') send(() => preview({start: segment.start, end: segment.end}, segment.name));
    if (command === 'choose-slice') { selectedSegment = segment; timeline.setRange('source', segment.start, segment.end); }
    if (command === 'marker-slice') send(async () => {
      const index = Number(sample.dataset.value);
      const points = [...new Set([0, ...segments.markers.map(m => m.frame), active.asset.frames])].sort((a, b) => a - b);
      const done = await handlers.slice({name: `Slice ${points[index]}–${points[index + 1]}`, first: points[index], last: points[index + 1]});
      await redraw();
      return done;
    });
    if (command === 'acoustic') {
      const lane = findLane(timeline.state()?.lane);
      if (lane?.kind === 'evidence') send(async () => {
        lane.state = 'analysing'; refreshLanes(); drawInspector();
        try { const done = await acoustic.analyse({owner: owner.value, asset: active.asset, selection: lane.region, progress: say}); lane.items = acoustic.current({owner: owner.value, asset: active.asset, selection: lane.region}); return done; }
        finally { lane.state = 'ready'; await redraw(); }
      });
    }
    if (command === 'transcribe-preview') send(async () => { await acoustic.preview(owner.value, sample.dataset.value); drawInspector(); return 'Rendering preview in a detached copy…'; });
    if (command === 'transcribe-refresh') send(async () => { await acoustic.refresh(owner.value); drawInspector(); });
  }, listening);
  inspector.addEventListener('dragover', event => { if (event.target.closest('[data-drop]')) event.preventDefault(); }, listening);
  inspector.addEventListener('drop', event => {
    if (!event.target.closest('[data-drop]')) return;
    event.preventDefault();
    file = event.dataTransfer.files[0];
    if (file) say(`Selected ${file.name}`);
  }, listening);

  drawAll();
  await send(() => load(assetId));
}

const clipWaves = new Map();

export function drawClipWaveforms(root, project, operation) {
  const clips = new Map((project.audio_clips || []).map(clip => [clip.id, clip]));
  const targets = root.querySelectorAll('[data-audio-wave]');
  if (!targets.length) return;
  const waiting = [];
  let active = 0, remaining = targets.length;
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      remaining--;
      waiting.push(target);
    }
    if (!remaining) observer.disconnect();
    drain();
  });
  for (const canvas of targets) observer.observe(canvas);
  function drain() {
    while (active < 3 && waiting.length) {
      const canvas = waiting.shift();
      if (!canvas.isConnected) continue;
      active++;
      render(canvas).finally(() => { active--; drain(); });
    }
  }
  async function render(canvas) {
    const clip = clips.get(canvas.dataset.audioWave);
    const key = [project.id, clip.sha256, clip.source_start, clip.source_end].join(':');
    try {
      if (!clipWaves.has(key)) {
        if (clipWaves.size >= 64) clipWaves.delete(clipWaves.keys().next().value);
        clipWaves.set(key, operation('audio_waveform', {project_id: project.id, asset_id: clip.asset,
          expected: clip.sha256, start: clip.source_start, end: clip.source_end, buckets: 64}));
      }
      const {channels} = await clipWaves.get(key);
      if (!canvas.isConnected) return;
      const ctx = canvas.getContext('2d'), height = canvas.height / channels.length;
      ctx.strokeStyle = designToken("audio-ink");
      ctx.beginPath();
      channels.forEach((channel, c) => {
        const middle = height * (c + .5);
        channel.forEach(([min, max], i) => {
          const x = (i + .5) * canvas.width / channel.length;
          ctx.moveTo(x, middle - min * height / 2);
          ctx.lineTo(x, middle - max * height / 2);
        });
      });
      ctx.stroke();
    } catch (error) {
      clipWaves.delete(key);
      if (canvas.isConnected) canvas.title = error.message;
    }
  }
  return () => observer.disconnect();
}
