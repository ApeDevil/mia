import json,copy,os
from pathlib import Path
import pytest
from tools import paths,workspace
from tools.studio import load,validate,sha,dump,check_render

@pytest.fixture
def sandbox(tmp_path,monkeypatch,synthetic_project):
    real=synthetic_project
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths,'STUDIO',tmp_path/'.studio')
    monkeypatch.setattr(paths, "CACHE", (tmp_path/'.studio') / ".cache")
    monkeypatch.setattr(paths,'RUN',None)
    (tmp_path/'Shared').mkdir(exist_ok=True);dump(tmp_path/'Shared/assets.json',[])
    folder=tmp_path/'Projects'/('MP-001-Test')
    dump(folder/'Composition/project.json',real.model_dump())
    return real,folder

def test_discovery_does_not_depend_on_cwd(sandbox,tmp_path,monkeypatch):
    p,folder=sandbox;monkeypatch.chdir(tmp_path/'Shared')
    assert paths.locate('MP-001')==folder/'Composition/project.json'
    assert paths.project_dir('MP-001-Test')==folder
    assert paths.audio_path(p,'master.wav').parent==folder/'Renders/Masters'
    assert paths.midi_dir(p)==folder/'Composition/MIDI'

def test_duplicate_project_id(sandbox):
    p,folder=sandbox;dump(paths.WORKSPACE/'Projects/Duplicate/Composition/project.json',p.model_dump())
    with pytest.raises(ValueError,match='Duplicate project'):paths.discover()

@pytest.mark.parametrize('ref',['project:../secret','shared:../secret','runtime:/etc/passwd','/etc/passwd','unknown:file'])
def test_reference_escape(sandbox,ref):
    with pytest.raises(ValueError):paths.resolve(ref,sandbox[0])

def test_shared_and_local_assets_and_duplicates(sandbox):
    p,folder=sandbox
    sample=folder/'Assets/Samples/local.wav';sample.parent.mkdir(parents=True,exist_ok=True);sample.write_bytes(b'local source')
    shared=paths.WORKSPACE/'Shared/Samples/shared.wav';shared.parent.mkdir();shared.write_bytes(b'shared source')
    local={'id':'asset-local','path':'project:Assets/Samples/local.wav','sha256':sha(sample),'license':'CC0-1.0','clearance':'verified-license'}
    common={'id':'asset-shared','path':'shared:Samples/shared.wav','sha256':sha(shared),'license':'CC0-1.0','clearance':'verified-license'}
    dump(folder/'Assets/assets.json',[local]);dump(paths.WORKSPACE/'Shared/assets.json',[common])
    assert paths.resolve(local['path'],p)==sample
    assert {'asset-local','asset-shared'}<=set(paths.registry(p))  # beside the Factory registry
    sfz=folder/'Assets/Instruments/local.sfz';sfz.parent.mkdir();sfz.write_text('<region> sample=../Samples/local.wav pitch_keycenter=60\n')
    from tools.model import Instrument
    p.instruments=[Instrument(id='inst-local',engine='sfizz',path='project:Assets/Instruments/local.sfz',assets=['asset-local'])]
    for t in p.tracks:t.instrument='inst-local'
    assert validate(p)['valid']
    sample.unlink()
    with pytest.raises(ValueError,match='Missing SFZ'):validate(p)
    common['id']='asset-local';dump(paths.WORKSPACE/'Shared/assets.json',[common])
    with pytest.raises(ValueError,match='Duplicate asset'):paths.registry(p)

def test_missing_dependency(sandbox):
    p,folder=sandbox
    (folder/'Assets/test.dsp').unlink()
    with pytest.raises(ValueError,match='Missing instrument'):validate(p)

def test_project_creation_draft_and_collision(sandbox):
    result=workspace.create_project('MP-002','Sound Design Study','sound-design')
    spec=json.loads(paths.locate('MP-002').read_text())
    assert spec['project_type']=='sound-design' and spec['tracks']==[]
    assert 'draft' in result['status']
    with pytest.raises(ValueError,match='Duplicate'):workspace.create_project('MP-002','Collision')

