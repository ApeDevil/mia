// SPDX-License-Identifier: GPL-3.0-or-later
const FLOOR_DB = -60;

export function levelFraction(peak) {
  if (!(peak > 0)) return 0;
  const db = 20 * Math.log10(Math.min(peak, 1));
  return Math.max(0, Math.min(1, 1 - db / FLOOR_DB));
}

export function monitorState({loaded = null, settings = {}, audible = () => true}, id) {
  if (!loaded) return {available: false, mute: false, solo: false, audible: true,
    reason: 'Monitor the stems of a render in the Mixer to mute or solo this Track'};
  if (!loaded.includes(id)) return {available: false, mute: false, solo: false, audible: false,
    reason: 'The loaded stems have no stem of this Track; render again or load its stem in the Mixer'};
  const values = settings[id] || {};
  return {available: true, mute: Boolean(values.mute), solo: Boolean(values.solo), audible: audible(id), reason: ''};
}

export function armState(targets, id, armed) {
  const tool = targets?.microphone?.value === id ? 'microphone' : targets?.keyboard?.value === `track:${id}` ? 'keyboard' : null;
  if (!tool) return {tool: null, armed: false, reason: 'Recording adds to Audio Tracks (Voice) and pitched Tracks (LYNXtone) only'};
  const name = tool === 'microphone' ? 'Voice' : 'LYNXtone';
  const on = armed?.tool === tool && armed.track === id;
  return {tool, armed: on, reason: on ? `Armed: ${name} adds its recording to this Track` : `Arm: open ${name} to record onto this Track`};
}
