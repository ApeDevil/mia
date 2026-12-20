# SPDX-License-Identifier: GPL-3.0-or-later
"""The path contract: application, artist workspace and machine-local state. No dependence on the caller's cwd.

Three domains, resolved once per process (see .studio/docs/architecture/workspace.md, ADR 015):

* APP: the application, i.e. this software checkout or installation (.studio source, the `music` entry point
  and the bundled Factory resources under APP/Shared). Read-only to ordinary creative work.
* WORKSPACE: the artist-owned creative workspace (Projects, Shared, Masters and their history), selected by
  MIA_WORKSPACE or the machine settings file, independently of the software installation.
* STATE_ROOT: machine-local settings, runtime state, logs and disposable caches (MIA_STATE_ROOT, default
  ${XDG_STATE_HOME:-~/.local/state}/mia).

The only supported legacy layout is ``legacy-combined``: the workspace is the application checkout itself (the
pre-separation layout). It is selected explicitly (MIA_WORKSPACE names the checkout) or detected when the
checkout already holds projects or accepted masters, and it is always reported. A clean checkout never becomes a
workspace implicitly: without a configured workspace Mia reads an empty one and refuses creative writes.

Standard library only: the host launcher loads this file by path.
"""
import filecmp, json, os, re
from pathlib import Path

APP=Path(__file__).resolve().parents[2]
STUDIO=APP/'.studio'
FACTORY=APP/'Shared'
# Native runtime files (sfizz, Surge XT, Ardour). The canonical container provides them at MIA_RUNTIME_ROOT with the
# same layout; `runtime:` references and checksum keys keep their workstation spelling (.studio/.local/...).
RUNTIME=Path(os.environ.get('MIA_RUNTIME_ROOT') or STUDIO/'.local')
RUN=None
# A disposable output folder (production auditions); overrides Renders when set.
OUTPUT=None
# Ignored development and test scratch inside the application (pytest base folders, CI reports).
DEVELOPMENT_SCRATCH=STUDIO/'.cache'
MARKER='.mia-workspace.json'
SETTINGS_NAME='mia.env'
CREATIVE=('Projects','Shared','Masters')

class WorkspaceError(ValueError):
    """The creative workspace is missing, unsafe or not configured; the message says what to do."""

GUIDANCE=('No creative workspace is configured. Create one outside the application, for example '
          '`mia workspace init ~/Music/Mia`, or set MIA_WORKSPACE. Mia never writes creative work into the '
          'software checkout.')

def _inside(path,base):
    return path==base or path.is_relative_to(base)

def _overlap(a,b):
    return _inside(a,b) or _inside(b,a)

def read_settings(file):
    """KEY=VALUE lines (comments and blank lines ignored); {} when absent."""
    values={}
    try:text=Path(file).read_text()
    except OSError:return values
    for line in text.splitlines():
        line=line.strip()
        if line and not line.startswith('#') and '=' in line:
            key,value=line.split('=',1)
            values[key.strip()]=value.strip().strip('"')
    return values

def legacy_content(root):
    """Creative material in a combined checkout: projects or accepted masters (names only, never content)."""
    root=Path(root)
    if any((root/'Projects').glob('*/Composition/project.json')):return True
    return (root/'Masters').is_dir() and any(f.name!='.gitkeep' for f in (root/'Masters').iterdir())

def default_state_root(environ=os.environ):
    base=environ.get('XDG_STATE_HOME') or str(Path(environ.get('HOME') or Path.home())/'.local/state')
    return Path(base)/'mia'

