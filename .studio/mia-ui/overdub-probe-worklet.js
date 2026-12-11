// SPDX-License-Identifier: GPL-3.0-or-later
// Evidence for synchronized overdubbing (#66): records, in the audio context's own sample clock, where two signals
// begin. Input 0 is the accompaniment bus (song and metronome), input 1 the Keyboard's live output. It keeps only the
// first sample of each render quantum that rises above a threshold after a quiet stretch (an onset), at most
// `limit` per input, so it holds a few kilobytes whatever runs through it. It exists only while a check asks for it
// (tests/browser/verify-overdub.cjs) and plays nothing.
class OverdubProbe extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const {threshold = 0.02, quiet = 0.03, limit = 400} = options.processorOptions || {};
    this.threshold = threshold; this.limit = limit;
    this.quietFrames = Math.round(quiet * sampleRate);
    this.onsets = [[], []]; this.silent = [this.quietFrames, this.quietFrames];
    this.port.onmessage = event => {
      if (event.data === 'read') this.port.postMessage({onsets: this.onsets, sampleRate, frame: currentFrame});
      if (event.data === 'stop') this.stopped = true;
    };
  }
  process(inputs) {
    for (let i = 0; i < 2; i++) {
      const channels = inputs[i] || [];
      const length = channels[0]?.length || 128;
      for (let k = 0; k < length; k++) {
        let value = 0;
        for (const channel of channels) value = Math.max(value, Math.abs(channel[k]));
        if (value >= this.threshold) {
          if (this.silent[i] >= this.quietFrames && this.onsets[i].length < this.limit) this.onsets[i].push(currentFrame + k);
          this.silent[i] = 0;
        } else this.silent[i]++;
      }
    }
    return !this.stopped;
  }
}
registerProcessor('overdub-probe', OverdubProbe);
