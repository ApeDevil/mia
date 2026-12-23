// SPDX-License-Identifier: GPL-3.0-or-later
import {validatePiece} from './lesson-piece.js';
import {keptCollection} from './kept-collection.js';

export const KEPT_PIECES_FORMAT = 'mia-kept-pieces/1';
export const KEPT_PIECES_LIMIT = 200;
export const KEPT_PIECES = keptCollection({preference: 'kept-pieces', format: KEPT_PIECES_FORMAT, list: 'pieces', material: 'piece', prefix: 'piece', thing: 'piece',
  limit: KEPT_PIECES_LIMIT, validate: validatePiece});
