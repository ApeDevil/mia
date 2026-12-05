# SPDX-License-Identifier: GPL-3.0-or-later
"""Thin sfizz C API adapter; synthesis remains entirely in upstream sfizz."""
import ctypes as c
from pathlib import Path
import numpy as np
from .paths import RUNTIME
from .timemap import TimeMap
# Event kinds sort note-offs first, then a keyswitch press and release, then note-ons at one frame.
OFF, KEYSWITCH_ON, KEYSWITCH_OFF, ON = 0, .25, .5, 1
def library_path():
    """The native library the renderer loads: the local build, else the system library, else None."""
    import ctypes.util
    candidates=sorted((RUNTIME/'sfizz-build').rglob('libsfizz.so'))
    if candidates:return candidates[0].resolve()
    name=ctypes.util.find_library('sfizz')
    if name:
        for folder in ('/usr/lib/x86_64-linux-gnu','/usr/lib/aarch64-linux-gnu','/usr/local/lib','/usr/lib','/lib'):
            if (Path(folder)/name).is_file():return (Path(folder)/name).resolve()
    return None
def render(path,notes,tempo,sr,duration):
    library=library_path()
    lib=c.CDLL(str(library) if library else 'libsfizz.so')
    ptr=c.c_void_p
    for name,args,result in [('sfizz_create_synth',[],ptr),('sfizz_free',[ptr],None),('sfizz_enable_freewheeling',[ptr],None),('sfizz_set_sample_rate',[ptr,c.c_float],None),('sfizz_set_samples_per_block',[ptr,c.c_int],None),('sfizz_load_string',[ptr,c.c_char_p,c.c_char_p],c.c_bool),('sfizz_send_note_on',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_send_note_off',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_send_hd_note_on',[ptr,c.c_int,c.c_int,c.c_float],None),('sfizz_render_block',[ptr,c.POINTER(c.POINTER(c.c_float)),c.c_int,c.c_int],None)]:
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
        events=[];time_map=tempo if isinstance(tempo,TimeMap) else TimeMap(tempo,sr)   # tempo: a TimeMap, or a constant BPM
        for n in notes:
            offset=getattr(n,'offset_ms',0)
            start=time_map.frame_float_round(n.beat,offset);end=time_map.frame_float_round(n.beat+n.duration,offset)
            hd=getattr(n,'velocity_hd',None);switch=getattr(n,'keyswitch',None)
            if switch is not None:
                events.extend([(start,KEYSWITCH_ON,switch,127,-1),(start,KEYSWITCH_OFF,switch,0,-1)])
            events.extend([(start,ON,n.pitch,n.velocity,-1 if hd is None else hd),(end,OFF,n.pitch,0,-1)])
        events.sort();idx=0;out=np.zeros((2,round(duration*sr)),np.float32)
        block=np.zeros((2,512),np.float32)
        pointers=(c.POINTER(c.c_float)*2)(*[ch.ctypes.data_as(c.POINTER(c.c_float)) for ch in block])
        for start in range(0,out.shape[1],512):
            size=min(512,out.shape[1]-start)
            while idx<len(events) and events[idx][0]<start+size:
                time,kind,pitch,vel,hd=events[idx]
                if kind==ON and hd>=0:lib.sfizz_send_hd_note_on(synth,time-start,pitch,hd/127)
                elif kind in (ON,KEYSWITCH_ON):lib.sfizz_send_note_on(synth,time-start,pitch,vel)
                else:lib.sfizz_send_note_off(synth,time-start,pitch,vel)
                idx+=1
            lib.sfizz_render_block(synth,pointers,2,size);out[:,start:start+size]=block[:,:size]
        return out
    finally:lib.sfizz_free(synth)
