# SPDX-License-Identifier: GPL-3.0-or-later
"""Ardour 9 projection of a Production (Mia 0.10, T4). Never overwrite an existing human session.

The projection is one-way: Mia's score and Production stay authoritative and nothing is read back.

* Every Track channel becomes an Ardour audio track carrying its post-fader stem: inserts, fader, balance,
  Legacy expression, automation lanes and the edge fade are baked into the audio. The Ardour fader stays at
  unity and the panner is bypassed, so no gain or positioning is applied twice; the Mia fader is recorded in the
  route comment.
* A group bus with no inserts, no automation lane, a fader Ardour can represent and an editable parent stays
  editable: an Ardour audio bus with its fader at the Mia gain, fed by its member routes.
* Any other bus (inserts, lanes, every aux return, or a gain beyond Ardour's fader range) is baked: one track
  carrying the bus output after its inserts and gain. What feeds it is exported as inactive reference tracks so
  it is not heard twice.
* The master fader is the static trim (or the Legacy headroom gain). A master trim lane, or a trim beyond the
  fader range, is baked into every stem and the master stays at unity. Master inserts and loudness
  normalization are not part of the session; the record says so.

The session is rendered from the current source through the shared renderer (reusing stored stages) into a
disposable folder, so the project's current render is never touched.
"""
from pathlib import Path
import json, re, shutil, subprocess, tempfile, xml.etree.ElementTree as ET

import numpy as np
import soundfile as sf

from .studio import dump, sha, render_project
from . import paths
from .paths import STUDIO, session_dir, midi_dir, repdir

ARDOUR_MAX_GAIN = 2.0          # Ardour's default fader ceiling (+6.02 dB)
SUPERCLOCK = 282240000         # Ardour 7+ superclock ticks per second
LUASESSION = paths.RUNTIME / 'root/usr/lib/ardour9/luasession'
MASTER_ROUTE = 'Master'


def luasession():
    return LUASESSION if LUASESSION.exists() else None


def _route_names(items):
    """Ardour route names from human names: unique, without characters Ardour reserves in port names."""
    taken = {MASTER_ROUTE.lower(), 'monitor'}
    names = {}
    for key, wanted in items:
        base = re.sub(r'[^A-Za-z0-9 _().+-]', '_', wanted).strip()[:60] or key
        name, n = base, 2
        while name.lower() in taken:
            name, n = f'{base} {n}', n + 1
        taken.add(name.lower())
        names[key] = name
    return names


