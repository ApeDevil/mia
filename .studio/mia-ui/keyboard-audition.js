// SPDX-License-Identifier: GPL-3.0-or-later
// Live audition for the musical keyboard (#37, #58): one bounded polyphonic Web Audio host on this device that plays
// the chosen *sound*.
//
// A sound is a provider (live-instrument.js describes the contract): an identity, its capabilities and `voice(ctx,
// destination, note, when)`, which starts one note and returns a voice with `release(when)` (the key is up),
// `cut(when, fade)` (stolen or all notes off), `ends` (its natural end, Infinity while it can sustain) and `onEnded`.
// The default sound is the reference tone below, Mia's light audition synthesizer, which is not an Instrument of the
// project; a sampled Instrument or a native Graph Instrument (#59) prepared by live-instrument.js is another sound with
// the same contract. A sound may bound its own voices below the host's (capabilities.voices). Production engines
// (Faust for native graphs, sfizz, Surge XT, voices) still render offline and stay the reference.
//
// The host bounds voices (the voice that has been releasing longest, else the oldest held one, is stolen with a short
// fade), feeds a master gain with headroom into a ceiling so chords cannot clip, and measures scheduling. Nothing
// here makes a request, renders a file or touches the Composition.
import {frequency} from '/keyboard-model.js';
import {voicePlan} from '/keyboard-take.js';
import {pageContext} from '/page-audio.js';

export const AUDITION_LIMITS = Object.freeze({voices: 16, attack: 0.006, release: 0.18, steal: 0.012});
// The rendered preview of a capture (#52): mono at this rate keeps ten minutes under 80 MB of float PCM.
export const PREVIEW = Object.freeze({sampleRate: 32000, gain: 0.5, tail: 0.25, block: 2});

// A static ceiling curve: identity up to 0.45, then a smooth knee that never exceeds 0.5 (-6 dBFS). An input beyond
// full scale takes the curve's end value, so the output stays within ±0.5 whatever reaches it.
export function ceilingCurve(points = 4097) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1, a = Math.abs(x);
    const y = a <= 0.45 ? a : 0.45 + 0.05 * Math.tanh((a - 0.45) / 0.05);
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

// The audition's output stage on any audio context: a master gain with headroom into a ceiling, so chords cannot clip.
// The ceiling is a WaveShaper with the static curve above (#80), the one the play-along song bus uses (#66): it acts
// on each sample without delay, where a compressor would hold every live note back by its look-ahead (6 ms in
// Chromium). Below 0.45 the signal passes unchanged; above it bends softly to at most 0.5.
function outputStage(ctx, gain) {
  const master = ctx.createGain();
  master.gain.value = gain * 0.35;                  // headroom: sixteen voices at full velocity stay below the ceiling
  const limiter = ctx.createWaveShaper();
  limiter.curve = ceilingCurve();
  limiter.oversample = 'none';
  master.connect(limiter);
  return {master, limiter};
}

// Hold an envelope where it is at `when` and fade it out over `fade` seconds; returns when it is silent.
export function fadeOut(param, when, fade) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(when);
  else { param.cancelScheduledValues(when); param.setValueAtTime(Math.max(param.value, 0.0001), when); }
  param.exponentialRampToValueAtTime(0.0001, when + fade);
  return when + fade;
}

// A voice around one envelope gain and its source nodes, in the contract every sound returns.
export function envelopeVoice(envelope, sources, {release, ends = Infinity, hz = null, oneShot = false, extra = []} = {}) {
  const voice = {
    envelope, sources, fade: release, ends, hz, oneShot, ending: null, onEnded: null,
    // The key is up: the sound's own release (a one-shot sample plays on to its end).
    release(when) { if (oneShot) return voice.ends; return voice.stopAt(fadeOut(envelope.gain, when, release)); },
    // Stolen or all notes off: a short fade now.
    cut(when, fade) { return voice.stopAt(fadeOut(envelope.gain, when, fade)); },
    stopAt(at) {
      voice.ending = Math.min(at, voice.ends);
      for (const node of sources) try { node.stop(voice.ending + 0.02); } catch { /* already stopped */ }
      return voice.ending;
    },
    disconnect() { envelope.disconnect(); for (const node of extra) node.disconnect(); },
  };
  let left = sources.length;
  for (const node of sources) node.onended = () => { if (--left === 0) voice.onEnded?.(); };
  return voice;
}

