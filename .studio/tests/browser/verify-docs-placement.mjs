// SPDX-License-Identifier: GPL-3.0-or-later
// Where a Docs mode explanation opens, without a browser: beside the element it explains, below first, then above,
// right and left, always inside the viewport and never over the element when there is room. Run:
//   node .studio/tests/browser/verify-docs-placement.mjs
import {GAP, MARGIN, isBroad, placeBeside, pointRect} from '../../mia-ui/docs-placement.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const viewport = {width: 1280, height: 900};
const size = {width: 360, height: 160};
const rect = (left, top, width, height) => ({left, top, right: left + width, bottom: top + height});
const overlaps = (spot, anchor) => spot.left < anchor.right && spot.left + size.width > anchor.left
  && spot.top < anchor.bottom && spot.top + size.height > anchor.top;
const inside = (spot, view = viewport, box = size) => spot.left >= MARGIN && spot.top >= MARGIN
  && spot.left + box.width <= view.width - MARGIN && spot.top + box.height <= view.height - MARGIN;

const search = rect(94, 168, 176, 36);
let spot = placeBeside(search, size, viewport);
check('a small control near the top opens below it, aligned with its left edge',
  spot.side === 'below' && spot.top === search.bottom + GAP && spot.left === search.left, JSON.stringify(spot));

const transport = rect(400, 860, 120, 30);
spot = placeBeside(transport, size, viewport);
check('a control at the bottom opens above it', spot.side === 'above' && spot.top + size.height === transport.top - GAP, JSON.stringify(spot));

const edge = rect(1240, 400, 30, 30);
spot = placeBeside(edge, size, viewport);
check('alignment is clamped into the viewport at the right edge', spot.side === 'below' && inside(spot), JSON.stringify(spot));

const tall = rect(600, 20, 40, 860);
spot = placeBeside(tall, size, viewport);
check('a tall element opens to its right', spot.side === 'right' && spot.left === tall.right + GAP && inside(spot), JSON.stringify(spot));

const tallRight = rect(1000, 20, 40, 860);
spot = placeBeside(tallRight, size, viewport);
check('a tall element near the right edge opens to its left', spot.side === 'left' && spot.left + size.width === tallRight.left - GAP, JSON.stringify(spot));

for (const [name, anchor] of Object.entries({search, transport, edge, tall, tallRight})) {
  const at = placeBeside(anchor, size, viewport);
  check(`${name}: inside the viewport and not over the element`, inside(at) && !overlaps(at, anchor), JSON.stringify(at));
}

const click = pointRect(700, 450);
spot = placeBeside(click, size, viewport);
check('a point opens just below the cursor', spot.side === 'below' && spot.top === 450 + GAP && spot.left === 700, JSON.stringify(spot));

const narrow = {width: 390, height: 844};
spot = placeBeside(rect(300, 100, 60, 30), size, narrow);
check('on a narrow viewport the explanation stays inside it', inside(spot, narrow), JSON.stringify(spot));

const huge = {width: 360, height: 2000};
spot = placeBeside(search, huge, viewport);
check('an explanation taller than the viewport is pinned to the top margin', !spot.fits && spot.top === MARGIN, JSON.stringify(spot));

check('a broad region is recognised', isBroad(rect(0, 0, 900, 300), viewport) && isBroad(rect(0, 0, 200, 400), viewport));
check('a control is not broad', !isBroad(search, viewport) && !isBroad(rect(1450, 480, 460, 36), {width: 1920, height: 1080}));

console.log(JSON.stringify({passed: results.length, results}, null, 2));
