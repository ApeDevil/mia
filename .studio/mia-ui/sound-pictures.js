// SPDX-License-Identifier: GPL-3.0-or-later
import {ROLES, SCALES, SPECTRUM_RANGE, TIMING, envelope, formatValue, pitchAt, positionOf, soundingSeconds, spectrum, waveform} from './sound-sketch-model.js';

export const PICTURES = Object.freeze(['air', 'wave', 'spectrum', 'envelope', 'ladder', 'roles']);
const TITLES = Object.freeze({air: 'Air', wave: 'Wave', spectrum: 'Spectrum', envelope: 'Shape', ladder: 'Pitch', roles: 'Roles'});
const W = 320, H = 140, PAD = 10;
const AIR = Object.freeze({windowSeconds: 0.5, rows: 3, perRow: 64, pull: 0.8, reach: 12});
const WAVE_SECONDS = 0.02;
const ENVELOPE_WINDOWS = Object.freeze([0.25, 0.5, 1, 2, 4.5]);
const ROLE_SECONDS = Object.freeze([0.02, 4.5]);
const OCTAVE_RUNGS = Object.freeze([55, 110, 220, 440, 880, 1760, 3520]);
const SPECTRUM_TICKS = Object.freeze([[100, '100 Hz'], [1000, '1 kHz'], [10000, '10 kHz']]);

const esc = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const n = value => Number(value.toFixed(2));
const logPosition = (value, [low, high]) => Math.log(value / low) / Math.log(high / low);
const figure = (kind, label, body, {width = W, height = H} = {}) =>
  `<figure class="sp-figure" data-sp="${kind}"><figcaption>${TITLES[kind]}</figcaption><svg class="sp-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">${body}</svg></figure>`;
const word = (labels, term, x, y, anchor = 'start') =>
  (labels.includes(term) ? `<text class="sp-term" data-sp-term="${term}" x="${n(x)}" y="${n(y)}" text-anchor="${anchor}">${term}</text>` : '');

export function hiddenPicture(kind) {
  return figure(kind, `${TITLES[kind]} picture hidden: use your ears`,
    `<rect class="sp-hidden" x="1" y="1" width="${W - 2}" height="${H - 2}" rx="6"/><text class="sp-hidden-text" x="${W / 2}" y="${H / 2 + 4}" text-anchor="middle">hidden</text>`);
}

function clickPositions(sketch, phase) {
  const spacing = W / (sketch.rate * AIR.windowSeconds), offset = ((phase % 1) + 1) % 1 * spacing;
  const positions = [];
  for (let x = offset - spacing; x < W + spacing; x += spacing) positions.push(x);
  return {positions, spacing};
}
export function airPicture(sketch, {phase = 0, labels = []} = {}) {
  const {positions, spacing} = clickPositions(sketch, phase), reach = Math.min(AIR.reach, spacing / 2.5);
  const rowHeight = 14, graphTop = 70, graphBase = H - 16;
  let dots = '';
  for (let row = 0; row < AIR.rows; row++) for (let i = 0; i < AIR.perRow; i++) {
    const rest = ((i + (row % 2) / 2) / AIR.perRow) * W;
    const nearest = positions.reduce((best, x) => (Math.abs(x - rest) < Math.abs(best - rest) ? x : best), positions[0]);
    const away = (rest - nearest) / reach;
    dots += `<circle class="sp-particle" cx="${n(rest - AIR.pull * reach * away * Math.exp(-away * away))}" cy="${14 + row * rowHeight}" r="1.6"/>`;
  }
  const ticks = positions.filter(x => x >= 0 && x <= W).map(x => `<path class="sp-pulse" d="M${n(x)} ${graphBase}V${graphTop}"/>`).join('');
  return figure('air', `Air particles and the pressure graph at ${formatValue('rate', sketch.rate)}: ${Math.round(sketch.rate * AIR.windowSeconds)} pulses in half a second`,
    `${dots}<path class="sp-axis" d="M0 ${graphBase}H${W}"/>${ticks}
    ${word(labels, 'vibration', 6, 62)}${word(labels, 'pressure', 6, graphTop + 10)}${word(labels, 'frequency', W - 6, graphTop + 10, 'end')}
    <text class="sp-scale" x="${W - 4}" y="${H - 4}" text-anchor="end">half a second</text>`);
}