def configure(environ=os.environ, app=None):
    """Resolve the three domains. Never raises: a problem is recorded and reported, and creative writes refuse."""
    app=Path(app or APP).resolve()
    studio=app/'.studio'
    explicit_state=environ.get('MIA_STATE_ROOT')
    state_root=Path(explicit_state).expanduser() if explicit_state else default_state_root(environ)
    settings_file=state_root/SETTINGS_NAME
    workspace_setting=environ.get('MIA_WORKSPACE')
    origin='MIA_WORKSPACE'
    if not workspace_setting:
        workspace_setting=read_settings(settings_file).get('MIA_WORKSPACE')
        origin=str(settings_file)
    result={'app':app,'layout':'unconfigured','workspace':None,'origin':None,'problem':None}
    if workspace_setting:
        result['origin']=origin
        candidate=Path(workspace_setting).expanduser()
        if not candidate.is_absolute():
            result['problem']=f'{origin}: the workspace must be an absolute path ({workspace_setting})'
        elif not candidate.is_dir():
            result['problem']=(f'The configured workspace {candidate} ({origin}) does not exist or is not mounted. '
                               f'Mount it, or create it with `mia workspace init {candidate}`.')
        else:
            candidate=candidate.resolve()
            if candidate==app:
                result.update(layout='legacy-combined',workspace=candidate)
            elif _overlap(candidate,app):
                result['problem']=(f'The workspace {candidate} overlaps the application at {app}. Choose a folder '
                                   'outside the software checkout (for example a sibling folder).')
            elif not (candidate/MARKER).is_file():
                result['problem']=(f'{candidate} is not a Mia workspace (no {MARKER}). Create it with '
                                   f'`mia workspace init {candidate}`.')
            else:
                result.update(layout='separate',workspace=candidate)
    elif legacy_content(app):
        result.update(layout='legacy-combined',workspace=app,origin='detected creative material in the application checkout')
    # Machine-local state: the legacy layout keeps its .studio caches and settings unless MIA_STATE_ROOT is set.
    if result['layout']=='legacy-combined' and not explicit_state:
        state_root=studio
    state_root=state_root.resolve() if state_root.exists() else Path(os.path.abspath(state_root))
    if state_root==studio:
        layout={'cache':studio/'.cache','state':studio/'state','settings':studio/'state/container.env'}
        if result['layout']!='legacy-combined' and not result['problem']:
            result['problem']='MIA_STATE_ROOT may name the application .studio folder only in the legacy-combined layout'
    else:
        layout={'cache':state_root/'cache','state':state_root/'state','settings':state_root/SETTINGS_NAME}
        if _inside(state_root,app) and not result['problem']:
            result['problem']=f'The machine state folder {state_root} is inside the application at {app}. Use MIA_STATE_ROOT outside it.'
        if result['workspace'] is not None and result['layout']=='separate' and _overlap(state_root,result['workspace']) and not result['problem']:
            result['problem']=f'The machine state folder {state_root} overlaps the workspace {result["workspace"]}. Keep them apart.'
    if result['problem']:
        result.update(layout='invalid',workspace=None)
    result.update(state_root=state_root,**layout)
    return result

CONFIGURATION=configure()
LAYOUT=CONFIGURATION['layout']
WORKSPACE=CONFIGURATION['workspace']
STATE_ROOT=CONFIGURATION['state_root']
CACHE=CONFIGURATION['cache']
STATE=CONFIGURATION['state']
SETTINGS=CONFIGURATION['settings']

def workspace():
    """The active workspace root, or an actionable error. Creative writes always go through this."""
    if WORKSPACE is None:
        raise WorkspaceError(CONFIGURATION.get('problem') or GUIDANCE)
    return WORKSPACE

def projects_root():
    return workspace()/'Projects'

def masters_root():
    return workspace()/'Masters'

def shared_root():
    """The workspace's own (custom) Shared folder: where new shared creative resources are written."""
    return workspace()/'Shared'

def shared_layers():
    """Existing Shared layers in lookup order: Factory (bundled with the application), then the workspace's own.
    In the legacy-combined layout both are the same folder."""
    layers=[FACTORY]
    if WORKSPACE is not None and (WORKSPACE/'Shared').resolve()!=FACTORY.resolve():
        layers.append(WORKSPACE/'Shared')
    return layers

def instance_identity():
    """Identity of one application/workspace pair: the launcher's container name and the server's session check.
    The legacy-combined layout keeps its pre-separation identity, so a running Mia is still recognised."""
    import hashlib
    if WORKSPACE is None or WORKSPACE==APP:
        return hashlib.sha256(os.fsencode(APP)).hexdigest()
    return hashlib.sha256(os.fsencode(APP)+b'\0'+os.fsencode(WORKSPACE)).hexdigest()

