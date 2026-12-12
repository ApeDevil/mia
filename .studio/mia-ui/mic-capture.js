// SPDX-License-Identifier: GPL-3.0-or-later
// Browser microphone capture and light, on-device take operations.
//
// This module knows nothing about the Mia interface or project storage. It opens one microphone input, records a
// bounded mono take in the page's one AudioContext (page-audio.js), reports levels while recording and always releases
// the device and its own nodes. The light operations (selection, gain, fades, playback-rate preview, WAV encoding) run
// synchronously in the page. Pitch-preserving pitch shift and time stretch stay with the existing Core recipes, which
// run only when requested.

import {pageContext} from '/page-audio.js';

export const TAKE_LIMIT_SECONDS = 30;
// A take sample at or above this magnitude is counted as clipped; a take whose peak stays below SILENCE is silent.
export const CLIP_LEVEL = 0.999;
export const SILENCE = 0.001;

export function microphoneSupport() {
  if (!globalThis.isSecureContext) return {ok: false, reason: 'Microphone recording needs the local Mia address (a secure context).'};
  if (!navigator.mediaDevices?.getUserMedia) return {ok: false, reason: 'This browser does not provide microphone capture.'};
  if (!globalThis.AudioWorkletNode) return {ok: false, reason: 'This browser does not provide AudioWorklet capture.'};
  return {ok: true, reason: ''};
}

// Device labels are empty until the browser has granted microphone access once.
export async function listInputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(device => device.kind === 'audioinput')
    .map((device, index) => ({id: device.deviceId, label: device.label || (device.deviceId === 'default' ? 'Default microphone' : `Microphone ${index + 1}`)}));
}

export function captureMessage(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Microphone access was denied. Allow the microphone for this Mia address in the browser, then start again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No usable microphone was found. Connect one or choose another input, then start again.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'The microphone could not be opened. Another application may be using it.';
  return error?.message || 'The microphone could not be opened.';
}

const prepared = new WeakSet();     // AudioContexts that already loaded the capture processor

// Opens the chosen input and records until stop(), cancel(), the take limit or a device failure.
// onLevel({peak, clipped, seconds}) runs for each captured batch. onEnd({reason, take?, error?}) runs once when the
// capture ends on its own: reason 'limit' (with the take) or 'failed' (the partial take is discarded).
// context (#67): record in an AudioContext the caller owns (the one the song plays in), so every captured frame has a
// position on the song's clock. The caller's context is never closed here, and the input is still never connected to
// its destination. The take then carries `firstFrame` (the context frame of its first sample), `missing` (frames
// without input, kept as silence) and `drift` (the largest difference, in frames, between the counted input and the
// context clock: a stalled input would make later audio early by that much).
export async function startCapture({deviceId = '', limitSeconds = TAKE_LIMIT_SECONDS, onLevel = () => {}, onEnd = () => {}, context: shared = null} = {}) {
  const support = microphoneSupport();
  if (!support.ok) throw new Error(support.reason);
  const constraints = {channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false};
  if (deviceId) constraints.deviceId = {exact: deviceId};
  const stream = await navigator.mediaDevices.getUserMedia({audio: constraints, video: false});
  let context = null, node = null, source = null, state = 'recording';
  const chunks = [];
  let frames = 0, peak = 0, clipped = 0, firstFrame = null, drift = 0, missing = 0, started = null;
  const ready = new Promise(resolve => { started = resolve; });
  const track = stream.getAudioTracks()[0];
  const release = () => {
    for (const item of stream.getTracks()) item.stop();
    if (node) { node.port.onmessage = null; try { node.disconnect(); } catch {} }
    if (source) { try { source.disconnect(); } catch {} }
  };
  try {
    context = shared || pageContext();        // the page's one clock (#88); never closed here
    if (!prepared.has(context)) { await context.audioWorklet.addModule('/mic-worklet.js'); prepared.add(context); }
    source = context.createMediaStreamSource(stream);
    // No outputs: nothing is connected to the destination, so the microphone is never monitored.
    node = new AudioWorkletNode(context, 'mia-take-capture', {numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit'});
    source.connect(node);
    if (context.state === 'suspended') await context.resume();
  } catch (error) {
    release();
    throw error;
  }
  const rate = context.sampleRate;
  const limit = Math.max(1, Math.round(limitSeconds * rate));
  let flushed = null;
  const finish = () => {
    const samples = new Float32Array(frames);
    let offset = 0;
    for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
    const take = describeTake({sampleRate: rate, samples, device: track?.label || ''});
    take.firstFrame = firstFrame;
    take.drift = drift;              // largest difference in frames between the counted input and the context clock
    take.missing = missing;          // frames without input, kept as silence in place
    return take;
  };
  const end = (reason, error) => {
    if (state !== 'recording') return;
    state = reason;
    release();
    onEnd(reason === 'limit' ? {reason, take: finish()} : {reason, error});
  };
  node.port.onmessage = ({data}) => {
    if (state !== 'recording') return;
    const room = limit - frames;
    const samples = data.samples.length > room ? data.samples.subarray(0, room) : data.samples;
    if (samples.length && data.frame >= 0 && firstFrame === null) { firstFrame = data.frame; started(data.frame); }
    if (data.missing) missing += data.missing;
    if (data.drift > drift) drift = data.drift;
    if (samples.length) {
      chunks.push(samples);
      frames += samples.length;
      for (const value of samples) if (value >= CLIP_LEVEL || value <= -CLIP_LEVEL) clipped++;
      peak = Math.max(peak, data.peak);
      onLevel({peak: data.peak, clipped, seconds: frames / rate});
    }
    if (data.final && flushed) flushed();
    if (frames >= limit) end('limit');
  };
  track?.addEventListener('ended', () => end('failed', new Error('The microphone stopped delivering audio. The take was discarded.')));
  // What the browser reports about the input path (seconds), when it reports it: an estimate, not a measurement.
  const settings = track?.getSettings?.() || {};
  return {
    sampleRate: rate,
    device: track?.label || '',
    context,
    inputLatency: Number.isFinite(settings.latency) ? settings.latency : null,
    // Resolves with the context frame of the first captured sample once audio arrives.
    ready,
    get state() { return state; },
    seconds: () => frames / rate,
    // Stops recording, waits for the processor's last batch, releases the device and returns the take.
    async stop() {
      if (state !== 'recording') throw new Error('The take is no longer recording.');
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 250);
        flushed = () => { clearTimeout(timeout); resolve(); };
        node.port.postMessage('flush');
      });
      if (state !== 'recording') throw new Error('The take ended before it could be stopped.');
      state = 'stopped';
      release();
      return finish();
    },
    // Discards everything captured so far and releases the device.
    cancel() {
      if (state !== 'recording') return;
      state = 'cancelled';
      release();
      chunks.length = 0;
    },
  };
}

