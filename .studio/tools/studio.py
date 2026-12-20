# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared CPU studio CLI: real validation, compilation, rendering and reporting."""
import argparse, hashlib, html, importlib.metadata, json, os, platform, shutil, subprocess, sys, time
from pathlib import Path
import numpy as np
import soundfile as sf
from .model import Project, Track, sampler_region
from .audio_tracks import AudioExecutionTrack, dependencies
from .composition import execution, read_project
from .timemap import TimeMap
from .vocal import VocalTrack
from . import paths, output_pool
from .engine_executor import owned
from .evidence_store import Ledger as EvidenceLedger
from .paths import STUDIO, locate, outdir, repdir, midi_dir, audio_path, audio_files, project_dir, registry
safe_path=paths.resolve
def dump(path,data):
    paths.guard_write(path)
    path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(data,indent=2,allow_nan=False)+'\n')
def sha(path):
    h=hashlib.sha256()
    with open(path,'rb') as f:
        for b in iter(lambda:f.read(1048576),b''):h.update(b)
    return h.hexdigest()
def load_source(name):
    return read_project(locate(name).read_bytes())

def load(name, performance=None):
    """Engine input of the current revision: the selected Performance, or a named one ('neutral' allowed)."""
    from .performance import SELECTED
    return execution(load_source(name), SELECTED if performance is None else performance)


def render_identity(p, performance=None, production=None):
    """Layered identity of the manifest a render was made from (v2 only): Composition, Performance, realization
    selections and Production are paired explicitly."""
    from .performance import SELECTED, find, identities, render_dependency
    raw = locate(p.id).read_bytes()
    source = read_project(raw)
    if getattr(source, 'schema_version', 1) != 2:
        return None
    chosen = find(source, SELECTED if performance is None else performance)
    ids = identities(source, raw, production)
    return {**ids, "performance": chosen.id if chosen else "neutral", "production_id": ids["selected_production"],
            "render_dependency": render_dependency(source, chosen.id if chosen else "neutral", production)}

def runtime_key(f):
    """Checksum key of a runtime file, spelled .studio/.local/... wherever the runtime folder lives (a link to a
    shared folder, or the container's MIA_RUNTIME_ROOT)."""
    return paths.key(f)
def validate(p, *, allow_empty=False):
    if not p.tracks and not allow_empty:raise ValueError("Nothing to render yet: place Clips, Audio Clips or vocal phrases on a Track first")
    assets=registry(p)
    checked={}
    from .graph_kits import is_kit, kit_dependencies
    for i in p.instruments:
        path=safe_path(i.path,p)
        kit=is_kit(i)
        if not path.exists() and i.engine=='surge':
            from .runtime_identity import unavailable_engines
            reason=unavailable_engines().get('surge_xt')
            if reason:raise ValueError(f'Instrument {i.id}: Surge XT is unavailable in this runtime ({reason})')
        if not path.exists():raise ValueError('Missing instrument '+i.path)
        if path.is_file():checked[i.path]=sha(path)
        if i.engine=='sfizz':
            definition = path.read_text()
            if kit:
                checked.update(kit_dependencies(p, i, path))
            elif i.sample_pitch is not None and definition.strip() != sampler_region(i.sample_pitch):
                raise ValueError("SFZ does not match the project's sample pitch mapping")
            mapped=[]
            for line in definition.splitlines():
                if 'sample=' in line:
                    sample=line.split('sample=',1)[1].split(' pitch_keycenter=',1)[0]
                    resolved=(path.parent/sample).resolve()
                    if not any(resolved.is_relative_to(base.resolve()) for base in (paths.workspace(), *paths.shared_layers())) or not resolved.is_file():raise ValueError('Missing SFZ sample '+sample)
                    mapped.append(resolved)
            declared={safe_path(assets[a]['path'],p) for a in i.assets if a in assets}
            if set(mapped)!=declared:raise ValueError('SFZ mapping and declared assets differ')
            if not mapped:raise ValueError('Empty SFZ mapping')
        if i.engine=='graph':
            from .native_instruments import validate_instrument
            checked.update(validate_instrument(p,i))
        if i.engine=='surge':
            for f in sorted(path.rglob('*')):
                if f.is_file():checked[runtime_key(f)]=sha(f)
        if i.engine=='sfizz':
            libs=list((paths.RUNTIME/'sfizz-build').rglob('libsfizz.so'))
            if libs:checked[runtime_key(libs[0])]=sha(libs[0])
        for aid in i.assets:
            if aid not in assets:raise ValueError('Unresolved asset '+aid)
            a=assets[aid];file=safe_path(a['path'],p)
            if not file.exists() or sha(file)!=a['sha256']:raise ValueError('Missing or changed asset '+a['path'])
            checked[a['path']]=a['sha256']
            if a.get("origin_kind") == "recorded-sampler":
                from .audio_instruments import dependencies as sampler_dependencies
                checked.update(sampler_dependencies(p, i, a))
            if a.get("origin_kind") == "graph-sound":
                from .mia_sound import digest

                graph_ref = a["graph_snapshot"]
                snapshot = paths.resolve(graph_ref, p)
                if (sha(snapshot) != a["graph_snapshot_sha256"]
                        or digest(json.loads(snapshot.read_text())) != a["execution_revision"]
                        or hashlib.sha256(a["generation"].encode()).hexdigest() != a["dsp_sha256"]):
                    raise ValueError(f"Graph sampler provenance differs for {aid}")
                checked[graph_ref] = a["graph_snapshot_sha256"]
                if aid.startswith("graph-sample-"):
                    asset_ref = paths.graph_sample_reference(aid, "asset.json")
                    if not kit and path != paths.resolve(paths.graph_sample_reference(aid, "sound.sfz"), p):
                        raise ValueError(f"Graph sampler mapping differs for {aid}")
                    if digest({key: value for key, value in a.items()
                               if key not in {"id", "path", "graph_snapshot","graph_snapshot_sha256"}}) != aid.removeprefix("graph-sample-"):
                        raise ValueError(f"Graph sample registration checksum differs for {aid}")
                    if (i.sample_pitch is None or i.sample_pitch.model_dump() != a.get("sample_pitch")):
                        raise ValueError(f"Graph sample pitch mapping differs for {aid}")
                    checked[asset_ref] = sha(paths.resolve(asset_ref, p))
    for track in p.tracks:
        if isinstance(track, AudioExecutionTrack):
            for clip in track.clips:
                for record, _ in dependencies(p, clip):
                    checked[record["path"]] = record["sha256"]
                    if "original" in record:
                        checked[record["original"]] = record["original_sha256"]
    return {'valid':True,'project':p.id,'notes':sum(len(t.notes) for t in p.tracks if isinstance(t, Track)),'source_checksums':checked}

def compile_project(p):
    """Write the derived MIDI projection. Execution lanes become separate MIDI tracks and channels."""
    import mido
    from .timemap import midi_meta, performed_beat
    validate(p);dest=midi_dir(p);dest.mkdir(parents=True,exist_ok=True)
    time_map=TimeMap.of(p)
    full=mido.MidiFile(type=1,ticks_per_beat=960)
    # Tempo and meter from the TimeMap; constant 4/4 gives the historical pair at tick 0.
    temporal,temporal_report=midi_meta(time_map,p.beats)
    meta=mido.MidiTrack();last=0
    for tick,kind,value in temporal:
        message=mido.MetaMessage('set_tempo',tempo=value) if kind=='set_tempo' else mido.MetaMessage('time_signature',numerator=value[0],denominator=value[1])
        message.time=tick-last;last=tick;meta.append(message)
    full.tracks.append(meta)
    instrument_tracks = [t for t in p.tracks if isinstance(t, Track)]
    notes_report = {"lanes": {}, "limitations": list(temporal_report["limitations"])}
    if not time_map.constant_tempo:
        notes_report["tempo_steps_max_error_seconds"] = temporal_report["max_timing_error_seconds"]
    channel = 0
    for t in instrument_tracks:
        lanes = {}
        for n in t.notes:
            lanes.setdefault(getattr(n, 'lane', 0), []).append(n)
        tracks = []
        for lane in sorted(lanes):
            if channel == 9:
                channel += 1
            ch = channel
            channel += 1
            name = t.name if lane == 0 else f"{t.name} lane {lane + 1}"
            track=mido.MidiTrack([mido.MetaMessage('track_name',name=name.encode('ascii','replace').decode())]);events=[]
            for n in lanes[lane]:
                offset = getattr(n, 'offset_ms', 0)
                start = performed_beat(time_map, n.beat, offset)
                end = performed_beat(time_map, n.beat + n.duration, offset)
                switch = getattr(n, 'keyswitch', None)
                if switch is not None:
                    events.extend([(time_map.ticks(start),.25,switch,100),(time_map.ticks(start),.5,switch,0)])
                events.extend([(time_map.ticks(start),1,n.pitch,n.velocity),(time_map.ticks(end),0,n.pitch,0)])
            last=0
            for tick,on,pitch,vel in sorted(events):
                track.append(mido.Message('note_on' if on in (1, .25) else 'note_off',note=pitch,velocity=vel,channel=ch%16,time=tick-last));last=tick
            full.tracks.append(track);tracks.append(track)
        if len(tracks) > 1:
            notes_report["lanes"][t.id] = len(tracks)
        single=mido.MidiFile(type=1,ticks_per_beat=960);single.tracks.extend([meta.copy(),*[x.copy() for x in tracks]]);single.save(dest/(t.id+'.mid'))
    if channel > 16:
        notes_report["limitations"].append(f"{channel} MIDI tracks share 16 channels; channels are reused, so channel-wide controllers would not be independent")
    if any(getattr(n, 'velocity_hd', None) is not None for t in instrument_tracks for n in t.notes):
        notes_report["limitations"].append("High-resolution velocities are rounded to MIDI 1.0 integer velocity")
    if any(getattr(n, 'offset_ms', 0) for t in instrument_tracks for n in t.notes):
        notes_report["limitations"].append("Millisecond timing is rounded to 960 ticks per quarter note")
    curved=[t.id for t in instrument_tracks if getattr(t,'gain_curve',None)]
    if curved:
        notes_report["limitations"].append("Level curves on "+", ".join(curved)+" are audio gain and are not exported as MIDI controllers")
    full.save(dest/(p.id+'.mid'))
    result = {'midi':str(dest),'tracks':len(instrument_tracks)}
    if notes_report["lanes"] or notes_report["limitations"]:
        result['projection'] = notes_report
    return result

def render_frames(engine, duration, sample_rate):
    frames = round(duration * sample_rate)
    # DawDreamer truncates seconds to frames. Request inside the target frame's interval.
    engine.render((frames + 0.25) / sample_rate)
    audio = engine.get_audio()
    if audio.shape[-1] != frames:
        raise ValueError(f"DawDreamer returned {audio.shape[-1]} frames, expected {frames}")
    return audio


RAW_LIMIT = 64.0  # +36 dBFS engineering guard on engine output before effects; measured legitimate worst case 12.7 (performance.md).


def raw_track(p,t,duration, *, vocal_evidence=None, use_vocal_cache=True, lane_evidence=None):
    x = _raw_track(p, t, duration, vocal_evidence=vocal_evidence, use_vocal_cache=use_vocal_cache, lane_evidence=lane_evidence)
    check_raw_output(t.id, x)
    return x


def check_raw_output(track, x):
    """Refuse non-finite or implausibly large engine output instead of clipping or normalizing it."""
    finite = np.isfinite(x)
    if not finite.all():
        frame = int(np.argwhere(~finite)[0][-1])
        raise ValueError(f"Abnormal raw output on track {track}: non-finite sample at frame {frame}. The render was refused.")
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak > RAW_LIMIT:
        frame = int(np.argmax(np.max(np.abs(x), axis=0)))
        raise ValueError(f"Abnormal raw output on track {track}: peak {peak:.3g} (limit {RAW_LIMIT:g}) at frame {frame}, "
                         "before effects and mixing. The render was refused rather than clipped.")


def _lanes(notes):
    groups = {}
    for n in notes:
        groups.setdefault(getattr(n, 'lane', 0), []).append(n)
    return [groups[k] for k in sorted(groups)]


