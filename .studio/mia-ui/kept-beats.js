// SPDX-License-Identifier: GPL-3.0-or-later
import {validateBeat} from './lesson-beat.js';
import {keptCollection} from './kept-collection.js';

export const KEPT_BEATS_FORMAT = 'mia-kept-beats/1';
export const KEPT_BEATS_LIMIT = 200;
export const KEPT_BEATS = keptCollection({preference: 'kept-beats', format: KEPT_BEATS_FORMAT, list: 'beats', material: 'beat', prefix: 'beat', thing: 'beat',
  limit: KEPT_BEATS_LIMIT, validate: validateBeat});
