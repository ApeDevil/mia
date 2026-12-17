// SPDX-License-Identifier: GPL-3.0-or-later
// Live Instrument realization (#58): actual pitched Instruments played at once in this browser, where qualified.
//
// The sound contract (shared with keyboard-audition.js, which hosts any sound):
//   identity      {kind: 'reference' | 'sampled' | 'graph', key, id, source, name, digest[, parameters]}: exact, never
//                 reused for another sound (a graph sound with live parameter values is its own identity)
//   family        what it is ("Recorded sample", "Sampled (SFZ)", "Audition synthesizer" …)
//   capabilities  {pitched, velocity, sustain: 'held' | 'finite', release, keys: [low, high], loops}
//   ready         prepared and playable now
//   release       the longest release (voice planning); releaseOf(note) and natural(note) per note
//   voice(ctx, destination, note, when) → a voice (keyboard-audition.js envelopeVoice) or null (no region: silence)
//   dispose()     drops its decoded audio
// Preparation happens once, on a deliberate choice: Core's live_instrument_prepare names the regions and the exact
// checksummed samples (tools/live_instruments.py); the samples are fetched, verified and decoded here, bounded,
// cancellable and reused by identity. A native Graph Instrument in the qualified subset (tools/live_graph.py) is
// prepared as its interpreter program instead and synthesized per note by an AudioWorklet (live-graph-worklet.js).
// Playing a key makes no request.
import {envelopeVoice, fadeOut} from '/keyboard-audition.js';
import {LIVE_GRAPH_WASM, keysOf, liveEngine, releaseOf, validate, valuesOf} from '/live-graph-dsp.js';
import {decodeShared, onPressure} from '/page-audio.js';

export const LIVE_LIMITS = Object.freeze({budget: 384 * 1024 * 1024, keep: 3, parallel: 4, declick: 0.005, attack: 0.001});

// The region gain at a velocity, exactly as tools/live_instruments.py gain() (which matches sfizz): volume in dB and
// the default amplitude curve (velocity / 127)² blended by amp_veltrack.
export function regionGain(region, velocity) {
  const track = region.veltrack / 100, curve = (velocity / 127) ** 2;
  const blend = track >= 0 ? 1 - track + track * curve : 1 + track * curve;
  return 10 ** (region.volume / 20) * blend;
}
// The playback rate of a region for a key, as tools/live_instruments.py rate().
export function regionRate(region, key) {
  const cents = (key - region.root) * region.keytrack + region.tune + 100 * region.transpose;
  return 2 ** (cents / 1200);
}
// Every region that sounds for a key and velocity (sfizz plays all of them).
export function regionsFor(program, key, velocity) {
  return program.regions.filter(r => key >= r.lokey && key <= r.hikey && velocity >= r.lovel && velocity <= r.hivel);
}

