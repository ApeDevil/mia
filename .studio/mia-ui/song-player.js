// SPDX-License-Identifier: GPL-3.0-or-later
// The song played live from its current revision: every Track's Events on its own Instrument, realized in
// this page by live-instrument.js (the qualified sampled subset, which covers graph percussion samples, and native
// Graph Instruments), scheduled ahead on the page's one audio clock and exposed as a deck of the shared transport.
// Mix, Performances, Production and mastering are heard only in a render; nothing here writes or renders.
import {ceilingCurve} from '/keyboard-audition.js';
import {createSoundLibrary} from '/live-instrument.js';
import {timeMap} from '/musical-time.js';
import {pageContext} from '/page-audio.js';
import {SONG_LIMITS, dueBetween, songOf, songState, timeline} from '/song-model.js';

export const SONG_LEVEL = 0.5;
const CUT = 0.003;
const FADE = 0.012;

const instrumentKey = (project, id) => `${id}|${JSON.stringify((project.instruments || []).find(item => item.id === id) || null)}`;

export function createSongPlayer({op, context = pageContext, timer = globalThis, onChange = () => {}}) {
  const library = createSoundLibrary({op, keep: SONG_LIMITS.instruments});
  const sounds = new Map();            // instrument key → {state, sound, reason, ms}
  let ctx = null, output = null, bus = null, signal = null, tracks = new Map();
  let detail = null, song = null, map = null, events = [], status = songState({v2: false, tracks: []});
  let origin = null, position = 0, horizon = 0, interval = null, voices = [], wanted = false, volume = 1, preparing = null;
  const stats = {loads: 0, updates: 0, scheduled: 0, cancelled: 0, started: 0, stopped: 0, ended: 0, prepared: 0, log: [],
    lastUpdate: null, startup: null};

  function graph() {
    if (ctx) return ctx;
    ctx = context();
    output = ctx.createGain();
    output.gain.value = volume;
    const ceiling = ctx.createWaveShaper();
    ceiling.curve = ceilingCurve();
    ceiling.oversample = 'none';
    bus = ctx.createGain();
    bus.gain.value = SONG_LEVEL;
    bus.connect(ceiling).connect(output).connect(ctx.destination);
    signal = ceiling;
    return ctx;
  }
  // Each Track's authored gain and pan; its effects, bus and expression are heard in a render.
  function trackNode(id) {
    if (!tracks.has(id)) {
      const gain = graph().createGain(), pan = ctx.createStereoPanner();
      gain.connect(pan).connect(bus);
      tracks.set(id, {gain, pan});
      mixTrack(id);
    }
    return tracks.get(id).gain;
  }
  function mixTrack(id) {
    const node = tracks.get(id), track = detail?.project.tracks?.find(item => item.id === id);
    if (!node || !track) return;
    node.gain.gain.value = 10 ** ((track.gain_db ?? 0) / 20);
    node.pan.pan.value = track.pan ?? 0;
  }

  const soundOf = track => track.instrument && sounds.get(instrumentKey(detail.project, track.instrument));
  function trackSounds() {
    return new Map(song.tracks.map(track => {
      const entry = soundOf(track);
      return [track.id, entry ? {state: entry.state, reason: entry.reason} : {state: track.instrument ? 'preparing' : 'unavailable'}];
    }));
  }
  function rebuild() {
    for (const id of tracks.keys()) mixTrack(id);
    status = songState(song, trackSounds());
    events = timeline(song, beat => map.seconds(beat), status.playable).slice(0, SONG_LIMITS.events);
  }

  // Prepares, one at a time, the Instrument of every Track with Events that has no sound yet for its exact definition.
  async function prepareAll() {
    if (preparing) return preparing;
    preparing = (async () => {
      for (;;) {
        const project = detail?.project, track = song?.tracks.find(item => item.events.length && item.instrument && !soundOf(item));
        if (!track) break;
        const key = instrumentKey(project, track.instrument), started = performance.now();
        sounds.set(key, {state: 'preparing'});
        try {
          const {sound} = await library.prepare(project.id, {source: 'project', id: track.instrument, material: 'song'}, {context: graph()});
          sounds.set(key, {state: 'ready', sound, ms: performance.now() - started});
          stats.prepared++;
        } catch (error) {
          sounds.set(key, {state: 'unavailable', reason: error.name === 'AbortError' ? 'its preparation was cancelled' : error.message.replace(/^.* cannot be played live: /, '')});
        }
        library.pin([...sounds.values()].filter(entry => entry.sound).map(entry => entry.sound.identity.key));
        if (detail?.project === project) { rebuild(); reschedule(); onChange(); }
      }
    })().finally(() => { preparing = null; });
    return preparing;
  }

  // Opens a revision: the song, its timeline and the sounds it needs. While playing, the new revision replaces every
  // Event not yet started from this moment on, at the same musical position.
  function load(next) {
    const first = !detail || detail.project.id !== next.project.id;
    if (!first && detail.revision === next.revision) return status;
    const started = performance.now(), before = map, playing = origin !== null;
    const beat = playing && before ? before.beats(ctx.currentTime - origin) : null;
    detail = next;
    song = songOf(next.project);
    map = timeMap(next.project);
    rebuild();
    if (first) { stats.loads++; position = 0; } else stats.updates++;
    if (playing && beat !== null) {
      origin = ctx.currentTime - map.seconds(beat);
      reschedule();
      stats.lastUpdate = {revision: next.revision, ms: performance.now() - started, at: ctx.currentTime, beat};
    } else if (position > duration()) position = 0;
    void prepareAll();
    onChange();
    return status;
  }

  function duration() { return map && song ? map.seconds(song.beats) : 0; }
  function schedule(from, until) {
    for (const event of dueBetween(events, from, until)) {
      const track = song.tracks.find(item => item.id === event.track), entry = soundOf(track);
      if (entry?.state !== 'ready') continue;
      const when = origin + event.at, length = Math.max(0.001, event.end - event.at);
      const voice = entry.sound.voice(ctx, trackNode(event.track), {key: event.key, velocity: event.velocity, onset: when, end: when + length}, when);
      if (!voice) continue;
      voice.release(when + length);
      if (voice.ending == null) voice.stopAt(voice.ends);
      voices.push({id: event.id, when, voice, revision: detail.revision});
      stats.scheduled++;
      if (stats.log.length < 4000) stats.log.push({id: event.id, at: event.at, when, revision: detail.revision, key: event.key, track: event.track});
    }
  }
  function tick() {
    if (origin === null) return;
    const now = ctx.currentTime, songNow = now - origin, end = duration();
    const until = Math.min(end + 1e-6, songNow + SONG_LIMITS.lookahead);
    if (until > horizon) { schedule(horizon, until); horizon = until; }
    voices = voices.filter(item => {
      const done = item.voice.ending != null && item.voice.ending < now - 0.05;
      if (done) item.voice.disconnect();
      return !done;
    });
    if (songNow >= end) finish();
  }
  // Every Event not yet started is replaced from the current moment: kept voices started before the cut, scheduled
  // ones start at or after it, so no Event sounds twice and none of an earlier revision sounds after an edit.
  function reschedule() {
    if (origin === null) return;
    const cut = ctx.currentTime + CUT;
    for (const item of voices) if (item.when >= cut) { item.voice.disconnect(); item.cancelled = true; stats.cancelled++; }
    voices = voices.filter(item => !item.cancelled);
    horizon = cut - origin;
    tick();
  }
  function silence(at) {
    for (const item of voices) {
      if (item.when >= at) item.voice.disconnect();
      else item.voice.cut(at, FADE);
    }
    voices = [];
  }

  function start() {
    graph();
    if (ctx.state === 'suspended') void ctx.resume();
    const requested = performance.now();
    origin = ctx.currentTime + SONG_LIMITS.lead - position;
    horizon = position;
    tick();
    interval = timer.setInterval(tick, SONG_LIMITS.interval * 1000);
    stats.started++;
    stats.startup = {ms: performance.now() - requested, lead: SONG_LIMITS.lead, output: ctx.outputLatency || ctx.baseLatency || 0};
    onChange();
  }
  function play() {
    if (origin !== null || !detail) return;
    if (status.state === 'preparing') { wanted = true; void prepareAll().then(() => { if (wanted && origin === null) { wanted = false; play(); } }); onChange(); return; }
    if (!(duration() > 0) || ['legacy', 'unsupported'].includes(status.state)) return;
    if (position >= duration() - 1e-6) position = 0;
    start();
  }
  function pause({rewind = false} = {}) {
    wanted = false;
    if (origin === null) { if (rewind) position = 0; onChange(); return; }
    const now = ctx.currentTime;
    position = rewind ? 0 : Math.max(0, Math.min(duration(), now - origin));
    timer.clearInterval(interval);
    interval = null;
    origin = null;
    silence(now);
    stats.stopped++;
    onChange();
  }
  function finish() {
    timer.clearInterval(interval);
    interval = null;
    origin = null;
    position = 0;
    voices = voices.filter(item => item.voice.ending == null || item.voice.ending > ctx.currentTime);
    stats.ended++;
    onChange();
  }
  function seek(seconds) {
    const was = origin !== null;
    if (was) pause();
    position = Math.max(0, Math.min(duration(), Number(seconds) || 0));
    if (was) start();
    onChange();
  }

  const playing = () => origin !== null;
  const time = () => origin === null ? position : Math.max(0, Math.min(duration(), ctx.currentTime - origin));
  const report = () => ({project: detail?.project.id ?? null, revision: detail?.revision ?? null, number: detail?.project.revision ?? null,
    state: status.state, text: status.text, silent: status.silent, playable: [...status.playable], events: events.length, wanted,
    playing: playing(), origin, position, horizon, duration: duration(),
    pending: voices.filter(item => item.when > (ctx?.currentTime ?? 0)).length, voices: voices.length,
    sounds: [...sounds.entries()].map(([key, entry]) => ({instrument: key.split('|')[0], state: entry.state, reason: entry.reason ?? null, ms: entry.ms ?? null,
      identity: entry.sound?.identity?.key ?? null, family: entry.sound?.family ?? null})),
    scheduled: stats.scheduled, cancelled: stats.cancelled, started: stats.started, stopped: stats.stopped, ended: stats.ended,
    loads: stats.loads, updates: stats.updates, prepared: stats.prepared, lastUpdate: stats.lastUpdate, startup: stats.startup});

  const deck = {
    get duration() { return duration(); },
    stems: [],
    play, pause: () => pause(), seek, time, playing,
    volume: value => { volume = Number(value); if (output) output.gain.value = volume; },
    meters: () => ({master: 0, tracks: []}),
    scrubVoices: () => ({context: graph(), duration: duration(), voices: []}),
    close: () => pause({rewind: true}),
    probe: () => ({song: true, ...report()}),
  };
  return {
    deck, load, play, pause: () => pause(), stop: () => pause({rewind: true}), seek, playing, time, duration, report,
    get detail() { return detail; },
    get status() { return status; },
    get wanted() { return wanted; },
    get signal() { return graph(), signal; },
    get context() { return graph(); },
    log: () => stats.log.slice(),
    dispose() { pause({rewind: true}); library.dispose(); sounds.clear(); },
  };
}
