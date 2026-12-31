// SPDX-License-Identifier: GPL-3.0-or-later

export const SCOPES = Object.freeze({
  page: {name: 'Everywhere', within: null},
  studio: {name: 'Studio', within: 'page'},
  arrangement: {name: 'Timeline', within: 'studio'},
  capture: {name: 'Capture editor', within: 'studio'},
  rhythm: {name: 'Beat Maker', within: 'studio'},
  lab: {name: 'Sample Lab editor', within: 'page'},
});

const action = (id, name, glyph, scope, keys, {hint = '', doc = null, kind = 'edit', when = '', owner = 'shared', repeat = false} = {}) =>
  Object.freeze({id, name, glyph, scope, keys: Object.freeze(keys), hint, doc, kind, when, owner, repeat});

export const ACTIONS = Object.freeze([
  action('transport.play', 'Play or pause', 'play', 'page', ['Space'],
    {kind: 'play', doc: 'transport.controls', hint: 'Play or pause what the transport holds; in Studio with nothing loaded, the song', when: 'The focus is not on a button'}),
  action('transport.mark', 'Mark the insertion point', 'pin', 'studio', ['M', 'Shift+M'],
    {doc: 'song.places', hint: 'Mark where the song is heard as the insertion point, on the Snap grid; with Shift, exactly', when: 'A song is open in Studio'}),
  action('docs.toggle', 'Docs mode', 'docs', 'page', ['Ctrl+D'],
    {kind: 'help', doc: 'docs-mode', owner: 'docs', hint: 'Turn Docs mode on or off', when: 'Inside an editor that duplicates with the same keys, the editor keeps them'}),
  action('shortcuts.open', 'Keyboard shortcuts', 'keys', 'page', ['?'],
    {kind: 'help', doc: 'shortcuts', hint: 'Search, change and reset these keys'}),
  action('song.preview', 'Preview', 'preview', 'studio', ['P'],
    {kind: 'toggle', doc: 'song.mix', hint: 'Hear the selected Clip alone, looped, or the selected Track alone; again to restore the mix', when: 'A song plays live and a Clip or Track is selected'}),
  action('tool.record', 'Record', 'record', 'studio', ['R'],
    {kind: 'record', doc: 'song.record', hint: 'Record at the insertion point on the armed Track against the song, or stop and keep the take', when: 'A Track is armed: LYNXtone or Voice is open in the Timgement'}),
  action('tool.loop', 'Loop', 'loop', 'studio', ['L'],
    {kind: 'toggle', doc: 'song.range', hint: 'Repeat what the song transport plays: the song or the selection; with Keyboard or Microphone open, repeat the recording passage', when: 'A song is open in Studio; the open tool’s recording loop first, when it is not recording'}),
  action('composition.undo', 'Undo', 'undo', 'studio', ['Ctrl+Z'],
    {doc: 'studio.undo', hint: 'Undo the last edit as a new revision', when: 'An earlier revision exists and the focus is outside the dock'}),
  action('composition.redo', 'Redo', 'redo', 'studio', ['Ctrl+Shift+Z', 'Ctrl+Y'],
    {doc: 'studio.undo', hint: 'Redo as a new revision', when: 'An undone edit exists and the focus is outside the dock'}),
  action('track.add', 'Add a Track', 'add', 'studio', ['Shift+T'],
    {kind: 'tool', doc: 'studio.create', hint: 'Choose Voice, LYNXtone or Beat Maker for a new Track', when: 'The Timeline of an editable song is open'}),
  action('tool.keyboard', 'LYNXtone', 'lynx', 'studio', ['Alt+K'],
    {kind: 'tool', doc: 'dock.keyboard', hint: 'Open or collapse LYNXtone in the Tools row', when: 'The Timeline is open'}),
  action('tool.microphone', 'Voice', 'microphone', 'studio', ['Alt+V'],
    {kind: 'tool', doc: 'dock.microphone', hint: 'Open or collapse Voice in the Tools row', when: 'The Timeline is open'}),
  action('tool.beats', 'Beat Maker', 'beats', 'studio', ['Alt+B'],
    {kind: 'tool', doc: 'dock.beats', hint: 'Open or collapse the Beat Maker in the Tools row', when: 'The Timeline is open'}),
  action('tool.bass', 'Bass', 'waves', 'studio', ['Alt+N'],
    {kind: 'tool', doc: 'dock.bass', hint: 'Open or collapse the Bass loop in the Tools row', when: 'The Timeline is open'}),
  action('tool.focus', 'Focus the tool', 'focus', 'studio', ['Shift+F'],
    {kind: 'tool', doc: 'dock.layout', hint: 'Give the whole workspace to the open tool, or show the Timeline again', when: 'A tool is open and expanded in Studio'}),
  action('mixer.toggle', 'Mixer', 'mixer', 'studio', ['X'],
    {kind: 'tool', doc: 'studio.mixer', hint: 'Open or close the Mixer under the Timeline', when: 'The Timeline is open'}),
  action('review.toggle', 'Review', 'review', 'studio', ['V'],
    {kind: 'tool', doc: 'studio.review', hint: 'Show the renders, their checks and the evidence in the inspector, or the selection again', when: 'The Timeline is open'}),
  action('focus.arrangement', 'Focus the Timeline', 'arrangement', 'studio', ['F'],
    {kind: 'focus', doc: 'studio.arrangement', hint: 'Move the focus to the selected Clip, otherwise to the Timeline', when: 'The Timeline is open'}),
  action('clip.duplicate', 'Duplicate the selection', 'duplicate', 'arrangement', ['Ctrl+D'],
    {doc: 'studio.copy', hint: 'Place a copy of the selected Clips right after them, each on its own Track', when: 'The focus is in the Timeline of an editable song with a selection'}),
  action('clip.group', 'Group the selection', 'group', 'arrangement', ['Ctrl+G'],
    {doc: 'studio.select', hint: 'Keep the selected Clips together: they select and move as one, each on its own Track', when: 'Two or more Clips are selected in an editable song'}),
  action('clip.ungroup', 'Ungroup', 'split', 'arrangement', ['Ctrl+Shift+G'],
    {doc: 'studio.select', hint: 'Let every grouped Clip in the selection move on its own again', when: 'The selection holds a grouped Clip'}),
  action('rhythm.draw', 'Draw', 'edit', 'rhythm', ['D'],
    {kind: 'toggle', doc: 'beats.draw', hint: 'Switch between Select, where a click strikes an empty step or selects a stroke, and Draw, where a click or drag adds or erases'}),
  action('rhythm.hit', 'Stroke: Hit', 'hit', 'rhythm', ['1'], {kind: 'toggle', doc: 'beats.stroke', hint: 'Draw strikes the steps'}),
  action('rhythm.accent', 'Stroke: Accent', 'accent', 'rhythm', ['2'], {kind: 'toggle', doc: 'beats.stroke', hint: 'Draw accents the steps'}),
  action('rhythm.hold', 'Stroke: Hold', 'hold', 'rhythm', ['3'], {kind: 'toggle', doc: 'beats.stroke', hint: 'Draw holds the stroke before each step'}),
  action('rhythm.rest', 'Stroke: Rest', 'rest', 'rhythm', ['4'], {kind: 'toggle', doc: 'beats.stroke', hint: 'Draw rests the steps'}),
  action('rhythm.undo', 'Undo a step edit', 'undo', 'rhythm', ['Ctrl+Z'], {doc: 'beats.draw', hint: 'Give back the steps the last step edit changed, and no others', when: 'A step edit was made in this Beat Maker'}),
  action('rhythm.redo', 'Redo a step edit', 'redo', 'rhythm', ['Ctrl+Shift+Z', 'Ctrl+Y'], {doc: 'beats.draw', when: 'A step edit was undone'}),
  action('rhythm.ring-add', 'Add a Part', 'add', 'rhythm', ['Shift+R'], {doc: 'beats.rings', hint: 'Add a Part of 4 steps outside the others and select it', when: 'Fewer than four Parts'}),
  action('rhythm.division', 'Straight or triplet', 'subdivision', 'rhythm', ['T'],
    {doc: 'beats.division', hint: 'Switch the current Part between straight and triplet steps', when: 'The current Part has a counterpart within 1 to 24 steps'}),
  action('capture.play', 'Play the capture', 'play', 'capture', ['Space'], {kind: 'play', owner: 'capture', doc: 'keyboard.capture'}),
  action('capture.undo', 'Undo in the capture', 'undo', 'capture', ['Ctrl+Z'], {owner: 'capture', doc: 'keyboard.capture', hint: 'Undo the last local edit'}),
  action('capture.redo', 'Redo in the capture', 'redo', 'capture', ['Ctrl+Shift+Z', 'Ctrl+Y'], {owner: 'capture', doc: 'keyboard.capture'}),
  action('capture.duplicate', 'Duplicate notes', 'duplicate', 'capture', ['Ctrl+D'],
    {owner: 'capture', doc: 'keyboard.capture', hint: 'Copy the selected notes to just after them'}),
  action('capture.select', 'Select tool', 'pointer', 'capture', ['V'], {kind: 'toggle', owner: 'capture', doc: 'capture.edit', hint: 'Click selects notes or pieces, dragging moves them'}),
  action('capture.cut', 'Cut tool', 'cut', 'capture', ['C'], {kind: 'toggle', owner: 'capture', doc: 'capture.edit', hint: 'Click anywhere in the capture to cut it into pieces'}),
  action('capture.draw', 'Draw tool', 'edit', 'capture', ['D'], {kind: 'toggle', owner: 'capture', doc: 'capture.edit', hint: 'Click or drag in the notes to add a note'}),
  action('capture.split', 'Cut at the playhead', 'split', 'capture', ['S'], {owner: 'capture', doc: 'capture.edit'}),
  action('lab.play', 'Play the sequence', 'play', 'lab', ['Space'], {kind: 'play', owner: 'lab', doc: 'lab.lanes'}),
  action('lab.undo', 'Undo in Sample Lab', 'undo', 'lab', ['Ctrl+Z'], {owner: 'lab', doc: 'lab.lanes', hint: 'Undo the last edit'}),
  action('lab.redo', 'Redo in Sample Lab', 'redo', 'lab', ['Ctrl+Shift+Z', 'Ctrl+Y'], {owner: 'lab', doc: 'lab.lanes'}),
  action('lab.duplicate', 'Duplicate the slice', 'duplicate', 'lab', ['Ctrl+D'],
    {owner: 'lab', doc: 'lab.lanes', hint: 'Copy the selected slice to the end of the sequence'}),
  action('lab.split', 'Split at the playhead', 'split', 'lab', ['S'], {owner: 'lab', doc: 'lab.lanes'}),
  action('lab.loop', 'Loop the selection', 'loop', 'lab', ['L'], {kind: 'toggle', owner: 'lab', doc: 'lab.lanes'}),
]);