// A prepared sampled Instrument as a sound. `buffers[i]` is the decoded AudioBuffer of program.samples[i].
export function sampledSound(program, buffers) {
  const identity = Object.freeze({kind: 'sampled', key: program.key, id: program.instrument.id, source: program.instrument.source,
    name: program.instrument.name, digest: program.instrument.digest});
  const loops = program.regions.some(r => r.loop_mode === 'loop_continuous');
  const release = Math.max(LIVE_LIMITS.declick, ...program.regions.map(r => r.release));
  const length = r => ((r.end - r.offset + 1) / program.samples[r.sample].rate);
  let disposed = false;
  const sound = {
    identity, family: program.family, program,
    capabilities: Object.freeze({pitched: true, velocity: true, sustain: loops ? 'held' : 'finite', release, keys: program.keys, loops,
      regions: program.regions.length, layered: program.layered}),
    get ready() { return !disposed; },
    release,
    releaseOf(note) { const rs = regionsFor(program, note.key, note.velocity); return rs.length ? Math.max(LIVE_LIMITS.declick, ...rs.map(r => r.release)) : LIVE_LIMITS.declick; },
    // When a note ends by itself: its longest non-looping sample, at the rate its key plays it.
    natural(note) {
      const rs = regionsFor(program, note.key, note.velocity);
      if (!rs.length) return note.onset;
      if (rs.some(r => r.loop_mode === 'loop_continuous')) return Infinity;
      return note.onset + Math.max(...rs.map(r => length(r) / regionRate(r, note.key)));
    },
    bytes: buffers.reduce((n, b) => n + b.length * b.numberOfChannels * 4, 0),
    voice(ctx, destination, note, when) {
      if (disposed) return null;
      const rs = regionsFor(program, note.key, note.velocity);
      if (!rs.length) return null;
      const envelope = ctx.createGain();          // the voice's own gate: steal and all-off fade it
      envelope.gain.setValueAtTime(1, when);
      envelope.connect(destination);
      const sources = [], parts = [], extra = [];
      let ends = when, oneShot = true;
      for (const r of rs) {
        const file = program.samples[r.sample], buffer = buffers[r.sample];
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const playback = regionRate(r, note.key);
        source.playbackRate.value = playback;
        const amp = ctx.createGain();
        // ADSR on the region: linear attack, hold, linear decay to sustain; release when the key is up.
        const peak = regionGain(r, note.velocity), attack = Math.max(LIVE_LIMITS.attack, r.attack);
        amp.gain.setValueAtTime(0, when);
        amp.gain.linearRampToValueAtTime(peak, when + attack);
        let at = when + attack;
        if (r.hold) { amp.gain.setValueAtTime(peak, at + r.hold); at += r.hold; }
        if (r.sustain < 100) amp.gain.linearRampToValueAtTime(Math.max(0.0001, peak * r.sustain / 100), at + Math.max(0.001, r.decay));
        let node = source.connect(amp);
        if (r.pan) { const pan = ctx.createStereoPanner(); pan.pan.value = r.pan / 100; node = node.connect(pan); extra.push(pan); }
        node.connect(envelope);
        extra.push(amp);
        const offset = r.offset / file.rate;
        if (r.loop_mode === 'loop_continuous') {
          source.loop = true; source.loopStart = r.loop.start / file.rate; source.loopEnd = (r.loop.end + 1) / file.rate;
          source.start(when, offset);
          ends = Infinity;
        } else {
          const duration = length(r);
          source.start(when, offset, duration);
          ends = Math.max(ends, when + duration / playback);
        }
        if (r.loop_mode !== 'one_shot') oneShot = false;
        sources.push(source);
        parts.push({param: amp.gain, release: Math.max(LIVE_LIMITS.declick, r.release)});
      }
      const voice = envelopeVoice(envelope, sources, {release, ends, hz: null, oneShot, extra});
      // Key up: each region fades with its own release.
      voice.release = time => {
        if (oneShot) return voice.ends;
        let last = time;
        for (const part of parts) last = Math.max(last, fadeOut(part.param, time, part.release));
        return voice.stopAt(last);
      };
      voice.regions = rs.length;
      return voice;
    },
    dispose() { disposed = true; buffers.length = 0; },
  };
  return sound;
}

// The compiled graph DSP (#92), fetched and compiled once per page and checked against the page's operation table.
let compiled = null;
export function liveGraphDsp() {
  if (!compiled) {
    compiled = fetch(LIVE_GRAPH_WASM).then(response => {
      if (!response.ok) throw new Error(`The live graph DSP is not available (HTTP ${response.status})`);
      return response.arrayBuffer();
    }).then(bytes => WebAssembly.compile(bytes)).then(module => {
      liveEngine(module);
      return Object.freeze({module, key: `${performance.timeOrigin}-${Math.random()}`});
    });
    compiled.catch(() => { compiled = null; });
  }
  return compiled;
}

// The AudioWorklet module of graph voices and the compiled DSP, loaded once per audio context.
const worklets = new WeakMap();
export function attachGraphWorklet(context) {
  if (!worklets.has(context)) {
    if (!context.audioWorklet) return Promise.reject(new Error('This browser has no AudioWorklet, which live graph synthesis needs'));
    const loading = Promise.all([context.audioWorklet.addModule('/live-graph-worklet.js'), liveGraphDsp()])
      .then(([, dsp]) => { loading.dsp = dsp; loading.ready = true; });
    worklets.set(context, loading);
    loading.catch(() => worklets.delete(context));
  }
  return worklets.get(context);
}
const attached = context => worklets.get(context)?.ready === true;

const canonical = live => JSON.stringify({parameters: Object.fromEntries(Object.entries(live.parameters || {}).sort()),
  macros: Object.fromEntries(Object.entries(live.macros || {}).sort())});
