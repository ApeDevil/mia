// SPDX-License-Identifier: GPL-3.0-or-later
// One audio clock and one decoded-audio budget per page (#88).
//
// Every real-time part of the page (Keyboard, transport scrubbing, play-along and voice overdub, stem monitor, Sample
// Lab deck, A/B comparison, microphone capture) plays in the single AudioContext pageContext() opens at the device
// rate. A part never closes it: it disconnects its own nodes and releases its decoded audio when its source changes.
//
// Decoded audio is shared by checksum: decodeShared() keys each decode by the SHA-256 of the encoded bytes, so one file
// is decoded once however many parts play it, and every part that holds it holds a reference. A WAV file is decoded at
// its own sample rate (no decode-time resampling); playback converts to the device rate. All decoded PCM the page
// keeps, shared decodes and reserve()d buffers alike, counts against one budget (PAGE_AUDIO.budget). A request that
// would exceed it first asks the parts that keep idle audio (onPressure) to let go, and is otherwise refused with the
// amount in use; nothing is dropped from under a part that holds it. A released decode is freed at once.

export const PAGE_AUDIO = Object.freeze({budget: 512 * 1024 * 1024});

const MiB = bytes => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
const hex = digest => [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');

let context = null;
const decodes = new Map();          // sha256 → {sha256, label, bytes, refs, ready (Promise<AudioBuffer>), buffer}
const reservations = new Set();     // {label, bytes}
const reclaimers = new Set();       // () => void: parts that can free idle audio under pressure
const stats = {contexts: 0, decodes: 0, hits: 0, released: 0, refused: 0, peak: 0, last: null};

// The page's one real-time AudioContext, at the device rate (opened on first use; a user gesture resumes it).
export function pageContext() {
  if (context && context.state !== 'closed') return context;
  context = new AudioContext({latencyHint: 'interactive'});
  stats.contexts++;
  return context;
}
// The context if one is open, without opening it.
export const openContext = () => (context && context.state !== 'closed' ? context : null);

const inUse = () => {
  let total = 0;
  for (const entry of decodes.values()) total += entry.bytes;
  for (const item of reservations) total += item.bytes;
  return total;
};
const holders = () => [...decodes.values()].map(e => ({label: e.label, bytes: e.bytes, refs: e.refs}))
  .concat([...reservations].map(r => ({label: r.label, bytes: r.bytes, refs: 1})));

// Admits `bytes` more decoded PCM, or throws a RangeError that says what is in use.
function admit(bytes, label) {
  if (inUse() + bytes > PAGE_AUDIO.budget) for (const reclaim of reclaimers) { reclaim(); if (inUse() + bytes <= PAGE_AUDIO.budget) break; }
  const used = inUse();
  if (used + bytes > PAGE_AUDIO.budget) {
    stats.refused++;
    const error = new RangeError(`${label} needs ${MiB(bytes)} of decoded audio; this page keeps at most ${MiB(PAGE_AUDIO.budget)} and ${MiB(used)} is in use. Release a song, stem set or Instrument and try again.`);
    error.code = 'page-audio-budget';
    throw error;
  }
}
const note = () => { stats.peak = Math.max(stats.peak, inUse()); };

// Holds `bytes` of decoded PCM the caller keeps itself (for example buffers built from samples it already has).
// Returns {bytes, release()}; release is idempotent.
export function reserve(bytes, label = 'Audio') {
  bytes = Math.max(0, Math.ceil(bytes));
  admit(bytes, label);
  const item = {label, bytes};
  reservations.add(item);
  note();
  let done = false;
  return {bytes, release() { if (done) return; done = true; reservations.delete(item); stats.released++; }};
}

// The format of a PCM WAV file from its header, or null: {sampleRate, channels, frames}.
export function wavFormat(data) {
  const view = new DataView(data instanceof ArrayBuffer ? data : data.buffer, data.byteOffset || 0);
  if (view.byteLength < 12 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;
  let offset = 12, format = null;
  while (offset + 8 <= view.byteLength) {
    const id = view.getUint32(offset, false), size = view.getUint32(offset + 4, true), body = offset + 8;
    if (id === 0x666d7420 && body + 16 <= view.byteLength) {             // 'fmt '
      format = {channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true)};
    } else if (id === 0x64617461 && format) {                           // 'data'
      const frameBytes = format.channels * Math.max(1, format.bits / 8);
      // The declared size (a streamed file declares 0 or the largest value: then what is present).
      const length = size > 0 && size < 0xFFFFFFF0 ? size : view.byteLength - body;
      return {sampleRate: format.sampleRate, channels: format.channels, frames: Math.floor(length / frameBytes)};
    }
    offset = body + size + (size & 1);
  }
  return null;
}

export async function sha256(data) {
  return hex(await crypto.subtle.digest('SHA-256', data));
}

// Decodes encoded audio once per checksum and returns {buffer, sha256, bytes, hit, release()}. `sha256`, when given,
// is the checksum the bytes must have (a mismatch is refused before decoding). `label` names the audio in a refusal.
// The bytes are detached by decoding: pass a copy if you need them afterwards.
export async function decodeShared(data, {sha256: expected = null, label = 'This audio', signal = null} = {}) {
  const digest = await sha256(data);
  if (expected && digest !== expected) {
    const error = new Error(`${label} differs from its checksum. Choose a verified file.`);
    error.code = 'checksum';
    throw error;
  }
  signal?.throwIfAborted();
  let entry = decodes.get(digest);
  if (entry) {
    entry.refs++;
    stats.hits++;
    try { await entry.ready; } catch (error) { entry.refs--; throw error; }
    return handle(entry, true);
  }
  const format = wavFormat(data);
  const estimate = format ? format.frames * format.channels * 4 : data.byteLength * 4;
  admit(estimate, label);
  entry = {sha256: digest, label, bytes: estimate, refs: 1, buffer: null};
  entry.ready = (async () => {
    // A WAV file decodes at its own rate, so no resampling happens at decode time; other formats decode at the page's.
    const rate = format?.sampleRate >= 3000 && format.sampleRate <= 768000 ? format.sampleRate : pageContext().sampleRate;
    const buffer = await new OfflineAudioContext(Math.max(1, format?.channels || 1), 1, rate).decodeAudioData(data);
    entry.buffer = buffer;
    entry.bytes = buffer.length * buffer.numberOfChannels * 4;
    stats.decodes++;
    stats.last = {label, sha256: digest, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels, bytes: entry.bytes};
    note();
    return buffer;
  })();
  decodes.set(digest, entry);
  try { await entry.ready; } catch (error) { if (decodes.get(digest) === entry) decodes.delete(digest); throw error; }
  const result = handle(entry, false);
  // A compressed file can decode to more than estimated: the budget still holds afterwards.
  if (inUse() > PAGE_AUDIO.budget) {
    result.release();
    stats.refused++;
    const error = new RangeError(`${label} decoded to ${MiB(entry.bytes)}, more than this page's decoded audio budget of ${MiB(PAGE_AUDIO.budget)} allows now.`);
    error.code = 'page-audio-budget';
    throw error;
  }
  return result;
}

function handle(entry, hit) {
  let done = false;
  return {buffer: entry.buffer, sha256: entry.sha256, bytes: entry.bytes, hit,
    release() {
      if (done) return;
      done = true;
      stats.released++;
      if (--entry.refs <= 0 && decodes.get(entry.sha256) === entry) decodes.delete(entry.sha256);
    }};
}

// Fetches `url` and decodes it through decodeShared. `limit` refuses a file whose encoded size is larger, before reading.
export async function fetchDecoded(url, {signal = null, limit = PAGE_AUDIO.budget, label = 'This audio', sha256: expected = null} = {}) {
  const response = await fetch(url, {signal});
  if (!response.ok) throw new Error(`${label} is unavailable.`);
  const size = Number(response.headers.get('Content-Length') || 0);
  if (size > limit) throw new RangeError(`${label} is too large for the decoded audio budget.`);
  return decodeShared(await response.arrayBuffer(), {signal, label, sha256: expected});
}

// A part that keeps idle decoded audio (prepared Instruments) offers to free it when another part needs room.
export function onPressure(reclaim) {
  reclaimers.add(reclaim);
  return () => reclaimers.delete(reclaim);
}

// What the page holds now (evidence for checks and the inspector).
export function pageAudioReport() {
  const ctx = openContext();
  return {budget: PAGE_AUDIO.budget, used: inUse(), peak: stats.peak, holders: holders(), shared: decodes.size,
    stats: {...stats}, context: ctx ? {state: ctx.state, sampleRate: ctx.sampleRate} : null};
}
