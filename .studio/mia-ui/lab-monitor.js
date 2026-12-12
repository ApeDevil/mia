// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab monitoring (#43): hearing lanes together or alone on one clock.
//
// The pure part decides what is audible (mute, solo, availability) and which part of each lane a play request covers.
// The deck plays already-computed lane audio (the original, the edited sequence, transformation previews and melody
// realizations) at the lanes' positions on Sample Lab's elapsed-time ruler. It is the shared transport's deck, like the
// Studio stem monitor: one AudioContext, one clock, temporary per-lane gain with mute and solo through a fixed
// headroom stage, and a master level from the transport volume. It never synthesizes, transcribes, renders or makes a
// request: mute, solo, gain, seeking and looping only reschedule buffers that are already decoded, and the decoded
// audio is bounded and released with the deck. Monitor settings are listening state, never part of a lane's recipe.
//
// Lanes are overlaid at their displayed positions. An edited or transformed lane is not assumed to be aligned with the
// source's events: combined playback plays what is drawn where it is drawn.

export const MONITOR = Object.freeze({
  lanes: 10,                       // the original, the edited sequence and up to 8 results (lab-lanes.js LIMITS)
  bytes: 256 * 1024 * 1024,        // decoded PCM, the same budget as the stem monitor and the scrub copy
  maxDb: 6, minDb: -24,            // temporary monitor gain per lane
  ramp: .008,                      // gain changes ramp, so mute and solo never click
  minRange: .02,                   // shortest playable or loopable selection (s)
  lookahead: 1,                    // loop iterations are scheduled this far ahead (s)
  tick: 120,                       // loop scheduler interval (ms)
  start: .03,                      // scheduling lead after a play request (s)
});

const dbToGain = db => 10 ** (Math.max(MONITOR.minDb, Math.min(MONITOR.maxDb, Number(db) || 0)) / 20);

// What each lane does in combined playback. `lanes`: [{id, playable, reason}]; `controls`: {id: {mute, solo, db}}.
// Precedence, the same as the Studio stem monitor: an unavailable lane is never heard and says why; mute wins over solo;
// any solo makes every lane that is not soloed silent; several solos are all heard.
export function audibility(lanes, controls = {}) {
  const solo = lanes.some(lane => lane.playable && controls[lane.id]?.solo);
  const out = new Map();
  for (const lane of lanes) {
    const c = controls[lane.id] || {};
    let state = 'audible', reason = '';
    if (!lane.playable) { state = 'unavailable'; reason = lane.reason || 'nothing to play yet'; }
    else if (c.mute) { state = 'muted'; reason = 'muted'; }
    else if (solo && !c.solo) { state = 'silenced'; reason = 'another lane is soloed'; }
    out.set(lane.id, {state, audible: state === 'audible', reason, solo: Boolean(c.solo), mute: Boolean(c.mute), db: Number(c.db) || 0});
  }
  return out;
}

// One headroom factor for the whole combination, from the lanes' sample peaks at the highest monitor gain: correlated
// copies of the original add up, so the sum of peaks is the honest worst case. It does not change with mute or solo,
// so muting a lane never makes the others louder, and no lane is normalized.
export function headroom(peaks) {
  const sum = peaks.reduce((total, peak) => total + Math.abs(peak || 0), 0);
  return Math.min(1, .8 / Math.max(1e-4, sum * dbToGain(MONITOR.maxDb)));
}

// The part of each lane between `from` and `to` (ruler seconds): when it starts relative to `from`, where in the lane's
// own audio, and for how long. A lane that ends before or starts after the window is left out; gaps stay silent.
export function segments(lanes, from, to) {
  const out = [];
  for (const lane of lanes) {
    const start = Math.max(from, lane.offset), end = Math.min(to, lane.offset + lane.duration);
    if (end - start <= 1e-6) continue;
    out.push({id: lane.id, delay: start - from, offset: start - lane.offset, duration: end - start});
  }
  return out;
}

// The ruler position after `elapsed` seconds of playback that began at `position`, within `range`; looping wraps.
export function positionAfter(position, elapsed, range, loop) {
  const first = range.end - position;
  if (elapsed <= first || !loop) return Math.min(range.end, position + elapsed);
  const length = range.end - range.start;
  return range.start + (elapsed - first) % length;
}

const peakOf = channels => {
  let peak = 0;
  for (const data of channels) for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
  return peak;
};

// Decoded bytes a set of lanes needs as AudioBuffers (float32 per channel).
export const bytesOf = lanes => lanes.reduce((sum, lane) => sum + lane.channels.reduce((s, data) => s + data.length * 4, 0), 0);

