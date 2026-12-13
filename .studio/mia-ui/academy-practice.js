// SPDX-License-Identifier: GPL-3.0-or-later
// The Academy's adaptive practice (issue 111): a pure, deterministic review scheduler over the lessons' own steps, and
// the browser-local skill record it reads and writes. No imports, no DOM, no audio, no storage and no clock: academy.js
// supplies the day and stores the record, and the checks run it in Node (tests/browser/verify-academy-practice.mjs).
//
// What is practised. Every imitate, by-ear and choose step of a lesson is one practice item, of one of three skills
// that are tracked apart (docs/roadmap/academy-a0.md section 9):
//   keys     finding keys: play a shown or named pattern (imitate, by-ear with cue 'name')
//   ear      aural reproduction: play what was heard, with nothing lit (by-ear by sound)
//   concept  recognising and naming what was heard (choose: higher or lower, which interval, major or minor...)
// Items come from the lessons, so practice follows their targets, keys and mappings and needs no content of its own.
//
// Guided versus independent. A lesson step finished in a lesson is guided practice: the hints were there a moment
// ago, so it never counts towards "learned" (in-lesson success shows practised, A0 section 9). Only a practice check
// counts as independent, and only when it was done without help: an imitation's first pass played cleanly from memory
// (the runner's `first`), or a by-ear or choose round with at least four in five questions right on the first try and
// nothing revealed. An item is learned when independent checks succeeded on two different days and the latest check
// succeeded; it is slipping when it was learned and its latest check did not. These are counts and dates, not
// probabilities or accuracies, and the schedule is a heuristic, stated as such, not a fitted memory model.
//
// Scheduling. A successful independent check on a due item moves it one gap further (1, 3, 7, 14, 30 days); an early
// success (not yet due) counts as evidence but does not move the gap. A miss moves it two gaps back and makes it due the
// next day, and the session offers to go over it again at once, with help. A guided lesson step makes a new item due the
// next day. Due dates are absolute days, so a missed day or a long break never deletes or downgrades anything: the items
// are simply due, the most overdue (relative to their gap) and the recently missed first, a session at a time.
//
// Sessions mix and vary. A session takes the due items by priority, fills free places with neighbours of the same
// lessons that are still being learned and with the learned items checked longest ago (older concepts come back), and
// interleaves them so that one lesson or one skill does not run in a block. An item already learned, or with an
// independent success on an earlier day, is checked in a key it was not learned in (transfer, from the keys every lesson
// is qualified in). Assistance is removed gradually: an imitation starts from memory (recall: a slip brings one hint
// layer back), but after a missed check it starts with every key outlined and fades again (fade), until it succeeds.

export const SKILLS = Object.freeze(['keys', 'ear', 'concept']);
export const SKILL_LABELS = Object.freeze({keys: 'Finding keys', ear: 'Playing what you hear', concept: 'Naming what you hear'});
// Gaps in days after each successful independent check on a due item (successive relearning; A0 section 9).
export const GAPS = Object.freeze([1, 3, 7, 14, 30]);
// Keys a transfer check may use: the roots every lesson's targets and answers are qualified in
// (verify-academy-orientation.mjs and verify-academy-combinations.mjs: C, G, D, B♭, A and F♯).
export const TRANSFER_ROOTS = Object.freeze([7, 2, 10, 9, 6, 0]);
export const SESSION_SIZE = 6;
// A by-ear or choose round in practice asks 3 or 4 questions; it is independent with at least 4 in 5 on the first try.
export const ROUND = Object.freeze({min: 3, max: 4, share: 0.8});
const KEEP = Object.freeze({guided: 6, checks: 12});
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ---- Days ------------------------------------------------------------------------------------------------------
// Days are the learner's calendar days as YYYY-MM-DD; arithmetic goes through day numbers (days since 1970-01-01).
export function dayNumber(day) {
  if (!DAY.test(day || '')) throw new TypeError(`not a day: ${day}`);
  const [y, m, d] = day.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}
