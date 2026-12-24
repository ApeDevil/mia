// SPDX-License-Identifier: GPL-3.0-or-later
import {createAudition} from '/keyboard-audition.js';

export function createPhrasePlayer({gain = 0.5} = {}) {
  const audition = createAudition({gain});
  let timers = [], count = 0;
  function stop() { timers.forEach(clearTimeout); timers = []; audition.allOff(); }
  function play({notes}) {
    stop();
    timers = notes.flatMap(note => {
      const voiced = {id: `phrase${++count}`, key: note.key, velocity: note.velocity};
      return [setTimeout(() => audition.on(voiced), note.at * 1000), setTimeout(() => audition.off(voiced), (note.at + note.seconds) * 1000)];
    });
  }
  return {play, stop, dispose() { stop(); void audition.dispose(); }, get sounding() { return audition.sounding; }, get started() { return audition.stats.started; }};
}