// lanes: [{id, name, channels: [Float32Array], sampleRate, offset}] (only lanes with audio; their audibility comes from
// `controls`). range: {start, end} on the ruler, or null for everything. Returns a transport deck.
// context: play in this AudioContext (the page's one clock, page-audio.js), which close() leaves open; without it the
// deck opens its own with `Context`. reserve(bytes, label) → {release()}: hold the deck's buffers in the page's
// decoded-audio budget (page-audio.js reserve), which may refuse them.
export function createLabDeck(lanes, {controls = {}, range = null, loop = false, once = false, Context = globalThis.AudioContext, context: shared = null, reserve = null} = {}) {
  if (!lanes.length) throw new Error('No lane has audio to play.');
  if (lanes.length > MONITOR.lanes) throw new Error(`Sample Lab plays at most ${MONITOR.lanes} lanes together.`);
  const bytes = bytesOf(lanes);
  if (bytes > MONITOR.bytes) throw new Error(`These lanes need ${(bytes / 1048576).toFixed(1)} MiB of decoded audio; the monitor's limit is ${MONITOR.bytes / 1048576} MiB. Mute and remove lanes, or play one lane.`);
  let held = reserve ? reserve(bytes, 'These lanes') : null;
  const context = shared || new Context({sampleRate: lanes[0].sampleRate, latencyHint: 'interactive'});
  const factor = headroom(lanes.map(lane => peakOf(lane.channels)));
  const sum = context.createGain(), master = context.createGain(), masterMeter = context.createAnalyser();
  sum.gain.value = factor;
  master.gain.value = .18;
  sum.connect(master).connect(masterMeter).connect(context.destination);
  const readings = new Float32Array(masterMeter.fftSize);
  const strips = new Map();
  for (const lane of lanes) {
    const buffer = context.createBuffer(lane.channels.length, Math.max(1, lane.channels[0].length), lane.sampleRate);
    lane.channels.forEach((data, i) => buffer.copyToChannel(data, i));
    const gain = context.createGain(), meter = context.createAnalyser();
    gain.gain.value = 0;
    gain.connect(meter).connect(sum);
    strips.set(lane.id, {id: lane.id, name: lane.name, buffer, offset: lane.offset, duration: buffer.duration, gain, meter, sources: new Set()});
  }
  const duration = Math.max(...[...strips.values()].map(strip => strip.offset + strip.duration));
  let bounds = range ? {start: Math.max(0, range.start), end: Math.min(duration, range.end)} : {start: 0, end: duration};
  if (bounds.end - bounds.start < MONITOR.minRange) bounds = {start: 0, end: duration};
  let position = bounds.start, started = null, origin = 0, scheduledUntil = 0, iteration = 0, timer = 0, closed = false, ended = false;
  let state = audibility(lanes.map(lane => ({id: lane.id, playable: true})), controls);
  const stats = {scheduled: 0, iterations: 0, restarts: 0, controlChanges: 0};

  function applyGains(time = context.currentTime) {
    for (const strip of strips.values()) {
      const entry = state.get(strip.id);
      strip.gain.gain.setTargetAtTime(entry?.audible ? dbToGain(entry.db) : 0, time, MONITOR.ramp);
    }
  }
  applyGains();
  function startSource(strip, when, offset, length) {
    const source = context.createBufferSource();
    source.buffer = strip.buffer;
    source.connect(strip.gain);
    source.start(Math.max(context.currentTime, when), Math.max(0, offset), Math.max(0, length));
    strip.sources.add(source);
    source.onended = () => { source.disconnect(); strip.sources.delete(source); };
    stats.scheduled++;
  }
  // Schedules the window [from, to) of every lane to begin at `when` (context seconds).
  function scheduleWindow(from, to, when, only = null) {
    const list = [...strips.values()].filter(strip => !only || strip.id === only)
      .map(strip => ({id: strip.id, offset: strip.offset, duration: strip.duration}));
    for (const part of segments(list, from, to)) startSource(strips.get(part.id), when + part.delay, part.offset, part.duration);
  }
  function stopSources(only = null) {
    for (const strip of strips.values()) {
      if (only && strip.id !== only) continue;
      for (const source of strip.sources) { try { source.stop(); } catch { /* not started */ } source.disconnect(); }
      strip.sources.clear();
    }
  }
  // Loop iterations are scheduled ahead on the audio clock; nothing is computed except buffer scheduling.
  function pump() {
    if (started === null || !loop || closed) return;
    const length = bounds.end - bounds.start;
    while (scheduledUntil < context.currentTime + MONITOR.lookahead) {
      scheduleWindow(bounds.start, bounds.end, scheduledUntil);
      scheduledUntil += length;
      iteration++;
      stats.iterations++;
    }
  }
  function time() {
    if (started === null) return position;
    return positionAfter(origin, Math.max(0, context.currentTime - started), bounds, loop);
  }
  function play() {
    if (closed || started !== null) return;
    if (position >= bounds.end - 1e-4 || position < bounds.start - 1e-4) position = bounds.start;
    if (context.state !== 'running') context.resume().catch(() => {});
    ended = false;
    started = context.currentTime + MONITOR.start;
    origin = position;
    scheduleWindow(position, bounds.end, started);
    scheduledUntil = started + (bounds.end - position);
    iteration = 0;
    clearInterval(timer);
    timer = setInterval(() => {
      if (started === null) return;
      if (loop) { pump(); return; }
      if (context.currentTime >= scheduledUntil) finish();
    }, MONITOR.tick);
    pump();
  }
  function finish() {
    clearInterval(timer);
    started = null;
    stopSources();
    ended = true;
    // A selection played once returns to its start, ready to be heard again; a whole play stays at the end.
    position = once ? bounds.start : bounds.end;
  }
  function pause() {
    if (started === null) return;
    position = time();
    started = null;
    clearInterval(timer);
    stopSources();
  }
  function seek(value) {
    const playing = started !== null;
    pause();
    position = Math.max(0, Math.min(duration, Number(value) || 0));
    if (playing) play();
  }
  // Mute, solo and monitor gain take effect on the running sources: nothing restarts.
  function controlsChanged(next) {
    controls = next;
    state = audibility(lanes.map(lane => ({id: lane.id, playable: true})), controls);
    stats.controlChanges++;
    applyGains();
  }
  // Swaps one lane's audio (a deliberately changed listening variation) at the current position; the other lanes
  // keep playing untouched.
  function replace(id, channels, sampleRate) {
    const strip = strips.get(id);
    if (!strip) return false;
    const next = context.createBuffer(channels.length, Math.max(1, channels[0].length), sampleRate);
    channels.forEach((data, i) => next.copyToChannel(data, i));
    const extra = (next.length * next.numberOfChannels - strip.buffer.length * strip.buffer.numberOfChannels) * 4;
    if (bytesOf(lanes) + extra > MONITOR.bytes) throw new Error('The changed lane would exceed the monitor’s decoded audio limit.');
    if (held && extra > 0) { const more = reserve(bytesOf(lanes) + extra, 'The changed lane'); held.release(); held = more; }
    stopSources(id);
    const lane = lanes.find(item => item.id === id);
    if (lane) { lane.channels = channels; lane.sampleRate = sampleRate; }
    strip.buffer = next;
    strip.duration = next.duration;
    stats.restarts++;
    if (started !== null) {
      const now = context.currentTime + .01, at = positionAfter(origin, Math.max(0, now - started), bounds, loop);
      const windowEnd = bounds.end;
      scheduleWindow(at, windowEnd, now, id);
      if (loop) {
        // Later iterations already scheduled for this lane were stopped with it: schedule them again.
        const length = bounds.end - bounds.start;
        for (let when = now + (windowEnd - at); when < scheduledUntil; when += length) scheduleWindow(bounds.start, bounds.end, when, id);
      }
    }
    return true;
  }
  function setRange(next, nextLoop = loop) {
    const playing = started !== null;
    pause();
    bounds = next ? {start: Math.max(0, next.start), end: Math.min(duration, next.end)} : {start: 0, end: duration};
    if (bounds.end - bounds.start < MONITOR.minRange) bounds = {start: 0, end: duration};
    loop = nextLoop;
    if (position < bounds.start || position >= bounds.end) position = bounds.start;
    if (playing) play();
  }
  function level(meter) {
    meter.getFloatTimeDomainData(readings);
    let largest = 0;
    for (const sample of readings) largest = Math.max(largest, Math.abs(sample));
    return largest;
  }
  function close() {
    if (closed) return;
    pause();
    closed = true;
    clearInterval(timer);
    for (const strip of strips.values()) { strip.gain.disconnect(); strip.meter.disconnect(); }
    sum.disconnect(); master.disconnect(); masterMeter.disconnect();
    strips.clear();
    held?.release(); held = null;
    if (!shared && context.state !== 'closed') void context.close();
  }
  return {
    duration, bytes, headroom: factor, stems: lanes.map(lane => ({id: lane.id, name: lane.name})),
    play, pause, seek, time, close, replace, setRange, controls: controlsChanged,
    playing: () => started !== null, ended: () => ended, range: () => ({...bounds}), looping: () => loop, once,
    volume: value => master.gain.setTargetAtTime(value, context.currentTime, MONITOR.ramp),
    meters: () => ({master: level(masterMeter), tracks: [...strips.values()].map(strip => [strip.id, level(strip.meter)])}),
    audible: id => state.get(id)?.audible ?? false,
    // Scrubbing plays grains of the same buffers through the lanes' monitor strips, at their ruler offsets (0.15).
    scrubVoices: () => ({context, duration, voices: [...strips.values()].map(strip => ({buffer: strip.buffer, destination: strip.gain, offset: strip.offset}))}),
    probe: () => ({context: context.currentTime, state: context.state, sampleRate: context.sampleRate, headroom: factor, bytes, stats: {...stats},
      sources: [...strips.values()].reduce((n, strip) => n + strip.sources.size, 0), gains: Object.fromEntries([...strips.values()].map(strip => [strip.id, strip.gain.gain.value]))}),
  };
}
