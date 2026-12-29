// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the musical keyboard controller's pure model and capture planning (#37).
//   node .studio/tests/browser/verify-keyboard-model.mjs [--json]
// Original synthetic fixtures only: scale arithmetic, octave boundaries, LYNXtone degree topology and finger
// conflicts, note lifecycles with sustain, missed key-ups and mapping changes, diagnostics, and polyphonic capture.
import {DEFAULT_SETTINGS, FALLBACK_SCALES, CHROMATIC, LAYOUT_FORMAT, RESERVED_CODES, validateLayout, binding, diagnose, mapLayout,
  applyControl, chordHands, scaleChord, createNoteState, degreeKey, noteName, chordName, usesFlats, codeIndex, survey, vialKeycode, vilBinding,
  REGISTERS, COMMON_MODES, tonalChoices, rootNames, scaleNotes, scaleOf} from '../../mia-ui/keyboard-model.js';
import {readFileSync} from 'node:fs';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {irregularLayout, irregularKeymap, KEYMAP_CODES, splitLayout} from './keyboard-fixtures.mjs';
const SPLIT = splitLayout();
import {createRecorder, captureNotes, noteRequests, buildCapturePlan} from '../../mia-ui/keyboard-capture.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };

// The scale collection as served by knowledge_scales (Shared/Knowledge/collections/western-tonal-scales.json).
const SCALES = [...FALLBACK_SCALES, {id: 'harmonic-minor', name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11]},
  {id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10]}];
const lynx = (extra = {}) => mapLayout(SPLIT, {...DEFAULT_SETTINGS, mapping: 'lynxtone', ...extra}, SCALES);
const noteOf = (m, id) => m.actions.get(id)?.key;

// ---- Scale arithmetic and octave boundaries -------------------------------------------------------------------
const major = SCALES[0].steps;
check('degree 1 of C4 major is 60', degreeKey(60, major, 1) === 60);
check('degree 8 wraps to the octave', degreeKey(60, major, 8) === 72);
check('degree 0 is the leading tone below', degreeKey(60, major, 0) === 59);
check('degree -6 wraps two octaves', degreeKey(60, major, -6) === 48);
check('chromatic degrees are semitones', [1, 2, 3, 13].map(d => degreeKey(60, CHROMATIC.steps, d)).join() === '60,61,62,72');
check('names: C4 is MIDI 60', noteName(60) === 'C4' && noteName(21) === 'A0' && noteName(127) === 'G9');
check('flats for F major and D minor, sharps for G and E minor',
  usesFlats(5, major) && usesFlats(2, SCALES[1].steps) && !usesFlats(7, major) && !usesFlats(4, SCALES[1].steps));
check('names follow the key', noteName(70, true) === 'B♭4' && noteName(70, false) === 'A♯4');

// ---- LYNXtone topology -----------------------------------------------------------------------------------------
const c = lynx();
const left = f => ['reach', 'home', 'lower'].map(r => noteOf(c, `L-${f}-${r}`));
check('left home keys play C E G B (degrees 1 3 5 7)', ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(c, `L-${f}-home`)).join() === '48,52,55,59');
check('left reach keys play D F A C (degrees 2 4 6 8)', ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(c, `L-${f}-reach`)).join() === '50,53,57,60');
check('lower keys play each home note a semitone lower (B E♭ G♭ B♭)', ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(c, `L-${f}-lower`)).join() === '47,51,54,58');
check('right hand mirrors the fingers an octave higher', ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(c, `R-${f}-home`)).join() === '60,64,67,71');
check('inner index column stays unassigned', !c.actions.has('L-inner-home') && ![...c.actions.keys()].some(id => id.includes('inner')));
check('the synthetic split puts its home keys on F D S A and J K L ;', ['L-index-home', 'L-pinky-home', 'R-index-home', 'R-pinky-home'].map(id => SPLIT.keys.find(k => k.id === id).code).join() === 'KeyF,KeyA,KeyJ,Semicolon');
check('thumbs: left sustain and register, right register and dynamics',
  c.actions.get('L-thumb-3')?.control === 'sustain' && c.actions.get('L-thumb-1')?.control === 'register-down' && c.actions.get('R-thumb-1')?.control === 'register-down'
  && c.actions.get('R-thumb-4')?.control === 'dynamics-up');
check('lower keys can be left unassigned', !lynx({lowerRow: 'off'}).actions.has('L-index-lower'));

