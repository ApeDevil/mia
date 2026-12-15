// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's sound: its loop runs on the page's one audio clock (page-audio.js) as a deck of the shared
// transport, so the transport's Play, Stop, volume and "one source at a time" apply to it as to every other source.
//
// Scheduling. A short timer looks BEAT_LIMITS.lookahead seconds ahead and starts each struck step on its exact frame
// of the audio clock; nothing runs per animation frame and nothing reaches the server while it plays. An edit while
// playing cancels the strokes not yet started and schedules the new rhythm from the next one. Stop fades every
// sounding stroke over BEAT_LIMITS.release and stops it, so nothing sounds or stays scheduled afterwards.
//
// A stroke sounds from its step until the end of its gate (the step and its holds), then fades: a rest is silence.
// A Sound Object stroke plays the object's checksummed preview; the click is Mia's metronome tone, one pitch per Ring.
//
// With the song (issue 135). The loop can sound over the song's current render: the render's passage under the cycle
// (from the loop's origin, through the Tempo Map) loops sample-accurately on the same clock and from the same origin
// as the strokes, at SONG_LEVEL so the strokes stay audible above it.
import {BEAT_LIMITS, phaseAt, scheduleWindow} from '/beat-maker-model.js';

export const CLICK_HZ = Object.freeze([1000, 1500, 750, 2000]);
const CLICK_SECONDS = 0.03;
export const SONG_LEVEL = 0.5;
const level = event => (event.velocity / 127) ** 2;

// Starts one stroke on `destination` at `when`; returns {stop(at), ends} or null.
export function strokeVoice(ctx, destination, event, when, sound) {
  const envelope = ctx.createGain();
  const peak = level(event) * (sound?.gain ?? 1);
  const gateEnd = when + event.gateSeconds;
  envelope.gain.setValueAtTime(peak, when);
  let source, natural;
  if (sound?.buffer) {
    source = ctx.createBufferSource();
    source.buffer = sound.buffer;
    natural = when + sound.buffer.duration;
  } else {
    source = ctx.createOscillator();
    source.frequency.value = CLICK_HZ[event.ring % CLICK_HZ.length];
    natural = when + CLICK_SECONDS;
    envelope.gain.exponentialRampToValueAtTime(Math.max(1e-4, peak * 1e-4), Math.min(natural, gateEnd));
  }
  const ends = Math.min(natural, gateEnd);
  if (sound?.buffer) {
    envelope.gain.setValueAtTime(peak, ends);
    envelope.gain.linearRampToValueAtTime(0, ends + BEAT_LIMITS.release);
  }
  source.connect(envelope);
  envelope.connect(destination);
  source.start(when);
  source.stop(ends + BEAT_LIMITS.release);
  const voice = {when, ends: ends + BEAT_LIMITS.release, source, envelope,
    stop(at) {
      if (at <= when) { try { source.stop(); } catch { /* not started */ } return; }
      envelope.gain.cancelScheduledValues(at);
      envelope.gain.setValueAtTime(envelope.gain.value, at);
      envelope.gain.linearRampToValueAtTime(0, at + BEAT_LIMITS.release);
      try { source.stop(at + BEAT_LIMITS.release); } catch { /* already stopping */ }
    }};
  source.onended = () => { envelope.disconnect(); voice.done = true; };
  return voice;
}