// The reference tone: a triangle and a sine an octave up through an attack/decay envelope. It is Mia's audition
// synthesizer, named as such, never presented as an Instrument.
export const referenceSound = Object.freeze({
  identity: Object.freeze({kind: 'reference', key: 'reference', id: 'reference', name: 'Reference tone'}),
  family: 'Audition synthesizer',
  capabilities: Object.freeze({pitched: true, velocity: true, sustain: 'held', release: AUDITION_LIMITS.release, keys: [0, 127]}),
  release: AUDITION_LIMITS.release,
  ready: true,
  natural: () => Infinity,
  voice(ctx, destination, note, when) {
    const level = (note.velocity / 127) ** 1.6;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, when);
    envelope.gain.exponentialRampToValueAtTime(level, when + AUDITION_LIMITS.attack);
    envelope.gain.setTargetAtTime(level * 0.55, when + AUDITION_LIMITS.attack, 0.35);
    const hz = frequency(note.key);
    const body = ctx.createOscillator(); body.type = 'triangle'; body.frequency.value = hz;
    const air = ctx.createOscillator(); air.type = 'sine'; air.frequency.value = hz * 2;
    const airGain = ctx.createGain(); airGain.gain.value = 0.18;
    body.connect(envelope); air.connect(airGain).connect(envelope); envelope.connect(destination);
    body.start(when); air.start(when);
    return envelopeVoice(envelope, [body, air], {release: AUDITION_LIMITS.release, hz});
  },
});

// Renders notes ({key, velocity, onset, end} in seconds) with a sound into PCM, offline: the same voices, envelope,
// bounded voice stealing (keyboard-take.js voicePlan) and output stage as the live audition, scheduled at the
// recorded times. It is a reconstruction: live scheduling jitter is not reproduced. A note the sound has no region
// for stays silent and is counted. Returns {channels: [Float32Array], sampleRate, duration, peak, stolen, silent, sound}.
export async function renderPreview(notes, {sound = referenceSound, sampleRate = PREVIEW.sampleRate, gain = PREVIEW.gain, length = 0, Context = globalThis.OfflineAudioContext} = {}) {
  if (!sound.ready) throw new Error(`${sound.identity.name} is not prepared`);
  const extent = Math.max(length, ...notes.map(n => Math.min(n.end + sound.release, sound.natural(n)))) + PREVIEW.tail;
  const frames = Math.max(1, Math.ceil(extent * sampleRate));
  const ctx = new Context({numberOfChannels: 1, length: frames, sampleRate});
  if (sound.attach) await sound.attach(ctx);        // a synthesized sound's AudioWorklet in this context (#59)
  const {master, limiter} = outputStage(ctx, gain);
  limiter.connect(ctx.destination);
  const plan = voicePlan(notes, {voices: Math.min(AUDITION_LIMITS.voices, sound.capabilities?.voices ?? AUDITION_LIMITS.voices), release: i => sound.releaseOf?.(notes[i]) ?? sound.release,
    steal: AUDITION_LIMITS.steal, natural: i => sound.natural(notes[i])});
  // Voices are created block by block while rendering (suspend/resume), so the graph holds only the voices near the
  // render position: creating every voice up front makes a long take render many times slower.
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset);
  let next = 0, silent = 0;
  const live = [];
  const schedule = (until, now = 0) => {
    // Voices that have finished leave the graph.
    for (let j = live.length - 1; j >= 0; j--) if (live[j].ending + 0.05 < now) { live[j].disconnect(); live.splice(j, 1); }
    for (; next < order.length && notes[order[next]].onset < until; next++) {
      const i = order[next], note = notes[i];
      const voice = sound.voice(ctx, master, note, note.onset);
      if (!voice) { silent++; continue; }
      const {stop, cut} = plan[i];
      if (cut != null && cut <= stop + 1e-9) voice.cut(cut, AUDITION_LIMITS.steal);
      else {
        voice.release(stop);
        if (cut != null) voice.cut(cut, AUDITION_LIMITS.steal);
      }
      if (voice.ending == null) voice.stopAt(voice.ends);
      live.push(voice);
    }
  };
  const block = Math.max(128, Math.round(PREVIEW.block * sampleRate / 128) * 128) / sampleRate;   // whole render quanta
  schedule(block);
  for (let at = block; at < extent - 1e-9; at += block) {
    const when = at;
    ctx.suspend(when).then(() => { schedule(when + block, when); ctx.resume(); });
  }
  const buffer = await ctx.startRendering();
  const data = buffer.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
  return {channels: [data], sampleRate, duration: buffer.duration, peak, stolen: plan.filter(p => p.cut != null).length, silent,
    sound: {...sound.identity}};
}

