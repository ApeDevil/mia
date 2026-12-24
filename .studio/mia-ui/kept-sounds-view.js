// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {KEPT_SOUNDS} from '/kept-sounds.js';
import {KEPT_BEATS} from '/kept-beats.js';
import {KEPT_PIECES} from '/kept-pieces.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {createLessonBeatPlayer} from '/lesson-beat-player.js';
import {cycleOfBeat, rhythmOf} from '/lesson-beat.js';
import {rowPicture} from '/rhythm-pictures.js';
import {picture} from '/sound-pictures.js';
import {createPiecePlayer} from '/lesson-piece-player.js';
import {lanesPicture} from '/piece-pictures.js';
import {KEPT_PHRASES} from '/kept-phrases.js';
import {createPhrasePlayer} from '/phrase-player.js';
import {phrasePicture} from '/pitch-shape-pictures.js';

const DRONE_MS = 1500;
const BEAT_ROUNDS = 2;
const PIECE_ROUNDS = 1;
const readFrom = collection => collection.read(preference(collection.preference, null));

export function createKeptSounds() {
  const gain = preference('keyboard-gain', 0.5);
  const voice = createSketchVoice({gain}), player = createLessonBeatPlayer({gain}), piecePlayer = createPiecePlayer({gain}), phrasePlayer = createPhrasePlayer({gain});
  let container = null, timer = 0;

  function silence() { clearTimeout(timer); voice.silence(); player.stop(); piecePlayer.stop(); phrasePlayer.stop(); }
  function playSound({sketch}) {
    if (sketch.source === 'clicks' || sketch.hold) { voice.startDrone(sketch); timer = setTimeout(() => voice.stopDrone(), DRONE_MS); }
    else voice.strike(sketch);
  }
  async function playLoop(loop, content, rounds) {
    if (await loop.play(content, {times: rounds})) timer = setTimeout(() => loop.stop(), rounds * loop.cycleSeconds * 1000);
  }
  const beatPicture = ({beat}) => rowPicture({cycle: cycleOfBeat(beat), label: `${beat.tempo} beats per minute`,
    rings: rhythmOf(beat).rings.map((ring, i) => ({ring, kind: {id: beat.parts[i].sound, label: beat.parts[i].name}}))});
  const KINDS = {
    sound: {collection: KEPT_SOUNDS, play: playSound, picture: ({sketch}) => picture(sketch.source === 'clicks' ? 'air' : 'spectrum', sketch, {})},
    beat: {collection: KEPT_BEATS, play: ({beat}) => playLoop(player, beat, BEAT_ROUNDS), picture: beatPicture},
    piece: {collection: KEPT_PIECES, play: ({piece}) => playLoop(piecePlayer, piece, PIECE_ROUNDS), picture: ({piece}) => lanesPicture(piece)},
    phrase: {collection: KEPT_PHRASES, play: ({phrase}) => phrasePlayer.play(phrase), picture: ({phrase}) => phrasePicture(phrase)},
  };

  function row(kind, item) {
    const action = (name, glyph, label) => `<button type="button" data-kept-action="${name}" data-kept-kind="${kind}" data-value="${escape(item.id)}">${icon(glyph)}<span class="label-text">${label}</span></button>`;
    return `<li class="kept-sound kept-${kind}" data-kept="${escape(item.id)}"><div class="kept-picture">${KINDS[kind].picture(item)}</div>
      <div class="kept-text"><strong data-kept-name>${escape(item.name)}</strong><span class="quiet" data-kept-origin>${escape(item.origin.title)} · ${escape(item.day)}</span></div>
      <div class="tools">${action('play', 'play', 'Play')}${action('remove', 'delete', 'Remove')}</div></li>`;
  }
  function listMarkup(kind) {
    const {collection} = KINDS[kind], items = collection.itemsOf(readFrom(collection));
    return items.length ? `<ul class="kept-list" data-kept-list="${kind}">${items.map(item => row(kind, item)).join('')}</ul>` : '';
  }
  function draw() {
    if (!container) return;
    container.innerHTML = `<section class="surface kept-sounds" aria-label="Sounds, beats, phrases and pieces kept from lessons"><h2 data-doc="lab.kept">From lessons</h2>
      ${Object.keys(KINDS).map(listMarkup).join('') || '<p class="quiet" data-kept-empty>Nothing kept yet</p>'}</section>`;
  }
  function onClick(event) {
    const target = event.target.closest('[data-kept-action]');
    if (!target) return;
    const {collection, play} = KINDS[target.dataset.keptKind], kept = readFrom(collection);
    const item = collection.itemsOf(kept).find(entry => entry.id === target.dataset.value);
    if (!item) return;
    silence();
    if (target.dataset.keptAction === 'play') { void play(item); return; }
    remember(collection.preference, collection.remove(kept, item.id));
    draw();
  }
  return {
    mount(element) {
      if (container) this.unmount();
      container = element;
      container.addEventListener('click', onClick);
      draw();
    },
    unmount() {
      if (!container) return;
      silence();
      container.removeEventListener('click', onClick);
      container = null;
    },
    probe: Object.freeze({kept: () => readFrom(KEPT_SOUNDS), beats: () => readFrom(KEPT_BEATS), pieces: () => readFrom(KEPT_PIECES), phrases: () => readFrom(KEPT_PHRASES), phrasePlayer: () => ({sounding: phrasePlayer.sounding, started: phrasePlayer.started}), player: () => player.report(), piecePlayer: () => piecePlayer.report(),
      voice: () => ({droning: voice.droning, sounding: voice.sounding, ...voice.stats})}),
  };
}
