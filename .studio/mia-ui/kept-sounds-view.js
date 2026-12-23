// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {KEPT_PREFERENCE, readKept, removeKept} from '/kept-sounds.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {picture} from '/sound-pictures.js';

const DRONE_MS = 1500;
const pictureOf = sketch => picture(sketch.source === 'clicks' ? 'air' : 'spectrum', sketch, {});

export function createKeptSounds() {
  const voice = createSketchVoice({gain: preference('keyboard-gain', 0.5)});
  let container = null, timer = 0;
  const kept = () => readKept(preference(KEPT_PREFERENCE, null));

  function row(sound) {
    return `<li class="kept-sound" data-kept="${escape(sound.id)}"><div class="kept-picture">${pictureOf(sound.sketch)}</div>
      <div class="kept-text"><strong data-kept-name>${escape(sound.name)}</strong><span class="quiet" data-kept-origin>${escape(sound.origin.title)} · ${escape(sound.day)}</span></div>
      <div class="tools"><button type="button" data-kept-action="play" data-value="${escape(sound.id)}">${icon('play')}<span class="label-text">Play</span></button>
      <button type="button" data-kept-action="remove" data-value="${escape(sound.id)}">${icon('delete')}<span class="label-text">Remove</span></button></div></li>`;
  }
  function draw() {
    if (!container) return;
    const sounds = kept().sounds;
    container.innerHTML = `<section class="surface kept-sounds" aria-label="Sounds kept from lessons"><h2 data-doc="lab.kept">From lessons</h2>
      ${sounds.length ? `<ul class="kept-list" data-kept-list>${sounds.map(row).join('')}</ul>` : '<p class="quiet" data-kept-empty>No sounds kept yet</p>'}</section>`;
  }
  function play(sound) {
    clearTimeout(timer); voice.silence();
    if (sound.sketch.source === 'clicks' || sound.sketch.hold) { voice.startDrone(sound.sketch); timer = setTimeout(() => voice.stopDrone(), DRONE_MS); }
    else voice.strike(sound.sketch);
  }
  function onClick(event) {
    const target = event.target.closest('[data-kept-action]');
    if (!target) return;
    const sound = kept().sounds.find(s => s.id === target.dataset.value);
    if (!sound) return;
    if (target.dataset.keptAction === 'play') { play(sound); return; }
    remember(KEPT_PREFERENCE, removeKept(kept(), sound.id));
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
      clearTimeout(timer); voice.silence();
      container.removeEventListener('click', onClick);
      container = null;
    },
    probe: Object.freeze({kept, voice: () => ({droning: voice.droning, sounding: voice.sounding, ...voice.stats})}),
  };
}
