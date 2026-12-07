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
import {escape, preference, remember} from '/ui.js';
import {CONVENTIONAL, SPLIT_DEMO, MAPPINGS, DEFAULT_SETTINGS, DYNAMICS, FALLBACK_SCALES, CHROMATIC, RESERVED_CODES, codeLabel,
  validateLayout, binding, diagnose, mapLayout, applyControl, createNoteState, noteName, chordName} from '/keyboard-model.js';
import {createAudition} from '/keyboard-audition.js';
import {createRecorder, captureNotes, noteRequests, buildCapturePlan} from '/keyboard-capture.js';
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

export function createKeyboardPanel({op, notice, refresh}) {
  let container = null, detail = null, enabled = false, scales = FALLBACK_SCALES, scaleSource = 'fallback', hostLabels = new Map();
  let settings = {...DEFAULT_SETTINGS, ...preference('keyboard-settings', {})};
  let profileId = preference('keyboard-profile', 'piano');
  let imported = (preference('keyboard-layouts', []) || []).flatMap(item => { try { return [validateLayout(item)]; } catch { return []; } });
  let calibrations = preference('keyboard-calibration', {}) || {};
  let calibrating = null;                 // {keys: [...ids], index}
  let message = '', profile = null, mapped = null, codeToKey = new Map(), bound = new Map();
  const pressedKeys = new Map();          // source → layout key id (for highlighting)
  const controlSources = new Map();       // source → control held (sustain)
  const audition = createAudition({gain: preference('keyboard-gain', 0.5)});
  const recorder = createRecorder();
  let targets = null;
  let capture = null, captureId = 0, plan = null, added = null, previewTimers = [], placement = {target: '', anchor: 0, snap: '', sustain: 'sounding', extend: true, name: ''};

  const sink = {
    on(note) { audition.on(note, note.at); recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at: note.at}); },
    off(note) { audition.off(note); recorder.record({type: 'off', id: note.id, at: note.at}); },
    sustain(down, at) { recorder.record({type: 'sustain', down, at}); },
  };
  const notes = createNoteState(sink);
  const now = () => performance.now();

  // ---- Profiles ----------------------------------------------------------------------------------------------
  function profiles() {
    const list = [{id: 'piano', name: 'Computer keyboard · piano rows', layout: CONVENTIONAL, mapping: 'piano'},
      {id: 'scale-rows', name: 'Computer keyboard · scale rows', layout: CONVENTIONAL, mapping: 'scale-rows'},
      {id: 'lynxtone-split-demo', name: 'LYNXtone · split ergonomic (synthetic)', layout: SPLIT_DEMO, mapping: 'lynxtone'}];
    for (const layout of imported) list.push({id: `lynxtone-${layout.id}`, name: `LYNXtone · ${layout.name}`, layout, mapping: 'lynxtone', imported: true});
    return list;
  }
  function remap() {
    profile = profiles().find(item => item.id === profileId) || profiles()[0];
    profileId = profile.id;
    mapped = mapLayout(profile.layout, {...settings, mapping: profile.mapping}, scales);
    bound = binding(profile.layout, calibrations[profile.layout.id] || {});
    codeToKey = new Map();
    for (const [id, code] of bound) if (!codeToKey.has(code) && !RESERVED_CODES.has(code)) codeToKey.set(code, id);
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
    stopPreview();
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
  function startCapture() {
    stopPreview();
    const at = now();
    recorder.start(at);
    capture = null; plan = null; added = null;
    // Notes already sounding when the capture starts begin at its start.
    for (const note of [...notes.held, ...notes.sustained]) recorder.record({type: 'on', id: note.id, key: note.key, velocity: note.velocity, at});
    if (notes.sustain) recorder.record({type: 'sustain', down: true, at});
    message = 'Capturing. Play your idea; Stop when it is done. Nothing is written while you play.';
    if (!enabled) enable(); else draw();
  }
  function stopCapture() {
    if (!recorder.recording) return;
    recorder.stop(now());
    capture = {id: ++captureId, events: recorder.events, length: recorder.length};
    refreshCapture();
    message = capture.notes.length ? `Captured ${capture.notes.length} notes in ${capture.length.toFixed(2)} s. Preview it, discard it or prepare it for the project.`
      : 'The capture has no notes. Nothing was written.';
    draw();
  }
  function refreshCapture() {
    if (!capture) return;
    const result = captureNotes(capture.events, capture.length, {sustain: placement.sustain});
    capture.notes = result.notes; capture.report = result.report;
  }
  function discardCapture() { stopPreview(); recorder.clear(); capture = null; plan = null; message = 'Capture discarded. Nothing was written.'; draw(); }
  function previewCapture() {
    stopPreview();
    if (!capture?.notes.length) return;
    const origin = now();
    for (const note of capture.notes) {
      const item = {id: `pv${note.index}`, key: note.key, velocity: note.velocity};
      previewTimers.push(setTimeout(() => audition.on(item, now()), note.onset * 1000));
      previewTimers.push(setTimeout(() => audition.off(item), note.offset * 1000));
    }
    previewTimers.push(setTimeout(() => { previewTimers = []; drawStatus(); }, (Math.max(...capture.notes.map(n => n.offset)) + 0.3) * 1000));
    message = `Previewing the capture with the audition sound (${(Math.max(...capture.notes.map(n => n.offset))).toFixed(1)} s) from ${Math.round(now() - origin)} ms.`;
    drawStatus();
  }
  function stopPreview() { for (const timer of previewTimers) clearTimeout(timer); if (previewTimers.length) audition.allOff(); previewTimers = []; }

  async function prepare(values) {
    plan = null; added = null;
    if (!capture?.notes.length) throw new Error('Capture an idea first.');
    placement = {target: values.target, anchor: Number(values.anchor), snap: values.snap, sustain: values.sustain, extend: values.extend === 'on',
      name: (values.name || '').trim() || `Keyboard idea ${stamp()}`};
    refreshCapture();
    detail = await op('composition_inspect', {project_id: detail.project.id});
    const revision = detail.revision;
    if (detail.protected || detail.project.schema_version !== 2) throw new Error('Use an editable v2 project to add notes.');
    const [kind, id] = placement.target.split(':');
    if (!id) throw new Error('Choose a Track or an Instrument.');
    const project_id = detail.project.id;
    const [anchor] = (await op('time_convert', {project_id, revision, positions: [{beat: placement.anchor}]})).positions;
    const converted = (await op('time_convert', {project_id, revision, positions: noteRequests(capture.notes, anchor.seconds)})).positions;
    let beats = converted.map(p => p.beat);
    if (placement.snap) beats = (await op('time_snap', {project_id, revision, positions: beats, division: placement.snap, mode: 'nearest'})).positions;
    const pairs = capture.notes.map((_, i) => [beats[2 * i], beats[2 * i + 1]]);
    const track = detail.project.tracks.find(t => t.id === id), instrument = detail.project.instruments.find(i => i.id === id);
    const report = capture.report;
    const description = `Performed on the ${profile.name} in Mia's Keyboard workspace; `
      + (placement.snap ? `snapped to ${placement.snap}` : 'performed timing kept')
      + (report.pedal ? (placement.sustain === 'keys' ? '; sustain pedal not written (key lengths)' : '; sustain written as longer notes') : '')
      + '; velocities from named dynamics, not touch.';
    const built = buildCapturePlan({notes: capture.notes, beats: pairs, anchor: placement.anchor, minimum: DIVISION_BEATS[placement.snap] || 1 / 16,
      arrangement: detail.project.beats, extend: placement.extend, name: placement.name, description,
      target: kind === 'track' ? {track: id} : {instrument: id, trackName: placement.name}});
    plan = {...built, revision, capture: capture.id, targetLabel: kind === 'track' ? `Track ${track?.name || id}` : `a new Track playing ${instrument?.name || id}`,
      instrument: kind === 'track' ? detail.project.instruments.find(i => i.id === track?.instrument)?.name || track?.instrument : instrument?.name || id,
      timing: placement.snap ? `snapped to ${placement.snap}` : 'performed timing'};
    return '';
  }
  async function commit() {
    if (!plan || plan.capture !== capture?.id) { plan = null; throw new Error('The prepared notes belong to an earlier capture. Prepare them again.'); }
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
  function keyLabel(id) {
    const code = bound.get(id);
    return code ? hostLabels.get(code) || codeLabel(code) : '—';
  }
  function diagram() {
    const keys = profile.layout.keys;
    const maxX = Math.max(...keys.map(k => k.x + k.w)), maxY = Math.max(...keys.map(k => k.y + k.h));
    const W = maxX * UNIT + 8, H = maxY * UNIT + 8;
    const duplicates = new Set(diagnose(profile.layout, bound).duplicates.flatMap(d => d.keys));
    const calibratingId = calibrating?.keys[calibrating.index];
    const body = keys.map(k => {
      const action = mapped.actions.get(k.id);
      const x = 4 + k.x * UNIT, y = 4 + k.y * UNIT, w = k.w * UNIT - 4, h = k.h * UNIT - 4;
      const label = action?.type === 'note' ? noteName(action.key, mapped.flats) : action ? CONTROL_LABELS[action.control] : '';
      const classes = ['kb-key', action ? action.type : 'idle', k.role === 'home' ? 'home' : '', bound.has(k.id) ? '' : 'unbound',
        duplicates.has(k.id) ? 'duplicate' : '', k.id === calibratingId ? 'calibrating' : '', action?.degree === 1 && !action.altered ? 'tonic' : ''].filter(Boolean).join(' ');
      const describe = action?.type === 'note' ? `${noteName(action.key, mapped.flats)}${action.degree ? `, degree ${action.altered ? '♭' : ''}${action.degree}` : ''}`
        : action ? CONTROL_NAMES[action.control] : 'Unassigned';
      const where = [k.hand && `${k.hand} hand`, k.finger, k.role].filter(Boolean).join(' ');
      return `<g class="${classes}" data-kb-key="${escape(k.id)}" data-finger="${escape(k.finger || '')}" transform="rotate(${k.r} ${x + w / 2} ${y + h / 2})"
        role="button" aria-label="${escape(`${describe}; ${where ? where + '; ' : ''}key ${keyLabel(k.id)}`)}">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/>
        ${k.finger ? `<rect class="kb-finger" x="${x + 6}" y="${y + 3}" width="${w - 12}" height="3" rx="1.5"/>` : ''}
        ${k.role === 'home' ? `<path class="kb-home" d="M${x + w / 2 - 6} ${y + h - 7}h12"/>` : ''}
        <text class="kb-note" x="${x + w / 2}" y="${y + h / 2 - 1}">${escape(label)}</text>
        <text class="kb-code" x="${x + w / 2}" y="${y + h - 9}">${escape(keyLabel(k.id))}</text></g>`;
    }).join('');
    const hands = ['left', 'right'].filter(hand => keys.some(k => k.hand === hand)).map(hand => {
      const xs = keys.filter(k => k.hand === hand).map(k => k.x);
      return `<text class="kb-hand" x="${4 + (Math.min(...xs) + Math.max(...xs) + 1) / 2 * UNIT}" y="${H - 2}">${hand === 'left' ? 'Left hand' : 'Right hand'}${profile.mapping === 'lynxtone' ? ` · ${noteName(12 * (settings[hand] + 1) + settings.root, mapped.flats)}` : ''}</text>`;
    }).join('');
    return `<svg class="kb-diagram" data-kb-diagram style="aspect-ratio:${W} / ${H + 14}"  viewBox="0 0 ${W} ${H + 14}" role="group" aria-label="${escape(profile.layout.name)}: ${keys.length} keys">${body}${hands}</svg>`;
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
      ${recorder.recording ? `<span class="badge error" data-kb-recording>● Capturing ${recorder.seconds.toFixed(1)} s</span>` : ''}
      ${latency.handled_ms != null ? `<span class="quiet" title="Measured in this browser: event to scheduled sound, plus the audio buffer the browser reports. Device output latency is not included unless the browser reports it.">Input → sound scheduled ${latency.handled_ms.toFixed(1)} ms${latency.base_ms != null ? ` · audio buffer ${latency.base_ms.toFixed(1)} ms` : ''}${latency.output_ms ? ` · output ${latency.output_ms.toFixed(1)} ms` : ''}</span>` : ''}`;
    const note = container.querySelector('[data-kb-message]');
    if (note) note.textContent = message;
  }

  function diagnostics() {
    const used = new Set(mapped.actions.keys());
    const result = diagnose(profile.layout, bound, used);
    const name = id => profile.layout.keys.find(k => k.id === id)?.label || id;
    const rows = [];
    for (const d of result.duplicates) rows.push(`<li class="${d.keys.some(id => used.has(id)) ? 'take-warning' : 'quiet'}">${escape(d.code)} is sent by ${d.keys.map(id => escape(name(id))).join(', ')}: the browser cannot tell them apart${d.keys.some(id => used.has(id)) ? '; only the first plays' : ''}.</li>`);
    for (const m of result.missing) rows.push(`<li class="take-warning">${escape(name(m.key))} sends no key the browser can read${m.emits && m.emits !== 'none' ? ` (it sends a ${escape(m.emits)})` : ''}: calibrate it or give it a unique code in the keyboard's own configuration.</li>`);
    for (const r of result.reserved) rows.push(`<li class="take-warning">${escape(name(r.key))} sends ${escape(r.code)}, which musical mode never takes.</li>`);
    const calibrated = Object.keys(calibrations[profile.layout.id] || {}).length;
    return `<details class="kb-diagnostics" data-kb-diagnostics ${result.ok ? '' : 'open'}><summary>Layout and calibration ${result.ok ? '<span class="badge good">Usable</span>' : `<span class="badge warning">${result.duplicates.length + result.missing.length + result.reserved.length} to check</span>`}</summary>
      <p class="quiet">${escape(profile.layout.name)} · ${escape(profile.layout.origin)} · ${profile.layout.keys.length} keys, ${used.size} used by this mapping${calibrated ? ` · ${calibrated} calibrated on this browser` : ''}.
      A key is identified by its position code (KeyboardEvent.code), which is a host position, not the switch itself: two switches that send the same code cannot be told apart.</p>
      ${rows.length ? `<ul>${rows.join('')}</ul>` : '<p class="quiet">Every key this mapping uses sends its own readable code.</p>'}
      <div class="tools"><button type="button" data-kb="calibrate">Calibrate keys…</button>${calibrated ? '<button type="button" data-kb="reset-calibration">Reset calibration</button>' : ''}
        <label class="kb-import">Import layout… <input type="file" accept=".json,application/json" data-kb-import></label>
        ${profile.imported ? '<button type="button" data-kb="remove-layout">Remove this imported layout</button>' : ''}</div>
      <p class="quiet">An imported layout stays in this browser (format <code>mia-keyboard-layout/1</code>, see the keyboard controller documentation). Nothing is uploaded.</p></details>`;
  }

  function calibrationView() {
    if (!calibrating) return '';
    const id = calibrating.keys[calibrating.index], key = profile.layout.keys.find(k => k.id === id);
    const action = mapped.actions.get(id);
    return `<div class="kb-calibrate surface" data-kb-calibrating="${escape(id)}" role="status"><strong>Calibrating ${calibrating.index + 1} of ${calibrating.keys.length}</strong>
      <p>Press the key that plays <strong>${escape(action?.type === 'note' ? noteName(action.key, mapped.flats) : CONTROL_NAMES[action?.control] || id)}</strong>
      (${escape([key.hand && `${key.hand} hand`, key.finger, key.role || (key.comfort ? `comfort ${key.comfort}` : '')].filter(Boolean).join(' '))}, now ${escape(keyLabel(id))}).</p>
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
      <div class="tools"><button type="button" data-action="studio-mode" data-value="Editor">Open Studio Editor</button></div>`;
    return `<form class="tools kb-place" data-kb-form="prepare">
      <label>Play on <select name="target" required>${choices.map(([value, label, reason]) =>
        `<option value="${escape(value)}" ${value === placement.target ? 'selected' : ''} ${reason ? 'disabled' : ''}>${escape(label)}${reason ? ' — ' + escape(reason) : ''}</option>`).join('')}</select></label>
      <label>Insert at beat <input name="anchor" type="number" min="0" step="any" value="${placement.anchor}" required></label>
      <label>Timing <select name="snap">${SNAPS.map(([value, label]) => `<option value="${value}" ${value === placement.snap ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Sustain <select name="sustain"><option value="sounding" ${placement.sustain === 'sounding' ? 'selected' : ''}>Lengthen notes as heard</option><option value="keys" ${placement.sustain === 'keys' ? 'selected' : ''}>Key lengths (pedal not written)</option></select></label>
      <label>Pattern name <input name="name" maxlength="80" value="${escape(placement.name || `Keyboard idea ${stamp()}`)}"></label>
      <label class="choice"><input type="checkbox" name="extend" ${placement.extend ? 'checked' : ''}> Append a Section if the idea passes the end of the arrangement</label>
      <button>Prepare notes</button></form>`;
  }
  function planView() {
    if (!plan) return '';
    return `<div class="melody-plan" data-kb-plan><p><strong>${plan.events.length} notes</strong> on ${escape(plan.targetLabel)} from beat ${plan.first.toFixed(3)} to ${plan.last.toFixed(3)}, ${escape(plan.timing)}, at project revision <code>${short(plan.revision)}</code>.${plan.extendBy ? ` The arrangement grows by a Section of ${plan.extendBy} beats.` : ''}</p>
      ${plan.trimmed.length ? `<p class="quiet">${plan.trimmed.length} repeated notes of the same key were shortened where the next one starts.</p>` : ''}
      ${plan.outside.length ? `<p class="take-warning">${plan.outside.length} notes are left out: ${escape(plan.outside[0].reason)}.</p>` : ''}
      <div class="tools"><button type="button" data-kb="commit">Add ${plan.events.length} notes to the project</button><button type="button" data-kb="discard-plan">Discard</button></div>
      <p class="quiet">Adds one Pattern and one Clip as a single revision; Undo restores the previous revision.</p></div>`;
  }
  function captureView() {
    const recording = recorder.recording;
    let body = `<div class="tools">${recording ? '<button type="button" data-kb="capture-stop" class="primary">Stop capture</button>' : `<button type="button" data-kb="capture-start">${capture ? 'Capture again' : 'Capture an idea'}</button>`}
      ${capture?.notes.length && !recording ? '<button type="button" data-kb="capture-preview">Preview capture</button><button type="button" data-kb="capture-discard">Discard capture</button>' : ''}</div>`;
    if (capture && !recording) {
      const r = capture.report;
      body += `<p data-kb-capture="${capture.notes.length}"><span class="badge proposal">Captured · not added</span> ${capture.notes.length} notes · ${capture.length.toFixed(2)} s${r.pedal ? ` · sustain pressed ${r.pedal}×, ${r.extended} notes lengthened by it` : ''}${r.heldAtStop ? ` · ${r.heldAtStop} still held at Stop (ended there)` : ''}</p>
        <p class="quiet">Written: each note's key, start, length and velocity. Not representable: ${escape(r.unsupported.join('; '))}.</p>`;
      if (capture.notes.length) body += placementForm() + planView();
    }
    if (added) body += `<div class="kb-added surface" data-kb-added><p>Added ${added.events} notes to ${escape(added.target)}. You heard the audition sound; to hear them on <strong>${escape(added.instrument || 'the Instrument')}</strong>, render the project.</p>
      <div class="tools"><button type="button" data-action="render-project">Render the project</button><button type="button" data-action="studio-mode" data-value="Arrangement">Open Arrangement</button><button type="button" data-kb="undo">Undo adding the notes</button></div></div>`;
    return `<section class="surface kb-capture"><h2>Capture</h2><p class="muted">Capture keeps what you play (starts, lengths, chords, rests, dynamics and sustain) in elapsed time. Nothing is written until you add it.</p>${body}</section>`;
  }

  function settingsView() {
    const all = [...scales, CHROMATIC];
    const names = mapped.flats ? ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'] : ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    const key = parseKeyLabel(detail?.project?.key);
    const lynx = profile.mapping === 'lynxtone';
    const register = hand => `<span class="kb-stepper"><button type="button" data-kb="register" data-value="${hand}:-1" aria-label="${hand} register down">−</button><output data-kb-register="${hand}">${noteName(12 * (settings[hand] + 1) + settings.root, mapped.flats)}</output><button type="button" data-kb="register" data-value="${hand}:1" aria-label="${hand} register up">+</button></span>`;
    return `<form class="tools kb-settings" data-kb-form="settings">
      <label>Profile <select name="profile">${profiles().map(p => `<option value="${escape(p.id)}" ${p.id === profileId ? 'selected' : ''}>${escape(p.name)}</option>`).join('')}</select></label>
      <label>Root <select name="root">${names.map((n, i) => `<option value="${i}" ${i === settings.root ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      ${profile.mapping === 'piano' ? '' : `<label>Scale <select name="scale">${all.map(s => `<option value="${escape(s.id)}" ${s.id === settings.scale ? 'selected' : ''}>${escape(s.name)}</option>`).join('')}</select></label>`}
      ${lynx ? `<label>Left hand ${register('left')}</label><label>Right hand ${register('right')}</label>
        <label>Lower keys <select name="lowerRow"><option value="flat" ${settings.lowerRow === 'flat' ? 'selected' : ''}>Home note ♭ (a semitone lower)</option><option value="off" ${settings.lowerRow === 'off' ? 'selected' : ''}>Unassigned</option></select></label>`
        : `<label>Octave <span class="kb-stepper"><button type="button" data-kb="octave" data-value="-1" aria-label="Octave down">−</button><output data-kb-octave>${settings.octave}</output><button type="button" data-kb="octave" data-value="1" aria-label="Octave up">+</button></span></label>`}
      <label title="A computer key is not touch-sensitive: this sets the velocity of the next notes">Dynamics (set, not touch) <select name="dynamics">${DYNAMICS.map(([n, v], i) => `<option value="${i}" ${i === settings.dynamics ? 'selected' : ''}>${n} (${v})</option>`).join('')}</select></label>
      <label>Audition volume <input type="range" name="gain" min="0" max="1" step="0.05" value="${preference('keyboard-gain', 0.5)}"></label>
      </form>
      <div class="tools"><button type="button" data-kb="sustain-latch" aria-pressed="${notes.latched}">Sustain latch</button>
        ${key ? `<button type="button" data-kb="project-key" title="Only the controller changes; the project key is not written">Use the project key (${escape(detail.project.key)})</button>` : ''}
        <span class="quiet">${scaleSource === 'knowledge' ? 'Scales from the knowledge collection.' : 'Scales: built-in fallback (the knowledge collection was not read).'}</span></div>`;
  }

  function draw() {
    if (!container) return;
    remap();
    const focus = container.contains(document.activeElement) ? document.activeElement.dataset?.kb || document.activeElement.name : null;
    container.innerHTML = `<section class="surface kb-play ${enabled ? 'enabled' : ''}" data-kb-mode="${enabled ? 'on' : 'off'}">
      <div class="section-heading"><h2>Keyboard</h2>
        <div class="tools"><button type="button" class="${enabled ? 'primary' : ''}" data-kb="toggle" aria-pressed="${enabled}">${enabled ? 'Musical keys on' : 'Turn on musical keys'}</button>
        <button type="button" data-kb="panic">All notes off</button></div></div>
      <p class="muted">${enabled ? '<strong>Musical keys are on.</strong> The keys shown play notes; Esc leaves. Text fields, Ctrl/Alt/⌘ shortcuts and other keys keep working.'
        : 'Turn on musical keys to play from your keyboard, or click and hold a key below. The sound is a light audition synthesizer on this device, not the assigned Instrument.'}</p>
      ${settingsView()}
      ${calibrationView()}
      <div class="kb-surface" tabindex="0" data-kb-surface aria-label="Musical keyboard">${diagram()}</div>
      <p class="quiet kb-legend">Top line: note or control; bottom line: the key that plays it.${profile.layout.keys.some(k => k.finger) ? ' Stripe: finger (index, middle, ring, pinky, thumb). Bar: home key.' : ''} Outline: the tonic. Dashed: no readable key yet.</p>
      <div class="kb-status tools" data-kb-status></div>
      <p role="status" class="muted" data-kb-message></p>
      ${diagnostics()}</section>${captureView()}`;
    paintHeld();
    if (focus) container.querySelector(`[data-kb="${CSS.escape(focus)}"],[name="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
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
    if (action === 'reset-calibration') { const next = {...calibrations}; delete next[profile.layout.id]; calibrations = next; remember('keyboard-calibration', calibrations); message = 'Calibration reset to the layout\'s default codes.'; draw(); return; }
    if (action === 'remove-layout') {
      const id = profile.layout.id;
      imported = imported.filter(l => l.id !== id); remember('keyboard-layouts', imported);
      profileId = 'lynxtone-split-demo'; save(); message = 'The imported layout was removed from this browser.'; draw(); return;
    }
    if (action === 'capture-start') { startCapture(); return; }
    if (action === 'capture-stop') { stopCapture(); return; }
    if (action === 'capture-preview') { previewCapture(); return; }
    if (action === 'capture-discard') { discardCapture(); return; }
    if (action === 'commit') { target.disabled = true; void busy(commit); return; }
    if (action === 'discard-plan') { plan = null; message = 'Prepared notes discarded. Nothing was written.'; draw(); return; }
    if (action === 'undo') { void busy(undo); }
  }
  function onChange(event) {
    const form = event.target.closest('[data-kb-form]');
    if (event.target.matches('[data-kb-import]')) { void importLayout(event.target.files?.[0]); return; }
    if (!form) return;
    const {name, value} = event.target;
    if (form.dataset.kbForm === 'settings') {
      if (name === 'profile') { release('profile'); profileId = value; }
      else if (name === 'gain') { remember('keyboard-gain', Number(value)); audition.setGain(Number(value)); return; }
      else settings = {...settings, [name]: ['root', 'dynamics'].includes(name) ? Number(value) : value};
      save(); draw(); return;
    }
    if (form.dataset.kbForm === 'prepare') {
      placement = {...placement, [name]: event.target.type === 'checkbox' ? event.target.checked : name === 'anchor' ? Number(value) : value};
      plan = null;
      if (name === 'sustain') refreshCapture();
      container.querySelector('[data-kb-plan]')?.remove();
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
      profileId = `lynxtone-${layout.id}`; save();
      message = `Imported ${layout.name} (${layout.keys.length} keys) into this browser. Check the diagnostics, then calibrate any key that needs it.`;
    } catch (error) { message = `The layout was not imported: ${error.message}`; }
    draw();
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
    if (!action) return;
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
    async mount(element, next) {
      if (detail?.project.id !== next.project.id) { recorder.clear(); capture = null; plan = null; added = null; placement.anchor = 0; }
      container = element; detail = next;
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
      recordingTicker = setInterval(() => { if (recorder.recording && container?.isConnected) drawStatus(); }, 250);
    },
    // Leaving the Keyboard workspace: musical mode ends and every note is released; a capture in progress stops.
    unmount() {
      if (!container) return;
      if (recorder.recording) stopCapture();
      if (enabled) disable(); else release('leave');
      calibrating = null;
      clearInterval(recordingTicker);
      container = null;
      void audition.dispose();
    },
    release,
    get enabled() { return enabled; },
    probe: Object.freeze({
      held: () => notes.held.map(n => ({key: n.key, velocity: n.velocity})), sustained: () => notes.sustained.map(n => n.key),
      voices: () => audition.voices, sounding: () => audition.sounding, stats: () => ({...audition.stats, scheduling: audition.stats.scheduling.slice(), log: audition.stats.log.slice()}),
      latency: () => audition.latency(), analyser: () => audition.analyser, context: () => audition.context,
      actions: () => Object.fromEntries([...mapped.actions].map(([id, a]) => [id, {...a, code: bound.get(id) || null}])),
      settings: () => ({...settings}), profile: () => profileId, capture: () => capture && {notes: capture.notes, report: capture.report},
      recording: () => recorder.recording, plan: () => plan && {events: plan.events, steps: plan.steps},
    }),
  };
}
