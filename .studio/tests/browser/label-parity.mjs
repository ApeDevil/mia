// SPDX-License-Identifier: GPL-3.0-or-later
// Browser position labels name the same bar and beat as the Core near display-rounding boundaries.
// Cases come from tests/fixtures/label-cases.json, which a Core test keeps equal to its own cases.
//   node .studio/tests/browser/label-parity.mjs
import {readFileSync} from 'node:fs';
import {timeMap} from '../../mia-ui/musical-time.js';

const cases = JSON.parse(readFileSync(new URL('../fixtures/label-cases.json', import.meta.url)));
const failures = cases.filter(c => {
  const map = timeMap({tempo: 120, meter: '4/4', time: {tempo: [{id: 'a', beat: 0, bpm: 120}],
    meter: c.meter || [{id: 'm0', beat: 0, numerator: 4, denominator: 4}], pickup: c.pickup}});
  const label = map.label(c.beat);
  c.label = label;
  return label.split('+')[0] !== c.bar_beat || label.endsWith('+1');
});
console.log(`${cases.length - failures.length} of ${cases.length} label cases match the Core`);
if (failures.length) { console.error(JSON.stringify(failures)); process.exit(1); }