def describe():
    """Non-secret description of the active roots, for info, doctor and the UI."""
    return {'layout':LAYOUT,'application':str(APP),'workspace':str(WORKSPACE) if WORKSPACE else None,
            'workspace_origin':CONFIGURATION.get('origin'),'state':str(STATE_ROOT),'cache':str(CACHE),
            'settings':str(SETTINGS),'factory':str(FACTORY),'problem':CONFIGURATION.get('problem'),
            'shared_layers':[str(layer) for layer in shared_layers()]}

def guard_write(path):
    """Refuse a write into the application unless it is a creative folder of the active workspace (only possible
    in the legacy-combined layout), machine state or development scratch (.studio/.cache). Returns the path."""
    target=Path(os.path.abspath(path))
    try:resolved=target.resolve()
    except OSError:resolved=target
    for candidate in {target,resolved}:
        if not _inside(candidate,APP):continue
        allowed=[CACHE,STATE,DEVELOPMENT_SCRATCH]
        if WORKSPACE is not None:
            allowed+=[WORKSPACE/name for name in CREATIVE]
        if not any(_inside(candidate,Path(base)) for base in allowed):
            raise WorkspaceError(f'Refusing to write {candidate}: it is inside the application. Creative work belongs '
                                 'in the workspace; see `mia info`.')
    return path

def identifier(value):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*',value):raise ValueError('Unsafe identifier: '+value)
    return value

# The id a project file declares, by the file's exact identity (path, inode, size, mtime): every writer replaces a
# project file atomically or rewrites it, so a changed file is read again. Bounded by the number of project files.
_DECLARED={}
def _declared_id(f):
    status=f.stat()
    key=(status.st_ino,status.st_size,status.st_mtime_ns)
    known=_DECLARED.get(f)
    if known is None or known[0]!=key:
        known=_DECLARED[f]=(key,identifier(json.loads(f.read_text())['id']))
    return known[1]

def discover():
    result={}
    if WORKSPACE is None:return result
    base=WORKSPACE.resolve()
    for f in sorted((WORKSPACE/'Projects').glob('*/Composition/project.json')):
        if not f.resolve().is_relative_to(base):raise ValueError('Project escapes the workspace: '+f.parent.parent.name)
        id=_declared_id(f)
        if id in result:raise ValueError('Duplicate project identifier: '+id)
        result[id]=f
    if len(_DECLARED)>4*len(result)+64:_DECLARED.clear()
    return result

def locate(name):
    choices=discover()
    matches=[f for id,f in choices.items() if id==name or f.parent.parent.name==name]
    if len(matches)!=1:
        if WORKSPACE is None:raise WorkspaceError(CONFIGURATION.get('problem') or GUIDANCE)
        raise ValueError('Unknown or ambiguous project: '+name)
    return matches[0]

def project_dir(p):
    # A caller iterating discover() can pass its already resolved manifest.
    spec = p if isinstance(p, Path) else locate(p if isinstance(p, str) else p.id)
    return spec.parent.parent

def _contained(base,value,ref):
    path=(base/value).resolve()
    if not path.is_relative_to(base.resolve()):raise ValueError('Reference escapes owner: '+ref)
    return path

def _shared(value,ref):
    """Layered Shared lookup: an existing Factory file, else the workspace's own; a new file goes to the workspace.
    A workspace file that differs from a Factory file of the same name is refused, never silently preferred."""
    layers=shared_layers()
    found=[path for path in (_contained(layer,value,ref) for layer in layers) if path.exists()]
    if len(found)==2 and found[0].is_file() and found[1].is_file() and not filecmp.cmp(found[0],found[1],shallow=False):
        raise ValueError(f'Shared resource {ref} differs between the Factory and the workspace; keep one, or save the '
                         'workspace copy as a derivative under a new name')
    if found:return found[0]
    if WORKSPACE is None:return _contained(FACTORY,value,ref)
    return _contained(WORKSPACE/'Shared',value,ref)

