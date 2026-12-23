// SPDX-License-Identifier: GPL-3.0-or-later
import {validateSketch} from './sound-sketch-model.js';
import {KEPT_NAME_LENGTH, keptCollection} from './kept-collection.js';

export const KEPT_FORMAT = 'mia-kept-sounds/1';
export const KEPT_LIMITS = Object.freeze({sounds: 200, name: KEPT_NAME_LENGTH});
export const KEPT_SOUNDS = keptCollection({preference: 'kept-sounds', format: KEPT_FORMAT, list: 'sounds', material: 'sketch', prefix: 'kept', thing: 'sound',
  limit: KEPT_LIMITS.sounds, validate: validateSketch});
export const {preference: KEPT_PREFERENCE, read: readKept, keep: keepSound, remove: removeKept} = KEPT_SOUNDS;
