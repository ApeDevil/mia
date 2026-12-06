// SPDX-License-Identifier: GPL-3.0-or-later
// Microphone capture processor. It has no output, so the input is never routed to the speakers (no monitoring).
// It forwards the first input channel in batches with the batch's peak for level and clipping feedback.
const BATCH = 2048;

class MiaTakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(BATCH);
    this.filled = 0;
    this.peak = 0;
    this.port.onmessage = event => { if (event.data === 'flush') this.flush(true); };
  }
  flush(final = false) {
    const samples = this.buffer.slice(0, this.filled);
    this.port.postMessage({samples, peak: this.peak, final}, [samples.buffer]);
    this.filled = 0;
    this.peak = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      const value = channel[i];
      this.buffer[this.filled++] = value;
      const size = value < 0 ? -value : value;
      if (size > this.peak) this.peak = size;
      if (this.filled === BATCH) this.flush();
    }
    return true;
  }
}

registerProcessor('mia-take-capture', MiaTakeCapture);
