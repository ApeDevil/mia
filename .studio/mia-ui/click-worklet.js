// SPDX-License-Identifier: GPL-3.0-or-later
// The metronome and count-in on the audio thread (#88). The main thread sends the plan once per start ({type:'play'}:
// the context time at which song position `song` is rendered, the loop, the song length, the clicks in song seconds and
// the count-in clicks in context seconds); every click is then synthesized here, on its exact frame, whatever the main
// thread is doing. The click is the earlier oscillator click: a sine at 1000 Hz (1500 Hz accented) that starts at full
// level (0.6, or 1 accented) on its frame and decays exponentially to 0.0001 over 30 ms.
const CLICK = {hz: 1000, accent: 1500, seconds: 0.03, floor: 0.0001};

class MiaClick extends AudioWorkletProcessor {
  constructor() {
    super();
    this.plan = null;          // {at, song, loop, duration, clicks: [{seconds, accent}], countIn: [{at, accent}]}
    this.enabled = true;
    this.voices = [];          // sounding clicks: {start (frame), hz, level}
    this.fired = 0;
    this.port.onmessage = ({data}) => {
      if (data.type === 'play') { this.plan = data.plan; this.voices = []; }
      else if (data.type === 'stop') { this.plan = null; this.voices = []; }
      else if (data.type === 'close') { this.plan = null; this.voices = []; this.closed = true; }
      else if (data.type === 'enabled') this.enabled = Boolean(data.on);
      else if (data.type === 'stats') this.port.postMessage({type: 'stats', fired: this.fired, frame: currentFrame});
    };
  }

  // The song position rendered at context time c.
  songAt(c) {
    const {at, song, loop, duration} = this.plan;
    const elapsed = c - at;
    if (elapsed < 0) return song;
    if (!loop) return Math.min(duration, song + elapsed);
    const length = loop.end - loop.start;
    return loop.start + ((song - loop.start + elapsed) % length);
  }

  // Click onsets (context seconds) in [c0, c1).
  onsets(c0, c1) {
    const plan = this.plan, out = [];
    for (const tick of plan.countIn) if (tick.at >= c0 && tick.at < c1) out.push({at: tick.at, accent: tick.accent});
    let c = Math.max(c0, plan.at);
    let guard = 0;
    while (c < c1 - 1e-12 && guard++ < 64) {
      const s = this.songAt(c);
      const room = plan.loop ? plan.loop.end - s : plan.duration - s;
      if (room <= 1e-9) { if (!plan.loop) break; c += 1e-6; continue; }
      const span = Math.min(c1 - c, room), s1 = s + span;
      for (const k of plan.clicks) if (k.seconds >= s - 1e-9 && k.seconds < s1 - 1e-9) out.push({at: c + k.seconds - s, accent: k.accent});
      c += span;
    }
    return out;
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    const frames = out.length, rate = sampleRate, first = currentFrame;
    if (this.plan && this.enabled) {
      for (const onset of this.onsets(first / rate, (first + frames) / rate)) {
        this.voices.push({start: Math.max(first, Math.round(onset.at * rate)), hz: onset.accent ? CLICK.accent : CLICK.hz, level: onset.accent ? 1 : 0.6});
        this.fired++;
      }
    }
    if (this.closed) return false;
    if (!this.voices.length) return true;
    const length = Math.round((CLICK.seconds + 0.01) * rate), decay = CLICK.seconds * rate;
    for (const voice of this.voices) {
      const ratio = Math.log(CLICK.floor / voice.level) / decay;
      const step = 2 * Math.PI * voice.hz / rate;
      for (let i = Math.max(0, voice.start - first); i < frames; i++) {
        const n = first + i - voice.start;
        if (n >= length) break;
        // Exponential decay to the floor at 30 ms, then held there until the click stops 10 ms later.
        const level = n < decay ? voice.level * Math.exp(ratio * n) : CLICK.floor;
        out[i] += level * Math.sin(step * n);
      }
    }
    this.voices = this.voices.filter(voice => first + frames - voice.start < length);
    return true;
  }
}

registerProcessor('mia-click', MiaClick);
