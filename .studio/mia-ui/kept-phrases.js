// SPDX-License-Identifier: GPL-3.0-or-later
import {phraseOf} from './lesson-phrase.js';
import {keptCollection} from './kept-collection.js';

export const KEPT_PHRASES_FORMAT = 'mia-kept-phrases/1';
export const KEPT_PHRASES_LIMIT = 200;
export const KEPT_PHRASES = keptCollection({preference: 'kept-phrases', format: KEPT_PHRASES_FORMAT, list: 'phrases', material: 'phrase', prefix: 'phrase', thing: 'phrase',
  limit: KEPT_PHRASES_LIMIT, validate: phraseOf});
