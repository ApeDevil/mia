// SPDX-License-Identifier: GPL-3.0-or-later
import {createSketchLoopPlayer} from '/sketch-loop-player.js';
import {soundingOf} from '/lesson-piece.js';

export const createPiecePlayer = (options = {}) =>
  createSketchLoopPlayer({...options, voicesOf: piece => soundingOf(piece).voices, timingOf: piece => soundingOf(piece).timing});
