// SPDX-License-Identifier: GPL-3.0-or-later
export const OCTAVE = 12;
export const SCALES = Object.freeze({major: Object.freeze([0, 2, 4, 5, 7, 9, 11]), minor: Object.freeze([0, 2, 3, 5, 7, 8, 10])});
export const SHAPE_PICTURES = Object.freeze(['ladder', 'waves']);
export const TOPS = Object.freeze([12, 19, 24, 26]);
export const DEFAULT_VELOCITY = 70;
const DISTANCES = Object.freeze(['the same note', 'a half step', 'a whole step', 'a minor third', 'a major third', 'a fourth', 'a tritone', 'a fifth', 'a minor sixth', 'a major sixth', 'a minor seventh', 'a major seventh', 'an octave']);
const QUALITIES = Object.freeze({'4+3': 'major', '3+4': 'minor', '3+3': 'diminished'});
const NEAR = Object.freeze({1: [1, 3, 5], 4: [1, 4, 6], 5: [2, 5, 7], 6: [1, 3, 6]});
const TURNS = Object.freeze(['Root lowest', 'Third lowest', 'Fifth lowest']);

const range = (low, high) => Array.from({length: high - low + 1}, (_, i) => low + i);
export const degreeTone = (degree, scale = 'major') => SCALES[scale][(degree - 1) % 7] + OCTAVE * Math.floor((degree - 1) / 7);
const halfSteps = n => `${n} half step${n === 1 ? '' : 's'}`;
export const distanceName = size => DISTANCES[size];
const control = (label, values, format = String) => Object.freeze({label, values: Object.freeze(values), format});

function triadTones({degree, count, third, turn, scale}) {
  const root = degreeTone(degree, scale), tones = [0, 2, 4].map(step => degreeTone(degree + step, scale));
  if (third) { tones[1] = root + third; tones[2] = root + 7; }
  return tones.slice(0, count).map((tone, i) => (i < turn ? tone + OCTAVE : tone)).sort((a, b) => a - b);
}
const triadGaps = shape => { const [root, third, fifth] = triadTones({...shape, count: 3, turn: 0}); return [third - root, fifth - third]; };
const chordTones = (degree, moves) => (moves === 'near' ? NEAR[degree] : [degree, degree + 2, degree + 4]).map(step => degreeTone(step));

const KINDS = Object.freeze({
  note: {
    defaults: {degree: 1, velocity: DEFAULT_VELOCITY},
    controls: {degree: control('Step', range(1, 8)), velocity: control('Loudness', [30, 50, 70, 90, 110], v => ({30: 'very soft', 50: 'soft', 70: 'medium', 90: 'loud', 110: 'very loud'})[v])},
    parts: ({degree}) => [[degreeTone(degree)]],
    words: ({degree}) => (degree === 1 ? 'Home' : degree === 8 ? 'Home, one octave higher' : `Step ${degree}`),
  },
  interval: {
    defaults: {from: 0, size: 7, way: 'together'},
    controls: {size: control('Distance', range(0, OCTAVE), halfSteps), from: control('Start', range(0, OCTAVE), n => (n ? `${n} above home` : 'home')), way: control('Play', ['apart', 'together'], v => ({apart: 'One by one', together: 'Together'})[v])},
    parts: ({from, size, way}) => (way === 'apart' ? [[from], [from + size]] : [[...new Set([from, from + size])]]),
    words: ({size}) => `${halfSteps(size)}: ${distanceName(size)}`,
  },
  triad: {
    defaults: {degree: 1, count: 3, third: null, turn: 0},
    controls: {count: control('Notes', [1, 2, 3]), third: control('Middle note', [3, 4], v => ({3: 'Lower', 4: 'Higher'})[v]), degree: control('Built on step', range(1, 7)), turn: control('Order', [0, 1, 2], v => TURNS[v])},
    parts: shape => [triadTones(shape)],
    words: shape => {
      if (shape.count < 3) return shape.count === 1 ? 'One note' : `Two notes, ${distanceName(triadGaps(shape)[0])} apart`;
      const gaps = triadGaps(shape);
      return `${gaps.join(' + ')} half steps: a ${QUALITIES[gaps.join('+')]} chord${shape.turn ? `, ${TURNS[shape.turn].toLowerCase()}` : ''}`;
    },
  },
  scale: {
    defaults: {home: 0, scale: 'major'},
    controls: {scale: control('Scale', ['major', 'minor'], v => ({major: 'Major', minor: 'Minor'})[v]), home: control('Home', range(0, 7), n => (n ? `${n} higher` : 'where it was'))},
    parts: ({home, scale}) => range(1, 8).map(degree => [home + degreeTone(degree, scale)]),
    words: ({home, scale}) => `The ${scale} scale${home ? `, home moved up ${halfSteps(home)}` : ''}`,
  },
  row: {
    defaults: {first: 1, second: 4, third: 5, ending: 1, moves: 'near'},
    controls: {ending: control('Last chord', [1, 4, 5, 6]), second: control('Second chord', [4, 5, 6]), moves: control('Notes move', ['far', 'near'], v => ({far: 'Far', near: 'Little'})[v])},
    parts: ({first, second, third, ending, moves}) => [first, second, third, ending].map(degree => chordTones(degree, moves)),
    words: ({first, second, third, ending}) => `${[first, second, third, ending].join(' ')}: ${ending === 1 ? 'back home' : 'still away from home'}`,
  },
});

const kindOf = shape => KINDS[shape.kind];
export const controlOf = (shape, key) => kindOf(shape).controls[key];
export function shapeOf(value) {
  const kind = KINDS[value?.kind];
  if (!kind) throw new TypeError(`a pitch shape is one of ${Object.keys(KINDS).join(', ')}`);
  const shape = {top: OCTAVE, scale: 'major', names: false, ...kind.defaults, ...value};
  for (const key of Object.keys(value)) if (!['kind', 'top', 'names', 'scale'].includes(key) && !(key in kind.defaults)) throw new TypeError(`a ${value.kind} has no "${key}"`);
  for (const [key, {values}] of Object.entries(kind.controls)) if (shape[key] !== null && !values.includes(shape[key])) throw new RangeError(`${key} is one of ${values.join(', ')}`);
  if (!SCALES[shape.scale]) throw new RangeError(`scale is one of ${Object.keys(SCALES).join(', ')}`);
  if (!TOPS.includes(shape.top) || Math.max(...partsOf(shape).flat()) > shape.top) throw new RangeError(`the ladder is too short for this ${value.kind}: top is one of ${TOPS.join(', ')}`);
  return Object.freeze(shape);
}
export const partsOf = shape => kindOf(shape).parts(shape);
export const describe = shape => kindOf(shape).words(shape);
export function changeShape(shape, key, value) {
  return shape[key] === value || !controlOf(shape, key)?.values.includes(value) ? shape : shapeOf({...shape, [key]: value});
}
export const shapeReached = (goal, shape) => Object.entries(goal).every(([key, value]) => shape[key] === value);

const BEATS = Object.freeze({note: 1.5, interval: 1.5, triad: 2.5, scale: 0.6, row: 2});
export const soundingOf = shape => partsOf(shape).map((tones, i) => ({tones, at: i * BEATS[shape.kind], beats: BEATS[shape.kind], velocity: shape.velocity ?? DEFAULT_VELOCITY}));
export const frequencyRatio = tone => 2 ** (tone / OCTAVE);