def plan(p, captured):
    """The routes of the projection from one captured render: what is editable, what is baked, and why."""
    from . import production as productions, automation
    chosen = captured['production']
    lanes = automation.index(chosen)
    buses = {b.id: b for b in chosen.buses}
    lane_targets = {key: lane for key, lane in lanes.items()}

    def bus_lane(bus):
        return ('bus', None, None, bus.id, None, 'gain_db') in lane_targets

    reasons = {}
    for bus in chosen.buses:
        why = []
        if bus.kind == 'aux':
            why.append('aux return (wet only, fed by sends)')
        if bus.inserts:
            why.append('inserts: ' + ', '.join(i.processor for i in bus.inserts))
        if bus_lane(bus):
            why.append('automated fader')
        if 10 ** (bus.gain_db / 20) > ARDOUR_MAX_GAIN:
            why.append(f'gain {bus.gain_db:+.2f} dB exceeds the Ardour fader range')
        reasons[bus.id] = why

    editable = {}

    def is_editable(bus_id):
        if bus_id not in editable:
            bus = buses[bus_id]
            editable[bus_id] = not reasons[bus_id] and (bus.output == productions.MASTER or is_editable(bus.output))
        return editable[bus_id]

    def heard(target):
        """True when a signal routed to `target` is heard through editable buses (not inside a baked bus)."""
        return target == productions.MASTER or is_editable(target)

    for bus in chosen.buses:
        if not reasons[bus.id] and not is_editable(bus.id):
            reasons[bus.id].append('inside a baked bus')

    # Master gain: a static fader where Ardour can carry it, otherwise baked into every stem.
    envelope = captured.get('trim_envelope')
    mix_gain = float(captured['mix_gain'])
    if envelope is not None:
        master_fader, baked_master = 1.0, 'master trim lane baked into every stem'
    elif mix_gain > ARDOUR_MAX_GAIN:
        master_fader, baked_master = 1.0, 'master trim beyond the Ardour fader range baked into every stem'
    else:
        master_fader, baked_master = mix_gain, None
    stem_gain = envelope if envelope is not None else (mix_gain if baked_master else None)

    names = _route_names([('channel:' + t.id, t.name) for t in p.tracks] +
                         [('bus:' + b.id, b.name) for b in chosen.buses])
    route_name = {productions.MASTER: MASTER_ROUTE, **{k.split(':', 1)[1] if k.startswith('bus:') else k: v
                                                       for k, v in names.items() if k.startswith('bus:')}}
    routes = []
    track_names = {t.id: t.name for t in p.tracks}
    for t in productions.summation_order(chosen, p.tracks):
        channel = productions.channel_for(chosen, t)
        active = heard(channel.output)
        channel_lanes = [lane.id for key, lane in lanes.items() if (key[0] == 'channel' and key[1] == t.id)
                         or (key[0] == 'insert' and key[4] in {i.id for i in channel.inserts})
                         or (key[0] == 'send' and key[1] == t.id)]
        routes.append({
            'name': names['channel:' + t.id], 'kind': 'track', 'role': 'channel' if active else 'reference',
            'mia': {'channel': t.id, 'track_name': track_names[t.id]}, 'file': f'channel-{t.id}.wav',
            'signal': captured['channels'][t.id], 'active': active, 'fader': 1.0,
            'output': route_name[channel.output] if active else None, 'logical_output': channel.output,
            'baked': ['inserts', 'fader', 'balance', *(['Legacy expression'] if channel.automation else []),
                      'edge fade', *(['lanes: ' + ', '.join(channel_lanes)] if channel_lanes else [])],
            'sends': [{'id': s.id, 'target': s.target, 'level_db': s.level_db, 'tap': s.tap} for s in channel.sends],
            'comment': f'Mia channel {t.id}: fader {channel.gain_db:+.2f} dB, balance {channel.pan:+.2f} '
                       f'({channel.balance_law}), baked into the stem; Ardour fader at unity, panner bypassed.'
                       + ('' if active else f' Reference only: heard through baked bus {channel.output}.')})
    for bus in productions.bus_order(chosen):
        bus_name = route_name[bus.id]
        if is_editable(bus.id):
            routes.append({'name': bus_name, 'kind': 'bus', 'role': 'group', 'mia': {'bus': bus.id}, 'active': True,
                           'fader': 10 ** (bus.gain_db / 20), 'output': route_name[bus.output],
                           'logical_output': bus.output, 'baked': [],
                           'comment': f'Mia group bus {bus.id}: fader {bus.gain_db:+.2f} dB, editable.'})
        else:
            active = heard(bus.output)
            routes.append({'name': bus_name, 'kind': 'track', 'role': 'baked-' + bus.kind if active else 'reference',
                           'mia': {'bus': bus.id}, 'file': f'bus-{bus.id}.wav', 'signal': captured['buses'][bus.id],
                           'active': active, 'fader': 1.0, 'output': route_name[bus.output] if active else None,
                           'logical_output': bus.output, 'baked': reasons[bus.id] + [f'fader {bus.gain_db:+.2f} dB'],
                           'comment': f'Mia {bus.kind} bus {bus.id} baked ({"; ".join(reasons[bus.id])}); '
                                      f'fader {bus.gain_db:+.2f} dB included, Ardour fader at unity.'})
    # Members of a baked bus feed nothing in Ardour: inactive, so a baked bus is not heard twice.
    for route in routes:
        if route['role'] == 'reference':
            route['active'] = False
    lanes_record = [{'id': lane.id, 'target': lane.target.model_dump(mode='json'), 'representation': 'baked into audio'}
                    for lane in lanes.values()]
    return {'production': {'id': chosen.id, 'name': chosen.name}, 'routes': routes,
            'master': {'fader': master_fader, 'mia_gain': mix_gain, 'baked': baked_master,
                       'headroom': chosen.master.headroom, 'trim_db': chosen.master.trim_db,
                       'not_included': [*(f'master insert {i.id} ({i.processor})' for i in chosen.master.inserts if not i.bypass),
                                        f'loudness {chosen.master.loudness.mode}', 'delivery encoding']},
            'stem_gain': stem_gain, 'automation': lanes_record}


