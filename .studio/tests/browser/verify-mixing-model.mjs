// SPDX-License-Identifier: GPL-3.0-or-later
// What a Track header's Mute, Solo, level and Arm may do, without a browser. Run:
//   node .studio/tests/browser/verify-mixing-model.mjs
import {VOLUME, armState, audibleOf, isolate, levelFraction, mixChanged, monitorGain, monitorState, volumeOf} from '../../mia-ui/mixing-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b) => Math.abs(a - b) < 1e-9;

try {
  check('silence and invalid peaks show no level', [0, -1, NaN, undefined].every(peak => levelFraction(peak) === 0));
  check('full scale fills the meter', levelFraction(1) === 1 && levelFraction(4) === 1);
  check('the meter spans -60 to 0 dBFS', near(levelFraction(10 ** (-30 / 20)), .5) && near(levelFraction(10 ** (-60 / 20)), 0) && levelFraction(10 ** (-80 / 20)) === 0);
  check('the meter rises with the peak', levelFraction(.1) < levelFraction(.5) && levelFraction(.5) < levelFraction(.9));

  const none = monitorState({}, 'lead');
  check('without monitored stems Mute and Solo are unavailable and say what they need', !none.available && !none.mute && !none.solo && /live/.test(none.reason) && /monitor the stems/.test(none.reason));
  const missing = monitorState({loaded: ['bass'], settings: {lead: {mute: true}}}, 'lead');
  check('a Track the loaded render has no stem of is flagged, with no pretend state', !missing.available && !missing.mute && !missing.audible && /no stem of this Track/.test(missing.reason));
  const audible = {lead: false, bass: true};
  const loaded = monitorState({loaded: ['lead', 'bass'], settings: {lead: {mute: true, solo: true}}, audible: id => audible[id]}, 'lead');
  check('a loaded stem reports its settings and what is heard', loaded.available && loaded.mute && loaded.solo && loaded.audible === false && loaded.reason === '');
  check('an untouched loaded stem is neither muted nor soloed', (({mute, solo, available}) => available && !mute && !solo)(monitorState({loaded: ['bass'], audible: () => true}, 'bass')));

  const song = monitorState({loaded: ['beat', 'lead'], settings: {beat: {solo: true}}, audible: id => id === 'beat', source: 'song'}, 'lead');
  check('on the live song Mute and Solo are available and name their source', song.available && song.source === 'song' && !song.audible && !song.solo);
  check('a Track the live song cannot play says so and points to the stems', /monitor the stems/.test(monitorState({loaded: ['beat'], source: 'song'}, 'lead').reason));
  const mix = {kick: {solo: true}, hat: {solo: true}, lead: {}, pad: {mute: true, solo: true}};
  check('several soloed Tracks play together and Mute wins over Solo', audibleOf(mix, 'kick') && audibleOf(mix, 'hat') && !audibleOf(mix, 'lead') && !audibleOf(mix, 'pad'));
  check('without a Solo every unmuted Track is heard', audibleOf({lead: {}}, 'lead') && audibleOf({}, 'x') && !audibleOf({x: {mute: true}}, 'x'));
  check('the monitor gain is the volume trim of an audible Track, else silence', near(monitorGain({a: {volume: -6}}, 'a'), 10 ** (-6 / 20)) && monitorGain(mix, 'lead') === 0 && monitorGain({}, 'a') === 1);
  check('the volume trim is bounded', volumeOf({volume: 40}) === VOLUME.max && volumeOf({volume: -99}) === VOLUME.min && volumeOf({}) === 0 && volumeOf(null) === 0);
  check('a mix differs from the song only when something is muted, soloed or trimmed', !mixChanged({}) && !mixChanged({a: {mute: false, volume: 0}}) && mixChanged({a: {volume: -3}}) && mixChanged({a: {solo: true}}));
  const iso = isolate({kick: {volume: -3}, lead: {solo: true}, pad: {mute: true}}, ['kick', 'hat']);
  check('isolating Tracks solos only them, unmutes them and keeps their volume', iso.kick.solo && iso.kick.volume === -3 && iso.hat.solo && !iso.lead.solo && iso.pad.mute && !iso.pad.solo);

  const audio = {microphone: {value: 'takes'}, keyboard: {value: 'instrument:lead-synth'}, beats: {value: ''}};
  const pitched = {microphone: {value: ''}, keyboard: {value: 'track:lead'}, beats: {value: ''}};
  const neither = {microphone: {value: ''}, keyboard: {value: 'instrument:lead-synth'}, beats: {value: ''}};
  check('an Audio Track arms Voice', armState(audio, 'takes', null).tool === 'microphone' && /Voice/.test(armState(audio, 'takes', null).reason));
  check('a pitched Track arms LYNXtone', armState(pitched, 'lead', null).tool === 'keyboard' && /LYNXtone/.test(armState(pitched, 'lead', null).reason));
  check('a Track no tool records onto cannot be armed and says why', armState(neither, 'choir', null).tool === null && /only/.test(armState(neither, 'choir', null).reason));
  check('a new Track offered to LYNXtone is not this Track', armState(neither, 'lead', null).tool === null);
  check('the open tool on this Track arms it', armState(pitched, 'lead', {tool: 'keyboard', track: 'lead'}).armed);
  check('the open tool on another Track does not', !armState(pitched, 'lead', {tool: 'keyboard', track: 'bass'}).armed && !armState(pitched, 'lead', {tool: 'microphone', track: 'lead'}).armed);
} finally {
  const passed = results.filter(item => item.ok).length;
  console.log(JSON.stringify({passed, failed: results.length - passed, results}, null, 1));
}