def faust_voice_budget(instrument, lanes, time_map):
    """Voices per lane: extra lanes get their peak simultaneous demand, lane 0 the remainder."""
    def peak(notes):
        edges = sorted([(time_map.performed_seconds(n.beat, getattr(n, 'offset_ms', 0)), 1) for n in notes]
                       + [(time_map.performed_seconds(n.beat + n.duration, getattr(n, 'offset_ms', 0)), -1) for n in notes])
        level = top = 0
        for _, step in edges:
            level += step
            top = max(top, level)
        return max(1, top)
    extra = [peak(lane) for lane in lanes[1:]]
    first = instrument.voices - sum(extra)
    if first < 1:
        raise ValueError(f"Instrument {instrument.id} has {instrument.voices} voices but its execution lanes need at least "
                         f"{sum(extra) + 1}. Raise the Instrument's voices; Mia does not increase them silently.")
    return [first, *extra]


def faust_guard(track, voices, notes, time_map):
    """Reject the scheduled condition that makes DawDreamer 0.9.0's polyphonic Faust path non-repeatable.

    When more notes start on the processor's first scheduled frame than it has voices, every voice is
    still unused and the excess note steals a voice that has not computed yet; the output then contains
    one sample read from uninitialized memory at that frame. Later simultaneous steals are deterministic."""
    if not notes:
        return
    frames = [time_map.engine_frame(time_map.performed_seconds(n.beat, getattr(n, 'offset_ms', 0))) for n in notes]
    first = min(frames)
    together = sum(frame == first for frame in frames)
    if together > voices:
        beat = min(n.beat for n in notes)
        raise ValueError(
            f"Track {track}: {together} notes start together at the Faust instrument's first note (beat {beat:g}, "
            f"frame {first}) but only {voices} voices are available. DawDreamer 0.9.0 then reads one uninitialized "
            f"sample, so the render is not repeatable. Give the Instrument at least {together} voices, or start one "
            "of these notes later with a Performance timing directive.")


def _raw_track(p,t,duration, *, vocal_evidence=None, use_vocal_cache=True, lane_evidence=None):
    if isinstance(t, AudioExecutionTrack):
        from .audio_tracks import render_track
        return render_track(p, t, duration)
    if isinstance(t, VocalTrack):
        from .vocal import render_track

        voice = next(v for v in p.voices if v.id == t.voice)
        pcm, records = render_track(t, voice, TimeMap.of(p), duration, use_cache=use_vocal_cache, project=p)
        if vocal_evidence is not None:
            vocal_evidence[t.id] = records
        return pcm
    time_map = TimeMap.of(p)
    # DawDreamer receives the initial tempo only (host tempo for tempo-synced plugins); every note is scheduled in
    # seconds through the TimeMap, so a Tempo Map moves events, not the engine clock.
    i=next(i for i in p.instruments if i.id==t.instrument)
    lanes = _lanes(t.notes)
    if i.engine=='sfizz':
        import dawdreamer as daw
        from .sfizz import render
        started = time.monotonic()
        parts = [render(safe_path(i.path,p),notes,time_map,p.sample_rate,duration) for notes in lanes]
        if lane_evidence is not None and len(lanes) > 1:
            lane_evidence[t.id] = {"engine": "sfizz", "lanes": len(lanes), "notes": [len(n) for n in lanes],
                                   "seconds": time.monotonic() - started}
        if len(parts) == 1:
            data = parts[0]
        else:
            data = np.sum(parts, axis=0, dtype=np.float32)
        engine=daw.RenderEngine(p.sample_rate,512);engine.set_bpm(p.tempo)
        proc=engine.make_playback_processor(t.id,data)
        engine.load_graph([(proc,[])])
        return render_frames(engine, duration, p.sample_rate)
    if i.engine=='faust':
        budget = faust_voice_budget(i, lanes, time_map) if len(lanes) > 1 else [i.voices]
        outputs = []
        started = time.monotonic()
        for notes, voices in zip(lanes, budget):
            faust_guard(t.id, voices, notes, time_map)
            performed = [(n.pitch, n.velocity, time_map.performed_seconds(n.beat, getattr(n, 'offset_ms', 0)),
                          time_map.duration_seconds(n.beat, n.duration)) for n in notes]
            outputs.append(_faust_lane(p, t, i, voices, performed, duration))
        if lane_evidence is not None and len(lanes) > 1:
            lane_evidence[t.id] = {"engine": "faust", "lanes": len(lanes), "voices": budget, "notes": [len(n) for n in lanes],
                                   "seconds": time.monotonic() - started}
        return outputs[0] if len(outputs) == 1 else np.sum(outputs, axis=0, dtype=np.float32)
    import dawdreamer as daw
    engine=daw.RenderEngine(p.sample_rate,512);engine.set_bpm(p.tempo)
    if len(lanes) > 1:
        raise ValueError(f"Track {t.id}: Surge XT has no qualified execution lanes for equal-key overlap")
    proc=engine.make_plugin_processor(t.id,str(safe_path(i.path,p)))
    params={a['name']:a['index'] for a in proc.get_parameters_description()}
    for key,value in i.parameters.items():
        if key not in params:raise ValueError('Unknown Surge parameter '+key)
        proc.set_parameter(params[key],value)
    for n in t.notes:proc.add_midi_note(n.pitch,n.velocity,time_map.performed_seconds(n.beat, getattr(n, 'offset_ms', 0)),time_map.duration_seconds(n.beat, n.duration))
    engine.load_graph([(proc,[])])
    return render_frames(engine, duration, p.sample_rate)

def _faust_lane(p, t, i, voices, performed, duration):
    """One execution lane of a Faust Instrument: notes (pitch, velocity, start s, length s) on `voices` voices. Mia's
    libfaust host renders it with DawDreamer's semantics when selected (tools.faust_host, #103), else DawDreamer."""
    from . import faust_host
    definition = safe_path(i.path, p)
    if faust_host.host() is not None:
        # DawDreamer's set_dsp reads the file line by line and ends every line with a newline.
        code = definition.read_bytes().decode()
        code = code if code.endswith("\n") or not code else code + "\n"
        frames = round(duration * p.sample_rate)
        if i.parameters:
            # DawDreamer refuses every parameter here: set_parameter runs before its (lazy) compile, which the voice
            # count change has reset. The host keeps that behaviour rather than render what DawDreamer never did.
            raise RuntimeError(f"Failed to set parameter: {next(iter(i.parameters))}")
        out = faust_host.render_poly(code, voices, performed, frames, p.sample_rate)
        if not faust_host.checking():
            return out
    import dawdreamer as daw
    engine=daw.RenderEngine(p.sample_rate,512);engine.set_bpm(p.tempo)
    proc=engine.make_faust_processor(t.id);proc.set_dsp(str(definition));proc.num_voices=voices;proc.release_length=4
    for pitch, velocity, start, length in performed:
        proc.add_midi_note(pitch, velocity, start, length)
    for key,value in i.parameters.items():proc.set_parameter(key,value)
    engine.load_graph([(proc,[])])
    reference = render_frames(engine, duration, p.sample_rate)
    if faust_host.checking():
        return faust_host.same(reference, out, f"Faust Instrument on track {t.id}")
    return reference


def realization_code():
    """Implementation digest of a Track realization: the engine adapters and every helper module they execute, so a
    change to an adapter, the time map, take replay or clip rendering invalidates reuse (render_project and the
    Sample Lab melody audition share it)."""
    from . import stages as stage_ids, vocal as vocal_module, audio_tracks as audio_module
    from . import sfizz as sfizz_module, timemap as timemap_module, vocal_takes as takes_module
    from . import faust_host as faust_module
    return stage_ids.code(_raw_track,raw_track,check_raw_output,render_frames,_lanes,faust_voice_budget,faust_guard,_faust_lane,
                          vocal_module.render_track,vocal_module.synthesize,audio_module,sfizz_module,timemap_module,takes_module,
                          faust_module)

def realize_track(p,t,duration, **kwargs):
    """A Track's realization: native Graph Instruments through their voice renderer (0.13), every other source
    through the unchanged engine adapters of raw_track."""
    if isinstance(t, Track) and not isinstance(t, (AudioExecutionTrack, VocalTrack)):
        instrument=next(i for i in p.instruments if i.id==t.instrument)
        if instrument.engine=='graph':
            from .native_instruments import realize
            x,evidence=realize(p,instrument,t.notes,round(duration*p.sample_rate),track_id=t.id)
            check_raw_output(t.id,x)
            if kwargs.get('lane_evidence') is not None:kwargs['lane_evidence'][t.id]=evidence
            return x
    return raw_track(p,t,duration, **kwargs)

# Engine calls from a server request thread run on the engine owner thread (engine_executor.py). Wrapped by
# assignment so the hashed source of the function itself is unchanged.
realize_track=owned('audition')(realize_track)

def apply_gain_curve(x,curve,tempo,rate):
    """A Performance level curve: breakpoints (beat, dB), linear in dB, applied before Track effects."""
    if not curve:return x
    from .timemap import frame_beats
    beats=frame_beats(x.shape[1],rate,tempo)
    db=np.interp(beats,[b for b,_ in curve],[d for _,d in curve],left=0.0,right=0.0)
    return (x*(10**(db/20)).astype(np.float32)).astype(x.dtype,copy=False)

def processed_track(p,t,duration, *, recorder=None, channel=None, on_pre_fader=None, lanes=None, lazy=False, **kwargs):
    """One Track through its Production channel (the Legacy channel by default): realization, Performance level
    curve, inserts, fader and edge fade. See tools/production.py for tap positions.

    lazy: a stored channel stage is returned as a function that reads (and verifies) its audio when called, so a
    render whose downstream stages are stored too never reads it (#81)."""
    from .production import channel_signal, legacy_channel
    channel=channel or legacy_channel(t)
    request=None;store=getattr(recorder,'store',None);hit=None;checked=False
    if recorder is not None:
        from .stages import realization_class, realization_request, channel_parameters
        request=realization_request(p,t,duration,recorder.implementation('realize'),recorder.runtime)
        predicted=realization_class(t,None,p)
        parameters=channel_parameters(t,channel)
        automated=[lane.model_dump(mode='json') for key,lane in sorted((lanes or {}).items(),key=lambda kv:kv[1].id)
                   if (key[0]=='channel' and key[1]==t.id) or (key[0]=='insert' and key[4] in {i.id for i in channel.inserts})]
        if automated:parameters['automation']=automated   # absent without lanes: earlier request keys are unchanged
        known=store.peek('realize:'+t.id,request,expected_class=predicted) if store is not None and on_pre_fader is None else None
        if known is not None:
            # A stored channel stage needs only the realization's artifact: its audio is not read (#81).
            provisional=recorder.add('realize:'+t.id,'realize',known['artifact'],request=request,realization=known['realization'],reused=True)
            channel_request=recorder.request('channel',parameters,['realize:'+t.id])
            if lazy:
                stored=store.peek('channel:'+t.id,channel_request,expected_class=known['realization'])
                cached=None if stored is None else (_channel_loader(p,t,duration,store,channel_request,known['realization'],stored['artifact'],
                                                                     channel=channel,lanes=lanes),stored)
                if cached is not None:store.reused.append('channel:'+t.id)
            else:
                cached=store.lookup('channel:'+t.id,channel_request,expected_class=known['realization'])
            if cached is not None:
                evidence=known.get('evidence') or {}
                if evidence.get('vocals') is not None and kwargs.get('vocal_evidence') is not None:kwargs['vocal_evidence'][t.id]=evidence['vocals']
                if evidence.get('lanes') is not None and kwargs.get('lane_evidence') is not None:kwargs['lane_evidence'][t.id]=evidence['lanes']
                store.reused.insert(len(store.reused)-1,'realize:'+t.id)
                recorder.add('channel:'+t.id,'channel',cached[1]['artifact'],request=channel_request,parameters=parameters,
                             inputs=['realize:'+t.id],reused=True)
                return cached[0]
            recorder.stages.remove(provisional);checked=True
        if store is not None:hit=store.lookup('realize:'+t.id,request,expected_class=predicted)
    if hit is not None:
        # Verified reuse of a deterministic, recorded or retained realization, with its evidence.
        x,record=hit;evidence=record.get('evidence') or {}
        if evidence.get('vocals') is not None and kwargs.get('vocal_evidence') is not None:kwargs['vocal_evidence'][t.id]=evidence['vocals']
        if evidence.get('lanes') is not None and kwargs.get('lane_evidence') is not None:kwargs['lane_evidence'][t.id]=evidence['lanes']
        recorder.add('realize:'+t.id,'realize',record['artifact'],request=request,realization=record['realization'],reused=True)
    else:
        x=realize_track(p,t,duration, **kwargs)
        if recorder is not None:
            records=(kwargs.get('vocal_evidence') or {}).get(t.id)
            realized=realization_class(t,records,p) if records is not None or not isinstance(t,VocalTrack) else realization_class(t,[],p)
            stage=recorder.add('realize:'+t.id,'realize',x,request=request,realization=realized,reused=False)
            if store is not None:
                evidence={k:v for k,v in (('vocals',records),('lanes',(kwargs.get('lane_evidence') or {}).get(t.id))) if v is not None}
                store.save('realize:'+t.id,request,x,stage['artifact'],realization=realized,evidence=evidence or None)
    if recorder is not None:
        channel_request=recorder.request('channel',parameters,['realize:'+t.id])
        reusable=next(s for s in recorder.stages if s['id']=='realize:'+t.id)['realization']
        if store is not None and on_pre_fader is None and not checked:
            cached=store.lookup('channel:'+t.id,channel_request,expected_class=reusable)
            if cached is not None:
                recorder.add('channel:'+t.id,'channel',cached[1]['artifact'],request=channel_request,parameters=parameters,
                             inputs=['realize:'+t.id],reused=True)
                return cached[0]
    time_map=TimeMap.of(p)
    x=apply_gain_curve(x,getattr(t,'gain_curve',None),time_map,p.sample_rate)
    # Inserts, then balance of stereo samples (not collapsing to mono) and piecewise-linear automation.
    x=channel_signal(x,channel,p.sample_rate,time_map,on_pre_fader=on_pre_fader,lanes=lanes)
    if not np.isfinite(x).all():raise ValueError('Nonfinite render '+t.id)
    if recorder is not None:
        stage=recorder.add('channel:'+t.id,'channel',x,request=channel_request,parameters=parameters,inputs=['realize:'+t.id],reused=False)
        if store is not None:store.save('channel:'+t.id,channel_request,x,stage['artifact'],realization=reusable)
    return x

