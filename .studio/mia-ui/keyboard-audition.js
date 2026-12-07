// SPDX-License-Identifier: GPL-3.0-or-later
// Live audition for the musical keyboard (#37): a small, bounded polyphonic Web Audio synthesizer on this device.
//
// It is an audition sound, not the assigned Instrument: Mia's Instruments (native graphs, sfizz, Surge XT, voices)
// render offline through the production pipeline and are not claimed to run in real time. Each note is two
// oscillators through an attack/release envelope; at most `voices` sound at once and the oldest is stolen (with a
// short fade) when another is needed. A master gain with headroom feeds a limiter so chords cannot clip. Nothing
// here makes a request, renders a file or touches the Composition.
import {frequency} from '/keyboard-model.js';

export const AUDITION_LIMITS = Object.freeze({voices: 16, attack: 0.006, release: 0.18, steal: 0.012});

export function createAudition({voices = AUDITION_LIMITS.voices, gain = 0.5, Context = globalThis.AudioContext} = {}) {
  let context = null, master = null, limiter = null, analyser = null;
  const active = new Map();      // note id → voice
  const stats = {started: 0, stolen: 0, peakVoices: 0, scheduling: [], log: []};

  function ensure() {
    if (context) return context;
    context = new Context({latencyHint: 'interactive'});
    master = context.createGain();
    master.gain.value = gain * 0.35;                  // headroom: sixteen voices at full velocity stay below the limiter
    limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
    analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;              // each reading is the current signal (diagnostics and checks)
    master.connect(limiter).connect(analyser).connect(context.destination);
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
    const level = (note.velocity / 127) ** 1.6;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, now);
    envelope.gain.exponentialRampToValueAtTime(level, now + AUDITION_LIMITS.attack);
    envelope.gain.setTargetAtTime(level * 0.55, now + AUDITION_LIMITS.attack, 0.35);
    const hz = frequency(note.key);
    const body = ctx.createOscillator(); body.type = 'triangle'; body.frequency.value = hz;
    const air = ctx.createOscillator(); air.type = 'sine'; air.frequency.value = hz * 2;
    const airGain = ctx.createGain(); airGain.gain.value = 0.18;
    body.connect(envelope); air.connect(airGain).connect(envelope); envelope.connect(master);
    body.start(now); air.start(now);
    const voice = {id: note.id, key: note.key, start: now, envelope, oscillators: [body, air], released: false};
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
