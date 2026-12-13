# SPDX-License-Identifier: GPL-3.0-or-later
"""The Mia 0.9 production path, frozen verbatim from b8557a8 (tools/studio.py: processed_track and the mixing,
mastering, loudness and delivery part of render_project), for live Legacy-equivalence checks.

Faust instruments are compiled by LLVM for the host CPU, so instrumental realizations can differ between
processor models; golden digests therefore qualify one CPU class. This reference runs on the same machine as the
code under test, from the same realizations, so every stage after realization is compared on any CPU. The
realization functions themselves are unchanged since 0.9 (their source digest is checked).
"""
import hashlib
import inspect
import json
from pathlib import Path

import numpy as np
import soundfile as sf

# inspect.getsource digest of studio._raw_track, raw_track and check_raw_output (and _faust_lane since #103). At b8557a8 (Mia 0.9) it was
# 60a48945f82e2454f198d5e2ac2a4669a6281c7f93bc23f0a9039beeee37e676. Mia 0.12 changed _raw_track (and
# apply_gain_curve) textually, only to obtain the TimeMap with TimeMap.of and pass it to the engines; under constant
# tempo every expression evaluates exactly as before (tests/test_musical_time.py), and the 0.9 golden digests below
# still bind every stage, realizations included, on the qualified environment. It was then
# 07d36603bbe4ab1dad3534bc5222d4928e3a224cbe559a23708ac02850f3f9d8. The Mia Engine Faust host (#103) moved the Faust lane of
# _raw_track into studio._faust_lane (now also digested), which renders through the Rust libfaust host (tools/faust_host.py) or DawDreamer; the host
# replicates DawDreamer's FaustProcessor with the same libfaust and LLVM, its PCM is compared bit for bit with
# DawDreamer's in check mode, and the 0.9 golden digests still bind the realizations.
REALIZATION_SOURCE = "37ecf8b703070df12ed3385b622bad86cecb7073b893d6a44d38ae0e807014b0"


def realization_source_digest():
    from tools import studio
    return hashlib.sha256("\n".join(inspect.getsource(f) for f in (studio._raw_track, studio.raw_track, studio.check_raw_output, studio._faust_lane)).encode()).hexdigest()


def processed_track(p, t, duration, raw):
    from pedalboard import Pedalboard, HighpassFilter, LowpassFilter, Reverb
    from tools.studio import apply_gain_curve
    x = raw.copy()
    x=apply_gain_curve(x,getattr(t,'gain_curve',None),p.tempo,p.sample_rate)
    fx=t.effects
    x=Pedalboard([HighpassFilter(fx.highpass),LowpassFilter(fx.lowpass),Reverb(room_size=fx.room,damping=.55,wet_level=fx.reverb,dry_level=1-fx.reverb,width=.85)])(x,p.sample_rate)
    x*=10**(t.gain_db/20)
    x[0]*=min(1,1-t.pan);x[1]*=min(1,1+t.pan)
    if t.expression:
        env=np.interp(np.arange(x.shape[1])/p.sample_rate*p.tempo/60,[v.beat for v in t.expression],[v.value for v in t.expression]).astype(np.float32);x*=env
    fade=min(round(.02*p.sample_rate),x.shape[1]);x[:,-fade:]*=np.linspace(1,0,fade)
    if not np.isfinite(x).all():raise ValueError('Nonfinite render '+t.id)
    return x


def render(p, raws, dest: Path):
    """The 0.9 mix of `raws` (track id -> realization), written under `dest`; returns stage PCM identities."""
    from pedalboard import Pedalboard, Compressor
    import dawdreamer as daw
    from tools.pcm import identity
    from tools.studio import ff, render_frames
    from tools.timemap import TimeMap
    for part in ['Stems','Mixes','Masters']:(dest/part).mkdir(parents=True,exist_ok=True)
    path=lambda name:dest/name
    duration=TimeMap(p.tempo,p.sample_rate).seconds(p.beats)+p.tail_seconds;mix=np.zeros((2,round(duration*p.sample_rate)),np.float32)
    groups={g:np.zeros_like(mix) for g in ['classical','electronic']}
    result={}
    for t in p.tracks:
        x=processed_track(p,t,duration,raws[t.id])
        mix+=x;groups[t.bus]+=x
        sf.write(path(f'Stems/{t.id}.wav'),x.T,p.sample_rate,subtype='FLOAT')
    e=daw.RenderEngine(p.sample_rate,512);a=e.make_playback_processor('classical',groups['classical']);b=e.make_playback_processor('electronic',groups['electronic']);bus=e.make_add_processor('master',[1.,1.])
    e.load_graph([(a,[]),(b,[]),(bus,['classical','electronic'])])
    mix=render_frames(e, duration, p.sample_rate)
    peak=float(np.max(np.abs(mix)));headroom=min(1.,10**(-6/20)/max(peak,1e-9));mix*=headroom
    sf.write(path('Mixes/unmastered.wav'),mix.T,p.sample_rate,subtype='PCM_24')
    for g,x in groups.items():sf.write(path('Stems/bus-'+g+'.wav'),(x*headroom).T,p.sample_rate,subtype='FLOAT')
    compressed=Pedalboard([Compressor(threshold_db=p.mastering.compressor_threshold,ratio=p.mastering.compressor_ratio,attack_ms=30,release_ms=250)])(mix,p.sample_rate)
    sf.write(path('Mixes/premaster.wav'),compressed.T,p.sample_rate,subtype='FLOAT')
    target=p.mastering;settings=f'loudnorm=I={target.target_lufs}:TP={target.max_true_peak}:LRA=14'
    r=ff(['-i',path('Mixes/premaster.wav'),'-af',settings+':print_format=json','-f','null','-']);m=json.JSONDecoder().raw_decode(r.stderr[r.stderr.rfind('{'):])[0]
    opts=settings+':linear=true:'+':'.join(f'{a}={m[b]}' for a,b in [('measured_I','input_i'),('measured_TP','input_tp'),('measured_LRA','input_lra'),('measured_thresh','input_thresh'),('offset','target_offset')])
    ff(['-i',path('Mixes/premaster.wav'),'-af',opts,'-ar',p.sample_rate,'-c:a','pcm_s24le',path('Masters/master.wav')])
    ff(['-i',path('Masters/master.wav'),'-c:a','flac',path('Masters/master.flac')])
    for file in sorted(dest.rglob('*')):
        if file.is_file():
            result[str(file.relative_to(dest))]=identity(file)
    result['mix_gain']=headroom
    return result
