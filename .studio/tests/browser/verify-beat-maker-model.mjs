// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's rhythm model (#134), without a browser: exact step positions of straight, triplet and 3:4 Rings,
// holds as gates, rests, resizing, the loop schedule (adjacent windows, long runs without drift, the window bound),
// the Tempo Map (a tempo change inside the cycle, other meters), counting and the Pattern Event shape; and (issue 135)
// the rhythm as Patterns, Clips and Tracks, read back and revised; (issue 179) a Ring compared with each stroke; and (issue 180)
// the starting patterns of one Ring in each meter, with the reasons for those that do not fit. Run:
//   node .studio/tests/browser/verify-beat-maker-model.mjs
import {readFile} from 'node:fs/promises';
import {positionOf, timeMap} from '../../mia-ui/musical-time.js';
import * as model from '../../mia-ui/beat-maker-model.js';
import * as shaping from '../../mia-ui/beat-shape.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  const flat = {tempo: 120, meter: '4/4', beats: 32};
  const waltz = {tempo: 90, meter: '3/4', beats: 30};
  const compound = {tempo: 120, meter: '6/8', beats: 24};
  const stepped = {tempo: 120, meter: '4/4', beats: 32, time: {tempo: [{id: 'a', beat: 0, bpm: 120}, {id: 'b', beat: 2, bpm: 60}], meter: [{id: 'm', beat: 0, numerator: 4, denominator: 4}]}};
  const map = timeMap(flat);

  // ---- Straight, triplet and three against four.
  const straight = model.PRESETS.straight.make();
  const t1 = model.timingOf(straight, map, 0);
  check('one bar of 4/4 at 120 BPM is a 2 s cycle of 4 beats', t1.cycle.beats === 4 && near(t1.cycle.seconds, 2) && t1.cycle.signature === '4/4', JSON.stringify(t1.cycle));
  const eighths = t1.events.filter(e => e.ring === 1);
  check('eight straight steps fall on every half beat', same(eighths.map(e => e.onset), [0, .5, 1, 1.5, 2, 2.5, 3, 3.5]) && eighths.every((e, i) => near(e.seconds, i * .25)), JSON.stringify(eighths.map(e => e.seconds)));
  check('accents are louder than hits', t1.events.find(e => e.ring === 0 && e.step === 0).velocity === model.VELOCITY.accent && t1.events.find(e => e.ring === 0 && e.step === 1).velocity === model.VELOCITY.hit);

  const triplet = model.PRESETS.triplet.make();
  const t2 = model.timingOf(triplet, map, 0), trip = t2.events.filter(e => e.ring === 1);
  check('the shuffled triplet strikes steps 0 and 2 of every beat', same(trip.map(e => e.step), [0, 2, 3, 5, 6, 8, 9, 11]), JSON.stringify(trip.map(e => e.step)));
  check('triplet steps sit at exact thirds of a beat', trip.every(e => near(e.onset, e.step / 3)) && near(trip[1].seconds, 2 / 3 * .5));
  check('a held stroke lasts its step and the hold (two thirds of a beat)', near(trip[0].gate, 2 / 3) && near(trip[0].gateSeconds, 1 / 3) && near(trip[1].gate, 1 / 3), `${trip[0].gate} ${trip[1].gate}`);

  const poly = model.PRESETS.polyrhythm.make();
  const t3 = model.timingOf(poly, map, 0);
  const threes = t3.events.filter(e => e.ring === 1).map(e => e.onset), fours = t3.events.filter(e => e.ring === 0).map(e => e.onset);
  check('three across a bar of four: onsets 0, 4/3, 8/3', near(threes[0], 0) && near(threes[1], 4 / 3) && near(threes[2], 8 / 3), JSON.stringify(threes));
  check('the two Rings meet only on the downbeat', threes.filter(a => fours.some(b => near(a, b))).length === 1);

  // ---- Rests and holds.
  const quiet = model.ring({id: 'q', steps: 4, hits: [0, 2]});
  const qe = model.ringEvents(quiet, 4);
  check('rests make no Event and a stroke without a hold lasts one step', qe.length === 2 && qe.every(e => near(e.gate, 1)), JSON.stringify(qe));
  check('Hold on the first step is refused', model.strike(quiet, 0, 'hold').refused);
  check('Hold after a rest is refused', Boolean(model.strike(model.ring({id: 'r', steps: 4, hits: [0]}), 2, 'hold').refused));
  const held = model.strike(quiet, 1, 'hold').ring;
  check('Hold extends the stroke before it', held.cells[1] === 'hold' && near(model.ringEvents(held, 4)[0].gate, 2));
  const unstruck = model.strike(held, 0, 'hit').ring;
  check('applying a step’s own stroke rests it, and its hold goes with it', unstruck.cells[0] === 'rest' && unstruck.cells[1] === 'rest', JSON.stringify(unstruck.cells));
  check('a chain of holds is one long gate', near(model.ringEvents(model.ring({id: 'h', steps: 8, hits: [0], holds: [1, 2, 3]}), 4)[0].gate, 2));

  // ---- Resizing keeps strokes that stay on a step.
  const four = model.ring({id: 'f', steps: 4, hits: [0, 1, 2, 3]});
  check('4 → 8 keeps every stroke on the even steps', same(model.resize(four, 8).cells, ['hit', 'rest', 'hit', 'rest', 'hit', 'rest', 'hit', 'rest']));
  check('4 → 3 keeps only the downbeat', same(model.resize(four, 3).cells, ['hit', 'rest', 'rest']));
  check('a hold whose stroke disappears becomes a rest', same(model.resize(model.ring({id: 'x', steps: 4, hits: [1], holds: [2]}), 2).cells, ['rest', 'rest']));
  check('steps are bounded', model.resize(four, 99).steps === model.BEAT_LIMITS.maxSteps && model.resize(four, 0).steps === model.BEAT_LIMITS.minSteps);

  // ---- The loop schedule.
  const all = model.scheduleWindow(t1, 10, 10, 14);
  check('two passes of the cycle schedule every stroke twice', all.length === 2 * t1.events.length && all.filter(e => e.pass === 1).length === t1.events.length);
  const pieces = [];
  for (let from = 10; from < 14; from += 0.12) pieces.push(...model.scheduleWindow(t1, 10, from, Math.min(14, from + 0.12)));
  check('adjacent windows schedule each stroke exactly once', pieces.length === all.length && same(pieces.map(e => e.at), all.map(e => e.at)), `${pieces.length} vs ${all.length}`);
  const late = model.scheduleWindow(t1, 10, 10 + 1000 * 2, 10 + 1000 * 2 + 0.3);
  check('pass 1000 starts exactly 1000 cycles after the origin (no drift)', late[0].pass === 1000 && late[0].at === 10 + 1000 * 2 + 0, JSON.stringify(late[0]));
  check('a stalled page never schedules more than the window bound', model.scheduleWindow(t1, 0, 0, 1e6).length === model.BEAT_LIMITS.window);
  check('an empty rhythm schedules nothing', model.scheduleWindow(model.timingOf(model.rhythm({rings: [model.ring({id: 'e', steps: 4})]}), map, 0), 0, 0, 10).length === 0);
  const ph = model.phaseAt(t1, 10, 10 + 2 * 7 + 0.5, map);
  check('the phase names the pass and the fraction of the cycle', ph.pass === 7 && near(ph.fraction, .25) && near(ph.seconds, .5), JSON.stringify(ph));

  // ---- Tempo Map and meter.
  const ts = model.timingOf(straight, timeMap(stepped), 0);
  check('a tempo change inside the cycle moves the steps after it', near(ts.cycle.seconds, 1 + 2) && near(ts.events.find(e => e.ring === 1 && e.step === 4).seconds, 1) && near(ts.events.find(e => e.ring === 1 && e.step === 6).seconds, 2), JSON.stringify(ts.events.filter(e => e.ring === 1).map(e => e.seconds)));
  check('a held gate across the change is measured in seconds there', near(model.timingOf(model.rhythm({rings: [model.ring({id: 'g', steps: 4, hits: [1], holds: [2]})]}), timeMap(stepped), 0).events[0].gateSeconds, .5 + 1));
  check('the phase turns evenly in beats where the tempo changes', near(model.phaseAt(ts, 0, 2, timeMap(stepped)).fraction, .75));
  const w = model.cycleOf(timeMap(waltz), 0, 2);
  check('two bars of 3/4 at 90 BPM: 6 beats, 4 s, 6 counts', w.beats === 6 && near(w.seconds, 4) && w.counts === 6 && w.countsPerBar === 3);
  const c68 = model.cycleOf(timeMap(compound), 0, 1);
  check('a bar of 6/8 has 3 beats and six counted eighths', c68.beats === 3 && c68.counts === 6, JSON.stringify(c68));
  const from = model.cycleOf(map, 6, 1);
  check('a loop from the middle of the arrangement starts at the insertion point', from.start === 6 && from.label === '2.3' && near(from.seconds, 2), JSON.stringify(from));

  // ---- Counting.
  const bar = model.cycleOf(map, 0, 1), two = model.cycleOf(map, 0, 2);
  const labels = (steps, c = bar) => Array.from({length: steps}, (_, i) => model.countOf(steps, c, i).label);
  check('eighths count 1 & 2 & 3 & 4 &', same(labels(8), ['1', '&', '2', '&', '3', '&', '4', '&']));
  check('triplets count 1 trip let', same(labels(12).slice(0, 6), ['1', 'trip', 'let', '2', 'trip', 'let']));
  check('sixteenths count 1 e & a', same(labels(16).slice(0, 4), ['1', 'e', '&', 'a']));
  check('quarters count the beats and halves the beats they fall on', same(labels(4), ['1', '2', '3', '4']) && same(labels(2), ['1', '3']));
  check('three across four counts its own steps', same(labels(3), ['1', '2', '3']) && !model.countOf(3, bar, 1).onCount);
  check('two bars count bar:beat', same(labels(8, two).slice(3, 6), ['1:4', '2:1', '2:2']));
  check('the outer scale marks every count and the bar lines', model.countMarks(two).length === 8 && model.countMarks(two).filter(m => m.bar).length === 2);
  check('6/8 eighths count 1 to 6', same(labels(6, c68), ['1', '2', '3', '4', '5', '6']));

  // ---- Pattern material.
  const pattern = model.patternOf(poly, 4);
  check('the rhythm is Pattern Events in onset order with trigger keys', pattern.extent === 4 && pattern.events.every((e, i, a) => !i || a[i - 1].onset <= e.onset) && pattern.events.every(e => Object.keys(e).join() === 'onset,gate,key,velocity') && new Set(pattern.events.map(e => e.key)).size === 2, JSON.stringify(pattern));
  const muted = {...poly, rings: [poly.rings[0], {...poly.rings[1], muted: true}]};
  check('a muted Ring is left out', model.patternOf(muted, 4).events.length === 4);
  check('at most four Rings', model.rhythm({rings: Array.from({length: 6}, (_, i) => model.ring({id: `r${i}`, steps: 2}))}).rings.length === 4);

  // ---- The arrangement (issue 135).
  const line = model.ringLine(triplet.rings[1], {index: 1, bars: 2, sound: 'graph-paper-snap'});
  check('a Ring is written into its Pattern description and read back', line === 'Beat Maker rhythm · ring 2 · 2 bars · 12 steps · x-xx-xx-xx-x · key 42 · sound graph-paper-snap'
    && same(model.readRingLine(line), {index: 1, bars: 2, steps: 12, cells: triplet.rings[1].cells, key: 42, sound: 'graph-paper-snap', shape: null}), line);
  const shape = {length: 150, pitch: -3, attack: 0, fade: 40}, shapedLine = model.ringLine(triplet.rings[1], {index: 1, bars: 2, sound: 'graph-paper-snap', shape});
  check('a shaped Part’s line carries its shape and reads back', shapedLine === `${line} · shape l150p-3a0f40` && same(model.readRingLine(shapedLine).shape, shape) && model.readRingLine(`${line} · shape l900p0a0f0`).shape === null, shapedLine);
  const kitted = shapes => model.allocateKit(shapes.map((s, index) => ({index, key: [36, 38][index], sound: shaping.shapedSound('graph-low-punch', s)})));
  check('one sound in two shapes takes two kit keys, and a kit name reads back as sound and shape', kitted([null, shape]).kit.size === 2
    && same(shaping.readShapedSound(kitted([null, shape]).kit.get(38)), {sound: 'graph-low-punch', shape}) && same(shaping.readShapedSound('graph-low-punch'), {sound: 'graph-low-punch', shape: null}));
  check('the Length slider doubles per octave of travel and its middle is the original', shaping.withControl(null, 'length', 12).length === 200 && shaping.withControl(null, 'length', -24).length === 25
    && shaping.withControl({length: 200, pitch: 0, attack: 0, fade: 0}, 'length', 0) === null && shaping.sliderOf('length', 150) === 7);
  check('another description is not a Beat Maker Ring', model.readRingLine('Melody from a take') === null && model.readRingLine('Beat Maker rhythm · ring 1 · 1 bar · 4 steps · xx · key 36') === null);
  check('a read hold with nothing to hold is a rest', same(model.readRingLine('Beat Maker rhythm · ring 1 · 1 bar · 4 steps · -x-. · key 36').cells, ['rest', 'hit', 'hold', 'rest']));
  const triggers = model.ringTriggers(triplet.rings[1], 4);
  check('trigger Events in beats rounded to a millionth: held gates meet the next stroke exactly', triggers.every(e => e.kind === 'trigger')
    && same(triggers.slice(0, 2), [{kind: 'trigger', beat: 0, duration: 0.666667, key: 42, velocity: 92}, {kind: 'trigger', beat: 0.666667, duration: 0.333333, key: 42, velocity: 92}])
    && triggers.at(-1).beat + triggers.at(-1).duration === 4, JSON.stringify(triggers));
  const plan = model.arrangePlan({value: straight, beats: 4, anchor: 4, arrangement: 8, repeats: 1, targets: [{instrument: 'kit'}, {track: 'hats'}], sounds: i => ['graph-low-punch', ''][i]});
  check('Add: a new Track (authored as percussion) for a sound, the chosen Track for the other, one Pattern and Clip per Ring',
    same(plan.steps.map(s => s.action), ['instrument_track_create', 'track_context_set', 'pattern_create', 'clip_place', 'pattern_create', 'clip_place'])
    && same(plan.steps[1].args, {track_id: {$ref: [0, 'id']}, roles: ['percussion'], pitchedness: 'unpitched'}) && plan.steps[5].args.track === 'hats' && plan.steps[3].args.start === 4
    && plan.steps[2].args.description.endsWith('sound graph-low-punch') && plan.steps[2].args.events.every(e => e.kind === 'trigger'), JSON.stringify(plan.steps.map(s => s.action)));
  let refused = '';
  try { model.arrangePlan({value: straight, beats: 4, anchor: 4, arrangement: 8, repeats: 2, targets: [{track: 'a'}, {track: 'b'}]}); } catch (error) { refused = error.message; }
  check('a loop past the end is refused with the remedy', refused.includes('would end at beat 12') && refused.includes('Extend'), refused);
  const extended = model.arrangePlan({value: straight, beats: 4, anchor: 4, arrangement: 8, repeats: 2, extend: true, targets: [{track: 'a'}, {track: 'b'}]});
  check('Extend appends one Section exactly as long as needed and places the loop twice', same(extended.steps[0], {action: 'section_append', args: {name: 'Beat', duration: 4}})
    && same(extended.steps.filter(s => s.action === 'clip_place').map(s => s.args.start), [4, 8, 4, 8]));
  const parent = model.placementReach({beats: 4, anchor: 0, arrangement: 4, repeats: 8});
  check('eight one-bar placements in a one-bar song reach bar 9: the song grows by 28 beats (issue 172)', parent.end === 32 && parent.extendBy === 28 && parent.start === 0, JSON.stringify(parent));
  const parentPlan = model.arrangePlan({value: straight, beats: 4, anchor: 0, arrangement: 4, repeats: 8, extend: true, targets: [{track: 'a'}, {track: 'b'}]});
  check('the extension is the first step of the same plan, exactly 28 beats, with 8 Clips per Ring', same(parentPlan.steps[0], {action: 'section_append', args: {name: 'Beat', duration: 28}})
    && parentPlan.extendBy === 28 && parentPlan.steps.filter(s => s.action === 'section_append').length === 1 && parentPlan.steps.filter(s => s.action === 'clip_place').length === 16);
  const fits = model.arrangePlan({value: straight, beats: 4, anchor: 4, arrangement: 32, repeats: 2, extend: true, targets: [{track: 'a'}, {track: 'b'}]});
  check('a shorter placement inside the song appends nothing, even when extending is allowed', fits.extendBy === 0 && !fits.steps.some(s => s.action === 'section_append')
    && model.placementReach({beats: 4, anchor: 28, arrangement: 32, repeats: 1}).extendBy === 0, JSON.stringify(fits.steps.map(s => s.action)));
  const library = [{id: 'tick', graph: false, kind: {id: 'click'}}, {id: 'g-snap', graph: true, kind: {id: 'snap'}}, {id: 'g-punch', graph: true, kind: {id: 'kick'}}, {id: 'g-hat', graph: true, kind: {id: 'hat'}}];
  check('a Ring without a percussion sound is offered one of its trigger key’s kind, else a free one, never an audition-only sound',
    model.suggestSound(36, library)?.id === 'g-punch' && model.suggestSound(42, library)?.id === 'g-hat' && model.suggestSound(38, library)?.id === 'g-snap'
    && model.suggestSound(36, library, new Set(['g-punch']))?.id === 'g-snap' && model.suggestSound(36, [library[0]]) === null && model.suggestSound(36, null) === null);
  check('a silent or muted rhythm and too many repeats are refused', [() => model.arrangePlan({value: model.rhythm({rings: [model.ring({id: 'q', steps: 4})]}), beats: 4, anchor: 0, arrangement: 8, targets: []}),
    () => model.arrangePlan({value: straight, beats: 4, anchor: 0, arrangement: 99, repeats: 9, targets: [{track: 'a'}, {track: 'b'}]})].every(f => { try { f(); return false; } catch { return true; } }));
  const project = {beats: 8, patterns: [
    {id: 'pa', revision: 1, duration: 4, description: model.ringLine(straight.rings[0], {index: 0, bars: 1, sound: 'graph-low-punch'}), events: model.ringTriggers(straight.rings[0], 4).map((e, i) => ({id: `a${i}`, ...e}))},
    {id: 'pb', revision: 1, duration: 4, description: model.ringLine(straight.rings[1], {index: 1, bars: 1}), events: model.ringTriggers(straight.rings[1], 4).map((e, i) => ({id: `b${i}`, ...e}))},
    {id: 'pm', revision: 1, duration: 4, description: 'A melody', events: []}],
    clips: [{id: 'c1', pattern: 'pa', pattern_revision: 1, track: 't1', start: 0, duration: 4}, {id: 'c2', pattern: 'pb', pattern_revision: 1, track: 't2', start: 0, duration: 4},
      {id: 'c3', pattern: 'pa', pattern_revision: 1, track: 't1', start: 4, duration: 4}, {id: 'c4', pattern: 'pm', pattern_revision: 1, track: 't3', start: 0, duration: 4}]};
  const placed = model.placedRhythm(project, 'c2');
  check('a placed rhythm gathers the Beat Maker Clips starting together, in Ring order, with their other placements', placed.start === 0 && same(placed.rings.map(r => r.clip), ['c1', 'c2'])
    && same(placed.rings[0].others, ['c3']) && model.placedRhythm(project, 'c4') === null, JSON.stringify(placed.rings.map(r => r.clip)));
  const reopened = model.rhythmOfPlaced(placed);
  check('it opens as the same Rings', same(reopened.value.rings.map(r => r.cells), straight.rings.map(r => r.cells)) && reopened.value.bars === 1);
  const edited = {...reopened.value, rings: [reopened.value.rings[0], model.strike(reopened.value.rings[1], 3, 'hit').ring]};
  const revise = model.revisePlan({value: edited, beats: 4, anchor: 0, origins: reopened.origins, sources: reopened.origins.map(o => o.source), sounds: i => ['graph-low-punch', ''][i]});
  check('Update derives only the changed Ring and moves only this Clip', same(revise.steps.map(s => s.action), ['pattern_derive', 'clip_update']) && same(revise.kept, [0])
    && revise.steps[1].args.clip_id === 'c2' && same(revise.steps[1].args.pattern_revision, {$ref: [0, 'revision']}), JSON.stringify(revise.steps));
  check('surviving Events keep their identities', revise.steps[0].args.events.length === 7 && revise.steps[0].args.events.filter(e => e.id).length === 7);
  const everywhere = model.revisePlan({value: {...edited, rings: [model.strike(edited.rings[0], 1, 'hit').ring, edited.rings[1]]}, beats: 4, anchor: 0, origins: reopened.origins, sources: reopened.origins.map(o => o.source), everywhere: true, sounds: i => ['graph-low-punch', ''][i]});
  check('with every placement chosen, the other Clips move too', everywhere.steps.some(s => s.action === 'clip_update_many' && same(s.args.clip_ids, ['c1', 'c3'])));
  check('nothing changed is refused', (() => { try { model.revisePlan({value: reopened.value, beats: 4, anchor: 0, origins: reopened.origins, sources: reopened.origins.map(o => o.source), sounds: i => ['graph-low-punch', ''][i]}); return false; } catch (error) { return error.message.includes('no Part changed'); } })());
  const tracks = {instruments: [{id: 'n', sample_pitch: {mode: 'native'}}, {id: 'c', sample_pitch: {mode: 'chromatic', root_key: 60}}, {id: 's'}],
    tracks: [{id: 'a', instrument: 'n'}, {id: 'b', instrument: 'c'}, {id: 'd', instrument: 's'}, {id: 'e', instrument: 's'}], track_context: [{track: 'e', pitchedness: 'unpitched'}, {track: 'b', pitchedness: 'unpitched'}]};
  check('percussion Tracks: native samplers and unpitched Tracks, never a chromatic sampler', same(model.percussionTracks(tracks).map(t => t.id), ['a', 'e']));
  const sound = {resource: 'graph-low-punch', owner: null};
  const assets = [{id: 'g1', origin_kind: 'graph-sound', source: 'graph-low-punch', sound_owner: null, sample_pitch: {mode: 'native'}}, {id: 'g2', origin_kind: 'graph-sound', source: 'graph-low-punch', sound_owner: null, sample_pitch: {mode: 'chromatic'}}];
  check('a native sampler of the same Sound Object is reused', model.soundInstrument({instruments: [{id: 'i2', engine: 'sfizz', sample_pitch: {mode: 'chromatic'}, assets: ['g2']}, {id: 'i1', engine: 'sfizz', sample_pitch: {mode: 'native'}, assets: ['g1']}]}, assets, sound)?.id === 'i1'
    && model.soundInstrument({instruments: []}, assets, sound) === null);

  // ---- One Ring to start, colours, duplicate and solo (issue 178).
  const opening = model.freshRhythm(4);
  check('a new rhythm is one Ring of four steps on the kick key, accented on the downbeat and struck on every beat', opening.rings.length === 1 && opening.bars === 1
    && same(opening.rings[0].cells, ['accent', 'hit', 'hit', 'hit']) && opening.rings[0].key === 36 && model.timingOf(opening, map, 0).events.length === 4, JSON.stringify(opening));
  check('in another meter it strikes each counted beat', model.freshRhythm(3).rings[0].steps === 3 && model.freshRhythm(99).rings[0].steps === model.BEAT_LIMITS.maxSteps);
  check('every Ring gets its own colour, in palette order', same(model.PRESETS.straight.make().rings.map(r => r.colour), ['cyan', 'orange'])
    && same(model.rhythm({rings: [0, 1, 2, 3].map(i => model.ring({id: `c${i}`, steps: 4}))}).rings.map(r => r.colour), model.RING_COLOURS));
  check('a Ring keeps a colour it already has; the next free one skips it', same(model.rhythm({rings: [model.ring({id: 'a', steps: 4, colour: 'orange'}), model.ring({id: 'b', steps: 4})]}).rings.map(r => r.colour), ['orange', 'cyan'])
    && model.freeColour([{colour: 'cyan'}, {colour: 'purple'}]) === 'orange');
  const pair = model.PRESETS.straight.make();
  const copied = model.duplicateRing(pair, 0);
  check('Duplicate appends a copy outermost with a new id and colour and the same steps; every other Part keeps its number', copied.index === 2 && copied.value.rings.length === 3 && copied.value.rings[2].id === 'r3'
    && same(copied.value.rings[2].cells, pair.rings[0].cells) && copied.value.rings[2].colour === 'purple' && same(copied.value.rings.slice(0, 2).map(r => [r.id, r.colour]), pair.rings.map(r => [r.id, r.colour])) && pair.rings.length === 2, JSON.stringify(copied.value.rings.map(r => [r.id, r.colour])));
  check('Part 1 is innermost and the last Part takes the full radius, the rings a gap apart', same([0, 1, 2].map(i => model.ringRadius(i, 3, {outer: 132, gap: 30})), [72, 102, 132]) && model.ringRadius(0, 1, {outer: 132, gap: 30}) === 132);
  check('the next free id skips ids still in use', model.freeRingId([{id: 'r1'}, {id: 'r3'}]) === 'r2');
  check('Duplicate is refused at four Rings', model.duplicateRing(model.duplicateRing(copied.value, 0).value, 0) === null);
  const soloed = {...pair, rings: [pair.rings[0], {...pair.rings[1], soloed: true}]};
  check('with a Ring soloed only soloed Rings are heard', same(model.heardRings(soloed), [false, true]) && model.timingOf(soloed, map, 0).events.every(e => e.ring === 1));
  check('a soloed Ring that is muted stays silent and solos nothing', same(model.heardRings({...pair, rings: [pair.rings[0], {...pair.rings[1], soloed: true, muted: true}]}), [true, false]));
  check('solo is for listening: the Pattern material still has every unmuted Ring', model.patternOf(soloed, 4).events.length === model.patternOf(pair, 4).events.length);

  // ---- Comparing sounds and strokes (issue 179).
  const dense = model.freshRhythm().rings[0], sparse = model.ring({id: 'r1', steps: 8, hits: [0, 3], accents: [6]});
  check('compared as Hit or Accent, every struck step takes that loudness and rests stay', same(model.previewRing(sparse, 'hit').cells, ['hit', 'rest', 'rest', 'hit', 'rest', 'rest', 'hit', 'rest'])
    && same(model.previewRing(dense, 'accent').cells, ['accent', 'accent', 'accent', 'accent']));
  check('compared as Hold, each stroke lasts until the next is due', same(model.previewRing(sparse, 'hold').cells, ['hit', 'hold', 'hold', 'hit', 'hold', 'hold', 'accent', 'hold']), JSON.stringify(model.previewRing(sparse, 'hold').cells));
  check('on a Ring struck on every step, every second stroke holds the one before', same(model.previewRing(dense, 'hold').cells, ['accent', 'hold', 'hit', 'hold']));
  check('compared as Rest, the Ring is silent', model.previewRing(sparse, 'rest').cells.every(c => c === 'rest') && !model.timingOf({bars: 1, rings: [model.previewRing(sparse, 'rest')]}, map, 0).events.length);
  check('a preview leaves the Ring itself unchanged', same(sparse.cells, ['hit', 'rest', 'rest', 'hit', 'rest', 'rest', 'accent', 'rest']));
  const heldPreview = model.timingOf({bars: 1, rings: [model.previewRing(sparse, 'hold')]}, map, 0).events;
  check('held strokes gate to the next stroke', same(heldPreview.map(e => e.gate), [1.5, 1.5, 1]), JSON.stringify(heldPreview.map(e => e.gate)));
  const demoHold = model.strokeDemo('hold', 0.25);
  check('a stroke heard alone: Hit and Accent one step, Hold a stroke then a held one, Rest nothing', same(model.strokeDemo('hit', 0.25), {strokes: [{at: 0, gate: 0.25, velocity: 92}], seconds: 0.25})
    && model.strokeDemo('accent', 0.25).strokes[0].velocity === 124 && same(demoHold.strokes.map(x => [x.at, x.gate]), [[0, 0.25], [0.5, 0.5]]) && demoHold.seconds === 1
    && same(model.strokeDemo('rest', 0.25), {strokes: [], seconds: 0.25}));
  check('Hold with a sound shorter than a step is said to sound like Hit', model.strokeFit('hold', {name: 'Click', seconds: 0.03, step: 0.25}).state === 'same'
    && /sounds like Hit/.test(model.strokeFit('hold', {name: 'Click', seconds: 0.03, step: 0.25}).note) && model.strokeFit('hold', {name: 'Pad', seconds: 1, step: 0.25}).state === 'ok'
    && model.strokeFit('hold', {name: 'Unknown', seconds: null, step: 0.25}).state === 'ok' && model.strokeFit('rest', {name: 'x', step: 0.25}).state === 'silent'
    && model.strokeFit('accent', {name: 'x', seconds: 0.01, step: 0.25}).state === 'ok');


  // ---- Ring patterns (issue 180) ---------------------------------------------------------------------------------
  const cycleIn = (numerator, denominator, bars = 1) => ({bars, countsPerBar: numerator, meter: {numerator, denominator}});
  const codes = r => r.cells.map(c => ({hit: 'x', accent: 'X', hold: '-', rest: '.'})[c]).join('');
  const base = {...model.ring({id: 'r3', steps: 4, hits: [0, 1, 2, 3], key: 38}), colour: 'purple', muted: false, soloed: true, sound: 'click'};
  const in44 = Object.fromEntries(model.ringPatterns(base, cycleIn(4, 4)).map(p => [p.id, p]));
  check('the eight patterns are offered in order', same(Object.keys(in44), ['straight', 'offbeat', 'triplet', 'syncopated', 'four', 'shuffle', 'euclidean', 'empty']));
  check('in 4/4 every pattern fits one bar', Object.values(in44).every(p => p.ring && !p.refused), JSON.stringify(Object.values(in44).map(p => p.refused)));
  check('4/4 shapes: straight eighths, offbeats, triplets, 3+3+2, four, shuffle, E(5,16)', same(Object.fromEntries(Object.entries(in44).map(([id, p]) => [id, codes(p.ring)])),
    {straight: 'Xxxxxxxx', offbeat: '.x.x.x.x', triplet: 'Xxxxxxxxxxxx', syncopated: 'X..x..x.', four: 'Xxxx', shuffle: 'X-xx-xx-xx-x', euclidean: 'X...x..x..x..x..', empty: '....'}),
    JSON.stringify(Object.fromEntries(Object.entries(in44).map(([id, p]) => [id, codes(p.ring)]))));
  check('a pattern keeps the Ring’s identity, sound, key, colour, mute and solo', ['straight', 'euclidean', 'empty'].every(id => {
    const r = in44[id].ring;
    return r.id === 'r3' && r.key === 38 && r.colour === 'purple' && r.soloed === true && r.muted === false && r.sound === 'click';
  }));
  check('choosing a pattern leaves the Ring itself unchanged', base.steps === 4 && codes(base) === 'xxxx');
  const in34 = Object.fromEntries(model.ringPatterns(base, cycleIn(3, 4)).map(p => [p.id, p]));
  check('Four-on-the-floor in 3/4 says why it is unavailable', !in34.four.ring && /even number of counts/.test(in34.four.refused) && /3\/4 has 3/.test(in34.four.refused), in34.four.refused);
  check('3/4 still offers straight, triplet and a 3+3 syncopation', codes(in34.straight.ring) === 'Xxxxxx' && in34.triplet.ring.steps === 9 && codes(in34.syncopated.ring) === 'X..x..');
  const in68 = Object.fromEntries(model.ringPatterns(base, cycleIn(6, 8)).map(p => [p.id, p]));
  check('a compound meter refuses Four-on-the-floor and Shuffle with a suggestion', /counted in threes/.test(in68.four.refused) && /already moves in threes/.test(in68.shuffle.refused) && in68.straight.ring.steps === 12);
  const in24 = Object.fromEntries(model.ringPatterns(base, cycleIn(2, 4)).map(p => [p.id, p]));
  check('2/4 is too short to syncopate', /too short/.test(in24.syncopated.refused) && codes(in24.four.ring) === 'Xx');
  const twoBars = Object.fromEntries(model.ringPatterns(base, cycleIn(4, 4, 2)).map(p => [p.id, p]));
  check('over two bars each bar repeats, its downbeat accented', codes(twoBars.straight.ring) === 'XxxxxxxxXxxxxxxx' && codes(twoBars.four.ring) === 'XxxxXxxx' && twoBars.shuffle.ring.steps === 24);
  check('Euclidean falls back to halves when quarters do not fit', twoBars.euclidean.ring.steps === 16 && twoBars.euclidean.ring.cells.filter(c => c !== 'rest').length === 6);
  const fourBars = Object.fromEntries(model.ringPatterns(base, cycleIn(4, 4, 4)).map(p => [p.id, p]));
  check('more than 24 steps is refused with the count and a remedy', /needs 32 steps for 4 bars of 4\/4; a Part holds at most 24: choose fewer bars/.test(fourBars.straight.refused)
    && fourBars.four.ring.steps === 16 && fourBars.empty.ring.steps === 4, fourBars.straight.refused);
  const shuffleEvents = model.timingOf({bars: 1, rings: [in44.shuffle.ring]}, map, 0).events;
  check('Shuffle plays long–short: a held two thirds, then one third', near(shuffleEvents[0].gate, 2 / 3) && near(shuffleEvents[1].onset, 2 / 3) && near(shuffleEvents[1].gate, 1 / 3));
  check('Empty is silent and offbeat has no accent', !model.timingOf({bars: 1, rings: [in44.empty.ring]}, map, 0).events.length
    && model.timingOf({bars: 1, rings: [in44.offbeat.ring]}, map, 0).events.every(e => !e.accent && near(e.onset % 1, .5)));
  check('an unknown pattern is refused', Boolean(model.ringPattern('waltz', base, cycleIn(4, 4)).refused));

  // ---- One step (issue 191): inspected, set, lengthened, drawn and undone without touching its neighbours.
  const eight = model.ring({id: 'r1', steps: 8, hits: [0, 3, 6], accents: [3], holds: [1]});
  const c44 = model.cycleOf(map, 0, 1), facts = model.stepFacts(eight, 3, c44);
  check('a step says where it falls: bar, beat and spoken count (issue 192)', positionOf(model.stepGrid(8, c44), 3).bar === 1 && positionOf(model.stepGrid(8, c44), 3).beat === 2 && positionOf(model.stepGrid(8, c44), 3).spoken === '& of 2' && near(facts.step, .5), JSON.stringify(facts));
  check('an accented step is a hit with emphasis at velocity 124', facts.base === 'hit' && facts.accent && facts.velocity === model.VELOCITY.accent);
  const heldFacts = model.stepFacts(eight, 1, c44);
  check('a held step names its stroke, its velocity and the stroke length', heldFacts.base === 'hold' && heldFacts.stroke === 0 && heldFacts.length === 2 && heldFacts.room === 3 && near(heldFacts.gate, 1) && heldFacts.velocity === model.VELOCITY.hit);
  const restFacts = model.stepFacts(eight, 5, c44);
  check('a rest is silent and has no stroke', restFacts.stroke === -1 && restFacts.velocity === 0 && restFacts.length === 0);
  check('the second bar of a two-bar loop is named', positionOf(model.stepGrid(8, model.cycleOf(map, 0, 2)), 5).bar === 2);
  check('setting a step to what it has changes nothing (the same object)', model.setCell(eight, 0, 'hit').ring === eight);
  const rested = model.setCell(eight, 3, 'rest').ring;
  check('setting one step changes that step only', same(model.cellChanges(eight, rested), [[3, 'accent', 'rest']]));
  check('Hold after a rest is refused when set', Boolean(model.setCell(eight, 5, 'hold').refused) && Boolean(model.setCell(eight, 0, 'hold').refused));
  const longer = model.setLength(eight, 0, 3).ring;
  check('a stroke lengthens up to the next stroke and no further', codes(longer) === codes(eight).slice(0, 2) + '-' + codes(eight).slice(3) && Boolean(model.setLength(eight, 0, 4).refused));
  check('shortening turns its holds into rests and leaves other strokes', same(model.cellChanges(eight, model.setLength(eight, 0, 1).ring), [[1, 'hold', 'rest']]));
  check('only a struck step has a length', Boolean(model.setLength(eight, 5, 2).refused));
  check('a drag adds unless its first step already has the stroke', model.drawAction('rest', 'hit') === 'add' && model.drawAction('hit', 'hit') === 'erase' && model.drawAction('accent', 'hit') === 'add'
    && model.drawCell('erase', 'hit') === 'rest' && model.drawCell('add', 'accent') === 'accent');
  const changes = model.cellChanges(eight, rested), later = model.setCell(rested, 6, 'rest').ring;
  const undone = model.revertCells(later, changes);
  check('undo writes back only the steps its edit changed', undone.cells[3] === 'accent' && undone.cells[6] === 'rest' && same(model.revertCells(undone, changes, 2).cells, later.cells));
  check('a different step count has no cell changes', model.cellChanges(eight, model.resize(eight, 4)) === null);

  const parts = [1, 2, 3].map(n => model.ring({id: `p${n}`, steps: 4, hits: []}));
  const keys = model.inputKeys(LYNX_V4, parts), byId = id => keys.get(id);
  check('the Input gives each Part one finger on both hands: home plays Hit, the key above plays Accent', keys.size === 12
    && byId('Ri2').part === 0 && byId('Ri2').stroke === 'hit' && byId('Ri1').stroke === 'accent' && byId('Li2').part === 0
    && byId('Rm2').part === 1 && byId('Lr1').part === 2 && byId('Lr1').stroke === 'accent' && !keys.has('Rp2') && !keys.has('Ri3'), JSON.stringify([...keys]));
  check('a Part the rhythm does not have leaves its finger unused', model.inputKeys(LYNX_V4, parts.slice(0, 1)).size === 4);
  check('a hit lands on the nearest step and says whether that step is still ahead', same(model.heardStep(4, 0.26), {step: 1, wraps: false, ahead: false})
    && same(model.heardStep(4, 0.2), {step: 1, wraps: false, ahead: true}) && same(model.heardStep(4, 0.9), {step: 0, wraps: true, ahead: true})
    && same(model.heardStep(4, 0.25), {step: 1, wraps: false, ahead: false}));
  // Moving a stroke along its Part (owner request 2026-12-19): its holds go with it, a stroke there swaps places.
  const carried = model.ring({id: 'r1', steps: 8, accents: [0], hits: [4], holds: [1]});
  const cellCodes = r => r.cells.map(c => ({hit: 'x', accent: 'X', hold: '-', rest: '.'})[c]).join('');
  check('a moved stroke takes its holds to an empty step', cellCodes(model.moveStroke(carried, 0, 2).ring) === '..X-x...');
  check('a stroke moved onto another stroke swaps places with it', cellCodes(model.moveStroke(carried, 0, 4).ring) === 'x...X-..');
  check('a moved stroke keeps its length only up to the next stroke', cellCodes(model.moveStroke(carried, 0, 3).ring) === '...Xx...');
  check('only a struck step moves, and only to a step of its Part', Boolean(model.moveStroke(carried, 1, 3).refused) && Boolean(model.moveStroke(carried, 0, 8).refused)
    && model.moveStroke(carried, 4, 4).ring === carried);
  const empty = model.PRESETS.empty.make(3);
  check('the Empty start is one silent Part on the counted beats', empty.rings.length === 1 && empty.rings[0].steps === 3 && empty.rings[0].cells.every(c => c === 'rest') && model.soundingRings(empty).length === 0);
  // A whole beat on one Beat Track (owner request 2026-12-20): one Pattern and one Clip per pass, each Part on a key of the kit.
  const trio = model.rhythm({rings: [model.ring({id: 'r1', steps: 4, hits: [0, 2], key: 36}), model.ring({id: 'r2', steps: 4, hits: [1, 3], key: 38}),
    model.ring({id: 'r3', steps: 8, hits: [0, 1, 2, 3, 4, 5, 6, 7], key: 42})]});
  const kitSounds = ['kick-a', 'snare-a', 'hat-a'];
  const fresh = model.allocateKit(model.soundingRings(trio).map(({ring: r, index}) => ({index, key: r.key, sound: kitSounds[index]})));
  check('a new kit keeps each Part on its own key', same(fresh.keys, {0: 36, 1: 38, 2: 42}) && fresh.grown && fresh.kit.size === 3);
  const beatPlan = model.arrangePlan({value: trio, beats: 4, anchor: 0, arrangement: 8, repeats: 2, targets: [{kit: true}, {kit: true}, {kit: true}],
    beat: {instrument: 'kit-1', trackName: 'Beat', keys: fresh.keys}, sounds: i => kitSounds[i]});
  const actions = beatPlan.steps.map(step => step.action);
  check('a beat is one Track, one Pattern and one Clip per pass', same(actions, ['instrument_track_create', 'track_context_set', 'pattern_create', 'clip_place', 'clip_place'])
    && beatPlan.rings.length === 3 && new Set(beatPlan.rings.map(r => r.pattern)).size === 1, JSON.stringify(actions));
  const beatPattern = beatPlan.steps[2].args;
  check('the beat Pattern carries every Part as a line and every stroke on its key', model.readRingLines(beatPattern.description).length === 3
    && beatPattern.events.length === 12 && beatPattern.events.filter(e => e.key === 42).length === 8 && beatPattern.events.every((e, i, all) => !i || all[i - 1].beat <= e.beat),
    beatPattern.description);
  const kitProject = {beats: 8, instruments: [{id: 'kit-1', engine: 'sfizz', path: 'project:Assets/GraphKits/graph-kit-x/kit.sfz', assets: [], sample_pitch: {mode: 'native'}},
      {id: 'snare', engine: 'sfizz', path: 'project:Assets/GraphSamples/s/sound.sfz', assets: ['s'], sample_pitch: {mode: 'native'}}],
    tracks: [{id: 'beat', name: 'Beat', instrument: 'kit-1'}, {id: 'snares', name: 'Snares', instrument: 'snare'}],
    patterns: [{id: 'p', revision: 1, duration: 4, description: beatPattern.description, events: beatPattern.events.map((e, i) => ({...e, id: `e${i}`}))}],
    clips: [{id: 'k1', track: 'beat', pattern: 'p', pattern_revision: 1, start: 0, duration: 4}, {id: 'k2', track: 'beat', pattern: 'p', pattern_revision: 1, start: 4, duration: 4}]};
  check('Beat Tracks are kit Tracks, not single percussion Tracks', same(model.kitTracks(kitProject), [{id: 'beat', name: 'Beat'}])
    && same(model.percussionTracks(kitProject).map(t => t.id), ['snares']));
  const beatOpen = model.placedRhythm(kitProject, 'k2');
  check('a placed beat opens as all its Parts from its one Clip', beatOpen.rings.length === 3 && beatOpen.rings.every(r => r.kit && r.clip === 'k2')
    && same(beatOpen.rings[0].others, ['k1']) && same(beatOpen.kit, {track: 'beat', clip: 'k2'}));
  check('the Beat Track\'s kit is read from the lines of its Patterns', same([...model.trackKit(kitProject, 'beat')], [[36, 'kick-a'], [38, 'snare-a'], [42, 'hat-a']]));
  const beatOpened = model.rhythmOfPlaced(beatOpen);
  const swapped = model.allocateKit([{index: 0, key: 36, sound: 'kick-b'}, {index: 1, key: 38, sound: 'snare-a'}, {index: 2, key: 42, sound: 'hat-a'}], model.trackKit(kitProject, 'beat'));
  check('a changed sound takes a new key, so the other Clips keep theirs', swapped.keys[0] !== 36 && swapped.keys[1] === 38 && swapped.grown && swapped.kit.get(36) === 'kick-a' && swapped.kit.size === 4);
  const kEdited = {...beatOpened.value, rings: beatOpened.value.rings.map((r, i) => i === 1 ? {...r, muted: true} : i === 2 ? model.resize(r, 4) : r)};
  const revised = model.revisePlan({value: kEdited, beats: 4, anchor: 4, origins: beatOpen.rings, sources: beatOpen.rings.map(r => r.source),
    beat: {origin: beatOpen.rings[0], keys: swapped.keys, assign: 'kit-2'}, sounds: i => ['kick-b', 'snare-a', 'hat-a'][i]});
  const derive = revised.steps.find(step => step.action === 'pattern_derive')?.args;
  check('Update writes one revision of the beat Pattern for this Clip only, after the Track takes the larger kit', same(revised.steps.map(step => step.action), ['instrument_track_assign', 'pattern_derive', 'clip_update'])
    && revised.steps[2].args.clip_id === 'k2' && revised.steps[0].args.track_id === 'beat', JSON.stringify(revised.steps.map(step => step.action)));
  check('a muted placed Part keeps its strokes and an unchanged stroke keeps its Event', derive.events.filter(e => e.key === 38).length === 2
    && derive.events.filter(e => e.key === 38).every(e => e.id) && derive.events.filter(e => e.key === swapped.keys[0]).every(e => !e.id) && derive.events.filter(e => e.key === 42).length === 4
    && same(revised.kept, [1]), JSON.stringify(derive.events));
  let unchanged = '';
  try { model.revisePlan({value: beatOpened.value, beats: 4, anchor: 4, origins: beatOpen.rings, sources: beatOpen.rings.map(r => r.source), beat: {origin: beatOpen.rings[0], keys: fresh.keys}, sounds: i => kitSounds[i]}); }
  catch (error) { unchanged = error.message; }
  check('an unchanged beat is not written again', /Nothing to update/.test(unchanged), unchanged);
  check('a full kit is refused rather than changing other Clips', (() => { try { model.allocateKit([{index: 0, key: 36, sound: 'new'}], new Map(Array.from({length: 16}, (_, i) => [40 + i, `s${i}`]))); return false; } catch (error) { return /16 sounds/.test(error.message); } })());

  {
  const near = (a, b) => Math.abs(a - b) < 1e-6, snapped = model.ring({id: 'f', steps: 4, hits: [1, 2, 3], accents: [0], key: 36});
  const free = model.setFree(snapped, true);
  check('a free Part sounds as before until a stroke slides, and Snap leaves no trace', same(model.ringEvents(free, 4), model.ringEvents(snapped, 4)) && same(model.setFree(free, false), snapped));
  check('a snapped Part refuses to slide', Boolean(model.slideStroke(snapped, 1, 1.3).refused));
  const late = model.slideStroke(free, 1, 1.3);
  check('a slid stroke sounds at its place and moves no other', same(model.ringTriggers(late.ring, 4).map(e => e.beat), [0, 1.3, 2, 3]) && late.at === 1);
  check('a slid stroke ends where the next one starts', same(model.ringTriggers(late.ring, 4).map(e => e.duration), [1, 0.7, 1, 1]));
  const passed = model.slideStroke(free, 1, 2.6);
  check('a stroke can pass another one', same(model.ringTriggers(passed.ring, 4).map(e => e.beat), [0, 2, 2.6, 3]) && model.ringTriggers(passed.ring, 4).every((e, i, all) => !all[i + 1] || e.beat + e.duration <= all[i + 1].beat));
  const early = model.slideStroke(free, 0, -0.2), earlyEvents = model.ringTriggers(early.ring, 4);
  check('a stroke before the top plays at the end of the loop and stays inside it', near(earlyEvents.at(-1).beat, 3.8) && near(earlyEvents.at(-1).duration, 0.2) && earlyEvents.at(-1).velocity === model.VELOCITY.accent);
  const gap = model.turnBetween(2, model.placeOf(model.slideStroke(free, 1, 2.01).ring, 1), 4);
  check('two strokes never meet', gap >= model.FREE_LIMITS.apart && gap < 0.07, gap);
  const sparseFree = model.setFree(model.ring({id: 's', steps: 8, hits: [0, 4], holds: [1]}), true), carriedOver = model.slideStroke(sparseFree, 0, 2.4);
  check('a stroke belongs to the nearest unstruck step and takes its holds', carriedOver.at === 2 && near(carriedOver.ring.offsets[2], 0.4) && carriedOver.ring.cells[3] === 'hold' && near(model.ringEvents(carriedOver.ring, 8)[0].gate, 1.6));
  const slides = model.cellChanges(free, late.ring);
  check('undo and redo of a slide write the place back', same(model.revertCells(late.ring, slides, 1), free) && same(model.revertCells(free, slides, 2), late.ring) && model.showsChanges(late.ring, slides, 2) && !model.showsChanges(free, slides, 2));
  const toSnap = model.setFree(late.ring, false);
  check('undo of Snap returns the places', same(model.revertCells(toSnap, model.cellChanges(late.ring, toSnap), 1, true), late.ring));
  check('a stroke drawn after a rest starts on its step', model.setCell(model.setCell(late.ring, 1, 'rest').ring, 1, 'hit').ring.offsets[1] === 0 && model.setCell(late.ring, 1, 'accent').ring.offsets[1] === 0.3);
  check('more steps keep a slid stroke at the same time', near(model.ringEvents(model.resize(late.ring, 8), 4)[1].onset, 1.3));
  for (const [name, r] of Object.entries({free, late: late.ring, passed: passed.ring, early: early.ring, carried: carriedOver.ring, silent: model.setFree(model.ring({id: 'q', steps: 3}), true)})) {
    const back = model.readRingLine(model.ringLine(r, {index: 0, bars: 1, sound: 'kick-a'}));
    check(`a free Part's line reads back: ${name}`, same(back.offsets, r.offsets) && same(back.cells, r.cells) && back.sound === 'kick-a', JSON.stringify(back));
  }
  const both = {length: 150, pitch: 7, attack: 0, fade: 40}, bothLine = model.ringLine(late.ring, {index: 0, bars: 1, sound: 'kick-a', shape: both}), bothBack = model.readRingLine(bothLine);
  check('a free Part with a shaped sound keeps its places and its shape', same(bothBack.offsets, late.ring.offsets) && same(bothBack.shape, both) && bothBack.sound === 'kick-a', bothLine);
  check('a snapped Part keeps its stored line', !/free/.test(model.ringLine(snapped, {index: 0, bars: 1})) && !('offsets' in model.readRingLine(model.ringLine(snapped, {index: 0, bars: 1}))));
  let placedFreely = free;
  for (const [step, place] of [[1, 1.333], [2, 0.5], [0, -0.05]]) placedFreely = model.slideStroke(placedFreely, step, place).ring;
  const freeBeat = JSON.parse(await readFile(new URL('../fixtures/free-beat.json', import.meta.url), 'utf8'));
  check('a freely placed beat is written as its fixture says', same({events: model.ringTriggers(placedFreely, 4), description: model.ringLine(placedFreely, {index: 0, bars: 1, sound: 'kick'})}, freeBeat));
  check('the lit step follows the slid strokes', model.litStep(late.ring, 1.1 / 4) === 0 && model.litStep(late.ring, 1.35 / 4) === 1 && model.litStep(snapped, 1.1 / 4) === 1);
  }
  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
