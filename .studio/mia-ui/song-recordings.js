// SPDX-License-Identifier: GPL-3.0-or-later
// The recordings of the live song: each Audio Clip's exact source file, decoded once per checksum in the page's audio
// budget, and one voice per sounding placement (song-model.js recordingPlacements). Nothing here writes or renders.
import {fetchDecoded, onPressure} from '/page-audio.js';

const keyOf = (project, clip) => `${project}|${clip.asset}|${clip.sha256}`;

export function createRecordings() {
  const opened = new Map();
  let inSong = new Set();

  function release(key) {
    opened.get(key)?.held?.release();
    opened.delete(key);
  }
  const stopReclaiming = onPressure(() => { for (const [key, entry] of opened) if (entry.held && !inSong.has(key)) release(key); });

  // Opens the first of `clips` whose recording was not tried yet; false when none is left.
  async function openNext(project, clips) {
    inSong = new Set(clips.map(clip => keyOf(project, clip)));
    const clip = clips.find(item => !opened.has(keyOf(project, item)));
    if (!clip) return false;
    const key = keyOf(project, clip), entry = {state: 'preparing'};
    opened.set(key, entry);
    try {
      const held = await fetchDecoded('/audio?' + new URLSearchParams({project, audio_asset: clip.asset}), {sha256: clip.sha256, label: 'This recording'});
      if (opened.get(key) === entry) Object.assign(entry, {state: 'ready', held});
      else held.release();
    } catch (error) {
      Object.assign(entry, {state: 'unavailable', reason: `its recording cannot be opened: ${error.message.replace(/\.$/, '')}`});
    }
    return true;
  }
  function stateOf(project, clips) {
    const entries = clips.map(clip => opened.get(keyOf(project, clip)));
    return entries.find(entry => entry?.state === 'unavailable') || {state: entries.every(entry => entry?.state === 'ready') ? 'ready' : 'preparing'};
  }
  return {
    openNext, stateOf,
    bufferOf: (project, clip) => opened.get(keyOf(project, clip)).held.buffer,
    keepOnly(project) { for (const key of [...opened.keys()]) if (!key.startsWith(`${project}|`)) release(key); },
    dispose() { stopReclaiming(); for (const key of [...opened.keys()]) release(key); },
  };
}

// Plays `placement` from `into` seconds after its start, at audio-clock time `when`, until `stop`. Entering or leaving
// inside the Clip ramps over `fade` seconds so it does not click; the Clip's own fades follow its authored envelope.
export function recordingVoice(ctx, destination, placement, buffer, {when, into, stop, fade}) {
  const late = Math.max(0, ctx.currentTime - when), at = when + late, from = into + late;
  const zero = at - from, length = placement.end - placement.at;
  const source = ctx.createBufferSource(), envelope = ctx.createGain(), gate = ctx.createGain();
  source.buffer = buffer;
  if (placement.repeats > 1) Object.assign(source, {loop: true, loopStart: placement.offset, loopEnd: placement.offset + placement.length});
  source.connect(envelope).connect(gate).connect(destination);

  const {amplitude, fadeIn, fadeOut} = placement, fadesOutFrom = length - fadeOut;
  const levelAt = t => amplitude * (t < fadeIn ? t / fadeIn : t > fadesOutFrom ? Math.max(0, length - t) / fadeOut : 1);
  envelope.gain.setValueAtTime(levelAt(from), at);
  if (from < fadeIn) envelope.gain.linearRampToValueAtTime(amplitude, zero + fadeIn);
  if (fadeOut) {
    if (from < fadesOutFrom) envelope.gain.setValueAtTime(amplitude, zero + fadesOutFrom);
    envelope.gain.linearRampToValueAtTime(0, zero + length);
  }
  if (from > 1e-6) {
    gate.gain.setValueAtTime(0, at);
    gate.gain.linearRampToValueAtTime(1, at + fade);
  }
  if (stop < zero + length - 1e-6 && stop - at > 2 * fade) {
    gate.gain.setValueAtTime(1, stop - fade);
    gate.gain.linearRampToValueAtTime(0, stop);
  }
  const disconnect = () => { source.disconnect(); envelope.disconnect(); gate.disconnect(); };
  source.onended = disconnect;
  source.start(at, placement.offset + from % placement.length);
  source.stop(Math.max(at, stop));
  return {when, disconnect,
    cut(moment, seconds) {
      const held = gate.gain.value;
      gate.gain.cancelScheduledValues(moment);
      gate.gain.setValueAtTime(held, moment);
      gate.gain.linearRampToValueAtTime(0, moment + seconds);
      source.stop(Math.min(stop, moment + seconds));
    }};
}
