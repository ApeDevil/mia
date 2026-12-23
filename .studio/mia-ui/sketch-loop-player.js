// SPDX-License-Identifier: GPL-3.0-or-later
import {pageContext} from '/page-audio.js';
import {VELOCITY, phaseAt} from '/beat-maker-model.js';
import {createBeatPlayer, strokeVoice} from '/beat-maker-audio.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {soundingSeconds} from '/sound-sketch-model.js';

const RENDER_TAIL = 0.03;
const CHANNELS = 1;
const SLIDE = Object.freeze({level: 0.4, edge: 0.03});

function renderSlide({from, to, seconds}, sampleRate) {
  const offline = new OfflineAudioContext(CHANNELS, Math.ceil(seconds * sampleRate), sampleRate);
  const tone = offline.createOscillator(), level = offline.createGain();
  tone.type = 'triangle';
  tone.frequency.setValueAtTime(from, 0);
  tone.frequency.exponentialRampToValueAtTime(to, seconds);
  level.gain.setValueAtTime(0, 0);
  level.gain.linearRampToValueAtTime(SLIDE.level, SLIDE.edge);
  level.gain.setValueAtTime(SLIDE.level, seconds - SLIDE.edge);
  level.gain.linearRampToValueAtTime(0, seconds);
  tone.connect(level).connect(offline.destination);
  tone.start();
  return offline.startRendering();
}
function renderSketch(sketch, sampleRate) {
  const offline = new OfflineAudioContext(CHANNELS, Math.ceil((soundingSeconds(sketch) + RENDER_TAIL) * sampleRate), sampleRate);
  createSketchVoice({context: offline, gain: 1}).strike(sketch);
  return offline.startRendering();
}
const renderVoice = (voice, sampleRate) => (voice.slide ? renderSlide(voice.slide, sampleRate) : renderSketch(voice, sampleRate));

export function createSketchLoopPlayer({voicesOf, timingOf, gain = 0.5, onState = () => {}}) {
  const buffers = new Map();
  let player = null, analyser = null, material = null, voices = [], timing = null, request = 0, rounds = Infinity;
  const bufferOf = voice => buffers.get(JSON.stringify(voice));

  function use(next) {
    const base = timingOf(next);
    material = next;
    voices = voicesOf(next);
    timing = {...base, events: base.events.map(e => (e.rings ? {...e, gateSeconds: Math.max(e.gateSeconds, bufferOf(voices[e.ring])?.duration || 0)} : e))};
  }
  async function prepare(wanted) {
    const {sampleRate} = pageContext();
    await Promise.all(wanted.map(async voice => { if (!bufferOf(voice)) buffers.set(JSON.stringify(voice), await renderVoice(voice, sampleRate)); }));
  }
  function open() {
    if (player) return;
    player = createBeatPlayer({context: pageContext, timing: () => timing, map: () => null, onState, skip: event => event.pass >= rounds,
      sounds: index => ({buffer: bufferOf(voices[index]), gain: 1})});
    player.deck.volume(gain);
    analyser = player.context.createAnalyser(); analyser.fftSize = 2048;
    player.output.connect(analyser);
  }
  async function play(next, {times = Infinity} = {}) {
    const turn = ++request;
    player?.stop();
    await prepare(voicesOf(next));
    if (turn !== request) return false;
    use(next); open();
    rounds = times;
    player.play();
    return true;
  }
  async function change(next) {
    if (!player?.playing()) return;
    const turn = request, wanted = voicesOf(next);
    if (!wanted.every(bufferOf)) await prepare(wanted);
    if (turn !== request || !player.playing()) return;
    if (next.tempo === material.tempo) { use(next); player.edited(); } else player.keepPhaseThrough(() => use(next));
  }
  async function tap(voice) {
    await prepare([voice]);
    open();
    const {context, output} = player, buffer = bufferOf(voice);
    if (context.state === 'suspended') void context.resume();
    strokeVoice(context, output, {ring: 0, velocity: VELOCITY.hit, gateSeconds: buffer.duration}, context.currentTime, {buffer, gain: 1});
  }
  function stop() { request++; player?.stop(); }

  return {
    play, change, tap, stop,
    get playing() { return Boolean(player?.playing()); },
    get cycleSeconds() { return timing?.cycle.seconds ?? 0; },
    get analyser() { return analyser; },
    phase: () => (player?.playing() ? player.phase() : phaseAt({cycle: {seconds: 0}}, 0, 0)),
    report: () => (player ? {...player.report(), playing: player.playing()} : {playing: false, scheduled: 0, sounding: 0, pending: 0, started: 0}),
    dispose() { stop(); player?.deck.close(); player = null; buffers.clear(); },
  };
}
