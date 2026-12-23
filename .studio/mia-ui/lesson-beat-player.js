// SPDX-License-Identifier: GPL-3.0-or-later
import {createSketchLoopPlayer} from '/sketch-loop-player.js';
import {sketchOfPart, timingOfBeat} from '/lesson-beat.js';

const ringingTiming = beat => { const timing = timingOfBeat(beat); return {...timing, events: timing.events.map(event => ({...event, rings: true}))}; };

export const createLessonBeatPlayer = (options = {}) =>
  createSketchLoopPlayer({...options, voicesOf: beat => beat.parts.map(sketchOfPart), timingOf: ringingTiming});
