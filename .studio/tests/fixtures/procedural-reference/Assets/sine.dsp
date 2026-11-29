// SPDX-License-Identifier: CC0-1.0
import("stdfaust.lib");

freq = hslider("freq", 440, 20, 20000, 1);
gate = button("gate");
gain = hslider("gain", 0.5, 0, 1, 0.01);
tone = os.osc(freq) * en.adsr(0.008, 0.04, 0.8, 0.10, gate) * gain * 0.35;
process = tone, tone;
effect = _, _;
