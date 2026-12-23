// SPDX-License-Identifier: GPL-3.0-or-later
export const KEPT_NAME_LENGTH = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function keptCollection({preference, format, list, material, prefix, thing, limit, validate}) {
  const itemsOf = kept => kept[list];
  function entryOf(value) {
    if (typeof value?.id !== 'string' || typeof value.name !== 'string' || !value.name || !DAY.test(value.day || '')) return null;
    if (typeof value.origin?.lesson !== 'string' || typeof value.origin.title !== 'string' || typeof value.origin.step !== 'string') return null;
    try {
      return {id: value.id, name: value.name.slice(0, KEPT_NAME_LENGTH), day: value.day, [material]: validate(value[material]),
        origin: {lesson: value.origin.lesson, title: value.origin.title, step: value.origin.step}};
    } catch { return null; }
  }
  function read(value) {
    if (value?.format !== format || !Array.isArray(value[list])) return {format, next: 1, [list]: []};
    const items = value[list].map(entryOf).filter(Boolean).slice(0, limit);
    return {format, next: Number.isInteger(value.next) && value.next > 0 ? value.next : items.length + 1, [list]: items};
  }
  function keep(kept, {name, lesson, step, ...content}, day) {
    if (itemsOf(kept).length >= limit) throw new RangeError(`The collection holds ${limit} ${thing}s; remove one in the Lab first`);
    const entry = entryOf({id: `${prefix}-${kept.next}`, name: String(name || '').trim() || thing[0].toUpperCase() + thing.slice(1), day, [material]: content[material],
      origin: {lesson: lesson.id, title: lesson.title, step}});
    if (!entry) throw new TypeError(`This ${thing} cannot be kept`);
    return {format, next: kept.next + 1, [list]: [entry, ...itemsOf(kept)]};
  }
  const remove = (kept, id) => ({...kept, [list]: itemsOf(kept).filter(item => item.id !== id)});
  return Object.freeze({preference, itemsOf, read, keep, remove});
}