export function dayString(number) {
  const date = new Date(number * 86400000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}
export const addDays = (day, n) => dayString(dayNumber(day) + n);
const between = (a, b) => dayNumber(b) - dayNumber(a);

// ---- Items -----------------------------------------------------------------------------------------------------
export function skillOf(step) {
  if (step.kind === 'imitate') return 'keys';
  if (step.kind === 'by-ear') return step.cue === 'name' ? 'keys' : 'ear';
  if (step.kind === 'choose') return 'concept';
  return null;
}
export const itemId = (lessonId, stepId) => `${lessonId}/${stepId}`;
// Every practice item of the validated lessons, in lesson order: {id, lesson, step, index, skill, order, root}.
// `root` is the key the item was learned in (the step's own root, or its lesson's).
export function catalogue(lessons) {
  const items = [];
  lessons.forEach((lesson, l) => lesson.steps.forEach((step, index) => {
    const skill = skillOf(step);
    if (skill) items.push({id: itemId(lesson.id, step.id), lesson, step, index, skill, order: l * 100 + index, root: step.tonal?.root ?? lesson.tonal.root});
  }));
  return items;
}

// ---- The skill record ------------------------------------------------------------------------------------------
// skills: {itemId: {v, guided: [day...], checks: [{day, ok, root, help, got?, of?}...], gap, due, lapses}}
//   v       the lesson version the latest evidence is from
//   guided  days of guided practice in a lesson (most recent last)
//   checks  practice checks: ok is an independent success; help means it was a guided go-over (never ok)
//   gap     index into GAPS for the next successful due check
//   due     the day the item is next due, or null
// Anything unrecognised is dropped: it is only a record of practice in this browser.
export function readSkills(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, r] of Object.entries(value)) {
    if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(id) || !r || typeof r !== 'object') continue;
    const guided = Array.isArray(r.guided) ? r.guided.filter(d => DAY.test(d)).slice(-KEEP.guided) : [];
    const checks = Array.isArray(r.checks) ? r.checks.filter(c => c && DAY.test(c.day) && typeof c.ok === 'boolean').slice(-KEEP.checks)
      .map(c => ({day: c.day, ok: c.ok, root: Number.isInteger(c.root) && c.root >= 0 && c.root < 12 ? c.root : null, help: Boolean(c.help),
        ...(Number.isInteger(c.got) && Number.isInteger(c.of) ? {got: c.got, of: c.of} : {})})) : [];
    out[id] = {v: Number.isInteger(r.v) ? r.v : 1, guided, checks, gap: Number.isInteger(r.gap) ? Math.max(0, Math.min(GAPS.length - 1, r.gap)) : 0,
      due: DAY.test(r.due || '') ? r.due : null, lapses: Number.isInteger(r.lapses) && r.lapses >= 0 ? r.lapses : 0};
  }
  return out;
}
const fresh = v => ({v, guided: [], checks: [], gap: 0, due: null, lapses: 0});

// A lesson step finished in a lesson: guided practice. A new item becomes due the next day.
export function recordGuided(skills, item, day) {
  const r = skills[item.id] ? {...skills[item.id]} : fresh(item.lesson.version);
  r.v = item.lesson.version;
  r.guided = [...r.guided.filter(d => d !== day), day].slice(-KEEP.guided);
  if (!r.due) r.due = addDays(day, 1);
  return {...skills, [item.id]: r};
}

// What a practice step's result says: {ok, help, got, of}. `mode` is how the item was asked (planned.mode).
export function outcomeOf(planned, result) {
  if (result.skipped) return null;
  if (planned.mode === 'help') return {ok: false, help: true};
  if (result.kind === 'imitate') return {ok: planned.mode === 'recall' && result.first === true, help: planned.mode !== 'recall'};
  const of = result.count || 0, got = result.firstTries || 0;
  return {ok: of > 0 && got >= Math.ceil(of * ROUND.share), help: false, got, of};
}

// A practice check. An independent success on a due item moves it one gap on (only once a day); an early success is
// recorded and leaves the schedule; a miss moves it two gaps back and makes it due tomorrow. A guided go-over (help) is
// recorded as practice and never moves the schedule.
export function recordCheck(skills, item, outcome, day, root) {
  if (!outcome) return skills;
  const r = skills[item.id] ? {...skills[item.id]} : fresh(item.lesson.version);
  r.v = item.lesson.version;
  const succeededToday = r.checks.some(c => c.day === day && c.ok);
  r.checks = [...r.checks, {day, ok: outcome.ok, root, help: Boolean(outcome.help), ...(outcome.of ? {got: outcome.got, of: outcome.of} : {})}].slice(-KEEP.checks);
  if (outcome.help) { if (!r.due) r.due = addDays(day, 1); return {...skills, [item.id]: r}; }
  if (outcome.ok) {
    const due = !r.due || between(r.due, day) >= 0;
    if (due && !succeededToday) { r.due = addDays(day, GAPS[r.gap]); r.gap = Math.min(GAPS.length - 1, r.gap + 1); }
    else if (!r.due) r.due = addDays(day, GAPS[r.gap]);
  } else {
    r.lapses++;
    r.gap = Math.max(0, r.gap - 2);
    r.due = addDays(day, 1);
  }
  return {...skills, [item.id]: r};
}