def stem(route, projection):
    """The exported audio of a route: its captured signal, times a baked master gain where there is one."""
    gain = projection['stem_gain']
    return route['signal'] if gain is None else (route['signal'] * gain).astype(np.float32)


def simulate(projection):
    """The mix Ardour produces from the projection: active routes, their faders, the routing and the master."""
    routes = {r['name']: r for r in projection['routes']}
    outputs = {}

    def output(name):
        if name not in outputs:
            route = routes[name]
            if route['kind'] == 'track':
                signal = stem(route, projection).astype(np.float64)
            else:
                signal = sum((output(r['name']) for r in routes.values() if r['active'] and r['output'] == name), 0.0)
            outputs[name] = signal * route['fader']
        return outputs[name]

    mix = sum(output(r['name']) for r in routes.values() if r['active'] and r['output'] == MASTER_ROUTE)
    return (mix * projection['master']['fader']).astype(np.float32)


def _clear(port):
    for child in list(port):
        port.remove(child)


def _connect(root, source, target):
    """Persist a connection on both ports, as Ardour saves it."""
    routes = {r.get('name'): r for r in root.find('Routes')}
    for n in (1, 2):
        out = routes[source].find(f"./IO[@direction='Output']/Port[@name='{source}/audio_out {n}']")
        inp = routes[target].find(f"./IO[@direction='Input']/Port[@name='{target}/audio_in {n}']")
        if out is None or inp is None:
            raise RuntimeError(f'Ardour did not create stereo ports for {source} -> {target}')
        ET.SubElement(out, 'Connection', {'other': f'{target}/audio_in {n}'})
        ET.SubElement(inp, 'Connection', {'other': f'{source}/audio_out {n}'})


def _verify_script(folder, name, projection, samples):
    expected = {r['name']: r for r in projection['routes']}
    checks = '\n'.join(
        f' expect[{json.dumps(n)}]={{kind={json.dumps(r["kind"])},active={str(r["active"]).lower()},'
        f'gain={r["fader"]!r}}}' for n, r in expected.items())
    return f'''assert(load_session({json.dumps(str(folder))}, {json.dumps(name)}))
local expect={{}}
{checks}
local seen=0
for route in Session:get_routes():iter() do
 local name=route:name()
 local want=expect[name]
 if want then
  seen=seen+1
  local track=route:to_track()
  assert((not track:isnil())==(want.kind=="track"), "kind "..name)
  assert(route:active()==want.active, "active "..name)
  local gain=route:gain_control():get_value()
  assert(math.abs(gain-want.gain)<=1e-6*math.max(1,want.gain), "gain "..name.." "..gain)
  if want.kind=="track" then
   local n=0
   for region in track:playlist():region_list():iter() do
    n=n+1
    assert(region:position():samples()==0, "position "..name)
    assert(region:length():samples()=={samples}, "length "..name)
   end
   assert(n==1, "regions "..name)
  end
  print("ROUTE",name,want.kind,tostring(route:active()),gain)
 elseif name=="{MASTER_ROUTE}" then
  local gain=route:gain_control():get_value()
  assert(math.abs(gain-{projection['master']['fader']!r})<=1e-6, "master gain "..gain)
  print("MASTER",gain)
 end
end
assert(seen=={len(expected)}, "routes "..seen)
Session:save_state("")
close_session()
print("VERIFIED",seen)
'''


def check_saved(session, projection):
    """After Ardour loaded and re-saved the session: connections, activity and faders persisted."""
    root = ET.parse(session).getroot()
    routes = {r.get('name'): r for r in root.find('Routes')}
    problems = []
    for route in projection['routes']:
        node = routes.get(route['name'])
        if node is None:
            problems.append(f'missing route {route["name"]}')
            continue
        if (node.get('active', '1') in ('1', 'true')) != route['active']:
            problems.append(f'activity of {route["name"]}')
        connected = {c.get('other') for c in node.findall("./IO[@direction='Output']/Port/Connection")}
        want = {f'{route["output"]}/audio_in {n}' for n in (1, 2)} if route['output'] else set()
        if connected != want:
            problems.append(f'{route["name"]} output {sorted(connected)} != {sorted(want)}')
    return problems


