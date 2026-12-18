// SPDX-License-Identifier: GPL-3.0-or-later
// Selecting several pieces of placed material in the Timeline, and the groups that keep them together.
// Pure: material keys, ranges, marquee hits and group membership. Nothing here requests or writes; groups are kept in
// the project presentation file and every move goes through the Core.

export const KIND_OF_COMMAND = Object.freeze({clip: 'clip', audioClip: 'audio', phrase: 'phrase'});
export const COMMAND_OF_KIND = Object.freeze({clip: 'clip', audio: 'audioClip', phrase: 'phrase'});

export const keyOf = (kind, id) => `${kind}:${id}`;
export function parseKey(key) {
  const at = key.indexOf(':');
  return {kind: key.slice(0, at), id: key.slice(at + 1)};
}

// Every Clip, Audio Clip and vocal phrase in Timeline order (instrumental, vocal, then audio Tracks), with its row and
// its span in beats. `audioSpan(clip)` gives an Audio Clip's {start, duration} in beats.
export function materialOf(project, audioSpan) {
  const found = [];
  let row = 0;
  for (const track of project.tracks || []) {
    for (const clip of (project.clips || []).filter(item => item.track === track.id))
      found.push({key: keyOf('clip', clip.id), kind: 'clip', id: clip.id, track: track.id, row, start: clip.start, duration: clip.duration});
    row += 1;
  }
  for (const track of project.vocal_tracks || []) {
    for (const phrase of track.phrases)
      found.push({key: keyOf('phrase', phrase.id), kind: 'phrase', id: phrase.id, track: track.id, row, start: phrase.start, duration: phrase.duration});
    row += 1;
  }
  for (const track of project.audio_tracks || []) {
    for (const clip of (project.audio_clips || []).filter(item => item.track === track.id))
      found.push({key: keyOf('audio', clip.id), kind: 'audio', id: clip.id, track: track.id, row, ...audioSpan(clip)});
    row += 1;
  }
  return found;
}

export function groupOf(groups, key) {
  return Object.entries(groups || {}).find(([, group]) => group.members.includes(key))?.[0] ?? null;
}

export function expand(keys, groups, present) {
  const result = new Set(keys);
  for (const key of keys) {
    const id = groupOf(groups, key);
    for (const member of id ? groups[id].members : []) if (!present || present.has(member)) result.add(member);
  }
  return [...result];
}

export function toggle(selected, key, groups, present) {
  const unit = expand([key], groups, present);
  if (selected.includes(key)) return selected.filter(item => !unit.includes(item));
  return [...new Set([...selected, ...unit])];
}

// Shift-click: everything on the rows from the anchor's to the item's that overlaps the time from the earlier start
// to the later end of the two.
export function range(material, anchorKey, key) {
  const anchor = material.find(item => item.key === anchorKey), item = material.find(entry => entry.key === key);
  if (!anchor || !item) return item ? [item.key] : [];
  const top = Math.min(anchor.row, item.row), bottom = Math.max(anchor.row, item.row);
  const from = Math.min(anchor.start, item.start), to = Math.max(anchor.start + anchor.duration, item.start + item.duration);
  return material.filter(entry => entry.row >= top && entry.row <= bottom && entry.start < to - 1e-9 && entry.start + entry.duration > from + 1e-9)
    .map(entry => entry.key);
}

export const rectangle = (x0, y0, x1, y1) => ({left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1)});

export function marqueeHits(boxes, rect) {
  return boxes.filter(box => box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top).map(box => box.key);
}

const NOUNS = {clip: ['Clip', 'Clips'], audio: ['Audio Clip', 'Audio Clips'], phrase: ['vocal phrase', 'vocal phrases']};
export function describe(keys) {
  const counts = new Map();
  for (const key of keys) counts.set(parseKey(key).kind, (counts.get(parseKey(key).kind) || 0) + 1);
  const parts = [...counts].map(([kind, count]) => `${count} ${NOUNS[kind]?.[count === 1 ? 0 : 1] || kind}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'Nothing';
}

export function groupEdit(selected, id) {
  if (selected.length < 2) return null;
  return {[id]: {members: [...selected]}};
}
export function ungroupEdit(selected, groups) {
  const ids = [...new Set(selected.map(key => groupOf(groups, key)).filter(Boolean))];
  return ids.length ? Object.fromEntries(ids.map(id => [id, null])) : null;
}
export function isOneGroup(selected, groups, present) {
  const id = selected.length ? groupOf(groups, selected[0]) : null;
  if (!id) return false;
  const members = groups[id].members.filter(key => !present || present.has(key));
  return members.length === selected.length && members.every(key => selected.includes(key));
}