// ---- What the record shows -------------------------------------------------------------------------------------
const okDays = r => [...new Set(r.checks.filter(c => c.ok).map(c => c.day))];
const independent = r => r.checks.filter(c => !c.help);
// new | guided | learning | learned | slipping (see the header). Absence alone never changes it.
export function status(record) {
  if (!record) return 'new';
  const days = okDays(record), last = independent(record).at(-1);
  if (days.length >= 2) return last?.ok ? 'learned' : 'slipping';
  return days.length || independent(record).length ? 'learning' : 'guided';
}
export const isDue = (record, day) => Boolean(record?.due) && between(record.due, day) >= 0;
// Whether an item has succeeded independently in a key other than the one it was learned in.
export const transferred = (record, item) => Boolean(record?.checks.some(c => c.ok && c.root != null && c.root !== item.root));

// Per skill: counts of each status, how many are due, and how many succeeded in another key.
export function summary(skills, items, day) {
  const out = Object.fromEntries(SKILLS.map(s => [s, {items: 0, met: 0, guided: 0, learning: 0, learned: 0, slipping: 0, due: 0, transferred: 0}]));
  for (const item of items) {
    const r = skills[item.id], line = out[item.skill], st = status(r);
    line.items++;
    if (st === 'new') continue;
    line.met++; line[st]++;
    if (isDue(r, day)) line.due++;
    if (transferred(r, item)) line.transferred++;
  }
  return out;
}
// The weakest items met so far (slipping, then most lapses, then most recently missed), for the progress view.
export function weakest(skills, items, limit = 5) {
  return items.filter(i => skills[i.id] && (skills[i.id].lapses || status(skills[i.id]) === 'slipping'))
    .sort((a, b) => (status(skills[b.id]) === 'slipping') - (status(skills[a.id]) === 'slipping') || skills[b.id].lapses - skills[a.id].lapses || a.order - b.order)
    .slice(0, limit);
}

// ---- Planning a session ----------------------------------------------------------------------------------------
// A small deterministic generator, so a session is reproducible from its day and seed.
function lcg(seed) { const s = (Math.imul(seed >>> 0, 1664525) + 1013904223) >>> 0; return [s, s / 2 ** 32]; }
const lastMissed = r => independent(r).at(-1)?.ok === false;
// The key an item is checked in: its own for a first independent check, another (one it has not succeeded in, in the
// order of TRANSFER_ROOTS, starting at a seeded place) once it has succeeded independently on an earlier day.
export function checkRoot(item, record, day, seed = 0) {
  const earlier = (record?.checks || []).some(c => c.ok && c.day !== day);
  if (!earlier) return item.root;
  const used = new Set([item.root, ...record.checks.filter(c => c.ok && c.root != null).map(c => c.root)]);
  const start = (seed >>> 0) % TRANSFER_ROOTS.length;
  const order = [...TRANSFER_ROOTS.slice(start), ...TRANSFER_ROOTS.slice(0, start)].filter(r => r !== item.root);
  return order.find(r => !used.has(r)) ?? order[0];
}
// How an item is asked: an imitation from memory (recall), except right after a missed check: then once with every key
// outlined at first, fading (fade), and from memory again after that; questions as a short round.
const justMissed = r => { const c = r?.checks.at(-1); return Boolean(c && !c.ok && !c.help); };
export const modeOf = (item, record) => (item.step.kind === 'imitate' ? (justMissed(record) ? 'fade' : 'recall') : 'round');

