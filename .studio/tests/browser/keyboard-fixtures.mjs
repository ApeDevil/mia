// SPDX-License-Identifier: GPL-3.0-or-later
// Original synthetic keyboard fixtures for the musical keyboard checks (#50). They imitate the kinds of irregularity a
// real split ergonomic keyboard has (staggered finger columns of different lengths, extra index and pinky columns, an
// eleven-switch thumb arc per hand, a wheel push switch on one side, matrix cells) without being the geometry or the
// keymap of any product. Positions, ids, cells and codes are invented here.
//   irregularLayout()  a mia-keyboard-layout/1 descriptor with cells (and, with {comfort: true}, thumb comfort ranks)
//   splitLayout()      a small validated split layout with codes and thumb comfort ranks (LYNXtone mapping checks)
//   irregularKeymap()  a Vial-style saved keymap (.vil shape: {version, layout: [layer][row][column]}) for it

import {LAYOUT_FORMAT, validateLayout, codeLabel} from '../../mia-ui/keyboard-model.js';

const FINGERS = [['pinky', 0.65], ['ring', 0.15], ['middle', 0], ['index', 0.3]];

function hand(side) {
  const s = side === 'left' ? 'L' : 'R';
  const flip = x => side === 'left' ? x : 21.4 - x;           // the right hand is placed on the other side, not mirrored key by key
  const stagger = side === 'left' ? [0.65, 0.15, 0, 0.3] : [0.55, 0.05, 0, 0.4];
  const keys = [];
  FINGERS.forEach(([finger], col) => {
    ['reach', 'home', 'lower'].forEach((role, row) => keys.push({id: `${s}-${finger}-${role}`, label: `${s}${finger[0]}${row + 1}`,
      x: flip(1 + col), y: row + stagger[col] + (row === 2 ? -0.1 : 0), hand: side, finger, role}));
  });
  // Extra switches without a musical role: an outer index column of two, a top middle key, an outer pinky column of two.
  keys.push({id: `${s}-index-out1`, label: `${s}i4`, x: flip(5.05), y: 0.8 + (side === 'left' ? 0 : 0.2), hand: side, finger: 'index'});
  keys.push({id: `${s}-index-out2`, label: `${s}i5`, x: flip(5.05), y: 1.8 + (side === 'left' ? 0 : 0.2), hand: side, finger: 'index'});
  keys.push({id: `${s}-middle-top`, label: `${s}m0`, x: flip(3), y: -1, hand: side, finger: 'middle'});
  keys.push({id: `${s}-pinky-out1`, label: `${s}p4`, x: flip(0), y: 1.9, hand: side, finger: 'pinky'});
  keys.push({id: `${s}-pinky-out2`, label: `${s}p5`, x: flip(0), y: 2.9, hand: side, finger: 'pinky'});
  // Eleven thumb switches: five arc positions with an outer and an inner key, plus one centre key below.
  for (let i = 0; i < 5; i++) {
    for (const [ring, radius] of [['o', 3.7], ['i', 2.55]]) {
      const angle = (side === 'left' ? -0.35 : -0.25) + i * 0.42;
      keys.push({id: `${s}-thumb-${ring}${i + 1}`, label: `${s}t${ring}${i + 1}`, x: flip(3.4 + radius * Math.cos(angle)), y: 2.6 + radius * Math.sin(angle),
        hand: side, finger: 'thumb', r: side === 'left' ? 4 + i * 6 : -6 - i * 5});
    }
  }
  keys.push({id: `${s}-thumb-c`, label: `${s}tc`, x: flip(4.4), y: 4.7, hand: side, finger: 'thumb'});
  if (side === 'right') keys.push({id: 'R-wheel', label: 'Rwh', x: flip(3.5), y: -1.4, hand: side});
  return keys.map(k => ({...k, x: Math.round(k.x * 1000) / 1000, y: Math.round(k.y * 1000) / 1000}));
}

