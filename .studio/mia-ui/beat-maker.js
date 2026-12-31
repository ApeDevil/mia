// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker: a circular rhythm editor in the creative dock. Each Part, drawn as a ring with Part 1 innermost,
// divides the same cycle of bars into equal steps; one playhead turns over all of them. The rhythm is page-local until Add: auditioning it, alone
// or as a layer over the live song, writes nothing.
// The model is beat-maker-model.js, the sound and the transport deck beat-maker-audio.js.
//
// The arrangement. Add writes the beat through the composition's revision-checked operations: its sounding Parts
// become one Pattern of trigger Events on one Beat Track, whose kit Instrument (`graph_kit_create`, a revision of its
// own) plays each Part's graph Sound Object on the Part's trigger key, placed as Clips from the insertion point in one
// `composition_apply`. A Part sent to a chosen percussion Track becomes its own Pattern there. A Clip made this way
// opens again in the Beat Maker; Update writes the next revision of the opened Pattern and moves only the chosen
// Clips to it, so every other placement, a copy included, keeps its pinned revision. Undo restores the previous
// revision as a new one. Rhythms placed before kits, one Track per Part, open and update as they were made.
import {escape, icon} from '/ui.js';
import {attachGlyphSelects, glyphSelectMarkup} from '/glyph-select.js';
import {CLICK_KIND, soundKind, trackSoundKind} from '/sound-identity.js';
import {positionOf, songReach, timeMap} from '/musical-time.js';
import {fetchDecoded, pageContext} from '/page-audio.js';
import {ARRANGE_LIMITS, BEAT_LIMITS, PRESETS, STROKES, arrangePlan, cycleOf, describeRing, divisionOf, duplicateRing, freeColour, freeRingId, freshRhythm,
  allocateKit, isKitTrack, kitTracks, percussionTracks, phaseAt, trackKit, placedRhythm, placementReach, previewRing, readRingLine, resize, revisePlan, rhythmOfPlaced, ring, ringPattern, ringPatterns, RING_PATTERNS, scheduleWindow, soundInstrument, soundingRings,
  strike, strokeDemo, strokeFit, suggestSound, swapDivision, timingOf, TRIGGER_KEYS, VELOCITY, heardStep, inputKeys,
  cellChanges, drawAction, drawCell, moveStroke, revertCells, setCell, setLength, stepFacts, stepGrid,
  FREE_LIMITS, isFree, litStep, placeOf, setFree, showsChanges, slideStroke, stepOffset, strokeSpans, turnBetween, withCells} from '/beat-maker-model.js';
import {CLICK_SECONDS, createBeatPlayer, strokeVoice} from '/beat-maker-audio.js';
import {SHAPE_CONTROLS, isNeutral, outlineOf, readShapedSound, shapeText, shapedSound, sliderOf, wavePicture, withControl} from '/beat-shape.js';
import {CELL_TEXT, RADIUS, circleMarkup, circlePoint, fixed, fractionAtPoint, offsetText, paintCircleFrame, stepAtPoint} from '/rhythm-surface.js';
import {createToolInput} from '/tool-input.js';

const STROKE_LABELS = Object.freeze({hit: 'Hit', accent: 'Accent', hold: 'Hold', rest: 'Rest'});
const PERCUSSIVE = Object.freeze(['impulse', 'attack-decay']);
const STEP_HISTORY = 50;
const SHAPE_SETTLE_MS = 120;
const CLICK_TRAVEL = 4;
const songEndOf = project => end => songReach(project, end).songEnd;

