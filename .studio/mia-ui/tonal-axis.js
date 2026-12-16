// SPDX-License-Identifier: GPL-3.0-or-later
export const OCTAVE = 12;

const INTERVALS = [
  ['P1', 'unison'], ['m2', 'minor second'], ['M2', 'major second'], ['m3', 'minor third'], ['M3', 'major third'],
  ['P4', 'perfect fourth'], ['TT', 'tritone'], ['P5', 'perfect fifth'], ['m6', 'minor sixth'], ['M6', 'major sixth'],
  ['m7', 'minor seventh'], ['M7', 'major seventh'], ['P8', 'octave']];
const STEP_KINDS = {1: 'half', 2: 'whole'};
const STATES = ['demo', 'expect', 'match', 'miss', 'played'];
const pitchClass = key => ((key % OCTAVE) + OCTAVE) % OCTAVE;
const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const sharpName = key => `${SHARP_NAMES[pitchClass(key)]}${Math.floor(key / OCTAVE) - 1}`;
const withoutOctave = name => name.replace(/-?\d+$/, '');
const halfSteps = n => `${n} half step${n === 1 ? '' : 's'}`;

export function placeOnAxis(key, tonic) {
  const distance = key - tonic;
  let octaves = Math.floor(distance / OCTAVE), offset = distance - OCTAVE * octaves;
  if (offset === 0 && octaves > 0) { offset = OCTAVE; octaves -= 1; }
  return {offset, octaves};
}

export function intervalName(semitones) {
  const size = Math.abs(semitones), octaves = Math.floor(size / OCTAVE), within = size % OCTAVE;
  if (size <= OCTAVE) { const [short, long] = INTERVALS[size]; return {semitones: size, short, long}; }
  const [short, long] = INTERVALS[within];
  const above = octaves === 1 ? 'an octave' : `${octaves} octaves`;
  const number = Number(short.slice(1));
  const compound = Number.isNaN(number) ? `${short}+${octaves === 1 ? '' : octaves}8ve` : `${short[0]}${number + 7 * octaves}`;
  return within ? {semitones: size, short: compound, long: `${long} plus ${above}`}
    : {semitones: size, short: `P${octaves * 7 + 1}`, long: `${octaves} octaves`};
}

export function scaleDegree(offset, steps) {
  if (offset === OCTAVE) return {degree: steps.length + 1, inScale: true};
  const index = steps.indexOf(offset);
  if (index >= 0) return {degree: index + 1, inScale: true};
  const above = offset + 1 === OCTAVE ? 0 : steps.findIndex(step => step === offset + 1);
  if (above >= 0) return {degree: above + 1, altered: -1, inScale: false};
  const below = steps.findIndex(step => step === offset - 1);
  return below >= 0 ? {degree: below + 1, altered: 1, inScale: false} : {degree: null, inScale: false};
}

export const degreeLabel = ({degree, altered}) => (degree == null ? '' : `${altered < 0 ? '♭' : altered > 0 ? '♯' : ''}${degree}`);

export function scalePositions(steps, tonic, name = sharpName) {
  const scaleOffsets = new Set([...steps, OCTAVE]);
  return Array.from({length: OCTAVE + 1}, (_, offset) => {
    const key = tonic + offset, inScale = scaleOffsets.has(offset);
    const endpoint = offset === 0 || offset === OCTAVE;
    return {offset, key, inScale, endpoint, degree: inScale ? scaleDegree(offset, steps).degree : null,
      name: inScale ? (endpoint ? name(key) : withoutOctave(name(key))) : ''};
  });
}

export function scaleGaps(steps) {
  const offsets = [...steps, OCTAVE];
  return offsets.slice(1).map((to, i) => {
    const from = offsets[i], size = to - from;
    return {from, to, size, kind: STEP_KINDS[size] || 'wider', label: size === 1 ? 'H' : size === 2 ? 'W' : `${size}`};
  });
}

export function intervalsBetween(keys) {
  const sorted = [...new Set(keys)].sort((a, b) => a - b);
  return sorted.slice(1).map((high, i) => ({low: sorted[i], high, ...intervalName(high - sorted[i])}));
}

function axisNotes(states, tonic, steps, name) {
  const notes = new Map();
  for (const state of STATES) for (const key of states[state] || []) {
    if (!Number.isInteger(key)) continue;
    const note = notes.get(key) || {key, ...placeOnAxis(key, tonic), name: name(key), states: []};
    if (!note.states.includes(state)) note.states.push(state);
    notes.set(key, note);
  }
  return [...notes.values()].sort((a, b) => a.key - b.key).map(note => ({...note, ...scaleDegree(note.offset, steps)}));
}

function focusOf(states, cues) {
  const pick = (source, keys) => ({source, keys: [...new Set(keys)].sort((a, b) => a - b)});
  if (states.demo?.length) return pick('demo', states.demo);
  const played = [...(states.match || []), ...(states.miss || []), ...(states.played || [])];
  if (played.length) return cues ? pick('played', played) : {source: 'played', keys: [], hidden: new Set(played).size > 1};
  if (states.expect?.length) return pick('expect', states.expect);
  return {source: null, keys: []};
}

export function tonalAxis({steps, tonic, scaleName = '', name = sharpName, states = {}, cues = true}) {
  const notes = axisNotes(states, tonic, steps, name);
  const focus = focusOf(states, cues);
  const placed = focus.keys.map(key => ({key, ...placeOnAxis(key, tonic)}));
  const onAxis = placed.every(p => p.octaves === 0);
  const intervals = intervalsBetween(focus.keys).map(interval => ({...interval,
    span: onAxis ? [placeOnAxis(interval.low, tonic).offset, placeOnAxis(interval.high, tonic).offset] : null}));
  const degrees = placed.map(p => ({key: p.key, ...scaleDegree(p.offset, steps)}));
  return {tonic, top: tonic + OCTAVE, scaleName, steps: [...steps], positions: scalePositions(steps, tonic, name), gaps: scaleGaps(steps), notes,
    focus: {...focus, names: focus.keys.map(name), degrees, intervals, onAxis}};
}

