// SPDX-License-Identifier: GPL-3.0-or-later
const FLOOR_DB = -60;

export function levelFraction(peak) {
  if (!(peak > 0)) return 0;
  const db = 20 * Math.log10(Math.min(peak, 1));
  return Math.max(0, Math.min(1, 1 - db / FLOOR_DB));
}

export function monitorState({loaded = null, settings = {}, audible = () => true, source = 'stems'}, id) {
  if (!loaded) return {available: false, mute: false, solo: false, audible: true, source: null,
    reason: 'Open a v2 song to mute or solo it live, or monitor the stems of a render in the Mixer'};
  if (!loaded.includes(id)) return {available: false, mute: false, solo: false, audible: false, source,
    reason: source === 'song' ? 'The live song does not play this Track; monitor the stems of a render in the Mixer to mute or solo it' : 'The loaded stems have no stem of this Track; render again or load its stem in the Mixer'};
  const values = settings[id] || {};
  return {available: true, mute: Boolean(values.mute), solo: Boolean(values.solo), audible: audible(id), source, reason: ''};
}

// Temporary live-song monitoring: Mute wins over Solo, several soloed Tracks play together, and a volume trim in dB
// between VOLUME.min and VOLUME.max. Nothing here is saved in the song.
export const VOLUME = Object.freeze({min: -36, max: 6, step: 0.5});
export const volumeOf = values => Math.max(VOLUME.min, Math.min(VOLUME.max, Number(values?.volume) || 0));

export function audibleOf(settings, id) {
  const values = settings[id] || {};
  if (values.mute) return false;
  return !Object.values(settings).some(entry => entry?.solo) || Boolean(values.solo);
}

export function monitorGain(settings, id) {
  return audibleOf(settings, id) ? 10 ** (volumeOf(settings[id]) / 20) : 0;
}

// Whether any Track is muted, soloed or trimmed: the mix differs from the song's own.
export const mixChanged = settings => Object.values(settings).some(values => values && (values.mute || values.solo || volumeOf(values) !== 0));

// Only `ids` heard: a Solo on each, every other setting kept.
export function isolate(settings, ids) {
  const out = {};
  for (const [id, values] of Object.entries(settings)) out[id] = {...values, solo: false};
  for (const id of ids) out[id] = {...(out[id] || {}), solo: true, mute: false};
  return out;
}

export function armState(targets, id, armed) {
  const tool = targets?.microphone?.value === id ? 'microphone' : targets?.keyboard?.value === `track:${id}` ? 'keyboard' : null;
  if (!tool) return {tool: null, armed: false, reason: 'Recording adds to Audio Tracks (Voice) and pitched Tracks (LYNXtone) only'};
  const name = tool === 'microphone' ? 'Voice' : 'LYNXtone';
  const on = armed?.tool === tool && armed.track === id;
  return {tool, armed: on, reason: on ? `Armed: ${name} adds its recording to this Track` : `Arm: open ${name} to record onto this Track`};
}
