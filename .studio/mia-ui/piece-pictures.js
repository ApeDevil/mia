// SPDX-License-Identifier: GPL-3.0-or-later
import {BEATS_IN_BAR, HOME, LAYERS, OCTAVE, RUNGS, beatOfColumn, degreeOf, isHome, isOpen, notesOf} from './lesson-piece.js';

const WIDTH = 640, LEFT = 76, RIGHT = 12, TERM_ROOM = 94, TOP = 24, BOTTOM = 8, LANE = 46;
const ROW_HEIGHTS = Object.freeze({twelve: 24, seven: 30, five: 34, three: 44});
const HEIGHT_RANGE = Object.freeze([34, HOME + OCTAVE + 2]);
const HEIGHT_ROW = 5;
const DRUM_PLACES = Object.freeze({hat: 0.22, snare: 0.5, kick: 0.78});
const WHITE_NOTES = Object.freeze([0, 2, 4, 5, 7, 9, 11, 12]);
const BLACK_NOTES = Object.freeze([1, 3, 6, 8, 10]);
const KEY = Object.freeze({width: 44, height: 120, black: 28, blackHeight: 74});
const FINISHED = Object.freeze({0: 6.35, 1: 2.23, 2: 3.48, 3: 2.33, 4: 4.38, 5: 4.09, 6: 2.52, 7: 5.19, 8: 2.39, 9: 3.66, 10: 2.29, 11: 2.88, 12: 6.35});
const MOST_FINISHED = 6.35;

const fixed = value => Number(value.toFixed(2));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const beatsOf = piece => piece.bars * BEATS_IN_BAR;
const acrossOf = (piece, right = RIGHT) => { const span = WIDTH - LEFT - right; return beat => LEFT + beat / beatsOf(piece) * span; };
const figure = (kind, svg, caption) => `<figure class="sp-figure pp-figure" data-pp="${kind}">${svg}<figcaption>${escape(caption)}</figcaption></figure>`;
const canvas = (height, label, body, attributes = '') => `<svg class="sp-svg pp-svg" viewBox="0 0 ${WIDTH} ${height}" role="group" aria-label="${escape(label)}"${attributes}>${body}</svg>`;

function beatMarks(piece, across, bottom) {
  return Array.from({length: beatsOf(piece)}, (_, beat) => {
    const bar = beat % BEATS_IN_BAR === 0, x = fixed(across(beat));
    return `<line class="beat-mark${bar ? ' bar' : ''}" x1="${x}" y1="${TOP - 4}" x2="${x}" y2="${bottom}"/>${piece.bars < 4 || bar
      ? `<text class="beat-mark-label" x="${x + 6}" y="${TOP - 12}">${piece.bars < 4 ? beat % BEATS_IN_BAR + 1 : beat / BEATS_IN_BAR + 1}</text>` : ''}`;
  }).join('');
}
const playhead = (across, bottom, piece) => `<line class="beat-playhead" data-pp-playhead data-span="${fixed(across(beatsOf(piece)) - LEFT)}" visibility="hidden" x1="${LEFT}" y1="${TOP - 4}" x2="${LEFT}" y2="${bottom}"/>`;

const rowsOf = piece => { const notes = RUNGS[piece.rungs].notes, row = ROW_HEIGHTS[piece.rungs]; return {notes, row, height: TOP + notes.length * row + BOTTOM, y: note => TOP + (notes.length - 1 - notes.indexOf(note)) * row}; };
export const rungName = note => (isHome(note) ? (note ? 'home, higher' : 'home') : degreeOf(note) ? `step ${degreeOf(note)}` : `between ${degreeOf(note - 1)} and ${degreeOf(note + 1)}`);
const rungLabel = note => (isHome(note) ? 'home' : degreeOf(note) ?? '·');

const TERM_SPANS = Object.freeze({octave: [0, OCTAVE], 'half step': [0, 1], 'whole step': [0, 2], step: [0, 2]});
function termMarkup(labels, {row, y}, notes) {
  const shown = labels.filter(term => TERM_SPANS[term]?.every(note => notes.includes(note))), textAt = WIDTH - TERM_ROOM + 12 + shown.length * 12 - 12;
  return shown.map((term, i) => {
    const [low, high] = TERM_SPANS[term], x = WIDTH - TERM_ROOM + 8 + i * 12;
    return `<path class="rp-term-mark" d="M${x - 5} ${fixed(y(low) + row / 2)}H${x}V${fixed(y(high) + row / 2)}H${x - 5}"/><text class="sp-term" x="${textAt}" y="${fixed((y(low) + y(high) + row) / 2)}">${escape(term)}</text>`;
  }).join('');
}

