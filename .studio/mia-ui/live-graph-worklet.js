// SPDX-License-Identifier: GPL-3.0-or-later
// The AudioWorklet of a live graph voice (#59): one note of a native Graph Instrument (live-graph-dsp.js), computed by
// the compiled DSP (#92). The page passes the compiled WebAssembly.Module with each note; the first note of a page
// instantiates it, and every later voice in this audio context shares that instance.
//
// The node is created for one note with its program, values, frequency and curved velocity. Two a-rate parameters,
// scheduled sample-accurately by the page, drive it: `gate` (1 from the onset while the key is held, 0 at the key
// release) and `kill` (1 when the voice must stop at once, after the page's steal or all-notes-off fade). Before the
// gate first opens the voice is silent and does not advance. After the release it follows the offline voice life:
// alive until the release horizon and the Instrument's tail, then a 5 ms fade; then it ends and says so.
import {LIVE_GRAPH, createVoice, lifeOf, liveEngine} from '/live-graph-dsp.js';

let engine = null, engineKey = null;

class LiveGraphVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'gate', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate'},
      {name: 'kill', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'a-rate'}];
  }

  constructor(options) {
    super();
    const {program, values, hz, velocity, dsp} = options.processorOptions;
    this.program = program; this.values = values; this.velocity = velocity;
    if (engineKey !== dsp.key) { engine = liveEngine(dsp.module); engineKey = dsp.key; }
    this.voice = createVoice(program, {values, hz, sampleRate, engine});
    this.frame = -1;          // frames since the onset; -1 before it
    this.off = null;          // frame of the key release
    this.life = null;
    this.done = false;
    this.gv = new Float64Array(LIVE_GRAPH.block); this.damp = new Float64Array(LIVE_GRAPH.block);
  }

  finish() {
    this.done = true;
    this.voice.free();
    this.port.postMessage({ended: currentTime});
    return false;
  }

  // The block's note signal is decided sample by sample (onset, release, kill, the final fade); the voice then renders
  // the samples it sounds in one call (#80), and the fade is applied to them.
  process(inputs, outputs, parameters) {
    if (this.done) return false;
    const output = outputs[0], left = output[0], right = output[1] || null;
    const gate = parameters.gate, kill = parameters.kill, frames = left.length;
    if (this.gv.length < frames) { this.gv = new Float64Array(frames); this.damp = new Float64Array(frames); }
    const gv = this.gv, damp = this.damp;
    let start = 0, n = 0, end = false;
    for (let i = 0; i < frames; i++) {
      if ((kill.length > 1 ? kill[i] : kill[0]) > 0.5) { end = true; break; }
      const open = (gate.length > 1 ? gate[i] : gate[0]) > 0.5;
      if (this.frame < 0) {
        if (!open) { start = i + 1; continue; }
        this.frame = 0;
      } else this.frame++;
      if (this.off == null && !open) {
        this.off = this.frame;
        this.life = lifeOf(this.program, this.values, {offFrame: this.frame, sampleRate});
      }
      let d = 1;
      if (this.life) {
        const past = this.frame - this.life.end;
        if (past >= this.life.fade) { end = true; break; }
        if (past >= 0) d = 1 - (past + 1) / this.life.fade;
      }
      gv[n] = this.off == null ? this.velocity : -1; damp[n] = d; n++;
    }
    left.fill(0, 0, start); right?.fill(0, 0, start);
    for (let c = 0; c < n; c += LIVE_GRAPH.block) {      // one call per render quantum of up to `block` frames
      const m = Math.min(LIVE_GRAPH.block, n - c), voice = this.voice.render(c ? gv.subarray(c) : gv, m), l = voice.left, r = voice.right;
      for (let j = 0; j < m; j++) { const d = damp[c + j]; left[start + c + j] = l[j] * d; if (right) right[start + c + j] = r[j] * d; }
    }
    left.fill(0, start + n); right?.fill(0, start + n);
    return end ? this.finish() : true;
  }
}

registerProcessor('mia-live-graph-voice', LiveGraphVoice);
