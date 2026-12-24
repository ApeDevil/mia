// SPDX-License-Identifier: GPL-3.0-or-later
import {countMarks, countOf, ringRadius, stepAt} from './beat-maker-model.js';
import {positionOf, gridOf} from './musical-time.js';
import {RADIUS, fixed, polar} from './rhythm-surface.js';

export const TIME_WINDOW_SECONDS = 6;
const ROW = Object.freeze({width: 640, left: 86, right: 16, top: 44, lane: 34, bottom: 10});
const SPAN = ROW.width - ROW.left - ROW.right;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const sounding = cell => cell === 'hit' || cell === 'accent';
const xAt = fraction => ROW.left + fraction * SPAN;
const laneY = i => ROW.top + (i + 0.5) * ROW.lane;
const heightOf = rings => ROW.top + rings.length * ROW.lane + ROW.bottom;

const TERM_PLACES = Object.freeze({
  bar: [0, 1], beat: [0, 0.25], eighths: [0.25, 0.375], triplets: [0.5, 0.5 + 1 / 12], sixteenths: [0.75, 0.8125], downbeat: [0], backbeat: [0.25], e: [0.3125], and: [0.375], a: [0.4375], 'on the beat': [0], 'off the beat': [0.625], 'meeting point': [0],
});
function termMarkup(term) {
  const place = TERM_PLACES[term];
  if (!place) return '';
  const [from, to = from] = place, x1 = xAt(from), x2 = xAt(to);
  const mark = from === to ? `<path class="rp-term-mark" d="M${fixed(x1)} 16V24"/>` : `<path class="rp-term-mark" d="M${fixed(x1)} 23V18H${fixed(x2)}V23"/>`;
  return `${mark}<text class="sp-term" x="${fixed(from === to ? x1 : (x1 + x2) / 2)}" y="12" text-anchor="${from === 0 && to < 1 ? 'start' : 'middle'}">${escape(term)}</text>`;
}
const laneNames = rings => rings.map((part, i) => `<text class="rp-name" x="4" y="${laneY(i)}">${escape(part.kind.label)}</text>`).join('');

const finest = rings => rings.reduce((best, part, i) => (part.ring.steps > rings[best].ring.steps ? i : best), 0);
function countMarkup(rings) {
  const {steps} = rings[finest(rings)].ring, grid = gridOf({steps, countsPerBar: 4});
  return Array.from({length: steps}, (_, i) => positionOf(grid, i)).map(({label, onBeat, spoken}, i) =>
    `<text class="rp-count${onBeat ? ' on-beat' : ''}" data-rp-count="${i + 1}" data-spoken="${escape(spoken || '')}" x="${fixed(xAt(i / steps))}" y="${ROW.top - 13}">${escape(label)}</text>`).join('');
}
export const countsPicture = ({cycle, rings, labels}) => rowPicture({cycle, rings, labels, counts: true, label: 'One bar, counted step by step'});

export function rowPicture({cycle, rings, labels = [], counts = false, label = 'One bar from left to right'}) {
  const height = heightOf(rings), bottom = height - ROW.bottom;
  const beats = countMarks(cycle).map(m => `<line class="beat-mark${m.bar ? ' bar' : ''}" x1="${fixed(xAt(m.fraction))}" y1="${ROW.top - 6}" x2="${fixed(xAt(m.fraction))}" y2="${bottom}"/>${counts ? '' : `<text class="beat-mark-label" x="${fixed(xAt(m.fraction))}" y="${ROW.top - 13}">${escape(m.label)}</text>`}`).join('');
  const lanes = rings.map((part, i) => {
    const r = part.ring, size = Math.max(3.5, Math.min(9, SPAN / r.steps * 0.3));
    const steps = r.cells.map((cell, s) => `<g class="beat-step" data-cell="${cell}" data-ring="${i}" data-step="${s}"><rect class="beat-hit-area" x="${fixed(xAt(s / r.steps) - Math.min(15, SPAN / r.steps / 2))}" y="${laneY(i) - ROW.lane / 2}" width="${fixed(Math.min(30, SPAN / r.steps))}" height="${ROW.lane}"/>
      <circle class="beat-dot${countOf(r.steps, cycle, s).onCount ? ' on-count' : ''}" cx="${fixed(xAt(s / r.steps))}" cy="${laneY(i)}" r="${fixed(size)}"/></g>`).join('');
    return `<g class="beat-ring current tag-${r.colour || 'grey'}${r.muted ? ' muted' : ''}"><line class="beat-track rp-lane" x1="${xAt(0)}" y1="${laneY(i)}" x2="${xAt(1)}" y2="${laneY(i)}"/>${steps}</g>`;
  }).join('');
  return `<figure class="sp-figure rp-figure" data-rp="${counts ? 'counts' : 'row'}"><svg class="sp-svg" data-rp-row viewBox="0 0 ${ROW.width} ${height}" role="img" aria-label="${escape(label)}">
    ${labels.map(termMarkup).join('')}${beats}${counts ? countMarkup(rings) : ''}${laneNames(rings)}${lanes}
    <line class="beat-playhead" data-rp-playhead visibility="hidden" x1="${ROW.left}" y1="${ROW.top - 6}" x2="${ROW.left}" y2="${bottom}"/></svg><figcaption>${escape(label)}</figcaption></figure>`;
}