export function ladderPicture(piece, {editable = false, cursor = null, labels = []} = {}) {
  const room = labels.some(term => TERM_SPANS[term]) ? TERM_ROOM : RIGHT;
  const across = acrossOf(piece, room), rows = rowsOf(piece), {notes, row, height, y} = rows, bottom = height - BOTTOM, column = BEATS_IN_BAR / piece.grid;
  const width = across(column) - across(0);
  const rungs = notes.map(note => `<g class="pp-rung${isHome(note) ? ' home' : ''}"><rect x="${LEFT}" y="${y(note)}" width="${fixed(across(beatsOf(piece)) - LEFT)}" height="${row}"/>
    <text x="${LEFT - 8}" y="${fixed(y(note) + row / 2)}">${rungLabel(note)}</text></g>`).join('');
  const lengths = new Map(notesOf(piece).tune.map(note => [note.column, note.beats]));
  const cells = piece.tune.flatMap((played, at) => notes.map(note => {
    const on = played === note, open = editable && isOpen(piece, at), {bar, beat, half} = beatOfColumn(piece, at);
    if (!on && !open) return '';
    const place = `${rungName(note)}, bar ${bar}, ${half ? 'after ' : ''}beat ${beat}`, current = cursor?.column === at && cursor.note === note;
    return `<g class="pp-cell${on ? ' on' : ''}" data-column="${at}" data-note="${note}"${open ? ` role="button" aria-pressed="${on}" tabindex="${current ? 0 : -1}"` : ' role="img"'} aria-label="${escape(place)}">
      <rect class="pp-hit" x="${fixed(across(at * column))}" y="${y(note)}" width="${fixed(width)}" height="${row}"/>${on
        ? `<rect class="pp-note" x="${fixed(across(at * column) + 1)}" y="${y(note) + 2}" width="${fixed((lengths.get(at) || column) / column * width - 3)}" height="${row - 4}" rx="4"/>` : ''}</g>`;
  })).join('');
  const shut = piece.open && editable ? piece.tune.map((_, at) => (isOpen(piece, at) ? '' : `<rect class="pp-shut" x="${fixed(across(at * column))}" y="${TOP}" width="${fixed(width)}" height="${bottom - TOP}"/>`)).join('') : '';
  const slide = piece.slide ? `<path class="pp-slide" d="M${LEFT} ${fixed(y(0) + row / 2)}L${fixed(across(beatsOf(piece)))} ${fixed(y(OCTAVE) + row / 2)}"/>` : '';
  return figure('ladder', canvas(height, 'The ladder of notes: higher is up, later is right', `${rungs}${beatMarks(piece, across, bottom)}${shut}<g class="tag-${LAYERS.tune.colour}${piece.muted.includes('tune') ? ' muted' : ''}">${cells}${slide}</g>${termMarkup(labels, rows, notes)}${playhead(across, bottom, piece)}`),
    'Higher is up, later is right');
}

export function lanesPicture(piece) {
  const across = acrossOf(piece), height = TOP + piece.layers.length * LANE + BOTTOM, bottom = height - BOTTOM, notes = notesOf(piece);
  const lanes = piece.layers.map((layer, i) => {
    const top = TOP + i * LANE, inside = LANE - 14, played = notes[layer], pitches = played.map(note => note.midi ?? 0), low = Math.min(...pitches), span = Math.max(1, Math.max(...pitches) - low);
    const marks = played.map(note => {
      const x = across(note.at);
      if (note.drum) return `<circle class="pp-stroke" cx="${fixed(x + 4)}" cy="${fixed(top + LANE * DRUM_PLACES[note.drum])}" r="${note.drum === 'kick' ? 5 : note.drum === 'snare' ? 4 : 2.5}"/>`;
      return `<rect class="pp-note" x="${fixed(x + 1)}" y="${fixed(top + 5 + (1 - (note.midi - low) / span) * (inside - 6))}" width="${fixed(across(note.at + note.beats) - x - 2)}" height="6" rx="3"/>`;
    }).join('');
    return `<g class="pp-lane tag-${LAYERS[layer].colour}${piece.muted.includes(layer) ? ' muted' : ''}" data-pp-layer="${layer}"><rect class="pp-lane-bed" x="${LEFT}" y="${top + 2}" width="${WIDTH - LEFT - RIGHT}" height="${LANE - 4}" rx="6"/>
      <text class="pp-lane-name" x="8" y="${top + LANE / 2}">${LAYERS[layer].label}</text>${marks}</g>`;
  }).join('');
  return figure('lanes', canvas(height, 'The layers of the piece, one row each', `${beatMarks(piece, across, bottom)}${lanes}${playhead(across, bottom, piece)}`), 'One row for each layer');
}

