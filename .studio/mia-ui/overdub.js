// SPDX-License-Identifier: GPL-3.0-or-later
// Synchronized keyboard overdubbing and loop practice (#66), in Arrangement's creative dock.
//
// One clock. While the artist plays along, the song (the current render, or the stem mix loaded in Review with its
// Mute, Solo and levels) and the metronome play in the Keyboard's own AudioContext, the one its live notes sound in.
// That player is loaded into the shared transport as its deck, so the transport, the arrangement playhead and the
// capture read the same clock and nothing else plays. Loading another source into the transport closes it.
//
// What is captured. A performed event is placed by what was audible when it happened: the browser's output timestamp
// pairs the context time being heard with performance time, so a key press maps to the song position the artist heard
// (overdub-model.js heardAt). Its playback time is measured from the moment the passage start became audible. The
// timing model (overdub-model.js) splits a looped capture into passes; the chosen pass becomes the Keyboard's capture
// at the passage start, where the existing editor, Instrument variations and the explicit, revision-checked Add take
// over. Nothing here writes the composition, renders, or makes a request while playing: the song is fetched and
// decoded once when the artist chooses Play along or Record, and released when they leave or choose Release.
//
// What is not claimed. Browser timing is measured (output timestamp, reported latencies, event handling); the delay of
// the keyboard hardware, its USB report and the audio device beyond what the browser reports is unknown. A placement
// adjustment moves captured notes by a stated number of milliseconds when the artist hears a constant offset.
//
// Voice (#67). With `input: 'microphone'` the same strip records the microphone instead of the keys. The song, the
// metronome and the microphone input then share one AudioContext that the creative dock owns (`clock`), so every
// captured frame has a position on the song's clock; the input is recorded on its own (never the song or the click)
// and never played back. Recording starts only on Record, after the browser granted the microphone and audio arrived.
// The result (the immutable take, the clock origin of the passage start and the latencies the browser reports) goes
// to `onVoice`; the dock derives the placed passes from it (overdub-model.js voicePasses).
import {escape, icon, preference, remember} from '/ui.js';
import {timeMap} from '/musical-time.js';
import {PCM_BUDGET} from '/transport.js';
import {createStemGraph} from '/stem-monitor.js';
import {renderPreview} from '/keyboard-audition.js';
import {timingKey} from '/keyboard-panel.js';
import {OVERDUB, VOICE, passageOf, clickPlan, countInPlan, songSeconds, splitPasses, defaultPass, heardAt, spread, voiceCompensation} from '/overdub-model.js';
import {TAKE_LIMIT_SECONDS, captureMessage, microphoneSupport, startCapture} from '/mic-capture.js';

const SCHEDULE = Object.freeze({every: 25, ahead: 0.2});     // metronome lookahead (ms timer, seconds ahead)
const CLICK = Object.freeze({hz: 1000, accent: 1500, seconds: 0.03, level: 0.32});
const round = value => Math.round(value * 1000) / 1000;
const ms = value => value == null ? '—' : `${value.toFixed(1)} ms`;
const clock = seconds => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;

// A static curve: identity up to 0.45, then a smooth knee that never exceeds 0.5.
function ceilingCurve(points = 4097) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1, a = Math.abs(x);
    const y = a <= 0.45 ? a : 0.45 + 0.05 * Math.tanh((a - 0.45) / 0.05);
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