// Every diatonic triad takes exactly one key per finger in one hand (stacked thirds skip a degree and each finger owns
// two adjacent degrees), for any root and seven-step scale. A hand spans eight degrees, so the seventh chords on
// degrees 4 and 6 (IVmaj7, vi7 in major) put two tones on one finger and are split between the hands instead.
function fingering(mapping, keys, hand = 'left') {
  const byKey = new Map();
  for (const k of SPLIT.keys) {
    const a = mapping.actions.get(k.id);
    if (a?.type === 'note' && k.hand === hand && k.role !== 'lower') byKey.set(a.key % 12, [...(byKey.get(a.key % 12) || []), k]);
  }
  // Search for one key per chord tone with no finger used twice (the tonic exists as home 1 and reach 8).
  const choose = (i, used) => {
    if (i === keys.length) return [];
    for (const k of byKey.get(keys[i]) || []) {
      if (used.has(k.finger)) continue;
      const rest = choose(i + 1, new Set([...used, k.finger]));
      if (rest) return [k.finger, ...rest];
    }
    return null;
  };
  const fingers = choose(0, new Set());
  return {fingers: fingers || [], conflict: !fingers};
}
const chordsFor = (root, scaleId) => {
  const steps = SCALES.find(s => s.id === scaleId).steps;
  return [0, 1, 2, 3, 4, 5, 6].flatMap(d => [3, 4].map(size => Array.from({length: size}, (_, i) => (root + steps[(d + 2 * i) % 7]) % 12)));
};
for (const [root, scale, label] of [[0, 'major', 'C major'], [7, 'major', 'G major'], [9, 'natural-minor', 'A minor'], [2, 'harmonic-minor', 'D harmonic minor'], [2, 'dorian', 'D dorian']]) {
  const m = lynx({root, scale});
  const chords = chordsFor(root, scale);       // per degree: triad, then seventh
  const bad = chords.map((chord, i) => fingering(m, chord).conflict ? `${Math.floor(i / 2) + 1}${i % 2 ? '7' : ''}` : null).filter(Boolean);
  check(`${label}: every diatonic triad is one key per finger; only the sevenths on degrees 4 and 6 need two hands`, bad.join() === '47,67', bad.join());
}
const pcs = names => names.map(n => ({C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11}[n]));
check('C, Cmaj7, Dm and G7 in C major are named and playable', [['C E G', 'C'], ['C E G B', 'Cmaj7'], ['D F A', 'Dm'], ['G B D F', 'G7']].every(([notes, name]) => {
  const chord = pcs(notes.split(' '));
  const keys = chord.map(pc => Math.min(...[...c.actions.values()].filter(a => a.type === 'note' && a.hand === 'left' && a.key % 12 === pc && !a.altered).map(a => a.key)));
  return chordName(keys).split('/')[0] === name && !fingering(c, chord).conflict;
}));
check('D minor from the reach row: D F A on index, middle, ring', fingering(c, pcs(['D', 'F', 'A'])).fingers.join() === 'index,middle,ring');
check('a minor triad shape (A minor key: Am = home index, middle, ring)', ['index', 'middle', 'ring'].map(f => noteOf(lynx({root: 9, scale: 'natural-minor'}), `L-${f}-home`) % 12).join() === '9,0,4');
check('melody: scale steps alternate home and reach on one finger, then the next finger', [1, 2, 3, 4].map(d => {
  const a = [...c.actions.entries()].find(([id, x]) => id.startsWith('L-') && x.degree === d && !x.altered); return a[0].split('-').slice(1).join('-');
}).join() === 'index-home,index-reach,middle-home,middle-reach');
check('chromatic LYNXtone plays consecutive semitones', ['index', 'middle', 'ring', 'pinky'].flatMap(f => [`L-${f}-home`, `L-${f}-reach`]).map(id => noteOf(lynx({scale: 'chromatic'}), id)).join() === '48,49,50,51,52,53,54,55');
check('registers move by octaves and stay in range', applyControl({...DEFAULT_SETTINGS, left: 0}, {control: 'register-down', hand: 'left'}).left === 0
  && applyControl(DEFAULT_SETTINGS, {control: 'register-up', hand: 'right'}).right === 5);
check('keys stay inside MIDI 0–127 at extreme registers', [...lynx({left: 0, right: 8, root: 11}).actions.values()].every(a => a.type !== 'note' || (a.key >= 0 && a.key <= 127)));
check('dynamics are bounded named steps', applyControl({...DEFAULT_SETTINGS, dynamics: 5}, {control: 'dynamics-up'}).dynamics === 5);

