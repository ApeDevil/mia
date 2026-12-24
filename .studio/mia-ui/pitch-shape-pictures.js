// SPDX-License-Identifier: GPL-3.0-or-later
import {OCTAVE, SCALES, describe, frequencyRatio, partsOf} from './pitch-shape.js';
import {phraseSeconds} from './lesson-phrase.js';

const WIDTH = 640, LEFT = 84, TOP = 10, BOTTOM = 8, TERM_ROOM = 150, GAP_ROOM = 120;
const RUNG = Object.freeze({12: 23, 19: 17, 24: 14, 26: 13});
const LETTERS = Object.freeze(['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']);
const WAVE = Object.freeze({cycles: 6, row: 78, points: 360, least: 6, most: 32});
const PHRASE = Object.freeze({height: 150, margin: 10});
const TERMS = Object.freeze({
  home: [0], step: [0, 2], scale: [0, 12], octave: [0, 12], 'whole step': [0, 2], 'half step': [4, 5], third: [0, 4], 'major third': [0, 4], 'minor third': [4, 7], fourth: [0, 5],
  fifth: [0, 7], sixth: [0, 9], seventh: [0, 11], root: [0], pitch: [0, 7], 'letter names': [0, 12], 'shared note': [0],
});
const WHOLE_CHORD = Object.freeze(['triad', 'major chord', 'inversion']);
const TERM_LINE = 15;
const fixed = value => Number(value.toFixed(2));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const figure = (kind, height, label, body, caption) => `<figure class="sp-figure pp-figure ps-figure" data-ps="${kind}"><svg class="sp-svg pp-svg" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${escape(label)}">${body}</svg><figcaption>${escape(caption)}</figcaption></figure>`;
const range = n => Array.from({length: n}, (_, i) => i);
const within = tone => ((tone % OCTAVE) + OCTAVE) % OCTAVE;

const gapWords = (kind, size) => (kind === 'scale' ? (size === 1 ? 'half' : size === 2 ? 'whole' : String(size)) : String(size));
function rungLabel(shape, root, tone) {
  const degree = SCALES[shape.scale].indexOf(within(tone - (shape.home || 0))) + 1;
  if (!degree) return '';
  const word = degree === 1 ? 'home' : String(degree);
  return shape.names ? `${word} ${LETTERS[within(root + tone)]}` : word;
}

export function shapeLadder(shape, {root = 0, labels = []} = {}) {
  const parts = partsOf(shape), row = RUNG[shape.top], height = TOP + (shape.top + 1) * row + BOTTOM, placeOf = term => (WHOLE_CHORD.includes(term) ? [parts[0][0], parts[0].at(-1)] : TERMS[term]), terms = labels.filter(placeOf);
  const right = WIDTH - (terms.length ? TERM_ROOM : 12), span = right - LEFT, middle = tone => TOP + (shape.top - tone + 0.5) * row;
  const rungs = range(shape.top + 1).map(tone => {
    const label = rungLabel(shape, root, tone), home = label.startsWith('home');
    return `<g class="ps-rung${label ? ' in' : ''}${home ? ' home' : ''}" data-ps-rung="${tone}"><rect x="${LEFT}" y="${fixed(middle(tone) - row / 2)}" width="${span}" height="${row}"/>${label ? `<text x="${LEFT - 8}" y="${fixed(middle(tone))}">${escape(label)}</text>` : ''}</g>`;
  }).join('');
  const single = parts.length === 1, column = (span - (single ? GAP_ROOM : 0)) / parts.length, at = i => LEFT + i * column;
  const loud = shape.velocity ? shape.velocity / 110 : 0.7, thick = Math.max(5, (row - 4) * loud);
  const notes = parts.map((tones, i) => tones.map(tone => `<rect class="ps-note" data-ps-tone="${tone}" x="${fixed(at(i) + 4)}" y="${fixed(middle(tone) - thick / 2)}" width="${fixed(column - 8)}" height="${fixed(thick)}" rx="4"/>`).join('')).join('');
  const gap = (low, high, x) => `<g class="ps-gap" data-ps-gap="${high - low}"><path d="M${fixed(x - 5)} ${fixed(middle(low))}H${fixed(x)}V${fixed(middle(high))}H${fixed(x - 5)}"/><text x="${fixed(x + 7)}" y="${fixed((middle(low) + middle(high)) / 2)}">${gapWords(shape.kind, high - low)}</text></g>`;
  let gaps = '';
  if (single) gaps = parts[0].slice(1).map((tone, i) => gap(parts[0][i], tone, right - GAP_ROOM + 14)).join('');
  else if (shape.kind === 'interval' && shape.size) gaps = gap(parts[0][0], parts[1][0], at(1) - 4);
  else if (shape.kind === 'scale') gaps = parts.slice(1).map(([tone], i) => `<text class="ps-step${tone - parts[i][0] === 1 ? ' half' : ''}" data-ps-gap="${tone - parts[i][0]}" x="${fixed(at(i + 1) + column / 2)}" y="${fixed(middle(tone - 1))}">${gapWords('scale', tone - parts[i][0])}</text>`).join('');
  else if (shape.kind === 'row') gaps = parts.slice(1).map((tones, i) => tones.map((tone, voice) => `<path class="ps-voice" d="M${fixed(at(i + 1) - 6)} ${fixed(middle(parts[i][voice]))}L${fixed(at(i + 1) + 6)} ${fixed(middle(tone))}"/>`).join('')).join('');
  const written = [];
  for (const mark of terms.map((term, i) => { const [low, high = low] = placeOf(term); return {term, i, low, high, y: (middle(low) + middle(high)) / 2}; }).sort((a, b) => a.y - b.y)) {
    written.push({...mark, y: Math.max(mark.y, written.length ? written.at(-1).y + TERM_LINE : 0)});
  }
  const marks = written.map(({term, i, low, high, y}) => {
    const x = right + 10 + i * 9;
    return `<path class="rp-term-mark" d="M${x - 5} ${fixed(middle(low))}H${x}V${fixed(middle(high))}H${x - 5}"/><text class="sp-term" x="${right + 14 + terms.length * 9}" y="${fixed(y)}">${escape(term)}</text>`;
  }).join('');
  return figure('ladder', height, `The ladder of notes: ${describe(shape)}`, `${rungs}${notes}${gaps}${marks}`, 'Higher is up. Each row is one half step');
}

