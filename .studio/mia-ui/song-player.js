// SPDX-License-Identifier: GPL-3.0-or-later
// The song played live from its current revision: every Track's Events on its own Instrument, realized in
// this page by live-instrument.js (the qualified sampled subset, which covers graph percussion samples, and native
// Graph Instruments), scheduled ahead on the page's one audio clock and exposed as a deck of the shared transport.
// Audio Clips play their exact recordings on the same clock (song-recordings.js).
// Mix, Performances, Production and mastering are heard only in a render; nothing here writes or renders.
// Monitoring (Mute, Solo and a volume trim per Track) is temporary and page-local, as for the Stem monitor. A layer
// (the Beat Maker's draft loop) is scheduled on the same clock and windows as the song's Events, so it stays in sync
// through loops, seeks and edits; the Clips it replaces can be hidden so the backing never sounds twice.
// The metronome clicks every meter unit of the Tempo Map in the same windows, and a count-in sounds its clicks before
// the start without earlier music, so recording against the song (overdub.js) hears one clock.
import {ceilingCurve} from '/keyboard-audition.js';
import {createSoundLibrary} from '/live-instrument.js';
import {audibleOf, monitorGain} from '/mixing-model.js';
import {timeMap} from '/musical-time.js';
import {clickPlan} from '/overdub-model.js';
import {pageContext} from '/page-audio.js';
import {SONG_LIMITS, dueBetween, legAt, legShift, playEnd, playRange, rangeOf, recordingPlacements, songOf, songSeconds, songState, soundingBetween, startIn, timeline, windowsBetween} from '/song-model.js';
import {createRecordings, recordingVoice} from '/song-recordings.js';

export const SONG_LEVEL = 0.5;
const CUT = 0.003;
const FADE = 0.012;
const RAMP = 0.008;
const SAME = 0.001;
// The metronome's click: a sine at 1000 Hz (1500 Hz on the bar) starting at full level and decaying to 0.0001 in 30 ms,
// as click-worklet.js synthesizes it, at the level of the play-along metronome.
export const SONG_CLICK = Object.freeze({hz: 1000, accent: 1500, seconds: 0.03, floor: 0.0001, level: 0.32, quiet: 0.6});

const instrumentKey = (project, id) => `${id}|${JSON.stringify((project.instruments || []).find(item => item.id === id) || null)}`;

