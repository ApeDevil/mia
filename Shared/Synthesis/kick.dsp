// SPDX-License-Identifier: GPL-3.0-or-later
import("stdfaust.lib");
freq=nentry("freq",60,20,20000,1); gain=nentry("gain",.5,0,1,.01); gate=button("gate");
env=en.adsr(.001,.17,0,.12,gate);
process=os.osc(43+env*85)*env*gain*.8<:_,_;
effect=_,_;
