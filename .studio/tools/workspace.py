# SPDX-License-Identifier: GPL-3.0-or-later
"""Project creation and explicit human-accepted master promotion. Never publishes."""
import json, os, re, shutil, tempfile
from datetime import datetime
from pathlib import Path
from . import paths
from .studio import dump,sha,check_render,audit

def title_filename(title):
    value=re.sub(r'[/\\\x00-\x1f]','_',title).strip(' .')
    if not value or value in ['.','..']:raise ValueError('A readable title is required')
    return value

def create_project(id,title,kind='composition',schema_version=1):
    paths.identifier(id or '')
    if type(schema_version) is not int or schema_version not in (1, 2):
        raise ValueError('Project schema version must be 1 or 2')
    if not title or not kind:raise ValueError('Supply --id, --title and a project kind')
    if id in paths.discover():raise ValueError('Duplicate project identifier: '+id)
    name=id+'-'+re.sub(r'[^\w-]+','-',title_filename(title)).strip('-')
    folder=paths.ROOT/'Projects'/name
    if folder.exists():raise ValueError('Project directory already exists')
    # A draft is genuinely editable but not falsely reported as a renderable production.
    spec={'schema_version':schema_version,'id':id,'title':title,'project_type':kind,'work_id':id+'-work','arrangement_id':id+'-arrangement','production_id':id+'-production','revision':1,'tempo':96,'meter':'4/4','key':'unspecified','beats':4,'tail_seconds':8,'sample_rate':48000,'seed':0,'sections':[{'id':id+'-section-1','name':'Draft','start':0,'end':4}],'harmony':[],'instruments':[],'tracks':[],'rights':'original-reference-pending-human-approval'}
    folder.mkdir(parents=True)
    dump(folder/'Composition/project.json',spec)
    (folder/'Notes.md').write_text(f'# {title}\n\nProject type: {kind}. Draft: add creative sources and cleared instruments before rendering.\nLocal assets belong in Assets/ with Assets/assets.json. See .studio/docs/architecture/workspace.md.\n')
    return {'project':id,'directory':str(folder),'status':'draft; no musical material generated'}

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
    sources=[paths.audio_path(p,n) for n in ['master.wav','master.flac','preview.mp3']]
    if any(not f.is_file() for f in sources):raise ValueError('Missing listening format')
    title=title_filename(p.title);identity=f'r{p.revision}-{sha(sources[0])[:12]}'
    parent=paths.history_dir(p)/'AcceptedMasters';parent.mkdir(parents=True,exist_ok=True)
    canonical=parent/identity
    projection=paths.ROOT/'Masters'/f'{title} — {p.id} {identity}'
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
        record={'project':p.id,'title':p.title,'revision':p.revision,'acceptance':approval,'files':files,'source_render_manifest':paths.reference(report/'render.json',p),'source_render_manifest_sha256':sha(report/'render.json'),'release_approved':False,'projection':str(projection.relative_to(paths.ROOT))}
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
    for f in sorted((paths.ROOT/'Projects').glob('*/History/AcceptedMasters/*/acceptance.json')):
        r=json.loads(f.read_text());projection=paths.ROOT/r['projection']
        intact=all((f.parent/name).is_file() and sha(f.parent/name)==digest and (projection/name).is_symlink() and (projection/name).resolve()==(f.parent/name).resolve() for name,digest in r['files'].items())
        result.append({'project':r['project'],'revision':r['revision'],'title':r['title'],'path':str(projection),'intact':intact,'release_approved':r['release_approved']})
    return result
