# SPDX-License-Identifier: GPL-3.0-or-later
"""Project creation and explicit human-accepted master promotion. Never publishes."""
import glob, json, math, os, re, shutil, tempfile, threading, unicodedata
from datetime import datetime
from pathlib import Path
from . import paths
from .studio import dump,sha,check_render,audit

def title_filename(title):
    value=re.sub(r'[/\\\x00-\x1f]','_',title).strip(' .')
    if not value or value in ['.','..']:raise ValueError('A readable title is required')
    return value

# One creation at a time inside a process, so concurrent requests cannot allocate the same identity.
_CREATE_LOCK=threading.Lock()
_ID_LENGTH=24

def allocate_identifier(title,taken=()):
    """A safe project ID derived from a title; numbered when the derived ID is already used."""
    ascii_title=unicodedata.normalize('NFKD',title).encode('ascii','ignore').decode()
    words=re.findall(r'[A-Za-z0-9]+',ascii_title)
    base=('-'.join(words)[:_ID_LENGTH].strip('-') or 'PROJECT').upper()
    taken=set(taken)
    for number in range(1,10000):
        value=base if number==1 else f'{base[:_ID_LENGTH-len(str(number))-1].rstrip("-")}-{number}'
        if value not in taken and not any(paths.projects_root().glob(glob.escape(value)+'-*')):return paths.identifier(value)
    raise ValueError('No free project identifier for this title')

def create_project(id=None,title=None,kind='composition',schema_version=1,tempo=None):
    """Create an empty draft. Without an ID one is allocated from the title; titles need not be unique."""
    title=(title or '').strip()
    if not title:raise ValueError('Enter a project title')
    if len(title)>120:raise ValueError('Use a project title of at most 120 characters')
    title_filename(title)
    if id:paths.identifier(id)
    if type(schema_version) is not int or schema_version not in (1, 2):
        raise ValueError('Project schema version must be 1 or 2')
    if not kind:raise ValueError('Supply a project kind')
    if tempo is None:tempo=96
    elif isinstance(tempo,bool) or not isinstance(tempo,(int,float)) or not math.isfinite(tempo) or not 20<tempo<300:
        raise ValueError('Tempo must be a number of BPM above 20 and below 300')
    paths.workspace()  # a configured workspace, never the application checkout
    with _CREATE_LOCK:
        existing=paths.discover()
        if not id:id=allocate_identifier(title,existing)
        elif id in existing:raise ValueError('Duplicate project identifier: '+id)
        name=id+'-'+re.sub(r'[^\w-]+','-',title_filename(title)).strip('-')
        folder=paths.guard_write(paths.projects_root()/name)
        if folder.exists():raise ValueError('Project directory already exists')
        # A draft is genuinely editable but not falsely reported as a renderable production.
        spec={'schema_version':schema_version,'id':id,'title':title,'project_type':kind,'work_id':id+'-work','arrangement_id':id+'-arrangement','production_id':id+'-production','revision':1,'tempo':tempo,'meter':'4/4','key':'unspecified','beats':4,'tail_seconds':8,'sample_rate':48000,'seed':0,'sections':[{'id':id+'-section-1','name':'Draft','start':0,'end':4}],'harmony':[],'instruments':[],'tracks':[],'rights':'original-reference-pending-human-approval'}
        try:folder.mkdir(parents=True)
        except FileExistsError:raise ValueError('Project directory already exists') from None
        dump(folder/'Composition/project.json',spec)
    (folder/'Notes.md').write_text(f'# {title}\n\nProject type: {kind}. Draft: add creative sources and cleared instruments before rendering.\nLocal assets belong in Assets/ with Assets/assets.json. See .studio/docs/architecture/workspace.md.\n')
    return {'project':id,'title':title,'directory':str(folder),'status':'draft; no musical material generated'}