// The player: song buffers (or stems through the stem monitor's own graph), the metronome and a safety limiter on one
// bus, in `ctx`. Positions are seconds of the render (the song); while playing, origin = {at: context time at which
// song position `song` is rendered}. A loop repeats [start, end) sample-accurately (AudioBufferSourceNode loop).
function createPlayer(ctx, {buffer = null, tracks = null, settings = {}, duration, clicks, volume, onEnded}) {
  const bus = ctx.createGain();
  bus.gain.value = volume;
  // A safety ceiling without delay: a compressor would hold the song back by its look-ahead (6 ms in Chromium) and so
  // shift what is heard against the clock. The curve passes the signal unchanged below 0.45 and bends it softly to at
  // most 0.5 (-6 dBFS); the Keyboard's own limiter does the same for the live notes, so together they stay within
  // full scale.
  const limiter = ctx.createWaveShaper();
  limiter.curve = ceilingCurve();
  limiter.oversample = 'none';
  const meter = ctx.createAnalyser();
  meter.fftSize = 2048;
  bus.connect(limiter).connect(meter).connect(ctx.destination);
  const metronome = ctx.createGain();
  metronome.gain.value = CLICK.level;
  metronome.connect(bus);
  let graph = null;
  if (tracks) {
    graph = createStemGraph(ctx, tracks, bus);
    graph.volume(1);
    for (const [id, value] of Object.entries(settings)) graph.controls(id, value);
  }
  let sources = [], origin = null, position = 0, loop = null, extra = [], timer = 0, scheduledUntil = 0, closed = false;
  let clicking = true, countIn = [], stopAt = Infinity;
  const nodes = new Set();
  const readings = new Float32Array(meter.fftSize);

  // The song position rendered at context time `c` (position before the start while counting in).
  function songAt(c) {
    if (!origin) return position;
    const elapsed = c - origin.at;
    if (elapsed < 0) return origin.song;
    if (!loop) return Math.min(duration, origin.song + elapsed);
    const length = loop.end - loop.start, into = origin.song - loop.start + elapsed;
    return loop.start + (into % length);
  }
  // Context-time intervals of [c0, c1) mapped to song intervals [s0, s1), split where a loop wraps.
  function intervals(c0, c1) {
    const out = [];
    let c = Math.max(c0, origin.at);
    while (c < c1 - 1e-9) {
      const s = songAt(c);
      const room = loop ? loop.end - s : duration - s;
      if (room <= 1e-9) { if (!loop) break; c += 1e-6; continue; }
      const span = Math.min(c1 - c, room);
      out.push({c, s0: s, s1: s + span});
      c += span;
    }
    return out;
  }
  function click(at, accent) {
    const osc = ctx.createOscillator(), env = ctx.createGain();
    osc.frequency.value = accent ? CLICK.accent : CLICK.hz;
    // The click starts at full level on its exact time (no attack ramp), then decays.
    env.gain.setValueAtTime(accent ? 1 : 0.6, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + CLICK.seconds);
    osc.connect(env).connect(metronome);
    osc.start(at); osc.stop(at + CLICK.seconds + 0.01);
    nodes.add(osc);
    osc.onended = () => { nodes.delete(osc); osc.disconnect(); env.disconnect(); };
  }
  function schedule() {
    if (!origin || closed) return;
    const now = ctx.currentTime, until = now + SCHEDULE.ahead;
    if (until > scheduledUntil) {
      for (const tick of countIn) if (tick.at >= scheduledUntil && tick.at < until && clicking) click(tick.at, tick.accent);
      if (clicking) for (const {c, s0, s1} of intervals(Math.max(scheduledUntil, now), until))
        for (const k of clicks) if (k.seconds >= s0 - 1e-9 && k.seconds < s1 - 1e-9) click(c + k.seconds - s0, k.accent);
      scheduledUntil = until;
    }
    // The end of the song (without a loop) or of a preview stops playback.
    if ((!loop && songAt(now) >= duration - 1e-6) || now >= stopAt) { pause(); onEnded?.(); }
  }
  function startSources(at, song) {
    const make = (b, destination, offset) => {
      const source = ctx.createBufferSource();
      source.buffer = b;
      if (loop) { source.loop = true; source.loopStart = loop.start; source.loopEnd = loop.end; }
      source.connect(destination);
      source.start(at, Math.max(0, Math.min(offset, b.duration)));
      sources.push(source);
    };
    if (graph) graph.start(at, song, loop);
    else if (buffer) make(buffer, bus, song);
    for (const item of extra) {
      const source = ctx.createBufferSource();
      source.buffer = item.buffer;
      source.connect(bus);
      source.start(at + Math.max(0, item.at - song), Math.max(0, song - item.at));
      sources.push(source);
    }
  }
  function stopSources() {
    for (const source of sources) { try { source.stop(); } catch { /* not started */ } source.disconnect(); }
    sources = [];
    graph?.stop();
  }
  // Starts playback at song position `at`, after an optional count-in ({seconds, clicks: [{offset, accent}]}).
  // Returns the context time at which position `at` is rendered.
  function play({at = position, count = null, until = Infinity, with: withExtra = []} = {}) {
    if (closed) return null;
    stopSources();
    if (ctx.state !== 'running') void ctx.resume();
    position = Math.max(0, Math.min(at, duration));
    if (loop && (position < loop.start || position >= loop.end)) position = loop.start;
    extra = withExtra;
    const start = ctx.currentTime + OVERDUB.lead + (count?.seconds || 0);
    origin = {at: start, song: position};
    countIn = (count?.clicks || []).map(k => ({at: start + k.offset, accent: k.accent}));
    stopAt = until;
    scheduledUntil = ctx.currentTime;
    startSources(start, position);
    clearInterval(timer);
    timer = setInterval(schedule, SCHEDULE.every);
    schedule();
    return start;
  }
  function pause() {
    if (!origin) return;
    position = songAt(ctx.currentTime);
    origin = null; countIn = []; extra = []; stopAt = Infinity;
    clearInterval(timer);
    stopSources();
    for (const osc of nodes) { try { osc.stop(); } catch { /* done */ } }
  }
  function level() {
    meter.getFloatTimeDomainData(readings);
    let most = 0;
    for (const v of readings) if (Math.abs(v) > most) most = Math.abs(v);
    return most;
  }
  return {
    ctx, duration, bus: limiter, songAt, play, pause, playing: () => Boolean(origin),
    origin: () => origin && {...origin},
    seek(value) { const playing = Boolean(origin); pause(); position = Math.max(0, Math.min(value, duration)); if (playing) play(); },
    setLoop(range) { const playing = Boolean(origin), at = playing ? songAt(ctx.currentTime) : position; pause(); loop = range; position = at; if (playing) play(); },
    get loop() { return loop; },
    setClicks(on) { clicking = on; },
    volume(value) { bus.gain.setTargetAtTime(value, ctx.currentTime, 0.008); },
    controls: (id, changes) => graph?.controls(id, changes),
    level,
    close() {
      if (closed) return;
      pause(); closed = true;
      graph?.close();
      for (const node of [bus, limiter, meter, metronome]) node.disconnect();
    },
  };
}