// op: Core operations. transport: the shared transport. anchor(): the dock's insertion point (the loop's origin).
// refresh(): repaints Studio after an edit. onRhythm(): the rhythm or its placement changed (the Draft lane follows).
// live: the live song (app.js liveSong): the loop joins it as a layer on its clock instead of taking the transport.
export function createBeatMaker({op, transport, anchor = () => 0, refresh = async () => {}, onRhythm = () => {}, live = null}) {
  // fresh: the draft is still the one a new Beat Maker opens with, so it follows the meter at the insertion point.
  let detail = null, host = null, value = freshRhythm(), fresh = true, stroke = 'hit', message = '';
  let player = null, frame = 0, painted = null, cursor = {ring: 0, step: 0}, detachSelects = null;
  let library = null, libraryError = '', libraryProject = null;
  const sounds = new Map();            // Sound Object id → {state, name, buffer, handle, error}
  const choices = new Map();           // ring id → Sound Object id ('' = the click)
  // The arrangement: the Track chosen per Part ('' = the beat's Track), the + menu's Track for the first Part, the
  // Beat Track the beat goes to (kitTarget, '' = a new one), a placed rhythm opened for editing and the last edit (for
  // Undo). A loop that passes the arrangement's end extends it in the same revision, so one Undo takes back both.
  const trackChoice = new Map();
  const origins = new Map();           // ring id → {clip, pattern, revision, others, source, line, kit}
  let target = '', kitTarget = '', repeats = 1, everywhere = false, busy = false, editing = null, added = null;
  // layered: the loop sounds as a layer of the live song ({started}: whether Play here started the song).
  let withSong = false, layered = null;
  // compare: the sound drawer of one Part (issue 179). The Part keeps its sound until Apply; meanwhile the loop plays
  // it with the candidate that was last prepared (heard) and the candidate stroke. demo: a stroke auditioned alone.
  let compare = null, demo = null;
  // trial: the pattern list of one Part. The chosen pattern is heard on the running loop with the other
  // Parts and drawn on the circle; the Part takes it only on Apply, which Undo takes back. started: the list started
  // the loop, so Cancel stops it again.
  let trial = null, patternUndo = null;
  // tool: what a click on a step does. Select (the default) strikes a rest and selects a stroke; Draw adds or erases
  // with the drawing stroke, a click or a drag along one Part. inspected: the step the Step inspector shows
  // ({ring: id, step}). gesture: the drag in progress, cancelled by Esc. stepEdits/redone: the step edits, for Undo and Redo.
  let tool = 'select', inspected = null, gesture = null, stepEdits = [], redone = [];
  // details: the Part whose facts are open beside its row on the left (its id); the right side keeps to actions.
  // swallowClick: the click that ends a drag that moved a stroke, which must not select the step it started on.
  let details = null, swallowClick = false;
  // shaping: the selected Part's sound is shown as a wave with its shape controls. shapedHeard: ring id → {sound, name},
  // the shaped sound last ready, which the loop keeps playing while the next one is prepared.
  let shaping = false, shapeStatus = '', shapeTimer = 0;
  const shapedHeard = new Map();
  // deleted: the last deleted Part with its sound, Track and placement, until Restore or the next change of Parts.
  let deleted = null;
  let recording = false, inputHost = null, inputShape = '';
  const skipped = new Set(), played = new Set(), struck = [];
  const skipKey = (pass, ringId, step) => `${pass}.${ringId}.${step}`;
  const skips = event => skipped.has(skipKey(event.pass, event.id, event.step));
  const input = createToolInput({tool: 'beats', keys: layout => inputLabels(inputKeys(layout, value.rings)), press: playPart,
    controls: inputControls, onControl: inputControl, status: inputStatus});

  const map = () => timeMap(detail.project);
  const origin = () => editing ? editing.start : anchor();
  const candidate = () => {
    const r = trial?.pattern && detail ? value.rings.find(entry => entry.id === trial.ring) : null;
    return r ? ringPattern(trial.pattern, r, cycle()).ring || null : null;
  };
  const shownRings = () => { const tried = candidate(); return tried ? value.rings.map(r => r.id === tried.id ? tried : r) : value.rings; };
  const heardValue = () => {
    const rings = shownRings();
    return compare?.stroke ? {...value, rings: rings.map(r => r.id === compare.ring ? previewRing(r, compare.stroke) : r)} : rings === value.rings ? value : {...value, rings};
  };
  const timing = () => timingOf(heardValue(), map(), origin());
  const cycle = () => cycleOf(map(), origin(), value.bars);
  const writable = () => Boolean(detail && !detail.protected && detail.project.schema_version === 2);
  const heardSound = id => compare?.ring === id ? compare.heard : choices.get(id);
  const ringSound = index => {
    return soundBuffer(index, heardSound(value.rings[index]?.id));
  };
  // What a sound plays on a Part: in the Part's shape when it is the Part's own sound, else as it is.
  function soundBuffer(index, soundId) {
    if (!soundId) return null;
    const r = value.rings[index], shape = choices.get(r?.id) === soundId ? shapeOf(index) : null, last = shapedHeard.get(r?.id);
    const entry = [shape && shapedSound(soundId, shape), shape && last?.sound === soundId && last.name, soundId].map(name => name && sounds.get(name)).find(found => found?.buffer);
    return entry ? {buffer: entry.buffer, gain: 1} : null;
  }

  // ---- Sound ------------------------------------------------------------------------------------------------
  // Graph Sound Objects can become the project's percussion Instruments; the legacy ones sound only in the audition.
  async function loadLibrary() {
    const project = detail?.project.id;
    if (libraryProject === project && (library || libraryError)) return;
    libraryProject = project;
    try {
      const items = await op('library', {kind: 'sound-object', measure: false, project_id: project});
      if (libraryProject !== project) return;
      library = items.filter(item => PERCUSSIVE.includes(item.morphology)).map(item => ({id: item.id, name: item.name || item.id, morphology: item.morphology,
        graph: item.primitive === 'graph', resource: item.resource_id || item.id, owner: item.project_id ?? null, kind: soundKind(item)}))
        .sort((a, b) => Number(b.graph) - Number(a.graph) || a.name.localeCompare(b.name));
      libraryError = '';
      for (const [ringId, soundId] of choices) if (soundId && !library.some(item => item.id === soundId)) choices.set(ringId, '');
    } catch (error) { library = null; libraryError = `The percussion sounds could not be listed: ${error.message}`; }
    paint();
  }
  const soundItem = id => library?.find(item => item.id === id) || null;
  // A Sound Object's checksummed preview, decoded once; a sound being prepared is awaited, not fetched twice.
  function prepare(soundId, shape = null) {
    const name = shapedSound(soundId, shape), entry = sounds.get(name);
    if (entry?.buffer) return Promise.resolve(entry);
    if (entry?.state === 'loading') return entry.pending;
    const label = soundItem(soundId)?.name || soundId;
    const pending = (async () => {
      try {
        const item = soundItem(soundId);
        const preview = item?.graph ? await op('graph_sound_preview', {sound_id: item.resource, project_id: item.owner, ...(shape ? {shape} : {})})
          : (await op('sound', {sound_id: soundId})).preview;
        if (!preview?.key) throw new Error('it has no rendered preview');
        const handle = await fetchDecoded('/audio?' + new URLSearchParams(preview.audio || {preview: preview.key}), {sha256: preview.sha256, label, limit: 32 * 2 ** 20});
        const ready = {state: 'ready', name: label, buffer: handle.buffer, handle, sha256: preview.sha256};
        sounds.set(name, ready);
        return ready;
      } catch (error) {
        const failed = {state: 'error', name: label, error: error.message};
        sounds.set(name, failed);
        return failed;
      }
    })();
    sounds.set(name, {state: 'loading', name: label, pending});
    return pending;
  }
  async function useSound(ringId, soundId) {
    const index = value.rings.findIndex(r => r.id === ringId);
    if (index >= 0 && choices.get(ringId) !== soundId && value.rings[index].shape) setRing(index, {...value.rings[index], shape: null});
    choices.set(ringId, soundId);
    if (soundId && !sounds.get(soundId)?.buffer) {
      const name = soundItem(soundId)?.name || soundId;
      message = `Preparing ${name}…`;
      const waiting = prepare(soundId);
      paint();
      const entry = await waiting;
      if (entry.buffer) message = `${name} plays on this Part.`;
      else {
        if (choices.get(ringId) === soundId) choices.set(ringId, '');
        message = `${name} could not be prepared (${entry.error}); the Part plays the click.`;
      }
    } else message = soundId ? `${sounds.get(soundId).name} plays on this Part.` : 'The Part plays the click.';
    releaseUnused();
    edited();
    paint();
  }
  function releaseUnused() {
    const own = value.rings.flatMap((r, index) => [choices.get(r.id), shapedSound(choices.get(r.id), shapeOf(index)), shapedHeard.get(r.id)?.name]);
    const used = new Set([...own, compare?.original, compare?.sound, compare?.heard].filter(Boolean));
    for (const [id, entry] of sounds) if (!used.has(id) && entry.handle) { entry.handle.release(); sounds.delete(id); }
  }

  // ---- Shaping a Part's sound -------------------------------------------------------------------------------
  // A shape belongs to the Part, never to the Sound Object: Core renders the shaped sound, the loop plays that file, and
  // the beat's kit keeps the same bytes. A Part on another Track plays that Track's Instrument, so it has no shape.
  function shapeable(index) {
    const r = value.rings[index], placed = origins.get(r?.id);
    return Boolean(r && beatSound(index)) && (placed ? Boolean(placed.kit) : !legacyEditing() && !chosenTrack(r, index));
  }
  const shapeOf = index => detail && shapeable(index) && !isNeutral(value.rings[index].shape) ? value.rings[index].shape : null;
  async function prepareShape(index, {audition: once = false} = {}) {
    const ringId = value.rings[index]?.id, sound = choices.get(ringId), shape = shapeOf(index), name = shapedSound(sound, shape);
    if (!sound) return;
    const entry = await prepare(sound, shape), at = value.rings.findIndex(r => r.id === ringId);
    if (!host || at < 0 || shapedSound(choices.get(ringId), shapeOf(at)) !== name) return;
    if (entry.buffer) shapedHeard.set(ringId, {sound, name});
    shapeStatus = entry.buffer ? '' : `This shape could not be prepared: ${entry.error}`;
    releaseUnused();
    edited();
    paintShape();
    if (once && entry.buffer && !playing()) playWhole(at);
  }
  async function prepareShapes() {
    await Promise.all(value.rings.map(async (r, index) => {
      const sound = choices.get(r.id);
      if (sound && soundItem(sound) && !sounds.get(sound)?.buffer) await prepare(sound);
      if (shapeOf(index)) await prepareShape(index);
    }));
    edited();
    paintShape();
  }
  function playWhole(index) {
    const r = value.rings[index], sound = soundBuffer(index, choices.get(r?.id));
    if (!sound) return;
    stopDemo();
    const ctx = pageContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const output = ctx.createGain(), when = ctx.currentTime + 0.03, seconds = sound.buffer.duration, ends = when + seconds + BEAT_LIMITS.release;
    output.connect(ctx.destination);
    const voices = [strokeVoice(ctx, output, {ring: index, velocity: VELOCITY.hit, gateSeconds: seconds}, when, sound)];
    demo = {output, voices, stroke: 'hit', sound: choices.get(r.id), ring: index, when, ends, strokes: 1,
      timer: setTimeout(() => { if (demo?.when === when) stopDemo(); }, Math.ceil((ends - ctx.currentTime) * 1000) + 40)};
  }
  function openShape(index) {
    if (!value.rings[index]) return;
    cancelCompare(''); cancelPatterns('');
    if (cursor.ring !== index) cursor = {ring: index, step: 0};
    inspected = null;
    shaping = true;
    shapeStatus = '';
    message = `Shaping the sound of Part ${index + 1}.`;
    paint();
    const opened = host.querySelector('[data-beat-shape]'), scroller = opened.closest('.beat-panel');
    scroller.scrollTop = Math.max(0, opened.offsetTop - scroller.offsetTop - scroller.querySelector('.beat-transport').offsetHeight - 4);
    opened.querySelector('input, button:not(.beat-compare-close)')?.focus({preventScroll: true});
  }
  function closeShape() {
    shaping = false;
    paint();
    host?.querySelector(`[data-beat=shape][data-ring="${cursor.ring}"]`)?.focus({preventScroll: true});
  }
  function setShape(index, shape) {
    setRing(index, {...value.rings[index], shape});
    fresh = false;
    clearTimeout(shapeTimer);
    shapeTimer = setTimeout(() => void prepareShape(index, {audition: true}), SHAPE_SETTLE_MS);
  }
  const strokeSeconds = r => stepSeconds(r) * (Math.max(0, ...strokeSpans(r).map(span => span.lasts)) || 1);
  const outlines = new WeakMap();
  function outline(buffer) {
    if (!outlines.has(buffer)) outlines.set(buffer, outlineOf(buffer.getChannelData(0), buffer.sampleRate));
    return outlines.get(buffer);
  }
  function waveMarkup(index) {
    const r = value.rings[index], original = sounds.get(choices.get(r.id))?.buffer, heard = soundBuffer(index, choices.get(r.id))?.buffer;
    if (!original) return '';
    return wavePicture({original: outline(original), shaped: heard && heard !== original ? outline(heard) : null, strokeSeconds: strokeSeconds(r)});
  }
  function paintShape() {
    const panel = host?.querySelector('[data-beat-shape]'), index = Number(panel?.dataset.ring), r = value.rings[index];
    if (!panel || !r) return;
    const wave = panel.querySelector('[data-beat-wave]'), status = panel.querySelector('[data-beat-shape-status]'), reset = panel.querySelector('[data-beat=shape-reset]');
    if (wave) wave.innerHTML = waveMarkup(index);
    if (status) status.textContent = shapeStatus;
    if (reset) reset.disabled = isNeutral(r.shape);
    for (const [field, control] of Object.entries(SHAPE_CONTROLS)) {
      const output = panel.querySelector(`[data-beat-shape-value=${field}]`), slider = panel.querySelector(`[data-shape-field=${field}]`), text = control.text(r.shape?.[field] ?? control.neutral);
      if (output) output.textContent = text;
      slider?.setAttribute('aria-valuetext', text);
    }
  }
  function shapeMarkup(i) {
    const r = value.rings[i], kind = ringKind(r);
    const head = `<h3 class="beat-heading beat-settings-title" id="beat-shape-title"><i class="beat-swatch" aria-hidden="true"></i><span>Shape · Part ${i + 1}</span><span class="beat-settings-kind">${icon(kind.glyph)}${escape(soundName(r))}</span>
      <button type="button" class="icon-only beat-compare-close" data-beat="shape-close" aria-label="Close" title="Close (Esc)">${icon('close')}</button></h3>`;
    const panel = body => `<section class="beat-compare beat-shape ${tone(r)}" data-beat-shape data-ring="${i}" aria-labelledby="beat-shape-title">${head}${body}</section>`;
    if (!shapeable(i)) {
      const placed = origins.get(r.id), track = placed ? placed.track : chosenTrack(r, i);
      if (track) return panel(`<p class="beat-part-text" data-beat-shape-none>Plays Track ${escape(trackName(track))}</p>`);
      const taken = new Set(value.rings.map(entry => choices.get(entry.id)).filter(Boolean)), offer = suggestSound(r.key, library, taken);
      return panel(`<p class="beat-part-text" data-beat-shape-none>${soundItem(choices.get(r.id)) ? 'Audition only' : 'Click'} · no shape</p>
        <div class="beat-compare-actions">${offer ? `<button type="button" class="primary" data-beat="use-sound" data-ring="${i}" data-value="${escape(offer.id)}">${icon(offer.kind.glyph)}<span class="label-text">Use ${escape(offer.name)}</span></button>` : ''}
        <button type="button" data-beat="choose-sound" data-ring="${i}">${icon('list')}<span class="label-text">Choose a sound</span></button></div>`);
    }
    const rows = Object.entries(SHAPE_CONTROLS).map(([field, control]) => {
      const now = r.shape?.[field] ?? control.neutral, text = control.text(now);
      return `<label class="beat-shape-control" title="${escape(control.hint)}"><span>${control.label}</span>
        <output data-beat-shape-value="${field}">${escape(text)}</output>
        <input type="range" name="beat-shape-${field}" data-ring="${i}" data-shape-field="${field}" min="${control.min}" max="${control.max}" step="${control.step || 1}" value="${sliderOf(field, now)}" aria-label="${escape(`${control.label} of Part ${i + 1}`)}" aria-valuetext="${escape(text)}">
        </label>`;
    }).join('');
    return panel(`<div class="beat-wave-frame" data-beat-wave>${waveMarkup(i)}</div><div class="beat-shape-controls">${rows}</div>
      <p class="beat-shape-status" role="status" data-beat-shape-status>${escape(shapeStatus)}</p>
      <div class="beat-compare-actions"><button type="button" data-beat="shape-listen" data-ring="${i}">${icon('preview')}<span class="label-text">Listen</span></button>
        <button type="button" data-beat="shape-reset" data-ring="${i}" ${isNeutral(r.shape) ? 'disabled' : ''} title="Back to the sound as it is in the library">${icon('undo')}<span class="label-text">Original</span></button></div>`);
  }

  // ---- Comparing sounds and strokes (issue 179) ---------------------------------------------------------------
  // The drawer pairs every percussion sound with the four strokes. While the loop plays, a choice is heard on the
  // running loop in the compared Part only: the strokes not yet started are rescheduled, so nothing restarts or sounds
  // twice. While it is stopped, a choice plays that stroke alone. Apply gives the Part the sound; Cancel, Esc or Close
  // leave it as it was. The drawing stroke is the circle's own and never changes here.
  const compareIndex = () => compare ? value.rings.findIndex(r => r.id === compare.ring) : -1;
  const stepSeconds = r => timing().cycle.seconds / r.steps;
  const soundLabel = id => id ? soundItem(id)?.name || sounds.get(id)?.name || id : 'Click';
  function openCompare(index, opener = '') {
    if (!value.rings[index]) return;
    cancelPatterns('');
    shaping = false;
    if (compare && compare.ring !== value.rings[index].id) cancelCompare('');
    if (cursor.ring !== index) cursor = {ring: index, step: Math.min(cursor.step, value.rings[index].steps - 1)};
    if (!compare) {
      const current = choices.get(value.rings[index].id) || '';
      compare = {ring: value.rings[index].id, original: current, heard: current, sound: current, stroke: null, opener, token: 0, status: '', silence: false};
    }
    message = `Comparing sounds on Part ${index + 1}: ${playing() ? 'each choice plays on the running loop' : 'each choice plays once'}; Apply keeps one.`;
    paint();
    const drawer = host.querySelector('[data-beat-compare]'), panel = drawer?.closest('.beat-panel');
    if (panel) panel.scrollTop = Math.max(0, drawer.offsetTop - panel.offsetTop - 4);
    focusCell(compare.sound, compare.stroke || 'hit');
  }
  async function audition(soundId, chosenStroke) {
    const index = compareIndex();
    if (index < 0 || !STROKES.includes(chosenStroke)) return;
    const token = ++compare.token, name = soundLabel(soundId);
    compare.sound = soundId;
    compare.pending = chosenStroke;
    if (soundId && !sounds.get(soundId)?.buffer) {
      compare.status = `Preparing ${name}…`;
      const waiting = prepare(soundId);
      paint();
      const entry = await waiting;
      if (!compare || compare.token !== token) return;
      if (!entry.buffer) {
        compare.sound = compare.heard;
        compare.status = `${name} could not be prepared (${entry.error}); Part ${index + 1} keeps playing ${soundLabel(compare.heard)}.`;
        paint();
        return;
      }
    }
    compare.heard = soundId;
    compare.stroke = chosenStroke;
    compare.pending = null;
    const r = value.rings[index], fit = fitOf(soundId, chosenStroke, r);
    const strokeName = STROKE_LABELS[chosenStroke];
    if (playing()) {
      stopDemo();
      edited();
      compare.status = chosenStroke === 'rest' ? `Rest: Part ${index + 1} is silent in the running loop; the other Parts play on.`
        : `${name} as ${strokeName} on Part ${index + 1} in the running loop${chosenStroke === 'hold' ? ': each stroke lasts until the next is due' : ''}.${fit.state === 'same' ? ' ' + fit.note : ''}`;
    } else {
      playDemo(soundId, chosenStroke, r, index);
      compare.status = chosenStroke === 'rest' ? `Rest: ${stepSeconds(r).toFixed(2)} s of silence, one step of Part ${index + 1}.`
        : chosenStroke === 'hold' ? `${name} as Hold: the stroke alone for one step, a rest, then held through the next step.${fit.state === 'same' ? ' ' + fit.note : ''}`
          : `${name} as ${strokeName}.`;
    }
    releaseUnused();
    paint();
  }
  function playDemo(soundId, chosenStroke, r, index) {
    stopDemo();
    const ctx = pageContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const {strokes, seconds} = strokeDemo(chosenStroke, stepSeconds(r)), output = ctx.createGain();
    output.connect(ctx.destination);
    const when = ctx.currentTime + 0.03, buffer = soundBuffer(index, soundId);
    const voices = strokes.map(s => strokeVoice(ctx, output, {ring: index, velocity: s.velocity, gateSeconds: s.gate}, when + s.at, buffer));
    const ends = when + seconds + BEAT_LIMITS.release;
    demo = {output, voices, stroke: chosenStroke, sound: soundId, ring: index, when, ends, strokes: strokes.length,
      timer: setTimeout(() => { if (demo?.when === when) { stopDemo(); if (compare) { compare.silence = false; paintCompareState(); } } }, Math.ceil((ends - ctx.currentTime) * 1000) + 40)};
    if (compare) compare.silence = chosenStroke === 'rest';
  }
  function stopDemo() {
    if (!demo) return;
    const ctx = pageContext(), now = ctx.currentTime, output = demo.output;
    clearTimeout(demo.timer);
    for (const voice of demo.voices) voice?.stop(now);
    setTimeout(() => output.disconnect(), 60);
    demo = null;
  }
  function fitOf(soundId, chosenStroke, r) {
    const entry = soundId ? sounds.get(soundId) : null;
    return strokeFit(chosenStroke, {name: soundLabel(soundId), seconds: soundId ? entry?.buffer?.duration ?? null : CLICK_SECONDS, step: stepSeconds(r)});
  }
  function applyCompare() {
    const index = compareIndex();
    if (index < 0) return;
    const {ring: ringId, sound, original} = compare;
    endCompare();
    if (sound === original) { message = `Part ${index + 1} keeps ${soundLabel(sound)}.`; edited(); paint(); }
    else void useSound(ringId, sound);
    focusOpener(index);
  }
  function cancelCompare(text) {
    const index = compareIndex();
    if (index < 0) { endCompare(); return; }
    const {original} = compare;
    endCompare();
    edited();
    if (text !== '') message = text ?? `Cancelled: Part ${index + 1} keeps ${soundLabel(original)}.`;
  }
  function endCompare() {
    stopDemo();
    compare = null;
    releaseUnused();
  }
  function focusCell(soundId, chosenStroke) {
    const cell = host?.querySelector(`[data-beat=audition][data-value="${CSS.escape(soundId)}"][data-stroke="${chosenStroke}"]`) || host?.querySelector('[data-beat=audition]:not([disabled])');
    if (!cell) return;
    host.querySelectorAll('[data-beat=audition][tabindex="0"]').forEach(node => node.setAttribute('tabindex', '-1'));
    cell.setAttribute('tabindex', '0');
    cell.focus({preventScroll: true});
    const grid = cell.closest('.beat-compare-grid'), head = grid.querySelector('.beat-compare-head > span')?.offsetHeight || 0;
    const top = cell.offsetTop - grid.offsetTop, bottom = top + cell.offsetHeight;
    if (top - head < grid.scrollTop) grid.scrollTop = top - head; else if (bottom > grid.scrollTop + grid.clientHeight) grid.scrollTop = bottom - grid.clientHeight;
  }
  function focusOpener(index) {
    (host?.querySelector(`[data-beat=compare][data-ring="${index}"]:not(.beat-compare-hit)`) || host?.querySelector('[data-beat=compare]'))?.focus({preventScroll: true});
  }

  // ---- Part patterns ---------------------------------------------------------------------------------------------
  // Patterns beside the selected Part's steps list the starting patterns for the meter at the loop's start; one that
  // does not fit stays listed with its reason. Choosing one plays it at once on the running loop (starting the loop if it
  // is stopped) with the other Parts at the song's tempo, on the song when With the song is on. Apply replaces only that
  // Part's steps; Cancel, Close, Esc or selecting another Part leave it as it was.
  const trialIndex = () => trial ? value.rings.findIndex(r => r.id === trial.ring) : -1;
  const patternLabel = id => RING_PATTERNS[id]?.label || id;
  function openPatterns(index) {
    if (!value.rings[index]) return;
    cancelCompare('');
    shaping = false;
    if (trial && trial.ring !== value.rings[index].id) cancelPatterns('');
    if (cursor.ring !== index) cursor = {ring: index, step: 0};
    trial ??= {ring: value.rings[index].id, pattern: null, started: false, status: ''};
    message = `Patterns for Part ${index + 1}: choose one to hear it with the other Parts; Apply keeps it.`;
    paint();
    (host.querySelector('[data-beat=pattern][aria-pressed=true]') || host.querySelector('[data-beat=pattern]'))?.focus({preventScroll: true});
  }
  async function tryPattern(id) {
    const index = trialIndex(), r = value.rings[index];
    if (!r || !RING_PATTERNS[id]) return;
    const made = ringPattern(id, r, cycle());
    if (made.refused) { trial.status = made.refused; paint(); return; }
    trial.pattern = id;
    const c = cycle(), alone = soundingRings(heardValue()).length === 0;
    if (playing()) edited();
    else if (!alone) { trial.started = true; await play(); }
    if (!trial) return;
    trial.status = alone ? `${patternLabel(id)} is silent, and so is every other Part: nothing to play.`
      : `${patternLabel(id)} on Part ${index + 1}: ${made.ring.steps} steps, with the other Parts at ♩ ${Math.round(c.tempo * 100) / 100}${layered ? ' over the song' : ''}.`;
    paint();
  }
  function applyPattern() {
    const index = trialIndex(), tried = candidate();
    if (index < 0 || !tried) return;
    const before = value.rings[index], label = patternLabel(trial.pattern);
    trial = null;
    setRing(index, tried);
    patternUndo = {ring: tried.id, before, after: tried, label};
    cursor = {ring: index, step: 0};
    changed(`Part ${index + 1} now plays ${label} (${tried.steps} steps); Undo takes it back.`);
    host?.querySelector(`[data-beat=patterns][data-ring="${index}"]`)?.focus({preventScroll: true});
  }
  // keepPlaying: the trial ends because another Part was selected, which never stops the loop.
  function cancelPatterns(text, {keepPlaying = false} = {}) {
    const index = trialIndex();
    if (!trial) return;
    const {started} = trial;
    trial = null;
    if (started && playing() && !keepPlaying) stop(); else edited();
    if (text !== '') message = text ?? `Cancelled: Part ${index + 1} keeps its steps.`;
  }
  function closePatterns() {
    const index = trialIndex();
    cancelPatterns();
    paint();
    host?.querySelector(`[data-beat=patterns][data-ring="${index}"]`)?.focus({preventScroll: true});
  }
  const undoable = index => Boolean(patternUndo && value.rings[index] === patternUndo.after);
  function undoPattern(index) {
    if (!undoable(index)) return;
    const {before, label} = patternUndo;
    patternUndo = null;
    setRing(index, before);
    cursor = {ring: index, step: 0};
    changed(`Undone: Part ${index + 1} has its steps from before ${label} again.`);
  }
  function onPatternsKey(event) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePatterns(); return; }
    const item = event.target.closest?.('[data-beat=pattern]');
    if (!item || event.ctrlKey || event.metaKey || event.altKey) return;
    const items = [...host.querySelectorAll('[data-beat-patterns] [data-beat=pattern]')], at = items.indexOf(item);
    const next = {ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    items[Math.max(0, Math.min(items.length - 1, next))]?.focus({preventScroll: true});
  }

  // ---- Playback ---------------------------------------------------------------------------------------------
  function ensurePlayer() {
    if (player && !player.closed) return player;
    player = createBeatPlayer({context: pageContext, timing, sounds: ringSound, map, skip: skips, onState: state => {
      if (state === 'closed') { player = null; stopFrames(); paintTransport(); return; }
      if (state === 'playing') startFrames(); else stopFrames();
      paintTransport();
    }});
    transport.loadDeck(player.deck, {kind: 'Audition', name: 'Beat Maker loop', identity: `${value.bars} bar${value.bars === 1 ? '' : 's'}`});
    return player;
  }
  async function play() {
    if (!detail) return;
    stopDemo();
    if (live?.live(detail) && (live.playing() || withSong)) { playOverSong(); return; }
    if (withSong) message = `The loop plays alone: ${live?.reason(detail) || 'the song cannot play live'}.`;
    else if (!soundingRings(heardValue()).length) message = 'Every Part is silent: the loop turns without sound. Turn Record on and play along on the Input, or draw strokes.';
    ensurePlayer().play();
    transport.refresh();
    if (compare) paint(); else paintTransport();
  }
  function stop() {
    if (layered) leaveSong(); else player?.stop();
    transport.refresh();
    if (compare) paint(); else paintFrame();
  }
  const playing = () => Boolean(layered) || Boolean(player?.playing());
  // A change of the rhythm, its length or its origin: the strokes not yet started follow it at once.
  function edited() {
    player?.edited();
    if (layered) { live.hide(hiddenClips()); live.relayer(); }
  }

  // ---- The live song under the loop ---------------------------------------------------------------------------
  // The loop is a layer of the song from its origin on: scheduled with the song's Events in the same windows of one
  // clock, so it stays on the song's bars through the song's loop, seeks and edits. While a placed rhythm is open, its
  // Clips from the origin on are hidden in the song, so the rhythm is heard once, as edited here.
  const layer = {
    id: 'beat-maker',
    due(from, until) {
      if (!detail) return [];
      return scheduleWindow(timing(), map().seconds(origin()), from, until).filter(event => !skips(event))
        .map(event => ({...event, id: `${event.pass}.${event.ring}.${event.step ?? Math.round(event.seconds * 1e6)}`}));
    },
    sound: (ctx, destination, event, when) => strokeVoice(ctx, destination, event, when, ringSound(event.ring)),
    ended() {
      if (!layered) return;
      layered = null;
      live.hide([]);
      message = 'The song stopped, and the loop with it.';
      stopFrames();
      paint();
    },
  };
  function hiddenClips() {
    if (!editing || !detail) return [];
    const patterns = new Set([...origins.values()].map(o => o.pattern));
    return (detail.project.clips || []).filter(clip => patterns.has(clip.pattern) && clip.start >= editing.start - 1e-9).map(clip => clip.id);
  }
  function playOverSong() {
    if (player?.playing()) player.stop();
    const started = !live.playing();
    layered = {started};
    live.hide(hiddenClips());
    live.addLayer(layer);
    if (started) live.start(map().seconds(origin()));
    message = started ? `The loop plays over the song from ${where(origin())}.` : `The loop joins the song from ${where(origin())}, on its bars.`;
    startFrames();
    paint();
  }
  function leaveSong() {
    const was = layered;
    layered = null;
    live.removeLayer(layer.id);
    live.hide([]);
    if (was?.started) live.pause();
    message = was?.started ? 'Stopped: the loop and the song it started.' : 'The loop left the song; the song plays on.';
    stopFrames();
    paint();
  }
  function phase() {
    if (layered) return phaseAt(timing(), map().seconds(origin()), live.time(), map());
    return player ? player.phase() : phaseAt({cycle: {seconds: 0}}, 0, 0);
  }

  function startFrames() { cancelAnimationFrame(frame); frame = requestAnimationFrame(step); }
  function stopFrames() { cancelAnimationFrame(frame); frame = 0; paintFrame(); }
  function step() {
    frame = 0;
    if (!playing() || !host?.isConnected) return;
    paintFrame();
    frame = requestAnimationFrame(step);
  }
  // Per frame only the playhead's angle changes; the sounding steps and the count change when a step does.
  function paintFrame() {
    const svg = host?.querySelector('[data-beat-circle]');
    if (!svg || !detail) return;
    const fraction = playing() || player ? phase().fraction : 0;
    painted = paintCircleFrame(svg, {cycle: cycle(), steps: shownRings().map(r => r.steps), lit: shownRings().map(r => litStep(r, fraction)), fraction, playing: playing(),
      focusSteps: (shownRings()[cursor.ring] || value.rings[0])?.steps}, painted);
  }

  // ---- Input: the LYNXtone plays and records the Parts --------------------------------------------------------
  function inputLabels(keys) {
    for (const [id, action] of keys) {
      const r = value.rings[action.part];
      keys.set(id, {...action, label: String(action.part + 1), detail: action.stroke === 'hit' ? 'Hit' : 'Acc',
        name: `Part ${action.part + 1}, ${soundName(r)}: ${STROKE_LABELS[action.stroke]}`, tone: tone(r)});
    }
    return keys;
  }
  function inputControls() {
    const loop = playing();
    return `<button type="button" data-input="loop" aria-pressed="${loop}">${icon(loop ? 'stop' : 'play')}<span class="label-text">${loop ? 'Stop loop' : 'Play loop'}</span></button>
      <button type="button" class="tool-input-record" data-input="record" aria-pressed="${recording}" title="While the loop plays, each hit lands on the nearest step of its Part">${icon('record')}<span class="label-text">Record</span></button>`;
  }
  function inputStatus() {
    if (!recording) return '';
    return playing() ? 'Recording: each hit lands on the nearest step of its Part.' : 'Record is armed: play the loop and play along.';
  }
  function inputControl(name) {
    if (name === 'loop') { if (playing()) stop(); else void play(); }
    if (name === 'record') {
      recording = !recording;
      if (!recording) skipped.clear();
      message = recording ? 'Record is on: hits on the keys write the nearest step while the loop plays; Undo takes each back.' : 'Record is off: the keys only play.';
      paint();
    }
    input.repaint();
    input.paintStatus();
  }
  function heardDelay(ctx) {
    const stamp = ctx.getOutputTimestamp?.();
    if (stamp?.performanceTime > 0) return stamp.contextTime - stamp.performanceTime / 1000 - ctx.currentTime;
    return -((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) - performance.now() / 1000;
  }
  function heardPhase(ctx, at) {
    const offset = heardDelay(ctx) + at / 1000;
    if (layered) return phaseAt(timing(), map().seconds(origin()), live.time() + offset, map());
    return player?.playing() ? player.phaseAtTime(ctx.currentTime + offset) : null;
  }
  function playPart(action, at) {
    const index = action.part, r = value.rings[index];
    if (!r || !detail) return;
    const ctx = pageContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const destination = player?.playing() ? player.output : ctx.destination;
    const voice = strokeVoice(ctx, destination, {ring: index, velocity: VELOCITY[action.stroke], gateSeconds: 4}, ctx.currentTime, ringSound(index));
    played.add(voice);
    struck.push({part: index, stroke: action.stroke, sound: heardSound(r.id) || ''});
    if (struck.length > 64) struck.shift();
    voice.source.addEventListener('ended', () => played.delete(voice));
    if (recording) recordHit(index, action.stroke, heardPhase(ctx, at));
  }
  function recordHit(index, chosen, phaseNow) {
    if (!phaseNow) return;
    const current = value.rings[index];
    if (onTrial(index)) { trialRefusal(index); return; }
    const {step, wraps, ahead} = heardStep(current.steps, phaseNow.fraction), pass = phaseNow.pass + (wraps ? 1 : 0);
    for (const key of skipped) if (Number(key.split('.')[0]) < phaseNow.pass - 1) skipped.delete(key);
    if (ahead) skipped.add(skipKey(pass, current.id, step));
    const cell = current.cells[step];
    if (cell === chosen || (chosen === 'hit' && cell === 'accent')) { if (ahead) edited(); return; }
    const {ring: next, refused} = setCell(current, step, chosen);
    if (refused || next === current) return;
    cursor = {ring: index, step};
    commitStep(index, current, next, `Recorded Part ${index + 1}, step ${step + 1}: ${CELL_TEXT[next.cells[step]]}.`);
  }
  function paintInput() {
    const shape = value.rings.map(r => `${r.id}:${r.colour}:${soundName(r)}`).join('|') + `|${playing()}|${recording}`;
    if (shape !== inputShape) { inputShape = shape; input.repaint(); } else input.paintStatus();
  }

  // ---- Editing ----------------------------------------------------------------------------------------------
  function changed(text = '') {
    fresh = false;
    if (text) message = text;
    edited();
    paint();
  }
  function setRing(index, next) { value = {...value, rings: value.rings.map((r, i) => i === index ? next : r)}; }
  function applyStroke(ringIndex, stepIndex, chosen = stroke) {
    const current = value.rings[ringIndex];
    if (!current) return;
    if (trialIndex() === ringIndex && trial.pattern) { message = `Part ${ringIndex + 1} is playing ${patternLabel(trial.pattern)} on trial: Apply or cancel it to draw on it.`; paint(); return; }
    const {ring: next, refused} = strike(current, stepIndex, chosen);
    cursor = {ring: ringIndex, step: stepIndex};
    if (refused) { message = refused; paint(); return; }
    commitStep(ringIndex, current, next, `Part ${ringIndex + 1}, step ${stepIndex + 1}: ${CELL_TEXT[next.cells[stepIndex]]}.`);
  }
  const onTrial = index => trialIndex() === index && trial.pattern;
  function trialRefusal(index) {
    message = `Part ${index + 1} is playing ${patternLabel(trial.pattern)} on trial: Apply or cancel it to draw on it.`;
    paint();
  }
  // Every step edit is one entry of the step history: the steps it changed on one Part, so Undo writes back those
  // steps only and leaves every other step and Part as it is now.
  function commitStep(index, before, after, text) {
    const changes = cellChanges(before, after), free = [null, isFree(before), isFree(after)];
    setRing(index, after);
    if (changes?.length || free[1] !== free[2]) {
      stepEdits = [...stepEdits.slice(1 - STEP_HISTORY), {ring: after.id, steps: after.steps, changes, free, text}];
      redone = [];
    }
    changed(text);
  }
  function replayStep(from, to, side, verb) {
    const entry = from.at(-1);
    if (!entry) return;
    const index = value.rings.findIndex(r => r.id === entry.ring);
    const expected = side === 1 ? 2 : 1;
    if (index < 0 || value.rings[index].steps !== entry.steps || isFree(value.rings[index]) !== entry.free[expected] || !showsChanges(value.rings[index], entry.changes, expected)) {
      from.pop();
      message = `Nothing to ${verb === 'Undone' ? 'undo' : 'redo'}: those steps of the Part have changed since.`;
      paint();
      return;
    }
    if (onTrial(index)) { trialRefusal(index); return; }
    from.pop();
    to.push(entry);
    setRing(index, revertCells(value.rings[index], entry.changes, side, entry.free[side]));
    cursor = {ring: index, step: entry.changes[0]?.[0] ?? Math.min(cursor.step, entry.steps - 1)};
    changed(`${verb}: ${entry.text}`);
  }
  const undoStep = () => replayStep(stepEdits, redone, 1, 'Undone');
  const redoStep = () => replayStep(redone, stepEdits, 2, 'Redone');
  function editStep(index, step, cell) {
    const current = value.rings[index];
    if (!current) return;
    if (onTrial(index)) { trialRefusal(index); return; }
    const {ring: next, refused} = setCell(current, step, cell);
    if (refused) { message = refused; paint(); return; }
    if (next === current) { paint(); return; }
    commitStep(index, current, next, `Part ${index + 1}, step ${step + 1}: ${CELL_TEXT[next.cells[step]]}.`);
  }
  function lengthen(index, step, by) {
    const current = value.rings[index];
    if (!current) return;
    if (onTrial(index)) { trialRefusal(index); return; }
    const facts = stepFacts(current, step, cycle());
    if (facts.stroke < 0) return;
    const {ring: next, refused} = setLength(current, facts.stroke, facts.length + by);
    if (refused) { message = refused; paint(); return; }
    commitStep(index, current, next, `Part ${index + 1}, step ${facts.stroke + 1} lasts ${facts.length + by} step${facts.length + by === 1 ? '' : 's'}.`);
  }
  // Inspecting is selecting: the Part and the step, nothing written, the loop untouched.
  function inspect(index, step) {
    const r = value.rings[index];
    if (!r || step < 0 || step >= r.steps) return;
    if (compare && compare.ring !== r.id) cancelCompare('');
    if (trial && trial.ring !== r.id) cancelPatterns('', {keepPlaying: true});
    cursor = {ring: index, step};
    shaping = false;
    inspected = {ring: r.id, step};
    message = `Part ${index + 1}, step ${step + 1} is selected.`;
    paint();
  }
  function inspectedStep() {
    if (!inspected) return null;
    const index = value.rings.findIndex(r => r.id === inspected.ring);
    return index === cursor.ring && inspected.step < value.rings[index].steps ? {index, step: inspected.step} : null;
  }
  function clickStep(index, step) {
    const cell = value.rings[index]?.cells[step], looked = inspectedStep();
    if (onTrial(index)) { trialRefusal(index); return; }
    const alreadySelected = looked?.index === index && looked.step === step;
    inspect(index, step);
    if (cell === 'rest') editStep(index, step, stroke === 'accent' ? 'accent' : 'hit');
    else if (alreadySelected && cell !== 'hold') editStep(index, step, 'rest');
  }
  function setTool(next) {
    if (gesture) cancelGesture();
    tool = next === 'draw' ? 'draw' : 'select';
    message = tool === 'draw' ? `Draw: a click or a drag along a Part adds ${STROKE_LABELS[stroke]}, or erases where the first step already has it.` : 'Select: a click on an empty step strikes it, on a stroke selects it, and on the selected stroke removes it.';
    paint();
  }
  function auditionStep(index, step) {
    const r = value.rings[index];
    if (!r || !detail) return;
    const facts = stepFacts(r, step, cycle());
    if (facts.stroke < 0) { message = `Part ${index + 1}, step ${step + 1} is a rest: silent.`; paint(); return; }
    stopDemo();
    const ctx = pageContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const output = ctx.createGain(), seconds = stepSeconds(r) * facts.length, when = ctx.currentTime + 0.03, ends = when + seconds + BEAT_LIMITS.release;
    output.connect(ctx.destination);
    const voices = [strokeVoice(ctx, output, {ring: index, velocity: facts.velocity, gateSeconds: seconds}, when, ringSound(index))];
    demo = {output, voices, stroke: r.cells[facts.stroke], sound: heardSound(r.id) || '', ring: index, when, ends, strokes: 1,
      timer: setTimeout(() => { if (demo?.when === when) stopDemo(); }, Math.ceil((ends - ctx.currentTime) * 1000) + 40)};
    message = `Part ${index + 1}, step ${facts.stroke + 1}: ${CELL_TEXT[r.cells[facts.stroke]]} at velocity ${facts.velocity}, ${facts.length} step${facts.length === 1 ? '' : 's'} long.`;
    paint();
  }

  // ---- Draw: a click or a drag along one Part ------------------------------------------------------------------
  // The first step decides whether the drag adds the drawing stroke or erases; the pointer's angle picks the step on
  // that Part only, so the Parts beside it are never touched, and every step passed between two pointer events is
  // drawn too. Releasing commits the drag as one step edit; Esc or a cancelled pointer restores the Part.
  function stepUnder(event) {
    const at = circlePoint(host?.querySelector('[data-beat-circle]'), event), index = value.rings.findIndex(r => r.id === gesture.ring), r = value.rings[index];
    return at && r ? stepAtPoint(at, {index, count: value.rings.length, steps: r.steps}) : -1;
  }
  function drawAt(step) {
    const index = value.rings.findIndex(r => r.id === gesture.ring), r = value.rings[index];
    if (!r || gesture.visited.has(step)) return;
    gesture.visited.add(step);
    const {ring: next, refused} = setCell(r, step, drawCell(gesture.action, gesture.cell));
    if (refused) { gesture.refused++; gesture.reason = refused; return; }
    if (next === r) return;
    setRing(index, next);
    cursor = {ring: index, step};
    fresh = false;
    edited();
    paint();
  }
  function between(from, to, steps) {
    const forward = (to - from + steps) % steps, backward = (from - to + steps) % steps, out = [];
    if (forward <= backward) for (let k = 1; k <= forward; k++) out.push((from + k) % steps);
    else for (let k = 1; k <= backward; k++) out.push((from - k + steps) % steps);
    return out;
  }
  // ---- Select: a struck step dragged along its Part -------------------------------------------------------------
  // In Select a struck step can be picked up and put down on any step of its own Part: the stroke takes its holds
  // with it and a stroke already there swaps places with it. The circle follows the pointer, the loop hears each
  // position at once, and releasing commits one step edit; Esc or a cancelled pointer puts it back. A press that never
  // leaves its step is a click and selects it.
  function startMove(event, node, r) {
    const step = Number(node.dataset.step);
    if (!['hit', 'accent'].includes(r.cells[step])) return;
    if (isFree(r)) {
      gesture = {kind: 'slide', ring: r.id, before: r, from: step, at: step, pointer: event.pointerId, captured: false,
        pressed: {x: event.clientX, y: event.clientY}, grab: fractionAtPoint(circlePoint(host.querySelector('[data-beat-circle]'), event)) * r.steps};
      node.focus({preventScroll: true});
      return;
    }
    gesture = {kind: 'move', ring: r.id, before: r, from: step, at: step, pointer: event.pointerId, captured: false};
    node.focus({preventScroll: true});
  }
  function moveTo(step) {
    const index = value.rings.findIndex(r => r.id === gesture.ring);
    if (index < 0 || step === gesture.at) return;
    const {ring: next, refused} = moveStroke(gesture.before, gesture.from, step);
    if (refused) return;
    gesture.at = step;
    setRing(index, next);
    cursor = {ring: index, step};
    inspected = {ring: next.id, step};
    fresh = false;
    edited();
    message = step === gesture.from ? `Part ${index + 1}, step ${step + 1}: back where it was.` : `Moving Part ${index + 1}, step ${gesture.from + 1} to step ${step + 1}: release to place it, Esc to put it back.`;
    paint();
  }
  // On a free Part the stroke follows the pointer's angle instead, to any place on its ring, and no other stroke moves.
  // Only the circle is redrawn while it slides; the panels follow on release.
  function slideTo(event) {
    const index = value.rings.findIndex(r => r.id === gesture.ring), svg = host.querySelector('[data-beat-circle]'), at = circlePoint(svg, event);
    if (index < 0 || !at || Math.hypot(at.x, at.y) < RADIUS.centre / 2) return;
    if (!gesture.captured) {
      if (Math.hypot(event.clientX - gesture.pressed.x, event.clientY - gesture.pressed.y) < CLICK_TRAVEL) return;
      gesture.captured = true;
      host.setPointerCapture?.(event.pointerId);
    }
    const {before, from, grab} = gesture, turned = turnBetween(grab, fractionAtPoint(at) * before.steps, before.steps);
    const slid = slideStroke(before, from, placeOf(before, from) + turned);
    if (slid.refused) return;
    gesture.at = slid.at;
    setRing(index, slid.ring);
    cursor = {ring: index, step: slid.at};
    inspected = {ring: slid.ring.id, step: slid.at};
    fresh = false;
    edited();
    svg.outerHTML = rhythmCircle();
    painted = null;
    paintFrame();
    host.querySelector(`.beat-step[data-ring="${index}"][data-step="${slid.at}"]`)?.focus({preventScroll: true});
  }
  const slidText = (index, r, step) => `Part ${index + 1}, step ${step + 1}: ${offsetText(r, step) || 'exactly on the step'}.`;
  function slide(index, step, place) {
    const r = value.rings[index], slid = slideStroke(r, step, place);
    if (slid.refused) { message = slid.refused; paint(); return; }
    inspected = {ring: r.id, step: slid.at};
    cursor = {ring: index, step: slid.at};
    commitStep(index, r, slid.ring, slidText(index, slid.ring, slid.at));
  }
  function setPlacement(index, free) {
    const r = value.rings[index];
    if (!r || isFree(r) === free) return;
    if (onTrial(index)) { trialRefusal(index); return; }
    commitStep(index, r, setFree(r, free), free ? `Part ${index + 1} is free: drag its strokes anywhere on the ring.` : `Part ${index + 1} snaps: every stroke is exactly on its step.`);
  }
  function nudge(index, step, by) {
    const r = value.rings[index];
    if (!r || onTrial(index)) { if (r) trialRefusal(index); return; }
    if (isFree(r)) { slide(index, step, placeOf(r, step) + by * FREE_LIMITS.nudge); return; }
    const to = (step + by + r.steps) % r.steps, {ring: next, refused} = moveStroke(r, step, to);
    if (refused) { message = refused; paint(); return; }
    inspected = {ring: r.id, step: to};
    cursor = {ring: index, step: to};
    commitStep(index, r, next, `Part ${index + 1}: step ${step + 1} moved to step ${to + 1}.`);
  }
  function onPointerDown(event) {
    const node = event.target.closest?.('.beat-step');
    if (!node || !host.contains(node) || event.button !== 0 || gesture) return;
    const index = Number(node.dataset.ring), step = Number(node.dataset.step), r = value.rings[index];
    if (!r) return;
    if (tool !== 'draw') { if (!onTrial(index)) startMove(event, node, r); return; }
    event.preventDefault();
    if (onTrial(index)) { trialRefusal(index); return; }
    const cell = event.shiftKey ? 'hold' : event.altKey ? 'accent' : stroke;
    gesture = {ring: r.id, before: r, cell, action: drawAction(r.cells[step], cell), visited: new Set(), last: step, pointer: event.pointerId, refused: 0};
    host.setPointerCapture?.(event.pointerId);
    if (inspected?.ring !== r.id) inspected = null;
    if (cursor.ring !== index) { if (compare && compare.ring !== r.id) cancelCompare(''); if (trial && trial.ring !== r.id) cancelPatterns('', {keepPlaying: true}); }
    cursor = {ring: index, step};
    drawAt(step);
    if (value.rings[index] === r) paint();
    host.querySelector(`.beat-step[data-ring="${index}"][data-step="${step}"]`)?.focus({preventScroll: true});
  }
  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (gesture.kind === 'slide') { slideTo(event); return; }
    if (gesture.kind === 'move') {
      const step = stepUnder(event);
      if (step < 0 || step === gesture.at) return;
      // Captured only once the stroke leaves its step: a captured press would send its click to the host, not the step.
      if (!gesture.captured) { gesture.captured = true; host.setPointerCapture?.(event.pointerId); }
      moveTo(step);
      return;
    }
    const r = value.rings.find(entry => entry.id === gesture.ring);
    for (const sample of event.getCoalescedEvents?.() || [event]) {
      const step = stepUnder(sample);
      if (step < 0 || step === gesture.last) continue;
      for (const passed of between(gesture.last, step, r.steps)) drawAt(passed);
      gesture.last = step;
    }
  }
  const leftItsPlace = done => done.kind === 'slide' ? done.captured : done.at !== done.from;
  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const done = gesture, index = value.rings.findIndex(r => r.id === done.ring);
    gesture = null;
    if (index < 0) return;
    if (done.kind === 'move' || done.kind === 'slide') {
      if (!leftItsPlace(done)) return;
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
      commitStep(index, done.before, value.rings[index], done.kind === 'slide' ? slidText(index, value.rings[index], done.at) : `Part ${index + 1}: step ${done.from + 1} moved to step ${done.at + 1}.`);
      host.querySelector(`.beat-step[data-ring="${index}"][data-step="${done.at}"]`)?.focus({preventScroll: true});
      return;
    }
    const after = value.rings[index], count = cellChanges(done.before, after)?.length || 0;
    const verb = done.action === 'erase' ? 'erased' : `drawn as ${STROKE_LABELS[done.cell]}`;
    const refused = done.refused ? ` ${done.refused} step${done.refused === 1 ? '' : 's'} could not take Hold.` : '';
    if (!count) { message = done.refused === 1 ? done.reason : done.refused ? `Nothing drawn on Part ${index + 1}:${refused}` : message; paint(); host.querySelector(`.beat-step[data-ring="${index}"][data-step="${cursor.step}"]`)?.focus({preventScroll: true}); return; }
    commitStep(index, done.before, after, count === 1 ? `Part ${index + 1}, step ${cursor.step + 1}: ${CELL_TEXT[after.cells[cursor.step]]}.${refused}` : `Part ${index + 1}: ${count} steps ${verb}.${refused}`);
    host.querySelector(`.beat-step[data-ring="${index}"][data-step="${cursor.step}"]`)?.focus({preventScroll: true});
  }
  function onPointerCancel(event) { if (gesture && event.pointerId === gesture.pointer) cancelGesture(); }
  function cancelGesture() {
    const done = gesture, index = value.rings.findIndex(r => r.id === done?.ring);
    gesture = null;
    if (index < 0 || (done.kind && !leftItsPlace(done))) return;
    const changedSteps = value.rings[index] !== done.before;
    setRing(index, done.before);
    if (changedSteps) edited();
    if (done.kind) inspected = {ring: done.ring, step: done.from};
    message = done.kind ? `Move cancelled: Part ${index + 1}, step ${done.from + 1} is back.` : `Drawing cancelled: Part ${index + 1} is as it was.`;
    paint();
  }
  // A new Part is selected at once, so the settings that follow are its own.
  function addRing() {
    if (value.rings.length >= BEAT_LIMITS.rings) return;
    cancelCompare(''); cancelPatterns('');
    deleted = null;
    value = {...value, rings: [...value.rings, ring({id: freeRingId(value.rings), steps: 4, hits: [0], key: TRIGGER_KEYS[value.rings.length % TRIGGER_KEYS.length], colour: freeColour(value.rings)})]};
    cursor = {ring: value.rings.length - 1, step: 0};
    changed(`Part ${value.rings.length} added outside the others with 4 steps and selected.`);
  }
  function duplicate(index) {
    const copied = duplicateRing(value, index);
    if (!copied) return;
    cancelCompare(''); cancelPatterns('');
    deleted = null;
    value = copied.value;
    const copy = value.rings[copied.index], sound = choices.get(value.rings[index].id);
    if (sound) choices.set(copy.id, sound);
    cursor = {ring: copied.index, step: 0};
    changed(`Part ${index + 1} duplicated as Part ${copied.index + 1}, outermost and now selected.`);
  }
  function removeRing(index) {
    if (value.rings.length <= 1) return;
    cancelCompare(''); cancelPatterns('');
    const [gone] = value.rings.splice(index, 1);
    value = {...value, rings: [...value.rings]};
    deleted = {index, ring: gone, choice: choices.get(gone.id), origin: origins.get(gone.id), track: trackChoice.get(gone.id)};
    choices.delete(gone.id);
    origins.delete(gone.id);
    trackChoice.delete(gone.id);
    releaseUnused();
    cursor = {ring: Math.max(0, Math.min(index - 1, value.rings.length - 1)), step: 0};
    changed(`Part ${index + 1} deleted; Part ${cursor.ring + 1} is selected. Restore brings it back.`);
  }
  function restoreRing() {
    if (!deleted || value.rings.length >= BEAT_LIMITS.rings) return;
    cancelCompare(''); cancelPatterns('');
    const {index, ring: back, choice, origin, track} = deleted, at = Math.min(index, value.rings.length);
    deleted = null;
    value = {...value, rings: [...value.rings.slice(0, at), back, ...value.rings.slice(at)]};
    if (choice !== undefined) choices.set(back.id, choice);
    if (origin) origins.set(back.id, origin);
    if (track !== undefined) trackChoice.set(back.id, track);
    cursor = {ring: at, step: 0};
    changed(`Part ${at + 1} restored and selected.`);
    void prepareShapes();
  }
  function select(index) {
    if (!value.rings[index]) return;
    if (compare && compare.ring !== value.rings[index].id) cancelCompare('');
    if (trial && trial.ring !== value.rings[index].id) cancelPatterns('', {keepPlaying: true});
    cursor = {ring: index, step: Math.min(cursor.step, value.rings[index].steps - 1)};
    inspected = null;
    message = `Part ${index + 1} is selected.`;
    paint();
  }
  function toggleDetails(index) {
    const r = value.rings[index];
    if (!r) return;
    details = details === r.id ? null : r.id;
    paint();
  }
  function clearPart(index) {
    const r = value.rings[index];
    if (!r || r.cells.every(cell => cell === 'rest')) return;
    if (onTrial(index)) { trialRefusal(index); return; }
    commitStep(index, r, withCells(r, r.cells.map(() => 'rest')), `Part ${index + 1} cleared: every step is a rest. Draw, or Record along on the Input; Undo brings the steps back.`);
  }
  function loadPreset(id) {
    const preset = PRESETS[id];
    if (!preset) return;
    cancelCompare(''); cancelPatterns('');
    const kept = value.rings.map(r => choices.get(r.id)), placed = value.rings.map(r => origins.get(r.id));
    const made = preset.make(cycle().countsPerBar), shapes = value.rings.map(r => r.shape);
    value = {...made, bars: value.bars, rings: made.rings.map((r, i) => ({...r, shape: shapes[i] ?? null}))};
    choices.clear();
    origins.clear();
    trackChoice.clear();
    value.rings.forEach((r, i) => { if (kept[i]) choices.set(r.id, kept[i]); if (placed[i]) origins.set(r.id, placed[i]); });
    releaseUnused();
    cursor = {ring: 0, step: 0};
    stepEdits = []; redone = []; inspected = null; deleted = null; details = null;
    changed(id === 'empty' ? 'Empty: one silent Part. Play the loop, turn Record on and play along on the Input, or Draw its steps.' : `${preset.label} loaded.`);
    fresh = false;
  }

  // ---- The arrangement ---------------------------------------------------------------------------------------
  // A new project or revision: a placed rhythm of another project is closed, a render of another revision released.
  function adopt(next) {
    if (detail && next.project.id !== detail.project.id) { cancelCompare(''); cancelPatterns(''); if (layered) leaveSong(); if (editing) stopEditing(''); target = ''; kitTarget = ''; trackChoice.clear(); }
    detail = next;
    if (fresh && !editing) {
      const opening = freshRhythm(cycleOf(map(), origin(), 1).countsPerBar);
      if (opening.rings[0].steps !== value.rings[0]?.steps || value.rings.length !== 1) { value = opening; cursor = {ring: 0, step: 0}; }
    }
  }
  // Sounds chosen before the tool was left are prepared again when it returns.
  async function prepareChosen() {
    for (const [ringId, soundId] of [...choices]) if (soundId && !sounds.get(soundId)?.buffer && sounds.get(soundId)?.state !== 'loading' && soundItem(soundId)) await useSound(ringId, soundId);
    await prepareShapes();
  }
  const ringSoundId = index => { const id = choices.get(value.rings[index]?.id); return soundItem(id)?.graph ? soundItem(id).resource : ''; };
  // The Track a Part is added to: the one chosen for it, the + menu's Track for the first sounding Part, or a new one.
  function chosenTrack(r, index) {
    const tracks = percussionTracks(detail.project);
    const chosen = trackChoice.has(r.id) ? trackChoice.get(r.id) : index === soundingRings(value)[0]?.index ? target : '';
    return tracks.some(track => track.id === chosen) ? chosen : '';
  }
  const where = beat => `bar ${map().label(beat)}`;
  const needsTrack = index => !origins.has(value.rings[index].id);

  // The sound a Part's line records: its chosen graph Sound Object, or the one it was placed with.
  const beatSound = index => ringSoundId(index) || origins.get(value.rings[index]?.id)?.line?.sound || '';
  const legacyEditing = () => Boolean(editing && !editing.kit);
  const freeName = (project, name) => {
    const taken = new Set((project.tracks || []).map(track => track.name));
    for (let n = 1; ; n++) if (!taken.has(n === 1 ? name : `${name} ${n}`)) return n === 1 ? name : `${name} ${n}`;
  };

  // The Instruments the Parts play: the beat's kit, or for a rhythm placed before kits one native-speed sampler per
  // graph Sound Object, reused when the project has it already. Registering one is a revision of its own, before the
  // rhythm's.
  async function resolveTargets(current, rings) {
    const targets = [], made = [], kitted = [];
    for (const {ring: r, index} of rings) {
      const track = chosenTrack(r, index);
      if (track) { targets[index] = {track}; continue; }
      if (!legacyEditing()) { targets[index] = {kit: true}; kitted.push(index); continue; }
      const item = soundItem(choices.get(r.id));
      if (!item?.graph) throw new RangeError(`Part ${index + 1} plays ${item ? item.name + ', which sounds only in the audition' : 'the click'}: choose a percussion Sound Object or a percussion Track for it.`);
      let instrument = soundInstrument(current.project, detail.assets, item) || made.find(entry => entry.sound === item.id);
      if (!instrument) {
        const result = await op('graph_instrument_create', {project_id: current.project.id, revision: current.revision, sound_id: item.resource,
          ...(item.owner ? {owner_id: item.owner} : {}), sample_pitch: {mode: 'native'}});
        current.revision = result.revision;
        current.project = result.project;
        instrument = {id: result.changed.id, sound: item.id, name: item.name};
        made.push(instrument);
      }
      targets[index] = {instrument: instrument.id, trackName: item.name};
    }
    return {targets, made, beat: await resolveBeat(current, kitted, made)};
  }
  // The beat's Track and the trigger key of each of its Parts. Its kit only grows: a Part whose sound the Track's kit
  // does not play yet gets a key of its own, and the Track changes to the larger kit in the same revision as the beat.
  async function resolveBeat(current, kitted, made) {
    const placedKit = editing?.kit || null;
    const trackId = placedKit ? placedKit.track : kitTracks(current.project).some(track => track.id === kitTarget) ? kitTarget : '';
    const indices = placedKit ? value.rings.map((r, index) => index).filter(index => origins.get(value.rings[index].id)?.kit || kitted.includes(index)) : kitted;
    if (!indices.length) return null;
    const parts = indices.map(index => {
      const r = value.rings[index], line = origins.get(r.id)?.line;
      if (r.muted && line) return {index, key: line.key, sound: shapedSound(line.sound, line.shape)};
      const sound = beatSound(index);
      if (!sound) {
        const item = soundItem(choices.get(r.id));
        throw new RangeError(`Part ${index + 1} plays ${item ? item.name + ', which sounds only in the audition' : 'the click'}: choose a percussion Sound Object or a percussion Track for it.`);
      }
      return {index, key: r.key, sound: shapedSound(sound, shapeOf(index))};
    });
    const kit = trackId ? trackKit(current.project, trackId) : new Map();
    const alloc = allocateKit(parts, kit);
    let instrument = null;
    if (!trackId || alloc.grown) {
      const members = [...alloc.kit].map(([key, name]) => {
        const {sound, shape} = readShapedSound(name);
        const item = library?.find(entry => entry.graph && entry.resource === sound);
        if (!item) throw new RangeError(`The Beat Track's kit plays ${sound}, which is no longer in the sound list; place the beat on a new Beat Track.`);
        return {sound_id: item.resource, ...(item.owner ? {owner_id: item.owner} : {}), ...(shape ? {shape} : {}), key};
      });
      const result = await op('graph_kit_create', {project_id: current.project.id, revision: current.revision, members, name: 'Beat kit'});
      current.revision = result.revision;
      current.project = result.project;
      instrument = result.changed.id;
      if (!result.reused) made.push({id: instrument, name: 'Beat kit'});
    }
    const origin = placedKit && origins.get(value.rings[indices.find(index => origins.get(value.rings[index].id)?.kit)]?.id);
    return trackId ? {track: trackId, assign: alloc.grown ? instrument : null, keys: alloc.keys, origin}
      : {instrument, trackName: freeName(current.project, 'Beat'), keys: alloc.keys};
  }

  async function addToArrangement() {
    if (!writable() || busy || compare || trial) return;
    const project = detail.project.id, start = origin();
    busy = true;
    message = editing ? 'Updating the rhythm…' : 'Adding the rhythm…';
    paint();
    let made = [];
    try {
      const current = await op('composition_inspect', {project_id: project});
      const p = current.project, c = cycleOf(timeMap(p), start, value.bars);
      const wanted = editing ? soundingRings(value).filter(({index}) => needsTrack(index)) : soundingRings(value);
      const resolved = await resolveTargets(current, wanted);
      made = resolved.made;
      const ringOrigins = value.rings.map(r => origins.get(r.id) || null);
      const plan = editing
        ? revisePlan({value, beats: editing.beats, anchor: start, origins: ringOrigins, sources: ringOrigins.map(o => o?.source), targets: resolved.targets, beat: editing.kit ? resolved.beat : null, everywhere, sounds: beatSound})
        : arrangePlan({value, beats: c.beats, anchor: start, arrangement: current.project.beats, repeats, extend: true, songEnd: songEndOf(current.project), targets: resolved.targets, beat: resolved.beat, sounds: beatSound});
      const result = await op('composition_apply', {project_id: project, revision: current.revision, steps: plan.steps});
      const onTrack = resolved.beat ? ` on ${resolved.beat.track ? `Track ${trackName(resolved.beat.track)}` : `the new Track ${resolved.beat.trackName}`}` : '';
      const text = editing?.kit
        ? `Updated the beat at ${where(start)} as one revision${plan.added.length ? `, adding Part ${plan.added.map(i => i + 1).join(', ')}` : ''}${resolved.beat?.assign ? `; its Track ${trackName(editing.kit.track)} now plays the larger kit` : ''}.`
        : editing
        ? `Updated ${plan.revised.length} Part${plan.revised.length === 1 ? '' : 's'}${plan.added.length ? ` and added ${plan.added.length}` : ''} at ${where(start)} as one revision${plan.kept.length ? `; Part ${plan.kept.map(i => i + 1).join(', ')} unchanged` : ''}.`
        : `Added ${plan.rings.length} Part${plan.rings.length === 1 ? '' : 's'}${onTrack} at ${where(start)}${repeats > 1 ? `, ${repeats} times` : ''}${plan.extendBy ? `, extending the song by ${plan.extendBy} beats to ${where(plan.songEnd)}` : ''} as one revision.`;
      // The placed rhythm stays open: further edits update it, and Stop editing starts a new one from these Parts.
      const before = new Set(current.project.clips.map(clip => clip.id));
      const placedClip = editing?.clip || result.project.clips.find(clip => !before.has(clip.id) && Math.abs(clip.start - start) < 1e-9)?.id;
      added = {project, revision: result.revision, text: text + (made.length ? ` New Instrument${made.length === 1 ? '' : 's'}: ${made.map(m => m.name).join(', ')}.` : ''), clip: placedClip || null};
      const coloured = await colourTracks(project, current.project, result.project);
      if (coloured) added.text += ` ${coloured}`;
      if (placedClip) reopen(result.project, placedClip);
      message = added.text;
      await refresh();
      showTracks(result.project.tracks.filter(track => !current.project.tracks.some(old => old.id === track.id)).map(track => track.id));
    } catch (error) {
      message = `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'} ${made.length ? `The Instrument${made.length === 1 ? ' was' : 's were'} registered (${made.map(m => m.name).join(', ')}); the rhythm was not ${editing ? 'updated' : 'added'}.` : 'The project was not changed.'}`;
    } finally { busy = false; paint(); }
  }
  // Each new percussion Track wears its Part's colour in the project presentation (outside the score, no revision of
  // its own). A Track that already has a colour keeps it. Returns a note when the colours could not be written.
  async function colourTracks(project, before, after) {
    const old = new Set(before.tracks.map(track => track.id)), wanted = {};
    for (const track of after.tracks.filter(entry => !old.has(entry.id))) {
      const clip = after.clips.find(entry => entry.track === track.id);
      const pattern = clip && after.patterns.find(entry => entry.id === clip.pattern && entry.revision === clip.pattern_revision);
      const colour = value.rings[readRingLine(pattern?.description)?.index ?? -1]?.colour;
      if (colour) wanted[track.id] = colour;
    }
    if (!Object.keys(wanted).length) return '';
    try {
      const state = await op('presentation_inspect', {project_id: project});
      if (state.protected) return '';
      const tracks = Object.fromEntries(Object.entries(wanted).filter(([id]) => !state.tracks?.[id]?.color).map(([id, color]) => [id, {color}]));
      if (Object.keys(tracks).length) await op('presentation_edit', {project_id: project, revision: state.revision, tracks});
      return '';
    } catch (error) { return `The new Tracks keep their family colour (${error.message}).`; }
  }
  async function undo() {
    if (!added || busy) return;
    busy = true;
    try {
      const current = await op('composition_inspect', {project_id: added.project});
      if (current.revision !== added.revision) { message = 'The project changed after the rhythm was written; use Undo in Studio.'; added = null; return; }
      const result = await op('composition_undo', {project_id: added.project, revision: added.revision});
      if (editing) reopen(result.project, editing.clip);
      message = `Undone: the previous revision was restored as a new revision.${editing ? '' : ' The Parts stay here as a new rhythm.'} Registered Instruments stay in the project.`;
      added = null;
      await refresh();
    } catch (error) { message = error.message; }
    finally { busy = false; paint(); }
  }
  // The new Tracks are brought into the arrangement's view, so what was placed is seen where it went.
  function showTracks(ids) {
    const lanes = ids.map(id => document.querySelector(`#arrangement-scroll .track-lane[data-track="${CSS.escape(id)}"]`)).filter(Boolean);
    lanes[0]?.closest('.arrange-row')?.scrollIntoView({block: 'nearest'});
  }
  // A placed rhythm, opened from one of its Clips: its Parts, sounds and pinned revisions.
  function reopen(project, clipId) {
    const placed = placedRhythm(project, clipId);
    if (!placed) { stopEditing('The Clip is no longer a Beat Maker rhythm; the Beat Maker keeps the Parts as a new rhythm.'); return false; }
    const opened = rhythmOfPlaced(placed);
    cancelCompare('');
    cancelPatterns('');
    patternUndo = null;
    stepEdits = []; redone = []; inspected = null; deleted = null; details = null;
    const kept = value.rings.map(r => choices.get(r.id));
    value = opened.value;
    origins.clear();
    choices.clear();
    trackChoice.clear();
    const colours = detail?.presentation?.tracks || {};
    value = {...value, rings: value.rings.map((r, i) => !opened.origins[i].kit && colours[opened.origins[i].track]?.color ? {...r, colour: colours[opened.origins[i].track].color} : r)};
    fresh = false;
    value.rings.forEach((r, i) => {
      origins.set(r.id, opened.origins[i]);
      const sound = opened.origins[i].line.sound;
      const item = library?.find(entry => entry.graph && entry.resource === sound);
      if (item) choices.set(r.id, item.id); else if (kept[i]) choices.set(r.id, kept[i]);
    });
    editing = {project: project.id, clip: clipId, start: placed.start, beats: placed.beats, bars: placed.bars, kit: placed.kit || null};
    cursor = {ring: 0, step: 0};
    return true;
  }
  function stopEditing(text = 'The Beat Maker no longer edits the placed rhythm; Add places these Parts as a new rhythm.') {
    editing = null;
    origins.clear();
    everywhere = false;
    message = text;
  }

  // ---- Painting ---------------------------------------------------------------------------------------------
  const ringKind = r => soundItem(choices.get(r?.id))?.kind || CLICK_KIND;
  const tone = r => `tag-${r?.colour || 'grey'}`;
  const soundName = r => soundItem(choices.get(r?.id))?.name || 'Click';
  // The centre shows the selected Part's sound (the candidate while comparing) and opens the sound drawer.
  function identityMarkup() {
    const r = value.rings[cursor.ring] || value.rings[0];
    if (!r) return '';
    const heard = soundItem(heardSound(r.id)), kind = heard?.kind || CLICK_KIND, name = heard?.name || 'Click';
    return `<g class="beat-identity ${tone(r)}" data-beat-identity aria-hidden="true">${icon(kind.glyph).replace('<svg class="icon"', '<svg class="beat-identity-glyph" x="-22" y="-46" width="44" height="44"')}
      <text class="beat-identity-ring" x="0" y="12">Part ${cursor.ring + 1}</text><text class="beat-identity-name" x="0" y="30">${escape(name)}</text></g>
      <circle class="beat-compare-hit" data-beat="compare" data-ring="${cursor.ring}" r="${RADIUS.centre}" role="button" tabindex="0" aria-label="${escape(`Compare sounds and strokes for Part ${cursor.ring + 1}, now ${soundName(r)}`)}"><title>${escape(`Compare sounds for Part ${cursor.ring + 1}`)}</title></circle>`;
  }
  // Each Part wears its colour on its ring, its struck points and its number chip, which sits in the half step before
  // the top; the selected Part is drawn last and strongest. Its ring between the dots selects it; its steps take strokes.
  function rhythmCircle() {
    const tried = candidate();
    const rings = value.rings.map(r => (tried && r.id === tried.id ? {ring: tried, kind: ringKind(tried), trial: {id: trial.pattern, label: patternLabel(trial.pattern)}} : {ring: r, kind: ringKind(r)}));
    return circleMarkup({cycle: cycle(), rings, focus: cursor, inspected: inspectedStep(), centre: identityMarkup()});
  }
  // Above the circle: what a click on a step does, and the step history.
  function toolsMarkup() {
    const last = stepEdits.at(-1), next = redone.at(-1);
    return `<div class="beat-tools" data-beat-tools role="group" aria-label="Circle tool">
      <div class="beat-tool-main"><div class="beat-tool-choice workspace-tabs" role="group" aria-label="What a click on a step does">
        <button type="button" data-beat="tool" data-value="select" aria-pressed="${tool === 'select'}" title="Select: a click strikes an empty step or selects a stroke; a click on the selected stroke removes it, a drag moves it">${icon('inspect')}<span class="label-text">Select</span></button>
        <button type="button" class="beat-draw" data-beat="tool" data-value="draw" data-shortcut="rhythm.draw" aria-pressed="${tool === 'draw'}" title="${escape(`Draw: a click or a drag along a Part adds ${STROKE_LABELS[stroke]} or erases`)}">${icon('edit')}<span class="label-text">Draw</span>${keycap('rhythm.draw')}</button></div>
      <span class="beat-tool-stroke" data-beat-draws ${tool === 'draw' ? '' : 'hidden'}>${icon(stroke)}<span class="label-text">${escape(STROKE_LABELS[stroke])}</span></span></div>
      <span class="beat-step-history">
        <button type="button" class="icon-only" data-beat="step-undo" data-shortcut="rhythm.undo" ${last ? '' : 'disabled'} aria-label="${escape(last ? `Undo ${last.text}` : 'Undo a step edit')}" title="${escape(last ? `Undo: ${last.text}` : 'No step edit to undo')}">${icon('undo')}</button>
        <button type="button" class="icon-only" data-beat="step-redo" data-shortcut="rhythm.redo" ${next ? '' : 'disabled'} aria-label="${escape(next ? `Redo ${next.text}` : 'Redo a step edit')}" title="${escape(next ? `Redo: ${next.text}` : 'No step edit to redo')}">${icon('redo')}</button></span></div>`;
  }
  const placementMarkup = i => {
    const free = isFree(value.rings[i]);
    const choice = (id, label, title) => `<button type="button" data-beat="placement" data-ring="${i}" data-value="${id}" aria-pressed="${free === (id === 'free')}" title="${escape(title)}">${label}</button>`;
    return `<span class="beat-placement workspace-tabs" role="group" aria-label="${escape(`How strokes move on Part ${i + 1}`)}">${choice('snap', 'Snap', `Every stroke of Part ${i + 1} sits exactly on its step`)}${choice('free', 'Free', `Strokes of Part ${i + 1} can sit anywhere on the ring`)}</span>`;
  };
  // Right, in place of the Part inspector: one step of the selected Part. Every control carries its Part and step
  // (data-at), so it can only change the step it shows.
  function stepMarkup({index: i, step: s}) {
    const r = value.rings[i], c = cycle(), f = stepFacts(r, s, c), kind = ringKind(r), at = `data-ring="${i}" data-at="${s}"`;
    const beats = n => `${fixed(n)} beat${fixed(n) === 1 ? '' : 's'}`;
    const base = (cell, label, title, enabled = true) => `<button type="button" data-beat="step-cell" ${at} data-value="${cell}" aria-pressed="${f.base === cell}" ${enabled ? '' : 'disabled'} title="${escape(title)}">${icon(cell)}<span class="label-text">${label}</span></button>`;
    const struck = f.stroke >= 0, held = f.cell === 'hold';
    const length = struck ? `<span class="beat-steps" role="group" aria-label="${escape(`Length of the stroke on step ${f.stroke + 1}`)}">${icon('sustain')}
        <button type="button" class="icon-only" data-beat="step-length" ${at} data-value="-1" aria-label="Shorter by one step" title="Shorter by one step" ${f.length <= 1 ? 'disabled' : ''}>${icon('minus')}</button>
        <output data-beat-step-length>${f.length} step${f.length === 1 ? '' : 's'} · ${beats(f.gate)}</output>
        <button type="button" class="icon-only" data-beat="step-length" ${at} data-value="1" aria-label="Longer by one step" title="${escape(f.length >= f.room ? 'The next stroke or the end of the Part comes next' : 'Longer by one step')}" ${f.length >= f.room ? 'disabled' : ''}>${icon('add')}</button></span>` : '<span class="beat-part-text">Silent</span>';
    const place = stepOffset(r, s) ? `<output class="beat-part-text" data-beat-step-offset>${escape(offsetText(r, s))}</output><button type="button" data-beat="step-home" ${at} title="${escape(`Put this stroke exactly on step ${s + 1}`)}">${icon('pin')}<span class="label-text">To step ${s + 1}</span></button>`
      : `<span class="beat-part-text beat-move-hint">${escape(struck && !held ? 'Drag the dot along its Part, or Alt+← →' : 'Only a struck step moves')}</span>`;
    return `<section class="beat-settings beat-step-inspector ${tone(r)}" data-beat-step-inspector data-ring="${i}" data-step="${s}" aria-labelledby="beat-step-title">
      <h3 class="beat-heading beat-settings-title" id="beat-step-title"><i class="beat-swatch" aria-hidden="true"></i><span data-beat-step-name>Part ${i + 1} · Step ${s + 1} of ${r.steps}</span><span class="beat-settings-kind">${icon(kind.glyph)}${escape(kind.label)}</span></h3>
      <div class="beat-setting"><span class="beat-setting-name">Move</span>${placementMarkup(i)}</div>
      <div class="beat-setting"><span class="beat-setting-name">Place</span>${place}</div>
      <div class="beat-setting"><span class="beat-setting-name">Listen</span><button type="button" data-beat="step-audition" ${at} ${struck ? '' : 'disabled title="A rest is silent"'}>${icon('preview')}<span class="label-text">Audition</span></button></div>
      <div class="beat-setting"><span class="beat-setting-name">Step</span><span class="beat-step-cells workspace-tabs" role="group" aria-label="${escape(`Step ${s + 1} of Part ${i + 1}`)}">
        ${base('hit', 'Hit', 'Strike this step')}${base('hold', 'Hold', f.holdable ? 'Let the stroke before it last through this step' : s === 0 ? 'The first step has no stroke before it to hold' : 'Hold continues the stroke before it; that step is a rest', f.holdable || held)}${base('rest', 'Rest', 'Silence on this step')}</span></div>
      <div class="beat-setting"><span class="beat-setting-name">Emphasis</span><button type="button" class="beat-step-accent" data-beat="step-accent" ${at} aria-pressed="${f.accent}" ${f.base === 'hit' ? '' : 'disabled title="Only a hit can be accented"'}>${icon('accent')}<span class="label-text">Accent</span></button></div>
      <div class="beat-setting" data-beat-step-duration><span class="beat-setting-name">Length</span>${length}
        ${held ? `<button type="button" data-beat="step" data-ring="${i}" data-at="${f.stroke}" title="${escape(`Select step ${f.stroke + 1}, whose stroke this step holds`)}">${icon('hold')}<span class="label-text">Step ${f.stroke + 1}</span></button>` : ''}</div>
      <div class="beat-ring-actions"><button type="button" data-beat="ring" data-ring="${i}" aria-label="${escape(`Back to Part ${i + 1}`)}" title="${escape(`Show the Part inspector of Part ${i + 1}`)}">${icon('collapse')}<span class="label-text">Part ${i + 1}</span></button>
        ${detailsButton(i, 'Details')}</div></section>`;
  }
  // Left, beside a Part's row: what the Part is, and where its selected step falls and how loud it is. Facts only;
  // every action on the Part or the step stays on the right.
  function detailsMarkup(r, i) {
    const c = cycle(), kind = ringKind(r), looked = inspectedStep(), s = looked?.index === i ? looked.step : -1;
    const division = divisionOf(r.steps, c.counts) === 'triplet' ? 'Triplet' : 'Straight';
    let stepped = `<p class="muted beat-step-note">${escape(`Select a step of Part ${i + 1} on the circle to see where it falls and how loud it is.`)}</p>`;
    if (s >= 0) {
      const f = stepFacts(r, s, c), struck = f.stroke >= 0, held = f.cell === 'hold';
      stepped = `<h4 class="beat-heading" data-beat-details-step>Step ${s + 1} of ${r.steps}</h4>
        ${positionMarkup(positionOf(stepGrid(r.steps, c), s), c)}
        ${stepOffset(r, s) ? `<p class="beat-setting" data-beat-step-slid><span class="beat-setting-name">Moved</span><span class="beat-part-text">${escape(offsetText(r, s))}</span></p>` : ''}
        <p class="beat-setting" data-beat-step-velocity><span class="beat-setting-name">Velocity</span><span class="beat-part-text">${escape(struck ? `${f.velocity} (${r.cells[f.stroke] === 'accent' ? 'Accent' : 'Hit'})${held ? `, held from step ${f.stroke + 1}` : ''}` : 'None: a rest is silent')}</span></p>
        <p class="muted beat-step-note">${escape('Velocity follows the stroke: Hit 92, Accent 124, as Add writes it. Length is the stroke and its holds, up to the next stroke.')}</p>`;
    }
    return `<section class="beat-part-details ${tone(r)}" data-beat-part-details data-ring="${i}" role="dialog" aria-labelledby="beat-details-title">
      <h3 class="beat-heading beat-settings-title" id="beat-details-title"><i class="beat-swatch" aria-hidden="true"></i><span>Part ${i + 1} details</span><span class="beat-settings-kind">${icon(kind.glyph)}${escape(kind.label)}</span>
        <button type="button" class="icon-only beat-compare-close" data-beat="details" data-ring="${i}" aria-label="${escape(`Close the details of Part ${i + 1}`)}" title="Close (Esc)">${icon('close')}</button></h3>
      <p class="beat-setting beat-part-rhythm" data-beat-part-rhythm><span class="beat-setting-name">Rhythm</span><span class="beat-pattern-cells" aria-hidden="true">${r.cells.map(cell => `<i data-cell="${cell}"></i>`).join('')}</span><span class="beat-part-text">${escape(describeRing(r))}</span></p>
      <p class="beat-setting" data-beat-part-steps><span class="beat-setting-name">Steps</span><span class="beat-part-text">${r.steps} · ${division}</span></p>
      <p class="beat-setting beat-part-plays" data-beat-part-plays><span class="beat-setting-name">Plays</span><span class="beat-part-text">${playsOn(r, i)}</span></p>
      <p class="beat-setting beat-part-mix ${origins.get(r.id) ? '' : 'ui-note'}" data-beat-part-mix><span class="beat-setting-name">Mix</span><span class="beat-part-text">${escape(mixNote(r))}</span></p>
      ${stepped}</section>`;
  }
  const detailsButton = (i, text = '') => `<button type="button" class="beat-details-open${text ? '' : ' icon-only'}" data-beat="details" data-ring="${i}" aria-expanded="${details === value.rings[i]?.id}" aria-label="${escape(`Details of Part ${i + 1}`)}" title="${escape(`What Part ${i + 1} is, and where its selected step falls`)}">${icon('list')}${text ? `<span class="label-text">${escape(text)}</span>` : ''}</button>`;
  // Where the step falls, as it is counted: bar, beat of the meter, the beat's subdivision and the spoken count.
  function positionMarkup(p, c) {
    const counting = p.counting ? `<span class="beat-counting" aria-hidden="true">${p.counting.map((word, k) => `<span${k === p.countingAt ? ' class="now"' : ''}>${escape(word)}</span>`).join('')}</span>` : '';
    return `<div class="beat-step-position" data-beat-step-position data-bar="${p.bar}" data-beat-in-bar="${p.beat}" data-spoken="${escape(p.spoken || '')}">
      <p class="beat-setting"><span class="beat-setting-name">Bar</span><span class="beat-part-text" data-beat-step-bar>${p.bar} of ${p.bars}</span></p>
      <p class="beat-setting"><span class="beat-setting-name">Beat</span><span class="beat-part-text" data-beat-step-beat>${p.beat} of ${p.beats} (${escape(c.signature)})</span></p>
      <p class="beat-setting"><span class="beat-setting-name">Subdivision</span><span class="beat-part-text" data-beat-step-subdivision>${escape(p.detail)}</span></p>
      <p class="beat-setting"><span class="beat-setting-name">Count</span><span class="beat-part-text" data-beat-step-count>${p.spoken ? `Say “${escape(p.spoken)}”` : 'No spoken count: it falls between the beat’s counts'}${counting}</span></p></div>`;
  }
  const soundOption = item => ({value: item.id, label: item.name, glyph: item.kind.glyph, kind: item.kind.id, detail: [item.kind.label, item.owner ? 'project' : ''].filter(Boolean).join(' · ')});
  function soundSelect(r, index) {
    const chosen = choices.get(r.id) || '';
    const groups = [{label: '', options: [{value: '', label: 'Click', glyph: CLICK_KIND.glyph, kind: CLICK_KIND.id, detail: 'Metronome tone'}]},
      {label: 'Percussion Sound Objects', options: (library || []).filter(item => item.graph).map(soundOption)},
      {label: 'Audition only', options: (library || []).filter(item => !item.graph).map(soundOption)}];
    return glyphSelectMarkup({name: 'beat-sound', ring: index, label: `Sound of Part ${index + 1}`, value: chosen, groups, busy: chosen && sounds.get(chosen)?.state === 'loading'});
  }
  const keycap = id => `<span class="beat-keycap" data-keycap="${id}" hidden></span>`;
  // The stroke a click on a step applies: the circle's own, in the settings and in the sound drawer alike.
  const strokesMarkup = label => `<div class="beat-strokes" role="group" aria-label="${label}">${STROKES.map(st => `<button type="button" data-beat="stroke" data-value="${st}" data-shortcut="rhythm.${st}" aria-pressed="${st === stroke}">${icon(st)}<span class="label-text">${escape(STROKE_LABELS[st])}</span>${keycap(`rhythm.${st}`)}</button>`).join('')}</div>`;
  // Left: the loop, the Parts as a compact list with Add Part, the starting points and the message.
  function rhythmMarkup() {
    return `<section class="beat-panel beat-rhythm" data-beat-rhythm aria-label="Rhythm">
      <div class="beat-loop"><label class="beat-bars">${icon('loop')}<span class="label-text">Bars</span><select name="beat-bars" aria-label="Bars in the loop" ${editing ? 'disabled title="A placed rhythm keeps its length; Stop editing to change it"' : ''}>${Array.from({length: BEAT_LIMITS.maxBars}, (_, i) => `<option ${i + 1 === value.bars ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>${whereMarkup()}</div>
      ${ringsMarkup()}
      <h3 class="beat-heading">Start from</h3>
      <div class="beat-presets" role="group" aria-label="Start from">${Object.entries(PRESETS).map(([id, p]) => `<button type="button" data-beat="preset" data-value="${id}">${escape(p.label)}</button>`).join('')}</div>
      ${libraryError ? `<p class="muted">${escape(libraryError)}</p>` : ''}
      <p class="dock-message muted" role="status" data-beat-message>${escape(message)}</p></section>`;
  }
  function ringsMarkup() {
    const full = value.rings.length >= BEAT_LIMITS.rings, only = value.rings.length <= 1;
    const rows = value.rings.map((r, i) => {
      const kind = ringKind(r), current = cursor.ring === i, flags = [r.soloed ? 'S' : '', r.muted ? 'M' : ''].filter(Boolean).join(' ');
      const name = `Part ${i + 1}, ${soundName(r)}, ${r.steps} step${r.steps === 1 ? '' : 's'}${r.soloed ? ', soloed' : ''}${r.muted ? ', muted' : ''}`;
      return `<li class="beat-ring-row ${tone(r)}${current ? ' current' : ''}${r.muted ? ' muted' : ''}" data-ring-row="${i}" data-sound-kind="${kind.id}">
        <button type="button" class="beat-ring-pick" data-beat="ring" data-ring="${i}" aria-pressed="${current}" aria-label="${escape(name)}" title="${escape(`Select Part ${i + 1}`)}">
          <i class="beat-swatch" aria-hidden="true"></i><span class="beat-ring-number">${i + 1}</span>${icon(kind.glyph)}<span class="beat-ring-sound">${escape(soundName(r))}</span>
          <span class="beat-ring-flags" aria-hidden="true">${flags}</span></button>
        ${detailsButton(i)}
        <button type="button" class="beat-ring-remove icon-only" data-beat="remove" data-ring="${i}" aria-label="${escape(`Delete Part ${i + 1}`)}" title="${only ? 'The last Part stays' : `Delete Part ${i + 1} (Delete on its row)`}" ${only ? 'disabled' : ''}>${icon('delete')}</button>
        ${details === r.id ? detailsMarkup(r, i) : ''}</li>`;
    }).join('');
    const restore = deleted && !full ? `<button type="button" class="beat-ring-restore" data-beat="restore-ring" title="${escape(`Put the deleted Part back as Part ${Math.min(deleted.index, value.rings.length) + 1}, with its steps and sound`)}">${icon('undo')}<span class="label-text">Restore Part ${Math.min(deleted.index, value.rings.length) + 1}</span></button>` : '';
    return `<div class="beat-rings-head"><h3 class="beat-heading" id="beat-rings-heading">Parts</h3>
      <button type="button" class="beat-add-ring" data-beat="add-ring" data-shortcut="rhythm.ring-add" ${full ? `disabled title="${BEAT_LIMITS.rings} Parts at most"` : 'title="Add a Part of 4 steps and select it"'}>${icon('add')}<span class="label-text">Add Part</span>${keycap('rhythm.ring-add')}</button></div>
      <ol class="beat-rings" aria-labelledby="beat-rings-heading">${rows}</ol>${restore}`;
  }
  // Right: one panel for the selected Part. Every control in it names that Part and carries its index, so a choice
  // made here can only change the Part the panel shows.
  function settingsMarkup() {
    const i = Math.min(cursor.ring, value.rings.length - 1), r = value.rings[i], c = cycle();
    const now = divisionOf(r.steps, c.counts), swap = swapDivision(r, c.counts), kind = ringKind(r), only = value.rings.length <= 1, full = value.rings.length >= BEAT_LIMITS.rings;
    const division = ['straight', 'triplet'].map(d => `<button type="button" data-beat="division" data-ring="${i}" data-value="${d}" aria-pressed="${d === now}"
      ${d === now ? '' : `data-shortcut="rhythm.division" ${swap.refused ? `disabled title="${escape(swap.refused)}"` : ''}`}>${escape(d === 'straight' ? 'Straight' : 'Triplet')}</button>`).join('');
    const toggle = (action, on, letter, word, verb) => `<button type="button" data-beat="${action}" data-ring="${i}" aria-pressed="${on}" aria-label="${escape(`${verb} Part ${i + 1}`)}" title="${escape(verb)}"><span class="beat-letter" aria-hidden="true">${letter}</span><span class="label-text">${word}</span></button>`;
    return `<section class="beat-settings ${tone(r)}" data-beat-settings data-ring="${i}" aria-labelledby="beat-settings-title">
      <h3 class="beat-heading beat-settings-title" id="beat-settings-title"><i class="beat-swatch" aria-hidden="true"></i><span data-beat-settings-ring>Part ${i + 1}</span><span class="beat-settings-kind">${icon(kind.glyph)}${escape(kind.label)}</span></h3>
      <div class="beat-setting"><span class="beat-setting-name">Sound</span>${soundSelect(r, i)}
        <button type="button" class="beat-compare-open" data-beat="compare" data-ring="${i}" aria-label="${escape(`Compare sounds and strokes for Part ${i + 1}`)}" title="Compare sounds and strokes">${icon('compare')}<span class="label-text">Compare</span></button></div>
      <div class="beat-setting"><span class="beat-setting-name">Shape</span><button type="button" class="beat-compare-open" data-beat="shape" data-ring="${i}" aria-label="${escape(`Shape the sound of Part ${i + 1}: ${shapeText(shapeOf(i))}`)}" title="See the sound's wave and make it longer, shorter, higher or lower">${icon('waves')}<span class="label-text">${escape(shapeText(shapeOf(i)))}</span></button></div>
      <div class="beat-setting"><span class="beat-setting-name">Move</span>${placementMarkup(i)}</div>
      <div class="beat-setting"><span class="beat-setting-name">Steps</span><span class="beat-steps" role="group" aria-label="${escape(`Steps of Part ${i + 1}`)}" title="Steps: the subdivision of the loop">${icon('subdivision')}
        <button type="button" class="icon-only" data-beat="steps" data-ring="${i}" data-value="-1" aria-label="${escape(`Fewer steps on Part ${i + 1}`)}" title="Fewer steps" ${r.steps <= BEAT_LIMITS.minSteps ? 'disabled' : ''}>${icon('minus')}</button>
        <input type="number" name="beat-steps" data-ring="${i}" min="${BEAT_LIMITS.minSteps}" max="${BEAT_LIMITS.maxSteps}" step="1" value="${r.steps}" aria-label="${escape(`Steps on Part ${i + 1}`)}">
        <button type="button" class="icon-only" data-beat="steps" data-ring="${i}" data-value="1" aria-label="${escape(`More steps on Part ${i + 1}`)}" title="More steps" ${r.steps >= BEAT_LIMITS.maxSteps ? 'disabled' : ''}>${icon('add')}</button></span></div>
      <div class="beat-setting"><span class="beat-setting-name">Pattern</span><button type="button" class="beat-patterns-open" data-beat="patterns" data-ring="${i}" aria-label="${escape(`Try patterns on Part ${i + 1}`)}" title="Try starting patterns on this Part while the loop plays">${icon('pattern')}<span class="label-text">Patterns</span></button>
        ${undoable(i) ? `<button type="button" class="beat-pattern-undo" data-beat="pattern-undo" data-ring="${i}" aria-label="${escape(`Undo ${patternUndo.label} on Part ${i + 1}`)}" title="${escape(`Give Part ${i + 1} its steps from before ${patternUndo.label}`)}">${icon('undo')}<span class="label-text">Undo ${escape(patternUndo.label)}</span></button>` : ''}</div>
      <div class="beat-division workspace-tabs" role="group" aria-label="${escape(`Division of Part ${i + 1}`)}">${division}</div>
      ${strokesMarkup('Stroke')}
      <div class="beat-ring-actions" role="group" aria-label="${escape(`Part ${i + 1}`)}">
        ${toggle('solo', r.soloed, 'S', 'Solo', r.soloed ? 'Unsolo' : 'Solo')}${toggle('mute', r.muted, 'M', 'Mute', r.muted ? 'Unmute' : 'Mute')}
        <button type="button" data-beat="duplicate" data-ring="${i}" aria-label="${escape(`Duplicate Part ${i + 1}`)}" title="${full ? `${BEAT_LIMITS.rings} Parts at most` : 'Duplicate'}" ${full ? 'disabled' : ''}>${icon('duplicate')}<span class="label-text">Duplicate</span></button>
        <button type="button" data-beat="clear" data-ring="${i}" aria-label="${escape(`Clear Part ${i + 1}`)}" title="Make every step a rest, to draw or record the Part from nothing; Undo brings the steps back" ${r.cells.every(cell => cell === 'rest') ? 'disabled' : ''}>${icon('rest')}<span class="label-text">Clear</span></button>
        <button type="button" data-beat="remove" data-ring="${i}" aria-label="${escape(`Delete Part ${i + 1}`)}" title="${only ? 'The last Part stays' : 'Delete'}" ${only ? 'disabled' : ''}>${icon('delete')}<span class="label-text">Delete</span></button>
        ${detailsButton(i, 'Details')}</div></section>`;
  }
  // The Part's Instrument: the Track of its placement, the Track chosen for it, or the new Track Add would make.
  const trackName = id => detail.project.tracks?.find(track => track.id === id)?.name || id;
  function playsOn(r, index) {
    const placed = origins.get(r.id), chosen = !placed && chosenTrack(r, index), item = soundItem(choices.get(r.id));
    if (placed) return escape(`Track ${trackName(placed.track)} (placed)`);
    if (chosen) return escape(`Track ${trackName(chosen)}`);
    if (!item?.graph) return `${escape(item ? item.name : 'the Click')}<span class="ui-note">, in this audition only</span>`;
    if (legacyEditing()) return escape(`a new percussion Track playing ${item.name}, once added`);
    const beatTrack = editing?.kit?.track || kitTarget;
    return escape(`${beatTrack ? `Track ${trackName(beatTrack)}` : 'a new Beat Track'} with the whole beat, playing ${item.name}, once added`);
  }
  // The rhythm carries no level or pan of its own: loudness is each stroke's velocity, and level and pan belong to the
  // Track the Part plays on.
  function mixNote(r) {
    const placed = origins.get(r.id);
    if (placed) return placed.kit ? `On the Beat Track ${trackName(placed.track)} with the whole beat; strokes set this Part's loudness` : `On Track ${trackName(placed.track)}, in its header and the Mixer`;
    return 'Set on its Track in the Mixer once added; strokes set the loudness here';
  }
  // The sound drawer of the compared Part: a row per sound, a column per stroke. A cell says, before it is played,
  // whether that stroke is heard as Hit with that sound, is silence, or cannot be prepared; audition-only sounds say
  // that they cannot become a Track.
  function compareMarkup() {
    const i = compareIndex(), r = value.rings[i], running = playing();
    const rows = [{id: '', name: 'Click', kind: CLICK_KIND, graph: true, click: true}, ...(library || [])].map(item => {
      const entry = item.id ? sounds.get(item.id) : null, failed = entry?.state === 'error', loading = entry?.state === 'loading';
      const notes = [item.click ? 'Metronome tone' : item.graph ? item.kind.label : 'Audition only: it cannot become a percussion Track', item.id === compare.original ? 'now on this Part' : ''].filter(Boolean);
      const status = failed ? `Could not be prepared: ${entry.error}` : loading ? 'Preparing…' : '';
      const cells = STROKES.map(st => {
        const fit = fitOf(item.id, st, r), chosen = compare.sound === item.id && compare.stroke === st, waiting = compare.sound === item.id && compare.pending === st && loading;
        const entry = compare.sound === item.id && st === (compare.pending || compare.stroke || 'hit');
        const label = `${item.name} as ${STROKE_LABELS[st]}${fit.note ? `. ${fit.note}` : ''}${failed ? `. ${status}` : ''}`;
        return `<span role="gridcell"><button type="button" class="beat-compare-cell" data-beat="audition" data-value="${escape(item.id)}" data-stroke="${st}" data-fit="${fit.state}"
          tabindex="${entry ? 0 : -1}" aria-pressed="${chosen}" ${waiting ? 'aria-busy="true"' : ''} aria-label="${escape(label)}" title="${escape(label)}" ${failed ? 'disabled' : ''}>${icon(st)}${fit.state === 'same' ? '<span class="beat-compare-same" aria-hidden="true">=</span>' : ''}</button></span>`;
      }).join('');
      return `<div role="row" class="beat-compare-row${item.id === compare.original ? ' original' : ''}${compare.heard === item.id ? ' heard' : ''}${item.graph ? '' : ' preview-only'}" data-compare-sound="${escape(item.id)}">
        <span role="rowheader" class="beat-compare-sound">${icon(item.kind.glyph)}<span class="beat-compare-name">${escape(item.name)}</span><span class="beat-compare-note">${escape(status || notes.join(' · '))}</span></span>${cells}</div>`;
    }).join('');
    const changedSound = compare.sound !== compare.original, name = soundLabel(compare.sound);
    return `<section class="beat-compare ${tone(r)}" data-beat-compare data-ring="${i}" ${compare.silence ? 'data-compare-silence' : ''} aria-labelledby="beat-compare-title">
      <h3 class="beat-heading beat-settings-title" id="beat-compare-title"><i class="beat-swatch" aria-hidden="true"></i><span>Compare sounds · Part ${i + 1}</span>
        <button type="button" class="icon-only beat-compare-close" data-beat="compare-cancel" aria-label="Close and keep ${escape(soundLabel(compare.original))}" title="Close (Esc): the Part keeps its sound">${icon('close')}</button></h3>
      <p class="beat-compare-hint" data-compare-mode="${running ? 'loop' : 'once'}">${running ? `Each choice plays in the running loop, on Part ${i + 1} only.` : 'Each choice plays once; play the loop to compare in the rhythm.'}</p>
      ${library ? '' : `<p class="muted">${escape(libraryError || 'Listing the percussion sounds…')}</p>`}
      <p class="beat-compare-status" role="status" data-compare-status>${escape(compare.status)}</p>
      <div class="beat-compare-actions">
        <button type="button" class="primary" data-beat="compare-apply" ${changedSound ? '' : 'disabled'} title="${escape(changedSound ? `Part ${i + 1} plays ${name} from now on` : `Part ${i + 1} already plays ${name}`)}">${icon('apply')}<span class="label-text">${escape(changedSound ? `Use ${name}` : 'Apply')}</span></button>
        <button type="button" data-beat="compare-cancel">${icon('close')}<span class="label-text">Cancel</span></button></div>
      <div class="beat-compare-grid" role="grid" aria-label="${escape(`Sounds and strokes for Part ${i + 1}`)}" aria-rowcount="${(library?.length || 0) + 2}">
        <div role="row" class="beat-compare-head"><span role="columnheader">Sound</span>${STROKES.map(st => `<span role="columnheader" title="${escape(STROKE_LABELS[st])}">${icon(st)}<span class="label-text">${escape(STROKE_LABELS[st])}</span></span>`).join('')}</div>
        ${rows}</div>
      <h3 class="beat-heading">Draw with</h3>${strokesMarkup('Draw with')}</section>`;
  }
  // The patterns of the tried Part, each with its steps drawn small: one that does not fit the loop says why, stays
  // focusable and plays nothing.
  function patternsMarkup() {
    const i = trialIndex(), r = value.rings[i], c = cycle(), running = playing(), tried = candidate();
    const items = ringPatterns(r, c).map(p => {
      const chosen = trial.pattern === p.id, note = p.refused || p.hint;
      const cells = p.ring ? `<span class="beat-pattern-cells" aria-hidden="true">${p.ring.cells.map(cell => `<i data-cell="${cell}"></i>`).join('')}</span>` : '';
      const label = p.refused ? `${p.label}, not available: ${p.refused}` : `${p.label}, ${p.ring.steps} steps: ${p.hint}`;
      return `<li><button type="button" class="beat-pattern" data-beat="pattern" data-value="${p.id}" aria-pressed="${chosen}" ${p.refused ? 'aria-disabled="true"' : ''} aria-label="${escape(label)}">
        <span class="beat-pattern-name">${escape(p.label)}${p.ring ? `<small>${p.ring.steps}</small>` : ''}</span>${cells}<span class="beat-pattern-note">${escape(note)}</span></button></li>`;
    }).join('');
    const label = trial.pattern ? patternLabel(trial.pattern) : '';
    const status = trial.status || (trial.pattern && !tried ? `${label} does not fit ${c.bars} bar${c.bars === 1 ? '' : 's'} of ${c.signature}.` : '');
    return `<section class="beat-compare beat-patterns ${tone(r)}" data-beat-patterns data-ring="${i}" aria-labelledby="beat-patterns-title">
      <h3 class="beat-heading beat-settings-title" id="beat-patterns-title"><i class="beat-swatch" aria-hidden="true"></i><span>Patterns · Part ${i + 1}</span>
        <button type="button" class="icon-only beat-compare-close" data-beat="patterns-cancel" aria-label="${escape(`Close and keep the steps of Part ${i + 1}`)}" title="Close (Esc): the Part keeps its steps">${icon('close')}</button></h3>
      <p class="beat-compare-hint" data-patterns-mode="${running ? 'loop' : 'start'}">${running ? `Each pattern plays in the running loop on Part ${i + 1}, with the other Parts.` : 'Choosing a pattern starts the loop, so you hear it with the other Parts.'} ${escape(`♩ ${Math.round(c.tempo * 100) / 100} · ${c.signature} · ${c.bars} bar${c.bars === 1 ? '' : 's'}`)}</p>
      <p class="beat-compare-status" role="status" data-patterns-status>${escape(status)}</p>
      <div class="beat-compare-actions">
        <button type="button" class="primary" data-beat="patterns-apply" ${tried ? '' : 'disabled'} title="${escape(tried ? `Part ${i + 1} takes ${label}; Undo takes it back` : 'Choose a pattern first')}">${icon('apply')}<span class="label-text">${escape(tried ? `Use ${label}` : 'Apply')}</span></button>
        <button type="button" data-beat="patterns-cancel">${icon('close')}<span class="label-text">Cancel</span></button></div>
      <ul class="beat-pattern-list" aria-label="${escape(`Patterns for Part ${i + 1}`)}">${items}</ul></section>`;
  }
  function paintCompareState() {
    const drawer = host?.querySelector('[data-beat-compare]');
    if (drawer) drawer.toggleAttribute('data-compare-silence', Boolean(compare?.silence));
  }
  function transportMarkup() {
    const on = playing(), can = Boolean(live?.live(detail));
    const why = can ? 'Play the loop as a layer over the live song from the insertion point; while the song plays, Play always joins it on its bars' : `The song cannot play live: ${live?.reason(detail) || 'it is not open'}`;
    return `<button type="button" class="${on ? '' : 'primary'}" data-beat="${on ? 'stop' : 'play'}" aria-label="${on ? 'Stop the loop' : 'Play the loop'}">${icon(on ? 'stop' : 'play')}<span class="label-text">${on ? 'Stop' : 'Play'}</span></button>
      <label class="beat-song" title="${escape(why)}"><input type="checkbox" name="beat-song" ${withSong && can ? 'checked' : ''} ${can ? '' : 'disabled'}><span class="label-text">With the song</span></label>
      ${layered ? `<span class="beat-layered" data-beat-layered>${icon('volume')}<span class="label-text">Layer over the song${hiddenClips().length ? ' · its placed copy is muted' : ''}</span></span>` : ''}
`;
  }
  function whereMarkup() {
    const c = cycle();
    return `<output class="beat-where" data-beat-where title="Tempo, meter and bar of the loop's start, from the composition's Tempo Map">♩ ${escape(String(Math.round(c.tempo * 100) / 100))} · ${escape(c.signature)} · bar ${escape(c.label)}</output>`;
  }
  function trackSelect(r, index, chosen) {
    const item = soundItem(choices.get(r.id)), own = legacyEditing();
    const fresh = item?.graph ? {value: '', label: `${own ? 'New Track' : 'Beat'} · ${item.name}`, glyph: item.kind.glyph, kind: item.kind.id, detail: own ? 'A new percussion Track playing this sound' : 'Plays on the beat\'s Track, on a key of its own'}
      : {value: '', label: `${own ? 'New Track' : 'Beat'} · choose a percussion sound`, glyph: 'percussion', kind: 'percussion', detail: 'Give the Part a percussion Sound Object first'};
    const tracks = percussionTracks(detail.project).map(track => {
      const kind = trackSoundKind(detail.project, detail.project.tracks.find(entry => entry.id === track.id));
      return {value: track.id, label: track.name, glyph: kind?.glyph || 'percussion', kind: kind?.id || 'percussion', detail: kind ? `${kind.label} · percussion Track` : 'Percussion Track'};
    });
    return glyphSelectMarkup({name: 'beat-track', ring: index, label: `Track for Part ${index + 1}`, value: chosen, groups: [{label: '', options: [fresh]}, {label: 'Percussion Tracks', options: tracks}]});
  }
  // The Track the whole beat goes to: a new Beat Track or one already in the song, whose kit grows by the sounds the
  // beat adds. A placed beat stays on its Track.
  function beatTrackMarkup() {
    if (legacyEditing()) return '';
    const kitted = soundingRings(value).filter(({ring: r, index}) => !chosenTrack(r, index) && (!editing || needsTrack(index) || origins.get(r.id)?.kit));
    if (!kitted.length) return '';
    if (editing) return `<p class="beat-beat-track" data-beat-beat-track="${escape(editing.kit.track)}">${icon('percussion')}<span>Track ${escape(trackName(editing.kit.track))}<span class="ui-note"> · the whole beat</span></span></p>`;
    const options = [{value: '', label: 'New Beat Track', glyph: 'percussion', kind: 'percussion', detail: 'One Track for the whole beat; its kit plays every Part'},
      ...kitTracks(detail.project).map(track => ({value: track.id, label: track.name, glyph: 'percussion', kind: 'percussion', detail: 'Beat Track'}))];
    const chosen = options.some(option => option.value === kitTarget) ? kitTarget : '';
    return `<div class="beat-beat-track" data-beat-beat-track="${escape(chosen)}">${glyphSelectMarkup({name: 'beat-kit-track', label: 'Track for the beat', value: chosen, groups: [{label: '', options}]})}</div>`;
  }
  // The sounding Parts that would need a new Track but play the Click or an audition-only sound, each with what it plays
  // and the percussion Sound Object to offer in its place.
  function missingSounds() {
    const wanted = editing ? soundingRings(value).filter(({index}) => needsTrack(index)) : soundingRings(value);
    const taken = new Set(value.rings.map(r => soundItem(choices.get(r.id))?.graph ? choices.get(r.id) : '').filter(Boolean));
    return wanted.filter(({ring: r, index}) => !chosenTrack(r, index) && !soundItem(choices.get(r.id))?.graph).map(({ring: r, index}) => {
      const item = soundItem(choices.get(r.id)), offer = suggestSound(r.key, library, taken);
      if (offer) taken.add(offer.id);
      return {index, plays: item ? item.name : 'the Click', offer};
    });
  }
  const ringList = indices => indices.map(i => `Part ${i + 1}`).join(indices.length === 2 ? ' and ' : ', ');
  function missingMarkup({index, plays, offer}) {
    const loading = !library && !libraryError;
    return `<p class="beat-missing" data-beat-missing="${index}">${icon('warn')}<span class="ui-note">Plays ${escape(plays)}, which sounds only in this audition.${loading ? ' Listing the percussion sounds…' : offer ? '' : ' No percussion Sound Object yet: make one in Sound Lab, or choose a percussion Track.'}</span>
      ${offer ? `<button type="button" data-beat="use-sound" data-ring="${index}" data-value="${escape(offer.id)}" title="${escape(`Part ${index + 1} plays ${offer.name} and becomes a new percussion Track`)}">${icon(offer.kind.glyph)}<span class="label-text">Use ${escape(offer.name)}</span></button>` : ''}
      <button type="button" data-beat="choose-sound" data-ring="${index}" title="${escape(`Open the sound list of Part ${index + 1}`)}">${icon('list')}<span class="label-text">Choose a sound</span></button></p>`;
  }
  // Draft or placed: the Parts are only in this page until Add, then they are the song's Clips.
  function stateMarkup(start) {
    return editing
      ? `<p class="beat-state placed" data-beat-state="placed">${icon('pin')}<span><strong>Placed</strong><span class="ui-note"> · in the song at ${escape(where(start))}; Update writes it again.</span></span></p>`
      : `<p class="beat-state draft" data-beat-state="draft">${icon('preview')}<span><strong>Draft</strong><span class="ui-note"> · only in this page; Play auditions it, Add puts it in the song.</span></span></p>`;
  }
  function arrangeMarkup() {
    if (!writable()) return `<section class="beat-arrange" data-beat-arrange aria-label="Add to Studio"><h3 class="beat-heading">Timeline</h3><p class="muted">${detail.protected ? 'This reference project is protected: the rhythm can be played here but not added.' : 'Adding a rhythm needs a v2 composition.'}</p></section>`;
    const rings = soundingRings(value), c = cycle(), start = origin(), missing = missingSounds();
    const rows = value.rings.map((r, index) => {
      if (!r.cells.some(cell => cell === 'hit' || cell === 'accent') && !origins.has(r.id)) return '';
      const placed = origins.get(r.id);
      if (placed) {
        return `<li data-beat-target="${index}"${placed.kit ? ' data-beat-kit' : ''}><span class="beat-ring-name">Part ${index + 1}</span><span class="beat-target-text">${r.muted ? 'muted: left as it is' : `${escape(placed.source?.name || 'its Pattern')} r${placed.revision}${placed.kit ? ` · key ${placed.line.key}` : ''}`}</span></li>`;
      }
      if (r.muted) return '';
      const need = missing.find(m => m.index === index);
      return `<li data-beat-target="${index}"${need ? ' class="missing"' : ''}><span class="beat-ring-name">Part ${index + 1}</span>${trackSelect(r, index, chosenTrack(r, index))}${need ? missingMarkup(need) : ''}</li>`;
    }).join('');
    const reach = placementReach({beats: c.beats, anchor: start, arrangement: detail.project.beats, repeats: editing ? 1 : repeats, songEnd: songEndOf(detail.project)});
    const blocked = compare ? `Apply or cancel the sound comparison of Part ${compareIndex() + 1} to ${editing ? 'update' : 'add'} the rhythm.`
      : trial ? `Apply or cancel the pattern of Part ${trialIndex() + 1} to ${editing ? 'update' : 'add'} the rhythm.`
      : missing.length ? `Choose a percussion sound or Track for ${ringList(missing.map(m => m.index))} to ${editing ? 'update' : 'add'} the rhythm.` : '';
    const others = new Set([...origins.values()].flatMap(o => o.others).map(id => detail.project.clips.find(clip => clip.id === id)?.start)).size;
    const actions = editing
      ? `<button type="button" class="primary" data-beat="update" ${busy || blocked ? 'disabled' : ''}>${icon('apply')}<span class="label-text">${everywhere && others ? 'Update every placement' : 'Update this placement'}</span></button>
        ${others ? `<label class="beat-check"><input type="checkbox" name="beat-everywhere" ${everywhere ? 'checked' : ''}><span>Also the ${others} other placement${others === 1 ? '' : 's'}</span></label>` : ''}
        <button type="button" data-beat="edit-stop" ${busy ? 'disabled' : ''}>${icon('close')}<span class="label-text">Stop editing</span></button>`
      : `<label class="beat-times">Times<input type="number" name="beat-repeats" min="1" max="${ARRANGE_LIMITS.repeats}" step="1" value="${repeats}" aria-label="How many times the loop is placed"></label>
        <button type="button" class="primary" data-beat="add" ${busy || !rings.length || blocked ? 'disabled' : ''} ${blocked ? 'aria-describedby="beat-blocked"' : ''}>${icon('add')}<span class="label-text">Add to Studio</span></button>`;
    const songEnd = editing ? '' : reach.extendBy
      ? `<p class="beat-reach extends" data-beat-reach="${reach.extendBy}">${icon('end')}<span>Song end ${escape(where(detail.project.beats))} → <strong>${escape(where(reach.songEnd))}</strong> · +${reach.extendBy} beat${reach.extendBy === 1 ? '' : 's'}, extended in the same edit</span></p>`
      : `<p class="beat-reach" data-beat-reach="0">${icon('end')}<span>Fits in the song; its end stays at ${escape(where(detail.project.beats))}</span></p>`;
    const done = added && added.project === detail.project.id
      ? `<p class="beat-added" data-beat-added>${escape(added.text)} <button type="button" data-beat="undo" ${busy ? 'disabled' : ''}>${icon('undo')}<span class="label-text">Undo</span></button>
        <button type="button" data-action="render-project">${icon('render')}<span class="label-text">Render the project</span></button></p>` : '';
    return `<section class="beat-arrange" data-beat-arrange aria-label="${editing ? 'Update the placed rhythm' : 'Add to Studio'}"><h3 class="beat-heading">Timeline</h3>
      ${stateMarkup(start)}
      <p class="beat-arrange-where" data-beat-placement>${icon('pin')}<span>${editing ? `Editing the rhythm placed at ${escape(where(start))}` : `From ${escape(where(start))} to ${escape(where(reach.end))} · ${c.bars} bar${c.bars === 1 ? '' : 's'} of ${escape(c.signature)}${repeats === 1 ? '' : ` × ${repeats}`}`}</span></p>
      ${songEnd}
      ${beatTrackMarkup()}
      ${rows ? `<ul class="beat-targets">${rows}</ul>` : '<p class="muted ui-note">Strike a step to add the rhythm.</p>'}
      ${blocked ? `<p class="beat-blocked ui-note" id="beat-blocked" data-beat-blocked>${escape(blocked)}</p>` : ''}
      <div class="beat-arrange-actions">${actions}</div>${done}</section>`;
  }
  function paintTransport() {
    const bar = host?.querySelector('[data-beat-transport]');
    if (!bar || !detail) return;
    const focused = bar.contains(document.activeElement);
    bar.innerHTML = transportMarkup();
    if (inputHost) paintInput();
    if (focused) bar.querySelector('[data-beat=play], [data-beat=stop]')?.focus({preventScroll: true});
  }
  function paint() {
    if (!host || !detail) return;
    const active = document.activeElement, keep = host.contains(active) ? {beat: active.dataset.beat, ring: active.dataset.ring ?? active.closest('.glyph-select')?.dataset.ring,
      step: active.dataset.step, name: active.name || active.closest('.glyph-select')?.dataset.glyphSelect, value: active.dataset.value, stroke: active.dataset.stroke} : null;
    const scroll = [...host.querySelectorAll('.beat-panel')].map(panel => panel.scrollTop);
    const looked = inspectedStep();
    host.innerHTML = `<div class="beat-maker" data-beat-maker data-tool="${tool}" ${compare || trial || shaping ? 'data-comparing' : ''}>
      ${rhythmMarkup()}
      <div class="beat-centre" data-beat-centre>${toolsMarkup()}${rhythmCircle()}</div>
      <section class="beat-panel beat-side" data-beat-side aria-label="Audition, the selected Part and arrangement">
        <div class="beat-transport" data-beat-transport role="group" aria-label="Audition">${transportMarkup()}</div>
        ${compare ? compareMarkup() : trial ? patternsMarkup() : shaping ? shapeMarkup(Math.min(cursor.ring, value.rings.length - 1)) : looked ? stepMarkup(looked) : settingsMarkup()}
        ${arrangeMarkup()}</section></div>`;
    host.querySelectorAll('.beat-panel').forEach((panel, i) => { panel.scrollTop = scroll[i] || 0; });
    painted = null;
    paintFrame();
    if (inputHost) paintInput();
    onRhythm();
    if (keep) {
      const target = keep.step !== undefined ? host.querySelector(`.beat-step[data-ring="${keep.ring}"][data-step="${keep.step}"]`)
        : keep.name ? host.querySelector(`[name="${keep.name}"]${keep.ring !== undefined ? `[data-ring="${keep.ring}"]` : ''}, [data-glyph-select="${keep.name}"]${keep.ring !== undefined ? `[data-ring="${keep.ring}"]` : ''} .glyph-select-button`)
        : host.querySelector(`[data-beat="${keep.beat}"]${keep.ring !== undefined ? `[data-ring="${keep.ring}"]` : ''}${keep.value !== undefined ? `[data-value="${CSS.escape(keep.value)}"]` : ''}${keep.stroke ? `[data-stroke="${keep.stroke}"]` : ''}:not([disabled])`)
          || host.querySelector('[data-beat=play], [data-beat=stop]');
      target?.focus({preventScroll: true});
    }
  }

  // ---- Events -----------------------------------------------------------------------------------------------
  function onClick(event) {
    if (swallowClick) { swallowClick = false; return; }
    const node = event.target.closest('.beat-step');
    if (node && host.contains(node)) {
      const i = Number(node.dataset.ring), s = Number(node.dataset.step);
      if (tool !== 'draw') clickStep(i, s);
      else if (!event.detail) applyStroke(i, s, event.shiftKey ? 'hold' : event.altKey ? 'accent' : stroke);
      return;
    }
    const target = event.target.closest('[data-beat]');
    if (!target || !host.contains(target)) return;
    const action = target.dataset.beat, index = Number(target.dataset.ring);
    if (action === 'play') void play();
    else if (action === 'compare') openCompare(index, target.classList.contains('beat-compare-hit') ? 'centre' : 'settings');
    else if (action === 'audition') void audition(target.dataset.value, target.dataset.stroke);
    else if (action === 'compare-apply') applyCompare();
    else if (action === 'compare-cancel') closeCompare();
    else if (action === 'shape') openShape(index);
    else if (action === 'shape-close') closeShape();
    else if (action === 'shape-listen') playWhole(index);
    else if (action === 'shape-reset') { setShape(index, null); changed(`Part ${index + 1} plays its original sound.`); }
    else if (action === 'patterns') openPatterns(index);
    else if (action === 'pattern') void tryPattern(target.dataset.value);
    else if (action === 'patterns-apply') applyPattern();
    else if (action === 'patterns-cancel') closePatterns();
    else if (action === 'pattern-undo') undoPattern(index);
    else if (action === 'add' || action === 'update') void addToArrangement();
    else if (action === 'use-sound') void useSound(value.rings[index].id, target.dataset.value);
    else if (action === 'choose-sound') openSoundList(index);
    else if (action === 'undo') void undo();
    else if (action === 'edit-stop') { stopEditing(); paint(); }
    else if (action === 'stop') stop();
    else if (action === 'stroke') { stroke = target.dataset.value; message = tool === 'draw' ? `Draw adds ${STROKE_LABELS[stroke]}.` : `Draw will add ${STROKE_LABELS[stroke]}; Select strikes empty steps with Hit or Accent.`; paint(); }
    else if (action === 'tool') setTool(target.dataset.value === 'draw' && tool !== 'draw' ? 'draw' : 'select');
    else if (action === 'step-undo') undoStep();
    else if (action === 'step-redo') redoStep();
    else if (action === 'step') inspect(index, Number(target.dataset.at));
    else if (action === 'step-cell') {
      const s = Number(target.dataset.at), cell = value.rings[index]?.cells[s];
      editStep(index, s, target.dataset.value === 'hit' && cell === 'accent' ? 'accent' : target.dataset.value);
    }
    else if (action === 'step-accent') { const s = Number(target.dataset.at); editStep(index, s, value.rings[index]?.cells[s] === 'accent' ? 'hit' : 'accent'); }
    else if (action === 'step-length') lengthen(index, Number(target.dataset.at), Number(target.dataset.value));
    else if (action === 'step-home') { const s = Number(target.dataset.at); slide(index, s, s); }
    else if (action === 'placement') setPlacement(index, target.dataset.value === 'free');
    else if (action === 'step-audition') auditionStep(index, Number(target.dataset.at));
    else if (action === 'preset') loadPreset(target.dataset.value);
    else if (action === 'division') setDivision(target.dataset.value, index);
    else if (action === 'ring') select(index);
    else if (action === 'details') toggleDetails(index);
    else if (action === 'clear') clearPart(index);
    else if (action === 'add-ring') addRing();
    else if (action === 'duplicate') duplicate(index);
    else if (action === 'remove') removeRing(index);
    else if (action === 'restore-ring') restoreRing();
    else if (action === 'mute') { setRing(index, {...value.rings[index], muted: !value.rings[index].muted}); changed(`Part ${index + 1} ${value.rings[index].muted ? 'muted' : 'sounds again'}.`); }
    else if (action === 'solo') { setRing(index, {...value.rings[index], soloed: !value.rings[index].soloed}); changed(`Part ${index + 1} ${value.rings[index].soloed ? 'soloed: only soloed Parts play in the audition' : 'no longer soloed'}.`); }
    else if (action === 'steps') { setRing(index, resize(value.rings[index], value.rings[index].steps + Number(target.dataset.value))); changed(`Part ${index + 1} has ${value.rings[index].steps} steps.`); }
  }
  function onInput(event) {
    const {shapeField, ring: at} = event.target.dataset, index = Number(at);
    if (!shapeField || !value.rings[index]) return;
    setShape(index, withControl(value.rings[index].shape, shapeField, event.target.value));
    paintShape();
  }
  function onChange(event) {
    const target = event.target, index = Number(target.dataset.ring);
    if (target.dataset.shapeField) changed(`Part ${index + 1}: ${shapeText(value.rings[index].shape)}.`);
    if (target.name === 'beat-steps') { setRing(index, resize(value.rings[index], target.value)); changed(`Part ${index + 1} has ${value.rings[index].steps} steps.`); }
    else if (target.name === 'beat-bars') { value = {...value, bars: Number(target.value)}; changed(`The loop is ${value.bars} bar${value.bars === 1 ? '' : 's'} long.`); }
    else if (target.name === 'beat-song') {
      withSong = target.checked;
      message = withSong ? 'The loop plays as a layer over the live song from the insertion point.' : 'The loop plays alone when the song is stopped.';
      if (playing() && !layered === withSong) { stop(); void play(); } else paint();
    }
    else if (target.name === 'beat-repeats') { repeats = Math.max(1, Math.min(ARRANGE_LIMITS.repeats, Math.round(Number(target.value)) || 1)); paint(); }
    else if (target.name === 'beat-everywhere') { everywhere = target.checked; paint(); }
  }
  function onPick({name, ring: at, value: chosen}) {
    const index = Number(at);
    if (name === 'beat-sound') void useSound(value.rings[index].id, chosen);
    else if (name === 'beat-kit-track') {
      kitTarget = chosen;
      paint();
    }
    else if (name === 'beat-track') {
      trackChoice.set(value.rings[index].id, chosen);
      const worn = detail?.presentation?.tracks?.[chosen]?.color;
      if (worn) setRing(index, {...value.rings[index], colour: worn});
      paint();
    }
  }
  function openSoundList(index) {
    if (shaping) { shaping = false; paint(); }
    if (cursor.ring !== index) select(index);
    const button = host.querySelector(`[data-glyph-select=beat-sound][data-ring="${index}"] .glyph-select-button`);
    button?.scrollIntoView({block: 'nearest'});
    button?.click();
  }
  function setDivision(wanted, at = cursor.ring) {
    const index = Math.min(Number.isInteger(at) ? at : cursor.ring, value.rings.length - 1), current = value.rings[index], c = cycle();
    if (divisionOf(current.steps, c.counts) === wanted) return;
    const {ring: next, refused} = swapDivision(current, c.counts);
    if (refused) { message = refused; paint(); return; }
    setRing(index, next);
    cursor = {ring: index, step: Math.min(cursor.step, next.steps - 1)};
    changed(`Part ${index + 1} is ${wanted}: ${next.steps} steps.`);
  }
  function closeCompare() {
    const index = compareIndex(), opener = compare?.opener;
    cancelCompare();
    paint();
    if (opener === 'centre') host?.querySelector('.beat-compare-hit')?.focus({preventScroll: true}); else focusOpener(index);
  }
  // In the drawer the arrow keys move between cells (Home and End along a row) and Esc closes it, the Part unchanged.
  function onCompareKey(event) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCompare(); return; }
    const cell = event.target.closest?.('[data-beat=audition]');
    if (!cell || event.ctrlKey || event.metaKey || event.altKey) return;
    const rows = [...host.querySelectorAll('[data-beat-compare] .beat-compare-row')], row = rows.indexOf(cell.closest('.beat-compare-row')), column = STROKES.indexOf(cell.dataset.stroke);
    const at = (r, c) => rows[Math.max(0, Math.min(rows.length - 1, r))]?.querySelector(`[data-beat=audition][data-stroke="${STROKES[Math.max(0, Math.min(STROKES.length - 1, c))]}"]`);
    const next = {ArrowRight: () => at(row, column + 1), ArrowLeft: () => at(row, column - 1), ArrowDown: () => at(row + 1, column), ArrowUp: () => at(row - 1, column),
      Home: () => at(row, 0), End: () => at(row, STROKES.length - 1)}[event.key];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    const target = next();
    if (target) focusCell(target.dataset.value, target.dataset.stroke);
  }
  function onKey(event) {
    if (gesture && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelGesture(); return; }
    if (event.key === 'Escape' && details && event.target.closest?.('[data-beat-part-details]')) {
      event.preventDefault(); event.stopPropagation();
      const index = value.rings.findIndex(r => r.id === details);
      details = null;
      paint();
      host.querySelector(`[data-beat=details][data-ring="${index}"]`)?.focus({preventScroll: true});
      return;
    }
    if (event.key === 'Escape' && inspectedStep() && event.target.closest?.('.beat-step, [data-beat-step-inspector]')) {
      event.preventDefault(); event.stopPropagation();
      inspected = null;
      message = `Part ${cursor.ring + 1} is selected.`;
      paint();
      host.querySelector(`.beat-step[data-ring="${cursor.ring}"][data-step="${cursor.step}"]`)?.focus({preventScroll: true});
      return;
    }
    if (shaping && event.key === 'Escape' && event.target.closest?.('[data-beat-shape]')) { event.preventDefault(); event.stopPropagation(); closeShape(); return; }
    if (compare && (event.key === 'Escape' || event.target.closest?.('[data-beat-compare]'))) { onCompareKey(event); return; }
    if (trial && (event.key === 'Escape' || event.target.closest?.('[data-beat-patterns]'))) { onPatternsKey(event); return; }
    if (event.target.matches?.('.beat-compare-hit') && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.stopPropagation(); openCompare(Number(event.target.dataset.ring), 'centre'); return; }
    if ((event.key === 'Delete' || event.key === 'Backspace') && event.target.matches?.('.beat-ring-pick') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      if (value.rings.length <= 1) { message = 'The last Part stays.'; paint(); return; }
      removeRing(Number(event.target.dataset.ring));
      host.querySelector(`[data-beat=ring][data-ring="${cursor.ring}"]`)?.focus({preventScroll: true});
      return;
    }
    const node = event.target.closest?.('.beat-step');
    if (!node || !host.contains(node) || event.ctrlKey || event.metaKey) return;
    const rings = shownRings(), i = Number(node.dataset.ring), s = Number(node.dataset.step), r = rings[i];
    const move = (ringIndex, stepIndex) => {
      const otherRing = ringIndex !== cursor.ring;
      if (tool === 'select') inspect(ringIndex, stepIndex);
      else { cursor = {ring: ringIndex, step: stepIndex}; if (otherRing) paint(); }
      host.querySelectorAll('.beat-step[tabindex="0"]').forEach(n => n.setAttribute('tabindex', '-1'));
      const next = host.querySelector(`.beat-step[data-ring="${ringIndex}"][data-step="${stepIndex}"]`);
      next?.setAttribute('tabindex', '0');
      next?.focus({preventScroll: true});
    };
    const across = direction => {
      const j = i + direction;
      if (j < 0 || j >= rings.length) return;
      move(j, Math.min(rings[j].steps - 1, Math.round(s / r.steps * rings[j].steps)));
    };
    if (event.altKey && tool === 'select' && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault(); event.stopPropagation();
      nudge(i, s, event.key === 'ArrowRight' ? 1 : -1);
      host.querySelector(`.beat-step[data-ring="${cursor.ring}"][data-step="${cursor.step}"]`)?.focus({preventScroll: true});
      return;
    }
    const keys = {
      ArrowRight: () => move(i, (s + 1) % r.steps), ArrowLeft: () => move(i, (s - 1 + r.steps) % r.steps),
      ArrowUp: () => across(1), ArrowDown: () => across(-1), Home: () => move(i, 0), End: () => move(i, r.steps - 1),
      Enter: () => tool === 'draw' ? applyStroke(i, s) : clickStep(i, s), ' ': () => tool === 'draw' ? applyStroke(i, s) : clickStep(i, s),
      Delete: () => editStep(i, s, 'rest'), Backspace: () => editStep(i, s, 'rest'),
    };
    const action = keys[event.key];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  const LISTENERS = [['click', onClick], ['input', onInput], ['change', onChange], ['keydown', onKey], ['pointerdown', onPointerDown], ['pointermove', onPointerMove],
    ['pointerup', onPointerUp], ['pointercancel', onPointerCancel]];
  function listen(node, on) { for (const [name, handler] of LISTENERS) node?.[on ? 'addEventListener' : 'removeEventListener'](name, handler); }

  return {
    async mount(next, nextDetail, {input: nextInput = null} = {}) {
      if (nextInput !== inputHost) { if (inputHost && !nextInput) input.unmount(); inputHost = nextInput; inputShape = ''; if (inputHost) input.mount(inputHost); }
      if (host !== next) {
        listen(host, false);
        detachSelects?.();
        host = next;
        listen(host, true);
        detachSelects = attachGlyphSelects(host, onPick);
      }
      adopt(nextDetail);
      paint();
      await loadLibrary();
      await prepareChosen();
    },
    setDetail(next) { adopt(next); edited(); paint(); },
    // The + menu (target: '' or 'track:ID' for the first Part) or a placed rhythm's Clip (edit: its id).
    begin({target: chosen = '', edit = null} = {}) {
      cancelCompare('');
      cancelPatterns('');
      if (edit) {
        if (!detail || !reopen(detail.project, edit)) { paint(); return; }
        added = null;
        message = `Editing the rhythm placed at ${where(editing.start)}: Update writes the next revision of its Patterns.`;
        edited();
        void prepareChosen();
      } else {
        if (editing) stopEditing('');
        const track = chosen.startsWith('track:') ? chosen.slice(6) : '';
        const beatTrack = Boolean(track && detail && isKitTrack(detail.project, track));
        target = beatTrack ? '' : track;
        kitTarget = beatTrack ? track : '';
        trackChoice.clear();
      }
      paint();
    },
    // The rhythm as the dock's Draft lane shows it: from its origin for every placement, or null when nothing sounds.
    draft() {
      if (!detail || editing || !soundingRings(value).length) return null;
      const c = cycle(), reach = placementReach({beats: c.beats, anchor: origin(), arrangement: detail.project.beats, repeats, songEnd: songEndOf(detail.project)});
      return {start: reach.start, end: reach.end, rings: soundingRings(value).length, repeats, bars: c.bars, signature: c.signature, extendBy: reach.extendBy, endLabel: where(reach.songEnd)};
    },
    anchorChanged() { if (!host) return; edited(); paint(); },
    // Leaving the tool stops the loop and frees the transport and the decoded sounds; the rhythm stays in this page.
    unmount() {
      endCompare();
      trial = null;
      if (layered) leaveSong();
      if (player) { transport.release(); player = null; }
      stopFrames();
      if (inputHost) { input.unmount(); inputHost = null; inputShape = ''; }
      for (const voice of played) voice.stop(pageContext().currentTime);
      played.clear();
      skipped.clear();
      clearTimeout(shapeTimer);
      for (const entry of sounds.values()) entry.handle?.release();
      sounds.clear();
      shapedHeard.clear();
      gesture = null;
      if (host) { listen(host, false); host.innerHTML = ''; }
      detachSelects?.();
      detachSelects = null;
      host = null;
    },
    probe: Object.freeze({
      rhythm: () => JSON.parse(JSON.stringify(value)),
      timing: () => detail ? timing() : null,
      player: () => player?.report() ?? null,
      playing,
      origin: () => player?.origin ?? null,
      context: () => player?.context ?? null,
      output: () => player?.output ?? null,
      sounds: () => [...sounds].map(([id, entry]) => ({id, state: entry.state, name: entry.name, sha256: entry.sha256 || null})),
      choices: () => Object.fromEntries(choices),
      phase: () => phase(),
      editing: () => editing && {...editing, origins: [...origins].map(([ring, o]) => ({ring, clip: o.clip, pattern: o.pattern, revision: o.revision, others: [...o.others]}))},
      added: () => added && {...added},
      song: () => ({chosen: withSong, layered: layered && {...layered}, hidden: hiddenClips()}),
      targets: () => value.rings.map((r, i) => ({ring: i, track: detail ? chosenTrack(r, i) : '', sound: choices.get(r.id) || ''})),
      beatTrack: () => editing?.kit?.track ?? kitTarget,
      cursor: () => ({...cursor}),
      kinds: () => value.rings.map(r => ringKind(r).id),
      shape: index => ({open: shaping, shape: shapeOf(index), buffer: soundBuffer(index, choices.get(value.rings[index]?.id))?.buffer ?? null, heard: shapedHeard.get(value.rings[index]?.id)?.name ?? null, status: shapeStatus}),
      compare: () => compare && {ring: compareIndex(), original: compare.original, sound: compare.sound, heard: compare.heard, stroke: compare.stroke, status: compare.status, silence: compare.silence},
      heard: () => JSON.parse(JSON.stringify(heardValue())),
      demo: () => demo && {stroke: demo.stroke, sound: demo.sound, ring: demo.ring, strokes: demo.strokes, seconds: demo.ends - demo.when},
      stroke: () => stroke,
      tool: () => tool,
      details: () => details ? value.rings.findIndex(r => r.id === details) : null,
      inspected: () => inspectedStep(),
      gesture: () => gesture && {ring: value.rings.findIndex(r => r.id === gesture.ring), action: gesture.action, cell: gesture.cell, visited: [...(gesture.visited || [])]},
      stepHistory: () => ({undo: stepEdits.map(e => ({ring: value.rings.findIndex(r => r.id === e.ring), changes: e.changes, text: e.text})), redo: redone.length}),
      patterns: () => trial && {ring: trialIndex(), pattern: trial.pattern, started: trial.started, status: trial.status,
        options: ringPatterns(value.rings[trialIndex()], cycle()).map(p => ({id: p.id, steps: p.ring?.steps ?? null, refused: p.refused || ''}))},
      input: () => ({...Object.fromEntries(Object.entries(input.probe).map(([name, fn]) => [name, fn()])), recording, skipped: [...skipped], struck: struck.map(hit => ({...hit}))}),
      patternUndo: () => patternUndo && {ring: value.rings.findIndex(r => r.id === patternUndo.ring), label: patternUndo.label, undoable: undoable(value.rings.findIndex(r => r.id === patternUndo.ring))},
    }),
  };
}