def export(p, production=None, performance=None):
    """Project one Production (the selected one, a named one or `legacy`) as an Ardour 9 session."""
    from .production import LEGACY
    engine = luasession()
    folder = session_dir(p)
    if production not in (None, LEGACY):
        folder = folder.parent / f'{folder.name}-{production}'
    name = folder.name
    if folder.exists():
        raise ValueError('Session already exists. Preserve human edits; move/archive it before exporting a new projection.')
    if engine is None:
        raise RuntimeError(f'Ardour 9 luasession is not installed ({LUASESSION}); the session projection needs it.')
    captured = {}
    scratch = Path(tempfile.mkdtemp(prefix='mia-ardour-'))
    previous, paths.OUTPUT = paths.OUTPUT, scratch
    try:
        rendered = render_project(p, performance=performance, production=production, until='master', capture=captured)
    finally:
        paths.OUTPUT = previous
        shutil.rmtree(scratch, ignore_errors=True)
    projection = plan(p, captured)
    simulated = simulate(projection)
    deviation = float(np.max(np.abs(simulated - captured['mix']))) if simulated.size else 0.0

    log = repdir(p)
    log.mkdir(parents=True, exist_ok=True)
    folder.parent.mkdir(parents=True, exist_ok=True)
    script = log / 'create-session.lua'
    lines = [f'assert(create_session({json.dumps(str(folder))}, {json.dumps(name)}, {p.sample_rate}))']
    for route in projection['routes']:
        if route['kind'] == 'track':
            lines.append(f'Session:new_audio_track(2,2,ARDOUR.RouteGroup(),1,{json.dumps(route["name"])},'
                         'ARDOUR.PresentationInfo.max_order,ARDOUR.TrackMode.Normal,true)')
        else:
            lines.append(f'Session:new_audio_route(2,2,ARDOUR.RouteGroup(),1,{json.dumps(route["name"])},'
                         'ARDOUR.PresentationInfo.Flag.AudioBus,ARDOUR.PresentationInfo.max_order)')
    lines += ['Session:save_state("")', 'close_session()']
    script.write_text('\n'.join(lines))
    cmd = [str(STUDIO / 'tools/ardour-env'), str(engine)]
    r = subprocess.run(cmd + [str(script)], capture_output=True, text=True, check=True)
    (log / 'ardour-create.txt').write_text(r.stdout + r.stderr)

    session = folder / (name + '.ardour')
    tree = ET.parse(session)
    root = tree.getroot()
    counter = int(root.get('id-counter', '10000')) + 10000

    def uid():
        nonlocal counter
        counter += 1
        return str(counter)

    samples = captured['mix'].shape[1]
    clocks = round(samples * SUPERCLOCK / p.sample_rate)
    audio = folder / 'interchange' / name / 'audiofiles'
    audio.mkdir(parents=True, exist_ok=True)
    routes = {r.get('name'): r for r in root.find('Routes')}
    stems = {}
    for route in projection['routes']:
        node = routes.get(route['name'])
        if node is None:
            raise RuntimeError(f'Ardour did not create route {route["name"]}')
        for port in node.findall("./IO/Port"):
            _clear(port)
        for shell in node.findall('.//PannerShell'):
            shell.set('bypassed', '1')
        node.find("./Processor[@type='amp']/Controllable").set('value', repr(route['fader']))
        node.set('active', '1' if route['active'] else '0')
        comment = node.find('Comment')
        if comment is None:
            comment = ET.SubElement(node, 'Comment')
        comment.text = route['comment']
        if route['kind'] != 'track':
            continue
        target = audio / route['file']
        signal = stem(route, projection)
        sf.write(target, signal.T, p.sample_rate, subtype='FLOAT')
        from .pcm import identity
        stems[route['name']] = {'file': route['file'], 'pcm': identity(target)}
        sources = []
        for ch in range(2):
            sources.append(uid())
            ET.SubElement(root.find('Sources'), 'Source', {'name': target.name, 'type': 'audio', 'flags': 'CanRename',
                                                          'id': sources[-1], 'channel': str(ch), 'natural-position': '0'})
        attrs = {'name': route['name'], 'type': 'audio', 'id': uid(), 'start': 'a0', 'position': 'a0',
                 'length': f'a{clocks}@a0', 'layer': '0', 'sync-marked': '0', 'left-of-split': '0', 'right-of-split': '0',
                 'flags': 'Opaque,DefaultFadeIn,DefaultFadeOut,FadeIn,FadeOut,WholeFile', 'scale-amplitude': '1',
                 'channels': '2', 'source-0': sources[0], 'source-1': sources[1], 'master-source-0': sources[0],
                 'master-source-1': sources[1], 'whole-file': '1', 'first-edit': 'nothing', 'stretch': '1', 'shift': '1',
                 'ancestral-start': 'a0', 'ancestral-length': f'a{clocks}@a0'}
        ET.SubElement(root.find('Regions'), 'Region', attrs)
        playlist = next(pl for pl in root.find('Playlists') if pl.get('id') == node.get('audio-playlist'))
        attrs.update(id=uid(), **{'whole-file': '0', 'flags': 'Opaque,DefaultFadeIn,DefaultFadeOut,FadeIn,FadeOut'})
        ET.SubElement(playlist, 'Region', attrs)
    master = routes[MASTER_ROUTE]
    for port in master.findall("./IO[@direction='Input']/Port"):
        _clear(port)
    master.find("./Processor[@type='amp']/Controllable").set('value', repr(projection['master']['fader']))
    for route in projection['routes']:
        if route['output']:
            _connect(root, route['name'], route['output'])
    for tempo in root.findall('./TempoMap/Tempos/Tempo'):
        tempo.set('npm', str(p.tempo))
        tempo.set('enpm', str(p.tempo))
    ET.SubElement(root.find('Locations'), 'Location', {'id': uid(), 'name': 'session', 'start': 'a0', 'end': f'a{clocks}',
                                                        'flags': 'IsSessionRange', 'locked': '0'})
    from .timemap import TimeMap
    time_map = TimeMap.of(p)
    for s in p.sections:
        pos = round(time_map.seconds(s.start) * SUPERCLOCK)
        ET.SubElement(root.find('Locations'), 'Location', {'id': uid(), 'name': s.name, 'start': f'a{pos}', 'end': f'a{pos}',
                                                            'flags': 'IsMark', 'locked': '0'})
    root.set('id-counter', str(counter + 100))
    ET.indent(tree)
    tree.write(session, encoding='utf-8', xml_declaration=True)
    if midi_dir(p).exists():
        shutil.copytree(midi_dir(p), folder / 'midi-reference')

    verify = log / 'verify-session.lua'
    verify.write_text(_verify_script(folder, name, projection, samples))
    r = subprocess.run(cmd + [str(verify)], capture_output=True, text=True, check=True)
    (log / 'ardour-verify.txt').write_text(r.stdout + r.stderr)
    if 'VERIFIED' not in r.stdout:
        raise RuntimeError('Ardour did not confirm session verification: ' + r.stdout + r.stderr)
    problems = check_saved(session, projection)
    if problems:
        raise RuntimeError('Ardour did not keep the projected routing: ' + '; '.join(problems))
    result = {
        'session': str(session), 'production': projection['production'], 'sample_rate': p.sample_rate,
        'timeline_frames': samples, 'opened_and_resaved_by': 'Ardour 9 Lua session engine',
        'routes': [{k: v for k, v in r.items() if k not in ('signal',)} for r in projection['routes']],
        'master': projection['master'], 'automation': projection['automation'], 'stems': stems,
        'summation_check': {'max_abs_deviation': deviation,
                            'meaning': 'Ardour routing and faders applied to the exported stems versus the Mia mix stage'},
        'mix_request': next(s['request'] for s in rendered['stages']['stages'] if s['id'] == 'mix'),
        'sha256': sha(session), 'native_midi_in_session': False, 'midi_reference': 'midi-reference/',
        'processing': 'Channel and baked-bus processing is in the audio; editable group buses and the master '
                      'fader carry static gain. Master inserts and loudness are not included.',
        'human_round_trip': 'not supported: the projection is one-way'}
    temporal = []
    if not time_map.constant_tempo:
        temporal.append('The Tempo Map is not written to the Ardour tempo map: the session grid shows the initial '
                        'tempo. Stems and section markers lie at their exact elapsed times.')
    if len(time_map.meters.segments) > 1 or time_map.meters.pickup or getattr(p, 'meter', '4/4') != '4/4':
        temporal.append('Meter changes and pickups are not written to the Ardour session; bar numbers in Ardour '
                        'differ from Mia. The MIDI reference carries the time signatures.')
    if temporal:
        result['musical_time_limitations'] = temporal
    dump(folder / 'mia-projection.json', result)
    dump(log / 'session.json', result)
    return result
