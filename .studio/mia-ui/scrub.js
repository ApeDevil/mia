// SPDX-License-Identifier: GPL-3.0-or-later
// Varispeed scrubbing of already-decoded render audio (Mia 0.15). Speed and pitch change together; nothing is
// synthesized or rendered. The scrubber chases a target position: the gap between the audible position and the
// pointer, divided by a short time constant, is the playback rate, so a steady drag plays at the drag's speed in
// audio seconds per wall-clock second, whatever the zoom or Tempo Map. A stationary pointer is silent. Audio is
// played as short contiguous grains (reversed copies for backward motion) that cross-fade over identical material,
// so changes of rate and direction stay click-free without a second clock or a live engine.

export const SCRUB = Object.freeze({
  grain: .03,        // seconds of wall time per grain
  overlap: .006,     // cross-fade between consecutive grains (s)
  lookahead: .05,    // how far ahead grains are scheduled (s)
  tau: .06,          // time constant of the position chase (s)
  maxRate: 4,        // fastest audible scrub, in audio seconds per second, either direction
  minRate: .04,      // slower than this is treated as stationary: silence
  tick: 15,          // scheduler interval (ms)
  maxLive: 24,       // bound on simultaneously scheduled grain sources
});

// One grain: the source span starting at `at` covering velocity × (grain + overlap) seconds, played between `when`
// and `when + grain + overlap` at |velocity| through each voice. Returns the nodes for cleanup and the frames copied.
export function scheduleGrain(context, voices, at, velocity, when, options = {}) {
  const grain = options.grain ?? SCRUB.grain, overlap = options.overlap ?? SCRUB.overlap;
  const rate = Math.abs(velocity), span = grain + overlap, nodes = [];
  let frames = 0;
  for (const voice of voices) {
    const buffer = voice.buffer, sampleRate = buffer.sampleRate;
    const length = Math.max(2, Math.ceil(span * rate * sampleRate) + 2);
    // A voice may start later on the shared ruler (Sample Lab lanes, #43): `offset` seconds before its first frame.
    const first = Math.round((at - (voice.offset || 0)) * sampleRate);
    if (first + length <= 0 && velocity > 0 || first < 0 && velocity < 0 || first >= buffer.length && velocity > 0) continue;
    const copy = context.createBuffer(buffer.numberOfChannels, length, sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = voice.channels?.[channel] ?? buffer.getChannelData(channel), out = copy.getChannelData(channel);
      if (velocity > 0) out.set(data.subarray(Math.max(0, first), Math.max(0, Math.min(data.length, first + length))), Math.max(0, -first));
      else for (let i = 0; i < length; i++) { const j = first - i; out[i] = j >= 0 && j < data.length ? data[j] : 0; }
    }
    frames += length * buffer.numberOfChannels;
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = copy;
    source.playbackRate.value = rate;
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + overlap);
    gain.gain.setValueAtTime(1, when + grain);
    gain.gain.linearRampToValueAtTime(0, when + span);
    source.connect(gain).connect(voice.destination);
    source.start(when);
    source.stop(when + span + .002);
    nodes.push({source, gain});
  }
  return {nodes, frames};
}

// A scrub session over one decoded source. `voices`: [{buffer, destination}] sharing one sample origin (a master,
// or the stems of one render through their temporary monitor strips). Positions are seconds of that audio.
export function createScrubber(context, voices, {start = 0, duration, log = null} = {}) {
  const end = Number.isFinite(duration) ? duration : Math.min(...voices.map(voice => voice.buffer.duration));
  // Channel views are read once per session; getChannelData does not copy.
  const prepared = voices.map(voice => ({...voice,
    channels: Array.from({length: voice.buffer.numberOfChannels}, (_, i) => voice.buffer.getChannelData(i))}));
  const live = new Set();
  const stats = {grains: 0, frames: 0, maxLive: 0, skipped: 0, firstLatency: null, forward: 0, backward: 0, maxRate: 0};
  let position = Math.min(end, Math.max(0, start)), target = position, next = 0, closed = false, moved = null;
  if (context.state !== 'running') context.resume().catch(() => {});

  function pump() {
    if (closed) return;
    const now = context.currentTime;
    if (next < now + .004) next = now + .004;              // after silence or an underrun: start promptly
    while (next < now + SCRUB.lookahead) {
      let velocity = Math.max(-SCRUB.maxRate, Math.min(SCRUB.maxRate, (target - position) / SCRUB.tau));
      const reach = position + velocity * SCRUB.grain;
      if (reach < 0 || reach > end) velocity = ((reach < 0 ? 0 : end) - position) / SCRUB.grain;
      if (Math.abs(velocity) < SCRUB.minRate) {
        position = Math.abs(target - position) < .01 ? target : position;
      } else if (live.size >= SCRUB.maxLive) {
        stats.skipped++;
      } else {
        const {nodes, frames} = scheduleGrain(context, prepared, position, velocity, next);
        for (const node of nodes) {
          live.add(node);
          node.source.onended = () => { node.source.disconnect(); node.gain.disconnect(); live.delete(node); };
        }
        stats.grains++;
        stats.frames += frames;
        stats.maxLive = Math.max(stats.maxLive, live.size);
        stats.maxRate = Math.max(stats.maxRate, Math.abs(velocity));
        stats[velocity > 0 ? 'forward' : 'backward']++;
        if (moved !== null && stats.firstLatency === null) stats.firstLatency = next - moved;
        log?.push({when: next, at: position, velocity});
        if (log && log.length > 2048) log.splice(0, log.length - 2048);
        position += velocity * SCRUB.grain;
      }
      next += SCRUB.grain;
    }
  }
  const timer = setInterval(pump, SCRUB.tick);

  function to(seconds) {
    if (closed) return;
    target = Math.min(end, Math.max(0, seconds));
    if (moved === null && target !== position) moved = context.currentTime;
    pump();
  }
  // Fade out whatever is scheduled and release every node. Safe to call more than once.
  function stop() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    const now = context.currentTime;
    for (const node of live) {
      try {
        node.gain.gain.cancelScheduledValues(now);
        node.gain.gain.setTargetAtTime(0, now, .004);
        node.source.stop(now + .03);
      } catch { node.source.disconnect(); node.gain.disconnect(); live.delete(node); }
    }
  }
  return {to, stop, position: () => position, target: () => target, live: () => live.size, stats, end};
}
