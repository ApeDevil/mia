// SPDX-License-Identifier: GPL-3.0-or-later
export const GAP = 8;
export const MARGIN = 8;
const SIDES = ['below', 'above', 'right', 'left'];

const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));

export const pointRect = (x, y) => ({left: x, top: y, right: x, bottom: y});

export function isBroad(rect, viewport) {
  return rect.right - rect.left > viewport.width / 2 || rect.bottom - rect.top > viewport.height / 3;
}

function candidate(side, anchor, size, viewport) {
  const alongX = clamp(anchor.left, MARGIN, viewport.width - size.width - MARGIN);
  const alongY = clamp(anchor.top, MARGIN, viewport.height - size.height - MARGIN);
  const tallRoom = viewport.height - 2 * MARGIN - size.height;
  const place = {
    below: {left: alongX, top: anchor.bottom + GAP, room: viewport.height - MARGIN - anchor.bottom - GAP - size.height},
    above: {left: alongX, top: anchor.top - GAP - size.height, room: anchor.top - GAP - size.height - MARGIN},
    right: {left: anchor.right + GAP, top: alongY, room: Math.min(tallRoom, viewport.width - MARGIN - anchor.right - GAP - size.width)},
    left: {left: anchor.left - GAP - size.width, top: alongY, room: Math.min(tallRoom, anchor.left - GAP - size.width - MARGIN)},
  }[side];
  return {side, ...place};
}

export function placeBeside(anchor, size, viewport) {
  const options = SIDES.map(side => candidate(side, anchor, size, viewport));
  const fitting = options.find(option => option.room >= 0);
  const chosen = fitting || options.reduce((best, option) => option.room > best.room ? option : best);
  return {
    side: chosen.side,
    fits: Boolean(fitting),
    left: Math.round(clamp(chosen.left, MARGIN, viewport.width - size.width - MARGIN)),
    top: Math.round(clamp(chosen.top, MARGIN, viewport.height - size.height - MARGIN)),
  };
}
