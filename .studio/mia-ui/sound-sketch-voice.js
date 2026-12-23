// SPDX-License-Identifier: GPL-3.0-or-later
import {pageContext} from './page-audio.js';
import {TIMING, harmonicLevels, noiseBand, pitchAt, soundingSeconds} from './sound-sketch-model.js';

export const VOICE = Object.freeze({gain: 0.5, glide: 0.015, fade: 0.02, clickBufferSeconds: 1, noiseSeconds: 2, tail: 0.05});

function periodicWave(context, sketch) {
  const levels = harmonicLevels(sketch);
  const real = new Float32Array(levels.length + 1), imag = new Float32Array(levels.length + 1);
  levels.forEach((level, n) => { imag[n + 1] = level; });
  return context.createPeriodicWave(real, imag);
}
function clickBuffer(context) {
  const buffer = context.createBuffer(1, Math.round(VOICE.clickBufferSeconds * context.sampleRate), context.sampleRate);
  const data = buffer.getChannelData(0), frames = Math.max(2, Math.round(TIMING.clickSeconds * context.sampleRate));
  for (let i = 0; i < frames; i++) data[i] = Math.sin((Math.PI * i) / frames) ** 2 * (i < frames / 2 ? 1 : -1);
  return buffer;
}
function noiseBuffer(context) {
  const buffer = context.createBuffer(1, Math.round(VOICE.noiseSeconds * context.sampleRate), context.sampleRate);
  const data = buffer.getChannelData(0);
  let s = 7;
  for (let i = 0; i < data.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; data[i] = s / 2 ** 31 - 1; }
  return buffer;
}

