// SPDX-License-Identifier: GPL-3.0-or-later

const kind = (id, label, glyph, names, tags = []) => Object.freeze({id, label, glyph, names, tags: Object.freeze(tags)});

export const SOUND_KINDS = Object.freeze([
  kind('kick', 'Kick', 'kick', /\b(kick|bass ?drum|bd|punch|thud|boom)\b/, [['pitch-envelope']]),
  kind('snare', 'Snare', 'snare', /\b(snare|rim ?shot)\b/, [['burst']]),
  kind('tom', 'Tom', 'tom', /\b(toms?|mallet|tabla|conga|bongo)\b/),
  kind('hat', 'Hi-hat', 'hat', /\b(hi[- ]?hats?|hats?|hh)\b/, [['noise', 'high-pass']]),
  kind('cymbal', 'Cymbal', 'cymbal', /\b(cymbal|crash|ride|splash|china|gong)\b/, [['metal']]),
  kind('clap', 'Clap', 'clap', /\b(claps?|handclap)\b/),
  kind('snap', 'Snap', 'snap', /\b(snaps?|finger)\b/),
  kind('drop', 'Drop', 'drop', /\b(drops?|drip|droplet|water)\b/),
  kind('shaker', 'Shaker', 'shaker', /\b(shaker|maraca|cabasa|rattle|brush|scatter|shell)\b/, [['noise', 'low-pass']]),
  kind('click', 'Click', 'click', /\b(click|tick|switch|clave|stick|metronome)\b/, [['click']]),
]);

export const FALLBACK_KIND = kind('percussion', 'Percussion', 'percussion', /$^/);
export const CLICK_KIND = SOUND_KINDS.find(item => item.id === 'click');

const words = text => String(text ?? '').toLowerCase().replace(/[-_]+/g, ' ');

export function soundKind({id = '', name = '', tags = []} = {}) {
  const text = `${words(name)} ${words(id).replace(/^graph /, '')}`;
  const byName = SOUND_KINDS.find(item => item.names.test(text));
  if (byName) return byName;
  const held = new Set((tags || []).map(tag => String(tag).toLowerCase()));
  return SOUND_KINDS.find(item => item.tags.some(set => set.every(tag => held.has(tag)))) || FALLBACK_KIND;
}

export function trackSoundKind(project, track) {
  const instrument = (project?.instruments || []).find(item => item.id === track?.instrument);
  const found = soundKind({name: `${track?.name || ''} ${instrument?.name || ''}`});
  return found === FALLBACK_KIND ? null : found;
}