const percent = offset => `${((offset / OCTAVE) * 100).toFixed(4)}%`;
const text = value => String(value).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const STATE_WORDS = {demo: 'sounding in the demonstration', expect: 'play this now', match: 'you played it', miss: 'another note you played', played: 'you are holding it'};
const MARKS = `<svg class="ta-marks" viewBox="-12 -12 24 24" aria-hidden="true"><circle class="ac-mark-expect" r="10"/><circle class="ac-mark-demo" r="5.5"/>
  <circle class="ta-mark-held" r="5"/><path class="ac-mark-match" d="M-4 0l3 3 6-6"/><path class="ac-mark-miss" d="M-4 -4l8 8m0-8-8 8"/></svg>`;

function noteText(note) {
  const degree = degreeLabel(note);
  const where = note.octaves ? `, ${Math.abs(note.octaves)} octave${Math.abs(note.octaves) === 1 ? '' : 's'} ${note.octaves < 0 ? 'below' : 'above'} this line` : '';
  const scale = note.inScale ? '' : ', not in the scale';
  return `${note.name}${degree ? `, degree ${degree}` : ''}${scale}${where}: ${note.states.map(s => STATE_WORDS[s]).join(', ')}`;
}

export function focusText(axis, chord = '') {
  const {focus} = axis;
  if (focus.hidden) return 'Intervals stay hidden until you have found it.';
  if (focus.keys.length < 2) return '';
  const degrees = focus.degrees.map(degreeLabel).filter(Boolean).join(' ');
  const steps = focus.intervals.map(i => `${withoutOctave(axis.notes.find(n => n.key === i.low)?.name || '')}–${withoutOctave(axis.notes.find(n => n.key === i.high)?.name || '')} ${i.long} (${halfSteps(i.semitones)})`).join(', ');
  return `${focus.names.join(' ')}${chord ? ` · ${chord}` : ''}${degrees ? ` · degrees ${degrees}` : ''} · ${steps}`;
}

export function tonalAxisView(axis, {chord = '', label = 'Tonal axis', legend: withLegend = true} = {}) {
  const positions = axis.positions.map(p => `<span class="ta-position ${p.inScale ? 'scale' : 'chromatic'}${p.endpoint ? ' endpoint' : ''}" style="left:${percent(p.offset)}" data-ta-offset="${p.offset}">
      <span class="ta-tick"></span>${p.inScale ? `<span class="ta-degree">${p.degree}</span><span class="ta-name">${text(p.name)}</span>` : ''}</span>`).join('');
  const gaps = axis.gaps.map(g => `<span class="ta-gap ${g.kind}" style="left:${percent(g.from)};width:${percent(g.size)}" data-ta-gap="${g.from}-${g.to}"
      title="${text(g.kind === 'half' ? 'Half step: the smallest step between two notes' : g.kind === 'whole' ? 'Whole step: two half steps' : halfSteps(g.size))}">${text(g.label)}</span>`).join('');
  const notes = axis.notes.map(n => `<span class="ta-note ${n.states.map(s => `ta-${s}`).join(' ')}${n.inScale ? '' : ' outside'}" style="left:${percent(n.offset)}"
      data-ta-note="${n.key}" data-ta-states="${n.states.join(' ')}" title="${text(noteText(n))}">${MARKS}${n.octaves || !n.inScale
        ? `<span class="ta-note-label">${n.octaves < 0 ? '↓' : n.octaves > 0 ? '↑' : ''}${text(n.octaves ? n.name : withoutOctave(n.name))}</span>` : ''}</span>`).join('');
  const brackets = axis.focus.intervals.filter(i => i.span).map(i => `<span class="ta-interval" style="left:${percent(i.span[0])};width:${percent(i.span[1] - i.span[0])}"
      data-ta-interval="${i.short}" title="${text(`${i.long}, ${halfSteps(i.semitones)}`)}"><span>${text(i.short)}</span></span>`).join('');
  const caption = focusText(axis, chord);
  const summary = axis.notes.map(noteText).join('; ');
  const kinds = new Set(axis.gaps.map(g => g.kind));
  const legend = [kinds.has('whole') ? '<span><strong>W</strong> whole step: two half steps</span>' : '',
    kinds.has('half') ? '<span><strong>H</strong> half step: the smallest step between two notes</span>' : '',
    kinds.has('wider') ? '<span>A number: a wider gap, in half steps</span>' : ''].filter(Boolean).join('');
  return `<figure class="ta" role="group" aria-label="${text(`${label}: ${axis.scaleName} from ${axis.positions[0].name} to ${axis.positions.at(-1).name}, spaced by half steps`)}">
    <div class="ta-track">
      <div class="ta-intervals" data-ta-intervals>${brackets}</div>
      <div class="ta-line" aria-hidden="true">${positions}${notes}</div>
      <div class="ta-gaps" aria-hidden="true">${gaps}</div>
    </div>
    ${withLegend ? `<p class="ta-legend"><span>Spaced by pitch: each tick is one half step.</span>${legend}</p>` : ''}
    <figcaption class="ta-caption"><span data-ta-caption>${text(caption)}</span><span class="sr-only" data-ta-summary>${text(summary || 'No notes sounding.')}</span></figcaption>
  </figure>`;
}