export function createSketchVoice({context: given = null, gain = VOICE.gain} = {}) {
  let context = null, output = null, analyser = null, buffers = null;
  let drone = null;
  const strikes = new Set();
  const stats = {strikes: 0, drones: 0, updates: 0};

  function open() {
    if (context) return context;
    context = given || pageContext();
    output = context.createGain(); output.gain.value = gain;
    analyser = context.createAnalyser(); analyser.fftSize = 2048;
    output.connect(analyser).connect(context.destination);
    buffers = {click: clickBuffer(context), noise: noiseBuffer(context)};
    return context;
  }
  const live = () => !('startRendering' in context);
  const resume = () => { if (live() && context.state === 'suspended') void context.resume(); };

  function noisePath(sketch, destination) {
    const source = context.createBufferSource(); source.buffer = buffers.noise; source.loop = true;
    const high = context.createBiquadFilter(); high.type = 'highpass';
    const low = context.createBiquadFilter(); low.type = 'lowpass';
    const level = context.createGain();
    source.connect(high).connect(low).connect(level).connect(destination);
    const set = (next, at, glide) => {
      const [floor, ceiling] = noiseBand(next);
      high.frequency.setTargetAtTime(floor, at, glide);
      low.frequency.setTargetAtTime(Math.max(ceiling, floor * 1.5), at, glide);
      level.gain.setTargetAtTime(next.noise, at, glide);
    };
    set(sketch, context.currentTime, 0.0001);
    return {source, set, nodes: [high, low, level]};
  }
  function tonePath(sketch, destination) {
    const source = context.createOscillator();
    source.setPeriodicWave(periodicWave(context, sketch));
    const level = context.createGain();
    source.connect(level).connect(destination);
    let shape = `${sketch.harmonics}/${sketch.brightness}`;
    const set = (next, at, glide) => {
      const wanted = `${next.harmonics}/${next.brightness}`;
      if (wanted !== shape) { source.setPeriodicWave(periodicWave(context, next)); shape = wanted; }
      source.frequency.setTargetAtTime(next.pitch, at, glide);
      level.gain.setTargetAtTime(1 - next.noise, at, glide);
    };
    source.frequency.value = sketch.pitch; level.gain.value = 1 - sketch.noise;
    return {source, set, nodes: [level]};
  }
  function clickPath(sketch, destination) {
    const source = context.createBufferSource(); source.buffer = buffers.click; source.loop = true;
    source.loopStart = 0; source.loopEnd = 1 / sketch.rate;
    source.connect(destination);
    return {source, set: next => { source.loopEnd = 1 / next.rate; }, nodes: []};
  }

  function end(voice, at) {
    voice.envelope.gain.cancelScheduledValues(at);
    voice.envelope.gain.setTargetAtTime(0, at, VOICE.fade / 4);
    for (const path of voice.paths) try { path.source.stop(at + VOICE.fade); } catch { /* already stopped */ }
    setTimeout(() => { voice.envelope.disconnect(); for (const path of voice.paths) for (const node of path.nodes) node.disconnect(); },
      Math.max(0, (at + VOICE.fade + VOICE.tail - context.currentTime) * 1000));
  }

  const api = {
    get context() { return context; },
    get analyser() { return analyser; },
    get droning() { return Boolean(drone); },
    get sounding() { return strikes.size + (drone ? 1 : 0); },
    stats,
    startDrone(sketch) {
      open(); resume();
      if (drone) api.stopDrone();
      const now = context.currentTime, envelope = context.createGain();
      envelope.gain.setValueAtTime(0, now);
      envelope.gain.linearRampToValueAtTime(sketch.level, now + VOICE.fade);
      envelope.connect(output);
      const paths = sketch.source === 'clicks' ? [clickPath(sketch, envelope)] : [tonePath(sketch, envelope), noisePath(sketch, envelope)];
      for (const path of paths) path.source.start(now);
      drone = {envelope, paths, source: sketch.source, sketch};
      stats.drones++;
    },
    updateDrone(sketch) {
      if (!drone) return;
      if (sketch.source !== drone.source) { api.startDrone(sketch); return; }
      const now = context.currentTime;
      for (const path of drone.paths) path.set(sketch, now, VOICE.glide);
      drone.envelope.gain.setTargetAtTime(sketch.level, now, VOICE.glide);
      drone.sketch = sketch;
      stats.updates++;
    },
    stopDrone() {
      if (!drone) return;
      end(drone, context.currentTime);
      drone = null;
    },
    strike(sketch, when = 0) {
      open(); resume();
      const at = Math.max(context.currentTime, when), seconds = soundingSeconds(sketch);
      const envelope = context.createGain();
      const decayFrom = at + sketch.attack + (sketch.hold ? TIMING.holdSeconds : 0);
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(sketch.level, at + sketch.attack);
      envelope.gain.setValueAtTime(sketch.level, decayFrom);
      envelope.gain.exponentialRampToValueAtTime(sketch.level * TIMING.silence + 1e-6, decayFrom + sketch.length);
      envelope.connect(output);
      const paths = sketch.source === 'clicks' ? [clickPath(sketch, envelope)] : [tonePath(sketch, envelope), noisePath(sketch, envelope)];
      if (sketch.source === 'tone' && sketch.drop > 0) {
        const frequency = paths[0].source.frequency;
        frequency.cancelScheduledValues(at);
        frequency.setValueAtTime(pitchAt(sketch, 0), at);
        frequency.exponentialRampToValueAtTime(sketch.pitch, at + TIMING.dropSeconds);
      }
      const voice = {envelope, paths, ends: at + seconds};
      for (const path of paths) { path.source.start(at); path.source.stop(at + seconds + VOICE.fade); }
      strikes.add(voice);
      paths[0].source.onended = () => {
        strikes.delete(voice);
        envelope.disconnect();
        for (const path of paths) for (const node of path.nodes) node.disconnect();
      };
      stats.strikes++;
      return {at, ends: voice.ends};
    },
    silence() {
      api.stopDrone();
      if (!context) return;
      for (const voice of strikes) end(voice, context.currentTime);
      strikes.clear();
    },
    dispose() {
      api.silence();
      if (output) { output.disconnect(); analyser.disconnect(); }
      context = null; output = null; analyser = null; buffers = null;
    },
  };
  return api;
}