def _channel_loader(p,t,duration,store,request,realization,artifact,**options):
    """Reads a stored channel stage when called; recomputes it (it must equal its record) when the stored audio is
    missing or corrupt."""
    memo={}
    def get():
        if 'x' not in memo:
            hit=store.lookup('channel:'+t.id,request,expected_class=realization,count=False)
            if hit is not None:memo['x']=hit[0]
            else:
                from .pcm import identity
                x=processed_track(p,t,duration,vocal_evidence={},lane_evidence={},**options)
                if identity(x.T,p.sample_rate)['sha256']!=artifact['sha256']:
                    raise ValueError(f'The stored channel stage of {t.id} cannot be reproduced; render again')
                store.save('channel:'+t.id,request,x,artifact,realization=realization);memo['x']=x
        return memo['x']
    get.memo=memo   # summation streams loaded audio and then releases it (#101)
    return get

def _channel_stored(p,t,duration,recorder,channel,lanes):
    """Whether a Track's realization and channel stages are both stored, so processed_track would read neither
    and the Track needs no worker (#101). The same requests as processed_track's."""
    store=recorder.store
    if store is None or not store.enabled:return False
    from .stages import Recorder, realization_class, realization_request, channel_parameters
    request=realization_request(p,t,duration,recorder.implementation('realize'),recorder.runtime)
    known=store.peek('realize:'+t.id,request,expected_class=realization_class(t,None,p))
    if known is None:return False
    parameters=channel_parameters(t,channel)
    automated=[lane.model_dump(mode='json') for key,lane in sorted((lanes or {}).items(),key=lambda kv:kv[1].id)
               if (key[0]=='channel' and key[1]==t.id) or (key[0]=='insert' and key[4] in {i.id for i in channel.inserts})]
    if automated:parameters['automation']=automated
    scratch=Recorder(p,recorder.code,recorder.runtime)
    scratch.add('realize:'+t.id,'realize',known['artifact'],request=request)
    return store.peek('channel:'+t.id,scratch.request('channel',parameters,['realize:'+t.id]),expected_class=known['realization']) is not None

def ffmpeg():
    if shutil.which('ffmpeg'):return shutil.which('ffmpeg')
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()
def ff(args):
    return subprocess.run([ffmpeg(),'-hide_banner','-y',*map(str,args)],capture_output=True,text=True,check=True)
def loudness(path):
    r=ff(['-i',path,'-af','loudnorm=I=-16:TP=-1:LRA=11:print_format=json','-f','null','-'])
    text=r.stderr[r.stderr.rfind('{'):];return json.JSONDecoder().raw_decode(text)[0]

def normalize(p,loudness,measure_delivery=None):
    """premaster.wav -> master.wav (24-bit PCM) by the Production's explicit loudness mode; returns its record.

    `measure_delivery`, when given, returns the shared measurement of the delivered master (master_measurement's
    `delivery`): gain mode reports its output from it instead of measuring the delivery once more (#84). The
    measurements that decide the signal (FFmpeg's first pass) are unchanged, so masters stay sample-identical."""
    source=audio_path(p,'premaster.wav');target=audio_path(p,'master.wav')
    record={'mode':loudness.mode,'target':{'integrated_lufs':loudness.target_lufs,'true_peak_dbtp':loudness.max_true_peak}}
    def measure(path):
        r=ff(['-i',path,'-af',f'loudnorm=I={loudness.target_lufs}:TP={loudness.max_true_peak}:LRA=14:print_format=json','-f','null','-'])
        return json.JSONDecoder().raw_decode(r.stderr[r.stderr.rfind('{'):])[0]
    if loudness.mode=='loudnorm-dynamic':
        # Explicitly selected dynamic normalization: the same two-pass measurement, dynamic mode requested.
        settings=f'loudnorm=I={loudness.target_lufs}:TP={loudness.max_true_peak}:LRA=14'
        r=ff(['-i',source,'-af',settings+':print_format=json','-f','null','-']);m=json.JSONDecoder().raw_decode(r.stderr[r.stderr.rfind('{'):])[0]
        opts=settings+':linear=false:'+':'.join(f'{a}={m[b]}' for a,b in [('measured_I','input_i'),('measured_TP','input_tp'),('measured_LRA','input_lra'),('measured_thresh','input_thresh'),('offset','target_offset')])
        applied=ff(['-i',source,'-af',opts+':print_format=json','-ar',p.sample_rate,'-c:a','pcm_s24le',target])
        second=json.JSONDecoder().raw_decode(applied.stderr[applied.stderr.rfind('{'):])[0]
        record['target']['lra']=14
        return {'processor':'ffmpeg-loudnorm-two-pass','requested_mode':'dynamic','actual_mode':second.get('normalization_type'),**record,
                'dynamic_processing':True,
                'first_pass':{k:m[k] for k in ('input_i','input_tp','input_lra','input_thresh','target_offset')},
                'second_pass_output':{k:second.get(k) for k in ('output_i','output_tp','output_lra')}}
    if loudness.mode=='legacy-loudnorm':
        # FFmpeg two-pass loudness/true-peak control after the master inserts (the 0.9 behavior).
        settings=f'loudnorm=I={loudness.target_lufs}:TP={loudness.max_true_peak}:LRA=14'
        r=ff(['-i',source,'-af',settings+':print_format=json','-f','null','-']);m=json.JSONDecoder().raw_decode(r.stderr[r.stderr.rfind('{'):])[0]
        opts=settings+':linear=true:'+':'.join(f'{a}={m[b]}' for a,b in [('measured_I','input_i'),('measured_TP','input_tp'),('measured_LRA','input_lra'),('measured_thresh','input_thresh'),('offset','target_offset')])
        applied=ff(['-i',source,'-af',opts+':print_format=json','-ar',p.sample_rate,'-c:a','pcm_s24le',target])
        # Record what loudnorm actually did: linear=true silently falls back to dynamic normalization (Mia 0.10, M0).
        second=json.JSONDecoder().raw_decode(applied.stderr[applied.stderr.rfind('{'):])[0]
        record['target']['lra']=14
        return {'processor':'ffmpeg-loudnorm-two-pass','requested_mode':'linear','actual_mode':second.get('normalization_type'),**record,
                'first_pass':{k:m[k] for k in ('input_i','input_tp','input_lra','input_thresh','target_offset')},
                'second_pass_output':{k:second.get(k) for k in ('output_i','output_tp','output_lra')}}
    if loudness.mode=='none':
        ff(['-i',source,'-ar',p.sample_rate,'-c:a','pcm_s24le',target])
        return {'processor':'none','requested_mode':'none','actual_mode':'none',**record}
    # Static gain only: never dynamic processing. The ceiling reduces the gain (reported) or refuses.
    m=measure(source);wanted=loudness.target_lufs-float(m['input_i']);peak=float(m['input_tp'])
    allowed=loudness.max_true_peak-peak;applied=min(wanted,allowed)
    if applied<wanted and loudness.peak_policy=='refuse':
        raise ValueError(f'Gain normalization needs {wanted:.2f} dB but the true peak allows {allowed:.2f} dB; the render was refused')
    ff(['-i',source,'-af',f'volume={applied:.6f}dB','-ar',p.sample_rate,'-c:a','pcm_s24le',target])
    if measure_delivery is not None:
        delivered=measure_delivery()
        output={'integrated_lufs':delivered['integrated_lufs'],'true_peak_dbtp':delivered['true_peak_dbtp'],
                'method':delivered['method']}
    else:
        after=measure(target);output={'integrated_lufs':float(after['input_i']),'true_peak_dbtp':float(after['input_tp']),
                                      'method':'ffmpeg-loudnorm'}
    return {'processor':'ffmpeg-volume','requested_mode':'gain','actual_mode':'gain',**record,'gain_db':applied,
            'requested_gain_db':wanted,'shortfall_lu':round(wanted-applied,4) if applied<wanted else 0.0,
            'input':{'integrated_lufs':float(m['input_i']),'true_peak_dbtp':peak},
            'output':output}