export function irregularLayout({comfort = false} = {}) {
  const keys = [...hand('left'), ...hand('right')];
  // Matrix cells: left rows 0–5, right rows 6–11, six columns, in an order unrelated to the drawing.
  keys.forEach((key, i) => { const side = key.hand === 'left' ? 0 : 6; const n = key.hand === 'left' ? i : i - 28; key.cell = [side + Math.floor(n / 6), n % 6]; });
  if (comfort) {
    const rank = {'L-thumb-i2': 1, 'L-thumb-i3': 2, 'L-thumb-o2': 3, 'R-thumb-i3': 1, 'R-thumb-i2': 2, 'R-thumb-o3': 3, 'R-thumb-o4': 4};
    for (const key of keys) if (rank[key.id]) key.comfort = rank[key.id];
  }
  return {format: 'mia-keyboard-layout/1', id: comfort ? 'irregular-comfort' : 'irregular-split', name: comfort ? 'Irregular split with thumb ranks' : 'Irregular split (fixture)',
    origin: 'synthetic test fixture', geometry: 'invented key units', kind: 'device', private: false, keys};
}

// Layer 0 binds the finger role keys to unique letters, with the problems a real keymap has: two used switches
// sharing a code, an unused switch sharing a used switch's code, keys with a modifier held, a layer key, mouse
// buttons, a custom keycode, modifiers, a reserved Escape and empty cells. Layer 1 is a numeric layer.
export const KEYMAP_CODES = {
  'L-index-reach': 'KC_R', 'L-index-home': 'KC_F', 'L-index-lower': 'KC_V', 'L-middle-reach': 'KC_E', 'L-middle-home': 'KC_D', 'L-middle-lower': 'KC_C',
  'L-ring-reach': 'KC_W', 'L-ring-home': 'KC_S', 'L-ring-lower': 'KC_X', 'L-pinky-reach': 'KC_Q', 'L-pinky-home': 'KC_A', 'L-pinky-lower': 'KC_Z',
  'R-index-reach': 'KC_U', 'R-index-home': 'KC_J', 'R-index-lower': 'KC_M', 'R-middle-reach': 'KC_I', 'R-middle-home': 'KC_K', 'R-middle-lower': 'KC_COMMA',
  'R-ring-reach': 'KC_O', 'R-ring-home': 'KC_L', 'R-ring-lower': 'KC_0', 'R-pinky-reach': 'KC_P', 'R-pinky-home': 'KC_SCOLON', 'R-pinky-lower': 'KC_0',
  'L-pinky-out1': 'KC_F', 'L-pinky-out2': 'LSFT(KC_1)', 'L-index-out1': 'KC_T', 'L-index-out2': 'KC_G', 'L-middle-top': 'RALT(KC_Q)',
  'R-index-out1': 'KC_Y', 'R-index-out2': 'KC_H', 'R-middle-top': 'KC_NO', 'R-pinky-out1': 'KC_MINUS', 'R-pinky-out2': 'KC_TRNS', 'R-wheel': 'USER03',
  'L-thumb-i2': 'KC_SPACE', 'L-thumb-i3': 'KC_B', 'L-thumb-o2': 'KC_N', 'L-thumb-o1': 'KC_ESCAPE', 'L-thumb-o3': 'KC_LCTRL', 'L-thumb-c': 'MO(1)',
  'R-thumb-i3': 'KC_LEFT', 'R-thumb-i2': 'KC_RIGHT', 'R-thumb-o3': 'KC_DOWN', 'R-thumb-o4': 'KC_UP', 'R-thumb-c': 'KC_BTN1', 'R-thumb-o1': 'LT2(KC_ENTER)',
};
export function irregularKeymap() {
  const layout = irregularLayout();
  const layer = () => Array.from({length: 12}, () => Array(6).fill(-1));
  const base = layer(), numbers = layer();
  for (const key of layout.keys) {
    const [row, column] = key.cell;
    base[row][column] = KEYMAP_CODES[key.id] ?? 'KC_NO';
    numbers[row][column] = 'KC_TRNS';
  }
  numbers[0][0] = 'KC_1';
  return {version: 1, uid: 1, layout: [base, numbers], encoder_layout: [], macro: [], tap_dance: [], combo: [], key_override: [], settings: {}};
}

// An original, synthetic split layout for the LYNXtone mapping checks: two hands of finger columns with a home key,
// an upper reach key and a lower key, a staggered pinky, an inner index column and a thumb arc with comfort ranks.
// Its codes put the home keys on A S D F and J K L ;. It is not the geometry of any product.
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
export const splitLayout = () => validateLayout({format: LAYOUT_FORMAT, id: 'split-fixture', name: 'Synthetic split (test fixture)',
  origin: 'test fixture', kind: 'demo',
  keys: [...splitHand('left'), ...splitHand('right')]});

