// SPDX-License-Identifier: GPL-3.0-or-later
// Musical keyboard controller (#37): the pure model, independent of the page, audio and storage.
//
// Four things stay separately identifiable (keyboard-controller.md):
//   * the physical layout: a descriptor of switches with a stable id, geometry, hand, finger and ergonomic role;
//   * the binding: which host input code (KeyboardEvent.code, a host HID position, not a switch identity) each
//     switch emits, from the descriptor's defaults and the artist's local calibration;
//   * the musical mapping: what a switch does (a note, or a control such as sustain or octave), computed from the
//     descriptor's roles and the chosen scale, register and mode;
//   * the performance: note-on/off with the key and dynamics fixed at the press, which the audition voices and the
//     capture consume.
// Nothing here touches the Composition; capture becomes editable material only through keyboard-capture.js.

export const NOTE_NAMES_SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const NOTE_NAMES_FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const FLAT_MAJOR_TONICS = new Set([5, 10, 3, 8, 1, 6]);          // F B♭ E♭ A♭ D♭ G♭ major signatures use flats
const MAJOR = [0, 2, 4, 5, 7, 9, 11];

// Used only when the knowledge collection cannot be read: the canonical scales come from
// Shared/Knowledge/collections/western-tonal-scales.json through the knowledge_scales operation.
export const FALLBACK_SCALES = [
  {id: 'major', name: 'Major (Ionian)', steps: MAJOR},
  {id: 'natural-minor', name: 'Natural minor (Aeolian)', steps: [0, 2, 3, 5, 7, 8, 10]},
];
// Every semitone is a degree: the unrestricted mapping, so out-of-scale notes are never prohibited.
export const CHROMATIC = {id: 'chromatic', name: 'Chromatic (every semitone)', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]};

// Named dynamics. A computer key is binary: these set the velocity of the next notes; nothing is touch-sensitive.
export const DYNAMICS = [['pp', 33], ['p', 49], ['mp', 64], ['mf', 80], ['f', 96], ['ff', 112]];

// Codes a musical mode never takes: leaving the mode, focus movement and the operating system's own keys.
// Modifiers are refused because combinations with them are browser and system shortcuts.
export const RESERVED_CODES = new Set(['Escape', 'Tab', 'MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight', 'AltLeft',
  'AltRight', 'ShiftLeft', 'ShiftRight', 'CapsLock', 'ContextMenu', 'OSLeft', 'OSRight', 'Fn', 'FnLock']);

const clampKey = key => Math.max(0, Math.min(127, key));
export const frequency = key => 440 * 2 ** ((key - 69) / 12);

export function usesFlats(root, steps) {
  const set = new Set(steps.map(s => (s + root) % 12));
  for (let tonic = 0; tonic < 12; tonic++) {
    if (steps.length === 7 && MAJOR.every(s => set.has((s + tonic) % 12))) return FLAT_MAJOR_TONICS.has(tonic);
  }
  return FLAT_MAJOR_TONICS.has(root);
}
export function noteName(key, flats = false) {
  return `${(flats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP)[((key % 12) + 12) % 12]}${Math.floor(key / 12) - 1}`;
}

// The key of scale degree `degree` (1-based; 8 is the octave of 1, 0 the degree below 1) above `tonicKey`.
export function degreeKey(tonicKey, steps, degree) {
  const n = steps.length, index = degree - 1;
  const octave = Math.floor(index / n), step = ((index % n) + n) % n;
  return tonicKey + 12 * octave + steps[step];
}

// ---- Layout descriptors ------------------------------------------------------------------------------------

export const LAYOUT_FORMAT = 'mia-keyboard-layout/1';
const ROLES = new Set(['home', 'reach', 'lower']);
const FINGERS = new Set(['index', 'middle', 'ring', 'pinky', 'thumb']);
// What a switch sends when it has no readable code: nothing, a mouse button, a layer change, a modifier, a key with
// a modifier held (a shortcut combination in a browser), a keyboard-specific custom keycode, or an unrecognised one.
export const EMITS = ['key', 'none', 'mouse', 'layer', 'modifier', 'modified', 'custom', 'unknown'];
const KINDS = new Set(['device', 'demo', 'computer']);