// The session for `day`: [{item, reason, root, mode}], at most `size`. reason: due | review | neighbour.
// Free places are filled with neighbours and older items, so with nothing due the learner can still practise.
export function planSession(skills, items, day, {size = SESSION_SIZE, seed = 0} = {}) {
  const met = items.filter(i => skills[i.id]);
  const urgency = i => {
    const r = skills[i.id];
    return [lastMissed(r) ? 0 : 1, -(between(r.due, day) + 1) / GAPS[Math.max(0, r.gap - 1)], i.order];
  };
  const cmp = (a, b) => { const x = urgency(a), y = urgency(b); for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] - y[k]; return 0; };
  const due = met.filter(i => isDue(skills[i.id], day)).sort(cmp);
  const chosen = due.slice(0, size).map(i => ({item: i, reason: 'due'}));
  const taken = new Set(chosen.map(c => c.item.id));
  // Neighbours: items still being learned from the same lessons as the due ones (confusable material comes back mixed).
  const lessonsDue = new Set(chosen.map(c => c.item.lesson.id));
  const neighbours = met.filter(i => !taken.has(i.id) && lessonsDue.has(i.lesson.id) && status(skills[i.id]) !== 'learned')
    .sort((a, b) => (skills[a.id].due || '9').localeCompare(skills[b.id].due || '9') || a.order - b.order);
  for (const i of neighbours) { if (chosen.length >= size) break; chosen.push({item: i, reason: 'neighbour'}); taken.add(i.id); }
  // Older concepts: the items checked longest ago (learned ones first), so nothing met drops out of practice.
  const lastSeen = i => { const r = skills[i.id]; return [...r.checks.map(c => c.day), ...r.guided].sort().at(-1) || ''; };
  const older = met.filter(i => !taken.has(i.id))
    .sort((a, b) => (status(skills[b.id]) === 'learned') - (status(skills[a.id]) === 'learned') || lastSeen(a).localeCompare(lastSeen(b)) || a.order - b.order);
  for (const i of older) { if (chosen.length >= size) break; chosen.push({item: i, reason: 'review'}); taken.add(i.id); }
  // Interleave: never the same lesson twice in a row when another is left, and prefer a change of skill.
  const ordered = [];
  const left = [...chosen];
  while (left.length) {
    const prev = ordered.at(-1)?.item;
    let k = left.findIndex(c => !prev || (c.item.lesson.id !== prev.lesson.id && c.item.skill !== prev.skill));
    if (k < 0) k = left.findIndex(c => c.item.lesson.id !== prev.lesson.id);
    if (k < 0) k = 0;
    ordered.push(left.splice(k, 1)[0]);
  }
  let s = (seed ^ dayNumber(day)) >>> 0;
  return ordered.map(c => {
    [s] = lcg(s);
    const r = skills[c.item.id];
    return {...c, root: checkRoot(c.item, r, day, s), mode: modeOf(c.item, r)};
  });
}
// Going over missed items again at once, with help (never counted as independent).
export const helpSession = planned => planned.map(p => ({...p, reason: 'again', mode: 'help', root: p.item.root}));

// ---- A session as a lesson -------------------------------------------------------------------------------------
// The session is run by the same lesson runner: each planned item becomes one step of a lesson in the
// mia-academy-lesson/1 format (validated by academy-model.js validateLesson), in its own lesson's key, scale and lower
// row (with the check's root), its explanation copied, a round shortened to 3 or 4 questions and an imitation asked
// from memory (recall, repeat 1) or with help (fade, repeat 4: the last pass is the first one at no hint).
export const PRACTICE_ID = 'practice';
export function sessionLesson(planned, {title = 'Practice'} = {}) {
  const steps = [], texts = {};
  planned.forEach((p, n) => {
    const {lesson, step} = p.item;
    const id = `p${n + 1}-${step.id}`.slice(0, 64);
    const explain = `${id}.explain`;
    texts[explain] = lesson.texts[step.explain];
    const tonal = {root: p.root, scale: step.tonal?.scale ?? lesson.tonal.scale, lowerRow: step.tonal?.lowerRow ?? lesson.tonal.lowerRow};
    const out = {...JSON.parse(JSON.stringify(step)), id, explain, tonal, title: `${step.title || lesson.title} · ${lesson.title}`.slice(0, 80)};
    if (step.kind === 'imitate') {
      if (p.mode === 'recall') Object.assign(out, {hint: 'recall', repeat: 1});
      else Object.assign(out, {hint: 'fade', repeat: 4});
    } else out.count = Math.max(ROUND.min, Math.min(ROUND.max, step.pool.length));
    steps.push(out);
  });
  const hands = [...new Set(['right', ...planned.flatMap(p => p.item.lesson.tonal.hands)])];
  const first = planned[0]?.item.lesson;
  return {format: 'mia-academy-lesson/1', id: PRACTICE_ID, version: 1, title, summary: '', concept: PRACTICE_ID, requires: [],
    tonal: {root: planned[0]?.root ?? 0, scale: first?.tonal.scale ?? 'major', hands, lowerRow: first?.tonal.lowerRow ?? 'off',
      left: first?.tonal.left ?? 3, right: first?.tonal.right ?? 4},
    tempo: Math.min(...planned.map(p => p.item.lesson.tempo), 90), steps, texts};
}

// ---- Export and import -----------------------------------------------------------------------------------------
export const EXPORT_FORMAT = 'mia-academy-progress-export/1';
export const exportProgress = (progress, day) => ({format: EXPORT_FORMAT, exported: day, progress});
// The progress in an exported file, or a TypeError. `read` is academy-model.js readProgress (passed in: no imports).
export function importProgress(value, read) {
  if (!value || value.format !== EXPORT_FORMAT || !value.progress) throw new TypeError('this is not an exported Academy progress file');
  const progress = read(value.progress);
  return {...progress, skills: readSkills(value.progress.skills)};
}