// ---- Note lifecycle -------------------------------------------------------------------------------------------------
function harness() {
  const log = [];
  const state = createNoteState({on: n => log.push(['on', n.key, n.id]), off: n => log.push(['off', n.key, n.id]), sustain: d => log.push(['sustain', d])});
  return {state, log, sounding: () => { const s = new Map(); for (const [t, k, id] of log) if (t === 'on') s.set(id, k); else if (t === 'off') s.delete(id); return [...s.values()].sort(); }};
}
{
  const {state, log, sounding} = harness();
  state.press('k:KeyF', 48, 80, 0); state.press('k:KeyD', 52, 80, 1); state.press('k:KeyS', 55, 80, 2);
  check('a chord sounds three independent notes', sounding().join() === '48,52,55');
  state.release('k:KeyD', 3);
  check('releasing one note keeps the others', sounding().join() === '48,55');
  state.press('k:KeyF', 48, 80, 4);
  check('a second press without key-up (missed key-up) ends the earlier note first', sounding().join() === '48,55' && log.filter(e => e[0] === 'on' && e[1] === 48).length === 2 && log.some(e => e[0] === 'off' && e[1] === 48));
  state.setSustain(true, 5); state.release('k:KeyF', 6); state.release('k:KeyS', 7);
  check('sustain keeps released notes sounding', sounding().join() === '48,55' && state.held.length === 0 && state.sustained.length === 2);
  state.press('k:KeyJ', 55, 80, 8);
  check('re-striking a sustained pitch ends the sustained one', sounding().join() === '48,55' && state.sustained.length === 1);
  state.setSustain(false, 9);
  check('lifting sustain releases what it held, not held keys', sounding().join() === '55' && state.held.length === 1);
  check('panic ends every note and reports the count', state.panic(10) === 1 && sounding().length === 0);
  state.setSustain(true, 11, {latch: true}); state.setSustain(false, 12); state.press('a', 60, 80, 13); state.release('a', 14);
  check('a latched sustain survives a pedal lift', state.sustain && sounding().join() === '60');
  state.panic(15);
  check('panic lifts a latch too', !state.sustain && !state.latched && sounding().length === 0);
}
{
  // Held notes keep their pitch identity through a mapping change: the release ends the note that was pressed.
  const {state, sounding} = harness();
  let m = lynx();
  state.press('k:KeyF', m.actions.get('L-index-home').key, 80, 0);
  m = lynx({root: 2, left: 4});
  check('the mapping changed under the held key', m.actions.get('L-index-home').key === 62);
  state.release('k:KeyF', 1);
  check('releasing after a mapping change ends the original pitch (nothing stuck)', sounding().length === 0);
}

// ---- Bindings, calibration and diagnostics ------------------------------------------------------------------------------
const custom = validateLayout({format: LAYOUT_FORMAT, id: 'test-board', name: 'Test board', keys: [
  {id: 'a', x: 0, y: 0, hand: 'left', finger: 'index', role: 'home', code: 'KeyA'},
  {id: 'b', x: 1, y: 0, hand: 'left', finger: 'middle', role: 'home', code: 'Digit0'},
  {id: 'c', x: 2, y: 0, hand: 'left', finger: 'ring', role: 'home', code: 'Digit0'},
  {id: 'd', x: 3, y: 0, hand: 'left', finger: 'pinky', role: 'home', emits: 'mouse'},
  {id: 'e', x: 0, y: 1, hand: 'left', finger: 'thumb', comfort: 1, code: 'Escape'}]});
const cm = mapLayout(custom, {...DEFAULT_SETTINGS, mapping: 'lynxtone'}, SCALES);
const report = diagnose(custom, binding(custom), new Set(cm.actions.keys()));
check('diagnostics name duplicate codes', report.duplicates.length === 1 && report.duplicates[0].keys.join() === 'b,c');
check('diagnostics name switches that send nothing readable', report.missing.length === 1 && report.missing[0].key === 'd' && report.missing[0].emits === 'mouse');
check('diagnostics name reserved codes', report.reserved.length === 1 && report.reserved[0].code === 'Escape' && !report.ok);
const fixed = binding(custom, {c: 'KeyC', d: 'KeyD', e: 'Space'});
check('calibration overrides defaults and resolves the problems', diagnose(custom, fixed, new Set(cm.actions.keys())).ok);
check('calibration can mark a switch as sending nothing', !binding(custom, {a: null}).has('a'));
check('descriptors are validated', throws(() => validateLayout({format: 'x'}), /format/) && throws(() => validateLayout({format: LAYOUT_FORMAT, id: 'ok', keys: [{id: 'a', x: 0, y: 0}, {id: 'a', x: 1, y: 0}]}), /twice/)
  && throws(() => validateLayout({format: LAYOUT_FORMAT, id: 'ok', keys: [{id: 'a', x: 0, y: 0, role: 'palm'}]}), /role/));