export const ACTION = Object.freeze(Object.fromEntries(ACTIONS.map(item => [item.id, item])));

export const FIXED = Object.freeze([
  {keys: ['←', '→'], scope: 'arrangement', text: 'Previous or next Clip in the Track'},
  {keys: ['↑', '↓'], scope: 'arrangement', text: 'Nearest Clip in the Track above or below'},
  {keys: ['Home', 'End'], scope: 'arrangement', text: 'First or last Clip in the Track'},
  {keys: ['Shift', '←', '→'], scope: 'arrangement', text: 'Move the focused Clip, or the selection it belongs to, along its Tracks by one Snap step (a beat with Snap off); past the song end the song grows'},
  {keys: ['Alt', 'Shift', '←', '→'], scope: 'arrangement', text: 'Repeat the focused Clip, or the selection it belongs to, once more; or remove the Clip’s last repetition on its Track'},
  {keys: ['Ctrl', '←', '→'], scope: 'arrangement', text: 'Move the focused Pattern Clip’s end by one Snap step; with Shift, its start. Its Pattern stays whole'},
  {keys: ['drag'], scope: 'arrangement', text: 'On a Clip’s upper-right handle: repeat it or the selection; lower-right: its end; left edge: its start'},
  {keys: ['Enter'], scope: 'arrangement', text: 'Select the focused Clip; on the selected Clip, edit it in place'},
  {keys: ['Ctrl', 'click'], scope: 'arrangement', text: 'Add a Clip to the selection, or take it out; a grouped Clip brings its group'},
  {keys: ['Shift', 'click'], scope: 'arrangement', text: 'Select every Clip from the last one chosen to this one, on the Tracks between them'},
  {keys: ['Alt', 'click'], scope: 'arrangement', text: 'Select one Clip of a group alone'},
  {keys: ['drag'], scope: 'arrangement', text: 'From empty space in a Track: select the Clips the rectangle touches; with Ctrl or Shift, add them'},
  {keys: ['Ctrl', 'A'], scope: 'arrangement', text: 'Select every Clip, Audio Clip and phrase in the Timeline'},
  {keys: ['Delete'], scope: 'arrangement', text: 'Remove the selected Clips, Audio Clips and phrases in one Undo, or the selected note in the piano roll'},
  {keys: ['Ctrl', 'C'], scope: 'arrangement', text: 'Copy the selection in this page; text fields and selected text keep the browser’s copy'},
  {keys: ['Ctrl', 'X'], scope: 'arrangement', text: 'Cut: copy the selection and remove it in one Undo'},
  {keys: ['Ctrl', 'V'], scope: 'arrangement', text: 'Paste at the insertion point (or right after the copied material), each copy on its own Track'},
  {keys: ['Shift', 'drag'], scope: 'arrangement', text: 'On a Clip or the selection: copy instead of move'},
  {keys: ['Shift', 'F10'], scope: 'arrangement', text: 'On a Clip, or the Menu key or a right-click: its actions (cut, copy, paste, duplicate, delete, group, linked reuse)'},
  {keys: ['←', '→', '↑', '↓'], scope: 'studio', text: 'Pattern editor: move the focused note in time or pitch; with Shift, its length or velocity'},
  {keys: ['←', '→'], scope: 'studio', text: 'Playhead, Track + and dock draft: one beat; with Shift, one bar'},
  {keys: ['Esc'], scope: 'page', text: 'Innermost first: cancel a drag or scrub, close a sheet or menu, leave musical keys, close the Clip Editor or the dock tool and return to the Clip, clear the selection'},
  {keys: ['Home'], scope: 'studio', text: 'Song transport: return to the start, outside the timeline, editors, sliders and the dock'},
  {keys: ['Backspace'], scope: 'studio', text: 'Song transport: return to the start, also while playing and from the timeline or a Clip; not in text, sliders, menus or the dock'},
  {keys: ['Esc'], scope: 'studio', text: 'Song transport: stop playback when nothing else takes Esc first'},
  {keys: ['Enter'], scope: 'studio', text: 'Song transport: while the song plays, mark the insertion point where the focus is on no control'},
  {keys: ['Shift', 'drag'], scope: 'arrangement', text: 'On the ruler: select a passage on the Snap grid; drag the insertion point’s flag or a selection edge to move it'},
  {keys: ['←', '→'], scope: 'arrangement', text: 'On the insertion point’s flag or a selection edge: one Snap step (a beat with Snap off); with Shift, one bar'},
  {keys: ['Esc'], scope: 'studio', text: 'In Studio Keyboard: leave musical keys and release every note'},
  {keys: ['←', '→'], scope: 'rhythm', text: 'Previous or next step on the Part'},
  {keys: ['↑', '↓'], scope: 'rhythm', text: 'The Part outside or inside, at the nearest step'},
  {keys: ['Home', 'End'], scope: 'rhythm', text: 'First or last step on the Part'},
  {keys: ['Enter', 'Space'], scope: 'rhythm', text: 'Select: strike the focused step, or rest it when it is struck. Draw: apply the stroke to it; the same stroke again rests it'},
  {keys: ['Delete'], scope: 'rhythm', text: 'Rest the focused step; on a Part in the list, delete that Part'},
  {keys: ['Esc'], scope: 'rhythm', text: 'Cancel a drawing drag; otherwise from a step back to its Part'},
  {keys: ['Shift', 'Alt'], scope: 'rhythm', text: 'Draw, with a click or drag: Hold or Accent'},
  {keys: ['Ctrl', 'A'], scope: 'capture', text: 'Select every note'},
  {keys: ['Delete'], scope: 'capture', text: 'Delete the selected notes, pieces or passage'},
  {keys: ['←', '→', '↑', '↓'], scope: 'capture', text: 'Move the selected notes or pieces; with Shift, further'},
  {keys: ['R', 'V'], scope: 'lab', text: 'Range or move tool'},
  {keys: ['C'], scope: 'lab', text: 'Compare with the original'},
  {keys: ['P'], scope: 'lab', text: 'Play the selected span'},
  {keys: ['A'], scope: 'lab', text: 'Monitor all lanes or the chosen lane'},
  {keys: ['+', '−', '0'], scope: 'lab', text: 'Zoom in, out, fit'},
  {keys: ['Delete'], scope: 'lab', text: 'Remove the slice; with Shift, remove and close the gap'},
]);

