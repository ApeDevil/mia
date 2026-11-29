// SPDX-License-Identifier: CC0-1.0
import("stdfaust.lib");

gate = button("gate");
gain = hslider("gain", 0.5, 0, 1, 0.01);
noise = no.noise : fi.highpass(1, 900) : fi.lowpass(1, 7000);
hit = noise * en.adsr(0.003, 0.03, 0.25, 0.035, gate) * gain * 0.5;
process = hit, hit;
effect = _, _;