export function heightsPicture(piece) {
  const across = acrossOf(piece), [low, high] = HEIGHT_RANGE, height = TOP + (high - low) * HEIGHT_ROW + BOTTOM, bottom = height - BOTTOM, notes = notesOf(piece);
  const y = midi => TOP + (high - midi) * HEIGHT_ROW;
  const layers = piece.layers.filter(layer => layer !== 'beat').map(layer => {
    const played = notes[layer];
    if (!played.length) return '';
    const middle = played.reduce((sum, note) => sum + note.midi, 0) / played.length;
    return `<g class="tag-${LAYERS[layer].colour}${piece.muted.includes(layer) ? ' muted' : ''}" data-pp-layer="${layer}">${played.map(note =>
      `<rect class="pp-note" x="${fixed(across(note.at) + 1)}" y="${fixed(y(note.midi) - 3)}" width="${fixed(across(note.at + note.beats) - across(note.at) - 2)}" height="6" rx="3"/>`).join('')}
      <text class="pp-lane-name" x="8" y="${fixed(y(middle))}">${LAYERS[layer].label}</text></g>`;
  }).join('');
  return figure('heights', canvas(height, 'The layers by height: low notes below, high notes above', `${beatMarks(piece, across, bottom)}${layers}${playhead(across, bottom, piece)}`), 'Low notes below, high notes above');
}

export function pullPicture(piece) {
  const {notes, row, height, y} = rowsOf(piece), span = WIDTH - LEFT - RIGHT;
  const bars = notes.map(note => `<g class="pp-rung${isHome(note) ? ' home' : ''}"><text x="${LEFT - 8}" y="${fixed(y(note) + row / 2)}">${rungLabel(note)}</text>
    <rect class="pp-finished" data-note="${note}" x="${LEFT}" y="${y(note) + 3}" width="${fixed(FINISHED[note] / MOST_FINISHED * span)}" height="${row - 6}" rx="4"/></g>`).join('');
  return figure('pull', canvas(height, 'How well each note fits with home: longer is better', bars), 'Longer means a better fit with home, as ten trained listeners rated it');
}

export function keysPicture(piece) {
  const notes = RUNGS[piece.rungs].notes, left = (WIDTH - WHITE_NOTES.length * KEY.width) / 2, played = new Set(piece.tune.filter(note => note !== null));
  const state = note => `${notes.includes(note) ? ' in' : ''}${played.has(note) ? ' on' : ''}${isHome(note) ? ' home' : ''}`;
  const white = WHITE_NOTES.map((note, i) => `<g class="pp-key${state(note)}" data-note="${note}"><rect x="${left + i * KEY.width}" y="8" width="${KEY.width - 2}" height="${KEY.height}" rx="4"/>
    ${notes.includes(note) ? `<text x="${left + (i + 0.5) * KEY.width - 1}" y="${KEY.height - 6}">${rungLabel(note)}</text>` : ''}</g>`).join('');
  const black = BLACK_NOTES.map(note => `<g class="pp-key black${state(note)}" data-note="${note}"><rect x="${left + (WHITE_NOTES.findIndex(other => other > note)) * KEY.width - KEY.black / 2 - 1}" y="8" width="${KEY.black}" height="${KEY.blackHeight}" rx="3"/></g>`).join('');
  return figure('keys', canvas(KEY.height + 16, 'The same notes on a piano: higher is right', `<g class="tag-${LAYERS.tune.colour}">${white}${black}</g>`), 'The ladder on its side: a piano');
}

export const PIECE_PICTURE_MARKUP = Object.freeze({lanes: lanesPicture, ladder: ladderPicture, pull: pullPicture, keys: keysPicture, heights: heightsPicture});
export function paintPieceFrame(scope, {fraction, playing}) {
  for (const head of scope.querySelectorAll('[data-pp-playhead]')) {
    head.setAttribute('visibility', playing ? 'visible' : 'hidden');
    head.setAttribute('transform', `translate(${fixed(fraction * Number(head.dataset.span))} 0)`);
  }
}