def render_project(p,stems=True,performance=None,production=None,reuse=True,until=None,capture=None,pool=True):
    """Render through a Production: the selected (or named) one, or Legacy when none is selected.

    until='master' is an audition: the same stages, reuse and code up to the master stage (after master inserts),
    without stems, loudness, delivery or a render record. Its master stage is the one a full render produces.

    capture (a dict) receives the signals the Ardour projection needs: each channel's post-fader output, each
    bus output (after inserts and gain, before master trim), the trimmed mix and the master gain applied."""
    if until not in (None,'master'):raise ValueError('until must be master')
    if until:stems=False
    import dawdreamer as daw
    from . import production as productions
    validation=validate(p);compile_project(p);dest=outdir(p);dest.mkdir(parents=True,exist_ok=True)
    # Files left in the output folder by earlier renders stay listed in 'outputs' (acceptance compares the folder),
    # but only the files this render placed are its own; 'written' names them so analysis never reads a leftover.
    for part in ['Stems','Mixes','Masters']:(dest/part).mkdir(exist_ok=True)
    source_paths=[locate(p.id),STUDIO/'uv.lock',*sorted((STUDIO/'tools').glob('*.py')),*paths.shared_listing('shared:Synthesis','*.dsp')]
    source_snapshot={**validation['source_checksums'],**{paths.key(f):sha(f) for f in source_paths}}

    time_map=TimeMap.of(p)
    duration=time_map.seconds(p.beats)+p.tail_seconds;start=time.monotonic();frames=round(duration*p.sample_rate)
    authored=productions.find(load_source(p.id),production)
    chosen=authored or productions.legacy(p)
    bus_ids=[b.id for b in chosen.buses]
    vocal_evidence = {}
    lane_evidence = {}
    identity = render_identity(p, performance, production)
    from . import stages as stage_ids
    from . import vocal as vocal_module, audio_tracks as audio_module, stage_store, output_pool
    from . import automation as automation_module
    from . import sfizz as sfizz_module, timemap as timemap_module, vocal_takes as takes_module, processors as processor_module
    # Implementation identity: the realization and channel code and every helper module they execute, so a change
    # to an engine adapter, the time map, take replay, clip rendering or a processor invalidates reuse.
    recorder=stage_ids.Recorder(p,{
        'realize':realization_code(),
        'channel':stage_ids.code(processed_track,apply_gain_curve,productions.channel_signal,productions.run_inserts,processor_module),
        **{kind:stage_ids.code(render_project,productions.run_inserts,processor_module,automation_module) for kind in ('send','bus','mix','master')},
        **{kind:stage_ids.code(render_project,productions.run_inserts) for kind in ('loudness','delivery')}},
        stage_ids.runtime(ffmpeg()),store=stage_store.Store(enabled=reuse))
    store=recorder.store
    # Reuse class of every stage's output: a mix stage is stored only when every realization under it is (#81).
    klass={}
    def class_of(inputs):
        return next((klass[i] for i in inputs if klass.get(i) not in stage_store.REUSABLE),'deterministic')
    placement=output_pool.Placement(enabled=reuse and pool);placed={}   # pool=False: write every output, share none
    def place(name,inputs,signal,subtype,pcm=None):
        placed[audio_path(p,name)]=_place_output(p,placement,name,inputs,signal,subtype,pcm)
    lanes=automation_module.index(chosen)
    members={b:[] for b in bus_ids}
    feeds={b:[] for b in bus_ids}   # signal getters summed into each bus, in member order
    outputs={}
    from . import mastering as mastering_module
    from .evidence_store import key as evidence_key
    from .pcm import identity as pcm_identity
    meters={};meter_ledger=EvidenceLedger(enabled=reuse);meter_method={'code':_code(mastering_module.meter)}
    def meter(stage_id,get,measured=None):
        # A strip meter is a function of the stage's samples: reused by artifact, measured only when new (#81);
        # a track worker measures its channel output where it was computed (#101).
        entry=evidence_key('strip-meter',meter_method,{'pcm':recorder.artifact(stage_id)['sha256'],'sample_rate':p.sample_rate})
        meters[stage_id]=_reuse(meter_ledger,'meter:'+stage_id,entry,lambda:measured if measured is not None else mastering_module.meter(get(),p.sample_rate))
    def lazy(stage_id,request,cls,artifact,compute):
        """The audio of a stage known by its stored record: read (verified) only when a consumer needs it. When the
        stored audio is missing or corrupt the stage is computed from its inputs and must equal its record."""
        memo={}
        def get():
            if 'x' not in memo:
                hit=store.lookup(stage_id,request,expected_class=cls,count=False)
                if hit is not None:memo['x']=hit[0]
                else:
                    x=compute()
                    if pcm_identity(x.T,p.sample_rate)['sha256']!=artifact['sha256']:
                        raise ValueError(f'The stored {stage_id} stage cannot be reproduced; render again')
                    store.save(stage_id,request,x,artifact,realization=cls);memo['x']=x
            return memo['x']
        return get
    def fixed(x):return lambda:x
    def spent(stage_id):
        def get():raise RuntimeError(f'{stage_id} was already summed into its bus and released')
        return get
    # Streaming summation (#101): each bus keeps the running sum of its leading feeds whose audio is already in
    # hand, added in feed order exactly as bus_signal adds them, and the summed channel or send audio is released.
    heads={b:[None,0] for b in bus_ids}
    def stream(bus_id,x):
        head=heads[bus_id]
        if x is None or head[1]!=len(feeds[bus_id])-1:return False
        if head[0] is None:head[0]=np.zeros((2,frames),np.float32)
        head[0]+=x;head[1]+=1;feeds[bus_id][-1]=spent(members[bus_id][-1])
        return True
    order=productions.summation_order(chosen,p.tracks)
    # Tracks whose realization or channel must be computed go to bounded worker processes; the rest (stored,
    # pre-fader sends, or an Ardour capture) stay in process. Results are taken in summation order (#101).
    pool=None
    if capture is None:
        from . import track_workers
        work=[(t.id,(p,t.id,duration,recorder.code,recorder.runtime,store.enabled,productions.channel_for(chosen,t),lanes))
              for t in order if not any(send.tap=='pre-fader' for send in productions.channel_for(chosen,t).sends)
              and not _channel_stored(p,t,duration,recorder,productions.channel_for(chosen,t),lanes)]
        workers=track_workers.worker_count()
        if workers>1 and len(work)>1:pool=track_workers.TrackPool(work,workers)
    try:
      for t in order:
        channel=productions.channel_for(chosen,t);outputs[t.id]=channel.output
        taps={};measured=None
        def pre_fader(signal,taps=taps):taps['pre-fader']=signal
        print('Rendering',t.name,flush=True)
        if pool is not None and t.id in pool:
            done=pool.result(t.id)
            recorder.stages.extend(done['stages'])
            for part in ('reused','computed','corrupt'):getattr(store,part).extend(done['store'][part])
            store.bytes_reused+=done['store']['bytes_reused']
            if done['vocals'] is not None:vocal_evidence[t.id]=done['vocals']
            if done['lanes'] is not None:lane_evidence[t.id]=done['lanes']
            x=done['signal'];measured=done['meter'];done=None
        else:
            x=processed_track(p,t,duration,vocal_evidence=vocal_evidence,lane_evidence=lane_evidence,recorder=recorder,channel=channel,lanes=lanes,
                              on_pre_fader=pre_fader if any(send.tap=='pre-fader' for send in channel.sends) else None,
                              lazy=capture is None and not channel.sends)
        get=x if callable(x) else fixed(x)
        feeds[channel.output].append(get);members[channel.output].append('channel:'+t.id)
        klass['channel:'+t.id]=next(s for s in recorder.stages if s['id']=='realize:'+t.id)['realization']
        meter('channel:'+t.id,get,measured)
        for send in channel.sends:
            source_signal=taps['pre-fader'] if send.tap=='pre-fader' else x
            level=lanes.get(('send',t.id,send.id,None,None,'level_db'))
            sent=productions.gain(source_signal.copy(),send.level_db) if level is None else \
                source_signal*automation_module.gain_envelope(level,source_signal.shape[1],p.sample_rate,time_map)
            feeds[send.target].append(fixed(sent));members[send.target].append(f'send:{t.id}:{send.id}');klass[f'send:{t.id}:{send.id}']=klass['channel:'+t.id]
            recorder.add(f'send:{t.id}:{send.id}','send',sent,parameters={**send.model_dump(mode='json'),**({'automation':level.model_dump(mode='json')} if level else {})},inputs=['channel:'+t.id])
            stream(send.target,sent);sent=None
        if capture is not None:capture.setdefault('channels',{})[t.id]=x.copy()
        if stems:
            # A float stem is the channel stage's samples: its decoded identity is the stage artifact.
            artifact=recorder.artifact('channel:'+t.id)
            place(t.id+'.wav',{'stage':artifact['sha256']},get,'FLOAT',pcm=artifact)
        memo=getattr(get,'memo',None)
        if stream(channel.output,memo.get('x') if memo is not None else None if callable(x) else x) and memo is not None:memo.pop('x',None)
        x=get=taps=source_signal=None
    finally:
        if pool is not None:pool.close()
    # Buses in routing order: inserts and gain, then into the parent group; master inputs keep authored bus order.
    # Bus, mix and master stages are reused by request key like realizations and channels (#81); a reused stage's
    # audio, and the audio feeding it, is read only when something downstream has to be computed.
    buses={}
    def bus_signal(bus,level,feed,head):
        # The streamed head already holds the leading feeds; the rest are read and added in order, and a stored
        # channel's audio is released once added (#101).
        total=head[0] if head[1] else np.zeros((2,frames),np.float32);head[0]=None
        for get in feed[head[1]:]:
            total+=get()
            if getattr(get,'memo',None) is not None:get.memo.pop('x',None)
        processed=productions.run_inserts(bus.inserts,total,p.sample_rate,lanes,time_map)
        return productions.gain(processed,bus.gain_db) if level is None else \
            processed*automation_module.gain_envelope(level,processed.shape[1],p.sample_rate,time_map)
    for bus in productions.bus_order(chosen):
        level=lanes.get(('bus',None,None,bus.id,None,'gain_db'))
        bus_lanes=[l.model_dump(mode='json') for k,l in lanes.items() if (k[0]=='bus' and k[3]==bus.id) or (k[0]=='insert' and k[4] in {i.id for i in bus.inserts})]
        parameters={'summation':'channel order','bus':bus.model_dump(mode='json'),**({'automation':bus_lanes} if bus_lanes else {}),
                    **({} if members[bus.id] else {'silent_frames':frames})}
        request=recorder.request('bus',parameters,members[bus.id]);klass['bus:'+bus.id]=class_of(members[bus.id])
        compute=lambda bus=bus,level=level,feed=list(feeds[bus.id]),head=heads[bus.id]:bus_signal(bus,level,feed,head)
        known=store.peek('bus:'+bus.id,request,expected_class=klass['bus:'+bus.id])
        if known is not None:
            store.reused.append('bus:'+bus.id)
            recorder.add('bus:'+bus.id,'bus',known['artifact'],request=request,parameters=parameters,inputs=members[bus.id])
            get=lazy('bus:'+bus.id,request,klass['bus:'+bus.id],known['artifact'],compute)
        else:
            signal=compute();feeds[bus.id].clear();compute=None   # summed: its inputs' audio is released
            stage=recorder.add('bus:'+bus.id,'bus',signal,request=request,parameters=parameters,inputs=members[bus.id])
            store.save('bus:'+bus.id,request,signal,stage['artifact'],realization=klass['bus:'+bus.id])
            get=fixed(signal)
        buses[bus.id]=get
        meter('bus:'+bus.id,get)
        if bus.output!=productions.MASTER:
            feeds[bus.output].append(get);members[bus.output].append('bus:'+bus.id)
    if capture is not None:capture['buses']={b:get().copy() for b,get in buses.items()}
    to_master=[b.id for b in chosen.buses if b.output==productions.MASTER]
    master=chosen.master
    trim_lane=lanes.get(('master',None,None,None,None,'trim_db')) if master.headroom!='legacy-peak' else None
    parameters={'headroom':master.headroom,'trim_db':master.trim_db,'summation':master.summation,
                **({'automation':trim_lane.model_dump(mode='json')} if trim_lane else {})}
    inputs=['bus:'+b for b in to_master];klass['mix']=class_of(inputs)
    request=recorder.request('mix',parameters,inputs)
    def mix_signal():
        # DawDreamer is the explicit final bus graph (the 0.9 summation); sums are memory-bounded above.
        e=daw.RenderEngine(p.sample_rate,512);players=[e.make_playback_processor(b,buses[b]()) for b in to_master];bus=e.make_add_processor('master',[1.]*len(to_master))
        e.load_graph([*[(player,[]) for player in players],(bus,to_master)])
        mix=render_frames(e, duration, p.sample_rate)
        if master.headroom=='legacy-peak':
            peak=float(np.max(np.abs(mix)));headroom=min(1.,10**(-6/20)/max(peak,1e-9));mix*=headroom
        else:
            headroom=10**(master.trim_db/20)
            trim=lanes.get(('master',None,None,None,None,'trim_db'))
            if trim is not None:mix*=automation_module.gain_envelope(trim,mix.shape[1],p.sample_rate,time_map)
            elif master.trim_db:mix*=headroom
        return mix,headroom
    known=store.peek('mix',request,expected_class=klass['mix'])
    if known is not None and isinstance((known.get('evidence') or {}).get('mix_gain'),float):
        headroom=known['evidence']['mix_gain'];measured_headroom=known['evidence']['measured']
        store.reused.append('mix')
        recorder.add('mix','mix',known['artifact'],request=request,parameters=parameters,inputs=inputs,mix_gain=headroom,measured=measured_headroom)
        get_mix=lazy('mix',request,klass['mix'],known['artifact'],lambda:mix_signal()[0])
    else:
        mix,headroom=mix_signal()
        measured=float(np.max(np.abs(mix)))
        measured_headroom={'peak_dbfs':20*np.log10(max(measured,1e-12)),'clipping':measured>1}
        stage=recorder.add('mix','mix',mix,request=request,parameters=parameters,inputs=inputs,mix_gain=headroom,measured=measured_headroom)
        store.save('mix',request,mix,stage['artifact'],realization=klass['mix'],evidence={'mix_gain':float(headroom),'measured':measured_headroom})
        get_mix=fixed(mix)
    if capture is not None:
        capture.update(production=chosen,mix=get_mix().copy(),mix_gain=headroom,
                       trim_envelope=automation_module.gain_envelope(trim_lane,recorder.artifact('mix')['frames'],p.sample_rate,time_map) if trim_lane else None)
    mix_request=request
    def place_mix_outputs():
        """The unmastered mix and the bus stems: independent of the master, so they are written while FFmpeg
        measures and normalizes the premaster (#101)."""
        place('unmastered.wav',{'stage':recorder.artifact('mix')['sha256']},get_mix,'PCM_24')
        if stems:
            # Bus stems belong to the Production rendered: drop those of another Production's buses from this output.
            for stale in audio_path(p,'bus-x.wav').parent.glob('bus-*.wav'):
                if stale.name[4:-4] not in buses:stale.unlink()
            # A bus stem includes the mix gain: the mix stage request names it (the headroom follows from its inputs).
            stem_gain=lambda:automation_module.gain_envelope(trim_lane,recorder.artifact('mix')['frames'],p.sample_rate,time_map) if trim_lane else headroom
            gain_key={'mix_request':mix_request,'tempo':p.tempo,'tempo_map':time_map.tempo_identity()}
            for g,get in buses.items():
                place('bus-'+g+'.wav',{'stage':recorder.artifact('bus:'+g)['sha256'],'gain':gain_key},lambda get=get:get()*stem_gain(),'FLOAT')
    master_lanes=[l.model_dump(mode='json') for k,l in lanes.items() if k[0]=='insert' and k[4] in {i.id for i in master.inserts}]
    parameters={'inserts':[i.model_dump(mode='json') for i in master.inserts],**({'automation':master_lanes} if master_lanes else {})}
    request=recorder.request('master',parameters,['mix'])
    def master_signal():
        mix=get_mix()
        compressed=productions.run_inserts(master.inserts,mix,p.sample_rate,lanes,time_map)
        return mix.copy() if compressed is mix else compressed
    known=store.peek('master',request,expected_class=klass['mix'])
    if known is not None:
        store.reused.append('master')
        recorder.add('master','master',known['artifact'],request=request,parameters=parameters,inputs=['mix'])
        get_master=lazy('master',request,klass['mix'],known['artifact'],master_signal)
    else:
        compressed=master_signal()
        stage=recorder.add('master','master',compressed,request=request,parameters=parameters,inputs=['mix'])
        store.save('master',request,compressed,stage['artifact'],realization=klass['mix'])
        get_master=fixed(compressed)
    meter('mix',get_mix);meter('master',get_master)
    artifact=recorder.artifact('master')
    place('premaster.wav',{'stage':artifact['sha256']},get_master,'FLOAT',pcm=artifact)
    if until=='master':
        return {'audition':True,'project':p.id,'project_revision':p.revision,'duration':duration,'render_seconds':time.monotonic()-start,
                'production':{'id':authored.id if authored else productions.LEGACY,'name':chosen.name},
                'stages':recorder.manifest(),'stage_reuse':recorder.store.report(),'premaster':str(audio_path(p,'premaster.wav'))}
    # Loudness and delivery are pure functions of the master stage (0.14.1): an equal request reuses the verified
    # delivered files and the loudness record instead of running FFmpeg again.
    delivery=EvidenceLedger(enabled=reuse)
    delivery_request=recorder.request('loudness',{'loudness':master.loudness.model_dump(mode='json'),'encoding':'pcm_s24le'},['master'])
    loudness_stage,files=_reused_delivery(p,delivery,placement,delivery_request)
    # One measurement of the master stage and its delivery per render, shared by normalize (gain mode's output),
    # render.json and analysis (#84); it is evidence keyed by both decoded identities.
    evidence=EvidenceLedger();measured={};early={}
    def measure_master(delivery_pcm=None):
        if 'record' not in measured:
            from .pcm import identity as pcm_identity
            pcm=delivery_pcm or pcm_identity(audio_path(p,'master.wav'))
            measured['record']=master_measurement(p,master.loudness,evidence,identities=(placed[audio_path(p,'premaster.wav')]['pcm'],pcm),
                                                  premaster=early.get('premaster'))
        return measured['record']
    if loudness_stage is None:
        for name in DELIVERY_FILES:output_pool.fresh(audio_path(p,name))   # never encode into a pooled file
        # While FFmpeg measures and normalizes the premaster: the mix outputs are written and the premaster is
        # measured, so the two master measurements never hold their working memory at the same time (#101).
        def beside():
            place_mix_outputs()
            return premaster_measurement(p,master.loudness)
        with _measure_pool(1) as side:
            mixed=side.submit(beside);early['premaster']=mixed.result
            loudness_stage=normalize(p,master.loudness,measure_delivery=lambda:measure_master()['delivery'])
            mixed.result()
    else:
        place_mix_outputs()
    # Every output of the mix is in place: its audio is released before the master measurement (#101).
    buses=feeds=heads=get_mix=get_master=compressed=mix=None
    if files is None:
        from .pcm import identity as pcm_identity
        delivered=pcm_identity(audio_path(p,'master.wav'))
        with _measure_pool(3) as pool:   # the measurement and both FFmpeg encodes of the same master run side by side
            pending=pool.submit(measure_master,delivered)
            encodes=[pool.submit(ff,['-i',audio_path(p,'master.wav'),'-c:a','flac',audio_path(p,'master.flac')]),
                     pool.submit(ff,['-i',audio_path(p,'master.wav'),'-c:a','libmp3lame','-b:a','256k',audio_path(p,'preview.mp3')])]
            for encode in encodes:encode.result()
            files=_store_delivery(p,delivery,placement,delivery_request,loudness_stage,known={'master.wav':delivered})
            pending.result()
    placed.update({audio_path(p,name):value for name,value in files.items()})
    for stage_id in ('loudness','delivery:flac','delivery:mp3'):
        (recorder.store.reused if delivery.reused else recorder.store.computed).append(stage_id)
    recorder.add('loudness','loudness',files['master.wav']['pcm'],
                 parameters={'loudness':master.loudness.model_dump(mode='json'),'encoding':'pcm_s24le'},inputs=['master'],
                 actual_mode=loudness_stage['actual_mode'])
    recorder.add('delivery:flac','delivery',files['master.flac']['pcm'],parameters={'codec':'flac'},inputs=['loudness'])
    recorder.add('delivery:mp3','delivery',recorder.artifact('loudness'),parameters={'codec':'libmp3lame','bitrate':'256k'},inputs=['loudness'],
                 container_sha256=files['preview.mp3']['sha256'],lossy=True)
    versions={d.metadata['Name']:d.version for d in importlib.metadata.distributions()}
    source_paths=[locate(p.id),STUDIO/'uv.lock',*sorted((STUDIO/'tools').glob('*.py')),*paths.shared_listing('shared:Synthesis','*.dsp')]
    from .runtime_identity import source_revision, environment
    revision,dirty=source_revision()
    manifest={'project':p.id,'project_revision':p.revision,'git_revision':revision,'git_dirty':dirty,'runtime_environment':environment(),'source_checksums':source_snapshot,'versions':versions,'platform':platform.platform(),'seed':p.seed,'sample_rate':p.sample_rate,'block_size':512,'native_engines':{'sfizz':'1.2.3','surge_xt':'1.3.4','faust_cli':'2.81.10','ardour':'9.0.0+ds-1ubuntu2'},'duration':duration,'render_seconds':time.monotonic()-start,'mix_gain':headroom,'stems':'post-track-effects, post-pan/expression; pre-global-headroom and pre-master; bus stems include headroom','outputs':{str(f.relative_to(dest)):placed[f]['sha256'] if f in placed else sha(f) for f in audio_files(p)},
             'written':sorted(str(f.relative_to(dest)) for f in audio_files(p) if f in placed)}
    manifest['loudness_stage']=loudness_stage
    manifest['master_measurement']=measure_master(files['master.wav']['pcm'])
    evidence.corrupt.extend(delivery.corrupt)   # a corrupt delivery record is reported too, not only replaced
    manifest['evidence_reuse']=evidence.report()
    # Strip meters (0.10 Mixer): each channel and bus at its output, the mix after trim and the master stage.
    manifest['meters']={'basis':'channel and bus outputs before master trim; mix after trim; master after master inserts','strips':meters}
    manifest['stages']=recorder.manifest()
    manifest['stage_reuse']=recorder.store.report()
    manifest['production']={'id':authored.id if authored else productions.LEGACY,'name':chosen.name,'measured_headroom':measured_headroom,
                            'configuration':productions.describe(chosen)}
    # Decoded PCM identity of every lossless output; container checksums stay in 'outputs'.
    # Carried from the stages and the pool record of each placed file (#81); a leftover file is decoded.
    from .pcm import identity as pcm_identity
    manifest['output_pcm']={str(f.relative_to(dest)):placed[f]['pcm'] if f in placed else pcm_identity(f)
                            for f in audio_files(p) if f.suffix in ('.wav','.flac')}
    manifest['output_placement']=placement.report()
    manifest['meter_reuse']=meter_ledger.report()
    if stems:
        manifest["monitor_layout"] = {
            "origin_frames": 0,
            "tracks": [{"id": t.id, "name": t.name, "bus": outputs.get(t.id, t.bus),
                        "kind": "audio" if isinstance(t, AudioExecutionTrack) else "vocal" if isinstance(t, VocalTrack) else "instrumental"} for t in p.tracks],
        }
    if vocal_evidence:
        manifest['vocals'] = vocal_evidence
        for records in vocal_evidence.values():
            for record in records:
                source_snapshot.update(record.get('retained_sources', {}))
        if p.vocal_ensembles:
            manifest['vocal_ensembles'] = [group.model_dump() for group in p.vocal_ensembles]
    if identity is not None:
        manifest['identity'] = identity
    if lane_evidence:
        manifest['execution_lanes'] = lane_evidence
    dump(repdir(p)/'render.json',manifest);return manifest

