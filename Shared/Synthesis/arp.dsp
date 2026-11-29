// SPDX-License-Identifier: GPL-3.0-or-later
import("stdfaust.lib");
freq=nentry("freq",440,20,20000,1); gain=nentry("gain",.5,0,1,.01); gate=button("gate");
env=en.adsr(.008,.22,.12,.7,gate);
voice=os.osc(freq+os.osc(freq*2)*freq*.35)+.22*os.osc(freq*3);
process=voice*gain*env*.22<:_,_;
effect=_,_;