def promote_master(p,acceptance_file):
    if not acceptance_file:raise ValueError('Explicit human acceptance file required; technical validation is not acceptance')
    approval=json.loads(Path(acceptance_file).read_text())
    if approval.get('accepted') is not True or approval.get('authority')!='human' or not approval.get('accepted_by','').strip():
        raise ValueError('Explicit human acceptance required')
    try:
        date=datetime.fromisoformat(approval['accepted_at'])
        if date.tzinfo is None:raise ValueError('Timezone required')
    except (KeyError,ValueError) as e:raise ValueError('Acceptance needs an ISO timestamp with timezone') from e
    manifest=check_render(p);report=paths.repdir(p)
    if approval.get('project')!=p.id or approval.get('revision')!=p.revision or approval.get('render_manifest_sha256')!=sha(report/'render.json'):
        raise ValueError('Acceptance does not identify this exact project revision and render')
    analysis=json.loads((report/'analysis.json').read_text())
    if not analysis.get('passed'):raise ValueError('Technical validation failed')
    current={str(f.relative_to(paths.outdir(p))):sha(f) for f in paths.audio_files(p)}
    if current!=manifest['outputs'] or current!=analysis.get('output_checksums'):
        raise ValueError('Missing or changed audio; rerun technical validation')
    rights=audit(p)
    if not rights['source_material_cleared']:raise ValueError('Uncleared source material')
    from .attribution import output_finalize
    credits=output_finalize(p.id,intent='master')
    if credits['blockers']:raise ValueError('Refused: '+'; '.join(entry['reason'] for entry in credits['blockers']))
    sources=[paths.audio_path(p,n) for n in ['master.wav','master.flac','preview.mp3']]
    if any(not f.is_file() for f in sources):raise ValueError('Missing listening format')
    title=title_filename(p.title);identity=f'r{p.revision}-{sha(sources[0])[:12]}'
    parent=paths.history_dir(p)/'AcceptedMasters';parent.mkdir(parents=True,exist_ok=True)
    canonical=parent/identity
    projection=paths.guard_write(paths.masters_root()/f'{title} — {p.id} {identity}')
    projection.parent.mkdir(exist_ok=True)
    if canonical.exists() or projection.exists():raise ValueError('Accepted master already exists; refusing overwrite')
    lock=parent/'.promotion-lock';lock.mkdir() # exclusive per-project operation
    stage=Path(tempfile.mkdtemp(prefix='.pending-',dir=parent))
    linkstage=None
    try:
        files={}
        for source in sources:
            target=stage/(title+source.suffix);shutil.copy2(source,target)
            if sha(target)!=sha(source):raise ValueError('Copy verification failed')
            files[target.name]=sha(target)
        record={'project':p.id,'title':p.title,'revision':p.revision,'acceptance':approval,'files':files,'source_render_manifest':paths.reference(report/'render.json',p),'source_render_manifest_sha256':sha(report/'render.json'),'release_approved':False,'projection':str(projection.relative_to(paths.workspace())),'credits':{'fingerprint':credits['fingerprint'],'confirmation':(credits['confirmation'] or {}).get('id'),'outstanding':[entry['detail'] for entry in credits['requirements']]}}
        dump(stage/'acceptance.json',record)
        if canonical.exists() or projection.exists():raise ValueError('Promotion collision')
        stage.rename(canonical)
        linkstage=Path(tempfile.mkdtemp(prefix='.pending-',dir=projection.parent))
        for name in files:(linkstage/name).symlink_to(os.path.relpath(canonical/name,projection))
        linkstage.rename(projection)
        return {'canonical':str(canonical),'listening_directory':str(projection),'release_approved':False}
    except Exception:
        if canonical.exists() and not projection.exists():shutil.rmtree(canonical)
        raise
    finally:
        if stage.exists():shutil.rmtree(stage)
        if linkstage and linkstage.exists():shutil.rmtree(linkstage)
        lock.rmdir()

def list_masters():
    result=[]
    if paths.WORKSPACE is None:return result
    for f in sorted((paths.WORKSPACE/'Projects').glob('*/History/AcceptedMasters/*/acceptance.json')):
        r=json.loads(f.read_text());projection=paths.WORKSPACE/r['projection']
        intact=all((f.parent/name).is_file() and sha(f.parent/name)==digest and (projection/name).is_symlink() and (projection/name).resolve()==(f.parent/name).resolve() for name,digest in r['files'].items())
        result.append({'project':r['project'],'revision':r['revision'],'title':r['title'],'path':str(projection),'intact':intact,'release_approved':r['release_approved']})
    return result