render_project=owned('render')(render_project)

DELIVERY_FILES=('master.wav','master.flac','preview.mp3')
OUTPUT_FILE_METHOD='1'

def _output_key(subtype,inputs):
    """Pool record key of an output file: the stage audio it encodes, the encoding and the writer (#81)."""
    from .evidence_store import key
    method={'version':OUTPUT_FILE_METHOD,'code':_code(_place_output),
            'writer':{'soundfile':sf.__version__,'libsndfile':sf.__libsndfile_version__}}
    return key('output-file',method,{'subtype':subtype,**inputs})

def _place_output(p,placement,name,inputs,signal,subtype,pcm=None):
    """Put output `name` in place: a verified pooled file of an equal earlier output (hard link) or a new file
    written from signal() and pooled. Returns its bytes digest and decoded identity, without reading it again."""
    from .evidence_store import Ledger
    target=audio_path(p,name)
    ledger=Ledger(enabled=placement.enabled);entry=_output_key(subtype,inputs)
    known=ledger.value('output:'+name,entry);placement.corrupt+=ledger.corrupt
    if known is not None and placement.place(p,known['sha256'],target.suffix,target):
        return known
    output_pool.fresh(target)
    x=signal()
    sf.write(target,x.T,p.sample_rate,subtype=subtype)
    from .pcm import identity as pcm_identity
    if pcm is None:pcm=pcm_identity(x.T,p.sample_rate) if subtype=='FLOAT' else pcm_identity(target)   # float round-trips exactly
    value={'sha256':placement.adopt(p,target),'pcm':pcm}
    ledger.save_value('output:'+name,entry,value)
    return value

def _delivery_key(request):
    from .evidence_store import key
    method={'code':_code(normalize,ff,loudness),'files':'pooled'}
    return key('delivery',method,{'loudness_request':request,'file':'record'})

def _reused_delivery(p,ledger,placement,request):
    """The stored loudness record and its delivered files placed from the project pool (each verified), or
    (None, None)."""
    stored=ledger.value('delivery:record',_delivery_key(request))
    if stored is None or not isinstance(stored.get('files'),dict):return None,None
    for name in DELIVERY_FILES:
        if not placement.place(p,(stored['files'].get(name) or {}).get('sha256'),Path(name).suffix,audio_path(p,name)):
            ledger.reused.clear()
            return None,None
    ledger.reused[:]=['delivery']
    return stored['record'],stored['files']

