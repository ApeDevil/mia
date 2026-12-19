// SPDX-License-Identifier: GPL-3.0-or-later
export const TOOL_SHARES = Object.freeze({keyboard: 0.35, microphone: 0.5, beats: 0.4, bass: 0.4});
export const LAYOUT = Object.freeze({
  arrangementMin: 120, toolMin: 160, centerMin: 560,
  share: Object.freeze({min: 0.1, max: 0.9, step: 0.05, page: 0.2}),
  side: Object.freeze({inspector: Object.freeze({min: 190, max: 480, default: 298, cap: 0.33}),
    resources: Object.freeze({min: 170, max: 480, default: 240, cap: 0.34}),
    editor: Object.freeze({min: 140, max: 580, default: 260}),
    mixer: Object.freeze({min: 160, max: 720, default: 260}),
    sample: Object.freeze({min: 200, max: 900, default: 380}), step: 16, page: 64}),
});
const SIDE_COLLAPSE_ORDER = Object.freeze(['resources', 'inspector']);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const hundredth = value => Math.round(value * 100) / 100;

export function normalizeLayout(stored) {
  const shares = {};
  for (const tool of Object.keys(TOOL_SHARES)) {
    const value = Number(stored?.shares?.[tool]);
    if (Number.isFinite(value) && value >= LAYOUT.share.min && value <= LAYOUT.share.max) shares[tool] = value;
  }
  const focused = Object.hasOwn(TOOL_SHARES, stored?.focused) ? stored.focused : null;
  return {shares, focused};
}

export function arrangementShare(layout, tool, {open = true, collapsed = false} = {}) {
  if (!open || collapsed || !Object.hasOwn(TOOL_SHARES, tool)) return 1;
  if (layout.focused === tool) return 0;
  return layout.shares[tool] ?? TOOL_SHARES[tool];
}

export const withShare = (layout, tool, share) =>
  ({...layout, shares: {...layout.shares, [tool]: hundredth(clamp(share, LAYOUT.share.min, LAYOUT.share.max))}});

export function withReset(layout, tool) {
  const {[tool]: _dropped, ...shares} = layout.shares;
  return {shares, focused: layout.focused === tool ? null : layout.focused};
}

export const withFocus = (layout, tool, focused) => ({...layout, focused: focused ? tool : layout.focused === tool ? null : layout.focused});

export function toolHeight(share, available) {
  const space = Math.max(0, Math.floor(available));
  if (share >= 1) return {tool: 0, arrangement: space};
  if (share <= 0) return {tool: space, arrangement: 0};
  const floor = Math.min(LAYOUT.toolMin, space);
  const ceiling = Math.max(floor, space - LAYOUT.arrangementMin);
  const tool = Math.round(clamp(space * (1 - share), floor, ceiling));
  return {tool, arrangement: space - tool};
}

export const shareOf = (tool, available) =>
  hundredth(clamp(available > 0 ? 1 - tool / available : 1, LAYOUT.share.min, LAYOUT.share.max));

// `reverse`: the value grows against the screen direction, as for a panel after its separator.
export function stepValue(value, key, {min, max, step, page, reverse = false}) {
  const sign = reverse ? -1 : 1;
  const moves = {ArrowDown: step, ArrowRight: step, ArrowUp: -step, ArrowLeft: -step, PageDown: page, PageUp: -page};
  if (key === 'Home') return min;
  if (key === 'End') return max;
  if (!Object.hasOwn(moves, key)) return null;
  return clamp(value + sign * moves[key], min, max);
}

export function sideAreas(width, wanted, widths, kept = null) {
  const span = area => Math.min(clamp(widths[area] ?? LAYOUT.side[area].default, LAYOUT.side[area].min, LAYOUT.side[area].max),
    width * LAYOUT.side[area].cap);
  const shown = Object.fromEntries(SIDE_COLLAPSE_ORDER.map(area => [area, Boolean(wanted[area])]));
  const centre = () => width - SIDE_COLLAPSE_ORDER.reduce((sum, area) => sum + (shown[area] ? span(area) : 0), 0);
  const squeezed = [];
  for (const area of SIDE_COLLAPSE_ORDER.filter(area => area !== kept)) {
    if (centre() >= LAYOUT.centerMin) break;
    if (shown[area]) { shown[area] = false; squeezed.push(area); }
  }
  return {...shown, squeezed};
}
