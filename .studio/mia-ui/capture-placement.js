// SPDX-License-Identifier: GPL-3.0-or-later
// Where a microphone take recorded against the song belongs (#67), shared between Arrangement's creative dock and
// Sample Lab without a second registry: a page-local map from the take's source key (an unkept take's `take:N`, or a
// kept Recording's `asset:project:id:sha256`) to its placement. Nothing here is persisted or written to a project;
// the take's audio never changes. A placement is the explicit provenance of the capture:
//   {project, anchor (beat of the passage start), zero (take frame heard at the anchor, fractional), sampleRate,
//    pass: {index, start, end, at} (take frames placed, seconds after the anchor), label, offset (ms adjustment),
//    revision and timing (the composition the song was rendered from), source (what accompanied), compensation}
// Sample Lab reads it to place Audio to Melody notes where they were sung and to select the chosen pass.
const placements = new Map();

export const placementOf = key => placements.get(key) || null;
export function setPlacement(key, placement) {
  if (!key) return;
  if (placement) placements.set(key, Object.freeze({...placement, pass: placement.pass && Object.freeze({...placement.pass})}));
  else placements.delete(key);
}
// A take that becomes a kept Recording keeps its placement under the Recording's key.
export function movePlacement(from, to) {
  const value = placements.get(from);
  if (!value || !to) return;
  placements.delete(from);
  placements.set(to, value);
}
// The arrangement seconds of a frame of the take (or of an edited sequence aligned with it), given the seconds of the
// placement's anchor: frames before `zero` lie before the anchor.
export const secondsOfFrame = (placement, anchorSeconds, frame) => anchorSeconds + (frame - placement.zero) / placement.sampleRate;