def _store_delivery(p,ledger,placement,request,record,known=None):
    from .pcm import identity as pcm_identity
    files={};known=known or {}
    for name in DELIVERY_FILES:
        target=audio_path(p,name)
        files[name]={'sha256':placement.adopt(p,target),'pcm':known.get(name) or (pcm_identity(target) if target.suffix in ('.wav','.flac') else None)}
    ledger.save_value('delivery:record',_delivery_key(request),{'record':record,'files':files})
    return files

def premaster_measurement(p, loudness):
    """The master measurement of the float premaster alone (the `premaster` part of master_measurement)."""
    from . import mastering
    x,rate=sf.read(audio_path(p,'premaster.wav'),dtype='float32',always_2d=True)
    return mastering.measure(x.T,rate,ceiling_dbtp=loudness.max_true_peak)

def master_measurement(p, loudness, ledger=None, identities=None, premaster=None):
    """T2 measurements of the float master stage and the fixed-point delivery: loudness, true peak, PLR,
    correlation and the five signal-integrity conditions, plus gain-only feasibility and target compliance.
    Evidence only; nothing here changes the signal. Reused (tools.evidence_store) when both decoded signals, the
    declared loudness, the measurement code and the runtime are equal. `identities` (premaster, delivery), when the
    render already knows them, spare decoding both files unless the measurement has to be computed. `premaster`, a
    callable returning premaster_measurement's result, supplies the premaster part when the render measured it already."""
    from . import mastering
    from .evidence_store import Ledger, key
    from .pcm import identity as pcm_identity
    declared=loudness.model_dump(mode='json')
    signals={}
    def read():
        if not signals:
            signals['premaster'],signals['rate']=sf.read(audio_path(p,'premaster.wav'),dtype='float32',always_2d=True)
            signals['delivered'],_=sf.read(audio_path(p,'master.wav'),dtype='float32',always_2d=True)
        return signals['premaster'],signals['delivered'],signals['rate']
    def measure():
        if premaster is not None:
            # The premaster part was measured earlier, beside FFmpeg (premaster_measurement): only the delivery here.
            delivered,rate=sf.read(audio_path(p,'master.wav'),dtype='float32',always_2d=True)
            after=mastering.measure(delivered.T,rate,ceiling_dbtp=loudness.max_true_peak,fixed_point=True)
            before=premaster()
            return {'declared':declared,'premaster':before,'delivery':after,
                    'feasibility':mastering.feasibility(before,declared) if loudness.mode!='none' else {'status':'not-requested'},
                    'compliance':mastering.compliance(after,declared)}
        premaster_signal,delivered,rate=read()
        # The two signals are independent: measured side by side (NumPy and SciPy release the GIL).
        with _measure_pool(2) as pool:
            later=pool.submit(mastering.measure,delivered.T,rate,ceiling_dbtp=loudness.max_true_peak,fixed_point=True)
            before=mastering.measure(premaster_signal.T,rate,ceiling_dbtp=loudness.max_true_peak)
            after=later.result()
        return {'declared':declared,'premaster':before,'delivery':after,
                'feasibility':mastering.feasibility(before,declared) if loudness.mode!='none' else {'status':'not-requested'},
                'compliance':mastering.compliance(after,declared)}
    method={'version':ANALYSIS_METHOD,'code':_code(mastering),'runtime':_evidence_runtime()}
    if identities is not None:
        layout=lambda pcm:{k:pcm[k] for k in ('format','channels','sample_rate','frames','sha256')}
        inputs={'premaster':layout(identities[0]),'delivery':layout(identities[1]),'declared':declared}
    else:
        premaster,delivered,rate=read()
        inputs={'premaster':_pcm(premaster,rate),'delivery':_pcm(delivered,rate),'declared':declared}
    return _reuse(ledger if ledger is not None else Ledger(),'master-measurement',key('master-measurement',method,inputs),measure)


def analysis_production(p, rendered):
    """The Production a render used and the loudness it was asked to reach (None when normalization is off)."""
    from . import production as productions
    configuration = (rendered.get("production") or {}).get("configuration")
    chosen = productions.Production.model_validate(configuration) if configuration else productions.legacy(p)
    loudness = chosen.master.loudness
    target = None if loudness.mode == "none" else {"mode": loudness.mode, "target_lufs": loudness.target_lufs,
                                                    "max_true_peak": loudness.max_true_peak}
    return chosen, target


def fed_buses(production, tracks):
    """Bus ids that receive any signal: a channel output, a send, or a fed child bus."""
    from . import production as productions
    fed = {productions.channel_for(production, t).output for t in tracks}
    fed |= {send.target for t in tracks for send in productions.channel_for(production, t).sends}
    changed = True
    while changed:
        changed = False
        for bus in production.buses:
            if bus.id in fed and bus.output != productions.MASTER and bus.output not in fed:
                fed.add(bus.output)
                changed = True
    return fed


def check_render(p):
    manifest=json.loads((repdir(p)/'render.json').read_text())
    if manifest['project_revision']!=p.revision:raise ValueError('Render revision is stale')
    if (any(isinstance(t, AudioExecutionTrack) for t in p.tracks)
            or any(a.startswith("audio-sampler-") for i in p.instruments for a in i.assets)):
        validate(p)
    for path,expected in manifest.get('relocated_source_checksums',manifest['source_checksums']).items():
        if path.startswith(('Projects/','Shared/','shared:','project:')) and sha(safe_path(path,p))!=expected:
            raise ValueError('Render source changed: '+path)
    return manifest

# Analysis method 2 (#84, owner decision D1): every file reports sample peak; true peak is measured only for the
# deliverables (premaster and master), once, by the master measurement, and the master's loudness is that same
# measurement instead of a separate FFmpeg pass. Method-1 evidence and reports stay readable as they are.
ANALYSIS_METHOD='2'
DELIVERABLES=('premaster.wav','master.wav')   # names as audio_path takes them (the master file is named after the title)
def _measure_pool(count):
    """A bounded thread pool for independent measurements (at most the machine's cores, never more than 4)."""
    from concurrent.futures import ThreadPoolExecutor
    return ThreadPoolExecutor(max_workers=max(1,min(count,4,os.cpu_count() or 1)))
CHART_METHOD='1'
def _evidence_runtime():
    """Runtime identity of numeric analysis and charts: the numeric packages, CPU class and the ffmpeg binary."""
    global _EVIDENCE_RUNTIME
    if _EVIDENCE_RUNTIME is None:
        from . import stages
        _EVIDENCE_RUNTIME=stages.runtime(ffmpeg())
    return _EVIDENCE_RUNTIME
_EVIDENCE_RUNTIME=None

def _pcm(x,sr):
    """Decoded PCM identity of (frames, channels) float32 samples (tools.pcm layout), also for non-finite audio."""
    frames=np.ascontiguousarray(x,dtype='<f4')
    return {'format':'float32le-interleaved','channels':int(frames.shape[1]),'sample_rate':int(sr),'frames':int(frames.shape[0]),
            'sha256':hashlib.sha256(frames.tobytes()).hexdigest()}

def _file_measure(x,sr):
    """Per-file signal measurements: functions of the decoded samples alone (alignment is judged by the caller).
    Sample peak only: true peak belongs to the deliverables and comes from the master measurement (method 2)."""
    magnitude=np.abs(x)
    peak=float(np.max(magnitude));rms=float(np.sqrt(np.mean(np.square(x,dtype=np.float64))))
    return {'sample_rate':sr,'channels':x.shape[1],'frames':len(x),'seconds':len(x)/sr,'finite':bool(np.isfinite(x).all()),'peak_dbfs':float(20*np.log10(max(peak,1e-12))),'rms_dbfs':float(20*np.log10(max(rms,1e-12))),'non_silent':rms>1e-7,'clipped_samples':int(np.count_nonzero(magnitude>=1)),'first_20ms_peak':float(np.max(magnitude[:960])),'last_1s_rms_dbfs':float(20*np.log10(max(float(np.sqrt(np.mean(x[-sr:]**2))),1e-12)))}

def _reuse(ledger,label,entry,compute):
    """A verified stored value for `entry`, or the computed one (stored); one computation per entry at a time."""
    from .evidence_store import computing
    value=ledger.value(label,entry)
    if value is not None:return value
    with computing(entry):
        value=ledger.value(label,entry)
        return value if value is not None else ledger.save_value(label,entry,compute())

