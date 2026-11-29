// SPDX-License-Identifier: GPL-3.0-or-later
import("stdfaust.lib");
freq=nentry("freq",440,20,20000,1); gain=nentry("gain",.5,0,1,.01); gate=button("gate");
env=en.adsr(.002,.06,0,.04,gate);
voice=(os.osc(7351)+os.osc(5137)+os.osc(9237))*.12;
process=voice*env*gain<:_,_;
effect=_,_;