def test_title_only_creation_allocates_unique_ids(sandbox):
    """#27: the title is the only required entry; equal titles get distinct, safe IDs and nothing is overwritten."""
    first=workspace.create_project(title='Night Drive',schema_version=2)
    second=workspace.create_project(title='Night Drive',schema_version=2)
    assert (first['project'],second['project'])==('NIGHT-DRIVE','NIGHT-DRIVE-2')
    spec=json.loads(paths.locate('NIGHT-DRIVE').read_text())
    assert spec['title']=='Night Drive' and spec['tempo']==96 and spec['meter']=='4/4' and spec['tracks']==[]
    assert spec['revision']==1 and 'time' not in spec
    from tools.studio import load_source
    assert load_source('NIGHT-DRIVE-2').schema_version==2  # a valid, editable empty v2 draft
    assert workspace.create_project(title='Über Café — Nr. 5')['project']=='UBER-CAFE-NR-5'
    assert workspace.create_project(title='夜の歌')['project']=='PROJECT'
    long=workspace.create_project(title='A very long title with many words in it')['project']
    assert len(long)<=24 and paths.identifier(long)
    assert workspace.create_project(title='Tempo',schema_version=2,tempo=120.5)['project']=='TEMPO'
    assert json.loads(paths.locate('TEMPO').read_text())['tempo']==120.5
    before=sorted(p.name for p in (paths.WORKSPACE/'Projects').iterdir())
    for bad in [dict(title='  '),dict(title='Bad',tempo=20),dict(title='Bad',tempo=300),dict(title='Bad',tempo=True),
                dict(title='Bad',tempo='fast'),dict(title='Bad',id='../x'),dict(title='x'*121),dict(title='Bad',schema_version=3)]:
        with pytest.raises(ValueError):workspace.create_project(**bad)
    assert sorted(p.name for p in (paths.WORKSPACE/'Projects').iterdir())==before

def setup_master(sandbox,monkeypatch):
    p,folder=sandbox
    files={}
    for name in ['master.wav','master.flac','preview.mp3']:
        f=paths.audio_path(p,name);f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(name.encode());files[str(f.relative_to(paths.outdir(p)))]=sha(f)
    report=paths.repdir(p)
    dump(report/'render.json',{'project_revision':p.revision,'source_checksums':{},'outputs':files})
    dump(report/'analysis.json',{'passed':True,'output_checksums':files})
    monkeypatch.setattr(workspace,'audit',lambda p:{'source_material_cleared':True})
    approval={'accepted':True,'authority':'human','accepted_by':'Test human (fixture only)','accepted_at':'2026-11-28T12:00:00+01:00','project':p.id,'revision':p.revision,'render_manifest_sha256':sha(report/'render.json')}
    f=folder/'test-acceptance.json';dump(f,approval)
    return p,f

def test_unapproved_master_rejected_without_writes(sandbox,monkeypatch):
    p,f=setup_master(sandbox,monkeypatch)
    with pytest.raises(ValueError,match='human acceptance'):workspace.promote_master(p,None)
    a=json.loads(f.read_text());a['accepted']=False;dump(f,a)
    with pytest.raises(ValueError,match='human acceptance'):workspace.promote_master(p,f)
    assert not (paths.WORKSPACE/'Masters').exists()

@pytest.mark.parametrize('failure',['audio','analysis','rights','acceptance'])
def test_master_rejects_stale_or_uncleared(sandbox,monkeypatch,failure):
    p,f=setup_master(sandbox,monkeypatch)
    if failure=='audio':paths.audio_path(p,'master.wav').write_bytes(b'changed')
    if failure=='analysis':dump(paths.repdir(p)/'analysis.json',{'passed':False})
    if failure=='rights':monkeypatch.setattr(workspace,'audit',lambda p:{'source_material_cleared':False})
    if failure=='acceptance':a=json.loads(f.read_text());a['revision']=999;dump(f,a)
    with pytest.raises(ValueError):workspace.promote_master(p,f)
    assert not (paths.WORKSPACE/'Masters').exists()

def test_promotion_retains_canonical_bytes_and_prevents_overwrite(sandbox,monkeypatch):
    p,f=setup_master(sandbox,monkeypatch);source=paths.audio_path(p,'master.wav');original=source.read_bytes()
    result=workspace.promote_master(p,f);canonical=Path(result['canonical']);projection=Path(result['listening_directory'])
    link=projection/(p.title+'.wav')
    assert link.is_symlink() and not os.readlink(link).startswith('/')
    assert link.read_bytes()==original
    source.write_bytes(b'future render')
    assert link.read_bytes()==original and (canonical/(p.title+'.wav')).read_bytes()==original
    assert workspace.list_masters()[0]['intact']
    source.write_bytes(original)
    with pytest.raises(ValueError,match='already exists'):workspace.promote_master(p,f)
    assert len(list(projection.iterdir()))==3
    assert not json.loads((canonical/'acceptance.json').read_text())['release_approved']

def test_session_export_preserves_existing(sandbox,monkeypatch):
    p,f=setup_master(sandbox,monkeypatch)
    from tools.session import export
    dest=paths.session_dir(p);dest.mkdir(parents=True);sentinel=dest/'human-edit';sentinel.write_text('preserve')
    with pytest.raises(ValueError,match='already exists'):export(p)
    assert sentinel.read_text()=='preserve'