def analyze(p, charts=True):
    """Technical and musical analysis of the current render (analysis.json).

    Measurements of each file are reused from the evidence store when its decoded PCM, the method and the runtime
    are equal (tools.evidence_store); they are always bound to the samples read here. charts: True draws the
    Review charts now (reusing equal charts), 'defer' records them as pending for draw_charts, False skips them
    (a render nobody reviews, such as a Proposal preview)."""
    from .evidence_store import Ledger, key
    rendered=check_render(p)
    time_map=TimeMap.of(p)
    dest=outdir(p);results={};expected=round((time_map.seconds(p.beats)+p.tail_seconds)*p.sample_rate)
    ledger=Ledger();runtime=_evidence_runtime()
    method={'version':ANALYSIS_METHOD,'code':_code(_file_measure),'runtime':runtime}
    identities={}
    checksums={str(f.relative_to(dest)):sha(f) for f in audio_files(p)}
    carried=rendered.get('output_pcm') or {}
    master_file=audio_path(p,'master.wav')
    def measure_file(f):
        """(pcm identity, measurement, own ledger, decoded master or None) of one file."""
        name=str(f.relative_to(dest))
        # A file whose bytes are the ones the render recorded has the decoded identity the render recorded: it is
        # decoded only when its measurement has to be computed (#81). Any other file is decoded and identified.
        known=carried.get(name) if checksums[name]==rendered['outputs'].get(name) else None
        decoded={}
        def samples():
            if not decoded:decoded['x'],decoded['sr']=sf.read(f,dtype='float32',always_2d=True)
            return decoded['x'],decoded['sr']
        pcm={k:known[k] for k in ('format','channels','sample_rate','frames','sha256')} if known else _pcm(*samples())
        own=Ledger()
        measured=_reuse(own,'measure:'+f.name,key('file-measure',method,pcm),lambda:_file_measure(*samples()))
        return pcm,measured,own,(decoded.get('x') if f==master_file else None)   # only the master's samples are kept
    files=[f for f in audio_files(p) if f.suffix=='.wav']
    # Files are independent: measured in parallel on a bounded pool; results are taken in file order (#84).
    with _measure_pool(len(files)) as pool:
        rows=list(pool.map(measure_file,files))
    master=None
    for f,(pcm,measured,own,decoded) in zip(files,rows):
        for part in ('reused','computed','corrupt'):getattr(ledger,part).extend(getattr(own,part))
        identities[f.name]=pcm
        results[f.name]={**{k:measured[k] for k in ('sample_rate','channels','frames','seconds','finite')},'aligned':pcm['frames']==expected,
                         **{k:v for k,v in measured.items() if k not in ('sample_rate','channels','frames','seconds','finite')}}
        if f==master_file:master_pcm=pcm;master=decoded
    if master is None:
        master,sr=sf.read(master_file,dtype='float32',always_2d=True)
        if master_file.name not in identities:master_pcm=_pcm(master,sr)
    sr=master_pcm['sample_rate']
    # Loudness and true peak of the deliverables: the render's master measurement of the same decoded PCM, reused
    # from the evidence store (computed here only when the render's entry is gone or the method changed).
    chosen, loudness_target = analysis_production(p, rendered)
    deliverables=master_measurement(p,chosen.master.loudness,ledger,
                                    identities=(identities.get('premaster.wav') or _pcm(*sf.read(audio_path(p,'premaster.wav'),dtype='float32',always_2d=True)),master_pcm))
    for name,part in (('premaster.wav','premaster'),(master_file.name,'delivery')):
        if name in results:results[name]['true_peak_dbtp']=deliverables[part]['true_peak_dbtp']
    delivered=deliverables['delivery']
    measured={'integrated_lufs':delivered['integrated_lufs'],'true_peak_dbtp':delivered['true_peak_dbtp'],
              'loudness_range_lu':delivered['loudness_range_lu'],
              # the field names of analysis method 1 (an FFmpeg loudnorm print), kept for their readers
              'input_i':delivered['integrated_lufs'],'input_tp':delivered['true_peak_dbtp'],'input_lra':delivered['loudness_range_lu'],
              'source':'master_measurement.delivery','method':delivered['method']}
    sections=[]
    for s in p.sections:
        x=master[round(time_map.seconds(s.start)*sr):round(time_map.seconds(s.end)*sr)]
        sections.append({'section':s.name,'rms_dbfs':float(20*np.log10(max(float(np.sqrt(np.mean(x**2))),1e-12)))})
    musical={t.id:{'notes':len(t.notes),'pitch_range':[min(n.pitch for n in t.notes),max(n.pitch for n in t.notes)],'velocity_range':[min(n.velocity for n in t.notes),max(n.velocity for n in t.notes)],'unique_velocities':len({n.velocity for n in t.notes}),'active_sections':[s.name for s in p.sections if any(s.start<=n.beat<s.end for n in t.notes)]} for t in p.tracks if isinstance(t, Track)}
    for t in p.tracks:
        if isinstance(t, VocalTrack):
            musical[t.id] = {'phrases': len(t.phrases), 'voice': t.voice, 'languages': sorted({phrase.language for phrase in t.phrases})}
            continue
        if isinstance(t, AudioExecutionTrack):
            musical[t.id] = {"audio_clips": len(t.clips), "source_assets": sorted({clip.asset for clip in t.clips})}
            continue
        ordered=sorted(t.notes,key=lambda n:n.beat)
        overlap=0;active=[];maximum=0
        for n in ordered:
            active=[a for a in active if a.beat+a.duration>n.beat]
            overlap+=sum(a.pitch==n.pitch for a in active)
            active.append(n);maximum=max(maximum,len(active))
        musical[t.id]['same_pitch_overlaps']=overlap
        musical[t.id]['max_notated_polyphony']=maximum
        musical[t.id]['duration_range_beats']=[min(n.duration for n in ordered),max(n.duration for n in ordered)]
    empty_buses = {f"bus-{bus.id}.wav" for bus in chosen.buses} - {f"bus-{name}.wav" for name in fed_buses(chosen, p.tracks)}
    for filename, result in results.items():
        result["expected_silence"] = filename in empty_buses
    passed = all(
        result["finite"] and result["aligned"] and result["sample_rate"] == 48000
        and result["channels"] == 2 and result["clipped_samples"] == 0
        and result["last_1s_rms_dbfs"] < -65
        and result["non_silent"] != result["expected_silence"]
        for result in results.values()
    ) and (loudness_target is None or (measured["true_peak_dbtp"] is not None and measured["integrated_lufs"] is not None
                                       and measured["true_peak_dbtp"] <= loudness_target["max_true_peak"] + .1
                                       and abs(measured["integrated_lufs"] - loudness_target["target_lufs"]) < 1))
    report={'passed':passed,'loudness_target':loudness_target,'output_checksums':checksums,'files':results,'loudness':measured,'sections':sections,'musical':musical,'stereo_correlation':float(np.corrcoef(master.T)[0,1]),'human_listening':'pending; agent has not listened','loudness_stage':rendered.get('loudness_stage'),'limitations':['Initial-sample peak is a diagnostic, not a universal corruption detector.','Musical metrics do not establish aesthetic quality.']}
    report['analyzed_pcm']=identities
    report['evidence_reuse']=ledger.report()
    dump(repdir(p)/'analysis.json',report)
    if charts:
        pending=chart_request(p,master_pcm)
        if charts=='defer':
            pending['worker']={'pid':os.getpid(),'start':_process_start(os.getpid())}
        dump(repdir(p)/'charts.json',pending)
        if charts!='defer':draw_charts(p)
    return report

def _code(*functions):
    from . import stages
    return stages.code(*functions)

def _process_start(pid):
    from .mia_core import process_start
    return process_start(pid)

def chart_inputs(p):
    """The plain presentation data the Review charts draw beside the master audio. Charts depend on these and on
    the master PCM only, so equal requests reuse equal images and a retry needs no project source."""
    time_map=TimeMap.of(p)
    tracks=[]
    for t in p.tracks:
        if isinstance(t, VocalTrack):
            kind='vocal';starts=[n.start for n in t.phrases];roll=[[n.start,n.duration] for n in t.phrases]
        elif isinstance(t, AudioExecutionTrack):
            kind='audio';starts=[c.start_beat(time_map) for c in t.clips]
            roll=[[s,time_map.interval_beats(s,c.frames(p.sample_rate)/p.sample_rate)] for s,c in zip(starts,t.clips)]
        else:
            kind='notes';starts=[n.beat for n in t.notes];roll=[[n.beat,n.duration,n.pitch,n.velocity] for n in t.notes]
        active=[]
        for s in p.sections:
            count=sum(s.start<=start<s.end for start in starts)
            if count:active.append([time_map.seconds(s.start),time_map.duration_seconds(s.start,s.end-s.start),count])
        tracks.append({'name':t.name,'kind':kind,'active':active,'roll':roll})
    return {'title':p.title,'beats':p.beats,'sample_rate':p.sample_rate,'sections':[s.start for s in p.sections],'tracks':tracks}

CHARTS={'overview.png':'overview','piano-roll.png':'piano-roll'}

def chart_request(p,master_pcm):
    """The pending chart record of a render: its inputs, the master PCM it shows and each chart's key."""
    from .evidence_store import key
    import matplotlib
    inputs=chart_inputs(p)
    method={'version':CHART_METHOD,'code':_code(_overview,_piano_roll),'matplotlib':matplotlib.__version__,'runtime':_evidence_runtime()}
    overview={'title':inputs['title'],'sample_rate':inputs['sample_rate'],'tracks':[{'name':t['name'],'active':t['active']} for t in inputs['tracks']]}
    roll={'beats':inputs['beats'],'sections':inputs['sections'],'tracks':[{'name':t['name'],'kind':t['kind'],'roll':t['roll']} for t in inputs['tracks']]}
    return {'state':'pending','master_pcm':master_pcm,'master_file':audio_path(p,'master.wav').name,'inputs':inputs,
            'keys':{'overview.png':key('chart-overview',method,{'master':master_pcm,'presentation':overview}),
                    'piano-roll.png':key('chart-piano-roll',method,{'presentation':roll})}}

def chart_state(p,run=None):
    """pending, available or error, with the reason; a pending record whose worker is gone is an error."""
    from . import mia_review
    run=paths.RUN if run is None else run
    record=mia_review.read_record(mia_review.review_file(p,'charts.json',run))
    if not record:
        exists=all(mia_review.review_file(p,name,run).is_file() for name in CHARTS)
        return {'state':'available' if exists else 'unavailable'}
    state={k:record[k] for k in ('state','error','evidence_reuse','seconds') if k in record}
    worker=record.get('worker')
    if record.get('state')=='pending' and worker and _process_start(worker.get('pid'))!=worker.get('start'):
        state.update(state='error',error='Chart drawing stopped before it finished. Retry to draw the charts.')
    return state

def draw_charts(p,run=None):
    """Draw (or reuse) the Review charts of a render from its recorded chart request; returns the chart state.
    The master audio is verified against the PCM identity the request names before anything is drawn."""
    from . import mia_review
    from .evidence_store import Ledger, computing
    run=paths.RUN if run is None else run
    folder=mia_review.review_path(p,run);record_file=mia_review.review_file(p,'charts.json',run)
    record=mia_review.read_record(record_file)
    if not record.get('keys'):raise ValueError('This render has no chart request; render again')
    started=time.monotonic();ledger=Ledger()
    try:
        master=None
        for name,entry in record['keys'].items():
            target=folder/name
            if ledger.file('chart:'+name,entry,'.png',target):continue
            with computing(entry):
                if ledger.file('chart:'+name,entry,'.png',target):continue
                if name=='overview.png':
                    if master is None:
                        audio=mia_review.archived_audio(p,run,'Masters',record['master_file'])
                        master,sr=sf.read(audio,dtype='float32',always_2d=True)
                        if _pcm(master,sr)['sha256']!=record['master_pcm']['sha256']:
                            raise ValueError('The master audio differs from the analyzed audio; render again')
                    _overview(record['inputs'],master,folder/name)
                else:
                    _piano_roll(record['inputs'],folder/name)
                ledger.save_file('chart:'+name,entry,'.png',folder/name)
        record.update(state='available');record.pop('error',None)
    except Exception as error:
        record.update(state='error',error=f'{type(error).__name__}: {error}')
    record.pop('worker',None)
    record.update(evidence_reuse=ledger.report(),seconds=round(time.monotonic()-started,3))
    dump(record_file,record)
    return chart_state(p,run)

def _overview(inputs,x,file):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from scipy.signal import welch
    sr=inputs['sample_rate'];tracks=inputs['tracks']
    plt.style.use('dark_background');fig,axs=plt.subplots(4,1,figsize=(14,14),layout='constrained')
    tt=np.arange(len(x))/sr;axs[0].plot(tt[::128],x[::128,0],lw=.4,color='#69d6c5');axs[0].set(title=inputs['title']+' — master waveform',ylabel='Amplitude')
    axs[1].specgram(x.mean(axis=1),NFFT=2048,Fs=sr,noverlap=1024,cmap='magma',vmin=-110,vmax=-25);axs[1].set(ylim=(0,10000),ylabel='Frequency / Hz',title='Spectrogram')
    for idx,t in enumerate(tracks):
        for start,span,count in t['active']:axs[2].broken_barh([(start,span)],(idx-.4,.8),facecolors=plt.cm.viridis(.25+.7*min(1,count/100)))
    axs[2].set(yticks=range(len(tracks)),yticklabels=[t['name'] for t in tracks],title='Arrangement — active tracks',xlabel='Seconds')
    f,power=welch(x.mean(axis=1),sr,nperseg=8192);axs[3].semilogx(f[1:],10*np.log10(power[1:]+1e-14),color='#d5b56c');axs[3].set(xlim=(20,20000),ylabel='PSD / dB',xlabel='Frequency / Hz',title='Average frequency distribution')
    fig.savefig(file,dpi=130);plt.close(fig)

def _piano_roll(inputs,file):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    tracks=inputs['tracks']
    plt.style.use('dark_background');fig,axs=plt.subplots(len(tracks),1,figsize=(15,2*len(tracks)),layout='constrained')
    for ax,t in zip(np.atleast_1d(axs),tracks):
        if t['kind']=='notes':
            for beat,duration,pitch,velocity in t['roll']:ax.broken_barh([(beat,duration)],(pitch-.4,.8),facecolors=plt.cm.viridis(velocity/127))
        else:
            for start,span in t['roll']:ax.broken_barh([(start,span)],(0,1),facecolors='#69d6c5')
            ax.set_yticks([])
        for s in inputs['sections']:ax.axvline(s,lw=.5,alpha=.3)
        ax.set(ylabel=t['name'],xlim=(0,inputs['beats']))
    np.atleast_1d(axs)[-1].set_xlabel('Quarter-note beats');fig.savefig(file,dpi=110);plt.close(fig)

