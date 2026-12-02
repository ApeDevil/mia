# SPDX-License-Identifier: GPL-3.0-or-later
"""Per-channel waveform and bounded window measurements for registered audio."""
import numpy as np
import soundfile as sf
from scipy.signal import periodogram, spectrogram

from .audio_assets import owned_project, verified
from .audio_recipes import interval
from .mia_sound import BANDS

METHOD="mia-recording-analysis-v1"


def audio_waveform(project_id, asset_id, expected, start=0, end=None, buckets=240):
    project=owned_project(project_id)
    record,path=verified(project,asset_id,expected,permission="use")
    stop=record["frames"] if end is None else end
    if type(start) is not int or type(stop) is not int or type(buckets) is not int or not 1<=buckets<=512:
        raise ValueError("Use integer frames and one to 512 waveform buckets")
    interval(start,stop,record["frames"])
    edges=np.linspace(start,stop,min(buckets,stop-start)+1,dtype=np.int64)
    with sf.SoundFile(path) as stream:
        stream.seek(start)
        bands=[]
        for count in np.diff(edges):
            chunk=stream.read(int(count),dtype="float32",always_2d=True)
            bands.append(np.stack((chunk.min(axis=0),chunk.max(axis=0)),axis=1))
    return {"start":start,"end":stop,"edges":edges.tolist(),
            "channels":np.transpose(bands,(1,0,2)).tolist()}


def audio_measure(project_id,asset_id,expected,start=0,end=None,sensitivity=.12,separation_ms=50):
    project=owned_project(project_id)
    record,path=verified(project,asset_id,expected,permission="use")
    rate=record["sample_rate"]
    stop=min(record["frames"],start+8*rate) if end is None else end
    if (type(start) is not int or type(stop) is not int or stop-start>8*rate
            or type(sensitivity) not in (int,float) or not .01<=sensitivity<=.95
            or type(separation_ms) not in (int,float) or not 2<=separation_ms<=2000):
        raise ValueError("Inspect up to eight seconds with bounded sensitivity and marker separation")
    interval(start,stop,record["frames"])
    with sf.SoundFile(path) as stream:
        stream.seek(start)
        pcm=stream.read(stop-start,dtype="float64",always_2d=True)
    peak=np.max(np.abs(pcm),axis=0)
    rms=np.sqrt(np.mean(pcm**2,axis=0))
    frequency,weight=periodogram(pcm,rate,axis=0,window="hann")
    power=weight.mean(axis=1)
    mass=power.sum()
    centroid=float(frequency@power/mass) if mass else None
    markers=[]
    cell=max(1,round(rate*.002))
    frames=np.arange(0,len(pcm),cell)
    envelope=np.maximum.reduceat(np.max(np.abs(pcm),axis=1),frames)
    rise=np.diff(envelope,prepend=0)
    threshold=max(.00001,float(envelope.max())*sensitivity)
    for index in np.flatnonzero(rise>=threshold):
        position=start+int(frames[index])
        if not markers or position-markers[-1]>=round(rate*separation_ms/1000):
            markers.append(position)
    nperseg=min(512,len(pcm))
    _,_,tiles=spectrogram(pcm,rate,nperseg=nperseg,noverlap=nperseg//2,axis=0)
    spectral=tiles.mean(axis=1)
    reduced=np.array([[tile.max() for tile in np.array_split(row,min(48,row.shape[1]),axis=1)]
                      for row in np.array_split(spectral,min(24,len(spectral)),axis=0)])
    relative=np.maximum(reduced,1e-30)/max(float(reduced.max()),1e-30)
    return {"method":METHOD,"start":start,"end":stop,"sample_rate":rate,"peak":peak.tolist(),"rms":rms.tolist(),
            "centroid":centroid,"bandwidth":float(np.sqrt((frequency-centroid)**2 @ power / mass)) if mass else None,
            "rolloff":float(frequency[np.searchsorted(power.cumsum(),.85*mass)]) if mass else None,
            "flatness":float(np.exp(np.log(power+1e-30).mean())/(power+1e-30).mean()) if mass else None,
            "dominant_hz":float(frequency[np.argmax(power)]) if mass else None,
            "band_energy":[float(power[(frequency>=a)&(frequency<b)].sum()/mass) if mass else None for a,b in zip(BANDS,BANDS[1:])],
            "bands_hz":BANDS,"candidate_frames":markers,
            "spectrum":[float(part.sum()/mass) if mass else 0 for part in np.array_split(power,min(96,len(power)))],
            "spectrogram_db":np.round(np.maximum(-70,10*np.log10(relative)),1).tolist(),
            "fundamental_hz":None,"estimated_bpm":None}