function hashText(text) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// A prepared native Graph Instrument as a sound (#59). `live` holds transient values of exposed parameters and macros
// ({parameters: {id: value}, macros: {id: value}}): they are bounded by the program's allowed ranges, never written,
// and make a distinct identity, so a capture names exactly what it was played with. Each note is one AudioWorkletNode
// running the interpreter with the Instrument's voice life (release horizon, tail, 5 ms fade).
export function graphSound(program, live = {}) {
  validate(program);
  const values = valuesOf(program, live);
  const changed = Object.keys(live.parameters || {}).length + Object.keys(live.macros || {}).length > 0;
  const parameters = changed ? JSON.parse(canonical(live)) : null;
  const key = changed ? `${program.key}~${hashText(canonical(live))}` : program.key;
  const identity = Object.freeze({kind: 'graph', key, base: program.key, id: program.instrument.id, source: program.instrument.source,
    name: program.instrument.name, digest: program.instrument.digest, ...(parameters ? {parameters} : {})});
  const horizon = releaseOf(program, values), keys = keysOf(program, values);
  // After a key release a voice sounds for its gated release, or until its triggered envelopes end, plus the tail and
  // the 5 ms termination fade.
  const after = held => Math.max(horizon.seconds, horizon.trigger - Math.max(0, held)) + horizon.tail + LIVE_LIMITS.declick;
  const release = after(0);
  const variants = new Map();
  let disposed = false;
  const curve = velocity => (velocity / 127) ** program.binding.velocity_curve;
  const sound = {
    identity, family: program.family, program, values,
    capabilities: Object.freeze({pitched: true, velocity: true, sustain: 'held', release, keys, loops: false, voices: program.voices,
      nodes: program.nodes.length, channels: program.channels, synthesized: true}),
    get ready() { return !disposed; },
    release,
    bytes: 0,
    releaseOf(note) { return after(note.end - note.onset); },
    natural: () => Infinity,
    // The same Instrument with other transient values (cached, so a capture's identity finds its sound again).
    variant(next = {}) {
      const id = canonical(next);
      if (id === canonical(live)) return sound;
      if (!variants.has(id)) variants.set(id, graphSound(program, next));
      return variants.get(id);
    },
    attach: attachGraphWorklet,
    voice(ctx, destination, note, when) {
      if (disposed || note.key < keys[0] || note.key > keys[1]) return null;
      if (!attached(ctx)) { void attachGraphWorklet(ctx).catch(() => {}); return null; }
      const hz = 440 * 2 ** ((note.key - 69) / 12);
      const node = new AudioWorkletNode(ctx, 'mia-live-graph-voice', {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [program.channels],
        processorOptions: {program, values, hz, velocity: curve(note.velocity), dsp: worklets.get(ctx).dsp}});
      const gate = node.parameters.get('gate'), kill = node.parameters.get('kill');
      gate.setValueAtTime(1, when);
      const envelope = ctx.createGain();          // the host's steal and all-off fade
      envelope.gain.setValueAtTime(1, when);
      node.connect(envelope).connect(destination);
      const onset = when;
      const voice = {
        envelope, sources: [node], fade: release, ends: Infinity, hz, oneShot: false, ending: null, onEnded: null,
        // Key up: the gate closes; the voice follows its release horizon and tail, then fades out and ends itself.
        release(time) {
          gate.setValueAtTime(0, Math.max(time, onset + 1 / ctx.sampleRate));
          voice.ending = time + after(time - onset) + 0.001;
          return voice.ending;
        },
        cut(time, fade) { fadeOut(envelope.gain, time, fade); return voice.stopAt(time + fade); },
        stopAt(at) {
          voice.ending = Math.min(at, voice.ending ?? Infinity);
          if (Number.isFinite(voice.ending)) kill.setValueAtTime(1, Math.max(voice.ending, onset + 1 / ctx.sampleRate));
          return voice.ending;
        },
        disconnect() { node.disconnect(); envelope.disconnect(); node.port.onmessage = null; },
      };
      node.port.onmessage = () => voice.onEnded?.();
      return voice;
    },
    dispose() { disposed = true; for (const v of variants.values()) v.dispose(); variants.clear(); },
  };
  return sound;
}

const aborted = signal => { if (signal?.aborted) throw new DOMException('Preparation cancelled', 'AbortError'); };

