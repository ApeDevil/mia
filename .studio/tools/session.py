# SPDX-License-Identifier: GPL-3.0-or-later
"""Ardour 9.0 audio-stem projection. Never overwrite an existing human session."""
from pathlib import Path
import copy,json,shutil,subprocess,xml.etree.ElementTree as ET
from .studio import ROOT,outdir,repdir,dump,sha,check_render
from .paths import STUDIO,session_dir,midi_dir,audio_path

def export(p):
    check_render(p)
    folder=session_dir(p);name=folder.name
    if folder.exists():raise ValueError('Session already exists. Preserve human edits; move/archive it before exporting a new projection.')
    folder.parent.mkdir(parents=True,exist_ok=True);script=repdir(p)/'create-session.lua';script.parent.mkdir(parents=True,exist_ok=True)
    lines=[f'assert(create_session({json.dumps(str(folder))}, {json.dumps(name)}, 48000))']
    for t in p.tracks:lines.append(f'Session:new_audio_track(2,2,ARDOUR.RouteGroup(),1,{json.dumps(t.id)},ARDOUR.PresentationInfo.max_order,ARDOUR.TrackMode.Normal,true)')
    lines+=['Session:save_state("")','close_session()'];script.write_text('\n'.join(lines))
    cmd=[str(STUDIO/'tools/ardour-env'),str(STUDIO/'.local/root/usr/lib/ardour9/luasession')]
    r=subprocess.run(cmd+[str(script)],capture_output=True,text=True,check=True);(repdir(p)/'ardour-create.txt').write_text(r.stdout+r.stderr)
    session=folder/(name+'.ardour');tree=ET.parse(session);root=tree.getroot();counter=10000
    def uid():
        nonlocal counter
        counter+=1;return str(counter)
    samples=round((p.beats*60/p.tempo+p.tail_seconds)*48000);clocks=round(samples*282240000/48000)
    manifest=json.loads((repdir(p)/'render.json').read_text());audio=folder/'interchange'/name/'audiofiles';audio.mkdir(parents=True,exist_ok=True)
    for t in p.tracks:
        path=audio_path(p,t.id+'.wav');shutil.copy2(path,audio/path.name)
        sources=[]
        for ch in range(2):
            id=uid();sources.append(id)
            ET.SubElement(root.find('Sources'),'Source',{'name':path.name,'type':'audio','flags':'CanRename','id':id,'channel':str(ch),'natural-position':'0'})
        attrs={'name':t.id,'type':'audio','id':uid(),'start':'a0','position':'a0','length':f'a{clocks}@a0','layer':'0','sync-marked':'0','left-of-split':'0','right-of-split':'0','flags':'Opaque,DefaultFadeIn,DefaultFadeOut,FadeIn,FadeOut,WholeFile','scale-amplitude':'1','channels':'2','source-0':sources[0],'source-1':sources[1],'master-source-0':sources[0],'master-source-1':sources[1],'whole-file':'1','first-edit':'nothing','stretch':'1','shift':'1','ancestral-start':'a0','ancestral-length':f'a{clocks}@a0'}
        ET.SubElement(root.find('Regions'),'Region',attrs)
        route=next(r for r in root.find('Routes') if r.get('name')==t.id)
        playlist=next(pl for pl in root.find('Playlists') if pl.get('id')==route.get('audio-playlist'))
        attrs.update(id=uid(),**{'whole-file':'0','flags':'Opaque,DefaultFadeIn,DefaultFadeOut,FadeIn,FadeOut'})
        ET.SubElement(playlist,'Region',attrs)
        # Stems already carry stereo positioning; bypass default track panner.
        for shell in route.findall('.//PannerShell'):shell.set('bypassed','1')
        for port in route.findall("./IO[@direction='Input']/Port"):
            for child in list(port):port.remove(child)
    master=next(r for r in root.find('Routes') if r.get('name')=='Master')
    master.find("./Processor[@type='amp']/Controllable").set('value',str(manifest['mix_gain']))
    for tempo in root.findall('./TempoMap/Tempos/Tempo'):tempo.set('npm',str(p.tempo));tempo.set('enpm',str(p.tempo))
    ET.SubElement(root.find('Locations'),'Location',{'id':uid(),'name':'session','start':'a0','end':f'a{clocks}','flags':'IsSessionRange','locked':'0'})
    for s in p.sections:
        pos=round(s.start*60/p.tempo*282240000)
        ET.SubElement(root.find('Locations'),'Location',{'id':uid(),'name':s.name,'start':f'a{pos}','end':f'a{pos}','flags':'IsMark','locked':'0'})
    root.set('id-counter',str(counter+100));ET.indent(tree);tree.write(session,encoding='utf-8',xml_declaration=True)
    shutil.copytree(midi_dir(p),folder/'midi-reference')
    verify=repdir(p)/'verify-session.lua'
    verify.write_text(f'''assert(load_session({json.dumps(str(folder))}, {json.dumps(name)}))
local count=0
for route in Session:get_routes():iter() do
 local track=route:to_track()
 if not track:isnil() then
  count=count+1
  local regions=track:playlist():region_list()
  local n=0
  for region in regions:iter() do
   n=n+1
   assert(region:position():samples()==0)
   assert(region:length():samples()=={samples})
   print('REGION',route:name(),region:length():samples())
  end
  assert(n==1)
 end
end
assert(count=={len(p.tracks)})
Session:save_state("")
close_session()
print('VERIFIED',count)
''')
    r=subprocess.run(cmd+[str(verify)],capture_output=True,text=True,check=True);(repdir(p)/'ardour-verify.txt').write_text(r.stdout+r.stderr)
    if 'VERIFIED' not in r.stdout:raise RuntimeError('Ardour did not confirm session verification: '+r.stdout+r.stderr)
    result={'session':str(session),'tracks':len(p.tracks),'timeline_frames':samples,'opened_and_resaved_by':'Ardour 9.0 Lua session engine','sha256':sha(session),'native_midi_in_session':False,'midi_reference':'midi-reference/','processing':'Baked post-track effects; master gain restores premaster headroom. Mastering not included.','human_round_trip':'not tested'}
    dump(repdir(p)/'session.json',result);return result
