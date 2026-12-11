// SPDX-License-Identifier: GPL-3.0-or-later
// Microphone capture processor. It has no output, so the input is never routed to the speakers (no monitoring).
// It forwards the first input channel in batches with the batch's peak for level and clipping feedback, and the
// context frame of the batch's first sample (#67: a take recorded against the song is placed by these frames).
// Frames are counted from the first sample: the input delivers one render quantum per call, and a quantum without
// input is kept as silence, so the count stays on the clock. The largest difference seen between the count and the
// context's own frame is reported as `drift`, so a take whose input stalled is reported rather than silently misplaced.
const BATCH = 2048;

class MiaTakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(BATCH);
    this.filled = 0;
    this.peak = 0;
    this.start = -1;
    this.count = 0;
    this.missing = 0;
    this.drift = 0;
    this.port.onmessage = event => { if (event.data === 'flush') this.flush(true); };
  }
  flush(final = false) {
    const samples = this.buffer.slice(0, this.filled);
    const frame = this.start < 0 ? -1 : this.start + this.count - this.filled;
    this.port.postMessage({samples, peak: this.peak, final, frame, missing: this.missing, drift: this.drift}, [samples.buffer]);
    this.missing = 0;
    this.drift = 0;
    this.filled = 0;
    this.peak = 0;
  }
  process(inputs) {
    let channel = inputs[0]?.[0];
    if (!channel) {
      // Once audio has begun, a render quantum without input is kept as silence so later audio keeps its place on the
      // clock (#67); the silent frames are counted and reported with the take.
      if (this.start < 0) return true;
      channel = new Float32Array(128);
      this.missing += channel.length;
    }
    // currentFrame is the context frame of this render quantum's first sample.
    if (this.start < 0) this.start = currentFrame;
    const drift = Math.abs(currentFrame - (this.start + this.count));
    if (drift > this.drift) this.drift = drift;
    for (let i = 0; i < channel.length; i++) {
      const value = channel[i];
      this.buffer[this.filled++] = value;
      this.count++;
      const size = value < 0 ? -value : value;
      if (size > this.peak) this.peak = size;
      if (this.filled === BATCH) this.flush();
    }
    return true;
  }
}

registerProcessor('mia-take-capture', MiaTakeCapture);
