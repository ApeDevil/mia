# SPDX-License-Identifier: GPL-3.0-or-later
"""Thin sfizz C API adapter; synthesis remains entirely in upstream sfizz.

Two hosts make the same sequence of sfizz calls on the same library (#124, docs/architecture/sfizz-host.md): Mia's
Rust core (`mia_core.sfizz_render`, one native loop) and the original ctypes adapter below. Their PCM is
bit-identical. The switch is the environment variable MIA_NATIVE_SFIZZ:
- `auto` (default): the Rust host when the image's mia_core carries it, otherwise ctypes;
- `on`: the Rust host, and an error if it is missing;
- `off`: ctypes only;
- `check`: render with both and refuse any difference (the test suite's differential gate).
"""
import ctypes as c
import os
from pathlib import Path
import numpy as np
from .paths import RUNTIME
from .timemap import TimeMap
# Event kinds sort note-offs first, then a keyswitch press and release, then note-ons at one frame.
OFF, KEYSWITCH_ON, KEYSWITCH_OFF, ON = 0, .25, .5, 1
BLOCK = 512
SWITCH = "MIA_NATIVE_SFIZZ"
# The Rust host's event actions (mia_core.sfizz_render).
NOTE_OFF, NOTE_ON, HD_NOTE_ON = 0, 1, 2
_host = None


def mode():
    value = os.environ.get(SWITCH, "auto").strip().lower() or "auto"
    if value not in ("auto", "on", "off", "check"):
        raise ValueError(f"{SWITCH} must be auto, on, off or check, not {value!r}")
    return value


def host():
    """The mia_core module when the switch selects its sfizz host, otherwise None."""
    global _host
    selected = mode()
    if selected == "off":
        return None
    if _host is None:
        try:
            import mia_core
        except ImportError:
            mia_core = None
        if mia_core is None or not hasattr(mia_core, "sfizz_render"):
            if selected in ("on", "check"):
                raise RuntimeError(f"{SWITCH}={selected} but Mia's sfizz host (mia_core.sfizz_render) is not installed")
            return None
        _host = mia_core
    return _host


def checking():
    return mode() == "check" and host() is not None


def identity():
    """The host that renders sfizz Instruments, for realization requests, or None for the ctypes adapter (whose
    requests stay as they were). A ported stage is a new identity (D2), whatever the PCM."""
    module = host()
    if module is None:
        return None
    return {"host": module.SFIZZ_HOST, "module": module.__version__, "check": mode() == "check"}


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
    library=str(library) if library else 'libsfizz.so'
    source = Path(path).resolve()
    # Freewheeling cannot wait for requests still queued outside the loader pool.
    # Apply the offline RAM policy after any authored control blocks or includes.
    text = source.read_bytes()
    if b"\0" in text:
        raise ValueError(f"Invalid NUL in SFZ {source}")
    offline = text + b"\n<control> hint_ram_based=1\n"
    events=[];time_map=tempo if isinstance(tempo,TimeMap) else TimeMap(tempo,sr)   # tempo: a TimeMap, or a constant BPM
    for n in notes:
        offset=getattr(n,'offset_ms',0)
        start=time_map.frame_float_round(n.beat,offset);end=time_map.frame_float_round(n.beat+n.duration,offset)
        hd=getattr(n,'velocity_hd',None);switch=getattr(n,'keyswitch',None)
        if switch is not None:
            events.extend([(start,KEYSWITCH_ON,switch,127,-1),(start,KEYSWITCH_OFF,switch,0,-1)])
        events.extend([(start,ON,n.pitch,n.velocity,-1 if hd is None else hd),(end,OFF,n.pitch,0,-1)])
    events.sort()
    frames=round(duration*sr)
    module=host()
    if module is not None:
        out=_render_native(module,library,source,offline,events,sr,frames)
        if not checking():
            return out
    reference=_render_ctypes(library,source,offline,events,sr,frames)
    if checking():
        return same(reference,out,f"sfizz render of {source.name}")
    return reference


