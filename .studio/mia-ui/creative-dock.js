// SPDX-License-Identifier: GPL-3.0-or-later
// Arrangement's creative dock (#65): the existing LYNXtone Keyboard and microphone take recorder in a collapsible,
// resizable lower panel, so an idea is played, captured and placed without leaving the arrangement.
//
// Reuse boundary. The dock owns only its frame (tool switch, insertion point, size, collapse) and the draft lane it
// draws in the arrangement. Playing, capture, the capture editor, the Instrument choice and the notes handoff are the
// Keyboard panel itself (keyboard-panel.js, mounted here with `dock: true`); recording is Sample Lab's take recorder
// (take-recorder.js), whose unkept take is the same page-local take Sample Lab opens; placing audio is the existing
// Recording import followed by one `audio_clip_add`. Nothing here writes on its own: a draft is page-local until an
// explicit Add, which goes through the same revision-checked Core operations as the full workspaces.
//
// Time. A free capture is recorded in elapsed seconds with playback stopped. Playing along and recording against the
// song (#66, overdub.js) run the song, the metronome and the live notes on the Keyboard's one audio clock, which the
// shared transport follows; a captured pass is placed at the passage start by what was audible. The insertion point
// is a quarter-note beat chosen in the arrangement; the draft lane shows the draft from there through the
// composition's Tempo Map (musical-time.js, display only). Adding converts through Core (`time_convert`) or places an
// Audio Clip at that beat, so tempo changes inside the passage are honoured.
//
// Voice against the song (#67). The microphone tool has the same play-along strip as the keys (overdub.js with
// `input: 'microphone'`), in an AudioContext this dock owns for the song, the click and the microphone together. A
// finished capture becomes the page's unkept take (the one Sample Lab opens and edits), with its placement: which
// take frame was heard at the passage start, which pass of a loop is used and the artist's adjustment in
// milliseconds (capture-placement.js). The original take is never changed; Add to Arrangement keeps the complete take as a
// Recording and places one Audio Clip of the chosen pass (or of its Audio Editor edit) where it was captured.
//
// Beat Maker (issue 134). The third tool is beat-maker.js: a page-local rhythm looped from the insertion point as a deck
// of the shared transport. The dock mounts it, tells it when the insertion point moves and unmounts it on leaving.
// Its Add and Update (issue 135) are the Beat Maker's own revision-checked edits; the Draft lane shows where Add puts it.
import {escape, icon, preference, remember} from '/ui.js';
import {audioReach, timeMap} from '/musical-time.js';
import {createTakeRecorder, dbfs, hasUnkeptTake, retainTake, retainedTake} from '/take-recorder.js';
import {TAKE_LIMIT_SECONDS as TAKE_SECONDS, describeTake, encodeWav} from '/mic-capture.js';
import {createOverdub} from '/overdub.js';
import {VOICE, defaultVoicePass, voicePasses} from '/overdub-model.js';
import {timingKey} from '/keyboard-panel.js';
import {draftOf, moveDraft} from '/lab-timeline.js';
import {assemble, recipeStep} from '/audio-edit.js';
import {movePlacement, setPlacement} from '/capture-placement.js';
import {pageContext} from '/page-audio.js';
import {createBeatMaker} from '/beat-maker.js';
import {createBassLoop} from '/bass-loop.js';
import {TOOL_AREAS} from '/studio-model.js';

const VOICE_SIDES = Object.freeze(['capture', 'takes']);
const TRACE_LENGTH = 240;
const WAVE_BINS = 480;
export const DOCK_TOOLS = Object.freeze([['keyboard', 'LYNXtone', 'lynx'], ['microphone', 'Voice', 'microphone'], ['beats', 'Beat Maker', 'beats'], ['bass', 'Bass', 'waves']]);
const EXPANDS = Object.freeze({keyboard: ['Full Keyboard', 'Give the centre to the Keyboard and show its profile in the inspector'], microphone: ['Sample Lab', 'Open Sample Lab']});
const clock = seconds => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
const round = value => Math.round(value * 1000) / 1000;
const stamp = () => new Date().toTimeString().slice(0, 5);
const short = sha => (sha || '').slice(0, 10);

// The arrangement position of a draft that lasts `seconds` from `anchor` (beats), through the project's Tempo Map.
export function draftSpan(project, anchor, seconds) {
  const map = timeMap(project);
  const start = Math.max(0, Number(anchor) || 0);
  return {start, end: map.beats(map.seconds(start) + Math.max(0, seconds)), map};
}

// The peaks of a take for its ghost waveform: `bins` maxima of |x|, computed once per take.
export function takePeaks(take, bins = 160) {
  const peaks = new Float32Array(bins), n = take?.samples?.length || 0;
  if (!n) return peaks;
  for (let b = 0; b < bins; b++) {
    let most = 0;
    for (let i = Math.floor(b * n / bins), end = Math.floor((b + 1) * n / bins); i < end; i++) { const v = Math.abs(take.samples[i]); if (v > most) most = v; }
    peaks[b] = most;
  }
  return peaks;
}