export function shapeWaves(shape) {
  const tones = [...new Set(partsOf(shape).flat())].sort((a, b) => a - b).slice(0, 3), low = tones[0], height = tones.length * WAVE.row + BOTTOM, span = WIDTH - 24;
  const swing = shape.velocity ? WAVE.least + (WAVE.most - WAVE.least) * (shape.velocity - 30) / 80 : 26, cycles = WAVE.cycles * frequencyRatio(low);
  const starts = range(Math.floor(cycles) + 1).map(i => `<line class="sp-tick" x1="${fixed(12 + i / cycles * span)}" x2="${fixed(12 + i / cycles * span)}" y1="0" y2="${height}"/>`).join('');
  const rows = tones.map((tone, i) => {
    const middle = i * WAVE.row + WAVE.row / 2 + 4, turns = WAVE.cycles * frequencyRatio(tone);
    return `<path class="sp-trace" data-ps-wave="${tone}" d="M${range(WAVE.points + 1).map(p => `${fixed(12 + p / WAVE.points * span)} ${fixed(middle - swing * Math.sin(p / WAVE.points * turns * 2 * Math.PI))}`).join('L')}"/>`;
  }).reverse().join('');
  return figure('waves', height, `${tones.length} wave${tones.length === 1 ? '' : 's'} over the same short time`, `${starts}${rows}`,
    tones.length > 1 ? 'The waves of these notes. Thin lines mark each start of the lowest one' : 'Closer waves are higher, taller waves are louder');
}

export function phrasePicture(phrase) {
  const seconds = Math.max(1, phraseSeconds(phrase)), keys = phrase.notes.map(note => note.key), low = Math.min(...keys) - 2, spread = Math.max(12, Math.max(...keys) - low + 2);
  const across = time => 12 + time / seconds * (WIDTH - 24), up = key => PHRASE.height - PHRASE.margin - (key - low) / spread * (PHRASE.height - 2 * PHRASE.margin);
  const notes = phrase.notes.map(note => `<rect class="ps-note" data-ps-key="${note.key}" x="${fixed(across(note.at))}" y="${fixed(up(note.key) - 5)}" width="${fixed(Math.max(4, across(note.at + note.seconds) - across(note.at) - 1))}" height="10" rx="4"/>`).join('');
  return figure('phrase', PHRASE.height, `${phrase.notes.length} notes you played`, notes, 'What you played: higher is up, later is right');
}
export const SHAPE_PICTURE_MARKUP = Object.freeze({ladder: shapeLadder, waves: shapeWaves});
