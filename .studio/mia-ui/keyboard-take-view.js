// SPDX-License-Identifier: GPL-3.0-or-later
// The capture editor of the Keyboard workspace (#52): what was just played, shown under one elapsed-time ruler as the
// audition audio of the original performance, the editable notes and, once they differ, the audition audio of the edited
// notes, with one playhead on the shared transport. Instrument variations (#60) add lanes: the same notes realized with
// other Instruments, live in this page or offline by Core, compared on the same clock.
//
// The recorded events stay the immutable original; the notes are a page-local draft (keyboard-take.js) edited one
// undoable step per gesture. The waveforms are real PCM: the notes rendered offline with the audition sound
// (keyboard-audition.js renderPreview), never drawn from note geometry and never inferred back into notes. Playback is a
// Sample Lab deck (lab-monitor.js createLabDeck) on the shared transport: one clock, mute/solo for comparing original and
// edited, a passage played once or looped, and the transport's scrubbing. Editing, selection and listening make no
// request and write nothing; only the Keyboard panel's Prepare/Add path reaches the Composition.
import {escape, icon} from '/ui.js';
import {matches} from '/shortcuts.js';
import * as take from '/keyboard-take.js';
import {renderPreview, referenceSound} from '/keyboard-audition.js';
import {createLabDeck, MONITOR, bytesOf} from '/lab-monitor.js';
import {pageContext, reserve} from '/page-audio.js';
import {peaks, range as peakRange} from '/audio-edit.js';
import {noteName, DYNAMICS} from '/keyboard-model.js';

export const VIEW = Object.freeze({ruler: 22, audio: 56, strip: 64, row: 9, draw: 0.25, minNotes: 108, maxNotes: 260, width: 24000, edge: 7, move: 4, double: 400, debounce: 220});
const TOOLS = [['select', 'pointer', 'Select', 'capture.select'], ['cut', 'cut', 'Cut', 'capture.cut'], ['draw', 'edit', 'Draw', 'capture.draw']];
const MODES = {live: 'Live reconstruction', offline: 'Offline engine'};
const STATE_TEXT = {preparing: 'preparing the Instrument', pending: 'rendering', superseded: 'rendering an earlier setting', current: 'current', failed: 'failed',
  unprepared: 'not prepared in this page', queued: 'waiting to render', stale: 'earlier notes or settings', needed: 'not rendered yet'};
const STATE_TONE = {current: 'good', failed: 'warning', stale: 'warning', unprepared: 'warning', needed: 'warning'};
const clock = seconds => `${Math.floor(Math.max(0, seconds) / 60)}:${(Math.max(0, seconds) % 60).toFixed(2).padStart(5, '0')}`;
const fixed = (value, digits = 3) => Number(value).toFixed(digits);
const tool = (glyph, label, action, {title = '', disabled = false, pressed = null, text = true, shortcut = ''} = {}) =>
  `<button type="button" data-take="${action}"${shortcut ? ` data-shortcut="${shortcut}"` : ''} title="${escape(title || label)}" aria-label="${escape(label)}"${pressed == null ? '' : ` aria-pressed="${pressed}"`}${disabled ? ' disabled' : ''}${text ? '' : ' class="icon-only"'}>${icon(glyph)}${text ? `<span class="label-text">${escape(label)}</span>` : ''}</button>`;

// A take: the capture's recorded events (frozen), its performed notes, the draft history and page-local view state.
// `sound` is the identity of the sound the capture was played on ({kind, key, name, family}); its previews are
// rebuilt with that same sound, never silently with another.
export function createTake({id, events, length, performed, report, sound = {...referenceSound.identity, family: referenceSound.family}}) {
  const original = take.initial(performed, length);
  return {id, sound: Object.freeze({...sound}), events: Object.freeze(events.map(e => Object.freeze({...e}))), length, report, original, past: [], future: [], present: original,
    selection: [], chosenPieces: [], range: null, heard: ['edited'], tool: 'select', zoom: 0, scroll: 0, follow: true, close: true,
    audio: {original: null, edited: null}, pending: {original: false, edited: false}, error: '', message: '',
    // Instrument variations (#60) of these notes, and which realization an Add to Studio uses ('capture' or a variation id).
    variations: [], variationSerial: 0, use: 'capture'};
}
export const edited = t => Boolean(t) && !take.unchanged(t.present, t.original);

