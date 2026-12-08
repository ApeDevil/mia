// SPDX-License-Identifier: GPL-3.0-or-later
// Studio → Keyboard (#37): play notes and chords from the computer keyboard or a calibrated ergonomic keyboard, hear
// them at once from a small audition synthesizer on this device, and capture a performed idea into editable notes.
//
// Musical keys are captured only while musical mode is explicitly on. Text fields, browser and system shortcuts
// (any key with Ctrl, Alt or Meta) and keys the profile does not use keep their normal behaviour; Escape always
// leaves musical mode and releases every note. Losing focus, hiding the page, leaving the workspace, changing the
// transport's source and "All notes off" release everything. Auditioning never writes: only "Add notes" applies one
// exact-revision composition batch (one revision, one undo step). Controller settings, calibrations and imported
// layouts are browser-local preferences and never reach the score or the server.
import {escape, icon, preference, remember} from '/ui.js';
import {CONVENTIONAL, SPLIT_DEMO, DEFAULT_SETTINGS, DYNAMICS, FALLBACK_SCALES, CHROMATIC, RESERVED_CODES, codeLabel,
  validateLayout, binding, diagnose, survey, codeIndex, vilBinding, mapLayout, applyControl, createNoteState, noteName, chordName} from '/keyboard-model.js';
import {LYNX_V4} from '/lynx-v4-layout.js';
import {createAudition} from '/keyboard-audition.js';
import {MAX_CAPTURE_NOTES, MAX_CAPTURE_SECONDS, createRecorder, performedNotes, placedNotes, noteRequests, buildCapturePlan} from '/keyboard-capture.js';
import {createTake, createTakeEditor, edited} from '/keyboard-take-view.js';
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
const UNIT = 44;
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
const editable = target => target?.closest?.('input,textarea,select,[contenteditable=""],[contenteditable=true]');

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