// op: Core operations. token: the session promise ({token}). keyboard: the Keyboard panel. transport: the shared
// transport (listening to a take is an Audition on it). playheadBeat(detail): the arrangement beat of the audible,
// timing-verified render, or undefined. selectionStart(detail): {beat, label} of the arrangement selection, or null.
// refresh(): repaints Studio after an edit. expand(tool): opens the full workspace of a tool. onLayout(): the dock
// opened, closed or collapsed. changed(): Studio has repainted after the open tool changed or the dock closed.
// closeEditor(): makes room by closing the detail editor and the Mixer when the dock opens or expands.
// stems: the stem monitor's loaded set for playing along (overdub.js).
// live: the live song (app.js liveSong), which the Beat Maker joins as a layer.
// proportions: {focused(tool), focus(tool), reset(tool)}, the Studio's panel proportions (studio-layout.js).
export function createCreativeDock({op, token, keyboard, transport, places, playheadBeat = () => undefined, selectionStart = () => null,
  refresh = async () => {}, expand = () => {}, onLayout = () => {}, changed = () => {}, closeEditor = () => {}, stems, live = null,
  proportions = {focused: () => false, focus: () => {}, reset: () => {}}}) {
  const saved = preference('creative-dock', {}) || {};
  let open = Boolean(saved.open), collapsed = Boolean(saved.collapsed);
  let tool = DOCK_TOOLS.some(([id]) => id === saved.tool) ? saved.tool : 'keyboard';
  let detail = null, attachedProject = null, attached = false, keyboardHeld = false, message = '', alert = false;
  const keyboardTargets = new Map();
  // The microphone: Sample Lab's recorder in this dock's slot, created when the tool is shown and disposed on leaving.
  let recorder = null, take = null, takeProject = null, peaks = null, listenUrl = null, replaceAsked = false;
  let added = null, unplaced = null, placing = false, micTrack = '', micAudio = 'original', micWhere = 'captured';
  let edited = null;                           // {key, samples} the assembled Audio Editor edit of the take (cached)
  const voiceSides = new Set([].concat(preference('voice-sides', [])).filter(side => VOICE_SIDES.includes(side)));
  let trace = [], centreShape = '', centreAsked = false, centrePeaks = null, keptPeaks = null;

  const root = document.createElement('section');
  root.className = 'creative-dock';
  root.id = 'creative-dock';
  root.setAttribute('aria-label', 'Creative dock');
  // While Studio repaints, the dock waits here: still connected, so a running capture or recording is never cut.
  const park = document.createElement('div');
  park.hidden = true;
  park.id = 'creative-dock-park';
  const parkDock = () => { if (!park.isConnected) document.body.append(park); if (root.parentElement !== park) park.append(root); };

  const save = () => remember('creative-dock', {open, collapsed, tool});
  const projectId = () => detail?.project.id ?? null;
  const anchor = () => places.mark(projectId()) ?? 0;
  const writable = () => Boolean(detail && !detail.protected && detail.project.schema_version === 2);
  const holdsKeyboard = () => open && !collapsed && tool === 'keyboard';
  // Playing along and recording against the song (#66), above the Keyboard.
  const songPlaces = () => places.of(projectId());
  const overdub = createOverdub({op, keyboard, transport, stems, anchor: () => anchor(), onChange: () => paintLane(), live, songPlaces});
  // Singing against the song (#67): the page's one AudioContext (#88), the clock the Keyboard, the transport and the
  // monitors share. Releasing the voice strip frees its song and nodes; the context stays open for the page.
  const voiceClock = {context: () => pageContext(), release: () => {}};
  const voice = createOverdub({op, keyboard, transport, stems, anchor: () => anchor(), onChange: () => voiceChanged(), input: 'microphone', audioClock: voiceClock, live, songPlaces,
    onVoice: result => adoptVoice(result), canRecord: () => mayRecordVoice()});
  // The Beat Maker: a page-local rhythm looped from the insertion point on the shared transport.
  const beats = createBeatMaker({op, transport, live, anchor: () => anchor(), refresh: async () => { await refresh(); paintLane(); }, onRhythm: () => paintLane()});
  const bass = createBassLoop({op, transport, live, anchor: () => anchor(), refresh: async () => { await refresh(); paintLane(); }, onDraft: () => paintLane()});
  let beatsBegin = null;               // the + menu's choice or a placed rhythm to open, applied once the tool is mounted

  function voiceChanged() {
    const state = voice.captureState;
    if (state === 'requesting') trace = [];
    else if (state === 'recording') traceLevel(voice.live()?.level);
    paintLane();
    paintCentre();
  }

  // ---- The insertion point ----------------------------------------------------------------------------------
  function setAnchor(beat, {from = ''} = {}) {
    if (!detail) return;
    const value = round(Math.max(0, Number(beat) || 0));
    if (from) say(`Insertion point set ${from}: ${where(value)}.`);
    places.setMark(projectId(), value);
  }
  // The insertion point moved here or anywhere else (the song transport, the ruler's flag).
  function markMoved() {
    if (!detail) return;
    keyboard.setAnchor(anchor());
    if (tool === 'beats') beats.anchorChanged();
    if (tool === 'bass') bass.anchorChanged();
    paintBar(); paintLane(); paintMicrophone();
  }
  function where(beat) {
    const map = timeMap(detail.project);
    return `bar ${map.label(beat)} (beat ${round(beat)}, ${clock(map.seconds(beat))})`;
  }
  function barStep(direction) {
    const map = timeMap(detail.project), beat = anchor();
    const here = map.barOf(beat);
    if (direction < 0) return Math.max(0, here.offset > 1e-9 ? here.start : map.barOf(Math.max(0, here.start - 1e-6)).start);
    return here.start + here.length;
  }

  // ---- Drafts -----------------------------------------------------------------------------------------------
  // The keyboard draft from the panel (its own lifetime rules: one per project, kept while the page is open).
  function keyboardDraft() {
    const draft = keyboard.draft();
    return draft && draft.project === projectId() ? draft : null;
  }
  // The microphone take belongs to the project it was recorded in: another project never shows or adds it.
  const micDraft = () => take && takeProject === projectId() ? take : null;

  function blockMarkup({kind, start, end, label, detailText, inner = '', active, state, row = null, past = ' · past the end'}) {
    const p = detail.project, total = Math.max(p.beats, 1e-9);
    const left = Math.min(100, 100 * start / total), width = Math.max(0.4, Math.min(100 - left, 100 * (end - start) / total));
    const beyond = end - p.beats;
    return `<button type="button" class="music-block draft-block ${kind === 'microphone' ? 'f-audio' : 'f-intent'}${active ? '' : ' inactive'}" data-draft="${kind}" data-draft-state="${state}"
      aria-label="${escape(`${label}: ${detailText}. Arrow keys move the insertion point.`)}" title="${escape(`${label} · ${detailText}${beyond > 1e-6 ? ` · passes the arrangement end by ${round(beyond)} beats` : ''}`)}"
      style="--at:${left}%;--length:${width}%;grid-row:${row || (kind === 'keyboard' ? 1 : 2)}">
      <span>${icon(DOCK_TOOLS.find(([id]) => id === kind)[2])}${escape(label)}</span>${inner}<small>${escape(detailText)}${beyond > 1e-6 ? escape(past) : ''}</small></button>`;
  }
  function keyboardBlock() {
    const live = overdub.live();
    if (live) {
      const map = timeMap(detail.project), from = map.seconds(live.start);
      const notes = live.notes.map(n => {
        const span = Math.max(1e-9, live.end - live.start);
        const a = map.beats(from + n.onset) - live.start, b = map.beats(from + n.offset) - live.start;
        return `<i style="left:${(100 * a / span).toFixed(3)}%;width:${Math.max(0.3, 100 * (b - a) / span).toFixed(3)}%;bottom:${(40 + (n.key % 12) * 4).toFixed(1)}%"></i>`;
      }).join('');
      return blockMarkup({kind: 'keyboard', start: live.start, end: Math.max(live.end, live.start + 0.25), label: live.state === 'count-in' ? 'Counting in' : 'Recording',
        detailText: live.state === 'count-in' ? 'against the song' : `${live.loop ? `pass ${live.pass} · ` : ''}${live.seconds.toFixed(1)} s · ${live.notes.length} notes · against the song`,
        inner: `<span class="draft-notes" aria-hidden="true">${notes}</span>`, active: tool === 'keyboard', state: 'recording'});
    }
    const draft = keyboardDraft();
    if (!draft || draft.state === 'added') return '';
    const p = detail.project, active = tool === 'keyboard';
    if (draft.state === 'recording') {
      const {start, end} = draftSpan(p, draft.anchor, draft.seconds);
      return blockMarkup({kind: 'keyboard', start, end: Math.max(end, start + 0.25), label: 'Capturing', detailText: `${draft.seconds.toFixed(1)} s · ${draft.count} notes · free capture`, active, state: 'recording'});
    }
    if (draft.state === 'empty') return '';
    // A prepared plan carries the exact beats Core converted; before that the lane shows the Tempo Map projection.
    const plan = draft.plan;
    const last = Math.max(...draft.notes.map(n => n.offset), 0);
    const {start, end, map} = draftSpan(p, draft.anchor, Math.max(last, draft.seconds || 0));
    const low = Math.min(...draft.notes.map(n => n.key)), high = Math.max(...draft.notes.map(n => n.key)), range = Math.max(1, high - low);
    const span = Math.max(1e-9, end - start);
    const notes = draft.notes.map(n => {
      const a = map.beats(map.seconds(start) + n.onset) - start, b = map.beats(map.seconds(start) + n.offset) - start;
      return `<i style="left:${(100 * a / span).toFixed(3)}%;width:${Math.max(0.3, 100 * (b - a) / span).toFixed(3)}%;bottom:${(100 * (n.key - low) / range * 0.8).toFixed(1)}%"></i>`;
    }).join('');
    const text = plan ? `prepared for ${plan.target} · beats ${round(plan.first)}–${round(plan.last)}` : `${draft.count} ${draft.edited && draft.source !== 'original' ? 'edited ' : ''}notes · ${draft.sound}${draft.sync ? ` · ${draft.sync.loop ? `pass ${draft.sync.pass}` : 'take'} with the song` : ''} · not added`;
    return blockMarkup({kind: 'keyboard', start, end, label: 'Keyboard draft', detailText: text, inner: `<span class="draft-notes" aria-hidden="true">${notes}</span>`, active, state: plan ? 'prepared' : 'ready'});
  }
  const wave = values => {
    const top = Math.max(...values, 1e-9);
    const path = Array.from(values, (v, i) => `M${i + 0.5} ${12 - 11 * v / top}V${12 + 11 * v / top}`).join('');
    return `<svg class="draft-wave" viewBox="0 0 ${values.length} 24" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
  };
  function micBlock() {
    const live = voice.live();
    if (live) {
      return blockMarkup({kind: 'microphone', start: live.start, end: Math.max(live.end, live.start + 0.25), label: live.state === 'count-in' ? 'Counting in' : 'Recording',
        detailText: live.state === 'count-in' ? 'microphone against the song' : `${live.loop ? `pass ${live.pass} · ` : ''}${live.seconds.toFixed(1)} s · microphone against the song`,
        active: tool === 'microphone', state: 'recording'});
    }
    const current = micDraft();
    if (!current) return '';
    const placed = voicePlaced(current);
    if (placed) {
      const {pass, start, end} = placed;
      peaks ??= takePeaks({samples: current.samples.subarray(pass.start, pass.end)});
      let blocks = blockMarkup({kind: 'microphone', start, end, label: 'Voice take', active: tool === 'microphone', state: 'ready',
        detailText: `${pass.seconds.toFixed(2)} s · ${current.voice.passage.loop ? `pass ${pass.index + 1}${pass.complete ? '' : ' (partial)'} · ` : ''}captured at bar ${timeMap(detail.project).label(current.voice.passage.start)} · not kept`,
        inner: wave(peaks)});
      const changed = editedOf(current);
      if (changed) {
        const part = changed.samples.subarray(Math.min(pass.start, changed.samples.length), Math.min(pass.end, changed.samples.length));
        changed.peaks ??= takePeaks({samples: part});
        blocks += blockMarkup({kind: 'microphone', start, end: part.length ? draftSpan(detail.project, start, part.length / current.sampleRate).end : start + .25, label: 'Voice take · edited', active: tool === 'microphone', state: 'edited',
          detailText: `${(part.length / current.sampleRate).toFixed(2)} s of the Audio Editor edit · same position · not kept`, inner: wave(changed.peaks), row: 3});
      }
      return blocks;
    }
    const seconds = current.frames / current.sampleRate;
    const {start, end} = draftSpan(detail.project, anchor(), seconds);
    peaks ??= takePeaks(current);
    return blockMarkup({kind: 'microphone', start, end, label: 'Microphone take', active: tool === 'microphone', state: 'ready',
      detailText: `${seconds.toFixed(2)} s · peak ${dbfs(current.peak)} · not kept`, inner: wave(peaks)});
  }

  // The Beat Maker's rhythm from its origin, for as many placements as Add will make.
  // It takes the first row below the other drafts.
  function beatsBlock(others) {
    const draft = beats.draft();
    if (!draft) return '';
    const rows = [...others.matchAll(/grid-row:(\d+)/g)].map(match => Number(match[1]));
    return blockMarkup({kind: 'beats', start: draft.start, end: draft.end, label: 'Beat Maker loop', active: tool === 'beats', state: 'ready', row: Math.max(0, ...rows) + 1,
      detailText: `${draft.rings} Part${draft.rings === 1 ? '' : 's'} · ${draft.bars} bar${draft.bars === 1 ? '' : 's'} of ${draft.signature}${draft.repeats > 1 ? ` × ${draft.repeats}` : ''} · draft, not in the song`,
      past: ` · Add extends the song by ${round(draft.extendBy)} beats to ${draft.endLabel}`});
  }

  function bassBlock(others) {
    const draft = bass.draft();
    if (!draft) return '';
    const rows = [...others.matchAll(/grid-row:(\d+)/g)].map(match => Number(match[1]));
    return blockMarkup({kind: 'bass', start: draft.start, end: draft.end, label: 'Bass loop', active: tool === 'bass', state: 'ready', row: Math.max(0, ...rows) + 1,
      detailText: `${draft.notes} note${draft.notes === 1 ? '' : 's'} · ${draft.bars} bar${draft.bars === 1 ? '' : 's'} · draft, not in the song`});
  }

  function drafts() { const others = keyboardBlock() + micBlock(); const rhythm = others + beatsBlock(others); return rhythm + bassBlock(rhythm); }

  // ---- Voice takes recorded against the song (#67) ------------------------------------------------------------
  // A finished capture: the take becomes the page's unkept take, its passes are derived from its clock origin.
  function adoptVoice(result) {
    const next = result.take;
    next.voice = {passage: result.passage, origin: result.origin, stop: result.stop, compensation: result.compensation, revision: result.revision,
      timing: result.timing, source: result.source, sourceStatus: result.sourceStatus, countIn: result.countIn, device: result.device, context: result.context,
      project: result.project, offset: Math.max(-VOICE.offset, Math.min(VOICE.offset, Number(preference('voice-offset', 0)) || 0)), chosen: null, split: null};
    derive(next);
    micWhere = 'captured'; micAudio = 'original'; added = null; unplaced = null; replaceAsked = false;
    const text = next.voice.split.passes.length ? `Recorded against the song: ${describePasses(next)}.` : 'Recorded, but no audio lies after the passage start: the take is kept in this page as a free take.';
    if (recorder) recorder.adopt(next, text);
    else retainTake(next);
    take = next; takeProject = result.project; peaks = null; edited = null;
    publish(next);
    say(text);
    paintMicrophone(); paintLane(); paintBar();
  }
  function derive(current) {
    const v = current.voice;
    v.split = voicePasses({frames: current.frames, sampleRate: current.sampleRate, firstFrame: current.firstFrame, origin: v.origin,
      compensation: v.compensation.seconds, offset: v.offset / 1000, passage: v.passage, stop: v.stop, samples: current.samples});
    if (v.chosen == null || !v.split.passes.some(p => p.index === v.chosen)) v.chosen = defaultVoicePass(v.split.passes);
  }
  const chosenPass = current => current?.voice?.split?.passes.find(p => p.index === current.voice.chosen) || null;
  // The arrangement span of the chosen pass: from the passage start (plus `at` when the take began late).
  function voicePlaced(current) {
    const pass = chosenPass(current);
    if (!pass || !detail) return null;
    const map = timeMap(detail.project), from = map.seconds(current.voice.passage.start) + pass.at;
    return {pass, start: map.beats(from), end: map.beats(from + pass.seconds), map};
  }
  function describePasses(current) {
    const {passes, short, truncated} = current.voice.split;
    const loop = current.voice.passage.loop;
    const text = loop ? `${passes.length} pass${passes.length === 1 ? '' : 'es'} of the loop, each placed at bar ${timeMap(detail.project).label(current.voice.passage.start)}` : `one take from bar ${timeMap(detail.project).label(current.voice.passage.start)}`;
    return text + (short ? `; ${short} sliver${short === 1 ? '' : 's'} shorter than ${VOICE.minimum * 1000} ms left out` : '') + (truncated ? `; ${truncated} later pass${truncated === 1 ? '' : 'es'} beyond the limit left out` : '');
  }
  // Tells Sample Lab where the take belongs (its placement is provenance, never written by itself).
  function publish(current) {
    const v = current?.voice, pass = chosenPass(current);
    if (!v || !current.key) return;
    setPlacement(current.key, pass ? {project: v.project, anchor: v.passage.start, zero: v.split.zero, sampleRate: current.sampleRate,
      pass: {index: pass.index, start: pass.start, end: pass.end, at: pass.at}, label: `bar ${timeMap(detail.project).label(v.passage.start)}`, offset: v.offset,
      revision: v.revision, timing: v.timing, source: v.source, compensation: v.compensation.seconds} : null);
  }
  // The Audio Editor's edit of the take (Sample Lab), assembled once per edit.
  function editedOf(current) {
    const draft = current?.key ? draftOf(current.key, current.sampleRate) : null;
    if (!draft) { edited = null; return null; }
    if (edited?.key !== draft.key || edited.take !== current) edited = {key: draft.key, take: current, draft, samples: assemble(current.samples, draft.sequence, draft.fadeFrames)};
    return edited;
  }
  // Record against the song never silently replaces an unkept take, nor runs beside a free recording.
  function mayRecordVoice() {
    if (recorder && ['recording', 'requesting', 'saving'].includes(recorder.state)) { say('Stop the free recording first.', true); paintBar(); return false; }
    if (micDraft() && !replaceAsked) { replaceAsked = 'voice'; paintCentre(); return false; }
    return true;
  }
  // A running voice capture stops and its take is collected before the tool or dock goes away.
  async function voiceStopped() { if (voice.recording) voice.stop(); await voice.settled(); }
  function setOffset(value) {
    const current = micDraft();
    if (!current?.voice) return;
    const next = Math.max(-VOICE.offset, Math.min(VOICE.offset, Math.round(Number(value) || 0)));
    // A field that loses focus reports its unchanged value again: nothing moves, so nothing is redrawn under the pointer.
    if (next === current.voice.offset) return;
    current.voice.offset = next;
    remember('voice-offset', current.voice.offset);
    derive(current); publish(current);
    peaks = null; if (edited) edited.peaks = null;
    say(`Placement adjusted by ${current.voice.offset > 0 ? '+' : ''}${current.voice.offset} ms: the take now sounds ${current.voice.offset >= 0 ? 'later' : 'earlier'} against the song. The recorded audio is unchanged.`);
    paintMicrophone(); paintLane(); paintBar();
  }
  function choosePass(index) {
    const current = micDraft();
    if (!current?.voice?.split.passes.some(p => p.index === index)) return;
    current.voice.chosen = index; peaks = null; if (edited) edited.peaks = null;
    publish(current);
    say(`Using pass ${index + 1}. The other passes stay in the take.`);
    paintMicrophone(); paintLane(); paintBar();
  }
  // The audio of the chosen pass, original or edited, for listening and adding.
  function passAudio(current, which = 'original') {
    const pass = chosenPass(current);
    if (!pass) return null;
    const samples = which === 'edited' ? editedOf(current)?.samples : current.samples;
    if (!samples) return null;
    return samples.subarray(Math.min(pass.start, samples.length), Math.min(pass.end, samples.length));
  }

  // ---- The arrangement's draft lane (composition.js asks for it while the dock is open) -----------------------

  // ---- The arrangement's draft lane (composition.js asks for it while the dock is open) -----------------------
  function laneMarkup(current, percent) {
    if (!open || !current) return '';
    // Studio paints the arrangement before it attaches the dock: the lane already belongs to the project shown.
    if (current.project.id !== projectId()) detail = current;
    return `<div class="arrange-row lane-row draft-row f-intent" id="draft-row">
      <div class="track-head draft-head"><i class="stripe" aria-hidden="true"></i>${icon('pin')}<span class="name"><strong>Draft</strong><small class="ui-note">Not in the project</small></span></div>
      <div class="track-lane draft-lane" id="draft-lane" data-draft-lane title="Click to set the insertion point">${drafts()}</div></div>`;
  }
  function paintLane() {
    const lane = document.getElementById('draft-lane');
    if (!lane || !detail) return;
    const focused = lane.contains(document.activeElement) ? document.activeElement.dataset.draft : null;
    lane.innerHTML = drafts();
    if (focused) lane.querySelector(`[data-draft="${focused}"]`)?.focus({preventScroll: true});
    places.paint();
  }

  // ---- The dock's own bar -----------------------------------------------------------------------------------
  function barMarkup() {
    const [, label, glyph] = DOCK_TOOLS.find(([id]) => id === tool);
    const beat = anchor(), head = playheadBeat(detail), chosen = selectionStart(detail);
    const map = timeMap(detail.project);
    const expand = EXPANDS[tool];
    return `<div class="creative-dock-bar" role="toolbar" aria-label="Creative dock">
        <h2 class="dock-title" data-dock-title="${tool}">${icon(glyph)}<span>${escape(label)}</span></h2>
        <div class="dock-insert" role="group" aria-label="Insertion point">
          <label title="Where a draft starts on the Timeline, in quarter-note beats">${icon('pin')}<span class="label-text">Insert at</span>
            <input type="number" name="dock-insert" min="0" step="any" value="${beat}" aria-label="Insertion point in beats"></label>
          <output data-dock-insert-label title="Bar, beat and time of the insertion point through the Tempo Map">bar ${escape(map.label(beat))} · ${clock(map.seconds(beat))}</output>
          <button type="button" class="icon-only" data-dock="insert-step" data-value="-1" aria-label="Insertion point one bar earlier" title="One bar earlier" ${beat <= 0 ? 'disabled' : ''}>−</button>
          <button type="button" class="icon-only" data-dock="insert-step" data-value="1" aria-label="Insertion point one bar later" title="One bar later">+</button>
          <button type="button" data-dock="insert-playhead" ${head === undefined ? 'disabled title="The playhead follows only a render whose timing matches this composition"' : 'title="Insert where the Timeline playhead is"'}>${icon('play')}<span class="label-text">Playhead</span></button>
          <button type="button" data-dock="insert-selection" ${chosen ? `title="${escape(`Insert at the start of ${chosen.label}`)}"` : 'disabled title="Select a Clip, Audio Clip or Section first"'}>${icon('clip')}<span class="label-text">Selection</span></button>
        </div>
        <span class="dock-spacer"></span>
        ${expand ? `<button type="button" data-dock="expand" data-tool="${tool}" title="${escape(expand[1])}; the draft stays">${icon('fit')}<span class="label-text">${escape(expand[0])}</span></button>` : ''}
        ${collapsed ? '' : `<button type="button" class="icon-only" data-dock="focus" data-shortcut="tool.focus" aria-pressed="${proportions.focused(tool)}" aria-label="Focus the tool" title="${proportions.focused(tool) ? 'Show the Timeline again' : 'Give the whole workspace to the tool'}">${icon('focus')}</button>
        <button type="button" class="icon-only" data-dock="reset-size" aria-label="Reset the proportions" title="Reset the Timeline and tool proportions">${icon('reset-layout')}</button>`}
        <button type="button" class="icon-only" data-dock="collapse" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Expand the dock' : 'Collapse the dock'}" title="${collapsed ? 'Expand' : 'Collapse'}">${icon(collapsed ? 'expand-up' : 'collapse')}</button>
        <button type="button" class="icon-only" data-dock="close" aria-label="Close the creative dock" title="Close (drafts stay in this page)">${icon('close')}</button>
      </div>
      ${messageMarkup()}`;
  }
  function say(text, isAlert = false) { message = text; alert = isAlert; }
  const messageMarkup = () => `<p class="dock-message muted ${alert ? 'alert' : 'ui-note'}" role="status" data-dock-message>${escape(message)}</p>`;
  function paintMessage() { const box = root.querySelector('[data-dock-message]'); if (box) box.outerHTML = messageMarkup(); }
  function paintBar() {
    const bar = root.querySelector('[data-dock-bar]');
    if (!bar || !detail) return;
    const focus = bar.contains(document.activeElement) ? {dock: document.activeElement.dataset.dock, value: document.activeElement.dataset.value, name: document.activeElement.name} : null;
    bar.innerHTML = barMarkup();
    if (focus) (focus.name ? bar.querySelector(`[name="${focus.name}"]`) : bar.querySelector(`[data-dock="${focus.dock}"]${focus.value ? `[data-value="${focus.value}"]` : ''}:not([disabled])`))?.focus({preventScroll: true});
  }

  // ---- The microphone tool ----------------------------------------------------------------------------------
  // A take recorded against the song: where it was captured, the passes, the timing evidence, the placement
  // adjustment, listening alone and with the song, the routes to Sample Lab and Add to Arrangement.
  function voiceCard(current) {
    const v = current.voice, pass = chosenPass(current), p = detail.project, map = timeMap(p);
    const changed = editedOf(current);
    if (micAudio === 'edited' && !changed) micAudio = 'original';
    const placed = voicePlaced(current);
    const tracks = p.audio_tracks || [];
    if (micTrack && !tracks.some(t => t.id === micTrack)) micTrack = '';
    const ms = value => value == null ? 'not reported' : `${(value * 1000).toFixed(1)} ms`;
    const c = v.compensation;
    const warnings = [];
    if (v.timing !== timingKey(p)) warnings.push('The Tempo Map changed since this take was recorded: it keeps its position from the passage start in seconds, so it may no longer line up with the music as you heard it.');
    else if (v.revision !== detail.revision) warnings.push(`The composition changed since this take was recorded against revision ${short(v.revision)}; its timing is the same, so it is still placed where you sang.`);
    if (current.missing) warnings.push(`The microphone delivered no audio for ${(current.missing / current.sampleRate * 1000).toFixed(0)} ms while recording; that time is silence in the take, so later audio keeps its place.`);
    if (current.drift > current.sampleRate * VOICE.drift) warnings.push(`The microphone input fell out of step with the song clock by up to ${Math.round(current.drift / current.sampleRate * 1000)} ms while recording: later audio may be placed early by that much.`);
    if (pass.silent) warnings.push('This pass is silent. Check the microphone input or level.');
    if (current.clipped) warnings.push(`${current.clipped} samples reached full scale (clipping). Listen before adding, or record again with less input level.`);
    if (v.sourceStatus === 'compatible') warnings.push('The accompaniment was an outdated render with the same timing.');
    const passes = v.split.passes.length > 1 || v.passage.loop ? `<div class="overdub-passes" role="group" aria-label="Recorded passes"><span class="quiet">Passes</span><span class="segmented">${v.split.passes.map(item =>
      `<button type="button" data-dock="voice-pass" data-value="${item.index}" aria-pressed="${item.index === v.chosen}" title="${escape(`${item.seconds.toFixed(2)} s${item.complete ? '' : ' · partial (stopped before the loop end)'}${item.silent ? ' · silent' : ''}`)}">Pass ${item.index + 1}${item.complete ? '' : ' · partial'}${item.silent ? ' · silent' : ''}</button>`).join('')}</span></div>` : '';
    const target = micTrack ? `Audio Track ${tracks.find(t => t.id === micTrack)?.name}` : 'a new Audio Track';
    const at = micWhere === 'captured' ? placed.start : anchor();
    const reach = audioReach(p, at, pass.seconds);
    const material = micAudio === 'edited' ? 'the Audio Editor edit of the pass (kept as a derived Sample of the Recording)' : `pass ${pass.index + 1} (take frames ${pass.start}–${pass.end})`;
    return `<div class="dock-take surface" data-dock-take="voice">
      <dl class="kb-facts dock-take-facts"><dt>Take</dt><dd>${(current.frames / current.sampleRate).toFixed(2)} s · mono · ${current.sampleRate} Hz · peak ${escape(dbfs(current.peak))} · ${escape(current.device || v.device || 'the default microphone')} · page-local, not kept</dd>
        <dt>Captured</dt><dd data-dock-voice-captured>against ${escape(v.source.toLowerCase())} from ${escape(where(v.passage.start))}${v.passage.loop ? `, a loop of ${round(v.passage.end - v.passage.start)} beats` : ''}${v.countIn ? ` after ${v.countIn.toFixed(2)} s of count-in (kept in the take, not placed)` : ''}</dd>
        <dt>Placed</dt><dd data-dock-voice-placed>${escape(describePasses(current))}: ${pass.seconds.toFixed(2)} s from ${escape(where(placed.start))}${pass.at ? ` (the take began ${(pass.at * 1000).toFixed(0)} ms after the passage start)` : ''}</dd>
        <dt>Timing</dt><dd data-dock-voice-timing>Take frame ${v.split.zero.toFixed(1)} is the passage start: the song clock plus the latencies the browser reports (buffer ${ms(c.base)}, output ${ms(c.output)}, input ${ms(c.input)}; ${(c.seconds * 1000).toFixed(1)} ms in all)${v.offset ? `, adjusted by ${v.offset > 0 ? '+' : ''}${v.offset} ms` : ''}. The microphone, interface and headphones may add delay the browser does not report: adjust by ear.</dd></dl>
      ${warnings.map(text => `<p class="take-warning" role="alert">${escape(text)}</p>`).join('')}
      ${passes}
      <div class="tools dock-voice-adjust"><label title="Move the take later (+) or earlier (−) against the song when you hear a steady offset; the recorded audio does not change">Adjust <input type="number" name="dock-voice-offset" min="-${VOICE.offset}" max="${VOICE.offset}" step="1" value="${v.offset}" aria-label="Placement adjustment in milliseconds"> ms</label>
        <button type="button" class="icon-only" data-dock="voice-nudge" data-value="-10" aria-label="10 ms earlier" title="10 ms earlier">−</button><button type="button" class="icon-only" data-dock="voice-nudge" data-value="10" aria-label="10 ms later" title="10 ms later">+</button>
        <button type="button" data-dock="voice-nudge" data-value="0" ${v.offset ? '' : 'disabled'}>Reset</button></div>
      <div class="tools">
        <button type="button" data-dock="mic-listen">${icon('play')}<span class="label-text">Listen</span></button>
        <button type="button" data-dock="voice-with-song" ${voice.recording ? 'disabled' : ''} title="Play the pass with the song from one bar before it">${icon('preview')}<span class="label-text">With song</span></button>
        ${changed ? `<button type="button" data-dock="voice-listen-edited">${icon('play')}<span class="label-text">Listen edited</span></button>
          <button type="button" data-dock="voice-edited-with-song" ${voice.recording ? 'disabled' : ''}>${icon('preview')}<span class="label-text">Edited with song</span></button>` : ''}
        <button type="button" data-dock="mic-discard">${icon('delete')}<span class="label-text">Discard</span></button></div>
      <h3>Transform</h3>
      <div class="tools">
        <button type="button" data-dock="voice-route" data-value="edit" title="Trim and edit the take with the Audio Editor; the edit appears here at the same position">${icon('audio')}<span class="label-text">Edit in Sample Lab</span></button>
        <button type="button" data-dock="voice-route" data-value="melody" title="Audio to Melody of the chosen pass in Sample Lab; its notes can be added where you sang them">${icon('pattern')}<span class="label-text">Audio to Melody</span></button>
        <button type="button" data-dock="voice-route" data-value="instrument" title="Keep the take and make a sampled Instrument of the chosen pass in Sample Lab; then play it on the Keyboard">${icon('keys')}<span class="label-text">Create Instrument</span></button></div>
      ${writable() ? `<h3>Add to Studio</h3>
        <div class="tools">${changed ? `<label class="dock-field">Audio <select name="dock-mic-audio"><option value="original" ${micAudio === 'original' ? 'selected' : ''}>Original pass</option><option value="edited" ${micAudio === 'edited' ? 'selected' : ''}>Edited (Audio Editor)</option></select></label>` : ''}
          <label class="dock-field">Place at <select name="dock-mic-where"><option value="captured" ${micWhere === 'captured' ? 'selected' : ''}>Where it was recorded (${escape(`bar ${map.label(placed.start)}`)})</option><option value="insertion" ${micWhere === 'insertion' ? 'selected' : ''}>The insertion point (${escape(`bar ${map.label(anchor())}`)})</option></select></label>
          <label class="dock-field">Place on <select name="dock-mic-track"><option value="">New Audio Track</option>${tracks.map(t => `<option value="${escape(t.id)}" ${t.id === micTrack ? 'selected' : ''}>${escape(t.name)}</option>`).join('')}</select></label></div>
        <p class="quiet" data-dock-mic-plan data-doc="dock.keep-take">Adds ${escape(material)} to ${escape(target)} at ${escape(where(at))}${extension(reach)}.</p>
        ${recorder?.keepForm({submit: 'Add to Studio', discard: false}) || ''}`
        : `<p class="quiet">${detail.protected ? 'This reference project is protected: the take can be heard and edited, not added.' : 'Use a v2 composition to add the take.'}</p>`}</div>`;
  }
  const extension = reach => reach.extendBy ? `, extending the song from ${where(detail.project.beats)} to ${where(reach.songEnd)} in the same edit` : '';
  function takeBodyMarkup() {
    const current = micDraft();
    let body = '';
    if (take && !current) {
      body = `<div class="dock-take surface" data-dock-take="other"><p>An unkept take of ${(take.frames / take.sampleRate).toFixed(2)} s was recorded while another project was open. It is kept in this page for that project.</p>
        <div class="tools"><button type="button" data-dock="mic-discard">${icon('delete')}<span class="label-text">Discard that take</span></button></div></div>`;
    } else if (current?.voice && chosenPass(current)) {
      body = voiceCard(current);
    } else if (current) {
      const seconds = current.frames / current.sampleRate, span = draftSpan(detail.project, anchor(), seconds);
      const p = detail.project, reach = audioReach(p, span.start, seconds);
      const tracks = p.audio_tracks || [];
      if (micTrack && !tracks.some(t => t.id === micTrack)) micTrack = '';
      const target = micTrack ? `Audio Track ${tracks.find(t => t.id === micTrack)?.name}` : 'a new Audio Track';
      body = `<div class="dock-take surface" data-dock-take="ready">
        <dl class="kb-facts dock-take-facts"><dt>Take</dt><dd>${seconds.toFixed(2)} s · mono · ${current.sampleRate} Hz · peak ${escape(dbfs(current.peak))}${current.clipped ? ` · <strong class="take-clip">${current.clipped} clipped samples</strong>` : ''}${current.silent ? ' · <span class="take-warning">silent</span>' : ''}</dd>
          <dt>From</dt><dd>${escape(current.device || 'the default microphone')} · page-local, not kept</dd>
          <dt>Draft</dt><dd data-dock-mic-span>from ${escape(where(span.start))}, ${round(span.end - span.start)} beats</dd></dl>
        ${current.clipped ? `<p class="take-warning" role="alert" data-take-clipping>${current.clipped} samples reached full scale (clipping). Listen before adding, or record again with less input level.</p>` : ''}
        <div class="tools">
          <button type="button" data-dock="mic-listen">${icon('play')}<span class="label-text">Listen</span></button>
          <button type="button" data-dock="expand" title="Trim, edit, turn into notes (Audio to Melody) or a sampled Instrument in Sample Lab; the take stays">${icon('audio')}<span class="label-text">Edit in Sample Lab</span></button>
          <button type="button" data-dock="mic-discard">${icon('delete')}<span class="label-text">Discard</span></button></div>
        ${writable() ? `<h3>Add to Studio</h3>
          <label class="dock-field">Place on <select name="dock-mic-track"><option value="">New Audio Track</option>${tracks.map(t => `<option value="${escape(t.id)}" ${t.id === micTrack ? 'selected' : ''}>${escape(t.name)}</option>`).join('')}</select></label>
          <p class="quiet" data-dock-mic-plan data-doc="dock.keep-take">Adds the whole take to ${escape(target)} at ${escape(where(span.start))}${extension(reach)}.</p>
          ${recorder?.keepForm({submit: 'Add to Studio', discard: false}) || ''}`
          : `<p class="quiet">${detail.protected ? 'This reference project is protected: the take can be heard and edited, not added.' : 'Use a v2 composition to add the take.'}</p>`}</div>`;
    } else if (!added && !unplaced) {
      body = `<p class="quiet dock-empty ui-note">No take yet. Its details, listening, editing and Keep appear here.</p>`;
    }
    if (unplaced) body += `<div class="dock-take surface take-warning" data-dock-unplaced><p>The take was kept as Recording ${escape(unplaced.name)} but not placed: ${escape(unplaced.error)}</p>
      <div class="tools"><button type="button" data-dock="mic-place-again">${icon('send')}<span class="label-text">Place it at ${escape(where(unplaced.beat ?? anchor()))}</span></button></div></div>`;
    if (added) body += `<div class="kb-added surface" data-dock-added><p>Added the take as one Audio Clip on ${escape(added.track)} at ${escape(where(added.beat))}${added.extendBy ? `, extending the song by ${round(added.extendBy)} beats to ${escape(where(added.songEnd))}` : ''} (revision ${escape(short(added.revision))}). Recording ${escape(added.name)} stays registered; its credits stay open until you settle them.</p>
      <div class="tools"><button type="button" data-dock="mic-undo">${icon('undo')}<span class="label-text">Undo adding the take</span></button></div></div>`;
    return `<div data-dock-mic-body>${body}</div>`;
  }

  // ---- The Voice desk: capture and input left, the take's waveform centred, the take and its edits right ----------
  function voiceSideHead(side, glyph, label) {
    const hidden = voiceSides.has(side);
    return `<div class="voice-side-head"><h3 class="voice-heading">${icon(glyph)}<span class="label-text">${escape(label)}</span></h3>
      <button type="button" class="icon-only voice-side-toggle" data-dock="voice-side" data-value="${side}" aria-expanded="${!hidden}" aria-controls="voice-side-${side}"
        aria-label="${escape(`${hidden ? 'Show' : 'Hide'} ${label.toLowerCase()}`)}" title="${escape(`${hidden ? 'Show' : 'Hide'} ${label.toLowerCase()}`)}">${icon('collapse')}</button></div>`;
  }
  function voiceDeskMarkup() {
    return `<div class="voice-desk" data-voice-desk data-hidden-sides="${[...voiceSides].join(' ')}" ${tool === 'microphone' ? '' : 'hidden'}>
      <section class="voice-side voice-capture" data-voice-side="capture" aria-label="Capture">${voiceSideHead('capture', 'microphone', 'Capture')}
        <div class="voice-side-body" id="voice-side-capture"><div data-dock-voice class="overdub"></div><div data-dock-microphone></div></div></section>
      <div class="voice-centre" data-voice-centre role="group" aria-label="Take"></div>
      <section class="voice-side voice-takes" data-voice-side="takes" aria-label="Take and edit">${voiceSideHead('takes', 'recording', 'Take and edit')}
        <div class="voice-side-body" id="voice-side-takes" data-voice-takes></div></section></div>`;
  }
  function toggleVoiceSide(side) {
    if (voiceSides.has(side)) voiceSides.delete(side); else voiceSides.add(side);
    remember('voice-sides', [...voiceSides]);
    const desk = root.querySelector('[data-voice-desk]');
    if (!desk) return;
    desk.dataset.hiddenSides = [...voiceSides].join(' ');
    const head = desk.querySelector(`[data-voice-side=${side}] .voice-side-head`);
    const label = side === 'capture' ? ['microphone', 'Capture'] : ['recording', 'Take and edit'];
    head.outerHTML = voiceSideHead(side, ...label);
    desk.querySelector(`[data-dock=voice-side][data-value=${side}]`)?.focus({preventScroll: true});
    centreShape = '';
    paintCentre();
  }
  function voiceState() {
    const capture = voice.captureState;
    if (capture === 'requesting' || recorder?.state === 'requesting') return 'requesting';
    if (capture === 'count-in') return 'count-in';
    if (capture || recorder?.state === 'recording') return 'recording';
    if (recorder?.state === 'saving' || placing) return 'saving';
    if (micDraft()) return 'ready';
    if (take) return 'other';
    if (unplaced?.project === projectId()) return 'unplaced';
    if (added?.project === projectId()) return 'placed';
    return 'idle';
  }
  function liveText(state) {
    const live = voice.live();
    if (state === 'requesting') return 'Allow the microphone in the browser. Nothing is recorded yet.';
    if (state === 'count-in') return live ? `Recording starts at ${where(live.start)}.` : '';
    if (state === 'recording' && live) return `${live.seconds.toFixed(1)} s${live.loop ? ` · pass ${live.pass}` : ''} · against the song from ${where(live.start)}${live.device ? ` · ${live.device}` : ''}`;
    if (state === 'recording') return `${(trace.seconds || 0).toFixed(1)} of ${TAKE_SECONDS} s · free take, placed at ${where(anchor())}`;
    return '';
  }
  function stateText(state) {
    const current = micDraft(), placed = current?.voice ? voicePlaced(current) : null;
    if (state === 'idle') return ['No take', ''];
    if (state === 'requesting') return ['Waiting for the microphone', liveText(state)];
    if (state === 'count-in') return ['Counting in', liveText(state)];
    if (state === 'recording') return ['Recording', liveText(state)];
    if (state === 'saving') return ['Adding the take', ''];
    const clipping = current?.clipped ? ' · clipping' : '';
    if (state === 'ready' && placed) return ['Take ready, not kept', `Pass ${placed.pass.index + 1} of ${current.voice.split.passes.length} · ${placed.pass.seconds.toFixed(2)} s from ${where(placed.start)}${clipping}`];
    if (state === 'ready') return ['Take ready, not kept', `${(current.frames / current.sampleRate).toFixed(2)} s · placed at ${where(anchor())} when added${clipping}`];
    if (state === 'other') return ['Take of another project', ''];
    if (state === 'unplaced') return ['Kept, not placed', unplaced.error];
    return ['Added', `${added.track} at ${where(added.beat)}`];
  }
  const STATE_GLYPH = {idle: 'microphone', requesting: 'microphone', 'count-in': 'clock', recording: 'record', saving: 'keep', ready: 'recording', other: 'warn', unplaced: 'warn', placed: 'keep'};
  function monitorText(state) {
    const m = voice.monitor;
    if (state === 'recording' && !voice.captureState) return 'Free take: the song does not play';
    return m.playing ? `Hearing ${m.source}${m.click ? ' with the click' : ''}` : m.source ? `${m.source} loaded, not playing` : 'The song is not loaded';
  }
  const monitorMarkup = state => `${escape(monitorText(state))}<span class="ui-note">. The microphone is never played back.</span>`;
  function waveMarkup(state) {
    const current = micDraft();
    if (state === 'recording' || state === 'count-in' || state === 'requesting') {
      return `<svg class="voice-wave-svg live" viewBox="0 0 ${TRACE_LENGTH} 100" preserveAspectRatio="none" aria-hidden="true"><line class="voice-axis" x1="0" x2="${TRACE_LENGTH}" y1="50" y2="50"/><path data-voice-trace d="${tracePath()}"/></svg>`;
    }
    const source = current || (state === 'placed' ? added : null);
    const peaks = source === current && current ? (centrePeaks?.take === current ? centrePeaks.values : (centrePeaks = {take: current, values: takePeaks(current, WAVE_BINS)}).values) : source?.peaks;
    if (!peaks) return `<svg class="voice-wave-svg empty" viewBox="0 0 ${WAVE_BINS} 100" preserveAspectRatio="none" aria-hidden="true"><line class="voice-axis" x1="0" x2="${WAVE_BINS}" y1="50" y2="50"/></svg>`;
    const top = Math.max(...peaks, 1e-9);
    const path = Array.from(peaks, (v, i) => `M${i + 0.5} ${(50 - 46 * v / top).toFixed(1)}V${(50 + 46 * v / top).toFixed(1)}`).join('');
    let marks = '';
    if (current?.voice?.split) {
      const x = frame => (WAVE_BINS * frame / current.frames).toFixed(2);
      marks = current.voice.split.passes.map(pass => `<rect class="voice-pass${pass.index === current.voice.chosen ? ' chosen' : ''}" data-voice-pass="${pass.index}" x="${x(pass.start)}" y="0" width="${Math.max(0.5, x(pass.end) - x(pass.start))}" height="100"/>`).join('')
        + `<line class="voice-zero" data-voice-zero x1="${x(current.voice.split.zero)}" x2="${x(current.voice.split.zero)}" y1="0" y2="100"/>`;
    }
    return `<svg class="voice-wave-svg${state === 'placed' ? ' placed' : ''}" viewBox="0 0 ${WAVE_BINS} 100" preserveAspectRatio="none" aria-hidden="true">${marks}<path class="voice-peaks" d="${path}"/></svg>`;
  }
  function tracePath() {
    return trace.map((v, i) => `M${i + 0.5} ${(50 - 48 * v).toFixed(1)}V${(50 + 48 * v).toFixed(1)}`).join('') || 'M0 50';
  }
  function waveLabel(state) {
    const current = micDraft();
    if (state === 'recording') return 'Live input level of the recording';
    if (current?.voice?.split) return `Waveform of the take: ${current.voice.split.passes.length} pass${current.voice.split.passes.length === 1 ? '' : 'es'}, pass ${current.voice.chosen + 1} chosen; the line marks the passage start`;
    if (current) return `Waveform of the free take, ${(current.frames / current.sampleRate).toFixed(2)} s`;
    if (state === 'placed') return 'Waveform of the added take';
    return 'No take';
  }
  function centreControls(state) {
    if (state === 'requesting') return `<button type="button" data-dock="voice-stop" data-shortcut="tool.record">${icon('stop')}<span class="label-text">Cancel</span></button>`;
    if (state === 'recording' || state === 'count-in') return `<button type="button" class="primary" data-dock="voice-stop" data-shortcut="tool.record">${icon('stop')}<span class="label-text">Stop</span></button>`;
    if (voiceSides.has('capture') && ['idle', 'ready', 'placed', 'unplaced'].includes(state)) return `<button type="button" data-dock="voice-record" data-shortcut="tool.record" title="Open the microphone, count in, then record it against the song">${icon('record')}<span class="label-text">Record</span></button>`;
    return '';
  }
  function confirmMarkup() {
    if (!replaceAsked) return '';
    return `<div class="take-confirm surface" role="alertdialog" aria-label="Replace the take" data-voice-confirm><p>Record${replaceAsked === 'voice' ? ' against the song' : ' again'} replaces the unkept take. It was not added and cannot be recovered.</p>
      <div class="tools"><button type="button" data-dock="mic-replace">Replace and record</button><button type="button" data-dock="mic-keep">Keep the take</button></div></div>`;
  }
  function paintCentre() {
    const box = root.querySelector('[data-voice-centre]');
    if (!box || tool !== 'microphone' || !detail) return;
    const state = voiceState(), current = micDraft();
    const shape = [state, replaceAsked, voiceSides.has('capture'), current?.key, current?.voice?.chosen, current?.voice?.offset, centrePeaks?.take === current, added?.revision, unplaced?.name].join('|');
    const [label, text] = stateText(state);
    if (shape === centreShape) {
      const detailBox = box.querySelector('[data-voice-detail]');
      if (detailBox && detailBox.textContent !== text) detailBox.textContent = text;
      const monitor = box.querySelector('[data-voice-monitor]'), says = monitorMarkup(state);
      if (monitor && monitor.innerHTML !== says) monitor.innerHTML = says;
      const path = box.querySelector('[data-voice-trace]');
      if (path) { const d = tracePath(); if (path.getAttribute('d') !== d) path.setAttribute('d', d); }
      return;
    }
    const asked = Boolean(replaceAsked) && !centreAsked;
    centreAsked = Boolean(replaceAsked);
    centreShape = shape;
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset.dock : null;
    box.dataset.voiceState = state;
    box.innerHTML = `<div class="voice-status" data-voice-status><span class="voice-state ${state}" data-voice-state="${state}" data-doc="dock.voice-take">${icon(STATE_GLYPH[state])}<strong>${escape(label)}</strong></span>
        <span class="voice-detail" data-voice-detail role="status">${escape(text)}</span>${centreControls(state)}</div>
      ${confirmMarkup()}
      <div class="voice-wave" data-voice-wave role="img" aria-label="${escape(waveLabel(state))}">${waveMarkup(state)}</div>
      <p class="voice-monitor" data-voice-monitor>${monitorMarkup(state)}</p>`;
    if (asked) box.querySelector('[data-dock=mic-keep]')?.focus({preventScroll: true});
    else if (focus) (box.querySelector(`[data-dock="${focus}"]`) || box.querySelector('[data-dock=voice-record], [data-dock=voice-stop]'))?.focus({preventScroll: true});
  }
  function traceLevel(value, seconds = null) {
    if (trace.length >= TRACE_LENGTH) trace.shift();
    trace.push(Math.max(0, Math.min(1, value || 0)));
    if (seconds != null) trace.seconds = seconds;
  }
  function paintMicrophone() {
    const host = root.querySelector('[data-dock-microphone]');
    if (!host || tool !== 'microphone' || !detail) return;
    const body = root.querySelector('[data-dock-mic-body]');
    if (!body) { mountMicrophone(); return; }
    paintCentre();
    // The keep form keeps what the artist typed: only redraw the body when no field of it is being edited.
    if (body.contains(document.activeElement) && document.activeElement.matches('input,select,textarea')) {
      const plan = body.querySelector('[data-dock-mic-plan]'), spanBox = body.querySelector('[data-dock-mic-span]');
      if (plan || spanBox) { const fresh = document.createElement('div'); fresh.innerHTML = takeBodyMarkup(); const p2 = fresh.querySelector('[data-dock-mic-plan]'), s2 = fresh.querySelector('[data-dock-mic-span]'); if (plan && p2) plan.innerHTML = p2.innerHTML; if (spanBox && s2) spanBox.innerHTML = s2.innerHTML; }
      return;
    }
    const focus = body.contains(document.activeElement) ? {dock: document.activeElement.dataset.dock, value: document.activeElement.dataset.value} : null;
    const fresh = document.createElement('div');
    fresh.innerHTML = takeBodyMarkup();
    const next = fresh.querySelector('[data-dock-mic-body]');
    body.replaceWith(next);
    if (focus?.dock) next.querySelector(`[data-dock="${focus.dock}"]${focus.value ? `[data-value="${focus.value}"]` : ''}`)?.focus({preventScroll: true});
  }
  function mountMicrophone() {
    const host = root.querySelector('[data-dock-microphone]'), takes = root.querySelector('[data-voice-takes]');
    if (!host || !takes) return;
    host.innerHTML = `<div class="dock-mic-bar tools"><span class="quiet" title="A take without the song, placed at the insertion point">Free take</span><span class="lab-record-slot" data-dock-recorder></span></div>`;
    takes.innerHTML = takeBodyMarkup();
    centreShape = '';
    const slot = host.querySelector('[data-dock-recorder]');
    recorder?.dispose();
    recorder = createTakeRecorder(slot, {keep: keepTake, onTake: next => {
      if (next !== take) {
        // A take the dock has not seen was just recorded here (or in Sample Lab while this project was open).
        if (next) takeProject = projectId();
        take = next; peaks = null;
        if (!next) { takeProject = null; releaseListening(); }
        else { added = null; unplaced = null; }
      }
    }, onChange: () => {
      if (recorder?.message) { say(recorder.message, true); recorder.clearMessage(); paintMessage(); }
      if (recorder?.state === 'requesting') trace = [];
      paintMicrophone(); paintLane();
    }, onLevel: ({peak, seconds}) => { traceLevel(peak, seconds); paintCentre(); }});
    recorder.setProject({id: projectId(), editable: !detail.protected, reason: 'This reference project is protected: choose another project to record a take.'});
    take = recorder.take;
    if (take && takeProject == null) takeProject = projectId();
    paintMicrophone();
  }
  function releaseListening() { if (listenUrl) { URL.revokeObjectURL(listenUrl); listenUrl = null; } }
  function listen(which = 'original') {
    const current = micDraft();
    if (!current) return;
    releaseListening();
    const part = current.voice ? passAudio(current, which) : null;
    const audio = part ? describeTake({sampleRate: current.sampleRate, samples: part}) : current;
    listenUrl = URL.createObjectURL(encodeWav(audio));
    transport.load(part ? `Voice take${which === 'edited' ? ' · edited' : ''}, pass ${chosenPass(current).index + 1} (not kept)` : 'Microphone take (not kept)', listenUrl, null, {kind: 'Audition', project: projectId()});
  }
  async function withSong(which = 'original') {
    const current = micDraft(), placed = current && voicePlaced(current), part = current && passAudio(current, which);
    if (!placed || !part?.length) return;
    releaseListening();
    const map = timeMap(detail.project);
    const at = map.beats(map.seconds(current.voice.passage.start) + placed.pass.at);
    await voice.withSong({samples: part, sampleRate: current.sampleRate, at, label: which === 'edited' ? 'the edited take' : `pass ${placed.pass.index + 1} of the take`});
    say(voice.message);
    paintBar();
  }
  // Keeping (the existing Recording import) and placing (one audio_clip_add at the insertion point).
  async function upload(blob, filename, rights, name) {
    const response = await fetch('/api/audio-import?' + new URLSearchParams({project: projectId()}), {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream', 'X-Mia-Token': (await token).token,
        'X-Mia-Audio-Metadata': encodeURIComponent(JSON.stringify({filename, rights, ...(name ? {name} : {})}))}, body: blob});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data.result;
  }
  async function keepTake({blob, filename, name, rights, take: kept}) {
    if (takeProject !== projectId()) throw new Error('The take belongs to another project.');
    const track = micTrack, placedVoice = kept?.voice ? voicePlaced(kept) : null;
    // A take recorded against the song goes where it was recorded (or, chosen explicitly, to the insertion point).
    const beat = placedVoice && micWhere === 'captured' ? placedVoice.start : anchor();
    const which = placedVoice && micAudio === 'edited' ? editedOf(kept) : null;
    const record = await upload(blob, filename, rights, name);
    const assetKey = `asset:${projectId()}:${record.id}:${record.sha256}`;
    // The take's edits and placement continue on the kept Recording, as Sample Lab's own Keep does.
    if (kept?.key) { moveDraft(kept.key, assetKey); movePlacement(kept.key, assetKey); }
    let asset = record, range = placedVoice ? [placedVoice.pass.start, placedVoice.pass.end] : [0, record.frames];
    keptPeaks = kept?.samples ? takePeaks({samples: kept.samples.subarray(range[0], range[1])}, WAVE_BINS) : null;
    if (which) {
      try {
        asset = await op('audio_transform', {project_id: projectId(), asset_id: record.id, expected: record.sha256,
          recipe: {start: 0, end: record.frames, steps: [recipeStep(which.draft.sequence, which.draft.fadeFrames)]}, name: `${record.name} · edited`});
        range = [Math.min(range[0], asset.frames), Math.min(range[1], asset.frames)];
        if (range[1] - range[0] < 1) throw new Error('the edit has no audio in the chosen pass');
      } catch (error) {
        unplaced = {record, range: [placedVoice.pass.start, placedVoice.pass.end], beat, name: record.name, error: `the edited audio was not made: ${error.message}. The project was not changed`, project: projectId()};
        say(`The take was kept but not placed: ${error.message}`, true);
        paintMicrophone(); paintBar();
        return;
      }
    }
    await place(asset, beat, track, range, record);
  }
  // One revision: the Audio Clip, and a Section appended first when the take reaches past the song end.
  async function place(record, beat, track, range = [0, record.frames], recording = record) {
    placing = true;
    try {
      const current = await op('composition_inspect', {project_id: projectId()});
      const p = current.project;
      if (track && !(p.audio_tracks || []).some(t => t.id === track)) throw new Error('the chosen Audio Track no longer exists');
      const trackName = track ? p.audio_tracks.find(t => t.id === track).name : (recording.name || `Take ${stamp()}`);
      const reach = audioReach(p, round(beat), (range[1] - range[0]) / record.sample_rate);
      const steps = [];
      if (reach.extendBy) steps.push({action: 'section_append', args: {name: trackName.slice(0, 100), duration: reach.extendBy}});
      steps.push({action: 'audio_clip_add', args: {...(track ? {track} : {new_track: trackName}), asset: record.id, sha256: record.sha256,
        source_rate: record.sample_rate, source_start: range[0], source_end: range[1], start: round(beat), repeats: 1}});
      const result = await op('composition_apply', {project_id: projectId(), revision: current.revision, steps});
      added = {revision: result.revision, beat: round(beat), track: track ? `Audio Track ${trackName}` : `the new Audio Track ${trackName}`, name: recording.name, project: projectId(),
        asset: record.id, range, edited: record !== recording, peaks: keptPeaks, extendBy: reach.extendBy, songEnd: reach.songEnd};
      unplaced = null;
      const extended = reach.extendBy ? `, extending the song to ${where(reach.songEnd)}` : '';
      say(`Added the take at ${where(beat)}${extended} as one revision.`);
      await refresh();
    } catch (error) {
      unplaced = {record, range, beat, name: recording.name, error: `${error.message}. The project was not changed.`, project: projectId()};
      say(`The take was kept but not placed: ${error.message}`, true);
    } finally { placing = false; paintMicrophone(); paintBar(); }
  }
  async function undoMic() {
    if (!added) return;
    const current = await op('composition_inspect', {project_id: added.project});
    if (current.revision !== added.revision) { added = null; say('The project changed after the take was added; use Undo in Studio.', true); paintMicrophone(); paintBar(); return; }
    await op('composition_undo', {project_id: added.project, revision: added.revision});
    added = null;
    say('Undone: the previous revision was restored as a new revision. The Recording stays registered.');
    await refresh();
    paintMicrophone(); paintBar();
  }

  // ---- Frame ------------------------------------------------------------------------------------------------
  function frame() {
    root.classList.toggle('collapsed', collapsed);
    root.dataset.area = TOOL_AREAS[tool];
    root.innerHTML = `<div data-dock-bar></div><div class="creative-dock-body" data-dock-body ${collapsed ? 'hidden' : ''}>
      <div id="keyboard-panel" data-dock-keyboard ${tool === 'keyboard' ? '' : 'hidden'}></div>${voiceDeskMarkup()}<div class="tool-with-input" data-dock-beats ${tool === 'beats' ? '' : 'hidden'}><div class="tool-body" data-beat-body></div><div data-beat-input></div></div><div class="tool-with-input" data-dock-bass ${tool === 'bass' ? '' : 'hidden'}><div class="tool-body" data-bass-body></div><div data-bass-input></div></div></div>`;
    keyboardHost = root.querySelector('[data-dock-keyboard]');
    paintBar();
  }
  let keyboardHost = null;
  async function showTool() {
    if (!detail || !attached) return;
    if (!root.querySelector('[data-dock-bar]')) frame();
    root.classList.toggle('collapsed', collapsed);
    root.dataset.area = TOOL_AREAS[tool];
    root.querySelector('[data-dock-body]').hidden = collapsed;
    root.querySelector('[data-dock-keyboard]').hidden = tool !== 'keyboard';
    root.querySelector('[data-voice-desk]').hidden = tool !== 'microphone';
    root.querySelector('[data-dock-beats]').hidden = tool !== 'beats';
    root.querySelector('[data-dock-bass]').hidden = tool !== 'bass';
    paintBar();
    if (holdsKeyboard()) {
      keyboardHeld = true;
      await keyboard.mount(keyboardHost, detail, {dock: true});
      keyboard.setAnchor(anchor());
      applyKeyboardTarget();
      overdub.setDetail(detail);
      const strip = keyboard.practiceSlot();
      strip.classList.add('overdub');
      strip.dataset.dockOverdub = '';
      overdub.mount(strip);
    } else if (keyboardHeld) { keyboardHeld = false; overdub.release(); overdub.unmount(); keyboard.unmount(); }
    if (!collapsed && tool === 'microphone') {
      if (!recorder) mountMicrophone(); else { recorder.setProject({id: projectId(), editable: !detail.protected, reason: 'This reference project is protected: choose another project to record a take.'}); paintMicrophone(); }
      voice.setDetail(detail);
      voice.mount(root.querySelector('[data-dock-voice]'));
    } else {
      // Leaving the microphone tool stops a voice capture (it is kept) and releases the song and its clock.
      voice.release(); voice.unmount();
      if (recorder) await recorder.finish();
    }
    if (!collapsed && tool === 'beats') {
      await beats.mount(root.querySelector('[data-beat-body]'), detail, {input: root.querySelector('[data-beat-input]')});
      if (beatsBegin) { const chosen = beatsBegin; beatsBegin = null; beats.begin(chosen); }
    } else beats.unmount();
    if (!collapsed && tool === 'bass') await bass.mount(root.querySelector('[data-bass-body]'), detail, {input: root.querySelector('[data-bass-input]')});
    else bass.unmount();
    paintLane();
  }
  async function setTool(next, {layout = true} = {}) {
    if (next === tool && open && !collapsed) return;
    // Switching never loses material: a running keyboard capture or microphone recording stops and is kept.
    if (recorder && tool === 'microphone' && next !== 'microphone') await recorder.finish();
    if (tool === 'microphone' && next !== 'microphone') await voiceStopped();
    tool = next; open = true; collapsed = false; save();
    if (!layout) return;
    // Studio repaints with the dock in its new state (attach shows the tool).
    await onLayout();
    changed();
  }

  function applyKeyboardTarget() {
    const target = keyboardTargets.get(projectId());
    if (target && keyboardHeld) { keyboard.setTarget(target); keyboardTargets.delete(projectId()); }
  }

  keyboard.observe(() => { if (attached) { paintLane(); syncAnchorFromKeyboard(); } });
  // The placement form's beat field and the dock's insertion point are one value.
  function syncAnchorFromKeyboard() {
    const draft = keyboard.draft();
    if (!draft || draft.project !== projectId() || Math.abs(draft.anchor - anchor()) < 1e-9 || !holdsKeyboard()) return;
    places.setMark(projectId(), round(draft.anchor));
  }

  root.addEventListener('click', event => {
    const target = event.target.closest('[data-dock]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.dock;
    if (action === 'tool') { void setTool(target.dataset.value); return; }
    if (action === 'insert-step') { setAnchor(barStep(Number(target.dataset.value)), {from: Number(target.dataset.value) < 0 ? 'one bar earlier' : 'one bar later'}); return; }
    if (action === 'insert-playhead') { const beat = playheadBeat(detail); if (beat !== undefined) setAnchor(beat, {from: 'at the playhead'}); return; }
    if (action === 'insert-selection') { const chosen = selectionStart(detail); if (chosen) setAnchor(chosen.beat, {from: `at the start of ${chosen.label}`}); return; }
    if (action === 'expand') { void (async () => { if (recorder && tool === 'microphone') await recorder.finish(); expand(tool); })(); return; }
    if (action === 'collapse') { void (async () => { if (recorder && !collapsed) await recorder.finish(); collapsed = !collapsed; if (!collapsed) closeEditor(); save(); await onLayout(); changed(); })(); return; }
    if (action === 'focus') { proportions.focus(tool); paintBar(); return; }
    if (action === 'reset-size') { proportions.reset(tool); paintBar(); return; }
    if (action === 'close') { void api.close(); return; }
    if (action === 'mic-listen') { listen(); return; }
    if (action === 'voice-side') { toggleVoiceSide(target.dataset.value); return; }
    if (action === 'voice-stop') { if (voice.captureState) voice.stop(); else void recorder?.finish(); return; }
    if (action === 'voice-record') { root.querySelector('[data-dock-voice] [data-overdub=record]')?.click(); return; }
    if (action === 'mic-discard') { replaceAsked = false; releaseListening(); if (micDraft()?.key) setPlacement(micDraft().key, null); if (recorder) recorder.discard(); else { take = null; takeProject = null; } say('Take discarded. Nothing was kept.'); paintMicrophone(); paintLane(); paintBar(); return; }
    if (action === 'mic-replace') {
      const what = replaceAsked; replaceAsked = false;
      if (micDraft()?.key) setPlacement(micDraft().key, null);
      recorder?.discard(); paintMicrophone();
      if (what === 'voice') root.querySelector('[data-dock-voice] [data-overdub=record]')?.click();
      else root.querySelector('[data-dock-recorder] [data-take=start]')?.click();
      return;
    }
    if (action === 'mic-keep') { replaceAsked = false; say('The take is kept in this page.'); paintMicrophone(); paintBar(); return; }
    if (action === 'mic-place-again') { if (unplaced && !placing) { keptPeaks = null; void place(unplaced.record, unplaced.beat ?? anchor(), micTrack, unplaced.range); } return; }
    if (action === 'voice-pass') { choosePass(Number(target.dataset.value)); return; }
    if (action === 'voice-nudge') { const current = micDraft(); if (current?.voice) setOffset(Number(target.dataset.value) ? current.voice.offset + Number(target.dataset.value) : 0); return; }
    if (action === 'voice-with-song') { void withSong('original'); return; }
    if (action === 'voice-listen-edited') { listen('edited'); return; }
    if (action === 'voice-edited-with-song') { void withSong('edited'); return; }
    if (action === 'voice-route') { void (async () => { if (recorder) await recorder.finish(); voice.release(); expand('microphone', {route: target.dataset.value}); })(); return; }
    if (action === 'mic-undo') { void undoMic().catch(error => { say(error.message, true); paintBar(); }); }
  });
  // Record again never silently replaces an unkept take: the dock asks first (Sample Lab's recorder replaces it).
  root.addEventListener('click', event => {
    const start = event.target.closest('[data-dock-recorder] [data-take=start]');
    if (!start || !root.contains(start)) return;
    if (voice.recording) { event.stopImmediatePropagation(); event.preventDefault(); say('Stop recording against the song first.', true); paintBar(); return; }
    if (!micDraft() || replaceAsked) return;
    event.stopImmediatePropagation(); event.preventDefault();
    replaceAsked = 'free';
    paintCentre();
  }, true);
  root.addEventListener('keydown', event => {
    const layer = event.target.closest('.creative-dock-bar') || ['beats', 'bass'].includes(tool) && event.target.closest('.creative-dock');
    if (event.key !== 'Escape' || event.defaultPrevented || !layer || event.target.matches('input,select,textarea')) return;
    event.preventDefault();
    void api.close();
  });
  root.addEventListener('change', event => {
    if (event.target.name === 'dock-insert') { setAnchor(event.target.value, {from: 'by its beat'}); return; }
    if (event.target.name === 'dock-mic-track') { micTrack = event.target.value; paintMicrophone(); }
    if (event.target.name === 'dock-mic-audio') { micAudio = event.target.value; paintMicrophone(); }
    if (event.target.name === 'dock-mic-where') { micWhere = event.target.value; paintMicrophone(); }
    if (event.target.name === 'dock-voice-offset') setOffset(event.target.value);
  });
  root.addEventListener('input', event => {
    const field = event.target;
    if (!recorder || !field.closest('[data-take-form=keep]') || !['name', 'attribution', 'external'].includes(field.name)) return;
    recorder.note({[field.name]: field.type === 'checkbox' ? field.checked : field.value});
  });
  root.addEventListener('submit', event => {
    const form = event.target.closest('[data-take-form=keep]');
    if (!form || !root.contains(form) || !recorder) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    void recorder.save(values).catch(() => {});
  });
  window.addEventListener('beforeunload', event => {
    if (micDraft() || (recorder && ['recording', 'requesting'].includes(recorder.state)) || keyboard.unsaved()) { event.preventDefault(); event.returnValue = ''; }
  });

  // Arrangement-side gestures on the draft lane: a click on the lane sets the insertion point (to the nearest beat;
  // Shift keeps the exact position); a draft block opens its tool; arrows on a block move the insertion point by a beat
  // (Shift: a bar).
  function onLaneClick(event) {
    const lane = event.target.closest?.('[data-draft-lane]');
    if (!lane || !detail) return false;
    const block = event.target.closest('[data-draft]');
    if (block) { void setTool(block.dataset.draft); return true; }
    const box = lane.getBoundingClientRect();
    const raw = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * detail.project.beats;
    setAnchor(event.shiftKey ? raw : Math.round(raw), {from: 'in the Draft lane'});
    return true;
  }
  function onLaneKey(event) {
    const block = event.target.closest?.('[data-draft]');
    if (!block || !detail || !['ArrowLeft', 'ArrowRight'].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey) return false;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    setAnchor(event.shiftKey ? barStep(direction) : Math.max(0, Math.round(anchor()) + direction), {from: direction < 0 ? 'earlier' : 'later'});
    return true;
  }

  const api = {
    element: root,
    get open() { return open; },
    get collapsed() { return collapsed; },
    get tool() { return tool; },
    get anchor() { return anchor(); },
    markMoved,
    get armed() {
      if (!open || !['keyboard', 'microphone'].includes(tool)) return null;
      if (tool === 'microphone') return micTrack ? {tool, track: micTrack} : null;
      const target = keyboardTargets.get(projectId()) || keyboard.target();
      return target?.startsWith('track:') ? {tool, track: target.slice(6)} : null;
    },
    holdsKeyboard,
    // The song transport's Record (R): records the open LYNXtone or Voice against the live song at the insertion point
    // (its looped selection, when Loop is on), or stops a running capture and keeps it. Voice records only after the
    // musician opened it and chose Record; the browser asks for the microphone the first time.
    get recording() {
      if (overdub.recording) return {tool: 'keyboard', state: overdub.captureState};
      if (voice.recording) return {tool: 'microphone', state: voice.captureState};
      return null;
    },
    refreshStrip() { overdub.repaint(); if (tool === 'microphone') voice.repaint(); },
    async record() {
      if (!open || collapsed || !['keyboard', 'microphone'].includes(tool)) return 'closed';
      if (!writable()) { say('This song cannot be recorded onto: choose an editable v2 composition.', true); paintBar(); return 'refused'; }
      const result = await (tool === 'keyboard' ? overdub : voice).toggleRecord();
      paintLane(); paintBar();
      return result;
    },
    laneMarkup,
    onLaneClick,
    onLaneKey,
    async toggle(next) {
      if (open && tool === next && !collapsed) return api.close();
      if (!open) closeEditor();
      return setTool(next);
    },
    // target: {value, label} from the + menu; edit: the id of a placed Beat Maker Clip to open (Beat Maker only).
    async begin({tool: next, beat, target = {value: '', label: ''}, edit = null}) {
      if (!detail || !DOCK_TOOLS.some(([id]) => id === next)) return;
      if (next === 'keyboard') { if (target.value) keyboardTargets.set(projectId(), target.value); }
      else if (next === 'microphone') micTrack = target.value;
      else if (next === 'beats') beatsBegin = {target: target.value, edit};
      setAnchor(beat);
      const name = {keyboard: 'LYNXtone', microphone: 'Voice', beats: 'Beat Maker', bass: 'Bass'}[next];
      say(edit ? `The rhythm placed at ${where(anchor())} is open in the Beat Maker.` : `${name} at ${where(anchor())}, on ${target.label}.${target.missing ? ` ${target.missing}` : ''}`);
      if (!open) closeEditor();
      if (open && tool === next && !collapsed) {
        applyKeyboardTarget(); paintBar(); paintMicrophone();
        if (beatsBegin) { const chosen = beatsBegin; beatsBegin = null; beats.begin(chosen); paintLane(); }
        return;
      }
      await setTool(next);
    },
    async collapse() {
      if (!open || collapsed) return;
      if (recorder) await recorder.finish();
      collapsed = true; save(); changed();
    },
    async close() {
      if (recorder) await recorder.finish();
      await voiceStopped();
      open = false; save();
      overdub.release(); overdub.unmount();
      voice.release(); voice.unmount();
      beats.unmount();
      bass.unmount();
      if (keyboardHeld) { keyboardHeld = false; keyboard.unmount(); }
      recorder?.dispose(); recorder = null;
      releaseListening();
      root.remove();
      await onLayout();
      changed();
    },
    // A Studio route names the open tool: Studio paints the dock with it, as a link or a reload asked.
    async request(next) { if (DOCK_TOOLS.some(([id]) => id === next)) await setTool(next, {layout: false}); },
    // Before Studio repaints: wait in the parking place, still connected.
    park() { if (root.isConnected || recorder) parkDock(); },
    // Studio Arrangement painted: move into its slot and show the tool for this project.
    async attach(slot, next) {
      const changed = attachedProject !== next.project.id;
      attachedProject = next.project.id;
      detail = next; attached = true;
      if (!open || !slot) { root.remove(); return; }
      if (changed) { say(''); replaceAsked = false; if (recorder) recorder.setProject({id: next.project.id, editable: !next.protected, reason: 'This reference project is protected: choose another project to record a take.'}); }
      // Sample Lab may have kept or discarded the shared take meanwhile.
      if (!recorder && take && !hasUnkeptTake()) { take = null; takeProject = null; peaks = null; }
      if (!root.querySelector('[data-dock-bar]')) frame();
      slot.replaceWith(root);
      await showTool();
    },
    // Studio left Arrangement: a running microphone recording stops and is kept; the microphone is released. The
    // keyboard follows the app's own rule (it stays mounted when the full Keyboard takes it over).
    async leave() {
      attached = false; keyboardHeld = false;
      // The song plays only beside the arrangement: leaving releases it (a capture is kept).
      overdub.release(); overdub.unmount();
      voice.release(); voice.unmount();
      beats.unmount();
      bass.unmount();
      if (recorder) { await recorder.finish(); recorder.dispose(); recorder = null; }
      releaseListening();
      replaceAsked = false;
      root.remove();
    },
    // The detail changed without a repaint of the dock (for example a refresh of the same project).
    update(next) { if (detail && next.project.id === detail.project.id) { detail = next; overdub.setDetail(next); if (tool === 'microphone') voice.setDetail(next); if (tool === 'beats') beats.setDetail(next); if (tool === 'bass') bass.setDetail(next); paintBar(); paintLane(); paintMicrophone(); } },
    probe: Object.freeze({
      state: () => ({open, collapsed, tool, attached, anchor: anchor(), project: projectId(), message,
        keyboard: keyboardDraft(), microphone: micDraft() && {seconds: micDraft().frames / micDraft().sampleRate, project: takeProject, key: micDraft().key,
          voice: micDraft().voice && (({passage, origin, stop, compensation, offset, chosen, split, timing, revision}) => ({passage, origin, stop, compensation, offset, chosen, timing, revision,
            zero: split.zero, passes: split.passes.map(p => ({...p})), short: split.short, truncated: split.truncated}))(micDraft().voice),
          firstFrame: micDraft().firstFrame ?? null, drift: micDraft().drift ?? null, missing: micDraft().missing ?? null, placed: (x => x && {start: x.start, end: x.end})(voicePlaced(micDraft())), edited: Boolean(editedOf(micDraft()))},
        audio: micAudio, where: micWhere,
        recorder: recorder?.state || null, added: added && {...added}, unplaced: unplaced && {name: unplaced.name, error: unplaced.error}, unkept: hasUnkeptTake()}),
      setAnchor: beat => setAnchor(beat),
      overdub: overdub.probe,
      voice: voice.probe,
      beats: beats.probe,
      bass: bass.probe,
      // Tests only: the take's samples (a copy) to compare against the song.
      takeSamples: (from = 0, to = Infinity) => { const t = micDraft(); return t ? Array.from(t.samples.subarray(from, Math.min(to, t.frames))) : null; },
    }),
  };
  return api;
}