// Prepared sounds by exact identity: bounded by count and decoded bytes, least recently used first out (never one in
// use). One preparation runs at a time; starting another cancels it, and a cancelled or superseded preparation never
// becomes the current sound.
export function createSoundLibrary({op, fetchSample = (url, signal) => fetch(url, {signal}).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }),
  budget = LIVE_LIMITS.budget, keep = LIVE_LIMITS.keep} = {}) {
  const sounds = new Map();           // program key → sound
  const pinned = new Set();
  let running = null;                 // {controller, token}
  let token = 0;
  const stats = {prepared: 0, reused: 0, cancelled: 0, refused: 0, fetched: 0, fetchedBytes: 0, lastMs: null, requests: 0};
  const total = () => [...sounds.values()].reduce((n, s) => n + s.bytes, 0);
  // Another part of the page needs decoded-audio room: prepared Instruments not in use are let go.
  onPressure(() => { for (const [key, sound] of sounds) if (!pinned.has(key) && sound.bytes) { sound.dispose(); sounds.delete(key); } });

  function evict(protect) {
    for (const [key, sound] of sounds) {
      if (sounds.size <= keep && total() <= budget) break;
      if (key === protect || pinned.has(key)) continue;
      sound.dispose(); sounds.delete(key);
    }
  }
  function cancel() {
    if (!running) return false;
    running.controller.abort();
    running = null;
    stats.cancelled++;
    return true;
  }

  // Prepares the Instrument a listing row names (exact digest) for `context`; onProgress({done, total, bytes, of}).
  async function prepare(projectId, row, {context, onProgress = () => {}} = {}) {
    cancel();
    const mine = {controller: new AbortController(), token: ++token};
    running = mine;
    const {signal} = mine.controller;
    const started = performance.now();
    try {
      stats.requests++;
      const program = await op('live_instrument_prepare', {project_id: projectId, instrument: {source: row.source, id: row.id}, expected: row.digest,
        ...(row.material ? {material: row.material} : {})});
      aborted(signal);
      const cached = sounds.get(program.key);
      if (program.mode === 'graph' && !cached?.ready) {
        onProgress({done: 0, total: 1, bytes: 0, of: 0});
        await attachGraphWorklet(context);
        aborted(signal);
        if (running !== mine) throw new DOMException('Preparation superseded', 'AbortError');
        const sound = graphSound(program);
        sounds.set(program.key, sound);
        evict(program.key);
        stats.prepared++;
        stats.lastMs = performance.now() - started;
        onProgress({done: 1, total: 1, bytes: 0, of: 0});
        return {sound, reused: false, ms: stats.lastMs};
      }
      if (cached?.ready) {
        if (program.mode === 'graph') await attachGraphWorklet(context);
        sounds.delete(program.key); sounds.set(program.key, cached);     // most recently used
        stats.reused++;
        return {sound: cached, reused: true, ms: performance.now() - started};
      }
      if (program.decoded_bytes > budget) { stats.refused++; throw new RangeError(`${program.instrument.name} needs about ${Math.round(program.decoded_bytes / 2 ** 20)} MiB of decoded audio; this page keeps at most ${Math.round(budget / 2 ** 20)} MiB`); }
      const of = program.samples.reduce((n, s) => n + s.bytes, 0);
      let done = 0, bytes = 0, next = 0;
      const buffers = new Array(program.samples.length), held = [];
      const releaseHeld = () => { for (const item of held.splice(0)) item.release(); };
      onProgress({done, total: program.samples.length, bytes, of});
      // Samples decode once per page by checksum, at their own rate, within the page's decoded-audio budget (#88).
      const worker = async () => {
        while (next < program.samples.length) {
          const sample = program.samples[next++];
          const data = await fetchSample('/audio?' + new URLSearchParams(sample.audio), signal);
          aborted(signal);
          const size = data.byteLength;                  // decoding detaches the buffer
          let decoded;
          try { decoded = await decodeShared(data, {sha256: sample.sha256, label: program.instrument.name, signal}); }
          catch (error) { throw error.code === 'checksum' ? new Error(`A sample of ${program.instrument.name} does not have its prepared checksum; choose it again`) : error; }
          held.push(decoded);
          buffers[sample.index] = decoded.buffer;
          aborted(signal);
          stats.fetched++; stats.fetchedBytes += size;
          done++; bytes += sample.bytes;
          onProgress({done, total: program.samples.length, bytes, of});
        }
      };
      try {
        await Promise.all(Array.from({length: Math.min(LIVE_LIMITS.parallel, program.samples.length)}, worker));
        aborted(signal);
        if (running !== mine) throw new DOMException('Preparation superseded', 'AbortError');
      } catch (error) { releaseHeld(); throw error; }
      const sound = sampledSound(program, buffers);
      const disposeSound = sound.dispose;
      sound.dispose = () => { disposeSound(); releaseHeld(); };
      if (sound.bytes > budget) { sound.dispose(); stats.refused++; throw new RangeError(`${program.instrument.name} decoded to ${Math.round(sound.bytes / 2 ** 20)} MiB, more than this page keeps`); }
      sounds.set(program.key, sound);
      evict(program.key);
      stats.prepared++;
      stats.lastMs = performance.now() - started;
      return {sound, reused: false, ms: stats.lastMs};
    } finally {
      if (running === mine) running = null;
    }
  }

  return {
    prepare, cancel,
    get: key => sounds.get(key)?.ready ? sounds.get(key) : null,
    // The sound an identity names: a prepared sound, or a graph sound's variant with the identity's live values.
    forIdentity(identity) {
      const base = sounds.get(identity?.base || identity?.key);
      if (!base?.ready) return null;
      return identity.kind === 'graph' && identity.parameters ? base.variant(identity.parameters) : base;
    },
    // A sound in use (the current one, a capture's) is never evicted; a variant pins its prepared Instrument.
    pin(keys) { pinned.clear(); for (const key of keys) if (key) pinned.add(String(key).split('~')[0]); evict(null); },
    get preparing() { return Boolean(running); },
    get bytes() { return total(); },
    get size() { return sounds.size; },
    keys: () => [...sounds.keys()],
    stats,
    dispose() { cancel(); for (const sound of sounds.values()) sound.dispose(); sounds.clear(); },
  };
}
