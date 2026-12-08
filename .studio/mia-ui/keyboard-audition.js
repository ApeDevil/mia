// SPDX-License-Identifier: GPL-3.0-or-later
// Live audition for the musical keyboard (#37): a small, bounded polyphonic Web Audio synthesizer on this device.
//
// It is an audition sound, not the assigned Instrument: Mia's Instruments (native graphs, sfizz, Surge XT, voices)
// render offline through the production pipeline and are not claimed to run in real time. Each note is two
// oscillators through an attack/release envelope; at most `voices` sound at once and the oldest is stolen (with a
// short fade) when another is needed. A master gain with headroom feeds a limiter so chords cannot clip. Nothing
// here makes a request, renders a file or touches the Composition.
import {frequency} from '/keyboard-model.js';
import {voicePlan} from '/keyboard-take.js';

export const AUDITION_LIMITS = Object.freeze({voices: 16, attack: 0.006, release: 0.18, steal: 0.012});
// The rendered preview of a capture (#52): mono at this rate keeps ten minutes under 80 MB of float PCM.
export const PREVIEW = Object.freeze({sampleRate: 32000, gain: 0.5, tail: 0.25, block: 2});

// The audition's output stage on any audio context: a master gain with headroom into a limiter, so chords cannot clip.
function outputStage(ctx, gain) {
  const master = ctx.createGain();
  master.gain.value = gain * 0.35;                  // headroom: sixteen voices at full velocity stay below the limiter
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
  master.connect(limiter);
  return {master, limiter};
}
// One audition voice starting at `when`: a triangle and a sine an octave up through an attack/decay envelope.
function startVoice(ctx, destination, note, when) {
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
  return {hz, envelope, oscillators: [body, air]};
}