// op: Core operations. keyboard: the Keyboard panel (its AudioContext, taps and capture). transport: the shared
// transport. stems: {available(detail) → {name, revision} | null, take(detail) → {tracks, settings, name, revision,
// source, duration}} for the stem monitor's loaded set. anchor(): the insertion point (beats). onChange(): repaint.
// input: 'keyboard' (#66) or 'microphone' (#67). audioClock: {context(), release()} for the AudioContext everything plays
// in; the keys use the Keyboard's own. onVoice(result): a finished microphone capture. canRecord(): false while the
// dock asks whether an unkept take may be replaced.
export function createOverdub({op, keyboard, transport, stems = {available: () => null, take: () => null}, anchor = () => 0, onChange = () => {},
  input = 'keyboard', audioClock = null, onVoice = () => {}, canRecord = () => true}) {
  const voice = input === 'microphone';
  const audio = audioClock || {context: () => keyboard.audioContext(), release: () => {}};
  let detail = null, player = null, loaded = null, loading = null, message = '', host = null, level = 0, stopping = null, holding = false;
  // The clock is released once a voice take that is still being collected has its last audio.
  const releaseClock = () => { if (stopping) void stopping.finally(() => { if (!player && !capture && !loading) audio.release(); }); else audio.release(); };
  const saved = preference('overdub', {}) || {};
  let settings = {loop: Boolean(saved.loop), bars: [1, 2, 4, 8].includes(saved.bars) ? saved.bars : 2, countIn: OVERDUB.countIn.includes(saved.countIn) ? saved.countIn : 1,
    metronome: saved.metronome !== false, offset: Math.max(-OVERDUB.offset, Math.min(OVERDUB.offset, Number(saved.offset) || 0)), source: saved.source || ''};
  let capture = null;              // the running capture: {state, passage, start (context time), events, untap, alignment}
  const results = new Map();       // project → {passes, chosen, report, passage, sync}
  let preview = null;              // {state, error}
  const remembered = () => remember('overdub', settings);
  const projectId = () => detail?.project.id ?? null;
  const map = () => timeMap(detail.project);

  // ---- Sources ----------------------------------------------------------------------------------------------
  // What can accompany the keys, without a request: the current render, the stem set loaded in Review when it is
  // current, the newest retained render (only after its timing is checked, on an explicit choice), or the click.
  function choices() {
    if (!detail) return [];
    const list = [];
    const current = detail.current_candidate;
    const loadedStems = stems.available(detail);
    if (loadedStems) list.push({id: 'stems', label: `Stem mix · ${loadedStems.name}`, detail: 'The stems loaded in Review, with their Mute, Solo and levels'});
    if (current) list.push({id: 'render', label: 'Current render', detail: `Render of revision ${detail.project.revision}`});
    else if (detail.newest_render) list.push({id: 'outdated', label: `Newest render r${detail.newest_render.revision} (outdated)`, detail: 'Usable only when its timing matches this composition; checked when chosen'});
    list.push({id: 'click', label: 'Click only', detail: 'The metronome on the Tempo Map, without a render'});
    return list;
  }
  function sourceId() {
    const list = choices();
    return list.some(c => c.id === settings.source) ? settings.source : list[0]?.id || 'click';
  }
  const sourceKey = id => `${projectId()}|${detail.revision}|${id}|${id === 'stems' ? stems.available(detail)?.name : id === 'render' ? detail.current_candidate?.run || '' : id === 'outdated' ? detail.newest_render?.source : ''}`;

  async function fetchRender(candidate, signal) {
    const query = new URLSearchParams({project: projectId(), group: 'Masters', name: candidate.name, ...(candidate.run ? {archive: candidate.run} : {})});
    const response = await fetch('/audio?' + query, {signal});
    if (!response.ok) throw new Error('the render could not be read');
    const size = Number(response.headers.get('Content-Length') || 0);
    if (size > PCM_BUDGET) throw new Error('the render is too long for the decoded audio budget');
    const bytes = await response.arrayBuffer();
    const buffer = await audio.context().decodeAudioData(bytes);
    const decoded = buffer.length * buffer.numberOfChannels * 4;
    if (decoded > PCM_BUDGET) throw new Error('the render is too long for the decoded audio budget');
    return {buffer, bytes: decoded};
  }
  // Loads the chosen source into a player on the Keyboard's AudioContext and into the transport (an explicit action).
  async function load() {
    const id = sourceId(), key = sourceKey(id);
    if (loaded?.key === key && player) { ensureInTransport(); return loaded; }
    if (loading?.key === key) return loading.promise;
    release({quiet: true, keepClock: true});
    const controller = new AbortController();
    const project = projectId(), revision = detail.revision, p = detail.project;
    const promise = (async () => {
      const ctx = audio.context();
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      let buffer = null, tracks = null, mix = {}, source = revision, label = '', bytes = 0, status = 'exact', renderRevision = p.revision;
      if (id === 'render') {
        ({buffer, bytes} = await fetchRender(detail.current_candidate, controller.signal));
        label = 'Current render';
      } else if (id === 'outdated') {
        const newest = detail.newest_render;
        const timing = await op('playback_timing', {project_id: project, source: newest.source});
        if (timing.status !== 'compatible' && timing.status !== 'exact')
          throw new Error(timing.status === 'differs' ? `render r${newest.revision} has different timing from this composition; render the project to play along` : `the timing of render r${newest.revision} is unverified (${timing.reason || 'no reason given'}); render the project to play along`);
        ({buffer, bytes} = await fetchRender(newest, controller.signal));
        source = newest.source; status = timing.status; renderRevision = newest.revision;
        label = `Render r${newest.revision} · outdated, same timing`;
      } else if (id === 'stems') {
        const taken = stems.take(detail);
        if (!taken) throw new Error('the stem set is no longer loaded or no longer current');
        ({tracks, settings: mix, source} = taken);
        bytes = taken.bytes || 0; renderRevision = taken.revision;
        label = `Stem mix · ${taken.name}`;
      } else label = 'Click only';
      if (controller.signal.aborted || projectId() !== project) throw new DOMException('Superseded', 'AbortError');
      const songEnd = map().seconds(Math.max(p.beats, 1));
      // The click alone runs a bar past the arrangement; for a voice take it also covers a whole take from the insertion
      // point, so an empty or short project still has a click to sing against.
      const clickEnd = Math.max(songEnd + 60 / map().tempoAt(p.beats) * 4, voice ? map().seconds(anchor()) + TAKE_LIMIT_SECONDS + 1 : 0);
      const duration = buffer ? buffer.duration : tracks ? Math.min(...tracks.map(t => t.buffer.duration)) : clickEnd;
      const clicks = clickPlan(map(), 0, map().beats(duration));
      player = createPlayer(ctx, {buffer, tracks, settings: mix, duration, clicks, volume: Number(document.getElementById('volume')?.value ?? 0.18), onEnded: ended});
      player.setClicks(settings.metronome || id === 'click');
      loaded = {key, id, label, source, revision, status, renderRevision, bytes, duration, project, timing: timingKey(p)};
      ensureInTransport();
      message = `${label} is ready: ${bytes ? `${(bytes / 2 ** 20).toFixed(1)} MiB decoded · ` : ''}${clock(duration)}. ${voice ? 'It plays in the audio clock the microphone records in.' : "It plays in the Keyboard's audio clock."}`;
      return loaded;
    })();
    loading = {key, promise, controller};
    paint();
    try { return await promise; }
    catch (error) { if (error.name !== 'AbortError') message = `The song is not ready: ${error.message}. Nothing else plays in its place.`; release({quiet: true}); throw error; }
    finally { if (loading?.promise === promise) loading = null; paint(); }
  }
  // The transport's deck: the shared transport, playhead and Stop control this player.
  function ensureInTransport() {
    if (!player || transport.deckProbe?.()?.overdub === loaded?.key) return;
    const deck = {
      duration: player.duration, stems: [], bytes: loaded.bytes, headroom: 1,
      play: () => { if (capture) return; player.play(); paint(); },
      pause: () => { if (capture) stop({reason: 'Paused: the capture stopped and was kept.'}); else player.pause(); paint(); },
      // Moving the position while capturing would misplace the take: refused, and said so.
      seek: value => { if (capture) { message = 'Stop the capture before moving the playhead: the take is placed by the song position.'; paint(); return; } player.seek(value); },
      time: () => player ? player.songAt(player.ctx.currentTime) : 0,
      playing: () => Boolean(player?.playing()),
      volume: value => player?.volume(value),
      meters: () => ({master: player ? player.level() : 0, tracks: []}),
      scrubVoices: () => ({context: player.ctx, duration: player.duration, voices: []}),
      setLoop: range => player?.setLoop(range),
      close: () => closed(deck),
      probe: () => ({overdub: loaded?.key}),
    };
    transport.loadDeck(deck, {kind: 'Arrangement', project: loaded.project, revision: loaded.renderRevision, source: loaded.source, name: `Play along · ${loaded.label}`});
  }
  // The transport released this player (another source, a project switch, Release): a running capture stops and is
  // kept; the decoded song is released at once.
  function closed() {
    if (capture) stop({reason: 'The song stopped (another source was loaded): the capture stopped and was kept.', fromClose: true});
    player?.close();
    player = null; loaded = null;
    if (!capture && !holding) releaseClock();
    paint();
  }
  // keepClock: the caller loads another source into the same clock right away (load), so the clock stays open.
  function release({quiet = false, keepClock = false} = {}) {
    loading?.controller.abort();
    loading = null;
    if (capture) stop({reason: 'Released: the capture stopped and was kept.'});
    if (player && transport.deckProbe?.()?.overdub) { holding = keepClock; try { transport.release(); } finally { holding = false; } }
    else { player?.close(); player = null; loaded = null; if (!capture && !keepClock) releaseClock(); }
    if (!quiet) message = 'The song was released; its decoded audio is freed.';
    paint();
  }
  function ended() {
    if (capture) stop({reason: 'The song ended: the capture stopped there and was kept.'});
    preview = preview && {...preview, state: 'done'};
    transport.refresh?.();
    paint();
  }

  // ---- Practice and capture ---------------------------------------------------------------------------------
  function passage() {
    const p = detail.project;
    return passageOf(map(), {start: anchor(), bars: settings.bars, loop: settings.loop, arrangement: p.beats});
  }
  function applyLoop(range) {
    if (!player) return;
    if (range && range.endSeconds > player.duration + 1e-6) throw new Error(`the loop ends at ${clock(range.endSeconds)}, after the end of the song audio (${clock(player.duration)})`);
    player.setLoop(range?.loop ? {start: range.startSeconds, end: range.endSeconds} : null);
  }
  // Play along: the song from the insertion point (or the loop), the keys over it; nothing is recorded.
  async function practice() {
    if (capture) return;
    try {
      await load();
      const range = passage();
      applyLoop(range);
      preview = null;
      player.play({at: range.startSeconds});
      message = range.loop ? `Looping bars ${map().label(range.start)}–${map().label(range.end)} · play along; nothing is recorded.` : `Playing from bar ${map().label(range.start)} · play along; nothing is recorded.`;
    } catch (error) { if (error.name !== 'AbortError') message = `Play along did not start: ${error.message}`; }
    paint();
  }
  async function record() {
    if (capture) return;
    if (!detail || !canRecord()) return;
    if (voice) return recordVoice();
    let range;
    try { range = passage(); await load(); applyLoop(range); }
    catch (error) { if (error.name !== 'AbortError') message = `Recording did not start: ${error.message}`; paint(); return; }
    if (!range.loop && range.startSeconds >= player.duration - 0.05) { message = 'The insertion point lies after the end of the song audio: choose an earlier point.'; paint(); return; }
    preview = null;
    const count = countInPlan(map(), range.start, settings.countIn);
    const ctx = player.ctx;
    const start = player.play({at: range.startSeconds, count});
    const events = [], alignment = {methods: {}, delay: [], handled: [], estimate: []};
    // Notes already sounding when Record is pressed count as pressed before the start.
    for (const note of keyboard.sounding().notes) events.push({type: 'on', id: note.id, key: note.key, velocity: note.velocity, t: -count.seconds - OVERDUB.lead});
    const untap = keyboard.tap(event => {
      if (!capture || capture.state === 'stopped') return;
      const now = performance.now();
      const stamp = ctx.getOutputTimestamp?.();
      const heard = heardAt(event.at, {stamp, now, currentTime: ctx.currentTime, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency});
      alignment.methods[heard.method] = (alignment.methods[heard.method] || 0) + 1;
      if (stamp?.contextTime > 0) alignment.delay.push((ctx.currentTime - stamp.contextTime) * 1000 - (now - stamp.performanceTime));
      alignment.handled.push(now - event.at);
      const estimate = heardAt(event.at, {now, currentTime: ctx.currentTime, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency});
      alignment.estimate.push((heard.context - estimate.context) * 1000);
      events.push({...event, t: heard.context - start});
      if (events.length >= OVERDUB.events) queueMicrotask(() => stop({reason: `The capture reached its limit of ${OVERDUB.events} events and stopped.`}));
    });
    capture = {state: count.seconds ? 'count-in' : 'recording', passage: range, start, events, untap, alignment, count, project: projectId(), revision: detail.revision,
      source: loaded.label, sourceStatus: loaded.status, timing: timingKey(detail.project), anchor: range.start};
    keyboard.lock('Recording against the song: stop it first (the sound and the free capture are locked meanwhile).');
    message = count.seconds ? `Count-in: ${settings.countIn} bar${settings.countIn === 1 ? '' : 's'}, then recording from bar ${map().label(range.start)}.` : `Recording from bar ${map().label(range.start)}.`;
    tick();
    paint();
  }
  // Record with the microphone (#67): ask for the input in the song's context, wait for its first audio, then start the
  // song (after the count-in) and record until Stop, the song end, the pass or take limit, or a device failure.
  async function recordVoice() {
    const support = microphoneSupport();
    if (!support.ok) { message = `Recording did not start: ${support.reason}`; paint(); return; }
    let range;
    try { range = passage(); await load(); applyLoop(range); }
    catch (error) { if (error.name !== 'AbortError') message = `Recording did not start: ${error.message}`; paint(); return; }
    if (!range.loop && range.startSeconds >= player.duration - 0.05) { message = 'The insertion point lies after the end of the song audio: choose an earlier point.'; paint(); return; }
    preview = null;
    const count = countInPlan(map(), range.start, settings.countIn);
    const pending = {kind: 'voice', state: 'requesting', project: projectId(), events: []};
    capture = pending; level = 0;
    message = 'Waiting for the microphone (the browser may ask for permission)…';
    paint();
    let session = null;
    try {
      session = await startCapture({context: player.ctx, deviceId: preference('take-device', ''), limitSeconds: TAKE_LIMIT_SECONDS + count.seconds + OVERDUB.lead + 1,
        onLevel: value => { level = Math.max(Math.min(1, value.peak), level * .85); },
        onEnd: ({reason, take, error}) => { if (capture?.session === session) void stopVoice({reason: reason === 'limit' ? `The take reached its limit of ${TAKE_LIMIT_SECONDS} s and stopped.` : '', ended: {reason, take, error}}); }});
      const ready = await Promise.race([session.ready.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), VOICE.ready * 1000))]);
      if (!ready) { session.cancel(); throw new Error(`The microphone delivered no audio within ${VOICE.ready} s. Check the input, then record again.`); }
    } catch (error) {
      if (capture === pending) { capture = null; message = `Recording did not start: ${captureMessage(error)} The song was not started.`; }
      paint();
      return;
    }
    // Cancelled, released or switched away while the browser asked.
    if (capture !== pending || !player) { session.cancel(); return; }
    const start = player.play({at: range.startSeconds, count});
    capture = {kind: 'voice', state: count.seconds ? 'count-in' : 'recording', passage: range, start, session, events: [], count, project: projectId(), revision: detail.revision,
      source: loaded.label, sourceStatus: loaded.status, timing: timingKey(detail.project), anchor: range.start, device: session.device};
    message = count.seconds ? `Count-in: ${settings.countIn} bar${settings.countIn === 1 ? '' : 's'}, then recording the microphone from bar ${map().label(range.start)}.` : `Recording the microphone from bar ${map().label(range.start)}.`;
    tick();
    paint();
  }
  // Stop a voice capture: the song stops, the microphone is released and the complete take (count-in included) is
  // handed to the dock with its clock origin. A device failure discards the partial take, as a free take does.
  function stopVoice(options = {}) {
    if (!capture || capture.kind !== 'voice') return stopping;
    const run = finishVoice(options);
    stopping = run;
    void run.finally(() => { if (stopping === run) stopping = null; });
    return run;
  }
  async function finishVoice({reason = '', fromClose = false, ended = null} = {}) {
    const current = capture;
    capture = null;
    clearTimeout(ticker);
    if (current.state === 'requesting') { message = reason || 'Cancelled before recording started: nothing was recorded.'; paint(); return; }
    const ctx = player?.ctx;
    const stopAt = ctx ? ctx.currentTime - current.start : 0;
    if (!fromClose) player?.pause();
    transport.refresh?.();
    let take = null;
    try {
      if (ended?.reason === 'failed') throw ended.error || new Error('The microphone stopped delivering audio.');
      take = ended?.take || await current.session.stop();
    } catch (error) {
      current.session.cancel?.();
      message = `${error.message.replace(/ The take was discarded\.$/, '')} The take was discarded; nothing was kept.`;
      paint();
      return;
    }
    if (stopAt <= 0) { message = reason || 'Stopped during the count-in: nothing was recorded.'; paint(); return; }
    const compensation = voiceCompensation({baseLatency: ctx?.baseLatency, outputLatency: ctx?.outputLatency, inputLatency: current.session.inputLatency});
    const result = {take, passage: current.passage, origin: current.start, stop: stopAt, compensation, project: current.project, revision: current.revision,
      timing: current.timing, source: current.source, sourceStatus: current.sourceStatus, countIn: current.count.seconds, device: current.device, serial: Date.now(),
      context: {rate: ctx?.sampleRate, base: ctx?.baseLatency ?? null, output: Number.isFinite(ctx?.outputLatency) ? ctx.outputLatency : null}};
    message = `${reason ? reason + ' ' : ''}Recorded ${take.frames ? (take.frames / take.sampleRate).toFixed(1) : 0} s against the song.`;
    paint();
    onVoice(result);
  }
  // The capture's own ticker: state changes (count-in → recording), the pass and length limits, the draft lane.
  let ticker = 0;
  function tick() {
    clearTimeout(ticker);
    if (!capture || !player || capture.state === 'requesting') return;
    const t = player.ctx.currentTime - capture.start;
    if (capture.state === 'count-in' && t >= 0) { capture.state = 'recording'; message = `Recording ${voice ? 'the microphone ' : ''}from bar ${map().label(capture.passage.start)}.`; paint(); }
    const range = capture.passage;
    if (range.loop && t >= OVERDUB.passes * range.seconds) { stop({reason: `The capture stopped after ${OVERDUB.passes} passes, its limit.`}); return; }
    if (voice && t >= TAKE_LIMIT_SECONDS) { stop({reason: `The take reached its limit of ${TAKE_LIMIT_SECONDS} s and stopped.`}); return; }
    if (t >= OVERDUB.seconds) { stop({reason: `The capture stopped at its limit of ${OVERDUB.seconds / 60} minutes.`}); return; }
    paintStatus();
    onChange();
    ticker = setTimeout(tick, 120);
  }
  // Stop: the capture ends at the position heard now; held notes end there. The passes are kept for this project.
  function stop({reason = '', fromClose = false} = {}) {
    if (capture?.kind === 'voice') { void stopVoice({reason, fromClose}); return; }
    if (!capture) { if (player?.playing()) { player.pause(); transport.refresh?.(); message = 'Stopped.'; paint(); } return; }
    const current = capture;
    capture = null;
    clearTimeout(ticker);
    current.untap();
    keyboard.lock('');
    const ctx = player?.ctx;
    const now = performance.now();
    const stopAt = ctx ? heardAt(now, {stamp: ctx.getOutputTimestamp?.(), now, currentTime: ctx.currentTime, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency}).context - current.start : 0;
    if (!fromClose) player?.pause();
    transport.refresh?.();
    if (stopAt <= 0) { message = reason || 'Stopped during the count-in: nothing was recorded.'; paint(); return; }
    const offset = settings.offset / 1000;
    const split = splitPasses(current.events, {passage: current.passage, stop: Math.min(stopAt, current.passage.loop ? Infinity : current.passage.seconds), offset});
    const a = current.alignment;
    const report = {
      method: Object.keys(a.methods).length ? Object.entries(a.methods).map(([k, n]) => `${k} (${n})`).join(', ') : 'no events',
      delay: spread(a.delay), handled: spread(a.handled), estimate: spread(a.estimate),
      output: Number.isFinite(ctx?.outputLatency) ? ctx.outputLatency * 1000 : null, base: ctx ? ctx.baseLatency * 1000 : null,
      offset: settings.offset, source: current.source, sourceStatus: current.sourceStatus,
      countIn: split.countIn, empty: split.empty, dropped: split.dropped, truncated: split.truncated,
      start: current.start,          // the context time at which the passage start was rendered (evidence)
    };
    if (!split.passes.length) { message = `${reason ? reason + ' ' : ''}No notes were played${split.countIn ? ` after the count-in (${split.countIn} ended during it)` : ''}; nothing was kept.`; paint(); return; }
    const sound = keyboard.sound;
    const result = {passes: split.passes, chosen: null, report, passage: current.passage, project: current.project, revision: current.revision, timing: current.timing, sound, serial: Date.now()};
    results.set(current.project, result);
    message = `${reason ? reason + ' ' : ''}Captured ${split.passes.length} pass${split.passes.length === 1 ? '' : 'es'} against the song.`;
    use(defaultPass(split.passes));
    paint();
  }
  // Makes one pass the Keyboard's capture at the passage start (asking first when an edited capture would be lost).
  function use(index) {
    const result = results.get(projectId());
    const pass = result?.passes.find(p => p.index === index);
    if (!pass) return;
    const r = result.report;
    const sync = {key: `${result.serial}:${index}`, pass: index + 1, anchor: result.passage.start, timing: result.timing, revision: result.revision, loop: result.passage.loop,
      source: r.source, offset: r.offset};
    const applied = keyboard.adopt({events: pass.events, length: pass.length, sound: result.sound, anchor: result.passage.start, sync,
      report: {synchronized: true, pass: index + 1, complete: pass.complete, carried: pass.carried, clamped: pass.clamped, countIn: r.countIn},
      text: `Using pass ${index + 1}${pass.complete ? '' : ' (partial)'}: ${pass.notes} notes from bar ${map().label(result.passage.start)}, placed by what you heard. Edit, vary or add them below; nothing is written yet.`},
      {onAdopted: () => { result.chosen = index; paint(); }});
    if (!applied) message = 'The Keyboard asks before the edited capture is replaced.';
    paint();
  }
  function discardPasses() {
    results.delete(projectId());
    message = 'The passes were discarded. The capture in the Keyboard stays until you discard or replace it.';
    paint();
  }
  // Preview with the song: the current draft rendered offline with its sound (the Keyboard's own preview renderer) and
  // played with the song from the draft's position, once. No request, no render job.
  async function previewWithSong() {
    if (capture) return;
    const draft = keyboard.draft(), captured = keyboard.probe.capture();
    if (!draft || draft.state !== 'ready' || !captured?.notes.length) { message = 'Capture or choose a pass first.'; paint(); return; }
    const identity = keyboard.captureSound?.() || null;
    const sound = keyboard.soundFor(identity);
    if (!sound?.ready) { message = `${identity?.name || 'The captured sound'} is not prepared in this page: choose it in the Keyboard again to preview.`; paint(); return; }
    preview = {state: 'rendering'};
    paint();
    try {
      await load();
      const notes = captured.notes.map(n => ({key: n.key, velocity: n.velocity, onset: n.onset, end: n.offset}));
      const rendered = await renderPreview(notes, {sound});
      const ctx = player.ctx;
      const buffer = ctx.createBuffer(1, rendered.channels[0].length, rendered.sampleRate);
      buffer.copyToChannel(rendered.channels[0], 0);
      const at = map().seconds(draft.anchor);
      if (at >= player.duration) throw new Error('the draft lies after the end of the song audio');
      player.setLoop(null);
      player.play({at, until: ctx.currentTime + OVERDUB.lead + rendered.duration + 0.3, with: [{buffer, at}]});
      preview = {state: 'playing', seconds: rendered.duration};
      message = `Previewing the draft with ${loaded.label.toLowerCase()} from bar ${map().label(draft.anchor)} (the draft reconstructed with ${sound.identity.name}).`;
    } catch (error) { preview = {state: 'error', error: error.message}; if (error.name !== 'AbortError') message = `The preview did not start: ${error.message}`; }
    paint();
  }

  async function withSong({samples, sampleRate, at, label = 'the take'}) {
    if (capture) return false;
    preview = {state: 'rendering'};
    paint();
    try {
      await load();
      const ctx = player.ctx;
      const buffer = ctx.createBuffer(1, Math.max(1, samples.length), sampleRate);
      buffer.copyToChannel(samples, 0);
      const seconds = map().seconds(at);
      if (seconds >= player.duration) throw new Error('the take lies after the end of the song audio');
      const from = map().seconds(Math.max(0, at - map().barOf(Math.max(0, at - 1e-6)).length));
      player.setLoop(null);
      player.play({at: from, until: ctx.currentTime + OVERDUB.lead + (seconds - from) + buffer.duration + 0.3, with: [{buffer, at: seconds}]});
      preview = {state: 'playing', seconds: buffer.duration, at};
      message = `Playing ${label} with ${loaded.label.toLowerCase()} from bar ${map().label(at)}, one bar of the song before it.`;
      paint();
      return true;
    } catch (error) {
      preview = {state: 'error', error: error.message};
      if (error.name !== 'AbortError') message = `Listening with the song did not start: ${error.message}`;
      paint();
      return false;
    }
  }

  // ---- The strip in the dock ----------------------------------------------------------------------------------
  function strip() {
    if (!detail) return '';
    const list = choices(), id = sourceId(), recording = Boolean(capture), busy = Boolean(loading);
    const result = results.get(projectId());
    const loopText = settings.loop ? `bars ${(() => { try { const r = passage(); return `${map().label(r.start)}–${map().label(r.end)}`; } catch { return '—'; } })()}` : '';
    const state = capture ? capture.state : player?.playing() ? (preview?.state === 'playing' ? 'preview' : 'playing') : busy ? 'loading' : loaded ? 'ready' : 'idle';
    const stateText = {idle: 'Ready to load', loading: 'Loading the song…', ready: 'Stopped', playing: 'Playing along', preview: 'Previewing', requesting: 'Waiting for the microphone', 'count-in': 'Counting in', recording: 'Recording'}[state];
    const sourceState = loaded ? (loaded.status === 'compatible' ? 'warning' : 'good') : '';
    const noRender = !detail.current_candidate && !stems.available(detail);
    return `<div class="overdub-bar tools" role="toolbar" aria-label="Play along with the song" data-overdub-state="${state}">
        <label class="overdub-source" title="What plays while you play">${icon('audio')}<span class="sr-only">Accompaniment</span>
          <select name="overdub-source" ${recording || busy ? 'disabled' : ''} aria-label="Accompaniment">${list.map(c => `<option value="${c.id}" ${c.id === id ? 'selected' : ''} title="${escape(c.detail)}">${escape(c.label)}</option>`).join('')}</select></label>
        <button type="button" data-overdub="practice" ${recording || busy ? 'disabled' : ''} aria-pressed="${state === 'playing'}" title="${voice ? 'Play the song from the insertion point (or the loop) to rehearse; the microphone stays closed' : 'Play the song from the insertion point (or the loop) and play the keys over it; nothing is recorded'}">${icon('play')}<span class="label-text">Play along</span></button>
        <button type="button" class="${recording ? 'primary' : ''}" data-overdub="record" ${recording || busy ? 'disabled' : ''} aria-pressed="${recording}" title="${voice ? 'Open the microphone, count in, then record it against the song (the microphone is never played back)' : 'Count in, then record what you play against the song'}">${icon('record')}<span class="label-text">Record</span></button>
        <button type="button" data-overdub="stop" ${state === 'idle' || state === 'ready' || state === 'loading' ? 'disabled' : ''} title="${state === 'requesting' ? 'Cancel: nothing is recorded' : 'Stop (a capture is kept)'}">${icon('stop')}<span class="label-text">${state === 'requesting' ? 'Cancel' : 'Stop'}</span></button>
        ${voice && recording && state !== 'requesting' ? `<meter data-overdub-level min="0" max="1" low=".5" high=".9" optimum=".3" value="${level.toFixed(3)}" aria-label="Microphone input level"></meter>` : ''}
        <span class="toolbar-divider"></span>
        <label class="choice" title="Repeat a passage from the insertion point; each repetition is one pass"><input type="checkbox" name="overdub-loop" ${settings.loop ? 'checked' : ''} ${recording ? 'disabled' : ''}>${icon('loop')}<span class="label-text">Loop</span></label>
        <label title="Loop length in bars"><select name="overdub-bars" ${recording || !settings.loop ? 'disabled' : ''} aria-label="Loop length">${[1, 2, 4, 8].map(n => `<option value="${n}" ${n === settings.bars ? 'selected' : ''}>${n} bar${n === 1 ? '' : 's'}</option>`).join('')}</select></label>
        <label title="Clicks before recording starts, at the tempo and meter of the start"><span class="sr-only">Count-in</span><select name="overdub-count" ${recording ? 'disabled' : ''} aria-label="Count-in">${OVERDUB.countIn.map(n => `<option value="${n}" ${n === settings.countIn ? 'selected' : ''}>${n ? `Count-in ${n} bar${n === 1 ? '' : 's'}` : 'No count-in'}</option>`).join('')}</select></label>
        <label class="choice" title="A click on every beat of the Tempo Map and meter (accented on the bar)"><input type="checkbox" name="overdub-metronome" ${settings.metronome || id === 'click' ? 'checked' : ''} ${id === 'click' ? 'disabled' : ''}>${icon('clock')}<span class="label-text">Click</span></label>
        ${voice ? '' : `<label title="Move captured notes by a constant number of milliseconds (negative = earlier) when you hear a steady offset; applied to the next capture"><span class="label-text">Offset</span>
          <input type="number" name="overdub-offset" min="-${OVERDUB.offset}" max="${OVERDUB.offset}" step="5" value="${settings.offset}" ${recording ? 'disabled' : ''} aria-label="Placement offset in milliseconds"> ms</label>`}
        <span class="dock-spacer"></span>
        ${loaded ? `<span class="badge ${sourceState}" data-overdub-source="${escape(loaded.id)}" title="${escape(loaded.label)}">${escape(loaded.status === 'compatible' ? 'Outdated · same timing' : loaded.id === 'click' ? 'Click' : 'Current')}</span>
          <button type="button" class="icon-only" data-overdub="release" ${recording ? 'disabled' : ''} aria-label="Release the song" title="Release the song (frees its decoded audio)">${icon('silence')}</button>` : ''}
      </div>
      <p class="overdub-status muted" role="status" data-overdub-status>${escape(statusText(state, stateText, loopText))}</p>
      ${voice ? `<p class="quiet overdub-note" data-overdub-headphones>${icon('voice')} Use headphones: the microphone records what reaches it, including the song from speakers, and Mia does not remove it. The microphone is recorded on its own, never the song or the click, and is never played back.</p>` : ''}
      ${noRender && !loaded ? `<p class="quiet overdub-note" data-overdub-norender>${detail.newest_render ? 'The project has no current render. Its newest render can accompany you only when its timing matches (it is checked when you choose it).' : 'The project has no render yet.'}
        Render the project to hear the song while you ${voice ? 'sing' : 'play'}, practise against the click, or ${voice ? 'record a free take without the song below' : 'use Capture for a free take without the song'}.
        <button type="button" data-action="render-project">${icon('render')}<span class="label-text">Render the project</span></button></p>` : ''}
      ${result && !voice ? passesView(result) : ''}`;
  }
  function statusText(state, stateText, loopText) {
    if (capture) {
      const t = player ? player.ctx.currentTime - capture.start : 0;
      const range = capture.passage;
      if (capture.state === 'requesting') return message;
      if (capture.state === 'count-in') return `Counting in · ${Math.max(0, -t).toFixed(1)} s · ${message}`;
      if (voice) return `Recording the microphone${range.loop ? ` · pass ${Math.floor(t / range.seconds) + 1} of up to ${OVERDUB.passes}` : ''} · ${Math.max(0, t).toFixed(1)} of ${TAKE_LIMIT_SECONDS} s${loopText ? ` · ${loopText}` : ''}${capture.device ? ` · ${capture.device}` : ''}`;
      const pass = range.loop ? Math.floor(t / range.seconds) + 1 : 1;
      return `Recording${range.loop ? ` pass ${pass} of up to ${OVERDUB.passes}` : ''} · ${Math.max(0, t).toFixed(1)} s · ${capture.events.filter(e => e.type === 'on').length} notes${loopText ? ` · ${loopText}` : ''}`;
    }
    return `${stateText}${loaded ? ` · ${loaded.label}` : ''}${loopText ? ` · loop ${loopText}` : ''}${message ? ` · ${message}` : ''}`;
  }
  function passesView(result) {
    const r = result.report;
    const align = `Placed by ${r.method}; measured output delay ${ms(r.delay.median)} (largest ${ms(r.delay.max)}), event handling ${ms(r.handled.median)}, difference to the reported-latency estimate ${ms(r.estimate.median)}${r.output != null ? `; browser output latency ${ms(r.output)}` : ''}${r.base != null ? `, buffer ${ms(r.base)}` : ''}${r.offset ? `; offset ${r.offset > 0 ? '+' : ''}${r.offset} ms applied` : ''}. Keyboard and device latency beyond what the browser reports is not measured.`;
    const notes = [r.countIn ? `${r.countIn} note${r.countIn === 1 ? '' : 's'} ended during the count-in and ${r.countIn === 1 ? 'was' : 'were'} left out` : '',
      r.empty ? `${r.empty} pass${r.empty === 1 ? '' : 'es'} without notes left out` : '', r.truncated ? `${r.truncated} later pass${r.truncated === 1 ? '' : 'es'} beyond the limit of ${OVERDUB.passes} left out` : ''].filter(Boolean).join('; ');
    const buttons = result.passes.map(p => `<button type="button" data-overdub="use" data-value="${p.index}" aria-pressed="${result.chosen === p.index}"
      title="${escape(`${p.notes} notes · ${p.length.toFixed(2)} s${p.complete ? '' : ' · partial (stopped before the loop end)'}${p.carried ? ` · ${p.carried} held across the loop end, ended there` : ''}${p.held ? ` · ${p.held} held at Stop, ended there` : ''}`)}">${result.passage.loop ? `Pass ${p.index + 1}` : 'Take'}${p.complete ? '' : ' · partial'} <small>${p.notes}</small></button>`).join('');
    return `<div class="overdub-passes" data-overdub-passes role="group" aria-label="Captured passes">
      <span class="quiet">${result.passage.loop ? 'Passes' : 'Captured'}</span><span class="segmented">${buttons}</span>
      <button type="button" data-overdub="preview" ${capture || preview?.state === 'rendering' ? 'disabled' : ''} title="Play the draft with the song from its position (reconstructed with its sound in this page)">${icon('preview')}<span class="label-text">${preview?.state === 'rendering' ? 'Preparing…' : 'Preview with song'}</span></button>
      <button type="button" data-overdub="discard" ${capture ? 'disabled' : ''} title="Forget these passes (the capture in use stays in the Keyboard)">${icon('delete')}<span class="label-text">Discard passes</span></button>
      <details class="overdub-alignment"><summary>Timing</summary><p class="quiet" data-overdub-alignment>${escape(align)}${notes ? ` ${escape(notes)}.` : ''}</p></details></div>`;
  }
  function paintStatus() {
    const box = host?.querySelector('[data-overdub-status]');
    if (!box) return;
    const state = capture ? capture.state : player?.playing() ? 'playing' : loaded ? 'ready' : 'idle';
    box.textContent = statusText(state, {idle: 'Ready to load', ready: 'Stopped', playing: 'Playing along'}[state] || '', '');
    const meter = host.querySelector('[data-overdub-level]');
    if (meter) meter.value = level;
  }
  function paint() {
    if (!host || !host.isConnected) { onChange(); return; }
    const focus = host.contains(document.activeElement) ? {name: document.activeElement.name, action: document.activeElement.dataset?.overdub, value: document.activeElement.dataset?.value} : null;
    host.innerHTML = strip();
    if (focus) (focus.name ? host.querySelector(`[name="${focus.name}"]`) : host.querySelector(`[data-overdub="${focus.action}"]${focus.value ? `[data-value="${focus.value}"]` : ''}:not([disabled])`))?.focus({preventScroll: true});
    onChange();
  }
  function onClick(event) {
    const target = event.target.closest('[data-overdub]');
    if (!target || !host?.contains(target)) return;
    const action = target.dataset.overdub;
    if (action === 'practice') void practice();
    else if (action === 'record') void record();
    else if (action === 'stop') stop();
    else if (action === 'release') release();
    else if (action === 'use') use(Number(target.dataset.value));
    else if (action === 'discard') discardPasses();
    else if (action === 'preview') void previewWithSong();
  }
  function onChangeEvent(event) {
    const {name, value, checked} = event.target;
    if (!name?.startsWith('overdub-')) return;
    if (name === 'overdub-source') { settings.source = value; remembered(); if (loaded && loaded.id !== value) release({quiet: true}); message = ''; }
    if (name === 'overdub-loop') settings.loop = checked;
    if (name === 'overdub-bars') settings.bars = Number(value);
    if (name === 'overdub-count') settings.countIn = Number(value);
    if (name === 'overdub-metronome') { settings.metronome = checked; player?.setClicks(checked || loaded?.id === 'click'); }
    if (name === 'overdub-offset') settings.offset = Math.max(-OVERDUB.offset, Math.min(OVERDUB.offset, Math.round(Number(value) || 0)));
    remembered();
    if ((name === 'overdub-loop' || name === 'overdub-bars') && player?.playing() && !capture) {
      try { applyLoop(passage()); } catch (error) { message = error.message; }
    }
    paint();
  }

  return {
    // The dock mounts the strip above the Keyboard and tells the overdub which project is open.
    mount(element) {
      if (host === element) { paint(); return; }
      host?.removeEventListener('click', onClick); host?.removeEventListener('change', onChangeEvent);
      host = element;
      host.addEventListener('click', onClick); host.addEventListener('change', onChangeEvent);
      paint();
    },
    unmount() { host?.removeEventListener('click', onClick); host?.removeEventListener('change', onChangeEvent); host = null; },
    // A new detail: another project or revision makes a loaded song outdated; it is released (a capture is kept).
    setDetail(next) {
      const changed = detail && (detail.project.id !== next.project.id || detail.revision !== next.revision);
      detail = next;
      if (changed && (player || loading || capture)) {
        const text = 'The composition changed, so the loaded song may no longer match it: it was released. Choose Play along or Record to load it again.';
        if (capture) stop({reason: 'The composition changed during the capture: it stopped and was kept.'});
        release({quiet: true});
        message = text;
      }
      paint();
    },
    release: () => release({quiet: true}),
    stop: () => stop(),
    // Plays audio of this project (a take's pass) with the song from one bar before `at` (beats), once, on the same
    // clock: listening against the existing song (#67). Nothing is recorded or written.
    withSong,
    get message() { return message; },
    // Resolves when a voice capture that is stopping has handed over its take.
    settled: () => stopping || Promise.resolve(),
    get recording() { return Boolean(capture); },
    // The live draft for the arrangement's Draft lane while recording: the passage and this pass's notes so far.
    live() {
      if (!capture || !player || capture.state === 'requesting') return null;
      if (capture.kind === 'voice') {
        const t = player.ctx.currentTime - capture.start, range = capture.passage;
        const pass = range.loop ? Math.max(0, Math.floor(t / range.seconds)) : 0;
        return {kind: 'voice', state: capture.state, start: range.start, end: range.loop ? range.end : map().beats(range.startSeconds + Math.max(0, t)), loop: range.loop,
          pass: pass + 1, seconds: Math.max(0, t - pass * (range.loop ? range.seconds : 0)), level, device: capture.device};
      }
      const t = player.ctx.currentTime - capture.start, range = capture.passage;
      const pass = range.loop ? Math.max(0, Math.floor(t / range.seconds)) : 0, from = pass * (range.loop ? range.seconds : 0);
      const open = new Map(), notes = [];
      for (const e of capture.events) {
        if (e.type === 'on') open.set(e.id, e);
        else if (e.type === 'off' && open.has(e.id)) { const on = open.get(e.id); open.delete(e.id); if (on.t >= from) notes.push({key: on.key, onset: on.t - from, offset: e.t - from}); }
      }
      for (const on of open.values()) if (on.t >= from) notes.push({key: on.key, onset: on.t - from, offset: Math.max(on.t - from + 0.05, t - from)});
      return {state: capture.state, start: range.start, end: range.loop ? range.end : map().beats(range.startSeconds + Math.max(0, t)), loop: range.loop, pass: pass + 1, seconds: Math.max(0, t - from), notes};
    },
    probe: Object.freeze({
      state: () => ({input, settings: {...settings}, loaded: loaded && {...loaded}, capture: capture && {kind: capture.kind || 'keys', state: capture.state, passage: capture.passage, events: capture.events.length, start: capture.start},
        result: results.get(projectId()) && (({passes, chosen, report, passage: range}) => ({passes: passes.map(p => ({index: p.index, notes: p.notes, length: p.length, complete: p.complete, carried: p.carried, held: p.held, clamped: p.clamped, events: p.events})), chosen, report, passage: range}))(results.get(projectId())),
        message, preview, playing: Boolean(player?.playing()), source: sourceId(), choices: choices().map(c => c.id)}),
      player: () => player && {ctx: player.ctx, origin: player.origin(), loop: player.loop, duration: player.duration, bus: player.bus, songAt: player.songAt},
      // Evidence (tests only): an AudioWorklet that records where the song bus and the Keyboard output begin, in
      // context frames. Returns {read(), stop()}.
      async listen(options = {}) {
        const ctx = audio.context();
        await ctx.audioWorklet.addModule('/overdub-probe-worklet.js');
        const node = new AudioWorkletNode(ctx, 'overdub-probe', {numberOfInputs: 2, numberOfOutputs: 0, processorOptions: options});
        player?.bus.connect(node, 0, 0);
        keyboard.analyser?.connect(node, 0, 1);
        return {
          read: () => new Promise(resolve => { node.port.onmessage = event => resolve(event.data); node.port.postMessage('read'); }),
          stop: () => { node.port.postMessage('stop'); try { player?.bus.disconnect(node); } catch { /* gone */ } try { keyboard.analyser?.disconnect(node); } catch { /* gone */ } },
        };
      },
    }),
  };
}