// ---- Irregular device layouts and Vial keymaps (#50) ---------------------------------------------------------------------
{
  const layout = validateLayout(irregularLayout());
  const thumbs = side => layout.keys.filter(k => k.hand === side && k.finger === 'thumb');
  check('an irregular device layout keeps every switch, both 11-switch thumb groups and the wheel push', layout.keys.length === 57
    && thumbs('left').length === 11 && thumbs('right').length === 11 && layout.keys.some(k => k.id === 'R-wheel' && !k.finger) && layout.kind === 'device');
  check('staggered columns keep their own positions (no rectangular grid)', new Set(layout.keys.filter(k => k.role === 'home').map(k => k.y)).size > 2
    && layout.keys.some(k => k.r !== 0));
  check('cells are validated and unique', throws(() => validateLayout({...irregularLayout(), keys: [{id: 'a', x: 0, y: 0, cell: [1, 2]}, {id: 'b', x: 1, y: 0, cell: [1, 2]}]}), /appears twice/)
    && throws(() => validateLayout({format: LAYOUT_FORMAT, id: 'c', keys: [{id: 'a', x: 0, y: 0, cell: [1]}]}), /cell/)
    && throws(() => validateLayout({format: LAYOUT_FORMAT, id: 'c', keys: [{id: 'a', x: 0, y: 0, emits: 'telepathy'}]}), /emits/));
  {
    const lynx = mapLayout(LYNX_V4, {...DEFAULT_SETTINGS, mapping: 'lynxtone'}, SCALES), by = role => LYNX_V4.keys.filter(k => k.role === role);
    check('the built-in LYNX v4 is a public device layout of 64 switches with unique matrix cells', LYNX_V4.kind === 'device' && !LYNX_V4.private
      && LYNX_V4.keys.length === 64 && new Set(LYNX_V4.keys.map(k => k.cell.join())).size === 64);
    const bound = binding(LYNX_V4);
    check('the LYNXgram default codes make every LYNXtone switch playable and distinct', diagnose(LYNX_V4, bound, new Set(lynx.actions.keys())).ok
      && new Set([...lynx.actions.keys()].map(id => bound.get(id))).size === 24 && LYNX_V4.keys.every(k => k.code ? k.emits === 'key' : k.emits !== 'none'));
    check('LYNX v4 home, reach and lower keys sit on both hands\' four fingers', ['home', 'reach', 'lower'].every(role => by(role).length === 8)
      && ['Li2', 'Lm2', 'Lr2', 'Lp2', 'Ri2', 'Rm2', 'Rr2', 'Rp2'].every(id => LYNX_V4.keys.find(k => k.id === id).role === 'home'));
    check('LYNX v4 thumbs stay unassigned (no verified comfort rank)', LYNX_V4.keys.filter(k => k.finger === 'thumb').length === 22
      && LYNX_V4.keys.filter(k => k.finger === 'thumb').every(k => k.comfort == null && !lynx.actions.has(k.id)) && lynx.actions.size === 24);
  }
  check('a private flag is kept', validateLayout({...irregularLayout(), private: true}).private && !layout.private);

  // Vial keycodes: plain keys are HID positions; everything else is classified, never guessed.
  const kc = k => { const r = vialKeycode(k); return `${r.code || ''}/${r.emits}`; };
  check('Vial letters, digits and punctuation become KeyboardEvent codes', [kc('KC_Z'), kc('KC_0'), kc('KC_SCOLON'), kc('KC_DOT'), kc('KC_NONUS_HASH'), kc('KC_NUBS'), kc('KC_F13')].join()
    === 'KeyZ/key,Digit0/key,Semicolon/key,Period/key,Backslash/key,IntlBackslash/key,F13/key');
  check('layer, mouse, modified, custom and empty keycodes send nothing readable', [kc('MO(1)'), kc('TG(2)'), kc('LT2(KC_A)'), kc('KC_BTN3'), kc('LSFT(KC_4)'), kc('RALT(KC_Q)'),
    kc('USER14'), kc(-1), kc('KC_NO'), kc('KC_TRNS'), kc('KC_WHATEVER')].join() === '/layer,/layer,/layer,/mouse,/modified,/modified,/custom,/none,/none,/none,/unknown');
  check('modifier keycodes are readable but reserved', kc('KC_LGUI') === 'MetaLeft/modifier' && RESERVED_CODES.has(vialKeycode('KC_LCTRL').code));

  const vil = irregularKeymap();
  const {calibration, emits, report} = vilBinding(layout, vil);
  const bound = binding(layout, calibration);
  check('a saved Vial keymap binds every switch by its matrix cell', report.bound + report.unreadable.length === layout.keys.length && bound.get('L-index-home') === 'KeyF'
    && bound.get('R-pinky-home') === 'Semicolon' && emits['L-thumb-c'] === 'layer' && emits['R-wheel'] === 'custom');
  check('another layer binds from the same cells', vilBinding(layout, vil, 1).calibration[layout.keys.find(k => k.cell.join() === '0,0').id] === 'Digit1');
  check('a keymap without layers is refused', throws(() => vilBinding(layout, {layout: 'x'}), /layers/));
  const all = survey(layout, bound, emits);
  check('the survey counts every switch by what it sends', all.total === 57 && Object.values(all.counts).reduce((a, b) => a + b, 0) === 57
    && all.counts.layer === 2 && all.counts.mouse === 1 && all.counts.modified === 2 && all.counts.custom === 1 && all.counts.reserved === 2, JSON.stringify(all.counts));

  // LYNXtone on the irregular layout: roles from the descriptor, unassigned extras, thumbs only where ranked.
  const plain = mapLayout(layout, {...DEFAULT_SETTINGS, mapping: 'lynxtone'}, SCALES);
  check('home keys of both hands play degrees 1 3 5 7 in their own register', ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(plain, `L-${f}-home`)).join() === '48,52,55,59'
    && ['index', 'middle', 'ring', 'pinky'].map(f => noteOf(plain, `R-${f}-home`)).join() === '60,64,67,71');
  check('extra columns, the wheel push and unranked thumbs stay unassigned', plain.actions.size === 24 && !plain.actions.has('R-wheel') && !plain.actions.has('L-index-out1')
    && !layout.keys.filter(k => k.finger === 'thumb').some(k => plain.actions.has(k.id)));
  const ranked = validateLayout(irregularLayout({comfort: true}));
  const rm = mapLayout(ranked, {...DEFAULT_SETTINGS, mapping: 'lynxtone'}, SCALES);
  check('ranked thumbs take sustain, registers and dynamics by rank; the others stay free', rm.actions.get('L-thumb-i2')?.control === 'sustain'
    && rm.actions.get('R-thumb-o4')?.control === 'dynamics-up' && ranked.keys.filter(k => k.finger === 'thumb' && !rm.actions.has(k.id)).length === 15);

  // One host event, one switch: shared codes resolve to the used switch, and diagnostics name the conflicts.
  const used = new Set(plain.actions.keys());
  const codes = codeIndex(bound, used);
  check('an unused switch sharing a used switch\'s code never takes its note', codes.get('KeyF') === 'L-index-home' && bound.get('L-pinky-out1') === 'KeyF');
  check('each readable code plays exactly one switch', [...codes.values()].length === new Set(codes.values()).size && !codes.has('Escape') && !codes.has('ControlLeft'));
  const d = diagnose(layout, bound, used);
  check('two used switches sharing a code are named', d.duplicates.some(x => x.code === 'Digit0' && [...x.keys].sort().join() === 'R-pinky-lower,R-ring-lower') && !d.ok);
  const fixed = diagnose(layout, binding(layout, {...calibration, 'R-pinky-lower': 'Slash'}), used);
  check('calibrating one of them resolves the conflict', fixed.ok, JSON.stringify(fixed));
  // Simultaneous chords: the left home row and the right reach row, every key its own note.
  const chord = ['KeyF', 'KeyD', 'KeyS', 'KeyU', 'KeyI', 'KeyO'].map(code => plain.actions.get(codes.get(code)).key);
  check('a two-hand chord resolves each code to its own switch', chord.join() === '48,52,55,62,65,69' && chordName(chord.slice(0, 3)) === 'C' && chordName(chord.slice(3)) === 'Dm');
  check('the fixture binds the codes it declares', Object.keys(KEYMAP_CODES).every(id => layout.keys.some(k => k.id === id)));
}