export function describeTake({sampleRate, samples, device = ''}) {
  let peak = 0, clipped = 0, energy = 0;
  for (const value of samples) {
    const size = Math.abs(value);
    if (size > peak) peak = size;
    if (size >= CLIP_LEVEL) clipped++;
    energy += value * value;
  }
  return {sampleRate, samples, frames: samples.length, device, peak, clipped,
    rms: samples.length ? Math.sqrt(energy / samples.length) : 0, silent: peak < SILENCE};
}

// Light variation of a selection, computed in the page. playbackRate changes pitch and length together, like a
// sampler's transposition; it is a preview and is not a pitch-preserving recipe.
export function lightVariation(take, {start = 0, end = take.frames, gainDb = 0, fadeIn = 0, fadeOut = 0, playbackRate = 1} = {}) {
  start = Math.max(0, Math.min(take.frames, Math.round(start)));
  end = Math.max(start, Math.min(take.frames, Math.round(end)));
  if (end - start < 1) throw new Error('Select at least one frame of the take.');
  if (!(playbackRate >= 0.25 && playbackRate <= 4)) throw new Error('Playback rate must be between 0.25 and 4.');
  if (!(Math.abs(gainDb) <= 24)) throw new Error('Gain must stay within ±24 dB.');
  const region = take.samples.subarray(start, end);
  const length = Math.max(1, Math.floor(region.length / playbackRate));
  const out = new Float32Array(length);
  const scale = 10 ** (gainDb / 20);
  for (let i = 0; i < length; i++) {
    const position = i * playbackRate, index = Math.floor(position), fraction = position - index;
    const next = index + 1 < region.length ? region[index + 1] : region[index];
    out[i] = (region[index] + (next - region[index]) * fraction) * scale;
  }
  const fadeInFrames = Math.min(length, Math.max(0, Math.round(fadeIn * take.sampleRate)));
  const fadeOutFrames = Math.min(length, Math.max(0, Math.round(fadeOut * take.sampleRate)));
  for (let i = 0; i < fadeInFrames; i++) out[i] *= i / fadeInFrames;
  for (let i = 0; i < fadeOutFrames; i++) out[length - 1 - i] *= i / fadeOutFrames;
  return describeTake({sampleRate: take.sampleRate, samples: out, device: take.device});
}

// Min/max per bucket for drawing the take's waveform.
export function waveformBuckets(take, buckets = 300) {
  const count = Math.max(1, Math.min(buckets, take.frames || 1));
  const result = [];
  for (let b = 0; b < count; b++) {
    const first = Math.floor(b * take.frames / count), last = Math.max(first + 1, Math.floor((b + 1) * take.frames / count));
    let min = 0, max = 0;
    for (let i = first; i < last && i < take.frames; i++) { const v = take.samples[i]; if (v < min) min = v; if (v > max) max = v; }
    result.push([min, max]);
  }
  return result;
}

// Mono PCM 24-bit WAV, the same working encoding Mia's import keeps. Values are clamped to full scale.
export function encodeWav(take) {
  const frames = take.frames, bytes = 3, data = frames * bytes;
  const buffer = new ArrayBuffer(44 + data), view = new DataView(buffer);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + data, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, take.sampleRate, true); view.setUint32(28, take.sampleRate * bytes, true);
  view.setUint16(32, bytes, true); view.setUint16(34, 24, true);
  ascii(36, 'data'); view.setUint32(40, data, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const value = Math.max(-1, Math.min(1, take.samples[i] || 0));
    const integer = Math.max(-8388608, Math.min(8388607, Math.round(value * 8388608)));
    view.setUint8(offset, integer & 255); view.setUint8(offset + 1, (integer >> 8) & 255); view.setUint8(offset + 2, (integer >> 16) & 255);
    offset += 3;
  }
  return new Blob([buffer], {type: 'audio/wav'});
}