// Validates a descriptor (built in, or imported locally by the artist) and returns a normalised copy.
// Throws a RangeError naming the first problem. An imported descriptor never leaves the browser.
// Optional fields (#50): a key's `cell` is its [row, column] in the keyboard's own matrix (Vial's virtual cell), so a
// saved Vial keymap can bind it; the layout's `geometry` says what its positions are (for example the Vial layout
// view rather than measured positions), `kind` whether it is a real `device` or a `demo`, and `private` marks a
// descriptor derived from private sources that must stay local.
export function validateLayout(value) {
  if (!value || typeof value !== 'object') throw new RangeError('A layout descriptor is a JSON object');
  if (value.format !== LAYOUT_FORMAT) throw new RangeError(`Expected format "${LAYOUT_FORMAT}"`);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value.id || '')) throw new RangeError('The layout needs an id of lower-case letters, digits and hyphens');
  if (!Array.isArray(value.keys) || !value.keys.length || value.keys.length > 256) throw new RangeError('The layout needs 1 to 256 keys');
  const ids = new Set(), cells = new Set();
  const keys = value.keys.map((key, i) => {
    const where = `key ${i + 1}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(key.id || '')) throw new RangeError(`${where} needs an id`);
    if (ids.has(key.id)) throw new RangeError(`Key id ${key.id} appears twice`);
    ids.add(key.id);
    for (const axis of ['x', 'y']) if (!Number.isFinite(key[axis])) throw new RangeError(`${key.id} needs numeric ${axis}`);
    if (key.hand != null && !['left', 'right'].includes(key.hand)) throw new RangeError(`${key.id}: hand is left or right`);
    if (key.finger != null && !FINGERS.has(key.finger)) throw new RangeError(`${key.id}: unknown finger ${key.finger}`);
    if (key.role != null && !ROLES.has(key.role)) throw new RangeError(`${key.id}: unknown role ${key.role}`);
    if (key.code != null && !/^[A-Za-z0-9]{1,32}$/.test(key.code)) throw new RangeError(`${key.id}: a code is a KeyboardEvent.code such as KeyA`);
    if (key.comfort != null && !(Number.isInteger(key.comfort) && key.comfort >= 1 && key.comfort <= 32)) throw new RangeError(`${key.id}: comfort is a rank from 1`);
    if (key.emits != null && !EMITS.includes(key.emits)) throw new RangeError(`${key.id}: emits is one of ${EMITS.join(', ')}`);
    let cell = null;
    if (key.cell != null) {
      if (!Array.isArray(key.cell) || key.cell.length !== 2 || !key.cell.every(n => Number.isInteger(n) && n >= 0 && n < 64)) throw new RangeError(`${key.id}: cell is [row, column]`);
      cell = [key.cell[0], key.cell[1]];
      if (cells.has(cell.join())) throw new RangeError(`${key.id}: cell ${cell.join(',')} appears twice`);
      cells.add(cell.join());
    }
    return {id: key.id, label: String(key.label ?? key.id).slice(0, 12), x: key.x, y: key.y, w: Number.isFinite(key.w) ? key.w : 1,
      h: Number.isFinite(key.h) ? key.h : 1, r: Number.isFinite(key.r) ? key.r : 0, hand: key.hand ?? null, finger: key.finger ?? null,
      role: key.role ?? null, comfort: key.comfort ?? null, code: key.code ?? null, emits: key.code ? 'key' : key.emits && key.emits !== 'key' ? key.emits : 'none', cell};
  });
  return {format: LAYOUT_FORMAT, id: value.id, name: String(value.name || value.id).slice(0, 80),
    origin: String(value.origin || 'imported').slice(0, 200), geometry: String(value.geometry || '').slice(0, 160),
    kind: KINDS.has(value.kind) ? value.kind : 'device', private: value.private === true, keys};
}

// The conventional computer keyboard, by physical position (KeyboardEvent.code), so QWERTY, QWERTZ and AZERTY
// hosts play the same notes from the same places; the label shown is the host's own character when known.
const ROWS = [
  [0, 'Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal', 0.5],
  [1, 'KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight', 1],
  [2, 'KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backslash', 1.25],
  [3, 'IntlBackslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash', 0.75],
];
const US_LABELS = {Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backslash: '\\',
  IntlBackslash: '<', Comma: ',', Period: '.', Slash: '/', Space: 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Backspace: '⌫', Delete: 'Del', Escape: 'Esc', Enter: '⏎', Tab: '⇥', CapsLock: 'Caps', Home: 'Home', End: 'End', ShiftLeft: '⇧', ShiftRight: '⇧',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'AltGr', MetaLeft: 'Meta', MetaRight: 'Meta'};
export const codeLabel = code => US_LABELS[code] ?? code.replace(/^Key|^Digit/, '');

export const CONVENTIONAL = validateLayout({format: LAYOUT_FORMAT, id: 'conventional', name: 'Computer keyboard', origin: 'built in', kind: 'computer',
  keys: [...ROWS.flatMap(([row, codes, offset]) => codes.split(' ').map((code, i) => ({id: code, label: codeLabel(code), x: offset + i, y: row, code}))),
    {id: 'ArrowLeft', label: '←', x: 13, y: 3.2, code: 'ArrowLeft'}, {id: 'ArrowDown', label: '↓', x: 14, y: 3.2, code: 'ArrowDown'},
    {id: 'ArrowRight', label: '→', x: 15, y: 3.2, code: 'ArrowRight'}, {id: 'ArrowUp', label: '↑', x: 14, y: 2.2, code: 'ArrowUp'},
    {id: 'Space', label: 'Space', x: 3.5, y: 4.2, w: 6, code: 'Space'}]});

// An original, synthetic split ergonomic layout for LYNXtone on any keyboard: two hands of finger columns with a
// home key, an upper reach key and a lower key, a staggered pinky, an inner index column and a thumb arc. Its
// default codes put the home keys on A S D F and J K L ; so LYNXtone can be tried on a laptop. It is not the
// geometry of any particular product; a real device's descriptor is imported locally (keyboard-controller.md).
function splitHand(hand) {
  const mirror = x => hand === 'left' ? x : 15 - x;
  const cols = hand === 'left'
    ? [['pinky', 0, 0.45, ['KeyQ', 'KeyA', 'KeyZ']], ['ring', 1, 0.1, ['KeyW', 'KeyS', 'KeyX']], ['middle', 2, 0, ['KeyE', 'KeyD', 'KeyC']],
      ['index', 3, 0.15, ['KeyR', 'KeyF', 'KeyV']], ['inner', 4, 0.3, ['KeyT', 'KeyG', 'KeyB']]]
    : [['pinky', 0, 0.45, ['KeyP', 'Semicolon', 'Slash']], ['ring', 1, 0.1, ['KeyO', 'KeyL', 'Period']], ['middle', 2, 0, ['KeyI', 'KeyK', 'Comma']],
      ['index', 3, 0.15, ['KeyU', 'KeyJ', 'KeyM']], ['inner', 4, 0.3, ['KeyY', 'KeyH', 'KeyN']]];
  const side = hand === 'left' ? 'L' : 'R';
  const keys = cols.flatMap(([finger, col, stagger, codes]) => ['reach', 'home', 'lower'].map((role, row) => ({
    id: `${side}-${finger}-${role}`, label: codeLabel(codes[row]), x: mirror(col), y: row + stagger, hand,
    finger: finger === 'inner' ? 'index' : finger, role: finger === 'inner' ? null : role, code: codes[row]})));
  const thumbs = hand === 'left'
    ? [['Digit1', 2], ['Digit2', 3], ['Space', 1]] : [['ArrowLeft', 1], ['ArrowRight', 2], ['ArrowDown', 3], ['ArrowUp', 4]];
  thumbs.forEach(([code, comfort], i) => {
    keys.push({id: `${side}-thumb-${i + 1}`, label: codeLabel(code), x: mirror(3.3 + i * 1.05), y: 3.6 + i * 0.28, r: hand === 'left' ? 12 : -12,
      hand, finger: 'thumb', comfort, code});
  });
  return keys;
}
export const SPLIT_DEMO = validateLayout({format: LAYOUT_FORMAT, id: 'split-demo', name: 'Demo split layout (synthetic, not a real device)',
  origin: 'built in, original synthetic geometry for trying LYNXtone on any keyboard', kind: 'demo',
  keys: [...splitHand('left'), ...splitHand('right')]});

// ---- Bindings: switch → host code ---------------------------------------------------------------------------

// The effective binding: the descriptor's default codes, overridden by the artist's calibration ({keyId: code|null}).
export function binding(layout, calibration = {}) {
  const result = new Map();
  for (const key of layout.keys) {
    const code = Object.hasOwn(calibration, key.id) ? calibration[key.id] : key.code;
    if (code) result.set(key.id, code);
  }
  return result;
}

// Diagnostics for a binding against a mapping: switches that share a code (indistinguishable), switches the mapping
// needs that emit nothing the browser can read, and reserved codes the musical mode never takes.
export function diagnose(layout, bound, used = new Set(layout.keys.map(k => k.id))) {
  const byCode = new Map();
  for (const [id, code] of bound) byCode.set(code, [...(byCode.get(code) || []), id]);
  const duplicates = [...byCode].filter(([, ids]) => ids.length > 1).map(([code, ids]) => ({code, keys: ids}));
  const missing = layout.keys.filter(k => used.has(k.id) && !bound.has(k.id)).map(k => ({key: k.id, emits: k.emits}));
  const reserved = [...bound].filter(([id, code]) => used.has(id) && RESERVED_CODES.has(code)).map(([key, code]) => ({key, code}));
  // A shared code is a problem only when two switches the mapping uses send it: one used switch wins over unused ones.
  return {duplicates, missing, reserved, ok: !duplicates.some(d => d.keys.filter(id => used.has(id)).length > 1) && !missing.length && !reserved.length};
}

// The host code each code is read from when several switches share it: a switch the mapping uses wins over one it does
// not, so an unused switch that happens to send the same code never takes a used switch's note.
export function codeIndex(bound, used = new Set()) {
  const index = new Map();
  for (const preferUsed of [true, false]) for (const [id, code] of bound) {
    if (RESERVED_CODES.has(code) || index.has(code) || used.has(id) !== preferUsed) continue;
    index.set(code, id);
  }
  return index;
}

// Every switch of a layout by what it sends, for the layout summary: readable keys, and the switches that cannot play
// (nothing, mouse, layer, modifier, modified, custom or unknown), plus every shared and reserved code.
export function survey(layout, bound, emits = {}) {
  const counts = Object.fromEntries([...EMITS, 'reserved'].map(kind => [kind, 0]));
  for (const key of layout.keys) {
    const code = bound.get(key.id);
    counts[code ? (RESERVED_CODES.has(code) ? 'reserved' : 'key') : emits[key.id] && emits[key.id] !== 'key' && emits[key.id] !== 'modifier' ? emits[key.id] : key.emits === 'key' ? 'none' : key.emits]++;
  }
  const all = diagnose(layout, bound);
  return {total: layout.keys.length, counts, duplicates: all.duplicates, reserved: all.reserved};
}

// ---- Vial keymaps ----------------------------------------------------------------------------------------------------
// A keymap saved by Vial (a .vil file) binds each matrix cell to a QMK keycode. Translating a keycode to the
// KeyboardEvent.code the host receives is public keycode knowledge: a basic keycode names a HID usage, which is a
// position, whatever character the host layout prints for it. Anything else (layer keys, mouse buttons, keys with a
// modifier held, custom keycodes) is classified, never guessed.
const QMK = {ENTER: 'Enter', ENT: 'Enter', ESCAPE: 'Escape', ESC: 'Escape', BSPACE: 'Backspace', BSPC: 'Backspace', BACKSPACE: 'Backspace',
  TAB: 'Tab', SPACE: 'Space', SPC: 'Space', MINUS: 'Minus', MINS: 'Minus', EQUAL: 'Equal', EQL: 'Equal', LBRACKET: 'BracketLeft',
  LBRC: 'BracketLeft', LEFT_BRACKET: 'BracketLeft', RBRACKET: 'BracketRight', RBRC: 'BracketRight', RIGHT_BRACKET: 'BracketRight',
  BSLASH: 'Backslash', BSLS: 'Backslash', BACKSLASH: 'Backslash', NONUS_HASH: 'Backslash', NUHS: 'Backslash', SCOLON: 'Semicolon',
  SCLN: 'Semicolon', SEMICOLON: 'Semicolon', QUOTE: 'Quote', QUOT: 'Quote', GRAVE: 'Backquote', GRV: 'Backquote', COMMA: 'Comma',
  COMM: 'Comma', DOT: 'Period', SLASH: 'Slash', SLSH: 'Slash', NONUS_BSLASH: 'IntlBackslash', NUBS: 'IntlBackslash',
  NONUS_BACKSLASH: 'IntlBackslash', CAPSLOCK: 'CapsLock', CAPS: 'CapsLock', CAPS_LOCK: 'CapsLock', PSCREEN: 'PrintScreen',
  PSCR: 'PrintScreen', SCROLLLOCK: 'ScrollLock', SLCK: 'ScrollLock', SCRL: 'ScrollLock', PAUSE: 'Pause', PAUS: 'Pause',
  INSERT: 'Insert', INS: 'Insert', HOME: 'Home', PGUP: 'PageUp', PAGE_UP: 'PageUp', DELETE: 'Delete', DEL: 'Delete', END: 'End',
  PGDOWN: 'PageDown', PGDN: 'PageDown', PAGE_DOWN: 'PageDown', RIGHT: 'ArrowRight', RGHT: 'ArrowRight', LEFT: 'ArrowLeft',
  DOWN: 'ArrowDown', UP: 'ArrowUp', APPLICATION: 'ContextMenu', APP: 'ContextMenu', NUMLOCK: 'NumLock', NLCK: 'NumLock', NUM: 'NumLock',
  KP_SLASH: 'NumpadDivide', PSLS: 'NumpadDivide', KP_ASTERISK: 'NumpadMultiply', PAST: 'NumpadMultiply', KP_MINUS: 'NumpadSubtract',
  PMNS: 'NumpadSubtract', KP_PLUS: 'NumpadAdd', PPLS: 'NumpadAdd', KP_ENTER: 'NumpadEnter', PENT: 'NumpadEnter', KP_DOT: 'NumpadDecimal',
  PDOT: 'NumpadDecimal', KP_EQUAL: 'NumpadEqual', PEQL: 'NumpadEqual', KP_COMMA: 'NumpadComma', PCMM: 'NumpadComma'};
const QMK_MODIFIERS = {LCTRL: 'ControlLeft', LCTL: 'ControlLeft', LSHIFT: 'ShiftLeft', LSFT: 'ShiftLeft', LALT: 'AltLeft', LOPT: 'AltLeft',
  LGUI: 'MetaLeft', LCMD: 'MetaLeft', LWIN: 'MetaLeft', RCTRL: 'ControlRight', RCTL: 'ControlRight', RSHIFT: 'ShiftRight', RSFT: 'ShiftRight',
  RALT: 'AltRight', ROPT: 'AltRight', ALGR: 'AltRight', RGUI: 'MetaRight', RCMD: 'MetaRight', RWIN: 'MetaRight'};

// {code, emits} for one Vial/QMK keycode. `code` is set only for a plain key the browser can read.
export function vialKeycode(keycode) {
  if (keycode == null || keycode === -1 || keycode === 0) return {code: null, emits: 'none'};
  const text = String(keycode).trim();
  if (/^(KC_NO|XXXXXXX|KC_TRNS|KC_TRANSPARENT|_______|0x0+|-1)$/.test(text)) return {code: null, emits: 'none'};
  if (/^(MO|TG|TO|TT|OSL|DF|PDF|LT\d*|LM)\(/.test(text) || /^(FN_MO|FN_TT)/.test(text)) return {code: null, emits: 'layer'};
  if (/^(KC_)?(BTN\d|MS_BTN\d|MS_|WH_|ACL\d|MS_U|MS_D|MS_L|MS_R)/.test(text)) return {code: null, emits: 'mouse'};
  if (/^(LSFT|RSFT|LCTL|RCTL|LALT|RALT|LGUI|RGUI|LCMD|RCMD|LOPT|ROPT|LCAG|MEH|HYPR|LCA|LSA|RSA|LCS|LAG|RAG|SGUI|S|C|A|G|ALGR)\(/.test(text)) return {code: null, emits: 'modified'};
  if (/^(MT|[LR](CTL|SFT|ALT|GUI|OPT|CMD)_T|[LR]?(SFT|CTL|ALT|GUI)_T|OSM|MEH_T|HYPR_T|ALL_T)\(/.test(text)) return {code: null, emits: 'modifier'};
  if (/^(USER\d+|QK_USER|CUSTOM|MACRO\d+|M\d+|TD\(|QK_|RESET|BOOTLOADER|RGB_|BL_|DYN_|KC_MS_ACCEL)/.test(text)) return {code: null, emits: 'custom'};
  const name = text.replace(/^KC_/, '');
  if (/^[A-Z]$/.test(name)) return {code: `Key${name}`, emits: 'key'};
  if (/^[0-9]$/.test(name)) return {code: `Digit${name}`, emits: 'key'};
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(name)) return {code: name, emits: 'key'};
  if (/^(KP_|P)[0-9]$/.test(name)) return {code: `Numpad${name.at(-1)}`, emits: 'key'};
  if (QMK_MODIFIERS[name]) return {code: QMK_MODIFIERS[name], emits: 'modifier'};
  if (QMK[name]) return {code: QMK[name], emits: 'key'};
  return {code: null, emits: 'unknown'};
}

// Binds a layout from a saved Vial keymap: each switch with a `cell` takes the keycode of that cell on `layer`.
// Returns {calibration: {keyId: code|null}, emits: {keyId: kind}, report}. Switches without a cell keep their
// binding. A modifier counts as readable but is reserved by musical mode; the others cannot play.
export function vilBinding(layout, vil, layer = 0) {
  const layers = vil?.layout;
  if (!Array.isArray(layers) || !Array.isArray(layers[layer])) throw new RangeError('A Vial keymap (.vil) has a "layout" list of layers');
  const rows = layers[layer];
  const calibration = {}, emits = {}, report = {layer, bound: 0, unreadable: [], outside: [], unmatched: 0};
  for (const key of layout.keys) {
    if (!key.cell) continue;
    const [row, column] = key.cell;
    if (!Array.isArray(rows[row]) || column >= rows[row].length) { report.outside.push(key.id); continue; }
    const {code, emits: kind} = vialKeycode(rows[row][column]);
    calibration[key.id] = code;
    emits[key.id] = kind;
    if (code) report.bound++; else report.unreadable.push({key: key.id, emits: kind, keycode: String(rows[row][column])});
  }
  report.unmatched = layout.keys.filter(k => !k.cell).length;
  if (!report.bound && !report.unreadable.length) throw new RangeError('No switch of this layout has a matrix cell the keymap could bind');
  return {calibration, emits, report};
}

// ---- Musical mappings ----------------------------------------------------------------------------------------

export const MAPPINGS = {
  piano: 'Piano rows (chromatic)',
  'scale-rows': 'Scale rows',
  lynxtone: 'LYNXtone harmonic fingers',
};

// The default musical settings. Registers are the octave of the lowest home note for each hand (C4 = 60).
export const DEFAULT_SETTINGS = Object.freeze({mapping: 'piano', root: 0, scale: 'major', octave: 4, left: 3, right: 4, dynamics: 3, lowerRow: 'flat'});

// Returns {actions: Map keyId → action, label}. A note action is {type: 'note', key, degree?, hand?}; a control is
// {type: 'control', control, hand?}. Keys without an action are shown but do nothing.
export function mapLayout(layout, settings, scales = FALLBACK_SCALES) {
  const scale = settings.scale === 'chromatic' ? CHROMATIC : scales.find(s => s.id === settings.scale) || scales[0];
  const actions = new Map();
  const tonic = octave => 12 * (octave + 1) + settings.root;
  if (settings.mapping === 'piano') {
    // Two chromatic octaves: the lower on the Z and A rows, the upper on the Q and digit rows (tracker convention).
    const lower = {KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11,
      Comma: 12, KeyL: 13, Period: 14, Semicolon: 15, Slash: 16};
    const upper = {KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21,
      Digit7: 22, KeyU: 23, KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28, BracketLeft: 29, Equal: 30, BracketRight: 31};
    const base = 12 * (settings.octave + 1) + settings.root;
    for (const key of layout.keys) {
      const offset = lower[key.id] ?? upper[key.id];
      if (offset !== undefined) actions.set(key.id, {type: 'note', key: clampKey(base + offset), ...(offset % 12 === 0 ? {degree: 1} : {})});
    }
    controlsConventional(layout, actions);
  } else if (settings.mapping === 'scale-rows') {
    // Consecutive scale degrees along a row: Z row from degree 1, A row from degree 4, Q row from degree 8.
    const rows = [['KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash', 1], ['KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote', 4],
      ['KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight', 8]];
    for (const [codes, first] of rows) codes.split(' ').forEach((code, i) => {
      if (layout.keys.some(k => k.id === code)) actions.set(code, {type: 'note', key: clampKey(degreeKey(tonic(settings.octave), scale.steps, first + i)), degree: first + i});
    });
    controlsConventional(layout, actions);
  } else if (settings.mapping === 'lynxtone') {
    // Home keys of index, middle, ring and pinky play degrees 1 3 5 7; the reach key above each plays the next
    // degree (2 4 6 8). The lower key plays the home note a semitone lower (♭ colour: leading tone, ♭3, ♭5, ♭7),
    // so out-of-scale notes stay reachable. Both hands use the same finger functions in their own register.
    const order = {index: 0, middle: 1, ring: 2, pinky: 3};
    for (const key of layout.keys) {
      if (!key.hand || order[key.finger] === undefined || !key.role) continue;
      const home = 1 + 2 * order[key.finger];
      const base = tonic(settings[key.hand]);
      const homeKey = degreeKey(base, scale.steps, home);
      if (key.role === 'home') actions.set(key.id, {type: 'note', key: clampKey(homeKey), degree: home, hand: key.hand});
      if (key.role === 'reach') actions.set(key.id, {type: 'note', key: clampKey(degreeKey(base, scale.steps, home + 1)), degree: home + 1, hand: key.hand});
      if (key.role === 'lower' && settings.lowerRow === 'flat') actions.set(key.id, {type: 'note', key: clampKey(homeKey - 1), degree: home, altered: -1, hand: key.hand});
    }
    // Thumbs, by comfort rank (1 = most comfortable): left: sustain, then its register down and up; right: its
    // register down and up, then dynamics softer and louder. Further thumbs stay unassigned for later testing.
    const thumbs = hand => layout.keys.filter(k => k.hand === hand && k.finger === 'thumb' && k.comfort).sort((a, b) => a.comfort - b.comfort);
    const plan = {left: [['sustain'], ['register-down', 'left'], ['register-up', 'left']],
      right: [['register-down', 'right'], ['register-up', 'right'], ['dynamics-down'], ['dynamics-up']]};
    for (const hand of ['left', 'right']) thumbs(hand).slice(0, plan[hand].length).forEach((key, i) => {
      const [control, target] = plan[hand][i];
      actions.set(key.id, {type: 'control', control, ...(target ? {hand: target} : {})});
    });
  }
  return {actions, scale, flats: usesFlats(settings.root, scale.steps)};
}

// Conventional keyboards: Space holds sustain, ←/→ move the register, ↓/↑ change dynamics.
function controlsConventional(layout, actions) {
  const controls = {Space: 'sustain', ArrowLeft: 'octave-down', ArrowRight: 'octave-up', ArrowDown: 'dynamics-down', ArrowUp: 'dynamics-up'};
  for (const key of layout.keys) if (controls[key.id] && !actions.has(key.id)) actions.set(key.id, {type: 'control', control: controls[key.id]});
}

// Applies a control to settings; returns the new settings (registers stay within a playable range).
export function applyControl(settings, action) {
  const next = {...settings};
  const bound = (value, low, high) => Math.max(low, Math.min(high, value));
  if (action.control === 'octave-down') next.octave = bound(settings.octave - 1, 0, 8);
  if (action.control === 'octave-up') next.octave = bound(settings.octave + 1, 0, 8);
  if (action.control === 'register-down') next[action.hand] = bound(settings[action.hand] - 1, 0, 8);
  if (action.control === 'register-up') next[action.hand] = bound(settings[action.hand] + 1, 0, 8);
  if (action.control === 'dynamics-down') next.dynamics = bound(settings.dynamics - 1, 0, DYNAMICS.length - 1);
  if (action.control === 'dynamics-up') next.dynamics = bound(settings.dynamics + 1, 0, DYNAMICS.length - 1);
  return next;
}

// ---- Held-key state --------------------------------------------------------------------------------------------

// The note lifecycle. Each press fixes its key and velocity; its release always ends that same note, even when
// the mapping, scale or register changed while it was held (held notes keep their pitch identity). Sustain defers
// releases until the sustain is lifted. Auto-repeat is ignored; a second press of a held source (a missed keyup)
// ends the earlier note first. `sink` receives on(note) and off(note) with note = {id, key, velocity, source, at}.
export function createNoteState(sink) {
  const held = new Map();        // source → note (a key or pointer that is down)
  const sustained = new Map();   // note id → note, released by its source while sustain is down
  let sustain = false, counter = 0, latched = false;
  const end = (note, at) => sink.off({...note, at});

  return {
    press(source, key, velocity, at) {
      const previous = held.get(source);
      if (previous) { held.delete(source); end(previous, at); }
      // Re-striking a pitch that only sustain keeps sounding ends the sustained one (a damper re-strike).
      for (const [id, note] of sustained) if (note.key === key) { sustained.delete(id); end(note, at); }
      const note = {id: `n${++counter}`, key, velocity, source, at};
      held.set(source, note);
      sink.on(note);
      return note;
    },
    release(source, at) {
      const note = held.get(source);
      if (!note) return null;
      held.delete(source);
      if (sustain) sustained.set(note.id, note); else end(note, at);
      return note;
    },
    setSustain(down, at, {latch = false} = {}) {
      if (latch) latched = down;
      const next = down || latched;
      if (next === sustain) return;
      sustain = next;
      sink.sustain?.(sustain, at);
      if (!sustain) { for (const note of sustained.values()) end(note, at); sustained.clear(); }
    },
    // All notes off: every held and sustained note ends now, and sustain is lifted.
    panic(at) {
      const notes = [...held.values(), ...sustained.values()];
      held.clear(); sustained.clear();
      const wasSustained = sustain;
      sustain = false; latched = false;
      if (wasSustained) sink.sustain?.(false, at);
      for (const note of notes) end(note, at);
      return notes.length;
    },
    get held() { return [...held.values()]; },
    get sustained() { return [...sustained.values()]; },
    get sustain() { return sustain; },
    get latched() { return latched; },
    isHeld: source => held.has(source),
  };
}

// Chord names for the held keys, for display only (root position recognition of common qualities).
const QUALITIES = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['°', [0, 3, 6]], ['+', [0, 4, 8]], ['maj7', [0, 4, 7, 11]], ['7', [0, 4, 7, 10]],
  ['m7', [0, 3, 7, 10]], ['ø7', [0, 3, 6, 10]], ['°7', [0, 3, 6, 9]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]]];
export function chordName(keys, flats = false) {
  const classes = [...new Set(keys.map(k => ((k % 12) + 12) % 12))].sort((a, b) => a - b);
  if (classes.length < 3) return '';
  const bass = ((Math.min(...keys) % 12) + 12) % 12;
  for (const root of classes) {
    const set = classes.map(c => (c - root + 12) % 12).sort((a, b) => a - b).join();
    const found = QUALITIES.find(([, steps]) => steps.join() === set);
    if (found) {
      const names = flats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
      return names[root] + found[0] + (bass !== root ? `/${names[bass]}` : '');
    }
  }
  return '';
}
