// SPDX-License-Identifier: GPL-3.0-or-later
import {pageContext} from '/page-audio.js';
import {VELOCITY, phaseAt} from '/beat-maker-model.js';
import {createBeatPlayer, strokeVoice} from '/beat-maker-audio.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {soundingSeconds} from '/sound-sketch-model.js';
import {sketchOfPart, timingOfBeat} from '/lesson-beat.js';

const RENDER_TAIL = 0.03;
const CHANNELS = 1;

async function renderSketch(sketch, sampleRate) {
  const offline = new OfflineAudioContext(CHANNELS, Math.ceil((soundingSeconds(sketch) + RENDER_TAIL) * sampleRate), sampleRate);
  createSketchVoice({context: offline, gain: 1}).strike(sketch);
  return offline.startRendering();
}

export function createLessonBeatPlayer({gain = 0.5, onState = () => {}} = {}) {
  const buffers = new Map();
  let player = null, analyser = null, beat = null, timing = null, request = 0, rounds = Infinity;
  const keyOf = part => JSON.stringify(sketchOfPart(part));
  const bufferOf = part => buffers.get(keyOf(part));

  function ringing(next) {
    const base = timingOfBeat(next);
    return {...base, events: base.events.map(e => ({...e, gateSeconds: Math.max(e.gateSeconds, bufferOf(next.parts[e.ring])?.duration || 0)}))};
  }
  function use(next) { beat = next; timing = ringing(next); }
  async function prepare(next) {
    const {sampleRate} = pageContext();
    await Promise.all(next.parts.map(async part => {
      const key = keyOf(part);
      if (!buffers.has(key)) buffers.set(key, await renderSketch(sketchOfPart(part), sampleRate));
    }));
  }
  function open() {
    if (player) return;
    player = createBeatPlayer({context: pageContext, timing: () => timing, map: () => null, onState, skip: event => event.pass >= rounds,
      sounds: index => ({buffer: bufferOf(beat.parts[index]), gain: 1})});
    player.deck.volume(gain);
    analyser = player.context.createAnalyser(); analyser.fftSize = 2048;
    player.output.connect(analyser);
  }
  async function play(next, {times = Infinity} = {}) {
    const turn = ++request;
    player?.stop();
    await prepare(next);
    if (turn !== request) return false;
    use(next); open();
    rounds = times;
    player.play();
    return true;
  }
  async function change(next) {
    if (!player?.playing()) return;
    const turn = request;
    if (!next.parts.every(bufferOf)) await prepare(next);
    if (turn !== request || !player.playing()) return;
    if (next.tempo === beat.tempo) { use(next); player.edited(); } else player.keepPhaseThrough(() => use(next));
  }
  async function tap(part) {
    const next = {parts: [part]};
    await prepare(next);
    open();
    const {context, output} = player, buffer = bufferOf(part);
    if (context.state === 'suspended') void context.resume();
    strokeVoice(context, output, {ring: 0, velocity: VELOCITY.hit, gateSeconds: buffer.duration}, context.currentTime, {buffer, gain: 1});
  }
  function stop() { request++; player?.stop(); }

  return {
    play, change, tap, stop,
    get playing() { return Boolean(player?.playing()); },
    get beat() { return beat; },
    get cycleSeconds() { return timing?.cycle.seconds ?? 0; },
    get analyser() { return analyser; },
    phase: () => (player?.playing() ? player.phase() : phaseAt({cycle: {seconds: 0}}, 0, 0)),
    report: () => (player ? {...player.report(), playing: player.playing()} : {playing: false, scheduled: 0, sounding: 0, pending: 0, started: 0}),
    dispose() { stop(); player?.deck.close(); player = null; buffers.clear(); },
  };
}