// ---- Capture ---------------------------------------------------------------------------------------------------------
{
  const recorder = createRecorder();
  recorder.start(1000);
  const ev = (type, id, at, extra = {}) => recorder.record({type, id, at, ...extra});
  // C major chord at 0.1 s held 0.5 s, sustain from 0.4 s to 1.2 s, melody note E5 at 0.8 s released at 0.9 s.
  ['48', '52', '55'].forEach((k, i) => ev('on', `c${i}`, 1100, {key: Number(k), velocity: 80}));
  recorder.record({type: 'sustain', down: true, at: 1400});
  ['c0', 'c1', 'c2'].forEach(id => ev('release', id, 1600));
  ev('on', 'm', 1800, {key: 76, velocity: 96}); ev('release', 'm', 1900);
  recorder.record({type: 'sustain', down: false, at: 2200});
  ['c0', 'c1', 'c2', 'm'].forEach(id => ev('off', id, 2200));
  ev('on', 'h', 2400, {key: 60, velocity: 64});
  recorder.stop(2600);
  check('recording stops at Stop', !recorder.record({type: 'on', id: 'late', key: 1, velocity: 1, at: 2700}) && recorder.length === 1.6);
  const sounding = captureNotes(recorder.events, recorder.length, {sustain: 'sounding'});
  const keys = captureNotes(recorder.events, recorder.length, {sustain: 'keys'});
  check('capture keeps the chord, the melody note and the held note', sounding.notes.length === 5 && sounding.notes.filter(n => Math.abs(n.onset - 0.1) < 1e-9).length === 3);
  check('sustain as heard lengthens notes to the pedal lift', Math.abs(sounding.notes[0].offset - 1.2) < 1e-9 && sounding.report.extended === 4 && sounding.report.pedal === 1);
  check('key lengths keep the release and report the pedal as not written', Math.abs(keys.notes[0].offset - 0.6) < 1e-9 && keys.report.unsupported.some(u => /sustain pedal/.test(u)));
  check('a note held at Stop ends there and is reported', Math.abs(sounding.notes.at(-1).offset - 1.6) < 1e-9 && sounding.report.heldAtStop === 1);
  check('velocities come from the named dynamics', sounding.notes.map(n => n.velocity).join() === '80,80,80,96,64');
  check('time_convert requests: two per note, offset by the anchor', noteRequests(sounding.notes, 2).length === 10 && noteRequests(sounding.notes, 2)[0].seconds === 2.1);
  // At 120 BPM (2 beats per second) from beat 4.
  const beats = sounding.notes.map(n => [4 + 2 * n.onset, 4 + 2 * n.offset]);
  const plan = buildCapturePlan({notes: sounding.notes, beats, anchor: 4, target: {track: 't1'}, arrangement: 16});
  const pattern = plan.steps.find(s => s.action === 'pattern_create').args;
  check('the plan is one Pattern and one Clip at the anchor', plan.steps.length === 2 && plan.steps[1].args.start === 4 && plan.steps[1].args.track === 't1');
  check('chord notes share a beat in the Pattern', pattern.events.filter(e => e.beat === 0.2).map(e => e.key).join() === '48,52,55');
  check('rests are kept between notes', pattern.events.find(e => e.key === 60).beat === 2.8);
  const restrike = buildCapturePlan({notes: [{index: 0, key: 60, velocity: 80, onset: 0, offset: 2}, {index: 1, key: 60, velocity: 80, onset: 1, offset: 1.5}],
    beats: [[0, 2], [1, 1.5]], anchor: 0, target: {track: 't1'}, arrangement: 8});
  check('overlapping equal keys end where the next starts', restrike.events[0].duration === 1 && restrike.trimmed.length === 1);
  const extend = buildCapturePlan({notes: sounding.notes, beats, anchor: 4, target: {instrument: 'i1', trackName: 'Idea'}, arrangement: 6, extend: true});
  check('passing the end appends a Section to the bar end and a Track in the same batch', extend.steps.map(s => s.action).join() === 'section_append,instrument_track_create,pattern_create,clip_place' && extend.extendBy === 2, extend.extendBy);
  const cut = buildCapturePlan({notes: sounding.notes, beats, anchor: 4, target: {track: 't1'}, arrangement: 6});
  check('without extension, notes past the end are left out and reported', cut.outside.length === 1 && cut.events.every(e => e.beat + e.duration <= 2 + 1e-9));
  check('an empty capture plans nothing', throws(() => noteRequests([], 0), /no notes/));
}

