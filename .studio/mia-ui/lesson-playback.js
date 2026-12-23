// SPDX-License-Identifier: GPL-3.0-or-later
const TARGET_ROUNDS = 2;

export function createLessonPlayback({loop, player, material, paintFrame}) {
  let owner = null, playing = null, timer = 0, frame = 0;

  function quiet() {
    clearTimeout(timer); timer = 0;
    cancelAnimationFrame(frame); frame = 0;
    player.stop();
    owner = null; playing = null;
  }
  function animate() {
    cancelAnimationFrame(frame);
    const tick = () => {
      paintFrame();
      frame = player.playing && loop.container ? requestAnimationFrame(tick) : 0;
    };
    tick();
  }
  async function start(what, who, options) {
    owner = who;
    const started = await player.play(what, options);
    if (started) animate();
    return started;
  }
  const afterRounds = (rounds, action) => { timer = setTimeout(action, rounds * player.cycleSeconds * 1000); };

  function playAll(plays, onEnd) {
    quiet();
    const next = async index => {
      if (!loop.run) return;
      if (index >= plays.length) { quiet(); loop.paintPictures(); loop.paintPlaying(); loop.paintTools(); onEnd?.(); return; }
      const play = plays.at(index);
      playing = {label: play.label, shown: play[material]};
      loop.paintPictures(); loop.paintPlaying();
      if (await start(play[material], 'sequence', {times: play.rounds})) afterRounds(play.rounds, () => next(index + 1));
    };
    void next(0);
  }
  async function hearTarget() {
    quiet();
    const pending = start(loop.target[material], 'target', {times: TARGET_ROUNDS});
    loop.paintPictures(); loop.paintTools();
    if (await pending) afterRounds(TARGET_ROUNDS, () => { quiet(); loop.paintPictures(); loop.paintTools(); });
  }
  function toggleOwn() {
    if (owner === 'own') { quiet(); loop.paintPictures(); loop.paintTools(); return; }
    quiet();
    void start(loop.run[material], 'own');
    loop.paintTools();
  }
  return {
    quiet, playAll, hearTarget, toggleOwn,
    get owner() { return owner; },
    get label() { return playing?.label || ''; },
    shown: () => playing?.shown || loop.run[material],
    locked: () => (loop.run.kind === 'match' && loop.run.solved) || owner === 'sequence',
    changed: () => { if (owner === 'own') void player.change(loop.run[material]); },
  };
}
