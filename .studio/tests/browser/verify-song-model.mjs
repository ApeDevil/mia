// SPDX-License-Identifier: GPL-3.0-or-later
// What the live song transport plays and says, without a browser. Run:
//   node .studio/tests/browser/verify-song-model.mjs
import {clockOf, dueBetween, indexAt, positionOf, recordingPlacements, songOf, songState, soundingBetween, sourceOf, tempoText, timeline} from '../../mia-ui/song-model.js';
import {timeMap} from '../../mia-ui/musical-time.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const ring = (id, beats) => ({id, revision: 1, duration: 4, events: beats.map((beat, i) => ({id: `${id}-e${i}`, kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))});
const project = (extra = {}) => ({schema_version: 2, beats: 32, tempo: 96, meter: '4/4',
  instruments: [{id: 'kick'}, {id: 'pin'}],
  tracks: [{id: 'r1', name: 'Ring 1', instrument: 'kick'}, {id: 'r2', name: 'Ring 2', instrument: 'pin'}],
  patterns: [ring('p1', [0, 1, 2, 3]), ring('p2', [.5, 1.5, 2.5, 3.5]), {...ring('p1', [0, 2]), revision: 2}],
  clips: [...Array.from({length: 8}, (_, k) => ({id: `a${k}`, pattern: 'p1', pattern_revision: 1, track: 'r1', start: 4 * k, source_start: 0, duration: 4})),
    ...Array.from({length: 8}, (_, k) => ({id: `b${k}`, pattern: 'p2', pattern_revision: 1, track: 'r2', start: 4 * k, source_start: 0, duration: 4}))],
  sections: [], ...extra});

