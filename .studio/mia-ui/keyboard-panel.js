// SPDX-License-Identifier: GPL-3.0-or-later
// Studio → Keyboard (#37): play notes and chords from the artist's LYNX v4 (the built-in layout, mia-ui/lynx-v4-layout.js), hear
// them at once from a small audition synthesizer on this device, and capture a performed idea into editable notes.
//
// Musical keys are captured only while musical mode is explicitly on. Text fields, browser and system shortcuts
// (any key with Ctrl, Alt or Meta) and keys the profile does not use keep their normal behaviour; Escape always
// leaves musical mode and releases every note. Losing focus, hiding the page, leaving the workspace, changing the
// transport's source and "All notes off" release everything. Auditioning never writes: only "Add notes" applies one
// exact-revision composition batch (one revision, one undo step). Controller settings, calibrations and imported
// keymaps are browser-local preferences and never reach the score or the server.
import {escape, icon, preference, remember} from '/ui.js';
import {DEFAULT_SETTINGS, DYNAMICS, FALLBACK_SCALES, CHROMATIC, RESERVED_CODES, REGISTERS, codeLabel,
  diagnose, survey, vilBinding, applyControl, chordHands, createNoteState, noteName, chordName,
  tonalChoices, rootNames, scaleNotes} from '/keyboard-model.js';
import {LYNX_V4} from '/lynx-v4-layout.js';
import {editable, bindLayout, musicalKey, keyDiagram, handTonic, playableKeys, paintTonalAxis} from '/keyboard-surface.js';
import {createAudition, referenceSound} from '/keyboard-audition.js';
import {createSoundLibrary} from '/live-instrument.js';
import {MAX_CAPTURE_NOTES, MAX_CAPTURE_SECONDS, createRecorder, performedNotes, placedNotes, noteRequests, buildCapturePlan} from '/keyboard-capture.js';
import {createTake, createTakeEditor, edited} from '/keyboard-take-view.js';
import {songReach} from '/musical-time.js';
// The Track and Instrument choice is shared with Melody to notes; it loads with the first capture, so opening the
// app never fetches Sample Lab's melody modules.
let targetModule = null;
const loadTargets = () => (targetModule ??= import('/melody-plan.js'));

const SNAPS = [['', 'Performed timing (no snapping)'], ['1/16', 'Snap to 1/16'], ['1/8', 'Snap to 1/8'], ['1/8T', 'Snap to 1/8 triplets'], ['beat', 'Snap to beats']];
const DIVISION_BEATS = {'1/16': 0.25, '1/8': 0.5, '1/8T': 1 / 3, beat: 1};
const CONTROL_LABELS = {sustain: 'Sus', 'octave-down': 'Oct−', 'octave-up': 'Oct+', 'register-down': 'Reg−', 'register-up': 'Reg+',
  'dynamics-down': 'Dyn−', 'dynamics-up': 'Dyn+'};
const CONTROL_NAMES = {sustain: 'Sustain (hold)', 'octave-down': 'Octave down', 'octave-up': 'Octave up', 'register-down': 'Register down',
  'register-up': 'Register up', 'dynamics-down': 'Softer', 'dynamics-up': 'Louder'};
const ZOOMS = [1, 1.25, 1.5];
// What a switch that sends no readable key shows in place of its host key, and its name.
const EMIT_SHORT = {none: '—', mouse: 'mouse', layer: 'layer', modifier: 'mod', modified: 'mod+', custom: 'custom', unknown: '?'};
const EMIT_NAMES = {key: 'a readable key', none: 'nothing', mouse: 'a mouse button', layer: 'a layer change', modifier: 'a modifier',
  modified: 'a key with a modifier held', custom: 'a keyboard-specific keycode', unknown: 'an unrecognised keycode', reserved: 'a reserved key'};
// An icon beside a visible label (ui.js iconButton), for this panel's own data-kb actions.
const kbButton = (glyph, label, action, {cls = '', pressed = null, title = '', value = ''} = {}) =>
  `<button type="button" class="${cls}" data-kb="${action}"${value ? ` data-value="${escape(value)}"` : ''}${pressed == null ? '' : ` aria-pressed="${pressed}"`}${title ? ` title="${escape(title)}"` : ''}>${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`;
// A compact icon-only tool: its name is the accessible name and the tooltip.
const kbTool = (glyph, label, action, value = '', disabled = false) =>
  `<button type="button" class="icon-only" data-kb="${action}"${value ? ` data-value="${escape(value)}"` : ''} aria-label="${escape(label)}" title="${escape(label)}"${disabled ? ' disabled' : ''}>${icon(glyph)}</button>`;
const short = sha => (sha || '').slice(0, 10);
const stamp = () => new Date().toTimeString().slice(0, 5);
// Musical-mode key handling, the binding and the diagram are the shared playable surface (keyboard-surface.js), which
// the Academy (issue 108) mounts too.

