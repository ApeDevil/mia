# SPDX-License-Identifier: GPL-3.0-or-later
"""Thin sfizz C API adapter; synthesis remains entirely in upstream sfizz."""
import ctypes as c
from pathlib import Path
import numpy as np
from .paths import STUDIO
def render(path,notes,tempo,sr,duration):
    candidates=list((STUDIO/'.local/sfizz-build').rglob('libsfizz.so'))
    lib=c.CDLL(str(candidates[0]) if candidates else 'libsfizz.so')
    ptr=c.c_void_p
    for name,args,result in [('sfizz_create_synth',[],ptr),('sfizz_free',[ptr],None),('sfizz_enable_freewheeling',[ptr],None),('sfizz_set_sample_rate',[ptr,c.c_float],None),('sfizz_set_samples_per_block',[ptr,c.c_int],None),('sfizz_load_string',[ptr,c.c_char_p,c.c_char_p],c.c_bool),('sfizz_send_note_on',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_send_note_off',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_render_block',[ptr,c.POINTER(c.POINTER(c.c_float)),c.c_int,c.c_int],None)]:
        fn=getattr(lib,name);fn.argtypes=args;fn.restype=result
    synth=lib.sfizz_create_synth()
    try:
        lib.sfizz_enable_freewheeling(synth);lib.sfizz_set_sample_rate(synth,sr);lib.sfizz_set_samples_per_block(synth,512)
        source = Path(path).resolve()
        # Freewheeling cannot wait for requests still queued outside the loader pool.
        # Apply the offline RAM policy after any authored control blocks or includes.
        text = source.read_bytes()
        if b"\0" in text:
            raise ValueError(f"Invalid NUL in SFZ {source}")
        offline = text + b"\n<control> hint_ram_based=1\n"
        if not lib.sfizz_load_string(synth, str(source).encode(), offline):
            raise RuntimeError(f"sfizz could not load {source}")
        events=[]
        for n in notes:
            start=round(n.beat*60/tempo*sr);end=round((n.beat+n.duration)*60/tempo*sr)
            events.extend([(start,1,n.pitch,n.velocity),(end,0,n.pitch,0)])
        events.sort();idx=0;out=np.zeros((2,round(duration*sr)),np.float32)
        block=np.zeros((2,512),np.float32)
        pointers=(c.POINTER(c.c_float)*2)(*[ch.ctypes.data_as(c.POINTER(c.c_float)) for ch in block])
        for start in range(0,out.shape[1],512):
            size=min(512,out.shape[1]-start)
            while idx<len(events) and events[idx][0]<start+size:
                time,on,pitch,vel=events[idx]
                (lib.sfizz_send_note_on if on else lib.sfizz_send_note_off)(synth,time-start,pitch,vel);idx+=1
            lib.sfizz_render_block(synth,pointers,2,size);out[:,start:start+size]=block[:,:size]
        return out
    finally:lib.sfizz_free(synth)