export function timePicture({timing, rings}) {
  const height = heightOf(rings), bottom = height - ROW.bottom, {seconds} = timing.cycle;
  const at = time => xAt(time / TIME_WINDOW_SECONDS);
  const ticks = Array.from({length: TIME_WINDOW_SECONDS + 1}, (_, s) => `<line class="sp-tick" x1="${fixed(at(s))}" y1="${ROW.top - 6}" x2="${fixed(at(s))}" y2="${bottom}"/><text class="beat-mark-label" x="${fixed(at(s))}" y="${ROW.top - 13}">${s}</text>`).join('');
  const strokes = [];
  for (let start = 0; start < TIME_WINDOW_SECONDS; start += seconds) for (const e of timing.events) {
    const time = start + e.seconds;
    if (time < TIME_WINDOW_SECONDS) strokes.push(`<g class="tag-${rings[e.ring].ring.colour || 'grey'}"><line class="rp-stroke" x1="${fixed(at(time))}" y1="${laneY(e.ring) - 11}" x2="${fixed(at(time))}" y2="${laneY(e.ring) + 11}"/></g>`);
  }
  const round = Math.min(1, seconds / TIME_WINDOW_SECONDS) * SPAN;
  return `<figure class="sp-figure rp-figure" data-rp="time"><svg class="sp-svg" viewBox="0 0 ${ROW.width} ${height}" role="img" aria-label="${escape(`${strokes.length} strokes in ${TIME_WINDOW_SECONDS} seconds`)}">
    <rect class="rp-round" x="${ROW.left}" y="${ROW.top - 6}" width="${fixed(round)}" height="${bottom - ROW.top + 6}"/><text class="sp-term" x="${ROW.left}" y="12">one round</text>${ticks}${laneNames(rings)}${strokes.join('')}</svg>
    <figcaption>${TIME_WINDOW_SECONDS} seconds from left to right</figcaption></figure>`;
}

export function shapeMarkup(rings) {
  return rings.map((part, i) => {
    const {steps, cells, colour} = part.ring, radius = ringRadius(i, rings.length, RADIUS);
    const corners = cells.flatMap((cell, s) => (sounding(cell) ? [polar(radius, s / steps).map(fixed).join(',')] : []));
    return corners.length > 1 ? `<polygon class="rp-shape tag-${colour || 'grey'}" data-rp-shape="${i}" points="${corners.join(' ')}"/>` : '';
  }).join('');
}

export function hiddenPicture() {
  return `<figure class="sp-figure rp-figure" data-rp="hidden"><p class="rp-hidden quiet">By ear</p></figure>`;
}

export function paintRowFrame(svg, {steps, fraction, playing}) {
  const head = svg.querySelector('[data-rp-playhead]');
  head?.setAttribute('visibility', playing ? 'visible' : 'hidden');
  head?.setAttribute('transform', `translate(${fixed(fraction * SPAN)} 0)`);
  svg.querySelectorAll('.beat-step.now').forEach(node => node.classList.remove('now'));
  if (playing) steps.forEach((n, i) => svg.querySelector(`.beat-step[data-ring="${i}"][data-step="${stepAt(n, fraction)}"]`)?.classList.add('now'));
}