try {
  const p = project(), song = songOf(p);
  check('two Rings × eight Clips give 64 placed Events on two Tracks', song.v2 && song.events === 64 && song.tracks.map(t => t.events.length).join() === '32,32' && !song.empty);
  check('Events take their Clip’s start and keep Clip and Event identity', song.tracks[0].events[4].beat === 4 && song.tracks[0].events[4].id === 'a1:p1-e0'
    && song.tracks[1].events[0].beat === .5);
  const pinned = songOf({...p, clips: [{...p.clips[0], pattern_revision: 2}]});
  check('a Clip plays its pinned Pattern revision, not the newest', pinned.tracks[0].events.map(e => e.beat).join() === '0,2');
  const window = songOf({...p, clips: [{...p.clips[0], start: 8, source_start: 1, duration: 2}]});
  check('a Clip plays only its source window, moved to its start', window.tracks[0].events.map(e => e.beat).join() === '8,9');

  const map = timeMap(p), all = timeline(song, b => map.seconds(b));
  check('at 96 BPM a beat lasts 0.625 s and Events are in onset order', near(all[1].at, .3125) && all.every((e, i) => !i || all[i - 1].at <= e.at) && near(all[0].end - all[0].at, .25 * .625));
  const only = timeline(song, b => map.seconds(b), new Set(['r1']));
  check('a Track that cannot play live is left out of the timeline', only.length === 32 && only.every(e => e.track === 'r1'));
  const windows = [];
  for (let t = 0; t < 21; t += .25) windows.push(...dueBetween(all, t, t + .25));
  check('consecutive windows schedule every Event exactly once', windows.length === all.length && new Set(windows.map(e => e.id)).size === all.length);
  check('an Event exactly on a window edge belongs to the later window', dueBetween(all, 0, .625).every(e => e.at < .625) && dueBetween(all, .625, 1)[0].at === .625);
  check('indexAt finds the first Event at or after a time', all[indexAt(all, 1)].at >= 1 && all[indexAt(all, 1) - 1].at < 1 && indexAt(all, 99) === all.length);

  const ready = new Map([['r1', {state: 'ready'}], ['r2', {state: 'ready'}]]);
  check('every Track ready: the song plays live and says mastering is heard in Monitor', songState(song, ready).state === 'ready' && /Monitor/.test(songState(song, ready).text));
  const waiting = songState(song, new Map([['r1', {state: 'ready'}]]));
  check('an Instrument still being prepared makes the song preparing', waiting.state === 'preparing' && waiting.preparing === 1 && /Preparing 1 Instrument/.test(waiting.text));
  const partial = songState(song, new Map([['r1', {state: 'ready'}], ['r2', {state: 'unavailable', reason: 'it needs Surge XT'}]]));
  check('a Track that cannot play live is named with its reason; the rest plays', partial.state === 'partial' && partial.playable.has('r1') && !partial.playable.has('r2')
    && /Ring 2 \(it needs Surge XT\)/.test(partial.text) && /Render to hear everything/.test(partial.text), partial.text);
  const none = songState(song, new Map([['r1', {state: 'unavailable', reason: 'x'}], ['r2', {state: 'unavailable', reason: 'y'}]]));
  check('nothing playable live is unsupported and points to a render', none.state === 'unsupported' && /Render to hear the song/.test(none.text));
  const empty = songOf(project({tracks: [], clips: []}));
  check('a song without Events is empty and says how to start', empty.empty && songState(empty).state === 'empty' && /add a Track/.test(songState(empty).text));
  const take = {id: 'a1', track: 'v1', asset: 'recording-1', sha256: 'f', source_rate: 44100, source_start: 4410, source_end: 48510, start: 4, repeats: 2, gain_db: -6, fade_in: 480, fade_out: 960};
  const voice = {audio_tracks: [{id: 'v1', name: 'Voice'}], audio_clips: [take]};
  const audioOnly = songOf(project({tracks: [], clips: [], ...voice}));
  check('a song of recordings alone is not empty and prepares them', !audioOnly.empty && songState(audioOnly).state === 'preparing' && /the recordings/.test(songState(audioOnly).text));
  check('a song of recordings alone plays live once they are open', songState(audioOnly, new Map([['v1', {state: 'ready'}]])).state === 'ready');
  const lost = songState(audioOnly, new Map([['v1', {state: 'unavailable', reason: 'its recording is gone'}]]));
  check('a recording that cannot be opened is named with its reason', lost.state === 'unsupported' && /Voice \(its recording is gone\)/.test(lost.text), lost.text);
  const both = songOf(project(voice));
  check('recordings and Instruments play live together', songState(both, new Map([...ready, ['v1', {state: 'ready'}]])).state === 'ready');
  check('a song waits for its recordings beside ready Instruments', songState(both, ready).state === 'preparing');
  const [placed] = recordingPlacements(both, map, 48000);
  check('an Audio Clip starts on its beat and lasts its unstretched source frames, repeated', near(placed.at, 2.5) && near(placed.end - placed.at, 2) && near(placed.offset, .1) && near(placed.length, 1));
  check('an Audio Clip keeps its gain and its fades in project frames', near(placed.amplitude, 10 ** (-6 / 20)) && near(placed.fadeIn, .01) && near(placed.fadeOut, .02));
  const [timed] = recordingPlacements(songOf(project({...voice, audio_clips: [{...take, anchor: 'time', start: undefined, start_seconds: 1.5}]})), map, 48000);
  check('a time-anchored Audio Clip starts at its seconds', near(timed.at, 1.5));
  check('an Audio Clip sounds in every window it reaches, not only where it starts', [[0, 2.5], [2, 2.6], [3, 3.1], [4.5, 5]].map(([a, b]) => soundingBetween([placed], a, b).length).join() === '0,1,1,0');
  check('the placements of a silent Track are left out', recordingPlacements(both, map, 48000, new Set(['r1'])).length === 0);
  const sung = songState(songOf(project({vocal_tracks: [{id: 's', phrases: [{}]}]})), ready);
  check('vocal Tracks beside playable Tracks make the song partial', sung.state === 'partial' && /1 vocal Track plays only in a render/.test(sung.text), sung.text);
  check('an older composition plays from its render', songState(songOf({schema_version: 1, tracks: [{id: 't', notes: []}]})).state === 'legacy');

  const where = positionOf(map, map.seconds(9.5));
  check('the position reads bar 3, beat 2 with tempo and meter at the playhead', where.bar === 3 && where.within === '2' && where.tempo === 96 && where.meter === '4/4', JSON.stringify(where));
  const ramp = timeMap({...p, time: {tempo: [{id: 't0', beat: 0, bpm: 96}, {id: 't1', beat: 16, bpm: 120}], meter: [{id: 'm0', beat: 0, numerator: 4, denominator: 4}, {id: 'm1', beat: 16, numerator: 3, denominator: 4}]}});
  const later = positionOf(ramp, ramp.seconds(17));
  check('after a tempo and meter change the readout follows the maps', later.bar === 5 && later.within === '2' && later.tempo === 120 && later.meter === '3/4', JSON.stringify(later));
  check('clock and tempo text', clockOf(65.24) === '1:05.2' && clockOf(-1) === '0:00.0' && tempoText(96) === '96 BPM' && tempoText(97.25) === '97.3 BPM');

  check('the source badge names the live song, a rendered Monitor and the Beat Maker preview apart',
    sourceOf({kind: 'Song', revision: 5}, {project: 'P'}).id === 'song' && /live · R5/.test(sourceOf({kind: 'Song', revision: 5}, {project: 'P'}).label)
    && /Monitor · rendered R4/.test(sourceOf({kind: 'Arrangement', revision: 4, project: 'P'}, {project: 'P'}).label)
    && sourceOf({kind: 'Audition', name: 'Beat Maker loop'}, {project: 'P'}).id === 'beats' && /not the song/.test(sourceOf({kind: 'Audition', name: 'Beat Maker loop'}, {project: 'P'}).label)
    && sourceOf(null, {project: 'P', live: true}).label === 'Song · live');
  console.log(JSON.stringify({ok: true, checks: results.length}));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