// Renders notes ({key, velocity, onset, end} in seconds) with the audition sound into PCM, offline: the same voices,
// envelope, bounded voice stealing (keyboard-take.js voicePlan) and output stage as the live audition, scheduled at the
// recorded times. It is a reconstruction: live scheduling jitter is not reproduced. Returns
// {channels: [Float32Array], sampleRate, duration, peak, stolen}.
export async function renderPreview(notes, {sampleRate = PREVIEW.sampleRate, gain = PREVIEW.gain, length = 0, Context = globalThis.OfflineAudioContext} = {}) {
  const extent = Math.max(length, ...notes.map(n => n.end + AUDITION_LIMITS.release)) + PREVIEW.tail;
  const frames = Math.max(1, Math.ceil(extent * sampleRate));
  const ctx = new Context({numberOfChannels: 1, length: frames, sampleRate});
  const {master, limiter} = outputStage(ctx, gain);
  limiter.connect(ctx.destination);
  const plan = voicePlan(notes, {voices: AUDITION_LIMITS.voices, release: AUDITION_LIMITS.release, steal: AUDITION_LIMITS.steal});
  // Voices are created block by block while rendering (suspend/resume), so the graph holds only the voices near the
  // render position: creating every voice up front makes a long take render many times slower.
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset);
  let next = 0;
  const live = [];
  const schedule = (until, now = 0) => {
    // Voices that have finished leave the graph.
    for (let j = live.length - 1; j >= 0; j--) if (live[j].ends + 0.05 < now) { live[j].envelope.disconnect(); live.splice(j, 1); }
    for (; next < order.length && notes[order[next]].onset < until; next++) {
      const i = order[next], note = notes[i];
      const {envelope, oscillators} = startVoice(ctx, master, note, note.onset);
      const {stop, fade, cut} = plan[i];
      let ends;
      if (cut != null && cut <= stop + 1e-9) ends = fadeOut(envelope, cut, AUDITION_LIMITS.steal);
      else {
        ends = fadeOut(envelope, stop, fade);
        if (cut != null) ends = fadeOut(envelope, cut, AUDITION_LIMITS.steal);
      }
      for (const osc of oscillators) osc.stop(ends + 0.02);
      live.push({envelope, ends});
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
  return {channels: [data], sampleRate, duration: buffer.duration, peak, stolen: plan.filter(p => p.cut != null).length};
}
// The live stop() below, at a scheduled time: hold the envelope where it is and fade it out.
function fadeOut(envelope, when, fade) {
  if (envelope.gain.cancelAndHoldAtTime) envelope.gain.cancelAndHoldAtTime(when);
  else envelope.gain.cancelScheduledValues(when);
  envelope.gain.exponentialRampToValueAtTime(0.0001, when + fade);
  return when + fade;
}

export function createAudition({voices = AUDITION_LIMITS.voices, gain = 0.5, Context = globalThis.AudioContext} = {}) {
  let context = null, master = null, limiter = null, analyser = null;
  const active = new Map();      // note id → voice
  const stats = {started: 0, stolen: 0, peakVoices: 0, scheduling: [], log: []};

  function ensure() {
    if (context) return context;
    context = new Context({latencyHint: 'interactive'});
    ({master, limiter} = outputStage(context, gain));
    analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;              // each reading is the current signal (diagnostics and checks)
    limiter.connect(analyser).connect(context.destination);
    return context;
  }

  function stop(voice, when, fade) {
    const {envelope, oscillators} = voice;
    envelope.gain.cancelScheduledValues(when);
    envelope.gain.setValueAtTime(Math.max(envelope.gain.value, 0.0001), when);
    envelope.gain.exponentialRampToValueAtTime(0.0001, when + fade);
    for (const osc of oscillators) osc.stop(when + fade + 0.02);
    voice.ending = when + fade;
  }

  function on(note, eventTime = performance.now()) {
    const ctx = ensure();
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    // Bounded voices: steal the voice that has been releasing longest, else the oldest held one.
    const sounding = [...active.values()];
    if (sounding.length >= voices) {
      const victim = sounding.filter(v => v.released).sort((a, b) => a.start - b.start)[0] || sounding.sort((a, b) => a.start - b.start)[0];
      stop(victim, now, AUDITION_LIMITS.steal);
      active.delete(victim.id);
      stats.stolen++;
    }
    const {hz, envelope, oscillators} = startVoice(ctx, master, note, now);
    const [body] = oscillators;
    const voice = {id: note.id, key: note.key, start: now, envelope, oscillators, released: false};
    body.onended = () => { if (active.get(note.id) === voice) active.delete(note.id); };
    active.set(note.id, voice);
    stats.started++;
    stats.peakVoices = Math.max(stats.peakVoices, active.size);
    // Input to scheduled sound: the event's timestamp to this call, plus the audio clock's own buffering when known.
    const handled = performance.now();
    stats.scheduling.push(handled - eventTime);
    if (stats.scheduling.length > 200) stats.scheduling.shift();
    stats.log.push({id: note.id, key: note.key, hz, velocity: note.velocity, at: now});
    if (stats.log.length > 200) stats.log.shift();
    return voice;
  }

  function off(note) {
    const voice = active.get(note.id);
    if (!voice || voice.released || !context) return;
    voice.released = true;
    stop(voice, context.currentTime, AUDITION_LIMITS.release);
  }

  function allOff() {
    if (!context) return 0;
    const count = active.size;
    for (const voice of active.values()) stop(voice, context.currentTime, AUDITION_LIMITS.steal);
    active.clear();
    return count;
  }

  return {
    on, off, allOff,
    setGain(value) { gain = value; if (master) master.gain.value = value * 0.35; },
    // Releases the audio context; the next note opens a new one.
    async dispose() { allOff(); const ctx = context; context = null; master = limiter = analyser = null; if (ctx) await ctx.close().catch(() => {}); },
    get voices() { return [...active.values()].filter(v => !v.released).length; },
    get sounding() { return active.size; },
    get limit() { return voices; },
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