// The audition plays in the page's one AudioContext (page-audio.js); `Context` gives it a context of its own instead
// (checks), which dispose() then closes.
export function createAudition({voices = AUDITION_LIMITS.voices, gain = 0.5, Context = null, sound = referenceSound} = {}) {
  let context = null, master = null, limiter = null, analyser = null;
  const active = new Map();      // note id → {id, key, start, released, voice}
  const stats = {started: 0, stolen: 0, silent: 0, peakVoices: 0, scheduling: [], log: []};

  function ensure() {
    if (context) return context;
    context = Context ? new Context({latencyHint: 'interactive'}) : pageContext();
    ({master, limiter} = outputStage(context, gain));
    analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;              // each reading is the current signal (diagnostics and checks)
    limiter.connect(analyser).connect(context.destination);
    return context;
  }

  function on(note, eventTime = performance.now()) {
    const ctx = ensure();
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    // Bounded voices: steal the voice that has been releasing longest, else the oldest held one.
    const sounding = [...active.values()];
    if (sounding.length >= Math.min(voices, sound.capabilities?.voices ?? voices)) {
      const victim = sounding.filter(v => v.released).sort((a, b) => a.start - b.start)[0] || sounding.sort((a, b) => a.start - b.start)[0];
      victim.voice.cut(now, AUDITION_LIMITS.steal);
      active.delete(victim.id);
      stats.stolen++;
    }
    const voice = sound.voice(ctx, master, note, now);
    const handled = performance.now();
    if (!voice) {
      // The sound has no region for this key or velocity: silence, said in the log, never another timbre.
      stats.silent++;
      stats.log.push({id: note.id, key: note.key, hz: null, velocity: note.velocity, at: now, sound: sound.identity.key, silent: true});
      if (stats.log.length > 200) stats.log.shift();
      return null;
    }
    const entry = {id: note.id, key: note.key, start: now, released: false, voice};
    voice.onEnded = () => { if (active.get(note.id) === entry) active.delete(note.id); };
    active.set(note.id, entry);
    stats.started++;
    stats.peakVoices = Math.max(stats.peakVoices, active.size);
    // Input to scheduled sound: the event's timestamp to this call, plus the audio clock's own buffering when known.
    stats.scheduling.push(handled - eventTime);
    if (stats.scheduling.length > 200) stats.scheduling.shift();
    stats.log.push({id: note.id, key: note.key, hz: voice.hz, velocity: note.velocity, at: now, sound: sound.identity.key});
    if (stats.log.length > 200) stats.log.shift();
    return voice;
  }

  function off(note) {
    const entry = active.get(note.id);
    if (!entry || entry.released || !context) return;
    entry.released = true;
    entry.voice.release(context.currentTime);
  }

  function allOff() {
    if (!context) return 0;
    const count = active.size;
    for (const entry of active.values()) entry.voice.cut(context.currentTime, AUDITION_LIMITS.steal);
    active.clear();
    return count;
  }

  return {
    on, off, allOff,
    setGain(value) { gain = value; if (master) master.gain.value = value * 0.35; },
    // Plays the next notes with another sound. Every sounding note of the previous one ends first (short fade), so
    // two sounds never overlap unintentionally. Returns the number of notes ended.
    setSound(next) {
      if (!next?.ready) throw new Error('Only a prepared sound can play');
      const ended = allOff();
      sound = next;
      return ended;
    },
    get sound() { return sound; },
    // The audio context the sounds decode into (opened on first use; a gesture resumes it).
    open: ensure,
    // Leaves the audio context (closing it only when it is the audition's own); the next note joins it again.
    async dispose() {
      allOff();
      const ctx = context, nodes = [master, limiter, analyser];
      context = null; master = limiter = analyser = null;
      for (const node of nodes) try { node?.disconnect(); } catch { /* already */ }
      if (ctx && Context) await ctx.close().catch(() => {});
    },
    get voices() { return [...active.values()].filter(v => !v.released).length; },
    get sounding() { return active.size; },
    get limit() { return Math.min(voices, sound.capabilities?.voices ?? voices); },
    get context() { return context; },
    get analyser() { return analyser; },
    stats,
    latency() {
      const s = stats.scheduling.slice().sort((a, b) => a - b);
      const median = s.length ? s[Math.floor(s.length / 2)] : null;
      return {handled_ms: median, base_ms: context ? context.baseLatency * 1000 : null,
        output_ms: context && Number.isFinite(context.outputLatency) ? context.outputLatency * 1000 : null};
    },
  };
}
