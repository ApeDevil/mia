// SPDX-License-Identifier: GPL-3.0-or-later
import {countMarks, countOf, describeRing, isFree, placeOf, ringRadius, stepAt, stepGrid, stepOffset} from './beat-maker-model.js';
import {positionOf} from './musical-time.js';

export const RADIUS = Object.freeze({outer: 132, gap: 30, marks: 150, centre: 26});
export const CELL_TEXT = Object.freeze({hit: 'hit', accent: 'accented hit', hold: 'held', rest: 'rest'});
export const polar = (r, fraction) => [r * Math.sin(2 * Math.PI * fraction), -r * Math.cos(2 * Math.PI * fraction)];
export const fixed = value => Number(value.toFixed(2));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function countMarkup(cycle) {
  return countMarks(cycle).map(m => {
    const [x1, y1] = polar(RADIUS.marks - (m.bar ? 8 : 4), m.fraction), [x2, y2] = polar(RADIUS.marks, m.fraction), [tx, ty] = polar(RADIUS.marks + 9, m.fraction);
    return `<line class="beat-mark${m.bar ? ' bar' : ''}" x1="${fixed(x1)}" y1="${fixed(y1)}" x2="${fixed(x2)}" y2="${fixed(y2)}"/><text class="beat-mark-label" x="${fixed(tx)}" y="${fixed(ty)}">${escape(m.label)}</text>`;
  }).join('');
}

// How far a stroke sits from its step: "0.25 steps later", or '' on the step.
export function offsetText(current, step) {
  const offset = stepOffset(current, step);
  return offset ? `${fixed(Math.abs(offset)) || 0.01} steps ${offset < 0 ? 'earlier' : 'later'}` : '';
}

function stepLabel(part, i, s, grid, inspected) {
  const r = part.ring, slid = offsetText(r, s);
  return `Part ${i + 1} (${part.kind.label}), step ${s + 1} of ${r.steps}, ${positionOf(grid, s).text.toLowerCase()}${slid ? `, ${slid}` : ''}: ${CELL_TEXT[r.cells[s]]}${inspected ? ' (selected)' : ''}`;
}

function ringMarkup(part, i, {rings, cycle, focus, inspected, selectable, editable}) {
  const r = part.ring, current = focus?.ring === i, trial = part.trial;
  const radius = ringRadius(i, rings.length, RADIUS), size = Math.max(3.5, Math.min(9, Math.PI * radius / r.steps * 0.55));
  const holds = [], place = s => placeOf(r, s) / r.steps;
  r.cells.forEach((cell, s) => {
    if (cell !== 'hold' || place(s) < place(s - 1)) return;
    const [x1, y1] = polar(radius, place(s - 1)), [x2, y2] = polar(radius, place(s));
    holds.push(`<path class="beat-hold" d="M${fixed(x1)} ${fixed(y1)} A${radius} ${radius} 0 0 1 ${fixed(x2)} ${fixed(y2)}"/>`);
  });
  const grid = stepGrid(r.steps, cycle);
  const homes = r.cells.map((cell, s) => {
    if (!stepOffset(r, s)) return '';
    const [x1, y1] = polar(radius - 6, s / r.steps), [x2, y2] = polar(radius + 6, s / r.steps);
    return `<line class="beat-home" x1="${fixed(x1)}" y1="${fixed(y1)}" x2="${fixed(x2)}" y2="${fixed(y2)}"/>`;
  }).join('');
  const steps = r.cells.map((cell, s) => {
    const [x, y] = polar(radius, place(s)), count = countOf(r.steps, cycle, s), shown = inspected?.index === i && inspected.step === s;
    const label = stepLabel(part, i, s, grid, shown), focused = current && focus.step === s;
    return `<g class="beat-step${shown ? ' inspected' : ''}" data-cell="${cell}" data-ring="${i}" data-step="${s}" ${editable(i) ? `role="button" tabindex="${focused ? 0 : -1}" aria-pressed="${cell !== 'rest'}"` : 'role="img"'} aria-label="${escape(label)}">
          <title>${escape(label)}</title><circle class="beat-hit-area" cx="${fixed(x)}" cy="${fixed(y)}" r="${fixed(Math.max(size + 4, 11))}"/>
          <circle class="beat-dot${count.onCount && !stepOffset(r, s) ? ' on-count' : ''}" cx="${fixed(x)}" cy="${fixed(y)}" r="${fixed(cell === 'hold' ? size * 0.55 : size)}"/></g>`;
  }).join('');
  const [lx, ly] = polar(radius, -0.5 / r.steps);
  const chip = `<g class="beat-ring-chip" ${selectable ? 'data-beat="ring" ' : ''}data-ring="${i}" aria-hidden="true"><circle cx="${fixed(lx)}" cy="${fixed(ly)}" r="6.5"/><text x="${fixed(lx)}" y="${fixed(ly)}">${i + 1}</text></g>`;
  return `<g class="beat-ring tag-${r.colour || 'grey'}${r.muted ? ' muted' : ''}${current ? ' current' : ''}${trial ? ' trial' : ''}" data-ring-index="${i}" ${isFree(r) ? 'data-free' : ''} ${trial ? `data-trial="${escape(trial.id)}"` : ''} data-ring-colour="${escape(r.colour || '')}" data-sound-kind="${part.kind.id}" role="group" aria-label="${escape(`Part ${i + 1}${current ? ' (selected)' : ''}${trial ? `, trying ${trial.label}` : ''}, ${part.kind.label}: ${describeRing(r)}${r.muted ? ', muted' : ''}${r.soloed ? ', soloed' : ''}`)}">
        <circle class="beat-track" r="${radius}"/>${selectable ? `<circle class="beat-track-hit" data-beat="ring" data-ring="${i}" r="${radius}"><title>${escape(`Select Part ${i + 1}`)}</title></circle>` : ''}${chip}${homes}${holds.join('')}${steps}</g>`;
}