export function wavePicture(sketch, {labels = [], seconds = WAVE_SECONDS} = {}) {
  const mid = H / 2, reachY = mid - PAD;
  const points = waveform(sketch, {seconds}).map(([t, v]) => `${n((t / seconds) * W)},${n(mid - v * reachY)}`).join(' ');
  return figure('wave', `Waveform over ${seconds * 1000} milliseconds at ${formatValue('pitch', sketch.pitch)}`,
    `<path class="sp-axis" d="M0 ${mid}H${W}"/><polyline class="sp-trace" points="${points}"/>
    ${word(labels, 'loudness', 6, 14)}${word(labels, 'pitch', W - 6, 14, 'end')}
    <text class="sp-scale" x="${W - 4}" y="${H - 4}" text-anchor="end">${seconds * 1000} ms</text>`);
}

export function spectrumPicture(sketch, {labels = []} = {}) {
  const base = H - 18, reachY = base - PAD, x = hz => logPosition(hz, SPECTRUM_RANGE) * W;
  const {partials, noise} = spectrum(sketch);
  const bars = partials.map(p => `<path class="sp-bar" data-sp-harmonic="${p.harmonic}" d="M${n(x(p.hz))} ${base}V${n(base - p.level * reachY)}"/>`).join('');
  const band = noise ? `<rect class="sp-noise" x="${n(x(noise.low))}" y="${n(base - noise.level * reachY * 0.5)}" width="${n(Math.max(2, x(noise.high) - x(noise.low)))}" height="${n(noise.level * reachY * 0.5)}"/>` : '';
  const ticks = SPECTRUM_TICKS.map(([hz, text]) => `<path class="sp-tick" d="M${n(x(hz))} ${base}v4"/><text class="sp-scale" x="${n(x(hz))}" y="${H - 3}" text-anchor="middle">${text}</text>`).join('');
  const first = partials[0];
  return figure('spectrum', `Spectrum: ${partials.length} harmonic${partials.length === 1 ? '' : 's'} from ${formatValue('pitch', sketch.pitch)}${noise ? ', with noise' : ''}`,
    `<path class="sp-axis" d="M0 ${base}H${W}"/>${band}${bars}${ticks}
    ${first ? word(labels, 'harmonics', x(first.hz) + 4, 14) : ''}${word(labels, 'brightness', W - 6, 14, 'end')}${noise ? word(labels, 'noise', x(noise.low) + 4, base - 4) : ''}`);
}

export function envelopePicture(sketch, {labels = []} = {}) {
  const total = soundingSeconds(sketch), window = ENVELOPE_WINDOWS.find(w => w >= total) || ENVELOPE_WINDOWS.at(-1);
  const base = H - 16, reachY = base - PAD - 8, x = t => (t / window) * W;
  const curve = envelope(sketch).map(([t, g]) => `${n(x(t))},${n(base - g * reachY)}`).join(' ');
  const drop = sketch.drop > 0 ? `<polyline class="sp-drop" points="${Array.from({length: 12}, (_, i) => { const t = (i / 11) * TIMING.dropSeconds * 2;
    return `${n(x(t))},${n(PAD + 18 - 18 * Math.log2(pitchAt(sketch, t) / sketch.pitch) / 2)}`; }).join(' ')}"/>` : '';
  const decayStart = sketch.attack + (sketch.hold ? TIMING.holdSeconds : 0);
  return figure('envelope', `Loudness over time: attack ${formatValue('attack', sketch.attack)}, length ${formatValue('length', sketch.length)}${sketch.hold ? ', held' : ''}`,
    `<path class="sp-axis" d="M0 ${base}H${W}"/><polygon class="sp-fill" points="0,${base} ${curve} ${n(x(total))},${base}"/><polyline class="sp-trace" points="${curve}"/>${drop}
    ${word(labels, 'attack', Math.max(4, x(sketch.attack) / 2 - 12), base - 6)}${word(labels, 'decay', x(decayStart + sketch.length / 3) + 6, base - reachY / 2)}
    ${word(labels, 'envelope', W - 6, 14, 'end')}${sketch.drop > 0 ? word(labels, 'pitch drop', 40, 14) : ''}
    <text class="sp-scale" x="${W - 4}" y="${H - 3}" text-anchor="end">${window} s</text>`);
}

