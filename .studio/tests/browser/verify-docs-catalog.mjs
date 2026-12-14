// SPDX-License-Identifier: GPL-3.0-or-later
// Docs mode (issue 130): the shared documentation mapping is complete and every documented element resolves.
//   node verify-docs-catalog.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../mia-ui');
const {DOCS, TARGETS, AREAS, docEntry} = await import(path.join(ui, 'docs-catalog.js'));
const problems = [];
const known = id => id === '@destination' || Boolean(DOCS[id]);

for (const [id, entry] of Object.entries(DOCS)) {
  if (!/^[a-z@][a-z0-9.-]*$/.test(id)) problems.push(`entry id ${id}`);
  if (!entry.title || typeof entry.title !== 'string') problems.push(`${id} has no title`);
  const text = [].concat(entry.text);
  if (!text.length || text.some(line => typeof line !== 'string' || !line.trim())) problems.push(`${id} has no text`);
  if (text.join(' ').length > 700) problems.push(`${id} is longer than a sheet should be`);
  for (const other of entry.see || []) if (!DOCS[other] || other === id) problems.push(`${id} sees ${other}`);
}
for (const [selector, id] of [...TARGETS, ...AREAS]) {
  if (!known(id)) problems.push(`target ${selector} names ${id}`);
  if (typeof selector !== 'string' || !selector.trim()) problems.push(`empty selector for ${id}`);
}
const authored = new Set();
for (const file of fs.readdirSync(ui).filter(name => /\.(js|html)$/.test(name) && !name.startsWith('docs-'))) {
  for (const match of fs.readFileSync(path.join(ui, file), 'utf8').matchAll(/data-doc(?:-area)?=\\?"([^"$\\]+)\\?"/g)) {
    authored.add(match[1]);
    if (!known(match[1])) problems.push(`${file} names ${match[1]}`);
  }
}
const reachable = new Set([...TARGETS, ...AREAS].map(([, id]) => id).concat([...authored]));
for (const entry of Object.values(DOCS)) for (const other of entry.see || []) reachable.add(other);
for (const id of Object.keys(DOCS)) {
  if (!reachable.has(id) && !id.startsWith('destination.') && id !== 'docs-mode') problems.push(`${id} is not reachable`);
}
const fallback = docEntry('no-such-entry');
if (fallback.title !== DOCS['docs-mode'].title) problems.push('an unknown entry does not fall back to Docs mode');
for (const destination of ['projects', 'studio', 'library', 'lab', 'academy', 'masters']) {
  if (!DOCS[`destination.${destination}`]) problems.push(`no documentation for ${destination}`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(JSON.stringify({entries: Object.keys(DOCS).length, targets: TARGETS.length, areas: AREAS.length, authored: authored.size}));