// ---- Tonal controls (#54): every root, every catalog scale, register bounds and independent hands --------------
{
  // The catalog exactly as knowledge_scales serves it (steps from the collection's entries).
  const collection = JSON.parse(readFileSync(new URL('../../../Shared/Knowledge/collections/western-tonal-scales.json', import.meta.url)));
  const catalog = collection.entries.map(e => ({id: e.id, name: e.name, steps: e.steps ?? e.semitones ?? e.intervals}));
  check('the catalog entries all have semitone steps', catalog.length >= 7 && catalog.every(s => Array.isArray(s.steps) && s.steps[0] === 0), JSON.stringify(catalog.map(s => s.id)));
  const {modes, more} = tonalChoices(catalog);
  check('the seven common modes come from the catalog in order', modes.map(m => m.id).join() === COMMON_MODES.map(([id]) => id).join(), modes.map(m => m.id));
  check('every other catalog entry and Chromatic are in More scales, nothing invented',
    more.map(s => s.id).join() === [...catalog.filter(s => !COMMON_MODES.some(([id]) => id === s.id)).map(s => s.id), 'chromatic'].join()
    && modes.length + more.length === catalog.length + 1, more.map(s => s.id));
  const sparse = tonalChoices(FALLBACK_SCALES);
  check('only modes the collection has are offered (fallback: Major and Minor)', sparse.modes.map(m => m.short).join() === 'Major,Minor' && sparse.more.map(s => s.id).join() === 'chromatic');
  check('root names follow the scale spelling', rootNames(major).join(' ') === 'C D♭ D E♭ E F G♭ G A♭ A B♭ B'
    && rootNames(SCALES[1].steps)[1] === 'C♯' && rootNames(SCALES[1].steps)[10] === 'B♭');
  check('scale notes are spelled from the root', scaleNotes(5, major).join(' ') === 'F G A B♭ C D E' && scaleNotes(9, SCALES[1].steps).join(' ') === 'A B C D E F G');
  check('scaleOf resolves Chromatic and unknown ids like the mapping', scaleOf('chromatic', catalog) === CHROMATIC && scaleOf('nope', catalog) === catalog[0]);

  // Every root with every catalog scale and Chromatic on the real LYNX v4: home index keys are each hand's tonic, every
  // note label equals the MIDI pitch it plays, and the right hand stays where it was.
  const all = [...catalog, CHROMATIC];
  let parity = true, tonics = true, bad = '';
  for (const scale of all) for (let root = 0; root < 12; root++) {
    const settings = {...DEFAULT_SETTINGS, root, scale: scale.id};
    const m = mapLayout(LYNX_V4, settings, catalog);
    for (const [hand, id] of [['left', 'Li2'], ['right', 'Ri2']]) {
      if (m.actions.get(id)?.key !== 12 * (settings[hand] + 1) + root) { tonics = false; bad = `${scale.id} ${root} ${hand}`; }
    }
    for (const action of m.actions.values()) if (action.type === 'note' && !(action.key >= 0 && action.key <= 127 && noteName(action.key, m.flats).length >= 2)) { parity = false; bad = `${scale.id} ${root}`; }
    if (m.scale.id !== scale.id) { parity = false; bad = `scale ${scale.id}`; }
  }
  check('all 12 roots with every catalog scale put both tonics on the home index keys', tonics, bad);
  check('every mapped note is a valid MIDI pitch with a label, in every root and scale', parity, bad);
  check('Ri2 and Li2 are the LYNX v4 home index keys', LYNX_V4.keys.find(k => k.id === 'Li2')?.role === 'home' && LYNX_V4.keys.find(k => k.id === 'Ri2')?.role === 'home');

  // Registers: the supported range is 0–8, a direct choice is clamped and leaves the other hand alone.
  check('the register range is 0 to 8', REGISTERS.low === 0 && REGISTERS.high === 8);
  const base = {...DEFAULT_SETTINGS};
  const picked = applyControl(base, {control: 'register', hand: 'left', value: 6});
  check('choosing a left register leaves the right hand unchanged', picked.left === 6 && picked.right === base.right && picked.root === base.root && picked.scale === base.scale);
  check('a direct choice is clamped to the range', applyControl(base, {control: 'register', hand: 'right', value: 12}).right === 8
    && applyControl(base, {control: 'register', hand: 'right', value: -3}).right === 0);
  check('steps stop at the bounds', applyControl({...base, left: 8}, {control: 'register-up', hand: 'left'}).left === 8
    && applyControl({...base, right: 0}, {control: 'register-down', hand: 'right'}).right === 0);
  const top = mapLayout(LYNX_V4, {...base, root: 11, left: 8, right: 8}, catalog), bottom = mapLayout(LYNX_V4, {...base, root: 0, left: 0, right: 0}, catalog);
  const keys = m => [...m.actions.values()].filter(a => a.type === 'note').map(a => a.key);
  check('at the top register notes stay within MIDI 127 (B8 tonic)', top.actions.get('Li2').key === 119 && Math.max(...keys(top)) === 127);
  check('at the bottom register the tonic is C0 (MIDI 12) and the lower key B-1', bottom.actions.get('Li2').key === 12 && Math.min(...keys(bottom)) === 11);
  // A held note is untouched by a tonal change: its release ends the same note.
  const log = [];
  const state = createNoteState({on: n => log.push(['on', n.key]), off: n => log.push(['off', n.key])});
  state.press('k:KeyA', mapLayout(LYNX_V4, base, catalog).actions.get('Li2').key, 80, 0);
  const moved = mapLayout(LYNX_V4, {...base, root: 7, scale: 'dorian', left: 5}, catalog);
  state.release('k:KeyA', 1);
  check('a root, scale or register change keeps the held note identity', log.join(';') === 'on,48;off,48' && moved.actions.get('Li2').key === 79);
}