// An authored key label such as "D minor", "Bb major" or "F#m" (tools/music_theory/keys.py parse_key), for an
// optional "use the project key" choice that never writes the project.
export function parseKeyLabel(text) {
  const match = /^\s*([A-Ga-g])(bb|b|##|#|♭|♯)?\s*(major|minor|maj|min|m|M)?\s*$/.exec(text || '');
  if (!match) return null;
  const base = {C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11}[match[1].toUpperCase()];
  const shift = {b: -1, '♭': -1, bb: -2, '#': 1, '♯': 1, '##': 2}[match[2]] || 0;
  const word = match[3];
  const minor = word == null ? match[1] === match[1].toLowerCase() : ['minor', 'min', 'm'].includes(word);
  return {root: (base + shift + 12) % 12, scale: minor ? 'natural-minor' : 'major'};
}

// The part of a composition that decides where seconds fall (#66): a synchronized capture remembers it.
export const timingKey = project => JSON.stringify([project?.tempo, project?.meter, project?.time?.tempo || null, project?.time?.meter || null, project?.time?.pickup || 0]);

export function createKeyboardPanel({op, notice, refresh, transport, revealInspector = async () => {}}) {
  let container = null, detail = null, enabled = false, scales = FALLBACK_SCALES, scaleSource = 'fallback', hostLabels = new Map();
  let settings = {...DEFAULT_SETTINGS, ...preference('keyboard-settings', {})};
  // The artist's own keyboard is the only profile: the LYNX v4 with the LYNXtone mapping.
  const profileId = `lynxtone-${LYNX_V4.id}`;
  let calibrations = preference('keyboard-calibration', {}) || {};
  // Where a layout's binding came from and what each unreadable switch sends ({layoutId: {source, layer, emits}}),
  // from an imported Vial keymap. Browser-local, like the calibration it accompanies.
  let bindingNotes = preference('keyboard-binding-notes', {}) || {};
  let zoom = Math.max(0, ZOOMS.indexOf(preference('keyboard-zoom', 1)));
  const sidesOpen = new Set([].concat(preference('keyboard-sides', [])).filter(side => side === 'play' || side === 'sound'));
  let selected = null;                    // the switch last pressed or clicked, shown in the inspector
  let inspectorEl = null;
  let calibrating = null;                 // {keys: [...ids], index}
  let message = '', alert = false, profile = null, mapped = null, codeToKey = new Map(), bound = new Map();
  // The hand whose register the Tonal Axis starts from: the hand that began what sounds now, so a two-hand chord keeps one axis.
  let axisHand = 'right', lastAxis = null;
  const pressedKeys = new Map();          // source → layout key id (for highlighting)
  const controlSources = new Map();       // source → control held (sustain)
  const struck = new Map();
  const chordTones = new Map();
  const audition = createAudition({gain: preference('keyboard-gain', 0.5)});
  // The sound the keys play (#58, #59): the reference tone, or an actual sampled or native Graph Instrument prepared on a
  // deliberate choice (a graph sound with transient parameter values is its own identity).
  const sounds = createSoundLibrary({op});
  const soundOf = identity => !identity || identity.kind === 'reference' ? referenceSound : sounds.forIdentity(identity);
  let picker = {listing: null, loading: null, error: '', open: false, query: '', preparing: null, note: '', project: null};
  const recorder = createRecorder();
  let targets = null;
  // The capture is a take (keyboard-take-view.js): recorded events, performed notes and a page-local edit draft. Each
  // project keeps its own take, prepared notes and placement while this page is open.
  let capture = null, captureId = 0, plan = null, added = null, placement = {target: '', anchor: 0, snap: '', sustain: 'sounding', extend: true, name: '', source: 'edited'};
  const projectTakes = new Map();
  let capturedNotes = 0;
  // Arrangement's creative dock (#65) shows the draft at its insertion point: it observes the capture, its edits and
  // the placement, and sets the anchor from the arrangement. Observing never writes and makes no request.
  const observers = new Set();
  let embedded = false;
  const notify = () => { for (const fn of observers) { try { fn(); } catch (error) { console.error(error); } } };
  // Instrument variations of a capture (#60): live reconstructions use the same sound library (prepared once on a
  // deliberate choice); offline realizations are Core's melody audition, the production engines on a detached copy.
  let lastUse = '';
  const realizer = {
    listing: async () => { await loadInstruments(); if (picker.error) throw new Error(picker.error.replace(/^The Instruments could not be read: /, '')); return picker.listing; },
    busy: () => picker.preparing ? `wait until ${picker.preparing.row.name} is prepared for the keys, then choose Prepare` : recorder.recording ? 'stop the capture first' : '',
    live: async row => {
      const result = await sounds.prepare(detail.project.id, row, {context: audition.open()});
      prepared.set(row.digest, result.sound.identity.key);
      return result.sound;
    },
    offline: async (row, notes) => {
      const result = await op('melody_audition', {project_id: detail.project.id, instrument: {source: row.source, id: row.id}, expected: row.digest,
        notes: notes.map(n => ({key: n.key, onset: n.onset, offset: Math.max(n.end, n.onset + 0.001), velocity: n.velocity}))});
      const response = await fetch('/audio?' + new URLSearchParams(result.audio));
      if (!response.ok) throw new Error('the realized audio could not be read');
      const bytes = await response.arrayBuffer();
      const decoded = await new OfflineAudioContext(result.channels, 1, result.sample_rate).decodeAudioData(bytes);
      return {result, sampleRate: decoded.sampleRate, channels: Array.from({length: decoded.numberOfChannels}, (_, c) => decoded.getChannelData(c).slice())};
    },
    pinned: () => pinSounds(),
  };
  const adder = {
    state: () => {
      if (!capture?.present.notes.length || recorder.recording) return {disabled: true};
      if (added?.capture === capture.id && added.rev === capture.present.rev) return {label: 'Added', disabled: true, title: `Added ${added.events} notes to ${added.target}`};
      if (!detail || detail.protected || detail.project.schema_version !== 2) return {disabled: true, title: 'Adding needs an editable v2 project'};
      return {};
    },
    run: () => void busy(quickAdd),
  };
  const editor = createTakeEditor({transport, notice, soundFor: soundOf, realizer, adder,
    onEdit: () => { if (plan) { plan = null; say('The notes changed: prepare them again to add them.', true); drawStatus(); } drawTransfer(); },
    onRealization: () => {
      if (plan) { plan = null; say('The chosen realization changed: prepare the notes again to add them.', true); drawStatus(); }
      const use = editor.realization(), chosen = `${capture?.id}:${use.id || 'capture'}`;
      // Choosing a project Instrument's variation for Studio makes a new Track playing it the default target (an
      // existing route); a later change of its state never overrides the target the artist chose.
      if (chosen !== lastUse) {
        lastUse = chosen;
        if (use.kind === 'variation' && use.row.source === 'project') placement.target = `instrument:${use.row.instrument_id}`;
      }
      drawTransfer();
    }});
  window.addEventListener('beforeunload', event => {
    if ([capture, ...[...projectTakes.values()].map(item => item.capture)].some(item => edited(item))) { event.preventDefault(); event.returnValue = ''; }
  });

  // Synchronized overdubbing (#66) listens to what is played (tap) and places it on its own clock; while it captures,
  // it locks the sound and this panel's own capture (`external` names why).
  const taps = new Set();
  let external = '';
  const tapped = event => { for (const fn of taps) { try { fn(event); } catch (error) { console.error(error); } } };
  const sink = {
    on(note) {
      audition.on(note, note.at);
      tapped({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at: note.at});
      if (recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at: note.at}) && ++capturedNotes >= MAX_CAPTURE_NOTES) limitStop(`Capture stopped at its limit of ${MAX_CAPTURE_NOTES} notes`);
    },
    off(note) { audition.off(note); tapped({type: 'off', id: note.id, at: note.at}); recorder.record({type: 'off', id: note.id, at: note.at}); },
    sustain(down, at) { tapped({type: 'sustain', down, at}); recorder.record({type: 'sustain', down, at}); },
  };
  const notes = createNoteState(sink);
  const now = () => performance.now();

  // ---- Profiles ----------------------------------------------------------------------------------------------
  const PROFILE = {id: profileId, name: `LYNXtone · ${LYNX_V4.name}`, layout: LYNX_V4, mapping: 'lynxtone'};
  function remap() {
    profile = PROFILE;
    ({mapped, bound, codeToKey} = bindLayout(profile.layout, {...settings, mapping: profile.mapping}, scales, calibrations[profile.layout.id] || {}));
  }
  const velocity = () => DYNAMICS[settings.dynamics][1];
  const save = () => remember('keyboard-settings', settings);

  // ---- Musical mode and input --------------------------------------------------------------------------------
  function enable() {
    if (enabled) return;
    enabled = true;
    document.body.classList.add('musical-keys');
    say('Musical keys are on. Press Esc to leave; text fields and shortcuts keep working.');
    draw();
    container?.querySelector('[data-kb-surface]')?.focus({preventScroll: true});
  }
  function say(text, isAlert = false) { message = text; alert = isAlert; }
  function disable(text = 'Musical keys are off. All notes were released.') {
    const released = release('mode');
    enabled = false;
    document.body.classList.remove('musical-keys');
    say(text + (released ? ` (${released} released)` : ''));
    draw();
  }
  function forgetPresses() {
    for (const map of [pressedKeys, controlSources, struck, chordTones]) map.clear();
  }
  // All notes off: every held and sustained note ends now; nothing keeps sounding.
  function release(reason = 'panic') {
    const count = notes.panic(now());
    forgetPresses();
    audition.allOff();
    if (reason !== 'mode' && container) paintHeld();
    return count;
  }

  function onKeyDown(event) {
    if (!container?.isConnected) return;
    if (calibrating) { calibrateKey(event); return; }
    if (!enabled) return;
    // The capture timeline has its own editing keys.
    const key = musicalKey(event, {codeToKey, mapped}, {ignore: target => target?.closest?.('[data-take-scroll]')});
    if (key.kind === 'escape') { event.preventDefault(); event.stopImmediatePropagation(); disable(); return; }
    if (key.kind === 'meta') {
      // A system shortcut can swallow later key-ups (notably with Meta), so held notes are released first.
      if (notes.held.length) { release('modifier'); say('Notes released: the Meta key can hide key releases.', true); drawStatus(); }
      return;
    }
    if (key.kind !== 'key') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key.repeat) return;                      // auto-repeat is never a new note
    press(`k:${event.code}`, key.id, key.action, event.timeStamp || now());
  }
  function onKeyUp(event) {
    if (!enabled || calibrating) return;
    const source = `k:${event.code}`;
    if (!pressedKeys.has(source) && !controlSources.has(source)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    lift(source, event.timeStamp || now());
  }
  function press(source, id, action, at) {
    if (selected !== id) { selected = id; queueMicrotask(paintSelected); }
    if (action.type === 'note') {
      if (!notes.held.length && !notes.sustained.length) axisHand = profile.layout.keys.find(k => k.id === id)?.hand || axisHand;
      strike(source, action, at);
      pressedKeys.set(source, id);
    } else if (action.control === 'sustain') {
      controlSources.set(source, 'sustain');
      pressedKeys.set(source, id);
      notes.setSustain(true, at);
    } else {
      // Register, octave and dynamics change the mapping of the next presses; held notes keep their pitch.
      settings = applyControl(settings, action);
      save();
      drawKeys();
      return;
    }
    paintHeld();
  }
  function strike(source, action, at) {
    const keys = action.chord?.keys || [action.key];
    const voices = keys.map((_, i) => (i ? `${source}#${i}` : source));
    for (const stray of struck.get(source)?.voices.slice(keys.length) || []) letGo(stray, at);
    struck.set(source, {voices, chord: action.chord?.name || ''});
    keys.forEach((key, i) => {
      const note = notes.press(voices[i], key, velocity(), at);
      if (action.chord) chordTones.set(note.id, action.hand);
    });
  }
  function letGo(voice, at) {
    const note = notes.release(voice, at);
    if (note) { tapped({type: 'release', id: note.id, at}); recorder.record({type: 'release', id: note.id, at}); }
  }
  function lift(source, at) {
    const control = controlSources.get(source);
    if (control === 'sustain') { controlSources.delete(source); notes.setSustain(false, at); }
    else {
      for (const voice of struck.get(source)?.voices || []) letGo(voice, at);
      struck.delete(source);
    }
    pressedKeys.delete(source);
    paintHeld();
  }
  const onBlur = () => { if (notes.held.length || notes.sustained.length) { release('focus'); say('Focus left the page: all notes were released.', true); drawStatus(); } };
  const onVisibility = () => { if (document.hidden) onBlur(); };

  // ---- Calibration -------------------------------------------------------------------------------------------
  function usedKeys() {
    const order = {home: 0, reach: 1, lower: 2};
    return profile.layout.keys.filter(k => mapped.actions.has(k.id))
      .sort((a, b) => (a.hand || '').localeCompare(b.hand || '') || (order[a.role] ?? 3) - (order[b.role] ?? 3) || (a.comfort ?? 0) - (b.comfort ?? 0))
      .map(k => k.id);
  }
  function startCalibration(from) {
    release('calibrate');
    const keys = usedKeys();
    calibrating = {keys, index: Math.max(0, keys.indexOf(from))};
    say('');
    draw();
  }
  function calibrateKey(event) {
    if (editable(event.target)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.code === 'Escape') { calibrating = null; say('Calibration ended.'); draw(); return; }
    const id = calibrating.keys[calibrating.index];
    if (RESERVED_CODES.has(event.code)) { say(`${event.code} is reserved (shortcuts, focus or leaving musical keys) and cannot play a note. Choose another key or Skip.`, true); drawStatus(); return; }
    assign(id, event.code);
    advance();
  }
  function assign(id, code) {
    const layout = profile.layout.id;
    calibrations = {...calibrations, [layout]: {...(calibrations[layout] || {}), [id]: code}};
    remember('keyboard-calibration', calibrations);
    remap();
  }
  function advance() {
    calibrating.index++;
    if (calibrating.index >= calibrating.keys.length) { calibrating = null; say('Calibration complete. Check the diagnostics below.'); }
    draw();
  }

  // ---- Capture -----------------------------------------------------------------------------------------------
  // Capturing again or discarding never silently loses an edited draft: the editor asks first.
  function startCapture({confirmed = false} = {}) {
    if (external) { say(external, true); drawStatus(); return; }
    if (!confirmed && edited(capture)) {
      editor.confirm({kind: 'replace', text: 'Capture again replaces this capture and its edited notes (they were not added).', yes: 'Replace and capture', no: 'Keep editing',
        noText: 'The edited capture is kept.', onYes: () => startCapture({confirmed: true})});
      return;
    }
    editor.pause();
    // The capture is played on one sound: a preparation still running is cancelled, and the choice is locked until Stop.
    if (sounds.cancel()) { picker.preparing = null; picker.note = `Preparation cancelled: the capture plays on ${soundName()}.`; }
    const at = now();
    recorder.start(at);
    recorder.sound = {...audition.sound.identity, family: audition.sound.family};
    pinSounds();
    capturedNotes = 0;
    capture = null; plan = null; added = null;
    // Notes already sounding when the capture starts begin at its start.
    for (const note of [...notes.held, ...notes.sustained]) recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at});
    if (notes.sustain) recorder.record({type: 'sustain', down: true, at});
    say('Capturing. Play your idea; Stop when it is done. Nothing is written while you play.');
    if (!enabled) enable(); else draw();
  }
  // Stop: notes still held or sustained end at Stop (they are reported), and the capture editor opens below.
  function stopCapture() {
    if (!recorder.recording) return;
    recorder.stop(now());
    const length = recorder.length, events = recorder.events, performed = performedNotes(events, length);
    const extended = performed.notes.filter(n => n.end - n.release > 1e-6).length;
    capture = createTake({id: ++captureId, events, length, performed: performed.notes, sound: recorder.sound,
      report: {pedal: performed.pedal, heldAtStop: performed.heldAtStop, extended, unsupported: ['key pressure and release velocity (computer keys are binary)']}});
    placement.source = 'edited';
    alert = false;
    message = capture.original.notes.length ? `Captured ${capture.original.notes.length} notes in ${length.toFixed(2)} s. Listen, edit them below, then prepare them for the project.`
      : 'The capture has no notes. Nothing was written.';
    draw();
    container?.querySelector('[data-kb-take]')?.scrollIntoView({block: 'nearest'});
  }
  // A limit ends the capture (keeping what was played) and says so; it is not an error of the performance.
  function limitStop(text) {
    if (!recorder.recording) return;
    stopCapture();
    say(`${text}. ${capture?.original.notes.length || 0} notes were kept; capture again to continue the idea.`);
    drawStatus();
  }
  function discardCapture({confirmed = false} = {}) {
    if (!confirmed && edited(capture)) {
      editor.confirm({kind: 'discard', text: 'Discard this capture and its edited notes? They were not added and cannot be recovered.', yes: 'Discard', no: 'Keep',
        noText: 'The capture is kept.', onYes: () => discardCapture({confirmed: true})});
      return;
    }
    editor.pause(); recorder.clear(); capture = null; plan = null; say('Capture discarded. Nothing was written.'); draw();
  }
  // The notes a plan places: the edited draft (default) or, when explicitly chosen, the notes as played.
  const sourceNotes = () => capture ? placedNotes(placement.source === 'original' ? capture.original.notes : capture.present.notes, placement.sustain) : [];

  async function prepare(values) {
    plan = null; added = null;
    if (!capture?.original.notes.length) throw new Error('Capture an idea first.');
    placement = {target: values.target, anchor: Number(values.anchor), snap: values.snap, sustain: values.sustain, extend: values.extend === 'on',
      name: (values.name || '').trim() || `Keyboard idea ${stamp()}`, source: values.source === 'original' ? 'original' : 'edited'};
    const use = editor.realization(capture), rev = capture.present.rev;
    let chosen = sourceNotes();
    if (!chosen.length) throw new Error('The chosen notes are empty: restore or undo an edit, or choose the original capture.');
    // A variation's octave and dynamics are written into the notes (the effective performance that was auditioned).
    let shifted = 0;
    if (use.kind === 'variation' && (use.octave || use.velocity)) {
      const before = chosen.length;
      chosen = chosen.map(n => ({...n, key: n.key + 12 * use.octave, velocity: use.velocity ?? n.velocity})).filter(n => n.key >= 0 && n.key <= 127).map((n, index) => ({...n, index}));
      shifted = before - chosen.length;
      if (!chosen.length) throw new Error(`Every note lies outside the MIDI keys after ${use.name}'s octave shift.`);
    }
    detail = await op('composition_inspect', {project_id: detail.project.id});
    const revision = detail.revision;
    if (detail.protected || detail.project.schema_version !== 2) throw new Error('Use an editable v2 project to add notes.');
    const [kind, id] = placement.target.split(':');
    if (!id) throw new Error('Choose a Track or an Instrument.');
    const project_id = detail.project.id;
    const [anchor] = (await op('time_convert', {project_id, revision, positions: [{beat: placement.anchor}]})).positions;
    const converted = (await op('time_convert', {project_id, revision, positions: noteRequests(chosen, anchor.seconds)})).positions;
    let beats = converted.map(p => p.beat);
    if (placement.snap) beats = (await op('time_snap', {project_id, revision, positions: beats, division: placement.snap, mode: 'nearest'})).positions;
    const pairs = chosen.map((_, i) => [beats[2 * i], beats[2 * i + 1]]);
    const track = detail.project.tracks.find(t => t.id === id), instrument = detail.project.instruments.find(i => i.id === id);
    const report = capture.report;
    const description = `Performed on the ${profile.name} in Mia's Keyboard workspace; `
      + (placement.source === 'edited' && edited(capture) ? 'edited in the capture editor; ' : '')
      + (placement.snap ? `snapped to ${placement.snap}` : 'performed timing kept')
      + (report.pedal ? (placement.sustain === 'keys' ? '; sustain pedal not written (key lengths)' : '; sustain written as longer notes') : '')
      + (use.kind === 'variation' ? `; realized as ${use.name} on ${use.row.name}${use.octave ? `, octave ${use.octave > 0 ? '+' : ''}${use.octave}` : ''}${use.velocity ? `, velocity ${use.velocity}` : ''}` : '')
      + '; velocities from named dynamics, not touch.';
    const built = buildCapturePlan({notes: chosen, beats: pairs, anchor: placement.anchor, minimum: DIVISION_BEATS[placement.snap] || 1 / 16,
      arrangement: detail.project.beats, extend: placement.extend, songEnd: end => songReach(detail.project, end).songEnd, name: placement.name, description,
      target: kind === 'track' ? {track: id} : {instrument: id, trackName: placement.name}});
    if (capture.present.rev !== rev) throw new Error('The notes changed while preparing. Prepare them again.');
    // What was auditioned and what will play, stated before Add; nothing is substituted or registered implicitly.
    const plays = kind === 'track' ? track?.instrument : id, playsName = detail.project.instruments.find(i => i.id === plays)?.name || plays;
    const warnings = [];
    let heard;
    if (use.kind === 'variation') {
      const row = use.row;
      heard = `${use.name}: ${row.name}, ${use.mode === 'offline' ? `realized offline with ${row.engine}` : 'reconstructed live in this page'}`;
      if (row.source === 'library') warnings.push(`${row.name} is in the Shared library, not in this project, and the Keyboard does not add Instruments: the notes will play on ${playsName}. Add ${row.name} to the project first (Studio → Instruments) to hear them as auditioned.`);
      else if (row.instrument_id !== plays) warnings.push(`You chose ${row.name}, but the notes will play on ${playsName}.`);
      else {
        // The Instrument must still be the exact one auditioned.
        const listing = await op('live_instruments', {project_id});
        const now = listing.instruments.find(r => r.source === row.source && r.id === row.id);
        if (!now || now.digest !== row.digest) warnings.push(`${row.name} changed since ${use.name} was realized; render the variation again to hear the current Instrument.`);
      }
      if (use.state !== 'current') warnings.push(`${use.name}'s preview is not current for these notes and settings (${use.state}).`);
      if (placement.source === 'original' && edited(capture)) warnings.push(`${use.name} was realized from the edited notes; you are adding the original capture.`);
      if (shifted) warnings.push(`${shifted} notes leave the MIDI keys after the octave shift and are left out.`);
    } else {
      const sound = capture.sound;
      heard = sound.kind === 'reference' ? 'the reference tone (not an Instrument)' : `${sound.name}, played live${sound.parameters ? ' with transient values' : ''}`;
      if (sound.parameters) warnings.push('The transient parameter values you played with are not saved: the render uses the Instrument’s own values.');
      if (sound.kind !== 'reference' && (sound.source === 'library' || sound.id !== plays)) warnings.push(`You played ${sound.name}, but the notes will play on ${playsName}.`);
    }
    // A synchronized capture (#66) was placed against one composition's Tempo Map; say so when the map changed since.
    if (capture.sync && capture.sync.timing !== timingKey(detail.project)) warnings.push(`The Tempo Map changed since this pass was captured against the song: its notes keep their performed seconds from beat ${capture.sync.anchor}, so they may no longer line up with the music as you heard it.`);
    if (capture.sync && Math.abs(placement.anchor - capture.sync.anchor) > 1e-9) warnings.push(`The notes were captured against the song from beat ${capture.sync.anchor}; they are now placed from beat ${placement.anchor}.`);
    plan = {...built, heard, warnings, realization: use.kind === 'variation' ? use.id : 'capture', plays: playsName, revision, capture: capture.id, rev, source: placement.source, count: chosen.length, targetLabel: kind === 'track' ? `Track ${track?.name || id}` : `a new Track playing ${instrument?.name || id}`,
      instrument: kind === 'track' ? detail.project.instruments.find(i => i.id === track?.instrument)?.name || track?.instrument : instrument?.name || id,
      timing: placement.snap ? `snapped to ${placement.snap}` : 'performed timing'};
    return '';
  }
  async function quickAdd() {
    if (!capture?.present.notes.length) throw new Error('There are no notes to add.');
    if (!detail || detail.protected || detail.project.schema_version !== 2) throw new Error('Use an editable v2 project to add the notes.');
    targets ||= await loadTargets();
    const {tracks, instruments} = targets.melodyTargets(detail.project);
    const usable = [...tracks.map(t => [`track:${t.id}`, t.reason]), ...instruments.map(i => [`instrument:${i.id}`, i.reason])].filter(([, reason]) => !reason).map(([value]) => value);
    if (!usable.includes(placement.target)) placement = {...placement, target: usable[0] || ''};
    if (!placement.target) throw new Error('No Instrument in this project can play these notes yet: create one under Instruments, then Add to Studio.');
    await prepare({target: placement.target, anchor: placement.anchor, snap: placement.snap, sustain: placement.sustain, extend: placement.extend ? 'on' : '', name: placement.name, source: 'edited'});
    if (plan.warnings.length) {
      setTimeout(() => container?.querySelector('[data-kb-plan]')?.scrollIntoView({block: 'nearest'}), 0);
      return `Check the ${plan.warnings.length === 1 ? 'warning' : `${plan.warnings.length} warnings`} below, then Add ${plan.events.length} notes.`;
    }
    return commit();
  }
  async function commit() {
    if (!plan || plan.capture !== capture?.id) { plan = null; throw new Error('The prepared notes belong to an earlier capture. Prepare them again.'); }
    if (plan.rev !== capture.present.rev || plan.source !== placement.source) { plan = null; throw new Error('The notes changed after they were prepared. Prepare them again.'); }
    if (plan.realization !== (editor.realization(capture).id || 'capture')) { plan = null; throw new Error('The chosen realization changed after the notes were prepared. Prepare them again.'); }
    const prepared = plan;
    let result;
    try {
      result = await op('composition_apply', {project_id: detail.project.id, revision: prepared.revision, steps: prepared.steps});
    } catch (error) {
      plan = null;
      detail = await op('composition_inspect', {project_id: detail.project.id}).catch(() => detail);
      throw new Error(`Nothing was added: ${error.message}. If the project changed, prepare the notes again.`);
    }
    plan = null;
    added = {capture: prepared.capture, rev: prepared.rev, revision: result.revision, events: prepared.events.length, target: prepared.targetLabel, instrument: prepared.instrument, heard: prepared.heard};
    detail = result;
    await refresh?.();
    return `Added ${added.events} notes to ${added.target} as one revision (${short(result.revision)}).`;
  }
  async function undo() {
    if (!added) return '';
    const current = await op('composition_inspect', {project_id: detail.project.id});
    if (current.revision !== added.revision) { added = null; throw new Error('The project changed after the notes were added; use Undo in Studio.'); }
    detail = await op('composition_undo', {project_id: detail.project.id, revision: added.revision});
    added = null;
    await refresh?.();
    return 'Undone: the previous revision was restored as a new revision.';
  }

  // ---- Sound: the Instrument the keys play (#58) ------------------------------------------------------------
  // The reference tone, or an actual pitched Instrument of the project or the Shared library that can be played live
  // (a qualified sampled one, or a native Graph Instrument in the interpreter's subset, prepared once on a deliberate
  // choice). Choosing never writes and never registers
  // anything; an Instrument that cannot be played live says why, and nothing else is played in its place.
  const soundName = (sound = audition.sound) => sound.identity.kind === 'reference' ? 'the reference tone' : sound.identity.name;
  const rowKey = row => `${row.source}:${row.id}`;
  const prepared = new Map();               // listing digest → program key of a prepared sound
  const MiB = bytes => `${(bytes / 2 ** 20).toFixed(bytes < 10 * 2 ** 20 ? 1 : 0)} MiB`;
  function pinSounds() {
    const keys = [audition.sound.identity.key, capture?.sound?.key, recorder.sound?.key, ...[...projectTakes.values()].map(t => t.capture?.sound?.key),
      ...editor.soundKeys(capture), ...[...projectTakes.values()].flatMap(t => editor.soundKeys(t.capture))];
    sounds.pin(keys.filter(k => k && k !== 'reference'));
  }
  function soundFacts() {
    const sound = audition.sound;
    if (sound.identity.kind === 'reference') return 'The reference tone: Mia’s audition synthesizer on this device, not an Instrument of the project.';
    const c = sound.capabilities;
    if (sound.identity.kind === 'graph') {
      const p = sound.program;
      return `The keys play ${escape(sound.identity.name)} (${escape(sound.family)}) synthesized live from graph ${escape(p.graph.id)} at revision ${escape(p.pinned_revision.slice(0, 12))}${p.effective_revision !== p.pinned_revision ? ` (effective ${escape(p.effective_revision.slice(0, 12))} with its assignments)` : ''}: ${c.nodes} nodes, ${c.channels === 2 ? 'stereo' : 'mono'}, keys ${escape(noteName(c.keys[0]))}–${escape(noteName(c.keys[1]))}, ${c.voices} voices, release and tail up to ${(c.release * 1000).toFixed(0)} ms${sound.identity.parameters ? ', with transient values below (not saved)' : ''}. ${escape((p.limitations || []).slice(1).join('. '))}${p.limitations?.length > 1 ? '.' : ''} The project’s offline render through Faust stays the reference.`;
    }
    return `The keys play ${escape(sound.identity.name)} (${escape(sound.family)}) live from its samples: ${c.regions} region${c.regions === 1 ? '' : 's'}, keys ${escape(noteName(c.keys[0]))}–${escape(noteName(c.keys[1]))}, ${c.sustain === 'held' ? 'looped while held' : 'each note sounds until its sample ends'}, release up to ${(c.release * 1000).toFixed(0)} ms, ${MiB(sound.bytes)} decoded. ${escape((sound.program.limitations || []).slice(1).join('. '))}${sound.program.limitations?.length > 1 ? '.' : ''} The project’s offline render through sfizz stays the reference.`;
  }
  function liveBadge(row) {
    const live = row.live || {};
    if (live.mode === 'sampled' || live.mode === 'graph') {
      const ready = prepared.has(row.digest) && sounds.get(prepared.get(row.digest));
      const what = live.mode === 'graph' ? 'synthesized' : `${live.regions} region${live.regions === 1 ? '' : 's'}`;
      return `<span class="badge ${ready ? 'good' : ''}" data-kb-sound-state="${ready ? 'ready' : 'live'}">${ready ? 'Ready' : `Live · ${what}`}</span>`;
    }
    return `<span class="badge" data-kb-sound-state="unavailable">${row.engine === 'graph' || row.engine === 'faust' || row.engine === 'surge' ? 'Offline only' : 'Unavailable'}</span>`;
  }
  function soundRow(value, name, detailText, badge, {current = false, reason = '', disabled = false} = {}) {
    return `<li><button type="button" class="kb-sound-row${current ? ' current' : ''}" data-kb="sound" data-value="${escape(value)}" aria-pressed="${current}"${disabled ? ' aria-disabled="true"' : ''}>
      <span class="kb-sound-name">${escape(name)}</span>${badge}<small class="kb-sound-detail">${escape(detailText)}</small>${reason ? `<small class="kb-sound-reason">${escape(reason)}</small>` : ''}</button></li>`;
  }
  const playable = row => row.live?.mode === 'sampled' || row.live?.mode === 'graph';
  function soundPicker() {
    const sound = audition.sound, preparing = picker.preparing;
    const name = preparing ? preparing.row.name : sound.identity.kind === 'reference' ? 'Reference tone' : sound.identity.name;
    const state = preparing ? `Preparing ${preparing.total ? Math.round(100 * preparing.done / preparing.total) : 0}%` : sound.identity.kind === 'reference' ? 'Audition synth' : 'Live';
    const query = picker.query.trim().toLowerCase();
    const listing = picker.listing;
    const match = row => !query || `${row.name} ${row.live?.family || ''} ${row.collection}`.toLowerCase().includes(query);
    const rows = listing ? listing.instruments.filter(match) : [];
    const groups = [['project', 'This project'], ['library', 'Shared library']].map(([source, title]) => {
      const items = rows.filter(r => r.source === source);
      const body = items.map(r => soundRow(rowKey(r), r.name, `${r.live?.family || r.engine} · ${r.collection}${r.rights?.state && r.rights.state !== 'none' ? ` · ${r.rights.text}` : ''}`,
        liveBadge(r), {current: sound.identity.kind !== 'reference' && sound.identity.digest === r.digest, reason: playable(r) ? '' : r.live?.reason || r.reason || '',
          disabled: !playable(r)})).join('');
      const empty = source === 'project' ? '<li class="quiet kb-sound-empty">This project has no pitched Instrument yet.</li>' : '<li class="quiet kb-sound-empty">No Shared Instrument matches.</li>';
      return `<li class="kb-sound-group" role="presentation">${title}</li>${body || (query ? '' : empty)}`;
    }).join('');
    const reference = !query || 'reference tone audition synthesizer'.includes(query)
      ? soundRow('reference', 'Reference tone', 'Audition synthesizer · not an Instrument of the project', '<span class="badge">Always ready</span>', {current: sound.identity.kind === 'reference'}) : '';
    const locked = recorder.recording || Boolean(external);
    return `<details class="toolbar-menu kb-sound" data-kb-sound-menu ${picker.open ? 'open' : ''}>
      <summary title="The Instrument the keys play" aria-label="Instrument: ${escape(name)}, ${escape(state)}">${icon('instrument')}<span class="label-text" data-kb-sound-name>${escape(name)}</span><small class="kb-sound-now ${preparing ? 'warning' : ''}" data-kb-sound-now>${escape(state)}</small></summary>
      <div class="toolbar-popover kb-sound-pop" role="group" aria-label="Choose the Instrument the keys play">
        <input type="search" name="sound-search" value="${escape(picker.query)}" placeholder="Search Instruments" aria-label="Search Instruments" autocomplete="off">
        ${locked ? '<p class="take-warning" data-kb-sound-locked>The capture plays on one sound: choose another after Stop.</p>' : ''}
        ${preparing ? `<div class="kb-sound-progress" data-kb-sound-progress role="status"><progress max="${preparing.total || 1}" value="${preparing.done}"></progress>
          <span>${escape(preparing.row.name)}: ${preparing.row.live?.mode === 'graph' ? 'loading the graph synthesizer' : `${preparing.done}/${preparing.total} samples · ${MiB(preparing.bytes)} of ${MiB(preparing.of)}`}</span>${kbButton('stop', 'Cancel', 'sound-cancel')}</div>` : ''}
        <ul class="kb-sound-list" data-kb-sound-list>${reference ? `<li class="kb-sound-group" role="presentation">Reference</li>${reference}` : ''}
          ${picker.loading && !listing ? '<li class="quiet">Reading the Instruments…</li>' : picker.error ? `<li class="take-warning">${escape(picker.error)}</li>` : groups}</ul>
        ${picker.note ? `<p class="quiet" data-kb-sound-note>${escape(picker.note)}</p>` : ''}
        <p class="quiet kb-sound-make" data-doc="keyboard.make-instrument">Make your own:</p>
        <div class="tools">${['Sample', 'Construct'].map(v => `<button type="button" data-action="nav" data-value="${v}">${icon(v === 'Sample' ? 'audio' : 'graph')}<span class="label-text">${v === 'Sample' ? 'Open Sample Lab' : 'Open Sound Lab'}</span></button>`).join('')}</div>
      </div></details>`;
  }
  function paintSound() {
    const host = container?.querySelector('[data-kb-sound-host]');
    if (!host) return;
    const focus = host.contains(document.activeElement) ? {name: document.activeElement.name, value: document.activeElement.dataset?.value, kb: document.activeElement.dataset?.kb,
      caret: document.activeElement.selectionStart} : null;
    const scroll = host.querySelector('[data-kb-sound-list]')?.scrollTop || 0;
    host.innerHTML = soundPicker();
    const list = host.querySelector('[data-kb-sound-list]');
    if (list) list.scrollTop = scroll;
    if (focus) {
      const node = (focus.name && host.querySelector(`[name="${CSS.escape(focus.name)}"]`)) || (focus.value && host.querySelector(`[data-kb="sound"][data-value="${CSS.escape(focus.value)}"]`))
        || (focus.kb && host.querySelector(`[data-kb="${CSS.escape(focus.kb)}"]`)) || host.querySelector('summary');
      node?.focus({preventScroll: true});
      if (focus.name === 'sound-search' && focus.caret != null) node.setSelectionRange?.(focus.caret, focus.caret);
    }
    const facts = inspectorEl?.querySelector('[data-kb-sound]');
    if (facts) facts.innerHTML = soundFacts();
    const controls = inspectorEl?.querySelector('[data-kb-sound-controls]');
    if (controls && !controls.contains(document.activeElement)) controls.innerHTML = soundControls();
  }
  // Transient values of a graph sound's exposed parameters and macros (#59): bounded by their allowed range, never
  // written. A change makes the same Instrument with these values the current sound (its own identity); sounding notes
  // end first, and a capture names the values it was played with. Saving a value is the Instrument's revision-checked
  // edit in Studio → Instruments, not this.
  function soundControls() {
    const sound = audition.sound;
    if (sound.identity.kind !== 'graph') return '';
    const p = sound.program, live = sound.identity.parameters || {};
    const exposed = p.exposed.filter(row => !row.macro);
    if (!exposed.length && !p.macros.length) return '<p class="quiet">This graph exposes no parameter to vary live.</p>';
    const number = v => Number(v.toPrecision(4));
    const slider = (kind, id, label, unit, [low, high], value, integer) => `<label class="kb-param">${escape(label)}
      <input type="range" name="${kind}:${escape(id)}" min="${low}" max="${high}" step="${integer ? 1 : 'any'}" value="${value}" ${recorder.recording ? 'disabled' : ''}>
      <output>${escape(String(number(value)))}${unit ? ' ' + escape(unit) : ''}</output></label>`;
    const index = new Map(p.nodes.map((node, i) => [node.id, i]));
    return `<form class="kb-params" data-kb-form="sound-params" aria-label="Transient values of ${escape(sound.identity.name)}">
      ${exposed.map(row => slider('parameter', row.id, row.label, row.unit, row.allowed, sound.values[index.get(row.node)][row.parameter], row.integer)).join('')}
      ${p.macros.map(m => slider('macro', m.id, m.label, '', m.range, live.macros?.[m.id] ?? m.value, false)).join('')}
      ${recorder.recording ? '<p class="quiet">Locked while capturing.</p>' : ''}
      ${sound.identity.parameters ? `<button type="button" data-kb="sound-params-reset">${icon('undo')}<span class="label-text">Use the Instrument’s values</span></button>` : ''}</form>`;
  }
  function setSoundValue(name, raw) {
    const sound = audition.sound;
    if (sound.identity.kind !== 'graph' || recorder.recording || external) return;
    const [kind, id] = name.split(':');
    const live = JSON.parse(JSON.stringify(sound.identity.parameters || {}));
    const bucket = kind === 'macro' ? 'macros' : 'parameters';
    live[bucket] = {...(live[bucket] || {}), [id]: Number(raw)};
    try {
      const base = sounds.get(sound.identity.base);
      const next = base.variant(live);
      useSound(next, `${sound.identity.name} plays new notes with ${kind === 'macro' ? 'macro' : 'parameter'} ${id} at ${Number(Number(raw).toPrecision(4))} (transient; nothing is saved).`);
    } catch (error) { picker.note = `That value was not applied: ${error.message}`; say(picker.note, true); }
    const controls = inspectorEl?.querySelector('[data-kb-sound-controls]');
    if (controls) controls.innerHTML = soundControls();
  }
  // The listing is read when the menu opens (one request), never on a key press.
  async function loadInstruments() {
    if (!detail || picker.loading) return picker.loading;
    const project = detail.project.id;
    picker.loading = op('live_instruments', {project_id: project}).then(result => {
      if (detail?.project.id !== project) return;
      picker.listing = result; picker.error = ''; picker.project = project;
    }).catch(error => { picker.error = `The Instruments could not be read: ${error.message}`; })
      .finally(() => { picker.loading = null; paintSound(); });
    paintSound();
    return picker.loading;
  }
  function useSound(sound, text) {
    const ended = audition.setSound(sound);
    notes.panic(now());
    forgetPresses();
    picker.note = text + (ended ? ` ${ended} sounding note${ended === 1 ? '' : 's'} ended first.` : '');
    say(picker.note);
    pinSounds();
    paintHeld(); paintSound();
    // A capture whose preview waited for its sound to be prepared again is rendered now.
    if (capture && !capture.audio.original && capture.sound.key === sound.identity.key) drawCapture();
  }
  async function chooseSound(value) {
    if (recorder.recording || external) { picker.note = 'The capture plays on one sound: choose another after Stop.'; paintSound(); return; }
    if (value === 'reference') {
      if (sounds.cancel()) picker.preparing = null;
      useSound(referenceSound, 'The keys play the reference tone, Mia’s audition synthesizer.');
      return;
    }
    const row = picker.listing?.instruments.find(r => rowKey(r) === value);
    if (!row) return;
    if (!playable(row)) { picker.note = `${row.name} cannot be played live: it ${row.live?.reason || row.reason}. Nothing else is played in its place; render the project to hear it.`; paintSound(); return; }
    if (audition.sound.identity.digest === row.digest) { picker.note = `${row.name} is already playing.`; paintSound(); return; }
    const project = detail.project.id;
    picker.preparing = {row, done: 0, total: row.live.mode === 'graph' ? 1 : row.live.samples, bytes: 0, of: 0};
    picker.note = '';
    paintSound();
    try {
      const result = await sounds.prepare(project, row, {context: audition.open(), onProgress: progress => {
        if (picker.preparing?.row !== row) return;
        picker.preparing = {row, ...progress};
        const box = container?.querySelector('[data-kb-sound-progress]');
        if (box) paintSound();
      }});
      if (picker.preparing?.row !== row || detail?.project.id !== project) return;      // superseded: never becomes current
      picker.preparing = null;
      prepared.set(row.digest, result.sound.identity.key);
      const how = result.sound.identity.kind === 'graph' ? 'synthesized' : `${MiB(result.sound.bytes)} decoded`;
      useSound(result.sound, `${row.name} is ready and plays live${result.reused ? ' (already prepared in this page)' : ` · prepared in ${(result.ms / 1000).toFixed(2)} s, ${how}`}.`);
    } catch (error) {
      if (picker.preparing?.row === row) picker.preparing = null;
      picker.note = error.name === 'AbortError' ? `Preparing ${row.name} was cancelled; the keys still play ${soundName()}.`
        : `${row.name} was not prepared: ${error.message}. The keys still play ${soundName()}.`;
      paintSound();
    }
  }
  // A project Instrument belongs to its project: another project starts from the reference tone again.
  function resetSoundFor(projectId) {
    if (picker.owner === projectId) return;
    picker.owner = projectId;
    if (sounds.cancel()) picker.preparing = null;
    picker.listing = null; picker.error = ''; picker.project = null; picker.note = '';
    if (audition.sound.identity.kind !== 'reference') audition.setSound(referenceSound);
    pinSounds();
  }

  // ---- Drawing -----------------------------------------------------------------------------------------------
  const emitsOf = id => bindingNotes[profile.layout.id]?.emits?.[id] || profile.layout.keys.find(k => k.id === id)?.emits || 'none';
  function keyLabel(id) {
    const code = bound.get(id);
    return code ? hostLabels.get(code) || codeLabel(code) : EMIT_SHORT[emitsOf(id)] || '—';
  }
  const spelled = keys => keys.map(key => noteName(key, mapped.flats)).join(' ');
  const actionText = action => action?.type === 'note' ? `${action.chord ? `${action.chord.name} chord (${spelled(action.chord.keys)})` : noteName(action.key, mapped.flats)}${action.degree ? `, degree ${action.altered ? '♭' : ''}${action.degree}` : ''}`
    : action ? CONTROL_NAMES[action.control] : 'Unassigned';
  const place = k => [k.hand && `${k.hand} hand`, k.finger, k.role || (k.comfort ? `thumb comfort ${k.comfort}` : '')].filter(Boolean).join(' ');
  function diagram() {
    const duplicates = new Set(diagnose(profile.layout, bound).duplicates.flatMap(d => d.keys));
    const calibratingId = calibrating?.keys[calibrating.index];
    return keyDiagram({layout: profile.layout, mapped, bound, zoom: ZOOMS[zoom],
      labels: (k, action) => [action?.chord ? action.chord.name : action?.type === 'note' ? noteName(action.key, mapped.flats) : action ? CONTROL_LABELS[action.control] : '', keyLabel(k.id)],
      name: (k, action) => { const where = place(k); return `${actionText(action)}; ${profile.layout.kind === 'device' ? `switch ${k.label}; ` : ''}${where ? where + '; ' : ''}key ${keyLabel(k.id)}`; },
      classes: k => [duplicates.has(k.id) ? 'duplicate' : '', k.id === calibratingId ? 'calibrating' : '', k.id === selected ? 'selected' : ''],
      marks: (k, {x, y, w, h}) => mapped.actions.get(k.id)?.type === 'note' ? `<text class="kb-tone" x="${x + w / 2}" y="${y + h / 2 - 1}"></text>` : '',
      handLabel: hand => profile.mapping === 'lynxtone' ? ` · ${handTonic(settings, mapped, hand)}${chordHands(settings).includes(hand) ? ' · chords' : ''}` : ''});
  }

  function heldSummary() {
    const keys = [...notes.held, ...notes.sustained].map(n => n.key).sort((a, b) => a - b);
    return {text: spelled([...new Set(keys)]) || 'No notes held', chord: soundingChord(keys)};
  }
  const soundingChord = keys => chordName(keys, mapped.flats) || [...new Set([...struck.values()].map(press => press.chord).filter(Boolean))].join(' + ');
  function chordToneKeys(pressed) {
    const sounding = [...notes.held, ...notes.sustained].filter(note => chordTones.has(note.id));
    const ids = new Set(sounding.map(note => note.id));
    for (const id of chordTones.keys()) if (!ids.has(id)) chordTones.delete(id);
    const playing = [...mapped.actions].filter(([, action]) => action.type === 'note');
    const lit = new Map();
    for (const {id, key} of sounding) {
      const hand = chordTones.get(id);
      const ownHand = ([, action]) => action.hand === hand;
      const exact = playing.filter(([, action]) => action.key === key);
      if (exact.some(([keyId]) => pressed.has(keyId))) continue;
      const octaveAway = playing.filter(([, action]) => (action.key - key) % 12 === 0).filter(ownHand);
      const shown = [exact.filter(ownHand), exact, octaveAway].find(keys => keys.length) || [];
      const unaltered = shown.filter(([, action]) => !action.altered);
      for (const [keyId] of unaltered.length ? unaltered : shown) lit.set(keyId, noteName(key, mapped.flats));
    }
    return lit;
  }
  function paintHeld() {
    if (!container) return;
    const active = new Set(pressedKeys.values());
    const tones = chordToneKeys(active);
    for (const node of container.querySelectorAll('[data-kb-key]')) {
      const id = node.dataset.kbKey, tone = !active.has(id) && tones.get(id);
      node.classList.toggle('held', active.has(id));
      node.classList.toggle('tone', Boolean(tone));
      if (tone) node.querySelector('.kb-tone').textContent = tone;
    }
    paintAxis();
    drawStatus();
  }
  // The Tonal Axis above the keys: the held and sustained notes on one octave of the current scale, from the register of
  // the hand that began them.
  function paintAxis() {
    const hands = registerHands();
    if (!hands.length) return;
    lastAxis = paintTonalAxis(container.querySelector('[data-kb-axis]'), {mapped, settings, hand: hands.includes(axisHand) ? axisHand : hands.at(-1),
      name: key => noteName(key, mapped.flats), states: {played: [...notes.held, ...notes.sustained].map(n => n.key)},
      chord: soundingChord, label: 'Where the notes sit in pitch', legend: false});
  }
  function drawStatus() {
    const box = container?.querySelector('[data-kb-status]');
    if (!box) return;
    const {text, chord} = heldSummary();
    const latency = audition.latency();
    box.innerHTML = `<span class="kb-held" data-kb-held>${escape(text)}${chord ? ` · <strong data-kb-chord>${escape(chord)}</strong>` : ''}</span>
      <span class="badge ${notes.sustain ? 'good' : ''}" data-kb-sustain>${notes.sustain ? 'Sustain on' : 'Sustain off'}</span>
      <span class="badge" data-kb-voices>${audition.voices}/${audition.limit} voices${audition.stats.stolen ? ` · ${audition.stats.stolen} stolen` : ''}</span>
      <span class="badge">${DYNAMICS[settings.dynamics][0]} · velocity ${velocity()}</span>
      ${recorder.recording ? `<span class="badge live" data-kb-recording role="status" title="Recording what you play in this page; nothing is written">${icon('record')} Capturing ${recorder.seconds.toFixed(1)} s</span>` : ''}
      ${latency.handled_ms != null ? `<span class="quiet ui-note" title="Measured in this browser: event to scheduled sound, plus the audio buffer the browser reports. Device output latency is not included unless the browser reports it.">Input → sound ${latency.handled_ms.toFixed(1)} ms${latency.base_ms != null ? ` · buffer ${latency.base_ms.toFixed(1)} ms` : ''}${latency.output_ms ? ` · output ${latency.output_ms.toFixed(1)} ms` : ''}</span>` : ''}`;
    const note = container.querySelector('[data-kb-message]');
    if (note) { note.textContent = message; note.classList.toggle('ui-note', !alert); }
  }

  // The problems of the keys the current mapping uses: shown as one actionable line in the workspace, in full in the
  // inspector.
  function problems() {
    const used = new Set(mapped.actions.keys());
    const result = diagnose(profile.layout, bound, used);
    const name = id => profile.layout.keys.find(k => k.id === id)?.label || id;
    const rows = [];
    for (const d of result.duplicates) {
      const playing = d.keys.filter(id => used.has(id)).length;
      rows.push({used: playing > 1, text: `${d.code} is sent by ${d.keys.map(name).join(', ')}: the browser cannot tell them apart${playing > 1 ? '; only one of them plays' : playing ? '; the one this mapping uses plays' : ''}.`});
    }
    for (const m of result.missing) {
      const emits = emitsOf(m.key);
      rows.push({used: true, text: `${name(m.key)} sends no key the browser can read${emits && emits !== 'none' ? ` (it sends ${EMIT_NAMES[emits] || emits})` : ''}: calibrate it or give it a unique code in the keyboard's own configuration.`});
    }
    for (const r of result.reserved) rows.push({used: true, text: `${name(r.key)} sends ${r.code}, which musical mode never takes.`});
    return {result, rows, used, count: rows.filter(r => r.used).length};
  }
  function diagnostics() {
    const {result, rows, used} = problems();
    const note = bindingNotes[profile.layout.id];
    // Switches calibrated by hand: those the imported keymap did not bind (or bound differently).
    const calibrated = Object.keys(calibrations[profile.layout.id] || {}).filter(id => !note?.emits || !(id in note.emits) || note.codes?.[id] !== calibrations[profile.layout.id][id]).length;
    const all = survey(profile.layout, bound, note?.emits || {});
    const kinds = Object.entries(all.counts).filter(([kind, n]) => n && kind !== 'key').map(([kind, n]) => `${n} ${kind === 'reserved' ? 'reserved' : EMIT_SHORT[kind] === '—' ? 'send nothing' : kind}`);
    const cells = profile.layout.keys.some(k => k.cell);
    return `<details class="kb-diagnostics" data-kb-diagnostics ${result.ok ? '' : 'open'}><summary>Layout and calibration ${result.ok ? '<span class="badge good">Usable</span>' : `<span class="badge warning">${rows.filter(r => r.used).length} to check</span>`}</summary>
      <p class="quiet" data-kb-survey>${all.total} switches · ${all.counts.key} send a readable key${kinds.length ? ` · ${escape(kinds.join(' · '))}` : ''} · ${used.size} used by this mapping${calibrated ? ` · ${calibrated} calibrated in this browser` : ''}${note ? ` · keymap from ${escape(note.source)} (layer ${note.layer})` : ''}.</p>
      ${rows.length ? `<ul>${rows.map(r => `<li class="${r.used ? 'take-warning' : 'quiet'}">${escape(r.text)}</li>`).join('')}</ul>` : '<p class="quiet">Every key this mapping uses sends its own readable code.</p>'}
      <div class="tools">${kbButton('calibrate', 'Calibrate keys…', 'calibrate')}
        ${cells ? `<label class="kb-file">${icon('import')}<span class="label-text">Import Vial keymap…</span><input type="file" accept=".vil,.json,application/json" data-kb-import="keymap"></label>
          <label class="kb-layer">Layer <input type="number" name="vil-layer" min="0" max="31" step="1" value="${Number(preference('keyboard-vil-layer', 0)) || 0}"></label>` : ''}
        ${calibrated || note ? '<button type="button" data-kb="reset-calibration">Reset calibration</button>' : ''}</div>
</details>`;
  }

  function calibrationView() {
    if (!calibrating) return '';
    const id = calibrating.keys[calibrating.index], key = profile.layout.keys.find(k => k.id === id);
    const action = mapped.actions.get(id);
    return `<div class="kb-calibrate surface" data-kb-calibrating="${escape(id)}" role="status"><strong>Calibrating ${calibrating.index + 1} of ${calibrating.keys.length}</strong>
      <p>Press the key that plays <strong>${escape(action?.type === 'note' ? noteName(action.key, mapped.flats) : CONTROL_NAMES[action?.control] || id)}</strong>
      (${escape([profile.layout.kind === 'device' ? `switch ${key.label}` : '', place(key)].filter(Boolean).join(', '))}, now ${escape(keyLabel(id))}).</p>
      <div class="tools"><button type="button" data-kb="calibrate-skip">Skip</button><button type="button" data-kb="calibrate-none">This key sends nothing</button><button type="button" data-kb="calibrate-end">Finish</button></div>
      <p class="quiet">Esc finishes. Click a key in the diagram to calibrate it instead.</p></div>`;
  }

  function placementForm() {
    if (!detail) return '';
    if (detail.protected || detail.project.schema_version !== 2) return '<p class="quiet">Use an editable v2 project to add the notes; you can still capture and preview them here.</p>';
    if (!targets) { void loadTargets().then(module => { targets = module; draw(); }); return '<p class="quiet">Reading the project…</p>'; }
    const {tracks, instruments} = targets.melodyTargets(detail.project);
    const choices = [...tracks.map(t => [`track:${t.id}`, `Track ${t.name} (${t.instrument})`, t.reason]),
      ...instruments.map(i => [`instrument:${i.id}`, `New Track playing ${i.name}`, i.reason])];
    const usable = choices.filter(c => !c[2]);
    if (!usable.some(c => c[0] === placement.target)) placement.target = usable[0]?.[0] || '';
    if (!usable.length) return `<p class="quiet">This project has no Instrument that can play these notes yet. Create one under Instruments in the Clip Editor or in Sound Lab, then add the capture. You can keep auditioning meanwhile.</p>
      <div class="tools"><button type="button" data-action="open-instruments">${icon('instrument')}<span class="label-text">Open Instruments</span></button></div>`;
    return `<form class="tools kb-place" data-kb-form="prepare">
      <label title="Which notes to add: the edited draft or the notes exactly as played">Notes <select name="source"><option value="edited" ${placement.source !== 'original' ? 'selected' : ''}>${edited(capture) ? 'Edited notes' : 'Notes as played'} (${capture.present.notes.length})</option>${edited(capture) ? `<option value="original" ${placement.source === 'original' ? 'selected' : ''}>Original capture (${capture.original.notes.length})</option>` : ''}</select></label>
      <span class="quiet" data-kb-use="${escape(editor.realization(capture).id || 'capture')}" title="Choose the realization under Realizations in the capture editor">With ${escape((() => { const u = editor.realization(capture); return u.kind === 'variation' ? `${u.name} (${u.row.name}${u.octave ? `, octave ${u.octave > 0 ? '+' : ''}${u.octave}` : ''}${u.velocity ? `, velocity ${u.velocity}` : ''})` : 'the captured sound'; })())}</span>
      <label>Play on <select name="target" required>${choices.map(([value, label, reason]) =>
        `<option value="${escape(value)}" ${value === placement.target ? 'selected' : ''} ${reason ? 'disabled' : ''}>${escape(label)}${reason ? ' — ' + escape(reason) : ''}</option>`).join('')}</select></label>
      <label ${embedded ? 'title="The insertion point chosen on the Timeline; changing it here moves the draft there too"' : ''}>${embedded ? 'Insert at beat' : 'At beat'} <input name="anchor" type="number" min="0" step="any" value="${placement.anchor}" required></label>
      <label class="glyph-label">${icon('quantize')}Timing <select name="snap">${SNAPS.map(([value, label]) => `<option value="${value}" ${value === placement.snap ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="glyph-label">${icon('sustain')}Sustain <select name="sustain"><option value="sounding" ${placement.sustain === 'sounding' ? 'selected' : ''}>Lengthen notes as heard</option><option value="keys" ${placement.sustain === 'keys' ? 'selected' : ''}>Key lengths (pedal not written)</option></select></label>
      <label>Pattern <input name="name" maxlength="80" value="${escape(placement.name || `Keyboard idea ${stamp()}`)}"></label>
      <label class="choice"><input type="checkbox" name="extend" ${placement.extend ? 'checked' : ''}> Extend song if the idea passes its end</label>
      <button>${icon('preview')}<span class="label-text">Prepare notes</span></button></form>`;
  }
  function planView() {
    if (!plan) return '';
    return `<div class="melody-plan" data-kb-plan><p><strong>${plan.events.length} ${plan.source === 'original' ? 'original' : edited(capture) ? 'edited' : ''} notes</strong> on ${escape(plan.targetLabel)} from beat ${plan.first.toFixed(3)} to ${plan.last.toFixed(3)}, ${escape(plan.timing)}, at project revision <code>${short(plan.revision)}</code>.${plan.extendBy ? ` The arrangement grows by a Section of ${plan.extendBy} beats.` : ''}</p>
      ${plan.trimmed.length ? `<p class="quiet">${plan.trimmed.length} repeated notes of the same key were shortened where the next one starts.</p>` : ''}
      ${plan.outside.length ? `<p class="take-warning">${plan.outside.length} notes are left out: ${escape(plan.outside[0].reason)}.</p>` : ''}
      <p class="quiet" data-kb-plan-heard>Auditioned: ${escape(plan.heard)}. Plays on: <strong>${escape(plan.plays)}</strong> through its production engine when the project is rendered.</p>
      ${plan.warnings.map(w => `<p class="take-warning" data-kb-plan-warning>${escape(w)}</p>`).join('')}
      <div class="tools">${kbButton('add', `Add ${plan.events.length} notes`, 'commit', {cls: 'primary'})}<button type="button" data-kb="discard-plan">Discard</button></div></div>`;
  }
  // Capture tools live in the workspace toolbar. Below the keyboard, the capture editor (keyboard-take-view.js) shows a
  // finished capture; this section transfers the chosen notes into the project and shows what was added.
  function transferView() {
    if (recorder.recording || (!capture && !added)) return '';
    let body = '';
    if (capture?.original.notes.length) {
      const r = capture.report;
      body += `<p class="quiet" data-doc="capture.written">Not representable: ${escape(r.unsupported.join('; '))}${r.pedal ? '; the sustain pedal itself (choose how it shapes the notes under Sustain)' : ''}.</p>`;
      body += placementForm() + planView();
    }
    if (added) body += `<div class="kb-added surface" data-kb-added><p>Added ${added.events} notes to ${escape(added.target)}. You auditioned ${escape(added.heard)}; to hear them on <strong>${escape(added.instrument || 'the Instrument')}</strong> through its production engine, render the project.</p>
      <div class="tools"><button type="button" data-action="render-project">${icon('render')}<span class="label-text">Render the project</span></button>${kbButton('undo', 'Undo adding the notes', 'undo')}</div></div>`;
    if (!body) return '';
    return `<section class="surface kb-transfer" aria-label="Add to the project"><h2>Add to the project</h2>${body}</section>`;
  }
  function drawTransfer() {
    const box = container?.querySelector('[data-kb-transfer]');
    if (!box) return;
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset?.kb || document.activeElement.name : null;
    box.innerHTML = transferView();
    if (focus) box.querySelector(`[data-kb="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
    notify();
  }
  function drawCapture() {
    const host = container?.querySelector('[data-kb-take-host]');
    if (!host) return;
    editor.mount(host, recorder.recording ? null : capture, {discard: () => discardCapture()});
    drawTransfer();
  }

  function dynamicsView() {
    return `<form class="kb-perform" data-kb-form="settings" role="group" aria-label="Dynamics and sustain">
      <label title="A computer key is not touch-sensitive: this sets the velocity of the next notes">${icon('velocity')}<span class="sr-only">Dynamics</span><select name="dynamics" aria-label="Dynamics">${DYNAMICS.map(([n, v], i) => `<option value="${i}" ${i === settings.dynamics ? 'selected' : ''}>${n} (${v})</option>`).join('')}</select></label>
      ${kbButton('sustain', 'Sustain latch', 'sustain-latch', {pressed: notes.latched, title: 'Keep sustain down until pressed again'})}</form>`;
  }
  function levelView() {
    return `<form class="kb-perform" data-kb-form="settings" role="group" aria-label="Volume and lower keys">
      <label title="Audition volume">${icon('volume')}<span class="sr-only">Audition volume</span><input type="range" name="gain" min="0" max="1" step="0.05" value="${preference('keyboard-gain', 0.5)}" aria-label="Audition volume"></label>
      <label title="What the key below each home key plays">Lower <select name="lowerRow" aria-label="Lower keys"><option value="flat" ${settings.lowerRow === 'flat' ? 'selected' : ''}>Home ♭</option><option value="off" ${settings.lowerRow === 'off' ? 'selected' : ''}>Unassigned</option></select></label></form>`;
  }

  // The hands the mapping gives a register: both LYNXtone hands, or none for a layout without hands.
  const registerHands = () => ['left', 'right'].filter(hand => profile.layout.keys.some(k => k.hand === hand && mapped.actions.get(k.id)?.type === 'note'));
  const tonicName = (hand, octave = settings[hand]) => noteName(12 * (octave + 1) + settings.root, mapped.flats);
  function registerView(hand) {
    const Hand = hand === 'left' ? 'Left' : 'Right', value = settings[hand];
    const steps = [];
    for (let octave = REGISTERS.low; octave <= REGISTERS.high; octave++) {
      const name = tonicName(hand, octave);
      steps.push(`<label class="kb-step${octave === value ? ' current' : ''}" title="${Hand} hand from ${name}"><input type="radio" name="register-${hand}" value="${octave}" ${octave === value ? 'checked' : ''} aria-label="${Hand} hand register ${name}"><span>${octave}</span></label>`);
    }
    return `<fieldset class="kb-register" data-kb-register-control="${hand}"><legend class="sr-only">${Hand} hand register</legend><span class="kb-register-hand" aria-hidden="true">${Hand}</span>
      <output class="kb-register-now" data-kb-register="${hand}" aria-label="${Hand} hand register">${escape(tonicName(hand))}</output>
      <button type="button" class="kb-step-down" data-kb="register" data-value="${hand}:-1" aria-label="${Hand} hand an octave lower" title="${Hand} hand an octave lower" ${value <= REGISTERS.low ? 'disabled' : ''}>−</button>
      <div class="kb-steps" role="radiogroup" aria-label="${Hand} hand register">${steps.join('')}</div>
      <button type="button" class="kb-step-up" data-kb="register" data-value="${hand}:1" aria-label="${Hand} hand an octave higher" title="${Hand} hand an octave higher" ${value >= REGISTERS.high ? 'disabled' : ''}>+</button></fieldset>`;
  }

  // The shared tonality below the whole keyboard (#54): the twelve roots as one segmented choice, the seven common modes
  // the collection has, every other scale it has (and Chromatic) in one compact choice, and Use project key. The active
  // scale is always named, with its notes from the root.
  function tonalView() {
    const {modes, more} = tonalChoices(scales);
    const scale = mapped.scale, names = rootNames(scale.steps);
    const extra = more.find(s => s.id === scale.id);
    const key = parseKeyLabel(detail?.project?.key);
    const notesText = scale.id === CHROMATIC.id ? 'every semitone' : scaleNotes(settings.root, scale.steps).join(' ');
    return `<form class="kb-tonal" data-kb-form="settings" aria-label="Root and scale">
      <div class="kb-roots" role="radiogroup" aria-label="Root">${icon('keys')}${names.map((n, i) =>
        `<label class="kb-seg${i === settings.root ? ' current' : ''}"><input type="radio" name="root" value="${i}" ${i === settings.root ? 'checked' : ''} aria-label="Root ${n}"><span>${n}</span></label>`).join('')}</div>
      <output class="kb-scale-now" data-kb-scale-now><strong>${escape(names[settings.root])} ${escape(scale.name)}</strong> · ${escape(notesText)}</output>
      <div class="kb-scales"><span class="kb-modes" role="radiogroup" aria-label="Mode">${modes.map(m =>
        `<label class="kb-seg${m.id === scale.id ? ' current' : ''}" title="${escape(m.name)}"><input type="radio" name="scale" value="${escape(m.id)}" ${m.id === scale.id ? 'checked' : ''} aria-label="${escape(m.name)}"><span>${escape(m.short)}</span></label>`).join('')}</span>
        <select name="scale-more" class="${extra ? 'current' : ''}" aria-label="More scales" title="Every other scale of the knowledge collection, and Chromatic"><option value="" ${extra ? '' : 'selected'}>More scales…</option>${more.map(s =>
          `<option value="${escape(s.id)}" ${s.id === scale.id ? 'selected' : ''}>${escape(s.name)}</option>`).join('')}</select>
        ${key ? `<button type="button" data-kb="project-key" title="Only the controller changes; the project key is not written">Use project key (${escape(detail.project.key)})</button>` : ''}</div></form>`;
  }

  const sideToggle = (side, glyph, label) => `<button type="button" class="kb-side-toggle" data-kb="side" data-value="${side}" aria-expanded="${sidesOpen.has(side)}" title="${escape(label)}">${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`;
  function chordSwitches() {
    const on = chordHands(settings);
    const choice = (hand, label, name, pressed) => `<button type="button" data-kb="chords" data-value="${hand}" aria-pressed="${pressed}" aria-label="${name}" title="${name}">${label}</button>`;
    return `<div class="kb-chords" role="group" aria-label="Chords">${icon('chord')}<span class="kb-chords-name">Chords</span>
      ${choice('both', 'Both', 'Both hands play chords', on.length === 2 ? 'true' : on.length ? 'mixed' : 'false')}${choice('left', 'Left', 'Left hand plays chords', on.includes('left'))}${choice('right', 'Right', 'Right hand plays chords', on.includes('right'))}</div>`;
  }
  function playHead() {
    const recording = recorder.recording;
    return `${kbButton('keys', enabled ? 'Musical keys on' : 'Musical keys', 'toggle', {cls: enabled ? 'primary' : '', pressed: enabled, title: enabled ? 'Esc leaves musical keys' : 'Play notes from your keyboard'})}
      ${chordSwitches()}
      ${kbButton('silence', 'All notes off', 'panic', {title: 'Release every held and sustained note'})}
      ${recording ? kbButton('stop', 'Stop capture', 'capture-stop', {cls: 'primary'}) : external ? `<button type="button" data-kb="capture-start" disabled title="${escape(external)}">${icon('record')}<span class="label-text">Capture</span></button>`
        : kbButton('record', capture ? 'Capture again' : 'Capture', 'capture-start', {title: embedded ? 'Free capture: record what you play without the song; nothing is written until you add it' : 'Record what you play; nothing is written until you add it'})}
      ${embedded ? sideToggle('play', 'loop', 'Play along') : ''}
      <div class="kb-status" data-kb-status></div>`;
  }
  function soundHead() {
    return `<span class="kb-device" data-kb-device title="${escape(`${PROFILE.name} · ${LYNX_V4.origin}`)}">${icon('keys')}<span class="sr-only">${escape(PROFILE.name)}</span></span>
      <span class="kb-sound-host" data-kb-sound-host>${soundPicker()}</span>
      ${sideToggle('sound', 'instrument', 'Sound and scale')}`;
  }
  function soundBody(hands) {
    return `${dynamicsView()}
      ${hands.length ? `<div class="kb-registers" role="group" aria-label="Registers">${hands.map(registerView).join('')}</div>` : ''}
      ${levelView()}
      ${tonalView()}
      <div class="kb-zoom" role="group" aria-label="Diagram size">${kbTool('fit', 'Fit to width', 'zoom', '0', zoom === 0)}${kbTool('zoom-out', 'Smaller', 'zoom', String(zoom - 1), zoom === 0)}${kbTool('zoom-in', 'Larger', 'zoom', String(zoom + 1), zoom === ZOOMS.length - 1)}</div>`;
  }

  // One line for problems that stop keys the mapping uses from playing: always visible where the artist plays.
  function warningLine() {
    const {count} = problems();
    if (!count || calibrating) return '';
    return `<p class="kb-warning take-warning" data-kb-warning>${icon('warn')} ${count === 1 ? '1 key' : `${count} keys`} this mapping uses cannot be told apart or read. ${kbButton('calibrate', 'Calibrate', 'calibrate')} <button type="button" data-kb="show-diagnostics">Details</button></p>`;
  }

  // The focused control, to restore after a redraw: a radio choice returns to its group's checked step.
  function focusKey() {
    const active = document.activeElement;
    if (!container?.contains(active)) return null;
    return {kb: active.dataset?.kb, value: active.dataset?.value, name: active.name, radio: active.type === 'radio'};
  }
  function restoreFocus(focus) {
    if (!focus) return;
    const q = CSS.escape;
    const node = (focus.radio && (container.querySelector(`input[name="${q(focus.name)}"]:checked`) || container.querySelector(`input[name="${q(focus.name)}"]`)))
      || (focus.kb && focus.value != null && container.querySelector(`[data-kb="${q(focus.kb)}"][data-value="${q(focus.value)}"]:not([disabled])`))
      // An octave step that reached its bound: stay with that hand (its current step, or its other octave step).
      || (focus.kb === 'register' && [...container.querySelectorAll(`input[name="register-${q(focus.value.split(':')[0])}"]:checked, [data-kb=register][data-value^="${q(focus.value.split(':')[0])}:"]:not([disabled])`)]
        .find(node => node.getClientRects().length))
      || (focus.kb && container.querySelector(`[data-kb="${q(focus.kb)}"]`)) || (focus.name && container.querySelector(`[name="${q(focus.name)}"]`));
    if (node instanceof HTMLElement) node.focus({preventScroll: true});
  }
  function draw() {
    if (!container) return;
    drawKeys();
    drawCapture();
    notify();
  }
  function frame() {
    container.innerHTML = `<div class="kb-frame" data-kb-frame><section class="surface kb-play" data-kb-main aria-label="Musical keyboard">
      <div class="kb-side kb-side-play" data-kb-side="play"><div class="kb-side-head kb-toolbar" role="toolbar" aria-label="Keyboard" data-kb-head="play"></div>
        <div class="kb-side-body"><div class="kb-practice" data-kb-practice></div></div></div>
      <div class="kb-centre" data-kb-centre data-kb-instrument></div>
      <div class="kb-side kb-side-sound" data-kb-side="sound"><div class="kb-side-head" data-kb-head="sound"></div>
        <div class="kb-side-body" data-kb-body="sound"></div></div></section></div><div data-kb-take-host></div><div data-kb-transfer></div>`;
  }
  // The keyboard alone (#54): a tonal or register change redraws the playing surface and its controls, never the
  // capture editor below, so its draft and rendered previews are untouched.
  function drawKeys() {
    if (!container) return;
    remap();
    const focus = focusKey();
    if (!container.querySelector('[data-kb-main]')) frame();
    const hands = registerHands();
    const play = container.querySelector('[data-kb-main]');
    play.classList.toggle('enabled', enabled);
    play.dataset.kbMode = enabled ? 'on' : 'off';
    for (const side of ['play', 'sound']) play.querySelector(`[data-kb-side=${side}]`).classList.toggle('open', sidesOpen.has(side));
    play.querySelector('[data-kb-head=play]').innerHTML = playHead();
    play.querySelector('[data-kb-head=sound]').innerHTML = soundHead();
    play.querySelector('[data-kb-body=sound]').innerHTML = soundBody(hands);
    play.querySelector('[data-kb-centre]').innerHTML = `${warningLine()}
      ${calibrationView()}
      ${playableKeys({diagram: diagram(), attrs: `tabindex="0" data-kb-surface aria-label="Musical keyboard: ${escape(profile.name)}"`})}
      <p role="status" class="muted kb-message ui-note" data-kb-message></p>`;
    paintHeld();
    paintInspector();
    restoreFocus(focus);
  }
  function practiceSlot() {
    if (!container) return null;
    if (!container.querySelector('[data-kb-main]')) drawKeys();
    return container.querySelector('[data-kb-practice]');
  }
  function onKeyDownSteps(event) {
    const register = /^register-(left|right)$/.exec(event.target?.name || '');
    const step = {ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1}[event.key];
    if (!register || !step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    settings = applyControl(settings, {control: step > 0 ? 'register-up' : 'register-down', hand: register[1]});
    save(); drawKeys();
  }

  // ---- Inspector: the keyboard's own context (#50) -----------------------------------------------------------
  function selectedView() {
    const key = profile.layout.keys.find(k => k.id === selected);
    if (!key) return '<p class="quiet">Press or click a key to see its switch, binding and action.</p>';
    const code = bound.get(key.id), action = mapped.actions.get(key.id);
    const rows = [['Switch', key.label], ['Place', place(key) || '—'], ...(key.cell ? [['Matrix cell', key.cell.join(', ')]] : []),
      ['Sends', code ? `${code}${hostLabels.get(code) ? ` (prints ${hostLabels.get(code)})` : ''}${RESERVED_CODES.has(code) ? ' · reserved' : ''}` : EMIT_NAMES[emitsOf(key.id)] || 'nothing'],
      ['Plays', actionText(action)]];
    return `<dl class="kb-facts">${rows.map(([k, v]) => `<dt>${escape(k)}</dt><dd>${escape(v)}</dd>`).join('')}</dl>`;
  }
  function inspectorView() {
    const layout = profile.layout;
    const kind = 'Your keyboard';
    const notesUsed = [...mapped.actions.values()].filter(a => a.type === 'note').length, controls = mapped.actions.size - notesUsed;
    return `<div class="kb-inspector" data-kb-inspector>
      <p class="eyebrow">Keyboard profile</p><h2>${escape(layout.name)}</h2>
      <p><span class="badge" data-kb-kind="${escape(layout.kind)}">${escape(kind)}</span></p>
      <p class="quiet">${escape(layout.origin)}${layout.geometry ? ` · ${escape(layout.geometry)}` : ''}</p>
      <p class="quiet" data-kb-counts>${layout.keys.length} switches · ${notesUsed} play notes · ${controls} controls · ${layout.keys.length - mapped.actions.size} unassigned · LYNXtone harmonic fingers</p>
      <h3>Selected key</h3><div data-kb-selected>${selectedView()}</div>
      ${diagnostics()}
      <details class="kb-legend-box"><summary>Legend</summary><p class="quiet kb-legend">Top line: note or control; bottom line: the key that plays it, or what the switch sends instead (mouse, layer, mod+, custom, — nothing).${layout.keys.some(k => k.finger) ? ' Stripe: finger (index, middle, ring, pinky, thumb). Bar: home key.' : ''} Outline: the tonic. Dashed: no readable key. Orange: a shared code.</p></details>
      <h3>Sound</h3><p class="quiet" data-kb-sound>${soundFacts()}</p><div data-kb-sound-controls>${soundControls()}</div>
      <p class="quiet" data-doc="keyboard.settings">${scaleSource === 'knowledge' ? 'Scales from the knowledge collection.' : 'Scales: built-in fallback (the knowledge collection was not read).'}</p>
</div>`;
  }
  function inspect(element) {
    if (inspectorEl === element) return paintInspector();
    inspectorEl?.removeEventListener('click', onClick); inspectorEl?.removeEventListener('change', onChange); inspectorEl?.removeEventListener('input', onInput);
    inspectorEl = element;
    inspectorEl?.addEventListener('click', onClick); inspectorEl?.addEventListener('change', onChange); inspectorEl?.addEventListener('input', onInput);
    paintInspector();
  }
  function paintInspector() {
    if (!inspectorEl || !container) return;
    const open = inspectorEl.querySelector('[data-kb-diagnostics]')?.open;
    inspectorEl.innerHTML = inspectorView();
    if (open) inspectorEl.querySelector('[data-kb-diagnostics]').open = true;
  }
  function paintSelected() {
    const box = inspectorEl?.querySelector('[data-kb-selected]');
    if (box) box.innerHTML = selectedView();
    for (const node of container?.querySelectorAll('[data-kb-key]') || []) node.classList.toggle('selected', node.dataset.kbKey === selected);
  }

  const busy = async task => {
    try { const text = await task(); if (text !== undefined) say(text); } catch (error) { say(error.message, true); }
    draw();
  };

  // ---- Events ------------------------------------------------------------------------------------------------
  function onClick(event) {
    const target = event.target.closest('[data-kb]');
    if (!target) return;
    const action = target.dataset.kb;
    if (action === 'toggle') { enabled ? disable() : enable(); return; }
    if (action === 'side') {
      const side = target.dataset.value;
      if (!sidesOpen.delete(side)) sidesOpen.add(side);
      remember('keyboard-sides', [...sidesOpen]);
      container.querySelector(`[data-kb-side=${side}]`)?.classList.toggle('open', sidesOpen.has(side));
      target.setAttribute('aria-expanded', String(sidesOpen.has(side)));
      return;
    }
    if (action === 'panic') { const n = release('panic'); say(`All notes off${n ? ` (${n} released)` : ''}.`); drawStatus(); return; }
    if (action === 'register') { const [hand, step] = target.dataset.value.split(':'); settings = applyControl(settings, {control: Number(step) < 0 ? 'register-down' : 'register-up', hand}); save(); drawKeys(); return; }
    if (action === 'chords') { settings = applyControl(settings, {control: 'chords', hand: target.dataset.value}); save(); drawKeys(); return; }
    if (action === 'sustain-latch') { notes.setSustain(!notes.latched, now(), {latch: true}); target.setAttribute('aria-pressed', String(notes.latched)); drawStatus(); return; }
    if (action === 'project-key') { const key = parseKeyLabel(detail?.project?.key); if (key) { settings = {...settings, root: key.root, scale: key.scale}; save(); say(`Controller set to ${detail.project.key}. The project is unchanged.`); drawKeys(); } return; }
    if (action === 'calibrate') { startCalibration(); return; }
    if (action === 'calibrate-skip') { advance(); return; }
    if (action === 'calibrate-none') { assign(calibrating.keys[calibrating.index], null); advance(); return; }
    if (action === 'calibrate-end') { calibrating = null; say('Calibration ended.'); draw(); return; }
    if (action === 'reset-calibration') { forget(profile.layout.id); say('Calibration reset to the LYNXgram keymap.'); draw(); return; }
    if (action === 'zoom') { zoom = Math.max(0, Math.min(ZOOMS.length - 1, Number(target.dataset.value))); remember('keyboard-zoom', ZOOMS[zoom]); draw(); return; }
    if (action === 'show-diagnostics') {
      void (async () => {
        if (!inspectorEl?.isConnected) await revealInspector();
        const box = inspectorEl?.querySelector('[data-kb-diagnostics]');
        if (box) { box.open = true; box.scrollIntoView({block: 'nearest'}); box.querySelector('summary')?.focus(); }
      })();
      return;
    }
    if (action === 'sound') { void chooseSound(target.dataset.value); return; }
    if (action === 'sound-params-reset') {
      const base = audition.sound.identity.kind === 'graph' && sounds.get(audition.sound.identity.base);
      if (base && !recorder.recording) useSound(base, `${base.identity.name} plays with the Instrument’s own values again.`);
      const controls = inspectorEl?.querySelector('[data-kb-sound-controls]');
      if (controls) controls.innerHTML = soundControls();
      return;
    }
    if (action === 'sound-cancel') { if (sounds.cancel()) { const name = picker.preparing?.row.name; picker.preparing = null; picker.note = `Preparing ${name} was cancelled; the keys still play ${soundName()}.`; } paintSound(); return; }
    if (action === 'capture-start') { startCapture(); return; }
    if (action === 'capture-stop') { stopCapture(); return; }
    if (action === 'capture-discard') { discardCapture(); return; }
    if (action === 'commit') { target.disabled = true; void busy(commit); return; }
    if (action === 'discard-plan') { plan = null; say('Prepared notes discarded. Nothing was written.'); draw(); return; }
    if (action === 'undo') { void busy(undo); }
  }
  function onChange(event) {
    const form = event.target.closest('[data-kb-form]');
    if (event.target.matches('[data-kb-import]')) { const file = event.target.files?.[0]; void importKeymap(file); return; }
    if (event.target.name === 'vil-layer') { remember('keyboard-vil-layer', Math.max(0, Math.min(31, Number(event.target.value) || 0))); return; }
    const {name, value} = event.target;
    // A register ladder beside its hand (outside the settings forms): a direct choice of that hand's register.
    const register = /^register-(left|right)$/.exec(name || '');
    if (register) { settings = applyControl(settings, {control: 'register', hand: register[1], value: Number(value)}); save(); drawKeys(); return; }
    if (!form) return;
    if (form.dataset.kbForm === 'settings') {
      if (name === 'gain') { remember('keyboard-gain', Number(value)); audition.setGain(Number(value)); return; }
      if (name === 'scale-more') { if (!value) return; settings = {...settings, scale: value}; }
      else settings = {...settings, [name]: ['root', 'dynamics'].includes(name) ? Number(value) : value};
      save(); drawKeys(); return;
    }
    if (form.dataset.kbForm === 'sound-params') { setSoundValue(name, value); return; }
    if (form.dataset.kbForm === 'prepare') {
      placement = {...placement, [name]: event.target.type === 'checkbox' ? event.target.checked : name === 'anchor' ? Number(value) : value};
      plan = null;
      container.querySelector('[data-kb-plan]')?.remove();
      if (name === 'source') drawTransfer(); else notify();
    }
  }
  // A keymap saved by Vial binds the current layout's switches by matrix cell; the result is this browser's
  // calibration of that layout (replacing earlier per-key calibration of the bound switches).
  async function importKeymap(file) {
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new RangeError('A Vial keymap is at most 1 MiB');
      const layer = Math.max(0, Math.min(31, Number(preference('keyboard-vil-layer', 0)) || 0));
      const {calibration, emits, report} = vilBinding(profile.layout, JSON.parse(await file.text()), layer);
      const id = profile.layout.id;
      calibrations = {...calibrations, [id]: {...(calibrations[id] || {}), ...calibration}};
      bindingNotes = {...bindingNotes, [id]: {source: String(file.name || 'Vial keymap').slice(0, 80), layer, emits, codes: calibration}};
      remember('keyboard-calibration', calibrations); remember('keyboard-binding-notes', bindingNotes);
      say(`Bound ${report.bound} switches from ${file.name || 'the Vial keymap'} (layer ${layer}); ${report.unreadable.length} send no readable key${report.outside.length ? `; ${report.outside.length} cells are outside the keymap` : ''}. Nothing was uploaded.`);
    } catch (error) { say(`The keymap was not imported: ${error.message}`, true); }
    draw();
  }
  function forget(layoutId) {
    const nextCalibrations = {...calibrations}, nextNotes = {...bindingNotes};
    delete nextCalibrations[layoutId]; delete nextNotes[layoutId];
    calibrations = nextCalibrations; bindingNotes = nextNotes;
    remember('keyboard-calibration', calibrations); remember('keyboard-binding-notes', bindingNotes);
  }
  function onToggle(event) {
    if (!event.target.matches?.('[data-kb-sound-menu]')) return;
    // A repaint inserts the menu already open, which fires toggle again: only a change of state counts.
    if (event.target.open === picker.open) return;
    picker.open = event.target.open;
    if (picker.open) { void loadInstruments(); event.target.querySelector('[name="sound-search"]')?.focus({preventScroll: true}); }
  }
  function onInput(event) {
    if (event.target.closest?.('[data-kb-form="sound-params"]')) {
      const out = event.target.parentElement?.querySelector('output');
      if (out) out.textContent = String(Number(Number(event.target.value).toPrecision(4)));
      return;
    }
    if (event.target.name !== 'sound-search') return;
    picker.query = event.target.value;
    paintSound();
  }
  function onSubmit(event) {
    const form = event.target.closest('[data-kb-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.kbForm === 'prepare') void busy(() => prepare(Object.fromEntries(new FormData(form))));
  }
  // Pointer and touch audition of displayed keys; every pointer releases its own note on up, cancel or capture loss.
  function onPointerDown(event) {
    const node = event.target.closest('[data-kb-key]');
    if (!node || event.button > 0) return;
    const id = node.dataset.kbKey;
    if (calibrating) { calibrating.index = Math.max(0, calibrating.keys.indexOf(id)); if (!calibrating.keys.includes(id)) { calibrating.keys.splice(calibrating.index, 0, id); } draw(); return; }
    const action = mapped.actions.get(id);
    if (!action) { selected = id; paintSelected(); return; }
    event.preventDefault();
    node.setPointerCapture?.(event.pointerId);
    press(`p:${event.pointerId}`, id, action, event.timeStamp || now());
  }
  function onPointerUp(event) { const source = `p:${event.pointerId}`; if (pressedKeys.has(source) || controlSources.has(source)) lift(source, event.timeStamp || now()); }

  async function loadScales() {
    try {
      const result = await op('knowledge_scales', {});
      if (result?.scales?.length) { scales = result.scales; scaleSource = 'knowledge'; }
    } catch { scaleSource = 'fallback'; }
    try {
      const map = await navigator.keyboard?.getLayoutMap?.();
      if (map) for (const [code, key] of map) hostLabels.set(code, key.length === 1 ? key.toUpperCase() : key);
    } catch { /* host labels are optional */ }
  }
  let scalesLoaded = null;

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  let recordingTicker = null;

  const api = {
    // Shows the panel in `element` for the project `next` (a Studio detail). State (capture, settings) is kept
    // across re-renders of the same project; another project discards the capture and prepared notes.
    // `inspector` (optional) is the Studio inspector, which shows the keyboard's own context while it is open.
    async mount(element, next, {dock = false} = {}) {
      embedded = dock;
      // Each project keeps its own capture (and its edits), prepared notes and placement while the page is open.
      if (detail && detail.project.id !== next.project.id) {
        if (recorder.recording) stopCapture();
        editor.pause();
        // Its rendered preview audio is released and rendered again on return: only the open project holds PCM.
        if (capture) {
          capture.audio = {original: null, edited: null}; capture.pending = {original: false, edited: false};
          // Variations keep their choices; their audio is released and realized again on return (Render).
          for (const v of capture.variations) { v.audio = null; v.job = null; v.want = v.mode === 'live' && Boolean(v.soundKey); }
        }
        editor.forgetListing();
        projectTakes.set(detail.project.id, {capture, plan: null, added, placement: {...placement}});
        const kept = projectTakes.get(next.project.id);
        projectTakes.delete(next.project.id);
        recorder.clear();
        ({capture, added} = kept || {capture: null, added: null});
        plan = null;
        placement = kept?.placement || {...placement, anchor: 0, target: '', source: 'edited'};
      }
      container = element; detail = next;
      resetSoundFor(next.project.id);
      container.addEventListener('click', onClick);
      container.addEventListener('change', onChange);
      container.addEventListener('submit', onSubmit);
      container.addEventListener('toggle', onToggle, true);
      container.addEventListener('input', onInput);
      container.addEventListener('keydown', onKeyDownSteps);
      container.addEventListener('pointerdown', onPointerDown);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) container.addEventListener(type, onPointerUp);
      draw();
      scalesLoaded ??= loadScales();
      await scalesLoaded;
      if (container === element) draw();
      clearInterval(recordingTicker);
      recordingTicker = setInterval(() => {
        if (recorder.recording && recorder.seconds >= MAX_CAPTURE_SECONDS) limitStop(`Capture stopped at its limit of ${MAX_CAPTURE_SECONDS / 60} minutes`);
        else if (recorder.recording && container?.isConnected) { drawStatus(); notify(); }
      }, 250);
    },
    // Leaving the Keyboard workspace: musical mode ends and every note is released; a capture in progress stops.
    unmount() {
      if (!container) return;
      if (recorder.recording) stopCapture();
      if (enabled) disable(); else release('leave');
      calibrating = null;
      clearInterval(recordingTicker);
      inspect(null);
      editor.unmount();
      container = null;
      void audition.dispose();
    },
    release,
    practiceSlot,
    // Synchronized overdubbing (#66). tap(fn): every performed event ({type, id, key, velocity, down, at}); returns an
    // unsubscribe. sounding(): the notes held or sustained now. lock(text): while text is set, this panel's own capture
    // and the sound choice are locked (text says why). adopt(...): makes a pass of a synchronized capture this panel's
    // capture at its anchor, asking first when an edited capture would be replaced; returns false when it asked.
    tap(fn) { taps.add(fn); return () => taps.delete(fn); },
    sounding: () => ({notes: [...notes.held, ...notes.sustained].map(n => ({id: n.id, key: n.key, velocity: n.velocity})), sustain: notes.sustain}),
    lock(text = '') { if (external === text) return; external = text; if (container) { drawKeys(); paintSound(); } },
    audioContext: () => audition.open(),
    // A sampled Instrument just made from a voice take (#67) plays on the keys: the listing is read once, then the
    // Instrument is prepared exactly as choosing it in the sound menu does.
    async chooseInstrument(id) {
      await loadInstruments();
      const value = `project:${id}`;
      if (!picker.listing?.instruments.some(row => rowKey(row) === value)) { picker.note = 'That Instrument is not listed for live play in this project.'; paintSound(); return false; }
      await chooseSound(value);
      return audition.sound.identity.digest === picker.listing.instruments.find(row => rowKey(row) === value)?.digest;
    },
    get analyser() { return audition.analyser; },
    get sound() { return {...audition.sound.identity, family: audition.sound.family}; },
    soundFor: identity => soundOf(identity),
    adopt({events, length, sound, report, anchor, sync, text}, {confirmed = false, onAdopted = () => {}} = {}) {
      if (!confirmed && edited(capture) && capture.sync?.key !== sync?.key) {
        editor.confirm({kind: 'replace', text: 'Using this pass replaces the edited capture (its edits were not added).', yes: 'Use the pass', no: 'Keep editing',
          noText: 'The edited capture is kept.', onYes: () => api.adopt({events, length, sound, report, anchor, sync, text}, {confirmed: true, onAdopted})});
        return false;
      }
      editor.pause();
      const performed = performedNotes(events, length);
      const extended = performed.notes.filter(n => n.end - n.release > 1e-6).length;
      capture = createTake({id: ++captureId, events, length, performed: performed.notes, sound,
        report: {pedal: performed.pedal, heldAtStop: performed.heldAtStop, extended, unsupported: ['key pressure and release velocity (computer keys are binary)'], ...report}});
      capture.sync = sync;
      plan = null; added = null;
      placement = {...placement, anchor, source: 'edited'};
      say(text || `Using ${capture.original.notes.length} notes from the song capture.`);
      pinSounds();
      draw();
      onAdopted();
      return true;
    },
    captureSync: () => capture?.sync || null,
    captureSound: () => capture?.sound || null,
    // The creative dock (#65): observe(fn) is told when the capture, its draft or the placement changes (returns an
    // unsubscribe); setAnchor(beat) moves the insertion point of the next plan (a prepared plan is discarded, never
    // silently moved); draft() describes the draft for the Arrangement's ghost lane. None of them writes.
    observe(fn) { observers.add(fn); return () => observers.delete(fn); },
    setAnchor(beat) {
      const value = Math.max(0, Number(beat) || 0);
      if (Math.abs(value - placement.anchor) < 1e-9) return;
      placement = {...placement, anchor: value};
      if (plan) { plan = null; say('The insertion point moved: prepare the notes again to add them.', true); drawStatus(); }
      drawTransfer();
    },
    target: () => placement.target,
    setTarget(value) {
      if (!value || value === placement.target) return;
      placement = {...placement, target: value};
      if (plan) { plan = null; say('The target changed: prepare the notes again to add them.', true); drawStatus(); }
      drawTransfer();
    },
    draft() {
      const project = detail?.project.id ?? null;
      if (recorder.recording) return {project, state: 'recording', seconds: recorder.seconds, anchor: placement.anchor, notes: [], count: capturedNotes, sound: soundName()};
      if (!capture) return added ? {project, state: 'added', anchor: placement.anchor, added: {...added}} : null;
      const notes = sourceNotes();
      return {project, state: notes.length ? 'ready' : 'empty', anchor: placement.anchor, seconds: capture.present.length,
        notes: notes.map(n => ({key: n.key, onset: n.onset, offset: n.offset})), count: notes.length, edited: edited(capture),
        source: placement.source, sync: capture.sync || null, sound: capture.sound?.kind === 'reference' ? 'reference tone' : capture.sound?.name || 'reference tone',
        plan: plan && {first: plan.first, last: plan.last, target: plan.targetLabel, plays: plan.plays, revision: plan.revision, extendBy: plan.extendBy || 0},
        added: added && {...added}};
    },
    // Whether a draft of this page would be lost: a capture running or an edited capture not added.
    unsaved: () => recorder.recording || edited(capture) || [...projectTakes.values()].some(item => edited(item.capture)),
    // Repaints the keyboard's inspector (Studio calls this where it would otherwise show the score's inspector).
    inspect,
    get enabled() { return enabled; },
    probe: Object.freeze({
      held: () => notes.held.map(n => ({key: n.key, velocity: n.velocity})), sustained: () => notes.sustained.map(n => n.key),
      voices: () => audition.voices, sounding: () => audition.sounding, stats: () => ({...audition.stats, scheduling: audition.stats.scheduling.slice(), log: audition.stats.log.slice()}),
      latency: () => audition.latency(), analyser: () => audition.analyser, context: () => audition.context,
      actions: () => Object.fromEntries([...mapped.actions].map(([id, a]) => [id, {...a, code: bound.get(id) || null}])),
      settings: () => ({...settings}), axis: () => lastAxis, profile: () => profileId, selected: () => selected, codes: () => Object.fromEntries(codeToKey), capture: () => capture && {notes: sourceNotes(), report: capture.report}, take: () => editor.probe(),
      recording: () => recorder.recording, plan: () => plan && {events: plan.events, steps: plan.steps},
      sound: () => ({...audition.sound.identity, family: audition.sound.family, capabilities: audition.sound.capabilities, bytes: audition.sound.bytes || 0}),
      sounds: () => ({size: sounds.size, bytes: sounds.bytes, keys: sounds.keys(), preparing: sounds.preparing, stats: {...sounds.stats}}),
      picker: () => ({open: picker.open, note: picker.note, preparing: picker.preparing && {...picker.preparing, row: picker.preparing.row.id}, listing: picker.listing}),
      locked: () => external,
    }),
  };
  return api;
}