const MODIFIERS = ['Ctrl', 'Alt', 'Shift'];
const NAMED = new Map(['Space', 'Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ...Array.from({length: 12}, (_, i) => `F${i + 1}`)].map(name => [name.toLowerCase(), name]));
NAMED.set('esc', 'Escape');

function compose(mods, raw) {
  let key;
  if (raw === ' ') key = 'Space';
  else if (raw.length === 1) key = /[a-z]/i.test(raw) ? raw.toUpperCase() : raw;
  else key = NAMED.get(raw.toLowerCase());
  if (!key) return null;
  if (key.length === 1 && !/[A-Z0-9]/.test(key)) mods.delete('Shift');
  return [...MODIFIERS.filter(name => mods.has(name)), key].join('+');
}

const modifierNamed = part => MODIFIERS.find(name => name.toLowerCase() === part.toLowerCase()) || (/^(control|cmd|meta|⌘)$/i.test(part) ? 'Ctrl' : null);

export function normalizeChord(text) {
  const value = String(text ?? '');
  const split = value === '+' ? ['+'] : value.endsWith('++') ? [...value.slice(0, -2).split('+').filter(Boolean), '+'] : value.split('+');
  const raw = split.pop() ?? '';
  const mods = new Set();
  for (const part of split) {
    const mod = modifierNamed(part.trim());
    if (!mod) return null;
    mods.add(mod);
  }
  return compose(mods, raw.length === 1 ? raw : raw.trim());
}

const NOT_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', 'Process']);

// Letters follow the character the layout types (Engram, QWERTZ); with Alt, macOS types a symbol, so the physical key
// names the letter.
export function chordOf(event) {
  if (NOT_KEYS.has(event.key)) return null;
  const mods = new Set([event.ctrlKey || event.metaKey ? 'Ctrl' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : ''].filter(Boolean));
  const physical = event.altKey && !/^[a-z0-9]$/i.test(event.key) && /^(Key[A-Z]|Digit[0-9])$/.test(event.code || '');
  return compose(mods, physical ? event.code.slice(-1) : event.key);
}

const SYMBOLS = {Ctrl: '⌘', Alt: '⌥', Shift: '⇧'};
const ARROWS = {ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc'};
const partsOf = chord => chord.endsWith('++') ? [...chord.slice(0, -2).split('+').filter(Boolean), '+'] : chord.split('+');

export function keycaps(chord, {mac = false} = {}) {
  const parts = partsOf(chord);
  return parts.map(part => (mac && SYMBOLS[part]) || ARROWS[part] || part);
}

export function ariaChord(chord, {mac = false} = {}) {
  return partsOf(chord).map(part => part === 'Ctrl' ? (mac ? 'Meta' : 'Control') : part === '+' ? 'Plus' : part).join('+');
}

const RESERVED = new Map([
  ...['Ctrl+W', 'Ctrl+Shift+W', 'Ctrl+T', 'Ctrl+Shift+T', 'Ctrl+N', 'Ctrl+Shift+N', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Q', 'Ctrl+PageUp', 'Ctrl+PageDown',
    'Alt+F4', 'Alt+Tab', 'Ctrl+Alt+T', 'Ctrl+Alt+Delete', 'Ctrl+Alt+ArrowLeft', 'Ctrl+Alt+ArrowRight', 'Ctrl+Alt+ArrowUp', 'Ctrl+Alt+ArrowDown',
    ...Array.from({length: 9}, (_, i) => `Ctrl+${i + 1}`), ...Array.from({length: 9}, (_, i) => `Alt+${i + 1}`)]
    .map(chord => [chord, 'The browser or the system keeps these keys for windows and tabs']),
  ...['Ctrl+R', 'Ctrl+Shift+R', 'F5', 'Ctrl+L', 'Alt+D', 'Ctrl+F', 'Ctrl+P', 'Ctrl+O', 'F11', 'F12', 'Ctrl+Shift+I', 'Ctrl+Shift+J', 'Ctrl+Shift+C',
    'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+Home', 'Alt+F', 'Alt+E', 'Ctrl++', 'Ctrl+-', 'Ctrl+0']
    .map(chord => [chord, 'The browser uses these keys to reload, navigate, find, zoom or inspect']),
  ...['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A'].map(chord => [chord, 'Copy, paste, cut and select all stay with text and the editors']),
  ...['Tab', 'Shift+Tab', 'Enter', 'Shift+Enter', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight',
    'Shift+ArrowUp', 'Shift+ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Backspace', 'Shift+Delete', 'Shift+Backspace']
    .map(chord => [chord, 'These keys move the focus, edit what it is on or close the innermost layer']),
]);

export function reserved(chord) {
  return RESERVED.get(chord) || '';
}

export const musicalReach = chord => !/^(Ctrl|Alt)\+/.test(chord);
export const allowedWhileMusical = (item, chord) => !musicalReach(chord) || item.kind === 'play';

export function bindingsWith(overrides = {}) {
  const bindings = new Map();
  for (const item of ACTIONS) {
    const chosen = Array.isArray(overrides?.[item.id]) ? overrides[item.id] : item.keys;
    bindings.set(item.id, [...new Set(chosen.map(normalizeChord).filter(chord => chord && !reserved(chord)))]);
  }
  return bindings;
}

export function scopeChain(scope) {
  const chain = [];
  for (let current = scope; current; current = SCOPES[current]?.within) chain.push(current);
  return chain;
}

const related = (a, b) => scopeChain(a).includes(b) || scopeChain(b).includes(a);

export function conflicts(bindings) {
  const found = new Map();
  for (const [id, chords] of bindings) for (const chord of chords) {
    const key = `${ACTION[id].scope} ${chord}`;
    found.set(key, [...(found.get(key) || []), id]);
  }
  return [...found].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({scope: key.split(' ')[0], chord: key.slice(key.indexOf(' ') + 1), ids}));
}

export function shadows(bindings, id, chord) {
  return ACTIONS.filter(other => other.id !== id && other.scope !== ACTION[id].scope && related(other.scope, ACTION[id].scope) &&
    bindings.get(other.id)?.includes(chord)).map(other => other.id);
}

export function checkRemap(bindings, id, chord) {
  const normal = normalizeChord(chord);
  if (!ACTION[id]) return {ok: false, reason: 'Unknown action'};
  if (!normal) return {ok: false, reason: 'Not a key Mia can bind'};
  const why = reserved(normal);
  if (why) return {ok: false, chord: normal, reason: why};
  const taken = ACTIONS.find(other => other.id !== id && other.scope === ACTION[id].scope && bindings.get(other.id)?.includes(normal));
  if (taken) return {ok: false, chord: normal, conflict: taken.id, reason: `Already ${taken.name} in ${SCOPES[taken.scope].name}`};
  return {ok: true, chord: normal, shadows: shadows(bindings, id, normal)};
}

export function resolve(bindings, chord, scopes, usable = () => true) {
  for (const scope of scopes) {
    const found = ACTIONS.find(item => item.scope === scope && bindings.get(item.id)?.includes(chord) && usable(item));
    if (found) return found;
  }
  return null;
}

export function overridesOf(bindings) {
  const changed = {};
  for (const item of ACTIONS) {
    const current = bindings.get(item.id) || [];
    if (current.join(' ') !== item.keys.map(normalizeChord).join(' ')) changed[item.id] = current;
  }
  return changed;
}
