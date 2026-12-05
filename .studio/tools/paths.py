# SPDX-License-Identifier: GPL-3.0-or-later
"""Canonical workspace and project ownership. No dependence on the caller's cwd."""
import json, os, re
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
STUDIO=ROOT/'.studio'
# Native runtime files (sfizz, Surge XT, Ardour). The canonical container provides them at MIA_RUNTIME_ROOT with the
# same layout; `runtime:` references and checksum keys keep their workstation spelling (.studio/.local/...).
RUNTIME=Path(os.environ.get('MIA_RUNTIME_ROOT') or STUDIO/'.local')
RUN=None
# A disposable output folder (production auditions); overrides Renders when set.
OUTPUT=None

def identifier(value):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*',value):raise ValueError('Unsafe identifier: '+value)
    return value

def discover():
    result={}
    for f in sorted((ROOT/'Projects').glob('*/Composition/project.json')):
        id=identifier(json.loads(f.read_text())['id'])
        if id in result:raise ValueError('Duplicate project identifier: '+id)
        result[id]=f
    return result

def locate(name):
    choices=discover()
    matches=[f for id,f in choices.items() if id==name or f.parent.parent.name==name]
    if len(matches)!=1:raise ValueError('Unknown or ambiguous project: '+name)
    return matches[0]

def project_dir(p):
    # A caller iterating discover() can pass its already resolved manifest.
    spec = p if isinstance(p, Path) else locate(p if isinstance(p, str) else p.id)
    return spec.parent.parent

def resolve(ref,p=None):
    if not isinstance(ref,str):ref=str(ref)
    scheme,sep,rest=ref.partition(':')
    if sep:
        bases={'shared':ROOT/'Shared','studio':STUDIO,'runtime':RUNTIME}
        if scheme=='project':
            if p is None:raise ValueError('Project context required')
            base=project_dir(p)
        elif scheme in bases:base=bases[scheme]
        else:raise ValueError('Unsupported reference scheme: '+scheme)
        value=rest
    else:base=ROOT;value=ref
    if Path(value).is_absolute():raise ValueError('Absolute asset references are not portable')
    path=(base/value).resolve()
    if not path.is_relative_to(base.resolve()):raise ValueError('Reference escapes owner: '+ref)
    return path

def reference(path,p=None):
    path=Path(path).resolve()
    bases=[('shared',ROOT/'Shared'),('runtime',RUNTIME),('studio',STUDIO)]
    if p is not None:bases.insert(0,('project',project_dir(p)))
    for prefix,base in bases:
        if path.is_relative_to(base):return prefix+':'+path.relative_to(base).as_posix()
    return path.relative_to(ROOT).as_posix()

def graph_sample_reference(asset_id, filename):
    if not re.fullmatch(r'graph-sample-[a-f0-9]{64}',asset_id):
        raise ValueError('Invalid graph sample identity')
    return f'project:Assets/GraphSamples/{asset_id}/{filename}'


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
    sources=[ROOT/'Shared/assets.json']
    if p is not None:
        owner = project_dir(p) / 'Assets'
        sources.extend([owner / 'assets.json', owner / 'Audio/registry.json'])
    records={}
    for file in sources:
        if not file.exists():continue
        for record in json.loads(file.read_text()):
            if record['id'] in records:raise ValueError('Duplicate asset identifier: '+record['id'])
            # Each record has a portable, explicitly owned reference.
            expected='shared:' if file==sources[0] else 'project:Assets/'
            if not record['path'].startswith(expected):raise ValueError('Asset registry ownership mismatch')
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