def resolve(ref,p=None):
    if not isinstance(ref,str):ref=str(ref)
    scheme,sep,rest=ref.partition(':')
    if sep:
        value=rest
        if Path(value).is_absolute():raise ValueError('Absolute asset references are not portable')
        if scheme=='project':
            if p is None:raise ValueError('Project context required')
            return _contained(project_dir(p),value,ref)
        if scheme=='shared':return _shared(value,ref)
        if scheme=='studio':
            # Caches are machine state, not application source: studio:.cache/... lives under the state root.
            if value=='.cache' or value.startswith('.cache/'):
                return _contained(CACHE,value[7:] or '.',ref)
            return _contained(STUDIO,value,ref)
        if scheme=='runtime':return _contained(RUNTIME,value,ref)
        raise ValueError('Unsupported reference scheme: '+scheme)
    if Path(ref).is_absolute():raise ValueError('Absolute asset references are not portable')
    # Workspace-relative spelling (Projects/..., Shared/...): historical keys and older references.
    first=Path(ref).parts[0] if Path(ref).parts else ''
    if first=='Shared':return _shared(Path(*Path(ref).parts[1:]).as_posix() if len(Path(ref).parts)>1 else '.',ref)
    if first in ('.studio','music'):return _contained(APP,ref,ref)
    return _contained(workspace(),ref,ref)

def shared_listing(ref,pattern='*'):
    """Files matching pattern in a Shared folder across layers (Factory first); a name in both layers counts once
    and must be identical."""
    scheme,_,value=ref.partition(':')
    if scheme!='shared':raise ValueError('Expected a shared: folder reference')
    seen={}
    for layer in shared_layers():
        folder=_contained(layer,value,ref)
        for f in sorted(folder.glob(pattern)) if folder.is_dir() else []:
            if f.name in seen:
                if f.is_file() and not filecmp.cmp(seen[f.name],f,shallow=False):
                    raise ValueError(f'Shared resource {value}/{f.name} differs between the Factory and the workspace')
                continue
            seen[f.name]=f
    return [seen[name] for name in sorted(seen)]

def key(path, runtime=True):
    """Portable checksum key of a file: workspace-relative (Projects/..., Shared/...) for creative material,
    application-relative (.studio/..., Shared/... for Factory files) for software, .studio/.local/... for runtime
    files. Identical to the pre-separation spelling, so historical evidence keeps matching."""
    path=Path(path).resolve()
    bases=[]
    if WORKSPACE is not None:bases.append(WORKSPACE.resolve())
    bases.append(APP)
    for base in bases:
        if path.is_relative_to(base):return path.relative_to(base).as_posix()
    if runtime and path.is_relative_to(RUNTIME.resolve()):
        runtime=RUNTIME.resolve();return ((STUDIO/'.local').relative_to(APP)/path.relative_to(runtime)).as_posix()
    raise ValueError(f'{path} is outside the application, the workspace and the runtime')

def reference(path,p=None):
    path=Path(path).resolve()
    bases=[('shared',base) for base in reversed(shared_layers())]
    bases+=[('runtime',RUNTIME),('studio',STUDIO)]
    if p is not None:bases.insert(0,('project',project_dir(p)))
    for prefix,base in bases:
        base=base.resolve()
        if path.is_relative_to(base):return prefix+':'+path.relative_to(base).as_posix()
    return key(path)

def graph_sample_reference(asset_id, filename):
    if not re.fullmatch(r'graph-sample-[a-f0-9]{64}',asset_id):
        raise ValueError('Invalid graph sample identity')
    return f'project:Assets/GraphSamples/{asset_id}/{filename}'


def graph_kit_reference(kit_id, filename):
    if not re.fullmatch(r'graph-kit-[a-f0-9]{64}',kit_id):
        raise ValueError('Invalid graph kit identity')
    return f'project:Assets/GraphKits/{kit_id}/{filename}'


def graph_instrument_reference(asset_id, filename):
    if not re.fullmatch(r'graph-instrument-[a-f0-9]{64}',asset_id):
        raise ValueError('Invalid graph instrument identity')
    return f'project:Assets/GraphInstruments/{asset_id}/{filename}'


def recorded_sample_reference(asset_id, filename):
    if not re.fullmatch(r'audio-sampler-[a-f0-9]{64}',asset_id):
        raise ValueError('Invalid recorded sampler identity')
    return f'project:Assets/AudioSamplers/{asset_id}/{filename}'