export function circleMarkup({cycle, rings, focus = null, inspected = null, centre = '', selectable = true, editable = () => true}) {
  const drawn = rings.map((part, i) => ringMarkup(part, i, {rings, cycle, focus, inspected, selectable, editable}));
  const selectedLast = drawn.map((markup, i) => [markup, i]).sort((a, b) => (a[1] === focus?.ring) - (b[1] === focus?.ring)).map(([markup]) => markup).join('');
  return `<svg class="beat-circle" data-beat-circle viewBox="-168 -168 336 336" role="group" aria-label="${escape(`Beat circle: ${cycle.bars} bar${cycle.bars === 1 ? '' : 's'} of ${cycle.signature}`)}">
      <g aria-hidden="true">${countMarkup(cycle)}</g>${selectedLast}${centre}
      <line class="beat-playhead" data-beat-playhead x1="0" y1="-30" x2="0" y2="${-RADIUS.marks}" aria-hidden="true"/>
      <text class="beat-count" data-beat-count aria-hidden="true" x="0" y="-4"></text></svg>`;
}

function countText({cycle, fraction, focusSteps}) {
  const count = Math.min(cycle.counts - 1, Math.floor(fraction * cycle.counts + 1e-9));
  const sub = focusSteps ? countOf(focusSteps, cycle, stepAt(focusSteps, fraction)) : null;
  const below = sub && !sub.onCount && sub.scheme === 'subdivision' ? sub.label : cycle.bars > 1 ? `bar ${Math.floor(count / cycle.countsPerBar) + 1}` : ' ';
  return `<tspan class="beat-count-main" x="0" dy="0">${escape(String((count % cycle.countsPerBar) + 1))}</tspan><tspan class="beat-count-sub" x="0" dy="22">${escape(below)}</tspan>`;
}

export function paintCircleFrame(svg, {cycle, steps, fraction, playing, focusSteps, lit = null}, painted = null) {
  svg.querySelector('[data-beat-playhead]')?.setAttribute('transform', `rotate(${fixed(360 * fraction)})`);
  const identity = svg.querySelector('[data-beat-identity]'), shown = playing ? 'hidden' : 'visible';
  if (identity && identity.getAttribute('visibility') !== shown) identity.setAttribute('visibility', shown);
  const now = steps.map((n, i) => playing ? lit?.[i] ?? stepAt(n, fraction) : -1), key = now.join(',');
  if (key === painted) return key;
  svg.querySelectorAll('.beat-step.now').forEach(node => node.classList.remove('now'));
  now.forEach((s, i) => { if (s >= 0) svg.querySelector(`.beat-step[data-ring="${i}"][data-step="${s}"]`)?.classList.add('now'); });
  const centre = svg.querySelector('[data-beat-count]');
  if (centre) centre.innerHTML = playing ? countText({cycle, fraction, focusSteps}) : '';
  return key;
}

export function circlePoint(svg, event) {
  const matrix = svg?.getScreenCTM();
  if (!matrix) return null;
  const point = svg.createSVGPoint();
  point.x = event.clientX; point.y = event.clientY;
  return point.matrixTransform(matrix.inverse());
}

export const fractionAtPoint = at => ((Math.atan2(at.x, -at.y) / (2 * Math.PI)) + 1) % 1;

export function stepAtPoint(at, {index, count, steps}) {
  const radius = ringRadius(index, count, RADIUS), distance = Math.hypot(at.x, at.y);
  if (Math.abs(distance - radius) > RADIUS.gap / 2) return -1;
  return Math.round(fractionAtPoint(at) * steps) % steps;
}
