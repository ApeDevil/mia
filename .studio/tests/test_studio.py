# SPDX-License-Identifier: GPL-3.0-or-later
import copy
import pytest
import mido
import numpy as np
from tools.model import Project
from tools.studio import load,validate,compile_project,outdir,processed_track,safe_path,midi_dir

def test_score_and_midi_agree(synthetic_project):
    p=synthetic_project;validate(p);compile_project(p)
    midi=mido.MidiFile(midi_dir(p)/'MP-001.mid')
    assert len(midi.tracks)==len(p.tracks)+1
    assert sum(m.type=='note_on' and m.velocity>0 for t in midi.tracks for m in t)==sum(len(t.notes) for t in p.tracks)
    assert midi.ticks_per_beat==960

@pytest.mark.parametrize('mutation',['unknown_instrument','bad_routing','overrun','duplicate','nonfinite','section_gap','automation_order'])
def test_invalid_projects_rejected(mutation, synthetic_project):
    d=synthetic_project.model_dump()
    if mutation=='unknown_instrument':d['tracks'][0]['instrument']='missing'
    if mutation=='bad_routing':d['tracks'][0]['bus']='feedback-loop'
    if mutation=='overrun':d['tracks'][0]['notes'][0]['duration']=1000
    if mutation=='duplicate':d['tracks'][0]['id']=d['tracks'][1]['id']
    if mutation=='nonfinite':d['tracks'][0]['notes'][0]['beat']=float('nan')
    if mutation=='section_gap':d['sections'][0]['start']+=1
    if mutation=='automation_order':d['tracks'][0]['expression'].reverse()
    with pytest.raises(ValueError):Project.model_validate(d)

def test_path_escape_blocked():
    with pytest.raises(ValueError):safe_path('../../etc/passwd')

def test_checksum_failure(synthetic_project, monkeypatch):
    p=synthetic_project
    monkeypatch.setattr('tools.studio.sha',lambda path:'changed')
    with pytest.raises(ValueError,match='Missing or changed'):validate(p)

def test_faust_headless_audio(synthetic_project):
    p=synthetic_project;t=copy.deepcopy(next(t for t in p.tracks if t.id=='arp'))
    t.notes=[t.notes[0].model_copy(update={'beat':0.0,'duration':.5})];t.expression=[]
    x=processed_track(p,t,2)
    assert x.shape==(2,96000)
    assert np.isfinite(x).all() and np.max(np.abs(x))>.001
    assert np.max(np.abs(x[:,-100:]))<.001

def test_stale_render_rejected(synthetic_project):
    from tools.studio import check_render
    p=synthetic_project
    from tools import paths
    from tools.studio import dump
    dump(paths.repdir(p)/'render.json', {'project_revision':p.revision})
    p.revision+=1
    with pytest.raises(ValueError,match='stale'):check_render(p)