def _render_native(module,library,source,offline,events,sr,frames):
    """The Rust host: the same calls as _render_ctypes, made in one native loop (mia_core.sfizz_render)."""
    calls=[]
    for time,kind,pitch,vel,hd in events:
        action=HD_NOTE_ON if kind==ON and hd>=0 else NOTE_ON if kind in (ON,KEYSWITCH_ON) else NOTE_OFF
        # hd/127 is computed in Python as ctypes did; the host converts it to C float as ctypes does.
        calls.append((int(time),action,int(pitch),int(vel),hd/127 if action==HD_NOTE_ON else -1.0))
    data=module.sfizz_render(library,str(source).encode(),offline,float(sr),frames,calls)
    # bytes are immutable; callers mix the lanes in place.
    return np.frombuffer(data,np.float32).reshape(2,frames).copy()


def _render_ctypes(library,source,offline,events,sr,frames):
    lib=c.CDLL(library)
    ptr=c.c_void_p
    for name,args,result in [('sfizz_create_synth',[],ptr),('sfizz_free',[ptr],None),('sfizz_enable_freewheeling',[ptr],None),('sfizz_set_sample_rate',[ptr,c.c_float],None),('sfizz_set_samples_per_block',[ptr,c.c_int],None),('sfizz_load_string',[ptr,c.c_char_p,c.c_char_p],c.c_bool),('sfizz_send_note_on',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_send_note_off',[ptr,c.c_int,c.c_int,c.c_int],None),('sfizz_send_hd_note_on',[ptr,c.c_int,c.c_int,c.c_float],None),('sfizz_render_block',[ptr,c.POINTER(c.POINTER(c.c_float)),c.c_int,c.c_int],None)]:
        fn=getattr(lib,name);fn.argtypes=args;fn.restype=result
    synth=lib.sfizz_create_synth()
    try:
        lib.sfizz_enable_freewheeling(synth);lib.sfizz_set_sample_rate(synth,sr);lib.sfizz_set_samples_per_block(synth,BLOCK)
        if not lib.sfizz_load_string(synth, str(source).encode(), offline):
            raise RuntimeError(f"sfizz could not load {source}")
        idx=0;out=np.zeros((2,frames),np.float32)
        block=np.zeros((2,BLOCK),np.float32)
        pointers=(c.POINTER(c.c_float)*2)(*[ch.ctypes.data_as(c.POINTER(c.c_float)) for ch in block])
        for start in range(0,out.shape[1],BLOCK):
            size=min(BLOCK,out.shape[1]-start)
            while idx<len(events) and events[idx][0]<start+size:
                time,kind,pitch,vel,hd=events[idx]
                if kind==ON and hd>=0:lib.sfizz_send_hd_note_on(synth,time-start,pitch,hd/127)
                elif kind in (ON,KEYSWITCH_ON):lib.sfizz_send_note_on(synth,time-start,pitch,vel)
                else:lib.sfizz_send_note_off(synth,time-start,pitch,vel)
                idx+=1
            lib.sfizz_render_block(synth,pointers,2,size);out[:,start:start+size]=block[:,:size]
        return out
    finally:lib.sfizz_free(synth)


def same(reference, rendered, what):
    """The check mode's gate: bit-identical PCM or a refusal that says where it differs."""
    reference = np.asarray(reference, np.float32)
    rendered = np.asarray(rendered, np.float32)
    if reference.shape != rendered.shape:
        raise AssertionError(f"{what}: sfizz host returned {rendered.shape}, ctypes {reference.shape}")
    differs = np.nonzero(reference.view(np.uint32) != rendered.view(np.uint32))
    if differs[0].size:
        raise AssertionError(f"{what}: sfizz host differs from ctypes at {differs[0].size} samples, first at "
                             f"channel {int(differs[0][0])} frame {int(differs[-1][0])}")
    return rendered