export function ladderPicture(sketch, {labels = [], target = null} = {}) {
  const width = 140, height = 200, top = 12, bottom = height - 12;
  const y = hz => bottom - positionOf('pitch', hz) * (bottom - top);
  const rungs = OCTAVE_RUNGS.map(hz => `<path class="sp-rung" d="M40 ${n(y(hz))}H${width - 8}"/><text class="sp-scale" x="36" y="${n(y(hz) + 3)}" text-anchor="end">${hz}</text>`).join('');
  const goal = target ? `<path class="sp-target" data-sp-target d="M40 ${n(y(target.pitch))}H${width - 8}"/>` : '';
  return figure('ladder', `Pitch ladder in octaves: ${formatValue('pitch', sketch.pitch)}`,
    `${rungs}${goal}<circle class="sp-dot" data-sp-dot cx="${(40 + width - 8) / 2}" cy="${n(y(sketch.pitch))}" r="6"/>
    ${word(labels, 'octave', width - 8, n((y(220) + y(440)) / 2 + 3), 'end')}${word(labels, 'pitch', width - 8, top + 2, 'end')}`, {width, height});
}

export function roleMapPicture(sketch, {labels = [], target = null} = {}) {
  const height = 200, left = 34, right = W - 6, top = 8, bottom = height - 22;
  const x = seconds => left + logPosition(Math.min(ROLE_SECONDS[1], Math.max(ROLE_SECONDS[0], seconds)), ROLE_SECONDS) * (right - left);
  const y = hz => bottom - positionOf('pitch', Math.min(SCALES.pitch.max, Math.max(SCALES.pitch.min, hz))) * (bottom - top);
  const regions = Object.entries(ROLES).map(([id, role]) => {
    const x0 = x(role.seconds[0]), x1 = x(role.seconds[1]), y0 = y(role.pitch[1]), y1 = y(role.pitch[0]);
    return `<g class="sp-region${target === id ? ' wanted' : ''}" data-sp-region="${id}"><rect x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}" rx="5"/>
      <text x="${n(x0 + 5)}" y="${n(y0 + 12)}">${role.name}</text></g>`;
  }).join('');
  const cx = x(soundingSeconds(sketch)), cy = y(sketch.pitch);
  const fall = sketch.drop > 0 ? `<path class="sp-drop" data-sp-fall d="M${n(cx)} ${n(y(pitchAt(sketch, 0)))}V${n(cy)}"/>` : '';
  const fuzz = sketch.noise > 0 ? `<circle class="sp-fuzz" data-sp-fuzz cx="${n(cx)}" cy="${n(cy)}" r="${n(6 + sketch.noise * 10)}"/>` : '';
  return figure('roles', `Role map: a sound ${formatValue('length', soundingSeconds(sketch))} long at ${formatValue('pitch', sketch.pitch)}`,
    `${regions}${fall}${fuzz}<circle class="sp-dot" data-sp-dot cx="${n(cx)}" cy="${n(cy)}" r="6"/>
    <text class="sp-scale" x="${left}" y="${height - 6}">short</text><text class="sp-scale" x="${right}" y="${height - 6}" text-anchor="end">long</text>
    <text class="sp-scale" x="4" y="${bottom}">low</text><text class="sp-scale" x="4" y="${top + 8}">high</text>
    ${word(labels, 'register', 4, (top + bottom) / 2)}`, {height});
}

const DRAW = Object.freeze({air: airPicture, wave: wavePicture, spectrum: spectrumPicture, envelope: envelopePicture, ladder: ladderPicture, roles: roleMapPicture});
export const picture = (kind, sketch, options = {}) => (options.hidden ? hiddenPicture(kind) : DRAW[kind](sketch, options));