export function createKeyboardPanel({op, notice, refresh, transport}) {
  let container = null, detail = null, enabled = false, scales = FALLBACK_SCALES, scaleSource = 'fallback', hostLabels = new Map();
  let settings = {...DEFAULT_SETTINGS, ...preference('keyboard-settings', {})};
  let profileId = preference('keyboard-profile', 'piano');
  let imported = (preference('keyboard-layouts', []) || []).flatMap(item => { try { return [validateLayout(item)]; } catch { return []; } });
  let calibrations = preference('keyboard-calibration', {}) || {};
  // Where a layout's binding came from and what each unreadable switch sends ({layoutId: {source, layer, emits}}),
  // from an imported Vial keymap. Browser-local, like the calibration it accompanies.
  let bindingNotes = preference('keyboard-binding-notes', {}) || {};
  let zoom = Math.max(0, ZOOMS.indexOf(preference('keyboard-zoom', 1)));
  let selected = null;                    // the switch last pressed or clicked, shown in the inspector
  let inspectorEl = null, reveal = null;
  let calibrating = null;                 // {keys: [...ids], index}
  let message = '', profile = null, mapped = null, codeToKey = new Map(), bound = new Map();
  const pressedKeys = new Map();          // source → layout key id (for highlighting)
  const controlSources = new Map();       // source → control held (sustain)
  const audition = createAudition({gain: preference('keyboard-gain', 0.5)});
  const recorder = createRecorder();
  let targets = null;
  // The capture is a take (keyboard-take-view.js): recorded events, performed notes and a page-local edit draft. Each
  // project keeps its own take, prepared notes and placement while this page is open.
  let capture = null, captureId = 0, plan = null, added = null, placement = {target: '', anchor: 0, snap: '', sustain: 'sounding', extend: true, name: '', source: 'edited'};
  const projectTakes = new Map();
  let capturedNotes = 0;
  const editor = createTakeEditor({transport, notice, onEdit: () => { if (plan) { plan = null; message = 'The notes changed: prepare them again to add them.'; drawStatus(); } drawTransfer(); }});
  window.addEventListener('beforeunload', event => {
    if ([capture, ...[...projectTakes.values()].map(item => item.capture)].some(item => edited(item))) { event.preventDefault(); event.returnValue = ''; }
  });

  const BUILT_IN_DEVICES = [LYNX_V4];
  const sink = {
    on(note) {
      audition.on(note, note.at);
      if (recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at: note.at}) && ++capturedNotes >= MAX_CAPTURE_NOTES) limitStop(`Capture stopped at its limit of ${MAX_CAPTURE_NOTES} notes`);
    },
    off(note) { audition.off(note); recorder.record({type: 'off', id: note.id, at: note.at}); },
    sustain(down, at) { recorder.record({type: 'sustain', down, at}); },
  };
  const notes = createNoteState(sink);
  const now = () => performance.now();

  // ---- Profiles ----------------------------------------------------------------------------------------------
  function profiles() {
    const list = [{id: 'piano', name: 'Computer keyboard · piano rows', group: 'Computer keyboard', layout: CONVENTIONAL, mapping: 'piano'},
      {id: 'scale-rows', name: 'Computer keyboard · scale rows', group: 'Computer keyboard', layout: CONVENTIONAL, mapping: 'scale-rows'}];
    // A layout imported into this browser with a built-in device's id replaces that built-in copy.
    for (const layout of BUILT_IN_DEVICES) if (!imported.some(l => l.id === layout.id)) list.push({id: `lynxtone-${layout.id}`, name: `LYNXtone · ${layout.name}`, group: 'LYNX devices', layout, mapping: 'lynxtone'});
    for (const layout of imported) list.push({id: `lynxtone-${layout.id}`, name: `LYNXtone · ${layout.name}`, group: 'Devices in this browser', layout, mapping: 'lynxtone', imported: true});
    list.push({id: 'lynxtone-split-demo', name: 'LYNXtone · demo layout (synthetic)', group: 'Demo, not a real device', layout: SPLIT_DEMO, mapping: 'lynxtone'});
    return list;
  }
  function remap() {
    profile = profiles().find(item => item.id === profileId) || profiles()[0];
    profileId = profile.id;
    mapped = mapLayout(profile.layout, {...settings, mapping: profile.mapping}, scales);
    bound = binding(profile.layout, calibrations[profile.layout.id] || {});
    // One host code plays one switch: a switch the mapping uses wins a shared code over one it does not.
    codeToKey = codeIndex(bound, new Set(mapped.actions.keys()));
  }
  const velocity = () => DYNAMICS[settings.dynamics][1];
  const save = () => { remember('keyboard-settings', settings); remember('keyboard-profile', profileId); };

  // ---- Musical mode and input --------------------------------------------------------------------------------
  function enable() {
    if (enabled) return;
    enabled = true;
    document.body.classList.add('musical-keys');
    message = 'Musical keys are on. Press Esc to leave; text fields and shortcuts keep working.';
    draw();
    container?.querySelector('[data-kb-surface]')?.focus({preventScroll: true});
  }
  function disable(text = 'Musical keys are off. All notes were released.') {
    const released = release('mode');
    enabled = false;
    document.body.classList.remove('musical-keys');
    message = text + (released ? ` (${released} released)` : '');
    draw();
  }
  // All notes off: every held and sustained note ends now; nothing keeps sounding.
  function release(reason = 'panic') {
    const count = notes.panic(now());
    pressedKeys.clear(); controlSources.clear();
    audition.allOff();
    if (reason !== 'mode' && container) paintHeld();
    return count;
  }

  function keyFromEvent(event) { return codeToKey.get(event.code); }

  function onKeyDown(event) {
    if (!container?.isConnected) return;
    if (calibrating) { calibrateKey(event); return; }
    if (!enabled) return;
    if (event.code === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); disable(); return; }
    if (editable(event.target)) return;
    if (event.target?.closest?.('[data-take-scroll]')) return;    // the capture timeline has its own editing keys
    if (event.ctrlKey || event.metaKey || event.altKey) {
      // A system shortcut can swallow later key-ups (notably with Meta), so held notes are released first.
      if (['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight'].includes(event.code) && notes.held.length) { release('modifier'); message = 'Notes released: the Meta key can hide key releases.'; drawStatus(); }
      return;
    }
    const id = keyFromEvent(event);
    const action = id && mapped.actions.get(id);
    if (!action) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;                    // auto-repeat is never a new note
    press(`k:${event.code}`, id, action, event.timeStamp || now());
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
      notes.press(source, action.key, velocity(), at);
      pressedKeys.set(source, id);
    } else if (action.control === 'sustain') {
      controlSources.set(source, 'sustain');
      pressedKeys.set(source, id);
      notes.setSustain(true, at);
    } else {
      // Register, octave and dynamics change the mapping of the next presses; held notes keep their pitch.
      settings = applyControl(settings, action);
      save();
      remap();
      draw();
      return;
    }
    paintHeld();
  }
  function lift(source, at) {
    const control = controlSources.get(source);
    if (control === 'sustain') { controlSources.delete(source); notes.setSustain(false, at); }
    else {
      const note = notes.release(source, at);
      if (note) recorder.record({type: 'release', id: note.id, at});
    }
    pressedKeys.delete(source);
    paintHeld();
  }
  const onBlur = () => { if (notes.held.length || notes.sustained.length) { release('focus'); message = 'Focus left the page: all notes were released.'; drawStatus(); } };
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
    message = '';
    draw();
  }
  function calibrateKey(event) {
    if (editable(event.target)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.code === 'Escape') { calibrating = null; message = 'Calibration ended.'; draw(); return; }
    const id = calibrating.keys[calibrating.index];
    if (RESERVED_CODES.has(event.code)) { message = `${event.code} is reserved (shortcuts, focus or leaving musical keys) and cannot play a note. Choose another key or Skip.`; drawStatus(); return; }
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
    if (calibrating.index >= calibrating.keys.length) { calibrating = null; message = 'Calibration complete. Check the diagnostics below.'; }
    draw();
  }

  // ---- Capture -----------------------------------------------------------------------------------------------
  // Capturing again or discarding never silently loses an edited draft: the editor asks first.
  function startCapture({confirmed = false} = {}) {
    if (!confirmed && edited(capture)) {
      editor.confirm({kind: 'replace', text: 'Capture again replaces this capture and its edited notes (they were not added).', yes: 'Replace and capture', no: 'Keep editing',
        noText: 'The edited capture is kept.', onYes: () => startCapture({confirmed: true})});
      return;
    }
    editor.pause();
    const at = now();
    recorder.start(at);
    capturedNotes = 0;
    capture = null; plan = null; added = null;
    // Notes already sounding when the capture starts begin at its start.
    for (const note of [...notes.held, ...notes.sustained]) recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at});
    if (notes.sustain) recorder.record({type: 'sustain', down: true, at});
    message = 'Capturing. Play your idea; Stop when it is done. Nothing is written while you play.';
    if (!enabled) enable(); else draw();
  }
  // Stop: notes still held or sustained end at Stop (they are reported), and the capture editor opens below.
  function stopCapture() {
    if (!recorder.recording) return;
    recorder.stop(now());
    const length = recorder.length, events = recorder.events, performed = performedNotes(events, length);
    const extended = performed.notes.filter(n => n.end - n.release > 1e-6).length;
    capture = createTake({id: ++captureId, events, length, performed: performed.notes,
      report: {pedal: performed.pedal, heldAtStop: performed.heldAtStop, extended, unsupported: ['key pressure and release velocity (computer keys are binary)']}});
    placement.source = 'edited';
    message = capture.original.notes.length ? `Captured ${capture.original.notes.length} notes in ${length.toFixed(2)} s. Listen, edit them below, then prepare them for the project.`
      : 'The capture has no notes. Nothing was written.';
    draw();
    container?.querySelector('[data-kb-take]')?.scrollIntoView({block: 'nearest'});
  }
  // A limit ends the capture (keeping what was played) and says so; it is not an error of the performance.
  function limitStop(text) {
    if (!recorder.recording) return;
    stopCapture();
    message = `${text}. ${capture?.original.notes.length || 0} notes were kept; capture again to continue the idea.`;
    drawStatus();
  }
  function discardCapture({confirmed = false} = {}) {
    if (!confirmed && edited(capture)) {
      editor.confirm({kind: 'discard', text: 'Discard this capture and its edited notes? They were not added and cannot be recovered.', yes: 'Discard', no: 'Keep',
        noText: 'The capture is kept.', onYes: () => discardCapture({confirmed: true})});
      return;
    }
    editor.pause(); recorder.clear(); capture = null; plan = null; message = 'Capture discarded. Nothing was written.'; draw();
  }
  // The notes a plan places: the edited draft (default) or, when explicitly chosen, the notes as played.
  const sourceNotes = () => capture ? placedNotes(placement.source === 'original' ? capture.original.notes : capture.present.notes, placement.sustain) : [];

  async function prepare(values) {
    plan = null; added = null;
    if (!capture?.original.notes.length) throw new Error('Capture an idea first.');
    placement = {target: values.target, anchor: Number(values.anchor), snap: values.snap, sustain: values.sustain, extend: values.extend === 'on',
      name: (values.name || '').trim() || `Keyboard idea ${stamp()}`, source: values.source === 'original' ? 'original' : 'edited'};
    const chosen = sourceNotes(), rev = capture.present.rev;
    if (!chosen.length) throw new Error('The chosen notes are empty: restore or undo an edit, or choose the original capture.');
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
      + '; velocities from named dynamics, not touch.';
    const built = buildCapturePlan({notes: chosen, beats: pairs, anchor: placement.anchor, minimum: DIVISION_BEATS[placement.snap] || 1 / 16,
      arrangement: detail.project.beats, extend: placement.extend, name: placement.name, description,
      target: kind === 'track' ? {track: id} : {instrument: id, trackName: placement.name}});
    if (capture.present.rev !== rev) throw new Error('The notes changed while preparing. Prepare them again.');
    plan = {...built, revision, capture: capture.id, rev, source: placement.source, count: chosen.length, targetLabel: kind === 'track' ? `Track ${track?.name || id}` : `a new Track playing ${instrument?.name || id}`,
      instrument: kind === 'track' ? detail.project.instruments.find(i => i.id === track?.instrument)?.name || track?.instrument : instrument?.name || id,
      timing: placement.snap ? `snapped to ${placement.snap}` : 'performed timing'};
    return '';
  }
  async function commit() {
    if (!plan || plan.capture !== capture?.id) { plan = null; throw new Error('The prepared notes belong to an earlier capture. Prepare them again.'); }
    if (plan.rev !== capture.present.rev || plan.source !== placement.source) { plan = null; throw new Error('The notes changed after they were prepared. Prepare them again.'); }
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
    added = {revision: result.revision, events: prepared.events.length, target: prepared.targetLabel, instrument: prepared.instrument};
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

  // ---- Drawing -----------------------------------------------------------------------------------------------
  const emitsOf = id => bindingNotes[profile.layout.id]?.emits?.[id] || profile.layout.keys.find(k => k.id === id)?.emits || 'none';
  function keyLabel(id) {
    const code = bound.get(id);
    return code ? hostLabels.get(code) || codeLabel(code) : EMIT_SHORT[emitsOf(id)] || '—';
  }
  const actionText = action => action?.type === 'note' ? `${noteName(action.key, mapped.flats)}${action.degree ? `, degree ${action.altered ? '♭' : ''}${action.degree}` : ''}`
    : action ? CONTROL_NAMES[action.control] : 'Unassigned';
  const place = k => [k.hand && `${k.hand} hand`, k.finger, k.role || (k.comfort ? `thumb comfort ${k.comfort}` : '')].filter(Boolean).join(' ');
  function diagram() {
    const keys = profile.layout.keys;
    const minX = Math.min(...keys.map(k => k.x)), minY = Math.min(...keys.map(k => k.y));
    const maxX = Math.max(...keys.map(k => k.x + k.w)), maxY = Math.max(...keys.map(k => k.y + k.h));
    const X = x => 8 + (x - minX) * UNIT, Y = y => 8 + (y - minY) * UNIT;
    const W = (maxX - minX) * UNIT + 16, H = (maxY - minY) * UNIT + 16;
    const duplicates = new Set(diagnose(profile.layout, bound).duplicates.flatMap(d => d.keys));
    const calibratingId = calibrating?.keys[calibrating.index];
    // Hand grouping: one panel behind each hand's finger switches and one behind its thumb switches.
    const modules = [];
    for (const hand of ['left', 'right']) for (const thumb of [false, true]) {
      const group = keys.filter(k => k.hand === hand && (k.finger === 'thumb') === thumb);
      if (!group.length || !keys.some(k => k.finger === 'thumb')) continue;
      const x0 = Math.min(...group.map(k => X(k.x))) - 4, y0 = Math.min(...group.map(k => Y(k.y))) - 4;
      const x1 = Math.max(...group.map(k => X(k.x + k.w))), y1 = Math.max(...group.map(k => Y(k.y + k.h)));
      modules.push(`<rect class="kb-module ${thumb ? 'thumb' : 'fingers'}" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="10"><title>${hand === 'left' ? 'Left' : 'Right'} ${thumb ? 'thumb' : 'finger'} switches</title></rect>`);
    }
    const body = keys.map(k => {
      const action = mapped.actions.get(k.id);
      const x = X(k.x), y = Y(k.y), w = k.w * UNIT - 4, h = k.h * UNIT - 4;
      const label = action?.type === 'note' ? noteName(action.key, mapped.flats) : action ? CONTROL_LABELS[action.control] : '';
      const classes = ['kb-key', action ? action.type : 'idle', k.role === 'home' ? 'home' : '', bound.has(k.id) ? '' : 'unbound',
        duplicates.has(k.id) ? 'duplicate' : '', k.id === calibratingId ? 'calibrating' : '', k.id === selected ? 'selected' : '',
        action?.degree === 1 && !action.altered ? 'tonic' : ''].filter(Boolean).join(' ');
      const where = place(k);
      const name = `${actionText(action)}; ${profile.layout.kind === 'device' ? `switch ${k.label}; ` : ''}${where ? where + '; ' : ''}key ${keyLabel(k.id)}`;
      return `<g class="${classes}" data-kb-key="${escape(k.id)}" data-finger="${escape(k.finger || '')}" transform="rotate(${k.r} ${x + w / 2} ${y + h / 2})"
        role="button" aria-label="${escape(name)}"><title>${escape(name)}</title>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/>
        ${k.finger ? `<rect class="kb-finger" x="${x + 6}" y="${y + 3}" width="${w - 12}" height="3" rx="1.5"/>` : ''}
        ${k.role === 'home' ? `<path class="kb-home" d="M${x + w / 2 - 6} ${y + h - 6}h12"/>` : ''}
        <text class="kb-note" x="${x + w / 2}" y="${y + h / 2 - 1}">${escape(label)}</text>
        <text class="kb-code" x="${x + w / 2}" y="${y + h - 10}">${escape(keyLabel(k.id))}</text></g>`;
    }).join('');
    const hands = ['left', 'right'].filter(hand => keys.some(k => k.hand === hand)).map(hand => {
      const xs = keys.filter(k => k.hand === hand && k.finger !== 'thumb').map(k => k.x);
      const xs2 = xs.length ? xs : keys.filter(k => k.hand === hand).map(k => k.x);
      return `<text class="kb-hand" x="${(X(Math.min(...xs2)) + X(Math.max(...xs2) + 1)) / 2}" y="${H + 8}">${hand === 'left' ? 'Left hand' : 'Right hand'}${profile.mapping === 'lynxtone' ? ` · ${noteName(12 * (settings[hand] + 1) + settings.root, mapped.flats)}` : ''}</text>`;
    }).join('');
    const scale = ZOOMS[zoom];
    const size = scale === 1 ? `width:100%;max-width:${Math.round(W * 1.15)}px` : `width:${Math.round(W * scale * 1.15)}px;max-width:none`;
    return `<svg class="kb-diagram" data-kb-diagram data-kb-zoom="${scale}" style="${size};aspect-ratio:${W} / ${H + 14}" viewBox="0 0 ${W} ${H + 14}" role="group"
      aria-label="${escape(profile.layout.name)}: ${keys.length} switches">${modules.join('')}${body}${hands}</svg>`;
  }

  function heldSummary() {
    const keys = [...notes.held, ...notes.sustained].map(n => n.key).sort((a, b) => a - b);
    const names = [...new Set(keys)].map(k => noteName(k, mapped.flats));
    const chord = chordName(keys, mapped.flats);
    return {text: names.length ? names.join(' ') : 'No notes held', chord};
  }
  function paintHeld() {
    if (!container) return;
    const active = new Set(pressedKeys.values());
    for (const node of container.querySelectorAll('[data-kb-key]')) node.classList.toggle('held', active.has(node.dataset.kbKey));
    drawStatus();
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
      ${latency.handled_ms != null ? `<span class="quiet" title="Measured in this browser: event to scheduled sound, plus the audio buffer the browser reports. Device output latency is not included unless the browser reports it.">Input → sound ${latency.handled_ms.toFixed(1)} ms${latency.base_ms != null ? ` · buffer ${latency.base_ms.toFixed(1)} ms` : ''}${latency.output_ms ? ` · output ${latency.output_ms.toFixed(1)} ms` : ''}</span>` : ''}`;
    const note = container.querySelector('[data-kb-message]');
    if (note) note.textContent = message;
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
      <p class="quiet">A key is identified by its position code (KeyboardEvent.code), a host position rather than the switch: switches that send the same code cannot be told apart, and a character printed by a German or other host layout is not the code.${cells ? ' A keymap saved by Vial (.vil) binds every switch from its matrix cell on the chosen layer.' : ''}</p></details>`;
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
    if (!usable.length) return `<p class="quiet">This project has no Instrument that can play these notes yet. Create one in Studio Editor (Sample instruments) or Sound Lab, then add the capture. You can keep auditioning meanwhile.</p>
      <div class="tools"><button type="button" data-action="studio-mode" data-value="Editor">${icon('pattern')}<span class="label-text">Open Studio Editor</span></button></div>`;
    return `<form class="tools kb-place" data-kb-form="prepare">
      <label title="Which notes to add: the edited draft or the notes exactly as played">Notes <select name="source"><option value="edited" ${placement.source !== 'original' ? 'selected' : ''}>${edited(capture) ? 'Edited notes' : 'Notes as played'} (${capture.present.notes.length})</option>${edited(capture) ? `<option value="original" ${placement.source === 'original' ? 'selected' : ''}>Original capture (${capture.original.notes.length})</option>` : ''}</select></label>
      <label>Play on <select name="target" required>${choices.map(([value, label, reason]) =>
        `<option value="${escape(value)}" ${value === placement.target ? 'selected' : ''} ${reason ? 'disabled' : ''}>${escape(label)}${reason ? ' — ' + escape(reason) : ''}</option>`).join('')}</select></label>
      <label>At beat <input name="anchor" type="number" min="0" step="any" value="${placement.anchor}" required></label>
      <label>Timing <select name="snap">${SNAPS.map(([value, label]) => `<option value="${value}" ${value === placement.snap ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Sustain <select name="sustain"><option value="sounding" ${placement.sustain === 'sounding' ? 'selected' : ''}>Lengthen notes as heard</option><option value="keys" ${placement.sustain === 'keys' ? 'selected' : ''}>Key lengths (pedal not written)</option></select></label>
      <label>Pattern <input name="name" maxlength="80" value="${escape(placement.name || `Keyboard idea ${stamp()}`)}"></label>
      <label class="choice"><input type="checkbox" name="extend" ${placement.extend ? 'checked' : ''}> Append a Section if the idea passes the end</label>
      <button>${icon('preview')}<span class="label-text">Prepare notes</span></button></form>`;
  }
  function planView() {
    if (!plan) return '';
    return `<div class="melody-plan" data-kb-plan><p><strong>${plan.events.length} ${plan.source === 'original' ? 'original' : edited(capture) ? 'edited' : ''} notes</strong> on ${escape(plan.targetLabel)} from beat ${plan.first.toFixed(3)} to ${plan.last.toFixed(3)}, ${escape(plan.timing)}, at project revision <code>${short(plan.revision)}</code>.${plan.extendBy ? ` The arrangement grows by a Section of ${plan.extendBy} beats.` : ''}</p>
      ${plan.trimmed.length ? `<p class="quiet">${plan.trimmed.length} repeated notes of the same key were shortened where the next one starts.</p>` : ''}
      ${plan.outside.length ? `<p class="take-warning">${plan.outside.length} notes are left out: ${escape(plan.outside[0].reason)}.</p>` : ''}
      <div class="tools">${kbButton('add', `Add ${plan.events.length} notes`, 'commit', {cls: 'primary'})}<button type="button" data-kb="discard-plan">Discard</button></div>
      <p class="quiet">One Pattern and one Clip as a single revision; Undo restores the previous revision.</p></div>`;
  }
  // Capture tools live in the workspace toolbar. Below the keyboard, the capture editor (keyboard-take-view.js) shows a
  // finished capture; this section transfers the chosen notes into the project and shows what was added.
  function transferView() {
    if (recorder.recording || (!capture && !added)) return '';
    let body = '';
    if (capture?.original.notes.length) {
      const r = capture.report;
      body += `<p class="quiet">Written: each note's key, start, length and velocity. Not representable: ${escape(r.unsupported.join('; '))}${r.pedal ? '; the sustain pedal itself (choose how it shapes the notes under Sustain)' : ''}.</p>`;
      body += placementForm() + planView();
    }
    if (added) body += `<div class="kb-added surface" data-kb-added><p>Added ${added.events} notes to ${escape(added.target)}. You heard the audition sound; to hear them on <strong>${escape(added.instrument || 'the Instrument')}</strong>, render the project.</p>
      <div class="tools"><button type="button" data-action="render-project">${icon('render')}<span class="label-text">Render the project</span></button><button type="button" data-action="studio-mode" data-value="Arrangement">${icon('arrangement')}<span class="label-text">Open Arrangement</span></button>${kbButton('undo', 'Undo adding the notes', 'undo')}</div></div>`;
    if (!body) return '';
    return `<section class="surface kb-transfer" aria-label="Add to the project"><h2>Add to the project</h2>${body}</section>`;
  }
  function drawTransfer() {
    const box = container?.querySelector('[data-kb-transfer]');
    if (!box) return;
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset?.kb || document.activeElement.name : null;
    box.innerHTML = transferView();
    if (focus) box.querySelector(`[data-kb="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
  }
  function drawCapture() {
    const host = container?.querySelector('[data-kb-take-host]');
    if (!host) return;
    editor.mount(host, recorder.recording ? null : capture, {discard: () => discardCapture()});
    drawTransfer();
  }

  // Grouped settings: musical key, registers, dynamics and sustain, the audition's level. Each control keeps a label
  // and its selected value; icons mark the group, not the value.
  function settingsView() {
    const all = [...scales, CHROMATIC];
    const names = mapped.flats ? ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'] : ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    const key = parseKeyLabel(detail?.project?.key);
    const lynx = profile.mapping === 'lynxtone';
    const register = hand => `<span class="kb-stepper"><button type="button" data-kb="register" data-value="${hand}:-1" aria-label="${hand} register down" title="${hand === 'left' ? 'Left' : 'Right'} hand an octave lower">−</button><output data-kb-register="${hand}">${noteName(12 * (settings[hand] + 1) + settings.root, mapped.flats)}</output><button type="button" data-kb="register" data-value="${hand}:1" aria-label="${hand} register up" title="${hand === 'left' ? 'Left' : 'Right'} hand an octave higher">+</button></span>`;
    return `<form class="kb-settings" data-kb-form="settings">
      <fieldset class="kb-group" aria-label="Key and scale"><legend title="Key and scale">${icon('phrase')}<span class="sr-only">Key</span></legend>
        <label>Root <select name="root">${names.map((n, i) => `<option value="${i}" ${i === settings.root ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        ${profile.mapping === 'piano' ? '' : `<label>Scale <select name="scale">${all.map(s => `<option value="${escape(s.id)}" ${s.id === settings.scale ? 'selected' : ''}>${escape(s.name)}</option>`).join('')}</select></label>`}
        ${key ? `<button type="button" data-kb="project-key" title="Only the controller changes; the project key is not written">Project key (${escape(detail.project.key)})</button>` : ''}</fieldset>
      <fieldset class="kb-group" aria-label="Register"><legend title="Register">${icon('structure')}<span class="sr-only">Register</span></legend>
        ${lynx ? `<label>Left ${register('left')}</label><label>Right ${register('right')}</label>
          <label>Lower keys <select name="lowerRow"><option value="flat" ${settings.lowerRow === 'flat' ? 'selected' : ''}>Home ♭</option><option value="off" ${settings.lowerRow === 'off' ? 'selected' : ''}>Unassigned</option></select></label>`
          : `<label>Octave <span class="kb-stepper"><button type="button" data-kb="octave" data-value="-1" aria-label="Octave down" title="Octave down">−</button><output data-kb-octave>${settings.octave}</output><button type="button" data-kb="octave" data-value="1" aria-label="Octave up" title="Octave up">+</button></span></label>`}</fieldset>
      <fieldset class="kb-group" aria-label="Dynamics and sustain"><legend title="Dynamics and sustain">${icon('expression')}<span class="sr-only">Dynamics</span></legend>
        <label title="A computer key is not touch-sensitive: this sets the velocity of the next notes">Dynamics <select name="dynamics">${DYNAMICS.map(([n, v], i) => `<option value="${i}" ${i === settings.dynamics ? 'selected' : ''}>${n} (${v})</option>`).join('')}</select></label>
        <button type="button" data-kb="sustain-latch" aria-pressed="${notes.latched}" title="Keep sustain down until pressed again">Sustain latch</button>
        <label title="Audition volume">${icon('volume')}<span class="sr-only">Audition volume</span><input type="range" name="gain" min="0" max="1" step="0.05" value="${preference('keyboard-gain', 0.5)}" aria-label="Audition volume"></label></fieldset>
      </form>`;
  }

  function profileSelect() {
    const groups = new Map();
    for (const p of profiles()) groups.set(p.group, [...(groups.get(p.group) || []), p]);
    return `<label class="kb-profile" title="Layout and mapping">${icon('keys')}<span class="sr-only">Profile</span><select name="profile" form="kb-profile-form" aria-label="Profile">${[...groups].map(([group, list]) =>
      `<optgroup label="${escape(group)}">${list.map(p => `<option value="${escape(p.id)}" ${p.id === profileId ? 'selected' : ''}>${escape(p.name)}</option>`).join('')}</optgroup>`).join('')}</select></label>`;
  }

  function toolbar() {
    const recording = recorder.recording;
    return `<div class="kb-toolbar" role="toolbar" aria-label="Keyboard">
      ${kbButton('keys', enabled ? 'Musical keys on' : 'Musical keys', 'toggle', {cls: enabled ? 'primary' : '', pressed: enabled, title: enabled ? 'Esc leaves musical keys' : 'Play notes from your keyboard'})}
      ${kbButton('silence', 'All notes off', 'panic', {title: 'Release every held and sustained note'})}
      <span class="toolbar-divider"></span>
      <form id="kb-profile-form" data-kb-form="settings" class="kb-profile-form">${profileSelect()}</form>
      <label class="kb-file" title="Import a layout descriptor (mia-keyboard-layout/1) into this browser">${icon('import')}<span class="label-text">Import layout…</span><input type="file" accept=".json,application/json" data-kb-import="layout"></label>
      <span class="toolbar-divider"></span>
      ${recording ? kbButton('stop', 'Stop capture', 'capture-stop', {cls: 'primary'}) : kbButton('record', capture ? 'Capture again' : 'Capture', 'capture-start', {title: 'Record what you play; nothing is written until you add it'})}
</div>`;
  }

  // One line for problems that stop keys the mapping uses from playing: always visible where the artist plays.
  function warningLine() {
    const {count} = problems();
    if (!count || calibrating) return '';
    return `<p class="kb-warning take-warning" data-kb-warning>${icon('warn')} ${count === 1 ? '1 key' : `${count} keys`} this mapping uses cannot be told apart or read. ${kbButton('calibrate', 'Calibrate', 'calibrate')} <button type="button" data-kb="show-diagnostics">Details</button></p>`;
  }

  function draw() {
    if (!container) return;
    remap();
    const focus = container.contains(document.activeElement) ? document.activeElement.dataset?.kb || document.activeElement.name : null;
    if (!container.querySelector('[data-kb-main]')) container.innerHTML = '<div data-kb-main></div><div data-kb-take-host></div><div data-kb-transfer></div>';
    container.querySelector('[data-kb-main]').innerHTML = `<section class="surface kb-play ${enabled ? 'enabled' : ''}" data-kb-mode="${enabled ? 'on' : 'off'}" aria-label="Musical keyboard">
      ${toolbar()}
      <p class="kb-mode-note muted ${enabled ? 'on' : ''}" data-kb-mode-note>${enabled ? '<strong>Musical keys are on.</strong> Esc leaves; text fields and Ctrl/Alt/⌘ shortcuts keep working.'
        : 'Musical keys are off: keys type as usual. Turn them on, or click and hold a key below.'}</p>
      ${settingsView()}
      ${warningLine()}
      ${calibrationView()}
      <div class="kb-surface" tabindex="0" data-kb-surface aria-label="Musical keyboard: ${escape(profile.name)}">${diagram()}</div>
      <div class="kb-foot"><div class="kb-status tools" data-kb-status></div>
        <div class="kb-zoom" role="group" aria-label="Diagram size">${kbTool('fit', 'Fit to width', 'zoom', '0', zoom === 0)}${kbTool('zoom-out', 'Smaller', 'zoom', String(zoom - 1), zoom === 0)}${kbTool('zoom-in', 'Larger', 'zoom', String(zoom + 1), zoom === ZOOMS.length - 1)}</div></div>
      <p role="status" class="muted" data-kb-message></p></section>`;
    drawCapture();
    paintHeld();
    paintInspector();
    if (focus) container.querySelector(`[data-kb="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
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
    const kind = {device: 'Device', demo: 'Demo, not a device', computer: 'Computer keyboard'}[layout.kind] || 'Layout';
    const notesUsed = [...mapped.actions.values()].filter(a => a.type === 'note').length, controls = mapped.actions.size - notesUsed;
    const help = layout.kind === 'device' && bound.size ? '' : `<details class="kb-help" data-kb-help><summary>Use your LYNX</summary><ol>
      <li>Choose <strong>LYNXtone · LYNX v4</strong> under LYNX devices. Another device can bring its own layout descriptor (<code>mia-keyboard-layout/1</code>) with <strong>Import layout…</strong>; it stays in this browser.</li>
      <li>It plays the LYNXgram keymap (Vial layer 0). If your Vial keymap differs, import the one you saved (<strong>Import Vial keymap…</strong>) or <strong>Calibrate keys…</strong> by pressing them. Mia remembers it in this browser.</li>
      <li>Check the switches listed under Layout and calibration.</li></ol></details>`;
    return `<div class="resize-handle" data-resize="inspector" title="Drag to resize inspector"></div>
      <div class="kb-inspector" data-kb-inspector>
      <p class="eyebrow">Keyboard profile</p><h2>${escape(layout.name)}</h2>
      <p><span class="badge ${layout.kind === 'demo' ? 'warning' : ''}" data-kb-kind="${escape(layout.kind)}">${escape(kind)}</span> ${layout.private ? '<span class="badge" title="Derived from private sources; it stays in this browser">Private · local</span>' : ''}</p>
      <p class="quiet">${escape(layout.origin)}${layout.geometry ? ` · ${escape(layout.geometry)}` : ''}</p>
      <p class="quiet" data-kb-counts>${layout.keys.length} switches · ${notesUsed} play notes · ${controls} controls · ${layout.keys.length - mapped.actions.size} unassigned · ${escape(profile.mapping === 'lynxtone' ? 'LYNXtone harmonic fingers' : profile.mapping === 'piano' ? 'Piano rows' : 'Scale rows')}</p>
      ${help}
      <h3>Selected key</h3><div data-kb-selected>${selectedView()}</div>
      ${diagnostics()}
      <details class="kb-legend-box"><summary>Legend</summary><p class="quiet kb-legend">Top line: note or control; bottom line: the key that plays it, or what the switch sends instead (mouse, layer, mod+, custom, — nothing).${layout.keys.some(k => k.finger) ? ' Stripe: finger (index, middle, ring, pinky, thumb). Bar: home key.' : ''} Outline: the tonic. Dashed: no readable key. Orange: a shared code.</p></details>
      <p class="quiet" data-kb-sound>The sound is a light audition synthesizer on this device, not the assigned Instrument: render the project to hear the Instrument.</p>
      <p class="quiet">${scaleSource === 'knowledge' ? 'Scales from the knowledge collection.' : 'Scales: built-in fallback (the knowledge collection was not read).'} Settings, layouts and calibration stay in this browser.</p>
      ${profile.imported ? `<div class="tools">${kbButton('delete', 'Remove this layout', 'remove-layout', {title: 'Remove the imported layout and its calibration from this browser'})}</div>` : ''}</div>`;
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
    try { const text = await task(); if (text !== undefined) message = text; } catch (error) { message = error.message; }
    draw();
  };

  // ---- Events ------------------------------------------------------------------------------------------------
  function onClick(event) {
    const target = event.target.closest('[data-kb]');
    if (!target) return;
    const action = target.dataset.kb;
    if (action === 'toggle') { enabled ? disable() : enable(); return; }
    if (action === 'panic') { const n = release('panic'); message = `All notes off${n ? ` (${n} released)` : ''}.`; drawStatus(); return; }
    if (action === 'octave') { settings = applyControl(settings, {control: Number(target.dataset.value) < 0 ? 'octave-down' : 'octave-up'}); save(); draw(); return; }
    if (action === 'register') { const [hand, step] = target.dataset.value.split(':'); settings = applyControl(settings, {control: Number(step) < 0 ? 'register-down' : 'register-up', hand}); save(); draw(); return; }
    if (action === 'sustain-latch') { notes.setSustain(!notes.latched, now(), {latch: true}); target.setAttribute('aria-pressed', String(notes.latched)); drawStatus(); return; }
    if (action === 'project-key') { const key = parseKeyLabel(detail?.project?.key); if (key) { settings = {...settings, root: key.root, scale: key.scale}; save(); message = `Controller set to ${detail.project.key}. The project is unchanged.`; draw(); } return; }
    if (action === 'calibrate') { startCalibration(); return; }
    if (action === 'calibrate-skip') { advance(); return; }
    if (action === 'calibrate-none') { assign(calibrating.keys[calibrating.index], null); advance(); return; }
    if (action === 'calibrate-end') { calibrating = null; message = 'Calibration ended.'; draw(); return; }
    if (action === 'reset-calibration') { forget(profile.layout.id); message = 'Calibration reset to the layout\'s default codes.'; draw(); return; }
    if (action === 'remove-layout') {
      const id = profile.layout.id;
      release('profile');
      imported = imported.filter(l => l.id !== id); remember('keyboard-layouts', imported);
      // A built-in device keeps the keymap binding of its id: the imported copy only replaced its geometry.
      const builtIn = BUILT_IN_DEVICES.some(l => l.id === id);
      if (!builtIn) forget(id);
      selected = null;
      profileId = builtIn ? `lynxtone-${id}` : imported.length ? `lynxtone-${imported[0].id}` : 'piano'; save();
      message = builtIn ? 'The imported copy was removed; the built-in layout and its keymap binding are back.' : 'The imported layout and its calibration were removed from this browser.'; draw(); return;
    }
    if (action === 'zoom') { zoom = Math.max(0, Math.min(ZOOMS.length - 1, Number(target.dataset.value))); remember('keyboard-zoom', ZOOMS[zoom]); draw(); return; }
    if (action === 'show-diagnostics') {
      const box = inspectorEl?.querySelector('[data-kb-diagnostics]');
      if (box) { box.open = true; box.scrollIntoView({block: 'nearest'}); box.querySelector('summary')?.focus(); }
      reveal?.();
      return;
    }
    if (action === 'capture-start') { startCapture(); return; }
    if (action === 'capture-stop') { stopCapture(); return; }
    if (action === 'capture-discard') { discardCapture(); return; }
    if (action === 'commit') { target.disabled = true; void busy(commit); return; }
    if (action === 'discard-plan') { plan = null; message = 'Prepared notes discarded. Nothing was written.'; draw(); return; }
    if (action === 'undo') { void busy(undo); }
  }
  function onChange(event) {
    const form = event.target.closest('[data-kb-form]');
    if (event.target.matches('[data-kb-import]')) { const file = event.target.files?.[0]; void (event.target.dataset.kbImport === 'keymap' ? importKeymap(file) : importLayout(file)); return; }
    if (event.target.name === 'vil-layer') { remember('keyboard-vil-layer', Math.max(0, Math.min(31, Number(event.target.value) || 0))); return; }
    if (!form) return;
    const {name, value} = event.target;
    if (form.dataset.kbForm === 'settings') {
      if (name === 'profile') { release('profile'); profileId = value; selected = null; calibrating = null; }
      else if (name === 'gain') { remember('keyboard-gain', Number(value)); audition.setGain(Number(value)); return; }
      else settings = {...settings, [name]: ['root', 'dynamics'].includes(name) ? Number(value) : value};
      save(); draw(); return;
    }
    if (form.dataset.kbForm === 'prepare') {
      placement = {...placement, [name]: event.target.type === 'checkbox' ? event.target.checked : name === 'anchor' ? Number(value) : value};
      plan = null;
      container.querySelector('[data-kb-plan]')?.remove();
      if (name === 'source') drawTransfer();
    }
  }
  async function importLayout(file) {
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new RangeError('A layout descriptor is at most 256 KiB');
      const layout = validateLayout(JSON.parse(await file.text()));
      if ([CONVENTIONAL.id, SPLIT_DEMO.id].includes(layout.id)) throw new RangeError(`The id ${layout.id} belongs to a built-in layout`);
      imported = [...imported.filter(l => l.id !== layout.id), layout];
      remember('keyboard-layouts', imported);
      release('profile');
      profileId = `lynxtone-${layout.id}`; selected = null; save();
      message = `Imported ${layout.name} (${layout.keys.length} switches) into this browser; it stays selected after a restart. ${layout.keys.some(k => k.cell) ? 'Import its Vial keymap or calibrate the keys, then check the inspector.' : 'Calibrate any key the inspector lists.'}`;
    } catch (error) { message = `The layout was not imported: ${error.message}`; }
    draw();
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
      message = `Bound ${report.bound} switches from ${file.name || 'the Vial keymap'} (layer ${layer}); ${report.unreadable.length} send no readable key${report.outside.length ? `; ${report.outside.length} cells are outside the keymap` : ''}. Nothing was uploaded.`;
    } catch (error) { message = `The keymap was not imported: ${error.message}`; }
    draw();
  }
  function forget(layoutId) {
    const nextCalibrations = {...calibrations}, nextNotes = {...bindingNotes};
    delete nextCalibrations[layoutId]; delete nextNotes[layoutId];
    calibrations = nextCalibrations; bindingNotes = nextNotes;
    remember('keyboard-calibration', calibrations); remember('keyboard-binding-notes', bindingNotes);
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

  return {
    // Shows the panel in `element` for the project `next` (a Studio detail). State (capture, settings) is kept
    // across re-renders of the same project; another project discards the capture and prepared notes.
    // `inspector` (optional) is the Studio inspector, which shows the keyboard's own context while it is open.
    async mount(element, next, {inspector = null, revealInspector = null} = {}) {
      // Each project keeps its own capture (and its edits), prepared notes and placement while the page is open.
      if (detail && detail.project.id !== next.project.id) {
        if (recorder.recording) stopCapture();
        editor.pause();
        // Its rendered preview audio is released and rendered again on return: only the open project holds PCM.
        if (capture) { capture.audio = {original: null, edited: null}; capture.pending = {original: false, edited: false}; }
        projectTakes.set(detail.project.id, {capture, plan: null, added, placement: {...placement}});
        const kept = projectTakes.get(next.project.id);
        projectTakes.delete(next.project.id);
        recorder.clear();
        ({capture, added} = kept || {capture: null, added: null});
        plan = null;
        placement = kept?.placement || {...placement, anchor: 0, target: '', source: 'edited'};
      }
      container = element; detail = next;
      if (inspectorEl !== inspector) {
        inspectorEl?.removeEventListener('click', onClick); inspectorEl?.removeEventListener('change', onChange);
        inspectorEl = inspector;
        inspectorEl?.addEventListener('click', onClick); inspectorEl?.addEventListener('change', onChange);
      }
      reveal = revealInspector;
      container.addEventListener('click', onClick);
      container.addEventListener('change', onChange);
      container.addEventListener('submit', onSubmit);
      container.addEventListener('pointerdown', onPointerDown);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) container.addEventListener(type, onPointerUp);
      draw();
      scalesLoaded ??= loadScales();
      await scalesLoaded;
      if (container === element) draw();
      clearInterval(recordingTicker);
      recordingTicker = setInterval(() => {
        if (recorder.recording && recorder.seconds >= MAX_CAPTURE_SECONDS) limitStop(`Capture stopped at its limit of ${MAX_CAPTURE_SECONDS / 60} minutes`);
        else if (recorder.recording && container?.isConnected) drawStatus();
      }, 250);
    },
    // Leaving the Keyboard workspace: musical mode ends and every note is released; a capture in progress stops.
    unmount() {
      if (!container) return;
      if (recorder.recording) stopCapture();
      if (enabled) disable(); else release('leave');
      calibrating = null;
      clearInterval(recordingTicker);
      inspectorEl?.removeEventListener('click', onClick); inspectorEl?.removeEventListener('change', onChange);
      inspectorEl = null;
      editor.unmount();
      container = null;
      void audition.dispose();
    },
    release,
    // Repaints the keyboard's inspector (Studio calls this where it would otherwise show the score's inspector).
    paintInspector,
    get enabled() { return enabled; },
    probe: Object.freeze({
      held: () => notes.held.map(n => ({key: n.key, velocity: n.velocity})), sustained: () => notes.sustained.map(n => n.key),
      voices: () => audition.voices, sounding: () => audition.sounding, stats: () => ({...audition.stats, scheduling: audition.stats.scheduling.slice(), log: audition.stats.log.slice()}),
      latency: () => audition.latency(), analyser: () => audition.analyser, context: () => audition.context,
      actions: () => Object.fromEntries([...mapped.actions].map(([id, a]) => [id, {...a, code: bound.get(id) || null}])),
      settings: () => ({...settings}), profile: () => profileId, selected: () => selected, codes: () => Object.fromEntries(codeToKey), capture: () => capture && {notes: sourceNotes(), report: capture.report}, take: () => editor.probe(),
      recording: () => recorder.recording, plan: () => plan && {events: plan.events, steps: plan.steps},
    }),
  };
}