{
  const minor = SCALES[1], HOME = ['Li1', 'Li2', 'Lm1', 'Lm2', 'Lr1', 'Lr2', 'Lp1', 'Lp2'];
  const chords = (extra = {}) => mapLayout(LYNX_V4, {...DEFAULT_SETTINGS, leftChords: true, rightChords: true, ...extra}, SCALES);
  const names = m => ['Li2', 'Li1', 'Lm2', 'Lm1', 'Lr2', 'Lr1', 'Lp2'].map(id => m.actions.get(id).chord.name).join(' ');
  check('keys play single notes by default', chordHands(DEFAULT_SETTINGS).length === 0 && [...mapLayout(LYNX_V4, DEFAULT_SETTINGS, SCALES).actions.values()].every(a => !a.chord));
  check('C major gives its seven triads by degree', names(chords()) === 'C Dm Em F G Am B°', names(chords()));
  check('C minor gives its seven triads by degree', names(chords({scale: 'natural-minor'})) === 'Cm D° E♭ Fm Gm A♭ B♭', names(chords({scale: 'natural-minor'})));
  let inScale = true;
  for (const scale of SCALES) for (let root = 0; root < 12; root++) {
    const m = chords({scale: scale.id, root}), classes = new Set(scale.steps.map(step => (step + root) % 12));
    for (const id of HOME) {
      const {key, chord} = m.actions.get(id);
      if (chord.keys[0] !== key || chord.keys.length !== 3 || !chord.name || !chord.keys.every(tone => classes.has(tone % 12))) inScale = false;
    }
  }
  check('in every root, a scale chord starts on its key and stays in the scale', inScale);
  check('a note outside the scale plays a major chord', scaleChord(51, 0, SCALES[0]).keys.join() === '51,55,58' && scaleChord(51, 0, SCALES[0]).name === 'D♯');
  check('Chromatic plays a major chord on every key', scaleChord(50, 0, CHROMATIC).keys.join() === '50,54,57');
  check('an augmented chord is named from its lowest note', scaleChord(51, 0, {id: 'harmonic-minor', steps: [0, 2, 3, 5, 7, 8, 11]}).name === 'D♯+');
  check('chord notes beyond MIDI 127 are left out', scaleChord(122, 0, SCALES[0]).keys.join() === '122,125' && scaleChord(48, 0, minor).keys.join() === '48,51,55');
  const flip = (settings, hand) => applyControl(settings, {control: 'chords', hand});
  const left = flip(DEFAULT_SETTINGS, 'left');
  check('one hand switches alone', chordHands(left).join() === 'left' && chordHands(flip(left, 'left')).length === 0);
  check('the main switch completes a mix and then clears both hands', chordHands(flip(left, 'both')).join() === 'left,right' && chordHands(flip(flip(left, 'both'), 'both')).length === 0);
  const mixed = mapLayout(LYNX_V4, left, SCALES);
  check('only the switched hand plays chords', mixed.actions.get('Li2').chord.keys.length === 3 && !mixed.actions.get('Ri2').chord);
}

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
}
process.exit(failed.length ? 1 : 0);
