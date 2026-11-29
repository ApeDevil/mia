// SPDX-License-Identifier: GPL-3.0-or-later
import("stdfaust.lib");
freq=nentry("freq",110,20,20000,1); gain=nentry("gain",.5,0,1,.01); gate=button("gate");
env=en.adsr(.015,.15,.75,.3,gate);
voice=(.7*os.osc(freq)+.18*os.osc(freq*2)+.09*os.sawtooth(freq)):fi.lowpass(2,600);
process=voice*env*gain*.5<:_,_;
effect=_,_;