def audit(p):
    validation=validate(p);assets=list(registry(p).values());used={a for i in p.instruments for a in i.assets}
    recorded = {record["id"] for track in p.tracks if isinstance(track, AudioExecutionTrack)
                for clip in track.clips for record, _ in dependencies(p, clip)}
    selected=[a for a in assets if a['id'] in used | recorded]
    def cleared(asset):
        if asset.get("rights"):
            return False  # Local declarations do not establish distribution clearance.
        if asset['clearance'] == 'verified-license':
            return asset['license'] in ['CC0-1.0', 'CC-BY-4.0']
        if asset['clearance'] == 'original-procedural' and asset['license'] == 'original-workspace-use':
            from .mia_sound import digest, get_sound, parameters, preview, source
            try:
                authored = get_sound(asset['source'])
                return (asset['source_revision'] == digest(authored.model_dump())
                        and asset['generation'] == source(authored, parameters(authored, {}))
                        and asset['sha256'] == preview(authored)['sha256'])
            except (KeyError, ValueError):
                return False
        return False
    unknown=[a['id'] for a in selected if not cleared(a)]
    r={'project':p.id,'source_material_cleared':not unknown,'blocked_assets':unknown,'assets':selected,'original_material':'Composition and Faust instruments authored for this project; no artist imitation, voice clone or commercial recording samples.','creative_license':'Not assigned; rights reserved where applicable, human authorship/ownership and release terms require review.','software_license':'GPL-3.0-or-later; upstream notices retained separately','release_approved':False,'release_blockers':['Human listening and release approval pending','Creative rights holder and distribution license not yet designated']+unknown}
    if recorded or any(a.get("origin_kind") == "recorded-sampler" for a in selected):
        r['original_material'] = 'Project composition with privately registered recorded audio.'
    if any(isinstance(track, VocalTrack) for track in p.tracks):
        voices = {voice.id: voice for voice in p.voices}
        used_renderers = {voices[t.voice].renderer for t in p.tracks if isinstance(t, VocalTrack)}
        rights = {
            'espeak-ng': 'Local formant speech without voicebank recordings.',
            'piper': 'German neural speech from pinned models. Preserve the training-lineage attribution for Kerstin.',
            'diffsinger': 'Vocal: Chiaki. Voicebank terms permit use of generated works with credit and restrict standalone bank redistribution.',
        }
        r['vocal_rights'] = ' '.join(rights[engine] for engine in sorted(used_renderers))
        if used_renderers & {'piper', 'diffsinger'}:
            r['original_material'] = 'Original score and text with synthetic voices under their respective model terms.'
        r['release_blockers'].append('Vocal text and output distribution review pending')
    dump(repdir(p)/'rights.json',r);return r

def reproduce(p):
    # Representative independently constructed engines, no display and no audio device.
    from copy import deepcopy
    results=[];duration=12.;time_map=TimeMap.of(p)
    for t in p.tracks:
        short=deepcopy(t)
        if isinstance(t, VocalTrack):
            first = min(t.phrases, key=lambda phrase:phrase.start)
            short.phrases = [first.model_copy(update={"start":0})]
            trial_duration = max(duration, time_map.duration_seconds(first.start, first.duration))
            a=processed_track(p,short,trial_duration,use_vocal_cache=False)
            b=processed_track(p,short,trial_duration,use_vocal_cache=False)
        elif isinstance(t, AudioExecutionTrack):
            first = min(t.clips, key=lambda clip: clip.start_beat(time_map))
            short.clips = [first.model_copy(update={"anchor": "beat", "start": 0, "start_seconds": None})]
            trial_duration = max(duration, first.frames(p.sample_rate) / p.sample_rate)
            a=processed_track(p,short,trial_duration);b=processed_track(p,short,trial_duration)
        else:
            short.notes=[n for n in t.notes if time_map.seconds(n.beat)<10]
            if not short.notes:
                origin=min(n.beat for n in t.notes)
                short.notes=[n.model_copy(update={'beat':n.beat-origin}) for n in t.notes if n.beat<origin+12]
            a=processed_track(p,short,duration);b=processed_track(p,short,duration)
        diff=a.astype(np.float64)-b
        results.append({'track':t.id,'sample_identical':bool(np.array_equal(a,b)),'sha256_a':hashlib.sha256(a.tobytes()).hexdigest(),'sha256_b':hashlib.sha256(b.tobytes()).hexdigest(),'max_abs_difference':float(np.max(np.abs(diff))),'rms_difference':float(np.sqrt(np.mean(diff**2)))})
    r={'duration_per_trial':duration,'environment':'local headless; no display/audio device requested; not a hosted cloud test','results':results,'categories':['byte-identical container','sample-identical decoded PCM','numerically equivalent with declared tolerance','intentional stochastic variation (must be declared)'],'all_sample_identical':all(x['sample_identical'] for x in results),'numerical_tolerance_max_abs':0.0001,'all_within_tolerance':all(x['max_abs_difference']<=0.0001 for x in results),'investigation':'sfizz freewheeling removed observed streaming variation. Surge retrigger reduced phase variation; earlier trials retained up to 2.6e-5 residual, while later trials can match exactly. See individual results; do not generalize to cross-platform bit identity.'}
    dump(repdir(p)/'reproducibility.json',r);return r

def report(p):
    check_render(p)
    dest=repdir(p);dest.mkdir(parents=True,exist_ok=True);audit(p)
    analysis=json.loads((dest/'analysis.json').read_text());render=json.loads((dest/'render.json').read_text())
    from urllib.parse import quote
    def link(file):return quote(os.path.relpath(file,dest))
    def material(track):
        if isinstance(track, AudioExecutionTrack):
            return f"{len(track.clips)} audio clips"
        return f"{len(track.phrases)} phrases" if isinstance(track,VocalTrack) else f"{len(track.notes)} notes"
    cards=''.join(f'<article><h3>{html.escape(t.name)}</h3><audio controls preload="none" src="{link(audio_path(p,t.id+'.wav'))}"></audio><p>{material(t)} · {t.bus} · {t.gain_db} dB</p></article>' for t in p.tracks)
    time_map=TimeMap.of(p)
    def bars(s):
        first=time_map.bar_of(s.start)['bar'];end=time_map.bar_of(s.end)
        return first,end['bar']-(1 if end['offset']==0 else 0)
    sections=''.join(f'<tr><td>{html.escape(s.name)}</td><td>{bars(s)[0]}–{bars(s)[1]}</td><td>{time_map.seconds(s.start):.0f}–{time_map.seconds(s.end):.0f}s</td></tr>' for s in p.sections)
    description = ('A chamber motif becomes an electronic landscape, then returns home.'
                   if p.id == 'MP-001' else 'Listen to the current production and explore its individual tracks.')
    page=f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{html.escape(p.title)}</title><style>body{{background:#10191f;color:#e9eee9;font:17px system-ui;max-width:1120px;margin:48px auto;padding:24px}}h1{{font-size:58px;font-weight:400}}h2{{color:#81d9c4}}audio{{width:100%}}.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:18px}}article{{background:#1b2a32;padding:20px;border-radius:12px}}a{{color:#e8c986}}img{{width:100%}}td{{padding:8px 32px 8px 0}}small{{color:#acc0c6}}</style><small>MUSIC PRODUCTION / {html.escape(p.id)} / REVISION {p.revision}</small><h1>{html.escape(p.title)}</h1><p>{description}</p><p>{p.tempo:g} BPM · {html.escape(p.key)} · {p.beats/4:g} bars · {render['duration']:g}s including decay</p><h2>Reference master</h2><audio controls preload="metadata" src="{link(audio_path(p,'preview.mp3'))}"></audio><p><a href="{link(audio_path(p,'master.wav'))}">24-bit WAV</a> · <a href="{link(audio_path(p,'master.flac'))}">FLAC</a> · <a href="{link(audio_path(p,'unmastered.wav'))}">Unmastered</a> · <a href="{link(midi_dir(p)/(p.id+'.mid'))}">Multitrack MIDI</a></p><p>{analysis['loudness']['input_i']} LUFS integrated · {analysis['loudness']['input_tp']} dBTP · technical checks: {'PASS' if analysis['passed'] else 'REVIEW'}</p><p>Reference only. Human listening and release approval pending. No claim of agent listening.</p><h2>Musical arc</h2><table>{sections}</table><h2>Explore the stems</h2><p>Post-track effects and expression; pre-master. Independent players are for audition, not synchronized mixing.</p><div class="grid">{cards}</div><h2>Production views</h2><div id="charts"><img src="overview.png" alt="Waveform, spectrogram, arrangement and frequency distribution"><img src="piano-roll.png" alt="Piano rolls for all tracks"></div><h2>Evidence</h2><p><a href="analysis.json">Technical and musical analysis</a> · <a href="rights.json">Provenance</a> · <a href="render.json">Render manifest</a>{(' · <a href="reproducibility.json">Reproducibility</a>' if (dest/'reproducibility.json').exists() else '')}</p></html>'''
    (dest/'index.html').write_text(page);return {'review':str(dest/'index.html')}

def _runtime_environment():
    from .runtime_identity import environment, source_identity
    return {**environment(),'source':source_identity()}

def doctor():
    names=['dawdreamer','pedalboard','numpy','scipy','soundfile','librosa','mido','pretty-midi','pydantic','pytest']
    return {'platform':platform.platform(),'python':sys.version,'cpu_count':os.cpu_count(),'disk_free_gib':shutil.disk_usage(paths.WORKSPACE or paths.APP).free/2**30,'locations':paths.describe(),'versions':{n:importlib.metadata.version(n) for n in names},'executables':{n:shutil.which(n) for n in ['ffmpeg','faust','rubberband','ardour','audacity','git','git-lfs']},'sfizz':bool(list((paths.RUNTIME/'sfizz-build').rglob('libsfizz.so'))),'surge':(paths.RUNTIME/'plugins/Surge XT.vst3').exists(),'ardour_luasession':(paths.RUNTIME/'root/usr/lib/ardour9/luasession').exists(),'runtime':_runtime_environment(),'audio_device_required':False}

def main():
    if len(sys.argv) > 1 and sys.argv[1] in {'ui','mia','library','sound','experiment','mia-worker','mia-proposal-preview','audio-import'}:
        from .mia_cli import run
        run(sys.argv[1:])
        return
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('command',choices=['doctor','environment','project','validate','compile','render','analyze','audit','report','reproduce','session','master']);parser.add_argument('args',nargs='*');parser.add_argument('--stems',action='store_true');parser.add_argument('--run');parser.add_argument('--acceptance');parser.add_argument('--id');parser.add_argument('--title');parser.add_argument('--kind',default='composition');parser.add_argument('--schema-version',type=int,choices=(1,2),default=1);parser.add_argument('--tempo',type=float);parser.add_argument('--review',action='store_true');parser.add_argument('--launch',action='store_true');parser.add_argument('--performance');parser.add_argument('--production');ns=parser.parse_args()
    paths.RUN=ns.run
    if ns.command in ['doctor','environment']:
        if ns.command=='environment' and ns.args!=['check']:parser.error('Use environment check')
        result=doctor();dump(paths.STATE/'reports/doctor.json',result)
    elif ns.command=='project' and ns.args==['list']:result=[{'id':id,'path':str(f)} for id,f in paths.discover().items()]
    elif ns.command=='project' and ns.args==['create']:
        from .workspace import create_project
        result=create_project(ns.id,ns.title,ns.kind,schema_version=ns.schema_version,tempo=ns.tempo)
    elif ns.command=='project' and len(ns.args)==2 and ns.args[0]=='open':
        folder=project_dir(ns.args[1]);target=folder/'Review/index.html' if ns.review else folder
        if not target.exists():raise ValueError('Project review does not exist yet')
        if ns.launch:subprocess.run(['xdg-open',str(target)],check=True)
        result={'path':str(target)}
    elif ns.command=='master':
        from .workspace import promote_master,list_masters
        if ns.args==['list']:result=list_masters()
        elif len(ns.args)==2 and ns.args[0]=='promote':result=promote_master(load(ns.args[1]),ns.acceptance)
        else:parser.error('Use master list or master promote PROJECT --acceptance FILE')
    else:
        if ns.command in ['project','session']:
            action='inspect' if ns.command=='project' else 'export'
            if len(ns.args)!=2 or ns.args[0]!=action:parser.error(f'Use {ns.command} {action} PROJECT')
            name=ns.args[1]
        else:
            if len(ns.args)!=1:parser.error('Specify one project ID')
            name=ns.args[0]
        p=load(name, ns.performance)
        if ns.command=='project':result=load_source(name).model_dump()
        elif ns.command=='session':
            from .session import export
            result=export(p,ns.production,ns.performance)
        elif ns.command=='render':result=render_project(p,performance=ns.performance,production=ns.production)
        else:result={'validate':validate,'compile':compile_project,'analyze':analyze,'audit':audit,'report':report,'reproduce':reproduce}[ns.command](p)
    print(json.dumps(result,indent=2))
    if ns.command=='analyze' and not result['passed']:sys.exit(1)
if __name__=='__main__':
    try:main()
    except paths.WorkspaceError as error:
        # Configuration problems are the operator's to fix: say what to do, without a traceback.
        print(f'Mia: {error}',file=sys.stderr);sys.exit(2)