export function createSongPlayer({op, context = pageContext, timer = globalThis, onChange = () => {}}) {
  const library = createSoundLibrary({op, keep: SONG_LIMITS.instruments});
  const sounds = new Map();            // instrument key → {state, sound, reason, ms}
  const recordings = createRecordings();
  let placements = [], recordingVoices = [];
  let ctx = null, output = null, bus = null, layerBus = null, clickBus = null, clickSounds = null, signal = null, tracks = new Map();
  let metronome = false, clicks = [], clickVoices = [], countIn = null;
  let monitor = {}, hidden = new Set(), layers = [], layerVoices = [], readings = null;
  let detail = null, song = null, map = null, events = [], status = songState({v2: false, tracks: []});
  // Playing: `begun` is the audio-clock time of Play, `start` the song seconds it started from, `plan` what Play covers
  // (the song or the selection, looping or not); `horizon` is the elapsed time scheduled so far.
  let begun = null, start = 0, plan = null, position = 0, horizon = 0, interval = null, voices = [], wanted = false, volume = 1, preparing = null;
  let range = {mode: 'song', range: null, loop: false};
  const stats = {loads: 0, updates: 0, scheduled: 0, layered: 0, clicked: 0, counted: 0, cancelled: 0, started: 0, stopped: 0, ended: 0, prepared: 0, log: [],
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
    layerBus = ctx.createGain();
    layerBus.connect(ceiling);
    clickBus = ctx.createGain();
    clickBus.gain.value = SONG_CLICK.level;
    clickBus.connect(ceiling);
    signal = ceiling;
    return ctx;
  }
  // Each Track's authored gain and pan, then its temporary monitor gain and a level tap; its effects, bus and
  // expression are heard in a render.
  function trackNode(id) {
    if (!tracks.has(id)) {
      const gain = graph().createGain(), pan = ctx.createStereoPanner(), trim = ctx.createGain(), meter = ctx.createAnalyser();
      meter.fftSize = 512;
      if (song.recorded.some(track => track.id === id)) Object.assign(gain, {channelCount: 2, channelCountMode: 'explicit'});
      gain.connect(pan).connect(trim).connect(bus);
      trim.connect(meter);
      trim.gain.value = monitorGain(monitor, id);
      tracks.set(id, {gain, pan, trim, meter});
      mixTrack(id);
    }
    return tracks.get(id).gain;
  }
  function applyMonitor() {
    if (!ctx) return;
    for (const [id, node] of tracks) node.trim.gain.setTargetAtTime(monitorGain(monitor, id), ctx.currentTime, RAMP);
  }
  function level(meter) {
    readings ??= new Float32Array(meter.fftSize);
    meter.getFloatTimeDomainData(readings);
    let largest = 0;
    for (const sample of readings) largest = Math.max(largest, Math.abs(sample));
    return largest;
  }
  function mixTrack(id) {
    const node = tracks.get(id), track = [...(detail?.project.tracks || []), ...(detail?.project.audio_tracks || [])].find(item => item.id === id);
    if (!node || !track) return;
    node.gain.gain.value = 10 ** ((track.gain_db ?? 0) / 20);
    node.pan.pan.value = track.pan ?? 0;
  }

  const soundOf = track => track.instrument && sounds.get(instrumentKey(detail.project, track.instrument));
  function trackSounds() {
    return new Map([...song.tracks.map(track => {
      const entry = soundOf(track);
      return [track.id, entry ? {state: entry.state, reason: entry.reason} : {state: track.instrument ? 'preparing' : 'unavailable'}];
    }), ...song.recorded.map(track => [track.id, recordings.stateOf(detail.project.id, track.clips)])]);
  }
  function rebuild() {
    for (const id of tracks.keys()) mixTrack(id);
    status = songState(song, trackSounds());
    events = timeline(song, beat => map.seconds(beat), status.playable).slice(0, SONG_LIMITS.events);
    placements = recordingPlacements(song, map, detail.project.sample_rate, status.playable);
    clicks = song.beats > 0 ? clickPlan(map, 0, song.beats).map(item => ({at: item.seconds, accent: item.accent, beat: item.beat})) : [];
  }
  function clickBuffer(accent) {
    clickSounds ??= new Map();
    if (!clickSounds.has(accent)) {
      const rate = ctx.sampleRate, frames = Math.ceil(SONG_CLICK.seconds * rate), buffer = ctx.createBuffer(1, frames, rate), data = buffer.getChannelData(0);
      const hz = accent ? SONG_CLICK.accent : SONG_CLICK.hz, level = accent ? 1 : SONG_CLICK.quiet, decay = Math.log(SONG_CLICK.floor) / frames;
      for (let i = 0; i < frames; i++) data[i] = level * Math.exp(decay * i) * Math.sin(2 * Math.PI * hz * i / rate);
      clickSounds.set(accent, buffer);
    }
    return clickSounds.get(accent);
  }
  function click(when, accent) {
    const source = ctx.createBufferSource();
    source.buffer = clickBuffer(accent);
    source.connect(clickBus);
    source.start(when);
    clickVoices.push({when, source, ends: when + SONG_CLICK.seconds});
  }

  // Prepares, one at a time, the Instrument of every Track with Events that has no sound yet for its exact definition.
  async function prepareAll() {
    if (preparing) return preparing;
    preparing = (async () => {
      for (;;) {
        const project = detail?.project, track = song?.tracks.find(item => item.events.length && item.instrument && !soundOf(item));
        if (!track) {
          if (!project || !await recordings.openNext(project.id, song.recorded.flatMap(item => item.clips))) break;
          if (detail) { rebuild(); reschedule(); onChange(); }
          continue;
        }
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
    const started = performance.now(), before = map, playing = begun !== null;
    const beat = playing && before ? before.beats(elapsedSong()) : null;
    detail = next;
    song = songOf(next.project);
    map = timeMap(next.project);
    rebuild();
    if (first) { stats.loads++; position = 0; monitor = {}; hidden = new Set(); applyMonitor(); recordings.keepOnly(next.project.id); } else stats.updates++;
    if (playing && beat !== null) {
      replan(map.seconds(beat));
      stats.lastUpdate = {revision: next.revision, ms: performance.now() - started, at: ctx.currentTime, beat};
    } else if (position > duration()) position = 0;
    void prepareAll();
    onChange();
    return status;
  }

  function duration() { return map && song ? map.seconds(song.beats) : 0; }
  const planNow = () => playRange(map, song.beats, {...range, range: range.range && rangeOf(range.range.start, range.range.end, song.beats)});
  const elapsedSong = () => songSeconds(plan, start, ctx.currentTime - begun);
  // Restarts the schedule at song seconds `at` from now, keeping what already sounds (see reschedule).
  function replan(at) {
    plan = planNow();
    start = startIn(Math.min(at, duration()), plan);
    begun = ctx.currentTime;
    reschedule();
  }
  function schedule(e1, e2) {
    for (const window of windowsBetween(plan, start, e1, e2)) scheduleWindow(window);
  }
  // A recording lasts longer than a window: it is entered once, where the window finds it, and stops at its end or
  // where the leg ends. An edit keeps what already sounds unchanged at the same place.
  const legEndOf = placement => Math.min(placement.end, plan.to);
  const sameSound = (voice, placement, zero) => Math.abs(voice.zero - zero) < SAME && Math.abs(voice.stop - zero - legEndOf(placement)) < SAME
    && JSON.stringify(voice.placement) === JSON.stringify(placement);
  function scheduleRecordings({from, until, shift, leg}) {
    const zero = begun + shift;
    for (const placement of soundingBetween(placements, from, until)) {
      if (recordingVoices.some(voice => sameSound(voice, placement, zero))) continue;
      const enter = Math.max(placement.at, from), stop = zero + legEndOf(placement);
      if (stop <= zero + enter) continue;
      const voice = recordingVoice(ctx, trackNode(placement.track), placement, recordings.bufferOf(detail.project.id, placement),
        {when: zero + enter, into: enter - placement.at, stop, fade: FADE});
      recordingVoices.push({...voice, zero, stop, placement});
      stats.scheduled++;
      if (stats.log.length < 4000) stats.log.push({id: `audio:${placement.clip}`, at: enter, when: zero + enter, leg, revision: detail.revision, track: placement.track});
    }
  }
  function replaceRecordings(cut) {
    const [here] = windowsBetween(plan, start, horizon, horizon + 1e-6);
    const wanted = here ? soundingBetween(placements, here.from, here.until) : [];
    recordingVoices = recordingVoices.filter(voice => {
      if (voice.when >= cut) { voice.disconnect(); stats.cancelled++; return false; }
      if (wanted.some(placement => sameSound(voice, placement, begun + here.shift))) return true;
      voice.cut(cut, FADE);
      return false;
    });
  }
  function scheduleWindow({from, until, shift, leg}) {
    scheduleRecordings({from, until, shift, leg});
    for (const event of dueBetween(events, from, until)) {
      if (hidden.has(event.clip)) continue;
      const track = song.tracks.find(item => item.id === event.track), entry = soundOf(track);
      if (entry?.state !== 'ready') continue;
      const when = begun + shift + event.at, length = Math.max(0.001, event.end - event.at);
      const voice = entry.sound.voice(ctx, trackNode(event.track), {key: event.key, velocity: event.velocity, onset: when, end: when + length}, when);
      if (!voice) continue;
      voice.release(when + length);
      if (voice.ending == null) voice.stopAt(voice.ends);
      voices.push({id: event.id, when, voice, revision: detail.revision});
      stats.scheduled++;
      if (stats.log.length < 4000) stats.log.push({id: event.id, at: event.at, when, leg, revision: detail.revision, key: event.key, track: event.track});
    }
    if (metronome) for (const item of dueBetween(clicks, from, until)) {
      click(begun + shift + item.at, item.accent);
      stats.clicked++;
      if (stats.log.length < 4000) stats.log.push({id: `click:${item.beat}`, at: item.at, when: begun + shift + item.at, leg, revision: detail.revision, click: item.accent ? 'bar' : 'beat'});
    }
    for (const layer of layers) for (const event of layer.due(from, until)) {
      const when = begun + shift + event.at, voice = layer.sound(ctx, layerBus, event, when);
      if (!voice) continue;
      layerVoices.push({when, voice});
      stats.layered++;
      if (stats.log.length < 4000) stats.log.push({id: `layer:${layer.id}:${event.id ?? ''}`, at: event.at, when, leg, revision: detail.revision, layer: layer.id});
    }
  }
  function tick() {
    if (begun === null) return;
    const now = ctx.currentTime, elapsed = now - begun, end = playEnd(plan, start);
    const until = Math.min(end + 1e-6, elapsed + SONG_LIMITS.lookahead);
    if (until > horizon) { schedule(horizon, until); horizon = until; }
    voices = voices.filter(item => {
      const done = item.voice.ending != null && item.voice.ending < now - 0.05;
      if (done) item.voice.disconnect();
      return !done;
    });
    recordingVoices = recordingVoices.filter(item => item.stop > now - 0.05);
    layerVoices = layerVoices.filter(item => !item.voice.done && item.voice.ends > now - 0.05);
    clickVoices = clickVoices.filter(item => item.ends > now - 0.05);
    if (elapsed >= end) finish();
  }
  // Every Event not yet started is replaced from the current moment: kept voices started before the cut, scheduled
  // ones start at or after it, so no Event sounds twice and none of an earlier revision sounds after an edit.
  function reschedule() {
    if (begun === null) return;
    const cut = ctx.currentTime + CUT;
    for (const item of voices) if (item.when >= cut) { item.voice.disconnect(); item.cancelled = true; stats.cancelled++; }
    voices = voices.filter(item => !item.cancelled);
    for (const item of layerVoices) if (item.when >= cut) { item.voice.stop(item.when); item.cancelled = true; stats.cancelled++; }
    layerVoices = layerVoices.filter(item => !item.cancelled);
    for (const item of clickVoices) if (item.when >= cut && !item.counting) { stopClick(item); item.cancelled = true; }
    clickVoices = clickVoices.filter(item => !item.cancelled);
    horizon = Math.max(0, cut - begun);
    replaceRecordings(cut);
    tick();
  }
  function silence(at) {
    for (const item of voices) {
      if (item.when >= at) item.voice.disconnect();
      else item.voice.cut(at, FADE);
    }
    voices = [];
    for (const voice of recordingVoices) {
      if (voice.when >= at) voice.disconnect();
      else voice.cut(at, FADE);
    }
    recordingVoices = [];
    for (const item of layerVoices) item.voice.stop(Math.max(at, item.when));
    layerVoices = [];
    for (const item of clickVoices) stopClick(item);
    clickVoices = [];
  }
  function stopClick(item) {
    try { item.source.stop(); } catch { /* not started */ }
    item.source.disconnect();
  }
  // A seek or a new range moves what the song plays under a layer: a layer that depends on the position is told.
  function moveLayers() {
    for (const layer of layers) layer.moved?.();
  }
  // Layers sound only while the song plays: stopping it ends them, and each layer is told.
  function endLayers() {
    const ended = layers;
    layers = [];
    for (const layer of ended) layer.ended?.();
  }

  // count: {seconds, clicks: [{offset (seconds before the start, negative), accent}]} sounds before the start; the
  // song's first sample then lies `count.seconds` later. Returns the audio-clock time at which the start is rendered.
  function begin(count = null) {
    graph();
    if (ctx.state === 'suspended') void ctx.resume();
    const requested = performance.now();
    plan = planNow();
    start = startIn(position, plan);
    begun = ctx.currentTime + SONG_LIMITS.lead + (count?.seconds || 0);
    horizon = 0;
    countIn = count?.seconds ? {seconds: count.seconds, clicks: count.clicks.length, at: begun} : null;
    for (const item of count?.clicks || []) {
      click(begun + item.offset, item.accent);
      clickVoices.at(-1).counting = true;
      stats.counted++;
      if (stats.log.length < 4000) stats.log.push({id: `count:${stats.counted}`, at: start + item.offset, when: begun + item.offset, leg: -1, revision: detail.revision, click: 'count-in'});
    }
    tick();
    interval = timer.setInterval(tick, SONG_LIMITS.interval * 1000);
    stats.started++;
    stats.startup = {ms: performance.now() - requested, lead: SONG_LIMITS.lead, output: ctx.outputLatency || ctx.baseLatency || 0};
    onChange();
    return begun;
  }
  function play() {
    if (begun !== null || !detail) return;
    if (status.state === 'preparing') { wanted = true; void prepareAll().then(() => { if (wanted && begun === null) { wanted = false; play(); } }); onChange(); return; }
    if (!(duration() > 0) || ['legacy', 'unsupported'].includes(status.state)) return;
    if (position >= duration() - 1e-6) position = 0;
    begin();
  }
  function pause({rewind = false} = {}) {
    wanted = false;
    if (begun === null) { if (rewind) position = 0; onChange(); return; }
    const now = ctx.currentTime;
    position = rewind ? 0 : Math.max(0, Math.min(duration(), elapsedSong()));
    timer.clearInterval(interval);
    interval = null;
    begun = null;
    silence(now);
    endLayers();
    stats.stopped++;
    onChange();
  }
  // The end of what Play covers: the song returns to its start, a selection to the selection's start.
  function finish() {
    timer.clearInterval(interval);
    interval = null;
    begun = null;
    position = plan?.mode === 'selection' ? plan.from : 0;
    voices = voices.filter(item => item.voice.ending == null || item.voice.ending > ctx.currentTime);
    endLayers();
    stats.ended++;
    onChange();
  }
  // Starts the song from `at` song seconds after an optional count-in, for recording against it: nothing else may be
  // playing, the instruments must be ready. Returns the audio-clock time at which `at` is rendered, or null.
  function playFrom(at, count = null) {
    if (begun !== null || !detail || status.state === 'preparing' || !(duration() > 0) || ['legacy', 'unsupported'].includes(status.state)) return null;
    wanted = false;
    position = Math.max(0, Math.min(duration(), Number(at) || 0));
    return begin(count);
  }
  function seek(seconds) {
    if (begun !== null) moveLayers();
    const was = begun !== null, kept = layers;
    if (was) { layers = []; pause(); layers = kept; }
    position = Math.max(0, Math.min(duration(), Number(seconds) || 0));
    if (was) begin();
    onChange();
  }

  // Temporary monitoring: changes {mute, solo, volume} of one Track, at once and with a short ramp.
  function controls(id, changes) {
    monitor = {...monitor, [id]: {...(monitor[id] || {}), ...changes}};
    applyMonitor();
    onChange();
  }
  // Replaces every monitor setting at once (restoring a mix, or isolating several Tracks together).
  function setMonitor(next) {
    monitor = JSON.parse(JSON.stringify(next || {}));
    applyMonitor();
    onChange();
  }
  // The Clips whose Events do not sound (the ones a layer replaces), from the next unstarted Event on.
  function hide(clips) {
    const next = new Set(clips || []);
    if (next.size === hidden.size && [...next].every(id => hidden.has(id))) return;
    hidden = next;
    reschedule();
  }
  // A layer: {id, due(from, until) → [{at, id}], sound(ctx, destination, event, when) → {stop(at), ends, done},
  // ended()}. It sounds while the song plays and ends when it stops; edits call relayer().
  function addLayer(layer) {
    layers = [...layers.filter(item => item.id !== layer.id), layer];
    reschedule();
  }
  function removeLayer(id) {
    if (!layers.some(item => item.id === id)) return;
    layers = layers.filter(item => item.id !== id);
    if (begun !== null) reschedule();
  }
  // What Play covers: {mode: 'song' | 'selection', range: {start, end} in beats or null, loop}. While playing, the
  // new choice applies from the current position at once.
  function setRange(next) {
    const chosen = {mode: next.mode === 'selection' && next.range ? 'selection' : 'song', range: next.range || null, loop: Boolean(next.loop)};
    if (JSON.stringify(chosen) === JSON.stringify(range)) return;
    range = chosen;
    if (begun !== null) moveLayers();
    if (begun !== null && map) replan(elapsedSong());
    onChange();
  }

  // The metronome on the song: on or off at once, from the next unscheduled click.
  function setMetronome(on) {
    if (Boolean(on) === metronome) return;
    metronome = Boolean(on);
    reschedule();
    onChange();
  }

  const playing = () => begun !== null;
  const time = () => begun === null ? position : Math.max(0, Math.min(duration(), elapsedSong()));
  // The audio-clock time at which the song's zero lies for the leg playing now (the first leg's, before Play sounds).
  const origin = () => begun === null ? null : begun + legShift(plan, start, legAt(plan, start, Math.max(0, ctx.currentTime - begun)));
  const report = () => ({project: detail?.project.id ?? null, revision: detail?.revision ?? null, number: detail?.project.revision ?? null,
    state: status.state, text: status.text, silent: status.silent, playable: [...status.playable], events: events.length, recordings: placements.length, recordingVoices: recordingVoices.length, wanted,
    playing: playing(), origin: origin(), begun, start, plan, range, leg: begun === null ? null : legAt(plan, start, Math.max(0, ctx.currentTime - begun)),
    position, horizon, duration: duration(),
    pending: voices.filter(item => item.when > (ctx?.currentTime ?? 0)).length, voices: voices.length,
    monitor: JSON.parse(JSON.stringify(monitor)), hidden: [...hidden], layers: layers.map(item => item.id),
    layerPending: layerVoices.filter(item => item.when > (ctx?.currentTime ?? 0)).length, layerVoices: layerVoices.length, layered: stats.layered,
    metronome, clicks: clicks.length, clicked: stats.clicked, counted: stats.counted, countIn,
    sounds: [...sounds.entries()].map(([key, entry]) => ({instrument: key.split('|')[0], state: entry.state, reason: entry.reason ?? null, ms: entry.ms ?? null,
      identity: entry.sound?.identity?.key ?? null, family: entry.sound?.family ?? null})),
    scheduled: stats.scheduled, cancelled: stats.cancelled, started: stats.started, stopped: stats.stopped, ended: stats.ended,
    loads: stats.loads, updates: stats.updates, prepared: stats.prepared, lastUpdate: stats.lastUpdate, startup: stats.startup});

  const deck = {
    get duration() { return duration(); },
    get stems() { return [...tracks.keys()].map(id => ({id})); },
    play, pause: () => pause(), seek, time, playing,
    volume: value => { volume = Number(value); if (output) output.gain.value = volume; },
    meters: () => ({master: 0, tracks: [...tracks].map(([id, node]) => [id, level(node.meter)])}),
    scrubVoices: () => ({context: graph(), duration: duration(), voices: []}),
    close: () => pause({rewind: true}),
    probe: () => ({song: true, ...report()}),
  };
  return {
    deck, load, play, playFrom, pause: () => pause(), stop: () => pause({rewind: true}), seek, setRange, playing, time, duration, report,
    setMetronome, get metronome() { return metronome; },
    controls, setMonitor, hide, addLayer, removeLayer, relayer: () => reschedule(),
    monitor: () => JSON.parse(JSON.stringify(monitor)),
    audible: id => audibleOf(monitor, id),
    tracks: () => song ? [...song.tracks, ...song.recorded].map(track => track.id) : [],
    get detail() { return detail; },
    get status() { return status; },
    get wanted() { return wanted; },
    get signal() { return graph(), signal; },
    get context() { return graph(); },
    log: () => stats.log.slice(),
    dispose() { pause({rewind: true}); library.dispose(); recordings.dispose(); sounds.clear(); },
  };
}