// host: the element the editor draws into. transport: the shared transport. onEdit(t) runs after every committed edit
// (the Keyboard panel invalidates prepared notes there). notice(text, error) reports failures.
// soundFor(identity) returns the prepared sound a capture was played on, or null when it is no longer prepared.
// realizer (#60) realizes Instrument variations: listing() → the live_instruments listing; live(row) → a prepared live
// sound (a deliberate choice); offline(row, notes) → {channels, sampleRate, result} from Core's offline realization;
// busy() → why the shared sound library cannot prepare now ('' when it can). onRealization(t) runs when the
// realization chosen for Add to Studio, or its state, changes. adder (optional) puts Add to Studio in the capture's
// head: state(t) → {label, disabled, title}; run(t) adds the chosen notes.
export function createTakeEditor({transport, onEdit = () => {}, notice = () => {}, soundFor = identity => identity?.kind === 'sampled' ? null : referenceSound,
  realizer = null, onRealization = () => {}, adder = null}) {
  let host = null, t = null, frame = 0, gesture = null, deck = null, rendering = null, timer = 0;
  const stats = {renders: 0, renderMs: [], edits: 0, decks: 0, variations: {live: 0, offline: 0, reused: 0, discarded: 0, refused: 0, ms: []}};

  // ---- History: one entry per gesture or action.
  function commit(next, text, selection = null) {
    if (next === t.present) { say(text ? `${text}: nothing changed.` : ''); return false; }
    t.past.push(t.present);
    if (t.past.length > take.TAKE.history) t.past.shift();
    t.future = [];
    t.present = next;
    if (selection) t.selection = selection;
    t.selection = t.selection.filter(sid => next.notes.some(n => n.id === sid));
    stats.edits++;
    changed(text);
    return true;
  }
  function changed(text) {
    say(text);
    t.chosenPieces = t.chosenPieces.filter(id => t.present.pieces.some(p => p.id === id));
    onEdit(t);
    schedulePreview();
    // Live variations follow the notes in this page; an offline one waits for an explicit Render (no request per edit).
    for (const v of t.variations) if (v.mode === 'live' && v.soundKey) v.want = true;
    if (t.variations.some(v => v.want)) schedulePump();
    draw();
  }
  function undo() { if (!t.past.length) return; t.future.push(t.present); t.present = t.past.pop(); changed('Undone (local edit).'); }
  function redo() { if (!t.future.length) return; t.past.push(t.present); t.present = t.future.pop(); changed('Redone (local edit).'); }
  function attempt(fn) {
    try { fn(); } catch (error) { say(error.message); draw(); }
  }
  const say = text => { if (t) t.message = text || ''; };

  // ---- Preview audio: the original once, the edited notes after edits settle (coalesced, one render at a time).
  const sounding = notes => notes.map(n => ({key: n.key, velocity: n.velocity, onset: n.onset, end: n.end}));
  async function renderInto(target, notes, rev, length) {
    const started = performance.now();
    const sound = soundFor(target.sound);
    if (!sound) throw new Error(`${target.sound.name} is not prepared in this page any more: choose it again in the Instrument menu to rebuild the preview`);
    const result = await renderPreview(sounding(notes), {length, sound});
    stats.renders++;
    stats.renderMs.push(performance.now() - started);
    if (stats.renderMs.length > 50) stats.renderMs.shift();
    return {...result, rev, pyramid: peaks(result.channels[0], 64), ms: performance.now() - started};
  }
  function ensureOriginal(target) {
    if (target.audio.original || target.pending.original || !target.original.notes.length) return;
    target.pending.original = true;
    renderInto(target, target.original.notes, 0, target.original.length).then(audio => {
      target.audio.original = audio; target.error = '';
    }).catch(error => { target.error = `The audition preview could not be rendered: ${error.message}`; })
      .finally(() => { target.pending.original = false; if (target === t) { draw(); refreshDeck('original'); } });
  }
  function schedulePreview() {
    clearTimeout(timer);
    if (!edited(t)) { t.audio.edited = null; t.pending.edited = false; refreshDeck('edited'); return; }
    t.pending.edited = true;
    timer = setTimeout(renderEdited, VIEW.debounce);
  }
  async function renderEdited() {
    const target = t;
    if (!target || rendering) return;
    const draft = target.present;
    if (!edited(target) || target.audio.edited?.rev === draft.rev) { target.pending.edited = false; return; }
    rendering = draft.rev;
    try {
      const audio = await renderInto(target, draft.notes, draft.rev, draft.length);
      if (target.present === draft) { target.audio.edited = audio; target.pending.edited = false; }
    } catch (error) { target.error = `The edited preview could not be rendered: ${error.message}`; target.pending.edited = false; }
    rendering = null;
    if (target !== t) return;
    if (target.present !== draft && edited(target)) { renderEdited(); return; }
    draw();
    refreshDeck('edited');
  }
  // Which audio is current for the edited notes: the original when nothing changed, else the edited render of this rev.
  function editedAudio() {
    if (!edited(t)) return t.audio.original;
    return t.audio.edited?.rev === t.present.rev ? t.audio.edited : null;
  }
  const previewState = () => !edited(t) ? 'same' : t.pending.edited || t.audio.edited?.rev !== t.present.rev ? (t.audio.edited ? 'stale' : 'pending') : 'current';

  // ---- Instrument variations (#60): the current notes realized with another Instrument, never changing the notes.
  // Each variation's audio is current only for the exact draft revision, Instrument identity, mode and settings it was
  // rendered from; otherwise it is labelled earlier (stale), pending or failed. One realization runs at a time; a result
  // that no longer matches what is wanted, or whose variation or take is gone, is discarded.
  const wantedOf = (target, v) => take.realizationKey({rev: target.present.rev, mode: v.mode, identity: v.row.digest, octave: v.octave, velocity: v.velocity});
  let realizing = null, pumpTimer = 0;
  function variationState(v, target = t) {
    const wanted = wantedOf(target, v);
    if (v.preparing) return 'preparing';
    if (v.job) return v.job.wanted === wanted ? 'pending' : 'superseded';
    if (v.audio?.wanted === wanted) return 'current';
    if (v.error && v.errorFor === wanted) return 'failed';
    if (v.mode === 'live' && !v.soundKey) return 'unprepared';
    if (v.want) return 'queued';
    return v.audio ? 'stale' : 'needed';
  }
  // The audio a variation lane plays: current, or its earlier audio while a newer one is on its way (labelled so).
  function variationAudio(v) {
    const state = variationState(v);
    return state === 'current' || (v.audio && ['pending', 'queued', 'superseded'].includes(state)) ? v.audio : null;
  }
  const takeBytes = (target, except = null) => bytesOf([target.audio.original, target.audio.edited, ...target.variations.filter(v => v !== except).map(v => v.audio)].filter(Boolean));
  function schedulePump(delay = VIEW.debounce) { clearTimeout(pumpTimer); pumpTimer = setTimeout(pump, delay); }
  function pump() {
    if (realizing || !t) return;
    const v = t.variations.find(item => item.want && !item.preparing && variationState(item) !== 'current');
    if (v) void realizeVariation(t, v);
  }
  async function realizeVariation(target, v) {
    v.want = false;
    const draft = target.present, wanted = wantedOf(target, v), mode = v.mode, started = performance.now();
    const job = {wanted, started};
    v.job = job; v.error = ''; realizing = job;
    draw();
    let failure = '';
    try {
      const {notes, outside} = take.realized(draft.notes, {octave: v.octave, velocity: v.velocity});
      if (!notes.length) throw new RangeError(outside.length ? 'every note lies outside the MIDI keys after the octave shift' : 'there are no notes to realize');
      let audio;
      if (mode === 'live') {
        const sound = soundFor({kind: v.row.live?.mode, key: v.soundKey});
        if (!sound) { v.soundKey = null; throw new Error(`${v.row.name} is no longer prepared in this page: choose Prepare to load it again`); }
        const result = await renderPreview(sounding(notes), {length: draft.length, sound});
        audio = {...result, mode, engine: sound.identity.kind === 'graph' ? 'live graph interpreter' : 'live sampler', reused: false};
      } else {
        const why = take.offlineFits(notes);
        if (why) throw new RangeError(why);
        const result = await realizer.offline(v.row, notes);
        let peak = 0;
        for (const data of result.channels) for (let i = 0; i < data.length; i++) { const x = Math.abs(data[i]); if (x > peak) peak = x; }
        audio = {channels: result.channels, sampleRate: result.sampleRate, duration: result.channels[0].length / result.sampleRate, peak, stolen: 0, silent: 0,
          mode, engine: result.result.instrument.engine, reused: Boolean(result.result.reused), key: result.result.key, sha256: result.result.sha256,
          tail: result.result.tail_seconds, renderSeconds: result.result.render_seconds, limitations: result.result.limitations || []};
      }
      const ms = performance.now() - started;
      // Discarded unless it is still exactly what this variation wants.
      if (v.job !== job || !target.variations.includes(v) || wantedOf(target, v) !== wanted) stats.variations.discarded++;
      else {
      const bytes = bytesOf([audio]);
      if (takeBytes(target, v) + bytes > MONITOR.bytes) { stats.variations.refused++; throw new RangeError(`its audio would take the capture over ${MONITOR.bytes / 1048576} MiB of decoded audio; remove a variation first`); }
      v.audio = {...audio, wanted, rev: draft.rev, octave: v.octave, velocity: v.velocity, outside: outside.length, pyramid: peaks(audio.channels[0], 64), ms, bytes};
      stats.variations[mode]++;
      if (audio.reused) stats.variations.reused++;
      stats.variations.ms.push(ms);
      if (stats.variations.ms.length > 50) stats.variations.ms.shift();
      }
    } catch (error) {
      failure = error.message;
    } finally {
      if (v.job === job) {
        v.job = null;
        if (failure) { v.error = failure; v.errorFor = wanted; }
      }
      if (realizing === job) realizing = null;
    }
    if (target !== t) return;
    if (failure && v.job === null && target.variations.includes(v)) say(`${v.name}: not realized: ${failure}.`);
    draw();
    refreshDeck(v.id);
    onRealization(target);
    pump();
  }
  // Adds a variation of the same notes on the Instrument a listing row names. `mode` defaults to live where the
  // Instrument qualifies, else offline. A live variation prepares its sound once (a deliberate choice).
  function addVariation(row, mode = null) {
    if (!t) return;
    if (t.variations.length >= take.VARIATIONS.count) throw new RangeError(`A capture keeps at most ${take.VARIATIONS.count} Instrument variations; remove one first`);
    const live = ['sampled', 'graph'].includes(row.live?.mode), offline = Boolean(row.available);
    mode ||= live ? 'live' : 'offline';
    if (mode === 'live' && !live) throw new RangeError(`${row.name} cannot be played live: it ${row.live?.reason || row.reason || 'is not live-capable'}`);
    if (mode === 'offline' && !offline) throw new RangeError(`${row.name} cannot be realized: it ${row.reason || 'is unavailable'}`);
    const id = `v${++t.variationSerial}`;
    const v = {id, name: `Variation ${t.variationSerial}`, row: Object.freeze({...row, live: row.live && {...row.live}}), mode, octave: 0, velocity: null,
      soundKey: null, preparing: false, want: true, job: null, audio: null, error: '', errorFor: ''};
    t.variations.push(v);
    t.heard = [id];
    if (mode === 'live') void prepareLive(t, v); else schedulePump(0);
    say(`${v.name} realizes the same ${t.present.notes.length} notes with ${row.name} (${MODES[mode].toLowerCase()}). The notes and the capture are unchanged.`);
    draw();
    onRealization(t);
    return v;
  }
  async function prepareLive(target, v) {
    const busy = realizer?.busy?.();
    if (busy) { v.error = busy; v.errorFor = wantedOf(target, v); draw(); return; }
    v.preparing = true; v.error = '';
    draw();
    try {
      const sound = await realizer.live(v.row);
      if (!target.variations.includes(v)) return;
      v.soundKey = sound.identity.key;
      v.want = true;
    } catch (error) {
      if (target.variations.includes(v)) { v.error = error.name === 'AbortError' ? 'preparing was cancelled; choose Prepare again' : error.message; v.errorFor = wantedOf(target, v); }
    } finally { v.preparing = false; }
    if (target !== t) return;
    realizer.pinned?.();
    draw();
    pump();
  }
  function setVariation(v, field, value) {
    if (field === 'mode') {
      if (value === v.mode) return;
      if (value === 'live' && !['sampled', 'graph'].includes(v.row.live?.mode)) throw new RangeError(`${v.row.name} cannot be played live: it ${v.row.live?.reason || 'is not live-capable'}`);
      if (value === 'offline' && !v.row.available) throw new RangeError(`${v.row.name} cannot be realized offline: it ${v.row.reason}`);
      v.mode = value;
      say(`${v.name} uses ${MODES[value].toLowerCase()}${value === 'offline' ? ': Core renders it through the production engine' : ': reconstructed in this page'}.`);
      if (value === 'live' && !v.soundKey) { void prepareLive(t, v); return; }
    } else if (field === 'octave' || field === 'velocity') {
      const next = {octave: v.octave, velocity: v.velocity, [field]: value === '' || value == null ? null : Number(value)};
      if (field === 'octave') next.octave ??= 0;
      take.checkSettings(next);
      v.octave = next.octave; v.velocity = next.velocity;
      say(`${v.name}: octave ${v.octave > 0 ? '+' : ''}${v.octave}, ${v.velocity ? `velocity ${v.velocity} for every note` : 'performed dynamics'} (a preview setting; the notes are unchanged).`);
    }
    v.want = true;
    schedulePump();
    draw();
    onRealization(t);
  }
  function removeVariation(v) {
    t.variations = t.variations.filter(item => item !== v);
    if (v.job) stats.variations.discarded++;
    v.job = null; v.audio = null;
    t.heard = t.heard.filter(id => id !== v.id);
    if (!t.heard.length) t.heard = ['edited'];
    if (t.use === v.id) t.use = 'capture';
    say(`${v.name} removed; its preview audio was released. The notes are unchanged.`);
    realizer?.pinned?.();
    refreshDeck('remove');
    draw();
    onRealization(t);
  }
  // Cancel: a waiting or running realization is abandoned and its result discarded (Core may still finish an offline
  // render; it is not shown).
  function cancelVariation(v) {
    const wasRunning = Boolean(v.job);
    if (v.job) { stats.variations.discarded++; v.job = null; }      // the running one still holds its slot until it ends
    v.want = false;
    say(wasRunning ? `${v.name}: cancelled; its result will be discarded.` : `${v.name}: nothing was waiting.`);
    draw();
    pump();
  }

  // ---- Playback on the shared transport.
  const ours = () => Boolean(deck) && transport.context()?.capture === t?.id && transport.context()?.deck === deck.serial;
  function heardLanes() {
    const lanes = t.heard.map(id => id === 'edited' && !edited(t) ? 'original' : id).filter(id => ['original', 'edited'].includes(id) || t.variations.some(v => v.id === id));
    return [...new Set(lanes.length ? lanes : ['original'])];
  }
  const laneName = id => id === 'original' ? 'original' : id === 'edited' ? 'edited' : (v => `${v.name} · ${v.row.name}`)(t.variations.find(v => v.id === id));
  function controls() {
    const solo = new Set(heardLanes());
    return Object.fromEntries(['original', 'edited', ...t.variations.map(v => v.id)].map(id => [id, {solo: solo.has(id)}]));
  }
  function toggleHeard(id) {
    const next = t.heard.includes(id) ? t.heard.filter(h => h !== id) : [...t.heard, id];
    if (!next.length) return;
    t.heard = next;
    refreshDeck('hear');
    draw();
  }
  function deckLanes() {
    const lanes = [{id: 'original', name: 'Original', channels: t.audio.original.channels, sampleRate: t.audio.original.sampleRate, offset: 0}];
    const current = edited(t) ? editedAudio() : null;
    if (current) lanes.push({id: 'edited', name: 'Edited', channels: current.channels, sampleRate: current.sampleRate, offset: 0});
    for (const v of t.variations) {
      const audio = variationAudio(v);
      if (audio) lanes.push({id: v.id, name: `${v.name} · ${v.row.name}`, channels: audio.channels, sampleRate: audio.sampleRate, offset: 0});
    }
    return lanes;
  }
  // Loads the original and (when it differs and is current) the edited audio as one deck; range/loop/once as asked.
  function listen({at = null, autoplay = true, passage = false, loop = false} = {}) {
    if (!t.audio.original) { say(t.original.notes.length ? 'The preview audio is still being prepared…' : 'This capture has no notes to play.'); draw(); return false; }
    const lanes = deckLanes(), heard = heardLanes().filter(id => lanes.some(lane => lane.id === id));
    if (!heard.length) {
      const v = t.variations.find(item => heardLanes().includes(item.id));
      say(v ? `${v.name} has no current preview to play yet (${STATE_TEXT[variationState(v)] || variationState(v)}).` : 'The edited preview is still being prepared…');
      draw();
      return false;
    }
    const region = passage && t.range ? {...t.range} : null;
    let next;
    try { next = createLabDeck(lanes, {controls: controls(), range: region, loop: Boolean(region) && loop, once: Boolean(region) && !loop, context: pageContext(), reserve}); }
    catch (error) { say(error.message); draw(); return false; }
    next.serial = ++stats.decks;
    deck = next;
    const names = heard.map(laneName).join(' + ');
    transport.loadDeck(next, {name: `Keyboard capture · ${names}${region ? (loop ? ' · loop' : ' · passage') : ''}`, kind: 'Keyboard capture',
      identity: names, capture: t.id, deck: next.serial, rev: t.present.rev, range: region, loop: Boolean(region) && loop});
    const start = at ?? (region ? region.start : 0);
    if (start) transport.jump(Math.max(0, Math.min(start, next.duration)));
    if (autoplay) transport.toggle();
    loopFrame();
    return true;
  }
  // A changed render or comparison choice reaches a running deck without restarting what is already right.
  function refreshDeck(which) {
    if (!ours()) return;
    const context = transport.context(), playing = transport.active(), at = transport.time();
    if (which === 'edited' && edited(t) && editedAudio() && deck.stems.some(s => s.id === 'edited')) {
      try { deck.replace('edited', editedAudio().channels, editedAudio().sampleRate); deck.controls(controls()); return; } catch { /* rebuild below */ }
    }
    const v = t.variations.find(item => item.id === which);
    if (v && variationAudio(v) && deck.stems.some(s => s.id === v.id)) {
      try { deck.replace(v.id, variationAudio(v).channels, variationAudio(v).sampleRate); deck.controls(controls()); return; } catch { /* rebuild below */ }
    }
    // A lane that is not in the deck and not heard needs no rebuild; a soloed one that is present only needs controls.
    const present = new Set(deck.stems.map(s => s.id)), wanted = new Set(deckLanes().map(lane => lane.id));
    const same = present.size === wanted.size && [...wanted].every(id => present.has(id));
    if ((which === 'hear' || v) && same) { deck.controls(controls()); return; }
    listen({at, autoplay: playing, passage: Boolean(context.range), loop: context.loop});
  }
  function playPause() {
    if (ours()) { transport.toggle(); loopFrame(); return; }
    listen({at: t.cursor ?? null});
  }
  function stop() { if (ours()) { if (transport.active()) transport.toggle(); transport.jump(t.range?.start ?? 0); } t.cursor = t.range?.start ?? 0; paintPlayhead(); }
  function playPassage(loop) {
    if (!t.range) { say('Select a passage first: drag across the notes or Shift-drag on the ruler.'); draw(); return; }
    listen({passage: true, loop});
  }
  const position = () => ours() ? transport.time() : (t?.cursor ?? 0);

  // ---- Geometry.
  const viewport = () => Math.max(240, (host?.querySelector('[data-take-scroll]')?.clientWidth || 800) - 2);
  const extent = () => Math.max(1, t.original.length, t.present.length) + 0.3;
  function scale() {
    const fit = viewport() / extent();
    const pps = t.zoom ? fit * 1.5 ** t.zoom : fit;
    return Math.min(pps, VIEW.width / extent());
  }
  const toX = (seconds, pps = scale()) => seconds * pps;
  function pitchRange() {
    const keys = [...t.present.notes, ...t.original.notes].map(n => n.key);
    const low = keys.length ? Math.max(0, Math.min(...keys) - 2) : 58, high = keys.length ? Math.min(127, Math.max(...keys) + 2) : 70;
    const rows = high - low + 1, row = Math.max(5, Math.min(14, Math.floor(VIEW.maxNotes / rows)));
    return {low, high, row, height: Math.max(VIEW.minNotes, rows * row)};
  }

  // ---- Drawing.
  function wave(audio, width, height, cls) {
    if (!audio) return '';
    const samples = audio.channels[0], columns = Math.max(1, Math.min(4000, Math.round(width / 2))), per = samples.length / columns, mid = height / 2;
    // One scale for both lanes, so original and edited levels compare honestly.
    const gain = 0.92 / Math.max(0.05, audio.peak, t.audio.original?.peak || 0, t.audio.edited?.peak || 0, ...t.variations.map(v => v.audio?.peak || 0));
    let top = '', bottom = '';
    for (let c = 0; c < columns; c++) {
      const [low, high] = peakRange(audio.pyramid, samples, Math.floor(c * per), Math.floor((c + 1) * per));
      const x = ((c + 0.5) * width / columns).toFixed(1);
      top += `${c ? 'L' : 'M'}${x} ${(mid - high * gain * mid).toFixed(1)}`;
      bottom = `L${x} ${(mid - low * gain * mid).toFixed(1)}` + bottom;
    }
    return `<path class="${cls}" d="${top}${bottom}Z"/>`;
  }
  function rulerMarks(width, pps) {
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find(s => s * pps >= 64) || 120;
    let out = '';
    for (let s = 0; s * pps <= width; s += step) {
      const x = (s * pps).toFixed(1);
      out += `<path class="take-tick" d="M${x} ${VIEW.ruler - 7}V${VIEW.ruler}"/><text x="${(s * pps + 3).toFixed(1)}" y="13">${s >= 60 ? clock(s) : `${Number(s.toFixed(2))} s`}</text>`;
    }
    return out;
  }
  function noteRects(draft, geometry, pps, {editable, cls}) {
    const {low, high, row} = geometry;
    const selected = new Set(editable ? t.selection : []);
    return draft.notes.map(n => {
      const y = (high - n.key) * row, x = toX(n.onset, pps), w = Math.max(2, toX(n.release - n.onset, pps)), tail = Math.max(0, toX(n.end - n.release, pps));
      const label = `${noteName(n.key)} · ${fixed(n.onset)} s · key ${fixed(n.release - n.onset)} s${tail > 0.5 ? ` + sustain ${fixed(n.end - n.release)} s` : ''} · velocity ${n.velocity}`;
      return `<g class="take-note ${cls} ${selected.has(n.id) ? 'selected' : ''}" data-note="${escape(n.id)}" ${editable ? 'role="button" tabindex="-1"' : ''} aria-label="${escape(label)}">
        <title>${escape(label)}</title>${tail > 0.5 ? `<rect class="take-tail" x="${(x + w).toFixed(1)}" y="${(y + row * 0.3).toFixed(1)}" width="${tail.toFixed(1)}" height="${(row * 0.4).toFixed(1)}"/>` : ''}
        <rect class="take-body" x="${x.toFixed(1)}" y="${(y + 0.5).toFixed(1)}" width="${w.toFixed(1)}" height="${(row - 1).toFixed(1)}" style="--velocity:${(n.velocity / 127 * 100).toFixed(0)}%"/>
        ${editable ? `<rect class="take-edge" data-edge="end" x="${(x + w - VIEW.edge / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${VIEW.edge}" height="${row}"/>` : ''}</g>`;
    }).join('');
  }
  function pitchRows(geometry, width) {
    const {low, high, row} = geometry;
    let out = '';
    for (let key = high; key >= low; key--) {
      const y = (high - key) * row;
      if ([1, 3, 6, 8, 10].includes(key % 12)) out += `<rect class="take-black" x="0" y="${y}" width="${width}" height="${row}"/>`;
      if (key % 12 === 0) out += `<path class="take-octave" d="M0 ${y + row}H${width}"/>`;
    }
    return out;
  }
  function laneLabels(geometry) {
    const {low, high, row} = geometry, labels = [];
    for (let key = high; key >= low; key--) if (key % 12 === 0 || key === high || key === low) labels.push(`<span style="top:${(high - key) * row}px;height:${row}px">${noteName(key)}</span>`);
    return labels.join('');
  }

  function header() {
    const draft = t.present, changes = take.changes(draft, t.original), diff = edited(t);
    const parts = Object.entries({moved: 'moved', resized: 'resized', pitch: 're-pitched', velocity: 'velocity', removed: 'removed', added: 'added'})
      .filter(([k]) => changes[k]).map(([k, word]) => `${changes[k]} ${word}`);
    const r = t.report;
    return `<div class="kb-take-head">
      <h2>Capture</h2>
      <span class="badge" data-kb-take-sound="${escape(t.sound.key)}" title="The sound this capture was played on; its previews use the same sound">${icon('instrument')} ${escape(t.sound.kind === 'reference' ? 'Reference tone' : t.sound.name)}</span>
      ${adder?.state(t)?.label === 'Added' ? '<span class="badge good" data-kb-take-status="added">Added to Studio</span>'
        : `<span class="badge proposal" data-kb-take-status="${diff ? 'edited' : 'captured'}">${diff ? 'Edited draft · not added' : 'Captured · not added'}</span>`}
      <span data-kb-capture="${draft.notes.length}">${draft.notes.length} notes · ${fixed(draft.length, 2)} s${diff ? ` <span class="quiet">(original ${t.original.notes.length} notes · ${fixed(t.original.length, 2)} s${parts.length ? '; ' + parts.join(', ') : ''})</span>` : ''}</span>
      ${r.pedal ? `<span class="quiet">sustain pressed ${r.pedal}×</span>` : ''}${r.heldAtStop ? `<span class="quiet">${r.heldAtStop} still held at Stop (ended there)</span>` : ''}
      <span class="kb-take-spacer"></span>
      ${tool('delete', 'Discard capture', 'discard', {title: 'Discard this capture and its edits (asks first when edited)'})}
      ${adder ? (a => `<button type="button" class="primary" data-take="add" data-take-add title="${escape(a.title || 'Add these notes to the song at the insertion point')}"${a.disabled ? ' disabled' : ''}>${icon('add')}<span class="label-text">${escape(a.label || 'Add to Studio')}</span></button>`)(adder.state(t) || {}) : ''}</div>`;
  }
  function toolbar() {
    const playing = ours() && transport.active(), diff = edited(t);
    const context = ours() ? transport.context() : null, anything = t.selection.length || t.chosenPieces.length || t.range;
    return `<div class="kb-take-tools" role="toolbar" aria-label="Capture editor">
      <span class="lab-group" role="group" aria-label="Playback">
        ${tool(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', 'play', {title: 'Play or pause the capture (Space when the timeline has focus)'})}
        ${tool('stop', 'Stop', 'stop', {text: false, title: 'Stop and return to the start'})}
        ${tool('play-range', 'Passage', 'passage', {disabled: !t.range, title: 'Play the selected passage once'})}
        ${tool('loop', 'Loop', 'loop', {disabled: !t.range, pressed: Boolean(context?.loop), title: 'Loop the selected passage while you edit'})}
        <output class="editor-time" data-take-time>${clock(position())}</output></span>
      <span class="toolbar-divider"></span>
      <span class="lab-group kb-take-modes" role="group" aria-label="Tool">${TOOLS.map(([id, glyph, label, shortcut]) =>
        tool(glyph, label, `tool-${id}`, {pressed: t.tool === id, shortcut})).join('')}</span>
      <span class="toolbar-divider"></span>
      <span class="lab-group" role="group" aria-label="Edit">
        ${tool('undo', 'Undo', 'undo', {text: false, disabled: !t.past.length, title: 'Undo the last local edit', shortcut: 'capture.undo'})}
        ${tool('redo', 'Redo', 'redo', {text: false, disabled: !t.future.length, title: 'Redo', shortcut: 'capture.redo'})}
        ${tool('restart', 'Restore', 'restore', {disabled: !diff && t.present.pieces.length < 2, title: 'Return to the notes as played, in one piece (one undoable edit)'})}
        ${tool('delete', 'Delete', 'remove', {disabled: !anything, title: 'Delete the selected notes, pieces or passage'})}
        ${tool('duplicate', 'Duplicate', 'duplicate', {disabled: !t.selection.length, title: 'Copy the selected notes to just after them', shortcut: 'capture.duplicate'})}
        <label class="choice" title="Deleting a piece or duplicating notes moves what follows, so no gap or overlap is left"><input type="checkbox" name="take-close" ${t.close ? 'checked' : ''}> Close gap</label></span>
      <span class="toolbar-divider"></span>
      <span class="editor-zoom" role="group" aria-label="Zoom">${tool('zoom-out', 'Zoom out', 'zoom', {text: false, disabled: t.zoom <= 0})}${tool('zoom-in', 'Zoom in', 'zoom-in', {text: false, disabled: scale() * 1.5 > VIEW.width / extent()})}${tool('fit', 'Fit', 'fit', {disabled: !t.zoom, title: 'Show the whole capture'})}</span>
      <label class="choice" title="Keep the playhead in view while playing"><input type="checkbox" name="take-follow" ${t.follow ? 'checked' : ''}> Follow</label></div>`;
  }
  const soundName = () => t.sound.kind === 'reference' ? 'the reference tone' : t.sound.name;
  function laneStatus(which) {
    if (which === 'original') return t.audio.original ? `<small class="lab-badge" data-take-sound="${escape(t.sound.key)}" title="Rendered from the recorded events with ${escape(soundName())}">${escape(t.sound.kind === 'reference' ? 'Reference tone' : t.sound.name)} preview</small>` : t.original.notes.length ? '<small class="lab-badge warning">Rendering…</small>' : '';
    const state = previewState();
    return {pending: '<small class="lab-badge warning">Rendering…</small>', stale: '<small class="lab-badge warning">Earlier edit · updating</small>',
      current: '<small class="lab-badge good" title="Rendered from the current edit with ${escape(soundName())}">Current edit</small>', same: ''}[state];
  }
  function hearHead(id, glyph, name, status, {cls = '', height = VIEW.audio, title = '', variation = false} = {}) {
    const on = t.heard.includes(id);
    return `<button type="button" class="kb-take-lane-head hear ${cls}${on ? ' heard' : ''}" data-take="hear" data-lane="${escape(id)}"${variation ? ` data-take-variation-head="${escape(id)}"` : ''} aria-pressed="${on}" style="height:${height}px"
      title="${escape(title || `${on ? 'Heard' : 'Not heard'}: click to switch`)}">${icon(on ? 'volume' : 'silence')}<span><strong>${escape(name)}</strong>${status}</span>${icon(glyph)}</button>`;
  }
  function pieceMarks(pps, height) {
    const chosen = new Set(t.chosenPieces), list = t.present.pieces;
    return list.map((p, i) => `<g class="take-piece${chosen.has(p.id) ? ' selected' : ''}" data-piece="${escape(p.id)}" role="button" tabindex="-1" aria-label="${escape(`Piece ${i + 1}: ${fixed(p.start)} to ${fixed(p.end)} s`)}">
      <rect class="take-piece-body" x="${toX(p.start, pps).toFixed(1)}" y="1" width="${Math.max(2, toX(p.end - p.start, pps) - 1).toFixed(1)}" height="${height - 2}"/>
      ${list.length > 1 ? `<text x="${(toX(p.start, pps) + 4).toFixed(1)}" y="12">${i + 1}</text>` : ''}</g>`).join('');
  }
  function cutLines(pps, height) {
    const at = [...new Set(t.present.pieces.flatMap(p => [p.start, p.end]).filter(x => x > 1e-6 && x < t.present.length - 1e-6).map(x => x.toFixed(6)))];
    return at.map(x => `<path class="take-cut" d="M${toX(Number(x), pps).toFixed(1)} 0V${height}"/>`).join('');
  }
  function lanes() {
    const pps = scale(), width = Math.max(viewport(), Math.ceil(toX(extent(), pps))), geometry = pitchRange();
    const diff = edited(t);
    const audioRow = (which, audio, hint, height = VIEW.audio, extra = '') => `<div class="kb-take-lane audio ${which}" data-take-lane="${which}" style="height:${height}px">
      <svg width="${width}" height="${height}" role="img" aria-label="${escape(hint)}"><path class="take-mid" d="M0 ${height / 2}H${width}"/>${wave(audio, toX(audio ? audio.duration : 0, pps), height, `take-wave ${which}`)}${extra}</svg></div>`;
    const heads = `<div class="kb-take-heads"><div class="kb-take-head-ruler" style="height:${VIEW.ruler}px"></div>
      ${hearHead('original', 'waves', 'Original', laneStatus('original'))}
      <div class="kb-take-lane-head notes" style="height:${geometry.height}px">${icon('keys')}<span><strong>Notes</strong></span><div class="kb-take-keys">${laneLabels(geometry)}</div></div>
      ${hearHead('edited', 'waves', 'Edited', laneStatus('edited'), {cls: 'take-strip', height: VIEW.strip})}
      ${t.variations.map(v => hearHead(v.id, 'instrument', v.row.name, variationBadge(v), {cls: 'variation', title: `${v.name}: ${v.row.name}`, variation: true})).join('')}</div>`;
    const span = t.range ? `<rect class="take-span" data-take-span x="${toX(t.range.start, pps).toFixed(1)}" y="0" width="${Math.max(1, toX(t.range.end - t.range.start, pps)).toFixed(1)}" height="100%"/>` : '';
    const scroll = `<div class="kb-take-scroll tool-${t.tool}" data-take-scroll data-take-tool="${t.tool}" data-kb-timeline tabindex="0" aria-label="Capture timeline">
      <div class="kb-take-canvas" style="width:${width}px">
        <svg class="kb-take-ruler" data-take-ruler width="${width}" height="${VIEW.ruler}" aria-label="Elapsed time"><rect class="take-ruler-bg" x="0" y="0" width="${width}" height="${VIEW.ruler}"/>${rulerMarks(width, pps)}${t.range ? `<rect class="take-span" x="${toX(t.range.start, pps).toFixed(1)}" y="0" width="${Math.max(1, toX(t.range.end - t.range.start, pps)).toFixed(1)}" height="${VIEW.ruler}"/>` : ''}</svg>
        ${audioRow('original', t.audio.original, `The original performance rendered with ${soundName()}`)}
        <div class="kb-take-lane notes" data-take-lane="notes" style="height:${geometry.height}px">
          <svg width="${width}" height="${geometry.height}" data-take-notes>${pitchRows(geometry, width)}${span}${cutLines(pps, geometry.height)}
            ${diff ? noteRects(t.original, geometry, pps, {editable: false, cls: 'ghost'}) : ''}${noteRects(t.present, geometry, pps, {editable: true, cls: ''})}</svg></div>
        ${audioRow('edited', diff ? editedAudio() || t.audio.edited : t.audio.original, `The edited notes rendered with ${soundName()}, cut into pieces`, VIEW.strip, pieceMarks(pps, VIEW.strip))}
        ${t.variations.map(v => variationRow(v, width, pps)).join('')}
        <div class="kb-take-blade" data-take-blade aria-hidden="true" hidden></div>
        <div class="kb-take-playhead" data-take-playhead aria-hidden="true"></div>
      </div></div>`;
    return `<div class="kb-take-lanes">${heads}${scroll}</div>`;
  }
  function variationBadge(v) {
    const state = variationState(v);
    const text = state === 'current' ? (v.mode === 'offline' ? `Offline · ${v.audio.engine}` : 'Live preview') : STATE_TEXT[state];
    return `<small class="lab-badge ${STATE_TONE[state] || ''}" data-take-variation-state="${state}" title="${escape(`${MODES[v.mode]}: ${STATE_TEXT[state]}`)}">${escape(text)}</small>`;
  }
  function variationRow(v, width, pps) {
    const audio = v.audio, state = variationState(v), dim = audio && state !== 'current';
    return `<div class="kb-take-lane audio variation${dim ? ' stale' : ''}" data-take-lane="${escape(v.id)}" style="height:${VIEW.audio}px">
      <svg width="${width}" height="${VIEW.audio}" role="img" aria-label="${escape(`${v.name}: the notes realized with ${v.row.name}, ${MODES[v.mode].toLowerCase()}${dim ? ', earlier audio' : ''}`)}"><path class="take-mid" d="M0 ${VIEW.audio / 2}H${width}"/>${wave(audio, toX(audio ? audio.duration : 0, pps), VIEW.audio, 'take-wave variation')}</svg></div>`;
  }
  // The realizations of these notes: the capture's own sound and each Instrument variation, with its mode, preview
  // settings, state and evidence; one of them is chosen for Add to Studio.
  function variationsView() {
    const count = t.variations.length, room = count < take.VARIATIONS.count;
    const rows = listing?.instruments || [];
    const usable = rows.filter(r => ['sampled', 'graph'].includes(r.live?.mode) || r.available);
    const option = r => `<option value="${escape(`${r.source}:${r.id}`)}">${escape(r.name)} · ${escape(r.source === 'project' ? 'project' : 'Shared')} · ${escape(['sampled', 'graph'].includes(r.live?.mode) ? 'live or offline' : 'offline only')}</option>`;
    const dynamics = v => `<select name="variation-velocity" data-variation="${escape(v.id)}" aria-label="Dynamics of ${escape(v.name)}"><option value="" ${v.velocity == null ? 'selected' : ''}>Performed dynamics</option>${DYNAMICS.map(([name, value]) => `<option value="${value}" ${v.velocity === value ? 'selected' : ''}>${name} (${value})</option>`).join('')}</select>`;
    const octave = v => `<select name="variation-octave" data-variation="${escape(v.id)}" aria-label="Octave of ${escape(v.name)}">${[-2, -1, 0, 1, 2].map(o => `<option value="${o}" ${v.octave === o ? 'selected' : ''}>Octave ${o > 0 ? '+' : ''}${o}</option>`).join('')}</select>`;
    const modes = v => `<select name="variation-mode" data-variation="${escape(v.id)}" aria-label="Realization of ${escape(v.name)}">${Object.entries(MODES).map(([value, label]) => {
      const ok = value === 'live' ? ['sampled', 'graph'].includes(v.row.live?.mode) : Boolean(v.row.available);
      return `<option value="${value}" ${v.mode === value ? 'selected' : ''} ${ok ? '' : 'disabled'}>${label}${ok ? '' : ' (unavailable)'}</option>`; }).join('')}</select>`;
    const evidence = v => {
      const state = variationState(v), a = v.audio;
      if (state === 'failed') return `<span class="take-warning">${escape(v.error)}</span>`;
      if (!a) return `<span class="quiet">${escape(STATE_TEXT[state])}</span>`;
      const facts = [a.mode === 'offline' ? `${a.engine} offline${a.reused ? ', identical realization reused' : `, ${a.renderSeconds?.toFixed(2) ?? '?'} s in Core`}` : `${a.engine}, ${Math.round(a.ms)} ms in this page`,
        `${a.sampleRate / 1000} kHz ${a.channels.length === 2 ? 'stereo' : 'mono'}`, `${(a.bytes / 1048576).toFixed(1)} MiB`, a.outside ? `${a.outside} notes outside the keys left out` : '', a.silent ? `${a.silent} notes without a region (silent)` : '', a.stolen ? `${a.stolen} voices stolen` : ''].filter(Boolean);
      return `<span class="quiet" data-take-variation-evidence>${state === 'current' ? '' : `${escape(STATE_TEXT[state])}: heard as earlier audio · `}${escape(facts.join(' · '))}</span>`;
    };
    const capture = `<li class="kb-variation" data-take-realization="capture"><label class="choice" title="Add to Studio with the Instrument the capture was played on"><input type="radio" name="take-use" value="capture" ${t.use === 'capture' ? 'checked' : ''}> <strong>As captured</strong></label>
      <span>${escape(t.sound.kind === 'reference' ? 'Reference tone (audition synthesizer, not an Instrument)' : t.sound.name)}${t.sound.parameters ? ' · with transient values' : ''}</span></li>`;
    const items = t.variations.map(v => {
      const state = variationState(v);
      const render = v.mode === 'offline' ? ['needed', 'stale', 'failed'].includes(state) : ['failed', 'stale', 'needed', 'unprepared'].includes(state);
      return `<li class="kb-variation" data-take-realization="${escape(v.id)}" data-variation-mode="${v.mode}" data-variation-source="${escape(v.row.source)}">
        <label class="choice" title="Add to Studio with this realization's Instrument and settings"><input type="radio" name="take-use" value="${escape(v.id)}" ${t.use === v.id ? 'checked' : ''}> <strong>${escape(v.name)}</strong></label>
        <span title="${escape(`${v.row.collection} · ${v.row.engine} · digest ${String(v.row.digest).slice(0, 12)}`)}">${escape(v.row.name)} <small class="quiet">${escape(v.row.source === 'project' ? 'this project' : 'Shared library')} · ${escape(v.row.engine)}</small></span>
        ${modes(v)}${octave(v)}${dynamics(v)}${variationBadge(v)}
        ${render ? tool(state === 'unprepared' || (v.mode === 'live' && !v.soundKey) ? 'import' : 'render', state === 'unprepared' || (v.mode === 'live' && !v.soundKey) ? 'Prepare' : 'Render', 'variation-render', {title: v.mode === 'offline' ? 'Realize these notes offline in Core with the production engine' : 'Render the live reconstruction in this page'}).replace('data-take=', `data-variation="${escape(v.id)}" data-take=`) : ''}
        ${['pending', 'superseded', 'queued'].includes(state) ? tool('stop', 'Cancel', 'variation-cancel', {title: 'Abandon this realization; its result is discarded'}).replace('data-take=', `data-variation="${escape(v.id)}" data-take=`) : ''}
        ${tool('delete', `Remove ${v.name}`, 'variation-remove', {text: false, title: 'Remove this variation and release its audio (the notes are unchanged)'}).replace('data-take=', `data-variation="${escape(v.id)}" data-take=`)}
        ${evidence(v)}</li>`;
    }).join('');
    const add = !room ? `<p class="quiet">At most ${take.VARIATIONS.count} variations per capture.</p>`
      : listing ? (usable.length ? `<form class="tools kb-variation-add" data-take-form="variation"><label>Add Instrument variation <select name="instrument" aria-label="Instrument for a new variation">${usable.map(option).join('')}</select></label>
        <button>${icon('add')}<span class="label-text">Add variation</span></button></form>` : '<p class="quiet">No Instrument can realize these notes yet: create one in Sample Lab or Sound Lab.</p>')
        : `<div class="tools">${tool('add', 'Add Instrument variation', 'variation-list', {title: 'Realize the same notes with another Instrument (reads the Instrument list once)'})}${listingError ? `<span class="take-warning">${escape(listingError)}</span>` : ''}</div>`;
    return `<section class="kb-variations" aria-label="Realizations" data-take-variations="${count}"><h3>Realizations</h3>
      <ul class="kb-variation-list">${capture}${items}</ul>${add}</section>`;
  }
  let listing = null, listingError = '';
  async function loadListing() {
    if (!realizer) return;
    try { listing = await realizer.listing(); listingError = ''; } catch (error) { listingError = `The Instruments could not be read: ${error.message}`; }
    draw();
  }
  function selectionBar() {
    const chosen = take.byIds(t.present, t.selection);
    const rangeText = t.range ? `<span class="lab-span-scope">Passage ${fixed(t.range.start)}–${fixed(t.range.end)} s</span>` : '';
    const pieces = t.present.pieces.filter(p => t.chosenPieces.includes(p.id));
    if (pieces.length) {
      const order = id => t.present.pieces.findIndex(p => p.id === id) + 1, notes = take.notesOf(t.present, t.chosenPieces).length;
      return `<div class="kb-take-selection" data-take-selection="pieces" data-take-pieces="${pieces.length}"><strong>${pieces.length === 1 ? `Piece ${order(pieces[0].id)}` : `${pieces.length} pieces`}</strong>
        <span>${fixed(Math.min(...pieces.map(p => p.start)))}–${fixed(Math.max(...pieces.map(p => p.end)))} s · ${notes} note${notes === 1 ? '' : 's'}</span></div>`;
    }
    if (!chosen.length) return `<div class="kb-take-selection quiet" data-take-selection="0">${rangeText}</div>`;
    if (chosen.length === 1) {
      const n = chosen[0];
      return `<form class="kb-take-selection tools" data-take-form="note" data-take-selection="1">${rangeText}<strong>${escape(noteName(n.key))}</strong>
        <label>Start (s) <input name="onset" type="number" min="0" step="0.001" value="${fixed(n.onset)}"></label>
        <label>Key length (s) <input name="duration" type="number" min="${take.TAKE.minimum}" step="0.001" value="${fixed(n.release - n.onset)}"></label>
        <label>Key <input name="key" type="number" min="0" max="127" step="1" value="${n.key}"></label>
        <label class="glyph-label">${icon('velocity')}Velocity <input name="velocity" type="number" min="1" max="127" step="1" value="${n.velocity}"></label>
        ${n.end - n.release > 1e-3 ? `<span class="quiet" title="Sustain held this note after its key was released; resizing keeps this tail">+ sustain ${fixed(n.end - n.release)} s</span>` : ''}
        <button>${icon('apply')}<span class="label-text">Apply</span></button></form>`;
    }
    const velocities = [...new Set(chosen.map(n => n.velocity))];
    return `<form class="kb-take-selection tools" data-take-form="many" data-take-selection="${chosen.length}">${rangeText}<strong>${chosen.length} notes</strong>
      <label class="glyph-label">${icon('velocity')}Velocity <input name="velocity" type="number" min="1" max="127" step="1" value="${velocities.length === 1 ? velocities[0] : ''}" placeholder="mixed"></label>
      <button>${icon('apply')}<span class="label-text">Apply</span></button></form>`;
  }
  function draw() {
    if (!host) return;
    if (!t) { host.innerHTML = ''; return; }
    const scroller = host.querySelector('[data-take-scroll]');
    if (scroller) t.scroll = scroller.scrollLeft;
    const focus = host.contains(document.activeElement) ? document.activeElement.dataset?.take || document.activeElement.name || (document.activeElement.matches('[data-take-scroll]') ? 'scroll' : null) : null;
    if (!t.original.notes.length) {
      host.innerHTML = `<section class="surface kb-capture kb-take" aria-label="Capture" data-kb-take="empty">${header()}
        <p class="empty" data-kb-take-empty>No notes were played during this capture (${fixed(t.length, 2)} s). Nothing was written. Turn musical keys on and Capture again, or discard it.</p></section>`;
      return;
    }
    const issues = take.issues(t.present);
    const fidelity = t.sound.kind === 'reference'
      ? `Waveforms are the notes rendered offline with the reference tone, Mia's audition synthesizer (the same voices, ${16}-voice stealing and limiter as you heard; live timing jitter is not reproduced). It is a monitor, not an Instrument and not a recording of your device.`
      : `Waveforms are the notes rendered offline in this page with ${t.sound.name}, the sampled Instrument you played (its samples, key and velocity regions, envelopes, ${16}-voice stealing and limiter, as live; timing jitter is not reproduced). It is a monitor: the project's offline render through its engine stays the reference.`;
    host.innerHTML = `<section class="surface kb-capture kb-take" aria-label="Capture" data-kb-take="${t.id}">
      ${header()}${toolbar()}${lanes()}${selectionBar()}${realizer ? variationsView() : ''}
      <p class="quiet kb-take-note">${issues.overlaps.length ? `${issues.overlaps.length === 1 ? 'A re-struck note overlaps' : `${issues.overlaps.length} re-struck notes overlap`} an earlier note of the same key; adding shortens the earlier one where the next starts. ` : ''}${escape(t.error || '')}
        <span title="${escape(fidelity)}" data-take-fidelity>Monitor: reconstructed preview on ${escape(t.sound.kind === 'reference' ? 'the reference tone' : t.sound.name)}.</span> The draft lives in this page only: reloading or closing the page loses it.</p>
      <p role="status" class="muted" data-take-message>${escape(t.message)}</p>
      ${t.confirm ? confirmView() : ''}</section>`;
    const next = host.querySelector('[data-take-scroll]');
    next.scrollLeft = t.scroll;
    if (focus === 'scroll') next.focus({preventScroll: true});
    else if (focus) host.querySelector(`[data-take="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
    paintPlayhead();
  }
  function confirmView() {
    const c = t.confirm;
    return `<div class="kb-take-confirm take-warning" role="alertdialog" aria-label="Confirm" data-take-confirm="${c.kind}">${icon('warn')} ${escape(c.text)}
      <button type="button" class="primary" data-take="confirm-yes">${escape(c.yes)}</button><button type="button" data-take="confirm-no">${escape(c.no)}</button></div>`;
  }

  // ---- Playhead: drawn from the transport's time while the capture deck is the transport's source.
  function paintPlayhead() {
    const line = host?.querySelector('[data-take-playhead]');
    if (!line || !t) return;
    const seconds = position(), x = toX(seconds);
    line.style.transform = `translateX(${x.toFixed(1)}px)`;
    line.hidden = !ours() && t.cursor == null;
    const out = host.querySelector('[data-take-time]');
    if (out) out.value = clock(seconds);
    const scroller = host.querySelector('[data-take-scroll]');
    if (t.follow && ours() && transport.active() && scroller && !gesture) {
      const left = scroller.scrollLeft, w = scroller.clientWidth;
      if (x < left || x > left + w * 0.92) scroller.scrollLeft = Math.max(0, x - w * 0.08);
    }
  }
  let wasPlaying = false;
  function loopFrame() {
    cancelAnimationFrame(frame);
    if (!host || !t) return;
    paintPlayhead();
    const playing = ours() && transport.active();
    if (playing !== wasPlaying) {
      wasPlaying = playing;
      const button = host.querySelector('[data-take=play]');
      if (button) button.innerHTML = `${icon(playing ? 'pause' : 'play')}<span class="label-text">${playing ? 'Pause' : 'Play'}</span>`;
    }
    clearTimeout(idle);
    // Every frame while playing; a slow check while paused catches the transport's own Play button.
    if (playing) frame = requestAnimationFrame(loopFrame);
    else if (ours()) idle = setTimeout(loopFrame, 250);
  }
  let idle = 0;

  // ---- Pointer gestures. Previews move the drawn notes only; one edit is committed on release.
  const secondsAt = (event, scroller) => {
    const box = scroller.getBoundingClientRect();
    return Math.max(0, (event.clientX - box.left + scroller.scrollLeft) / scale());
  };
  function onPointerDown(event) {
    if (event.button !== 0 || !t) return;
    const scroller = event.target.closest('[data-take-scroll]');
    if (!scroller) return;
    const at = secondsAt(event, scroller), geometry = pitchRange();
    const ruler = event.target.closest('[data-take-ruler]');
    const note = event.target.closest('[data-note]:not(.ghost)'), piece = event.target.closest('[data-piece]');
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    scroller.focus({preventScroll: true});
    if (ruler) gesture = {type: event.shiftKey ? 'span' : 'seek', origin: at, x: event.clientX, y: event.clientY, scroller};
    else if (t.tool === 'cut') { event.preventDefault(); attempt(() => cutAt(at)); return; }
    else if (note) {
      const id = note.dataset.note;
      t.chosenPieces = [];
      if (!additive) t.range = null;
      if (additive) t.selection = t.selection.includes(id) ? t.selection.filter(s => s !== id) : [...t.selection, id];
      else if (!t.selection.includes(id)) t.selection = [id];
      gesture = {type: event.target.closest('[data-edge]') ? 'resize' : 'move', id, origin: at, x: event.clientX, y: event.clientY, scroller, row: geometry.row, additive};
    } else if (piece) {
      const id = piece.dataset.piece;
      t.selection = []; t.range = null;
      if (additive) t.chosenPieces = t.chosenPieces.includes(id) ? t.chosenPieces.filter(s => s !== id) : [...t.chosenPieces, id];
      else if (!t.chosenPieces.includes(id)) t.chosenPieces = [id];
      gesture = {type: 'piece', id, origin: at, x: event.clientX, y: event.clientY, scroller, additive};
    } else if (t.tool === 'draw' && event.target.closest('[data-take-lane=notes]')) {
      gesture = {type: 'draw', origin: at, key: keyAt(event), x: event.clientX, y: event.clientY, scroller};
    } else gesture = {type: 'select', origin: at, x: event.clientX, y: event.clientY, scroller, inNotes: Boolean(event.target.closest('[data-take-lane=notes]'))};
    gesture.pointer = event.pointerId;
    scroller.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    if (note || piece) paintSelection();
  }
  function keyAt(event) {
    const lane = host.querySelector('[data-take-lane=notes]'), {high, low, row} = pitchRange();
    const y = event.clientY - lane.getBoundingClientRect().top;
    return Math.max(low, Math.min(high, high - Math.floor(y / row)));
  }
  function cutAt(at) {
    const next = take.split(t.present, at);
    commit(next, `Cut at ${fixed(at)} s.`);
  }
  function addNoteAt(at, key, duration = VIEW.draw) {
    const velocity = take.byIds(t.present, t.selection)[0]?.velocity ?? 80;
    const result = take.addNote(t.present, {onset: at, key, duration: Math.max(take.TAKE.minimum, duration), velocity});
    t.chosenPieces = [];
    commit(result.draft, `Added ${noteName(key)} at ${fixed(at)} s.`, [result.id]);
  }
  function onHover(event) {
    const blade = host?.querySelector('[data-take-blade]');
    if (!blade || !t) return;
    const scroller = event.target.closest?.('[data-take-scroll]');
    blade.hidden = !(t.tool === 'cut' && scroller && !event.target.closest('[data-take-ruler]'));
    if (!blade.hidden) blade.style.transform = `translateX(${toX(secondsAt(event, scroller)).toFixed(1)}px)`;
  }
  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.moved && Math.abs(event.clientX - gesture.x) + Math.abs(event.clientY - gesture.y) < VIEW.move) return;
    gesture.moved = true;
    const at = secondsAt(event, gesture.scroller), pps = scale();
    if (gesture.type === 'seek') {
      gesture.type = 'scrub';
      if (!ours()) listen({at: gesture.origin, autoplay: false});
      gesture.scrubbing = ours() && transport.beginScrub();
    }
    if (gesture.type === 'scrub') { if (gesture.scrubbing) transport.scrubTo(at); t.cursor = at; paintPlayhead(); return; }
    if (gesture.type === 'span' || gesture.type === 'select') {
      gesture.range = {start: Math.min(gesture.origin, at), end: Math.max(gesture.origin, at)};
      const rect = host.querySelector('[data-take-notes] [data-take-span]') || (() => {
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('class', 'take-span'); r.dataset.takeSpan = ''; r.setAttribute('y', '0'); r.setAttribute('height', '100%');
        host.querySelector('[data-take-notes]')?.prepend(r);
        return r;
      })();
      rect.setAttribute('x', toX(gesture.range.start, pps).toFixed(1));
      rect.setAttribute('width', Math.max(1, toX(gesture.range.end - gesture.range.start, pps)).toFixed(1));
      return;
    }
    const dt = at - gesture.origin;
    if (gesture.type === 'piece') {
      gesture.dt = dt;
      const chosen = new Set(t.chosenPieces), shift = `translate(${(dt * pps).toFixed(1)} 0)`;
      for (const node of host.querySelectorAll('[data-piece]')) if (chosen.has(node.dataset.piece)) node.setAttribute('transform', shift);
      for (const id of take.notesOf(t.present, t.chosenPieces)) host.querySelector(`[data-note="${CSS.escape(id)}"]:not(.ghost)`)?.setAttribute('transform', shift);
      say(`Move ${t.chosenPieces.length === 1 ? 'the piece' : `${t.chosenPieces.length} pieces`} by ${dt >= 0 ? '+' : ''}${fixed(dt)} s`);
    } else if (gesture.type === 'draw') {
      const {high, row} = pitchRange(), svg = host.querySelector('[data-take-notes]');
      const rect = svg.querySelector('[data-take-drawing]') || (() => {
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('class', 'take-drawing'); r.dataset.takeDrawing = ''; svg.append(r); return r; })();
      gesture.length = Math.max(take.TAKE.minimum, dt);
      rect.setAttribute('x', toX(gesture.origin, pps).toFixed(1)); rect.setAttribute('y', ((high - gesture.key) * row + 0.5).toFixed(1));
      rect.setAttribute('width', Math.max(2, toX(gesture.length, pps)).toFixed(1)); rect.setAttribute('height', String(row - 1));
      say(`${noteName(gesture.key)} · ${fixed(gesture.length)} s`);
    } else if (gesture.type === 'move') {
      gesture.dt = dt;
      gesture.dk = -Math.round((event.clientY - gesture.y) / gesture.row);
      for (const sid of t.selection) {
        const node = host.querySelector(`[data-note="${CSS.escape(sid)}"]:not(.ghost)`);
        if (node) node.setAttribute('transform', `translate(${(dt * pps).toFixed(1)} ${(-gesture.dk * gesture.row).toFixed(1)})`);
      }
      say(`Move ${t.selection.length} note${t.selection.length === 1 ? '' : 's'} by ${dt >= 0 ? '+' : ''}${fixed(dt)} s${gesture.dk ? `, ${gesture.dk > 0 ? '+' : ''}${gesture.dk} semitones` : ''}`);
    } else if (gesture.type === 'resize') {
      const n = t.present.notes.find(x => x.id === gesture.id);
      gesture.release = Math.max(n.onset + take.TAKE.minimum, n.release + dt);
      const body = host.querySelector(`[data-note="${CSS.escape(gesture.id)}"]:not(.ghost) .take-body`);
      if (body) body.setAttribute('width', Math.max(2, toX(gesture.release - n.onset, pps)).toFixed(1));
      say(`Key length ${fixed(gesture.release - n.onset)} s`);
    }
    const message = host.querySelector('[data-take-message]');
    if (message) message.textContent = t.message;
  }
  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const g = gesture;
    gesture = null;
    if (event.type === 'pointercancel') { draw(); return; }
    const at = secondsAt(event, g.scroller);
    if (g.type === 'scrub') { if (g.scrubbing) transport.endScrub(true); paintPlayhead(); return; }
    if (g.type === 'select' && !g.moved && g.inNotes) {
      const again = lastTap && event.timeStamp - lastTap.time < VIEW.double && Math.abs(event.clientX - lastTap.x) + Math.abs(event.clientY - lastTap.y) < VIEW.move * 2;
      lastTap = again ? null : {time: event.timeStamp, x: event.clientX, y: event.clientY};
      if (again) return attempt(() => addNoteAt(at, keyAt(event)));
    }
    if (g.type === 'seek' || (g.type === 'select' && !g.moved)) {
      if (g.type === 'select') { t.selection = []; t.chosenPieces = []; t.range = null; }
      t.cursor = at;
      if (ours()) transport.jump(at);
      draw();
      return;
    }
    if (g.type === 'span' || g.type === 'select') {
      const r = g.range;
      if (!r || r.end - r.start < MONITOR.minRange) { t.range = null; draw(); return; }
      t.range = {start: Number(r.start.toFixed(6)), end: Number(r.end.toFixed(6))};
      t.selection = take.inRange(t.present, t.range.start, t.range.end);
      t.chosenPieces = [];
      say(`Passage ${fixed(t.range.start)}–${fixed(t.range.end)} s: ${t.selection.length} notes start in it.`);
      if (ours() && transport.context().range) deck.setRange(t.range, transport.context().loop);
      draw();
      return;
    }
    if (g.type === 'draw') return attempt(() => addNoteAt(g.origin, g.key, g.moved ? g.length : VIEW.draw));
    if (!g.moved) {
      if (g.type === 'piece') { if (!g.additive) t.chosenPieces = [g.id]; }
      else if (!g.additive) t.selection = [g.id];
      say('');
      draw();
      return;
    }
    if (g.type === 'piece') return attempt(() => commit(take.movePieces(t.present, t.chosenPieces, g.dt || 0), `Moved ${t.chosenPieces.length === 1 ? 'the piece' : `${t.chosenPieces.length} pieces`} (local edit).`));
    if (g.type === 'move') attempt(() => commit(take.move(t.present, t.selection, {dt: g.dt || 0, dk: g.dk || 0}), `Moved ${t.selection.length} note${t.selection.length === 1 ? '' : 's'} (local edit).`));
    else if (g.type === 'resize') attempt(() => commit(take.resize(t.present, g.id, g.release), 'Changed the key length (local edit).'));
  }
  function paintSelection() {
    const chosen = new Set(t.selection);
    for (const node of host.querySelectorAll('[data-note]:not(.ghost)')) node.classList.toggle('selected', chosen.has(node.dataset.note));
    const pieces = new Set(t.chosenPieces);
    for (const node of host.querySelectorAll('[data-piece]')) node.classList.toggle('selected', pieces.has(node.dataset.piece));
  }

  // ---- Actions.
  function act(name, target) {
    if (name === 'play') return playPause();
    if (name === 'stop') return stop();
    if (name === 'passage') return playPassage(false);
    if (name === 'loop') {
      if (ours() && transport.context().loop) { listen({at: transport.time(), autoplay: transport.active()}); return draw(); }
      return playPassage(true);
    }
    if (name === 'undo') return undo();
    if (name === 'redo') return redo();
    if (name === 'restore') return attempt(() => { t.chosenPieces = []; commit(Object.freeze({...t.original, rev: t.present.rev + 1}), 'Restored the notes as played (one undoable edit).'); });
    if (name === 'remove') return attempt(deleteSelected);
    if (name.startsWith('tool-')) return setTool(name.slice(5));
    if (name === 'hear') return toggleHeard(target.dataset.lane);
    if (name === 'add') { target.disabled = true; return adder?.run(t); }
    if (name === 'duplicate') return attempt(() => {
      const result = take.duplicate(t.present, t.selection, {room: t.close});
      commit(result.draft, `Duplicated ${result.ids.length} note${result.ids.length === 1 ? '' : 's'} after the selection${t.close ? ', moving later notes along' : ' (laid over what follows)'}.`, result.ids);
    });
    if (name === 'zoom' || name === 'zoom-in' || name === 'fit') {
      const scroller = host.querySelector('[data-take-scroll]'), anchor = position(), before = toX(anchor) - (scroller?.scrollLeft || 0);
      t.zoom = name === 'fit' ? 0 : Math.max(0, t.zoom + (name === 'zoom-in' ? 1 : -1));
      t.scroll = Math.max(0, toX(anchor) - before);
      draw();
      return;
    }
    if (name === 'variation-list') { void loadListing(); return; }
    if (name.startsWith('variation-')) {
      const v = t.variations.find(item => item.id === target?.dataset.variation);
      if (!v) return;
      if (name === 'variation-remove') return removeVariation(v);
      if (name === 'variation-cancel') return cancelVariation(v);
      if (name === 'variation-render') {
        if (v.mode === 'live' && !soundFor({kind: v.row.live?.mode, key: v.soundKey})) { v.soundKey = null; void prepareLive(t, v); return; }
        v.error = ''; v.want = true; pump(); draw(); return;
      }
    }
    if (name === 'discard') return requestDiscard?.();
    if (name === 'confirm-yes') { const c = t.confirm; t.confirm = null; c.onYes(); return; }
    if (name === 'confirm-no') { const c = t.confirm; t.confirm = null; say(c.noText || ''); draw(); return; }
  }
  let requestDiscard = null, lastTap = null;
  function setTool(id) {
    if (!TOOLS.some(([tool]) => tool === id)) return;
    t.tool = id;
    say('');
    draw();
  }
  function deleteSelected() {
    if (t.range) {
      const r = t.range, result = take.cut(t.present, r.start, r.end, {close: t.close});
      t.range = t.close ? null : r;
      commit(result.draft, `Cut ${fixed(r.end - r.start)} s: ${result.removed} notes removed, ${result.shortened} shortened at the cut${t.close ? ', the gap closed' : ', a silent gap kept'}.`, []);
      return;
    }
    if (t.selection.length) { const n = t.selection.length; commit(take.remove(t.present, t.selection), `Removed ${n} note${n === 1 ? '' : 's'} (local edit).`, []); return; }
    if (t.chosenPieces.length) {
      const n = t.chosenPieces.length, result = take.removePieces(t.present, t.chosenPieces, {close: t.close});
      t.chosenPieces = [];
      commit(result.draft, `Deleted ${n === 1 ? 'the piece' : `${n} pieces`}: ${result.removed} notes removed${result.shortened ? `, ${result.shortened} ended at the cut` : ''}${result.moved ? ', the gap closed' : ''}.`, []);
      return;
    }
    throw new RangeError('Select notes, a piece or a passage to delete');
  }
  function onClick(event) {
    const target = event.target.closest('[data-take]');
    if (!target || !t) return;
    act(target.dataset.take, target);
  }
  function onChange(event) {
    if (!t) return;
    const {name, value, checked} = event.target;
    if (name === 'take-use') {
      t.use = value;
      const v = t.variations.find(item => item.id === value);
      say(v ? `Add to Studio will use ${v.name}: ${v.row.name}${v.octave || v.velocity ? ' with its octave and dynamics written into the notes' : ''}.` : 'Add to Studio will use the Instrument the capture was played on.');
      draw();
      onRealization(t);
    }
    else if (name?.startsWith('variation-')) {
      const v = t.variations.find(item => item.id === event.target.dataset.variation);
      if (v) attempt(() => setVariation(v, name.slice('variation-'.length), value));
    }
    else if (name === 'take-close') t.close = checked;
    else if (name === 'take-follow') t.follow = checked;
  }
  function onSubmit(event) {
    const form = event.target.closest('[data-take-form]');
    if (!form || !t) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    if (form.dataset.takeForm === 'variation') {
      const row = listing?.instruments.find(r => `${r.source}:${r.id}` === values.instrument);
      return attempt(() => { if (!row) throw new RangeError('Choose an Instrument'); addVariation(row); });
    }
    const number = key => values[key] === '' || values[key] == null ? null : Number(values[key]);
    if (form.dataset.takeForm === 'note') attempt(() => commit(take.setNote(t.present, t.selection[0], {onset: number('onset'), duration: number('duration'), key: number('key'), velocity: number('velocity')}), 'Changed the note (local edit).'));
    else attempt(() => { if (number('velocity') == null) throw new RangeError('Enter a velocity for the selected notes'); commit(take.setVelocity(t.present, t.selection, number('velocity')), `Set velocity ${number('velocity')} on ${t.selection.length} notes (local edit).`); });
  }
  // Keys while the timeline has focus (musical keys leave it alone): editing shortcuts and precise nudges.
  function onKeyDown(event) {
    if (!t || !event.target.closest?.('[data-take-scroll]')) return;
    const mod = event.ctrlKey || event.metaKey, key = event.key;
    let handled = true;
    if (matches(event, 'capture.undo')) undo();
    else if (matches(event, 'capture.redo')) redo();
    else if (matches(event, 'capture.duplicate')) act('duplicate');
    else if (mod && key.toLowerCase() === 'a') { t.selection = t.present.notes.map(n => n.id); draw(); }
    else if (key === 'Delete' || key === 'Backspace') attempt(deleteSelected);
    else if (key === 'Escape') { t.selection = []; t.chosenPieces = []; t.range = null; say(''); draw(); }
    else if (matches(event, 'capture.play')) playPause();
    else if (matches(event, 'capture.select')) setTool('select');
    else if (matches(event, 'capture.cut')) setTool('cut');
    else if (matches(event, 'capture.draw')) setTool('draw');
    else if (matches(event, 'capture.split')) attempt(() => cutAt(position()));
    else if (['ArrowLeft', 'ArrowRight'].includes(key) && t.chosenPieces.length) {
      const dt = (key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.1 : 0.01);
      attempt(() => commit(take.movePieces(t.present, t.chosenPieces, dt), `Moved ${fixed(dt)} s (local edit).`));
    }
    else if (['ArrowLeft', 'ArrowRight'].includes(key) && t.selection.length) {
      const dt = (key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.1 : 0.01);
      attempt(() => commit(take.move(t.present, t.selection, {dt}), `Moved ${fixed(dt)} s (local edit).`));
    } else if (['ArrowUp', 'ArrowDown'].includes(key) && t.selection.length) {
      const dk = (key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? 12 : 1);
      attempt(() => commit(take.move(t.present, t.selection, {dk}), `Moved ${dk > 0 ? '+' : ''}${dk} semitones (local edit).`));
    } else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }

  const laneAudio = which => which === 'edited' ? editedAudio() : which === 'original' ? t.audio.original : t.variations.find(v => v.id === which)?.audio || null;
  return {
    // Shows `next` (a take from createTake, or null) in `element`.
    mount(element, next, {discard} = {}) {
      if (host !== element) {
        host?.removeEventListener('click', onClick); host?.removeEventListener('change', onChange); host?.removeEventListener('submit', onSubmit);
        host?.removeEventListener('pointerdown', onPointerDown); host?.removeEventListener('keydown', onKeyDown, true);
        host?.removeEventListener('pointermove', onHover);
        host = element;
        host.addEventListener('click', onClick); host.addEventListener('change', onChange); host.addEventListener('submit', onSubmit);
        host.addEventListener('pointerdown', onPointerDown); host.addEventListener('keydown', onKeyDown, true);
        host.addEventListener('pointermove', onHover);
        for (const type of ['pointermove']) host.addEventListener(type, onPointerMove);
        for (const type of ['pointerup', 'pointercancel']) host.addEventListener(type, onPointerUp);
      }
      requestDiscard = discard;
      if (t !== next) { clearTimeout(timer); t = next; gesture = null; }
      if (t) { ensureOriginal(t); if (edited(t) && previewState() !== 'current') schedulePreview(); if (t.variations.some(v => v.want)) schedulePump(); }
      draw();
      loopFrame();
    },
    unmount() { cancelAnimationFrame(frame); clearTimeout(idle); clearTimeout(timer); clearTimeout(pumpTimer); host = null; t = null; gesture = null; },
    // The realization chosen for Add to Studio: {kind: 'capture'} or the variation with its exact Instrument and settings.
    realization(target = t) {
      const v = target?.variations.find(item => item.id === target.use);
      if (!v) return {kind: 'capture', sound: target?.sound};
      return {kind: 'variation', id: v.id, name: v.name, row: v.row, mode: v.mode, octave: v.octave, velocity: v.velocity, state: variationState(v, target),
        rev: v.audio?.rev ?? null, heard: v.audio ? {mode: v.audio.mode, engine: v.audio.engine, rev: v.audio.rev} : null};
    },
    // Prepared sound keys the variations use (pinned by the Keyboard so they are never evicted while needed).
    soundKeys: target => (target?.variations || []).map(v => v.soundKey).filter(Boolean),
    // The listing changed (another project, a new Instrument): read it again when next asked.
    forgetListing() { listing = null; listingError = ''; },
    // Pauses capture playback that is on the transport (before capturing again or leaving).
    pause() { if (t && ours() && transport.active()) transport.toggle(); },
    confirm(spec) { if (!t) return; t.confirm = spec; draw(); host?.querySelector('[data-take=confirm-no]')?.focus(); },
    draw,
    ours,
    get take() { return t; },
    probe: () => t && {id: t.id, rev: t.present.rev, edited: edited(t), length: t.present.length, notes: t.present.notes.map(n => ({...n})),
      original: t.original.notes.map(n => ({...n})), events: t.events.length, selection: t.selection.slice(), range: t.range && {...t.range}, heard: t.heard.slice(),
      pieces: t.present.pieces.map(p => ({...p})), chosenPieces: t.chosenPieces.slice(), tool: t.tool,
      history: {undo: t.past.length, redo: t.future.length}, preview: previewState(), sound: {...t.sound}, error: t.error,
      // Goertzel level (linear) of each frequency in a rendered lane between two times: pitch evidence of the PCM.
      tones: (which, start, end, freqs) => { const audio = laneAudio(which); if (!audio) return null;
        const data = audio.channels[0], rate = audio.sampleRate, a = Math.max(0, Math.floor(start * rate)), b = Math.min(data.length, Math.ceil(end * rate)), n = b - a;
        return freqs.map(f => { const w = 2 * Math.PI * f / rate, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
          for (let i = 0; i < n; i++) { const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); const s0 = data[a + i] * win + c * s1 - s2; s2 = s1; s1 = s0; }
          return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / (n / 4); }); },
      audio: Object.fromEntries(['original', 'edited'].map(k => [k, t.audio[k] && {rev: t.audio[k].rev, sound: t.audio[k].sound?.key, silent: t.audio[k].silent, duration: t.audio[k].duration, peak: t.audio[k].peak, stolen: t.audio[k].stolen, frames: t.audio[k].channels[0].length, sampleRate: t.audio[k].sampleRate, ms: t.audio[k].ms}])),
      ours: ours(), scale: host ? scale() : null, use: t.use, hearing: heardLanes(),
      variations: t.variations.map(v => ({id: v.id, name: v.name, instrument: {source: v.row.source, id: v.row.id, name: v.row.name, digest: v.row.digest, engine: v.row.engine},
        mode: v.mode, octave: v.octave, velocity: v.velocity, state: variationState(v), soundKey: v.soundKey, error: v.error,
        audio: v.audio && {rev: v.audio.rev, mode: v.audio.mode, engine: v.audio.engine, reused: v.audio.reused, key: v.audio.key || null, sha256: v.audio.sha256 || null, peak: v.audio.peak,
          duration: v.audio.duration, frames: v.audio.channels[0].length, channels: v.audio.channels.length, sampleRate: v.audio.sampleRate, ms: v.audio.ms, bytes: v.audio.bytes, outside: v.audio.outside, silent: v.audio.silent}})),
      bytes: takeBytes(t),
      // RMS of a rendered lane between two times (s): evidence that the audio follows the notes.
      rms: (which, start, end) => { const audio = laneAudio(which); if (!audio) return null;
        const data = audio.channels[0], a = Math.max(0, Math.floor(start * audio.sampleRate)), b = Math.min(data.length, Math.ceil(end * audio.sampleRate));
        let sum = 0; for (let i = a; i < b; i++) sum += data[i] * data[i]; return b > a ? Math.sqrt(sum / (b - a)) : 0; }, stats: {...stats, renderMs: stats.renderMs.slice()}},
  };
}
