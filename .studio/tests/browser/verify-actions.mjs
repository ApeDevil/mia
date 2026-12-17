// SPDX-License-Identifier: GPL-3.0-or-later
// Shared actions and key chords (issue 147), without a browser: metadata, the default-key audit, chords from key
// events on any layout, remap refusals, scopes and musical-key safety. Run:
//   node .studio/tests/browser/verify-actions.mjs
import {ACTION, ACTIONS, FIXED, SCOPES, allowedWhileMusical, ariaChord, bindingsWith, checkRemap, chordOf, conflicts, keycaps,
  musicalReach, normalizeChord, overridesOf, reserved, resolve, scopeChain, shadows} from '../../mia-ui/actions.js';
import {GLYPHS} from '../../mia-ui/glyphs.js';
import {DOCS} from '../../mia-ui/docs-catalog.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const key = (key, extra = {}) => ({key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra});
const defaults = bindingsWith({});

try {
  for (const item of ACTIONS) {
    check(`${item.id} has a name, a glyph, a scope and a Docs entry`, item.name && GLYPHS[item.glyph] && SCOPES[item.scope] && DOCS[item.doc], JSON.stringify(item));
    check(`${item.id} defaults are valid and free`, item.keys.every(chord => normalizeChord(chord) === chord && !reserved(chord)), item.keys);
  }
  check('ids are unique', new Set(ACTIONS.map(item => item.id)).size === ACTIONS.length);
  check('fixed keys name known scopes', FIXED.every(entry => SCOPES[entry.scope] && entry.keys.length && entry.text));
  check('the defaults have no conflict', conflicts(defaults).length === 0, JSON.stringify(conflicts(defaults)));
  const keysOf = id => defaults.get(id);
  check('the audited defaults', same([
    keysOf('transport.play'), keysOf('tool.record'), keysOf('tool.loop'), keysOf('composition.undo'), keysOf('composition.redo'), keysOf('clip.duplicate'),
    keysOf('lab.split'), keysOf('track.add'), keysOf('tool.keyboard'), keysOf('tool.microphone'), keysOf('tool.beats'), keysOf('focus.arrangement'), keysOf('docs.toggle'), keysOf('shortcuts.open')],
    [['Space'], ['R'], ['L'], ['Ctrl+Z'], ['Ctrl+Shift+Z', 'Ctrl+Y'], ['Ctrl+D'], ['S'], ['Shift+T'], ['Alt+K'], ['Alt+V'], ['Alt+B'], ['F'], ['Ctrl+D'], ['?']]));
  check('Ctrl+Shift+T stays the browser\u2019s', reserved('Ctrl+Shift+T') && reserved('Ctrl+T') && reserved('Ctrl+W'));
  check('Ctrl+S is not taken by default', !ACTIONS.some(item => item.keys.includes('Ctrl+S')));
  check('Ctrl+D duplicates only inside editors and on a Clip; Docs mode keeps it elsewhere',
    same(ACTIONS.filter(item => item.keys.includes('Ctrl+D')).map(item => item.scope), ['page', 'arrangement', 'capture', 'lab']) && same(shadows(defaults, 'clip.duplicate', 'Ctrl+D'), ['docs.toggle']));

  check('chords are normalised', same(['ctrl+shift+z', 'Shift+?', 'space', 'cmd+d', 'alt+k', 'esc', '+', 'Ctrl++', 'Hyper+X', ''].map(normalizeChord),
    ['Ctrl+Shift+Z', '?', 'Space', 'Ctrl+D', 'Alt+K', 'Escape', '+', 'Ctrl++', null, null]));
  check('a letter follows the character the layout types (Engram R on the QWERTY L key)', chordOf(key('r', {code: 'KeyL'})) === 'R');
  check('Shift+letter keeps Shift; a shifted symbol does not', chordOf(key('T', {code: 'KeyT', shiftKey: true})) === 'Shift+T' && chordOf(key('?', {code: 'Slash', shiftKey: true})) === '?');
  check('macOS Option letters fall back to the physical key', chordOf(key('˚', {code: 'KeyK', altKey: true})) === 'Alt+K' && chordOf(key('√', {code: 'KeyV', altKey: true})) === 'Alt+V');
  check('⌘ counts as Ctrl', chordOf(key('z', {code: 'KeyZ', metaKey: true, shiftKey: true})) === 'Ctrl+Shift+Z');
  check('a modifier alone or a composing key is no chord', chordOf(key('Shift', {shiftKey: true})) === null && chordOf(key('Process')) === null && chordOf(key('Dead')) === null);
  check('Space and named keys', chordOf(key(' ')) === 'Space' && chordOf(key('Escape')) === 'Escape' && chordOf(key('F2')) === 'F2');

  check('keycaps on Linux and Windows', same(keycaps('Ctrl+Shift+Z'), ['Ctrl', 'Shift', 'Z']) && same(keycaps('Ctrl++'), ['Ctrl', '+']));
  check('keycaps on a Mac', same(keycaps('Ctrl+Alt+Shift+K', {mac: true}), ['⌘', '⌥', '⇧', 'K']));
  check('aria-keyshortcuts values', ariaChord('Ctrl+Shift+Z') === 'Control+Shift+Z' && ariaChord('Ctrl+Z', {mac: true}) === 'Meta+Z' && ariaChord('Ctrl++') === 'Control+Plus');

  const refused = checkRemap(defaults, 'tool.record', 'L');
  check('a chord used in the same scope is refused and named', !refused.ok && refused.conflict === 'tool.loop' && refused.reason.includes('Loop'), JSON.stringify(refused));
  check('reserved chords are refused with the reason', ['Ctrl+Shift+T', 'Ctrl+R', 'F5', 'Tab', 'Escape', 'ArrowLeft', 'Ctrl+C', 'Alt+F4', 'Ctrl+1']
    .every(chord => { const verdict = checkRemap(defaults, 'tool.record', chord); return !verdict.ok && verdict.reason; }));
  check('an unknown key or action is refused', !checkRemap(defaults, 'tool.record', 'Hyper+Q').ok && !checkRemap(defaults, 'nothing', 'Q').ok);
  const moved = checkRemap(defaults, 'composition.undo', 'Ctrl+U');
  check('a free chord is accepted', moved.ok && moved.chord === 'Ctrl+U' && same(moved.shadows, []));
  check('an overlapping scope is reported, not refused', same(checkRemap(defaults, 'capture.play', 'Space').shadows, ['transport.play']));

  const changed = bindingsWith({'composition.undo': ['ctrl+u'], 'tool.loop': [], 'tool.record': ['Ctrl+T'], 'gone.action': ['Q']});
  check('overrides load normalised, removals stay empty and reserved keys are dropped', same(changed.get('composition.undo'), ['Ctrl+U']) && same(changed.get('tool.loop'), [])
    && same(changed.get('tool.record'), []) && !changed.has('gone.action'));
  check('only differences are stored', same(overridesOf(changed), {'tool.record': [], 'tool.loop': [], 'composition.undo': ['Ctrl+U']}) && same(overridesOf(defaults), {}));
  check('stored conflicts are detected', conflicts(bindingsWith({'tool.record': ['L']})).some(clash => clash.chord === 'L' && clash.ids.length === 2));

  check('scope chains', same(scopeChain('capture'), ['capture', 'studio', 'page']) && same(scopeChain('lab'), ['lab', 'page']) && same(scopeChain('arrangement'), ['arrangement', 'studio', 'page']));
  check('the innermost scope wins', resolve(defaults, 'Ctrl+D', scopeChain('capture'))?.id === 'capture.duplicate' && resolve(defaults, 'Ctrl+D', scopeChain('studio'))?.id === 'docs.toggle');
  check('an unavailable inner action yields to the outer one', resolve(defaults, 'Ctrl+D', scopeChain('arrangement'), item => item.id !== 'clip.duplicate')?.id === 'docs.toggle');
  check('Studio actions are absent outside Studio', resolve(defaults, 'R', ['lab', 'page']) === null);

  check('musical keys can send only chords without Ctrl or Alt', musicalReach('R') && musicalReach('Shift+T') && musicalReach('Space') && !musicalReach('Ctrl+Z') && !musicalReach('Alt+K'));
  check('while musical keys are on, a reachable chord may only play', ACTIONS.filter(item => item.kind !== 'play')
    .every(item => defaults.get(item.id).every(chord => !musicalReach(chord) || !allowedWhileMusical(item, chord))) && allowedWhileMusical(ACTION['transport.play'], 'Space'));
  check('record, loop, add track and focus are never musical-safe single keys', ['tool.record', 'tool.loop', 'track.add', 'focus.arrangement']
    .every(id => !allowedWhileMusical(ACTION[id], defaults.get(id)[0])));
  check('no action repeats on a held key', ACTIONS.every(item => !item.repeat));
} finally {
  console.log(JSON.stringify({passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok)}, null, 1));
}