def instrument_sample_records(project):
    if isinstance(project, (str, Path)):
        spec = project if isinstance(project, Path) else locate(project)
        groups = [instrument.get('assets',[]) for instrument in json.loads(spec.read_text()).get('instruments',[])]
    else:
        groups = [instrument.assets for instrument in project.instruments]
    assets = {asset for group in groups for asset in group
              if asset.startswith(('graph-sample-', 'audio-sampler-', 'graph-instrument-'))}
    for asset in sorted(assets):
        if asset.startswith('graph-instrument-'):
            # Native Graph Instrument bundle (0.13): the pinned canonical graph and its provenance.
            file = resolve(graph_instrument_reference(asset, 'asset.json'), project)
            try:
                record = json.loads(file.read_text())
            except FileNotFoundError as error:
                raise ValueError(f'Missing graph bundle for {asset}; restore its retained bundle') from error
            if (record.get('id') != asset or record.get('origin_kind') != 'graph-instrument'
                    or record.get('path') != graph_instrument_reference(asset, 'graph.json')):
                raise ValueError(f'Graph bundle registration differs for {asset}')
            yield record
            continue
        graph = asset.startswith('graph-sample-')
        reference = graph_sample_reference if graph else recorded_sample_reference
        file = resolve(reference(asset,'asset.json'),project)
        try:
            record = json.loads(file.read_text())
        except FileNotFoundError as error:
            raise ValueError(f'Missing sample registration for {asset}; restore its retained bundle') from error
        if (record.get('id') != asset or record.get('origin_kind') != ('graph-sound' if graph else 'recorded-sampler')
                or record.get('path') != reference(asset,'sound.wav')
                or graph and record.get('graph_snapshot') != reference(asset,'graph.json')):
            raise ValueError(f'Sample registration differs for {asset}')
        yield record


def registry(p=None):
    """Merged asset registry: Factory Shared/assets.json, the workspace's own Shared/assets.json, then the project's
    registries. An ID appears once; an identical record repeated by a workspace copy of the Factory registry is the
    same asset, a different record under the same ID is refused."""
    sources=[(layer/'assets.json','shared:') for layer in shared_layers()]
    if p is not None:
        owner = project_dir(p) / 'Assets'
        sources.extend([(owner / 'assets.json','project:Assets/'), (owner / 'Audio/registry.json','project:Assets/')])
    records={}
    for file,expected in sources:
        if not file.exists():continue
        shared=expected=='shared:'
        for record in json.loads(file.read_text()):
            # Each record has a portable, explicitly owned reference.
            if not record['path'].startswith(expected):raise ValueError('Asset registry ownership mismatch')
            if record['id'] in records:
                if shared and records[record['id']]==record:continue
                raise ValueError('Duplicate asset identifier: '+record['id'])
            records[record['id']]=record
    if p is not None:
        for record in instrument_sample_records(p):
            if record['id'] in records:
                raise ValueError('Duplicate asset identifier: '+record['id'])
            records[record['id']]=record
    return records

def outdir(p):return Path(OUTPUT) if OUTPUT else project_dir(p)/'Renders' if not RUN else project_dir(p)/'Renders/Runs'/identifier(RUN)
def repdir(p):return project_dir(p)/'Review' if not RUN else project_dir(p)/'Review/Runs'/identifier(RUN)
def midi_dir(p):return project_dir(p)/'Composition/MIDI' if not RUN else outdir(p)/'MIDI'
def audio_path(p,name, *, spec=None):
    folder = outdir(spec or p)
    if name in ['master.wav','master.flac','preview.mp3']:
        title=re.sub(r'[/\\\x00-\x1f]','_',p.title).strip() or p.id
        return folder/'Masters'/(title+Path(name).suffix)
    return folder/('Mixes' if name in ['unmastered.wav','premaster.wav'] else 'Stems')/name

def audio_files(p):return sorted(f for folder in ['Stems','Mixes','Masters'] for f in (outdir(p)/folder).glob('*') if f.is_file())
def session_dir(p):return project_dir(p)/'Sessions/Ardour'/(project_dir(p).name if not RUN else project_dir(p).name+'-'+identifier(RUN))
def history_dir(p):return project_dir(p)/'History'
