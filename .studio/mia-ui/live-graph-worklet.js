// SPDX-License-Identifier: GPL-3.0-or-later
// The AudioWorklet of a live graph voice (#59): one note of a native Graph Instrument (live-graph-dsp.js).
//
// The node is created for one note with its program, values, frequency and curved velocity. Two a-rate parameters,
// scheduled sample-accurately by the page, drive it: `gate` (1 from the onset while the key is held, 0 at the key
// release) and `kill` (1 when the voice must stop at once, after the page's steal or all-notes-off fade). Before the
// gate first opens the voice is silent and does not advance. After the release it follows the offline voice life:
// alive until the release horizon and the Instrument's tail, then a 5 ms fade; then it ends and says so.
import {createVoice, lifeOf} from '/live-graph-dsp.js';

class LiveGraphVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'gate', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate'},
      {name: 'kill', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate'}];
  }

  constructor(options) {
    super();
    const {program, values, hz, velocity} = options.processorOptions;
    this.program = program; this.values = values; this.velocity = velocity;
    this.voice = createVoice(program, {values, hz, sampleRate});
    this.frame = -1;          // frames since the onset; -1 before it
    this.off = null;          // frame of the key release
    this.life = null;
    this.done = false;
  }

  finish() {
    this.done = true;
    this.port.postMessage({ended: currentTime});
    return false;
  }

  process(inputs, outputs, parameters) {
    if (this.done) return false;
    const output = outputs[0], left = output[0], right = output[1] || null;
    const gate = parameters.gate, kill = parameters.kill;
    for (let i = 0; i < left.length; i++) {
      if ((kill.length > 1 ? kill[i] : kill[0]) > 0.5) {
        left.fill(0, i); right?.fill(0, i);
        return this.finish();
      }
      const open = (gate.length > 1 ? gate[i] : gate[0]) > 0.5;
      if (this.frame < 0) {
        if (!open) { left[i] = 0; if (right) right[i] = 0; continue; }
        this.frame = 0;
      } else this.frame++;
      if (this.off == null && !open) {
        this.off = this.frame;
        this.life = lifeOf(this.program, this.values, {offFrame: this.frame, sampleRate});
      }
      let gv = this.off == null ? this.velocity : -1, damp = 1;
      if (this.life) {
        const past = this.frame - this.life.end;
        if (past >= this.life.fade) {
          left.fill(0, i); right?.fill(0, i);
          return this.finish();
        }
        if (past >= 0) damp = 1 - (past + 1) / this.life.fade;
      }
      const out = this.voice.step(gv);
      left[i] = out[0] * damp;
      if (right) right[i] = out[1] * damp;
    }
    return true;
  }
}

registerProcessor('mia-live-graph-voice', LiveGraphVoice);