// The loop player. timing(): the current timing (beat-maker-model timingOf); sounds(ringIndex): {buffer, gain} or
// null for the click; song(): {buffer, start} (the render and the second of it where the loop starts) or null.
// Exposes a transport deck.
export function createBeatPlayer({context, timing, sounds, map, song = () => null, onState = () => {}, timer = globalThis}) {
  const ctx = context();
  const output = ctx.createGain();
  output.connect(ctx.destination);
  let origin = null, horizon = 0, interval = null, voices = [], position = 0, closed = false, under = null;
  const stats = {ticks: 0, scheduled: 0, cancelled: 0, maxWindow: 0, started: 0, stopped: 0, song: null};

  // The song's passage under the cycle, looping from the loop's origin; a cycle that passes the render's end plays
  // without it (a shorter song loop would drift against the strokes).
  function startSong(t) {
    const passage = song();
    if (!passage?.buffer || !(t.cycle.seconds > 0)) { stats.song = null; return; }
    const loopStart = passage.start, loopEnd = Math.min(passage.buffer.duration, passage.start + t.cycle.seconds);
    if (loopEnd < loopStart + t.cycle.seconds - 1e-6) { stats.song = {start: loopStart, end: loopEnd, playing: false}; return; }
    const source = ctx.createBufferSource(), level = ctx.createGain();
    source.buffer = passage.buffer;
    source.loop = true;
    source.loopStart = loopStart;
    source.loopEnd = loopStart + t.cycle.seconds;
    level.gain.value = SONG_LEVEL;
    source.connect(level).connect(output);
    const offset = loopStart + (position % t.cycle.seconds);
    source.start(origin + (position % t.cycle.seconds), offset);
    under = {source, level};
    stats.song = {start: loopStart, end: loopEnd, playing: true, at: origin + (position % t.cycle.seconds), offset};
  }
  function stopSong(at) {
    if (!under) return;
    const {source, level} = under;
    under = null;
    level.gain.setValueAtTime(level.gain.value, at);
    level.gain.linearRampToValueAtTime(0, at + BEAT_LIMITS.release);
    try { source.stop(at + BEAT_LIMITS.release); } catch { /* not started */ }
    source.onended = () => level.disconnect();
  }

  function tick() {
    if (origin === null) return;
    stats.ticks++;
    const now = ctx.currentTime, until = now + BEAT_LIMITS.lookahead;
    const due = scheduleWindow(timing(), origin, Math.max(horizon, now), until);
    stats.maxWindow = Math.max(stats.maxWindow, due.length);
    for (const event of due) {
      const voice = strokeVoice(ctx, output, event, event.at, sounds(event.ring));
      if (voice) { voice.event = event; voices.push(voice); stats.scheduled++; }
    }
    horizon = until;
    voices = voices.filter(v => !v.done && v.ends > now - 0.05);
  }
  function play() {
    if (closed || origin !== null) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = timing();
    // A short lead lets the first stroke start on its frame; the loop resumes where it was paused.
    origin = ctx.currentTime + 0.05 - (position % (t.cycle.seconds || 1));
    horizon = ctx.currentTime;
    startSong(t);
    tick();
    interval = timer.setInterval(tick, BEAT_LIMITS.interval * 1000);
    stats.started++;
    onState('playing');
  }
  function silence(at) {
    for (const voice of voices) voice.stop(at);
    stats.cancelled += voices.filter(v => v.when > at).length;
    voices = voices.filter(v => v.when <= at);
  }
  function pause({rewind = false} = {}) {
    if (origin === null) { if (rewind) position = 0; return; }
    const now = ctx.currentTime;
    position = rewind ? 0 : phaseAt(timing(), origin, now).seconds;
    timer.clearInterval(interval);
    interval = null;
    origin = null;
    silence(now);
    stopSong(now);
    stats.stopped++;
    onState('stopped');
  }
  // The rhythm changed: strokes that have not started yet are replaced by the new rhythm's.
  function edited() {
    if (origin === null) return;
    const now = ctx.currentTime;
    for (const voice of voices) if (voice.when > now) voice.stop(voice.when);
    stats.cancelled += voices.filter(v => v.when > now).length;
    voices = voices.filter(v => v.when <= now);
    horizon = now;
    tick();
  }
  const playing = () => origin !== null;
  const time = () => origin === null ? position : phaseAt(timing(), origin, ctx.currentTime).seconds;
  const deck = {
    get duration() { return timing().cycle.seconds; },
    stems: [],
    play, pause: () => pause(),
    seek: seconds => {
      const length = timing().cycle.seconds || 1, was = playing();
      if (was) pause();
      position = Math.max(0, Math.min(length, Number(seconds) || 0)) % length;
      if (was) play();
    },
    time, playing,
    volume: value => { output.gain.value = Number(value); },
    meters: () => ({master: 0, tracks: []}),
    scrubVoices: () => ({context: ctx, duration: timing().cycle.seconds, voices: []}),
    close: () => close(),
    probe: () => ({beatMaker: true}),
  };
  function close() {
    if (closed) return;
    pause({rewind: true});
    closed = true;
    const at = ctx.currentTime + BEAT_LIMITS.release * 2;
    timer.setTimeout(() => output.disconnect(), Math.ceil((at - ctx.currentTime) * 1000) + 30);
    onState('closed');
  }
  return {
    deck, play, stop: () => pause({rewind: true}), pause: () => pause(), edited, playing, time,
    phase: () => origin === null ? phaseAt(timing(), 0, position, map()) : phaseAt(timing(), origin, ctx.currentTime, map()),
    get closed() { return closed; },
    get origin() { return origin; },
    context: ctx,
    output,
    report: () => ({...stats, sounding: voices.filter(v => !v.done && v.ends > ctx.currentTime).length, pending: voices.filter(v => v.when > ctx.currentTime).length,
      timer: interval !== null, origin, position}),
  };
}

// The loop rendered offline through the same strokes, for checks and evidence: `passes` cycles from time 0.
export async function renderLoop(timing, {passes = 2, sampleRate = 48000, sounds = () => null, tail = 0.1, Context = globalThis.OfflineAudioContext} = {}) {
  const seconds = timing.cycle.seconds * passes + tail;
  const ctx = new Context(1, Math.ceil(seconds * sampleRate), sampleRate);
  for (const event of scheduleWindow(timing, 0, 0, timing.cycle.seconds * passes)) strokeVoice(ctx, ctx.destination, event, event.at, sounds(event.ring));
  return ctx.startRendering();
}
