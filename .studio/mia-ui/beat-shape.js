// SPDX-License-Identifier: GPL-3.0-or-later
export const SHAPE_CONTROLS = Object.freeze({
  length: Object.freeze({label: 'Length', neutral: 100, min: -24, max: 24, hint: 'Shorter or longer, at the same pitch',
    toSlider: percent => Math.round(12 * Math.log2(percent / 100)), fromSlider: at => Math.round(100 * 2 ** (at / 12)),
    text: percent => `${Number((percent / 100).toFixed(2))}×`}),
  pitch: Object.freeze({label: 'Pitch', neutral: 0, min: -12, max: 12, hint: 'Lower or higher, at the same length; 12 is one octave',
    text: semitones => semitones > 0 ? `+${semitones}` : String(semitones).replace('-', '−')}),
  attack: Object.freeze({label: 'Soft start', neutral: 0, min: 0, max: 200, step: 5, hint: 'How long the sound takes to reach its full level',
    text: ms => `${ms} ms`}),
  fade: Object.freeze({label: 'Fade out', neutral: 0, min: 0, max: 100, step: 5, hint: 'How much of the end fades away',
    text: percent => `${percent}%`}),
});
const FIELDS = Object.keys(SHAPE_CONTROLS);
export const NEUTRAL_SHAPE = Object.freeze(Object.fromEntries(FIELDS.map(field => [field, SHAPE_CONTROLS[field].neutral])));

export const sliderOf = (field, value) => SHAPE_CONTROLS[field].toSlider?.(value) ?? value;
export const isNeutral = shape => !shape || FIELDS.every(field => shape[field] === NEUTRAL_SHAPE[field]);

export function withControl(shape, field, slider) {
  const control = SHAPE_CONTROLS[field], at = Math.max(control.min, Math.min(control.max, Math.round(Number(slider) || 0)));
  const next = {...NEUTRAL_SHAPE, ...shape, [field]: control.fromSlider?.(at) ?? at};
  return isNeutral(next) ? null : next;
}

export const shapeText = shape => isNeutral(shape) ? 'Original'
  : FIELDS.filter(field => shape[field] !== NEUTRAL_SHAPE[field]).map(field => `${SHAPE_CONTROLS[field].label} ${SHAPE_CONTROLS[field].text(shape[field])}`).join(' · ');

export const SHAPE_CODE = 'l\\d{2,3}p-?\\d{1,2}a\\d{1,3}f\\d{1,3}';
const CODE = /^l(\d{2,3})p(-?\d{1,2})a(\d{1,3})f(\d{1,3})$/;
export const shapeCode = shape => isNeutral(shape) ? '' : `l${shape.length}p${shape.pitch}a${shape.attack}f${shape.fade}`;
export function readShapeCode(code) {
  const found = CODE.exec(code || '');
  if (!found) return null;
  const [length, pitch, attack, fade] = found.slice(1).map(Number);
  if (length < 25 || length > 400 || Math.abs(pitch) > 12 || attack > 200 || fade > 100) return null;
  const shape = {length, pitch, attack, fade};
  return isNeutral(shape) ? null : shape;
}

// A sound in a shape, as one name: two Parts share a kit key or a decoded buffer only when both are the same.
export const shapedSound = (sound, shape) => sound && !isNeutral(shape) ? `${sound}~${shapeCode(shape)}` : sound;
export function readShapedSound(name) {
  const at = name.lastIndexOf('~'), shape = at < 0 ? null : readShapeCode(name.slice(at + 1));
  return shape ? {sound: name.slice(0, at), shape} : {sound: name, shape: null};
}

const INAUDIBLE = 10 ** (-72 / 20), COLUMNS = 160;
export const WAVE = Object.freeze({width: 320, height: 68, foot: 12});

// The sound's outline: the lowest and highest sample of each of up to COLUMNS equal spans, up to where it falls silent.
export function outlineOf(samples, rate) {
  let peak = 0, end = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  for (let i = samples.length - 1; i >= 0 && !end; i--) if (Math.abs(samples[i]) > peak * INAUDIBLE) end = i + 1;
  const columns = Math.min(COLUMNS, end), spans = [];
  for (let c = 0; c < columns; c++) {
    let low = Infinity, high = -Infinity;
    for (let i = Math.floor(c * end / columns); i < Math.floor((c + 1) * end / columns); i++) { low = Math.min(low, samples[i]); high = Math.max(high, samples[i]); }
    spans.push([low, high]);
  }
  return {seconds: end / rate, peak, spans};
}

const seconds = value => `${value.toFixed(2)} s`;
// The shaped sound over the outline of the original, on one time axis. strokeSeconds: where the Part's longest stroke
// ends in the loop; the sound after it is drawn dimmed, because the loop does not play it.
export function wavePicture({original, shaped = null, strokeSeconds = null}) {
  const {width, height, foot} = WAVE, now = shaped || original, middle = (height - foot) / 2;
  const span = Math.max(original.seconds, now.seconds, 1e-3), peak = Math.max(original.peak, now.peak, 1e-6);
  const x = at => Number((at / span * width).toFixed(1)), y = level => Number((middle - level / peak * (middle - 2)).toFixed(1));
  const path = outline => {
    const at = i => x(i / Math.max(1, outline.spans.length - 1) * outline.seconds);
    return outline.spans.length ? `M${outline.spans.map(([, high], i) => `${at(i)} ${y(high)}`).join('L')}L${outline.spans.map(([low], i) => `${at(i)} ${y(low)}`).reverse().join('L')}Z` : '';
  };
  const cut = strokeSeconds !== null && strokeSeconds < now.seconds - 5e-3 ? x(strokeSeconds) : null;
  const label = `Wave of the sound, ${seconds(now.seconds)} long${shaped ? `; the original is ${seconds(original.seconds)}` : ''}${cut === null ? '' : `; its stroke in the loop ends after ${seconds(strokeSeconds)}`}`;
  return `<svg class="beat-wave" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}" data-seconds="${now.seconds.toFixed(3)}">
    <path class="beat-wave-axis" d="M0 ${middle}H${width}"/>
    ${shaped ? `<path class="beat-wave-original" d="${path(original)}"/>` : ''}<path class="beat-wave-now" d="${path(now)}"/>
    ${cut === null ? '' : `<rect class="beat-wave-unheard" x="${cut}" y="0" width="${Number((width - cut).toFixed(1))}" height="${height - foot}"/><path class="beat-wave-cut" data-beat-wave-cut d="M${cut} 0V${height - foot}"/><text class="beat-wave-scale" x="${Math.min(cut, width - 130)}" y="${height - 2}">stroke ends ${seconds(strokeSeconds)}</text>`}
    <text class="beat-wave-scale" x="${width}" y="${height - 2}" text-anchor="end">${seconds(now.seconds)}</text></svg>`;
}
