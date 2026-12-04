// SPDX-License-Identifier: GPL-3.0-or-later
// One graphical breakpoint editor for Performance curves and Production automation lanes.
//
// The editor is a projection of Core state with a local staging area. Gestures (click to add, drag, arrow
// keys, numeric fields, Delete) change only the staged points; the committed curve stays visible as a dashed
// line until Apply sends one exact-revision Core transaction through the owner's `commit`. Escape or Cancel
// discards the staging; Ctrl+Z and Ctrl+Shift+Z step through staged gestures; once applied, the Core's own
// undo and redo (new validated revisions) take over. Values never leave the declared range: a gesture stops at
// the boundary of the plot, and a typed value outside the range is refused, not clamped.

const W = 480, H = 120, PAD = 8;
const SNAPS = [["0", "Off"], ["0.25", "1/16"], ["0.5", "1/8"], ["1", "Beat"], ["4", "Bar"]];

export function createCurveEditor({escape, commit, notice}) {
  const staged = new Map();   // key -> {committed, points, selected, history, future, snap}
  const specs = new Map();    // key -> last rendered spec
  let drag = null;

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const copy = points => points.map(p => ({beat: p.beat, value: p.value}));

  function entry(spec) {
    let item = staged.get(spec.key);
    const committed = copy(spec.points);
    if (!item || (!dirty(item) && !same(item.committed, committed))) {
      item = {committed, points: copy(committed), selected: item?.selected ?? null, history: [], future: [], snap: item?.snap ?? spec.snap ?? 0.25};
      staged.set(spec.key, item);
    }
    return item;
  }
  const dirty = item => !same(item.points, item.committed);

  // ---- Coordinates ----------------------------------------------------------------------------------------
  const span = (spec, item) => Math.max(spec.span || 0, ...item.points.map(p => p.beat), ...item.committed.map(p => p.beat), 1);
  const norm = (spec, v) => spec.log ? Math.log(v / spec.low) / Math.log(spec.high / spec.low) : (v - spec.low) / (spec.high - spec.low);
  const denorm = (spec, t) => spec.log ? spec.low * (spec.high / spec.low) ** t : spec.low + t * (spec.high - spec.low);
  const x = (spec, item, beat) => PAD + beat / span(spec, item) * (W - 2 * PAD);
  const y = (spec, v) => PAD + (1 - norm(spec, v)) * (H - 2 * PAD);
  const round = (spec, v) => Number(v.toFixed(spec.decimals ?? 2));

  function path(spec, item, points) {
    if (!points.length) return "";
    const end = span(spec, item);
    const all = [{beat: 0, value: points[0].value}, ...points, {beat: end, value: points.at(-1).value}];
    if (spec.interpolation === "step") {
      let d = `M${x(spec, item, 0).toFixed(1)},${y(spec, all[0].value).toFixed(1)}`;
      for (let i = 1; i < all.length; i++)
        d += `H${x(spec, item, all[i].beat).toFixed(1)}V${y(spec, all[i].value).toFixed(1)}`;
      return d;
    }
    return "M" + all.map(p => `${x(spec, item, p.beat).toFixed(1)},${y(spec, p.value).toFixed(1)}`).join("L");
  }

  function format(spec, value) { return `${round(spec, value)}${spec.unit ? " " + spec.unit : ""}`; }

  function markup(spec) {
    specs.set(spec.key, spec);
    const item = entry(spec);
    const changed = dirty(item);
    const zero = spec.low < 0 && spec.high > 0 && !spec.log ? `<line class="curve-zero" x1="${PAD}" x2="${W - PAD}" y1="${y(spec, 0)}" y2="${y(spec, 0)}"/>` : "";
    const beats = span(spec, item), grid = [];
    for (let b = 0; b <= beats; b += beats > 64 ? 16 : 4) grid.push(`<line class="curve-grid" x1="${x(spec, item, b)}" x2="${x(spec, item, b)}" y1="${PAD}" y2="${H - PAD}"/>`);
    const points = item.points.map((p, i) => `<circle class="curve-point ${i === item.selected ? "selected" : ""}" data-index="${i}" cx="${x(spec, item, p.beat).toFixed(1)}"
      cy="${y(spec, p.value).toFixed(1)}" r="${i === item.selected ? 6 : 5}" tabindex="${spec.disabled ? -1 : 0}" role="button"
      aria-label="Point ${i + 1} of ${item.points.length}: beat ${round(spec, p.beat)}, ${escape(format(spec, p.value))}"><title>Beat ${round(spec, p.beat)} · ${escape(format(spec, p.value))}</title></circle>`).join("");
    const selected = item.points[item.selected];
    const fields = selected && !spec.disabled ? `<label>Beat <input type="number" data-curve-field="beat" min="0" step="any" value="${round(spec, selected.beat)}"></label>
      <label>${escape(spec.valueLabel || "Value")} <span class="quiet">${escape(spec.unit || "")}</span><input type="number" data-curve-field="value" min="${spec.low}" max="${spec.high}" step="any" value="${round(spec, selected.value)}"></label>
      <button type="button" data-curve-command="remove" ${item.points.length > (spec.minimum ?? 1) ? "" : "disabled"}>Remove point</button>` : "";
    return `<div class="curve-editor ${changed ? "staged" : ""}" data-curve="${escape(spec.key)}">
      <svg class="curve-plot" viewBox="0 0 ${W} ${H}" role="group" aria-label="${escape(spec.label)}: ${item.points.length} points, ${escape(format(spec, spec.low))} to ${escape(format(spec, spec.high))}${changed ? ", unapplied changes" : ""}">
        <rect class="curve-area" x="${PAD}" y="${PAD}" width="${W - 2 * PAD}" height="${H - 2 * PAD}"/>${grid.join("")}${zero}
        ${changed ? `<path class="curve-line committed" d="${path(spec, item, item.committed)}"/>` : ""}
        <path class="curve-line" d="${path(spec, item, item.points)}"/>${points}</svg>
      <div class="curve-tools">
        <span class="quiet">${spec.disabled ? "Read only" : "Click to add · drag or arrow keys to move · Delete removes"}</span>
        ${spec.disabled ? "" : `<label>Snap <select data-curve-field="snap">${SNAPS.map(([v, l]) => `<option value="${v}" ${Number(v) === item.snap ? "selected" : ""}>${l}</option>`).join("")}</select></label>`}
        ${fields}
        ${changed ? `<span class="badge pending">Unapplied</span><button type="button" class="primary" data-curve-command="apply">Apply</button>
          <button type="button" data-curve-command="cancel">Cancel</button>` : ""}</div></div>`;
  }

  // ---- Staged gestures --------------------------------------------------------------------------------------
  function remember(item) { item.history.push(copy(item.points)); item.future = []; if (item.history.length > 200) item.history.shift(); }

  function snapBeat(item, beat) { return item.snap ? Math.round(beat / item.snap) * item.snap : Math.round(beat * 1000) / 1000; }

  // Keep the point between its neighbours so the order of breakpoints never changes during a gesture.
  function place(spec, item, index, beat, value) {
    const lo = index > 0 ? item.points[index - 1].beat : 0;
    const hi = index < item.points.length - 1 ? item.points[index + 1].beat : Infinity;
    const p = item.points[index];
    p.beat = Math.min(hi, Math.max(lo, Math.max(0, beat)));
    p.value = round(spec, Math.min(spec.high, Math.max(spec.low, value)));
  }

  function redraw(key, focus = true) {
    const node = document.querySelector(`.curve-editor[data-curve="${CSS.escape(key)}"]`);
    if (!node) return;
    const active = document.activeElement?.dataset?.curveField;
    node.outerHTML = markup(specs.get(key));
    const fresh = document.querySelector(`.curve-editor[data-curve="${CSS.escape(key)}"]`);
    const item = staged.get(key);
    if (active) fresh.querySelector(`[data-curve-field="${active}"]`)?.focus();
    else if (focus && item.selected != null) fresh.querySelector(`.curve-point[data-index="${item.selected}"]`)?.focus();
  }

  function locate(svg, event) {
    const box = svg.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width * W, (event.clientY - box.top) / box.height * H];
  }

  async function apply(key) {
    const item = staged.get(key);
    if (!dirty(item)) return;
    try {
      await commit(key, copy(item.points));
      item.committed = copy(item.points);
      item.history = []; item.future = [];
    } catch (error) { notice?.(error.message, true); }
  }

  function cancel(key) {
    const item = staged.get(key);
    item.points = copy(item.committed); item.history = []; item.future = []; item.selected = null;
    redraw(key, false);
  }

  const owned = target => {
    const node = target?.closest?.(".curve-editor");
    if (!node) return null;
    const key = node.dataset.curve, spec = specs.get(key);
    return spec && !spec.disabled ? {node, key, spec, item: staged.get(key)} : null;
  };

  document.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const hit = owned(event.target);
    if (!hit || !event.target.closest(".curve-plot")) return;
    const {key, spec, item} = hit;
    const svg = event.target.closest(".curve-plot");
    event.preventDefault();
    let index = event.target.classList.contains("curve-point") ? Number(event.target.dataset.index) : null;
    remember(item);
    if (index == null) {
      const [px, py] = locate(svg, event);
      const beat = snapBeat(item, Math.max(0, (px - PAD) / (W - 2 * PAD) * span(spec, item)));
      const value = round(spec, denorm(spec, Math.min(1, Math.max(0, 1 - (py - PAD) / (H - 2 * PAD)))));
      if (item.points.length >= (spec.maximum ?? 4096)) { item.history.pop(); return; }
      if (item.points.some(p => p.beat === beat)) { item.history.pop(); index = item.points.findIndex(p => p.beat === beat); }
      else {
        item.points.push({beat, value});
        item.points.sort((a, b) => a.beat - b.beat);
        index = item.points.findIndex(p => p.beat === beat);
      }
    }
    item.selected = index;
    drag = {key, svg, moved: false};
    svg.setPointerCapture?.(event.pointerId);
    redraw(key);
  });

  document.addEventListener("pointermove", event => {
    if (!drag) return;
    const spec = specs.get(drag.key), item = staged.get(drag.key);
    const svg = document.querySelector(`.curve-editor[data-curve="${CSS.escape(drag.key)}"] .curve-plot`);
    if (!svg) return;
    const [px, py] = locate(svg, event);
    const beat = snapBeat(item, (px - PAD) / (W - 2 * PAD) * span(spec, item));
    const value = denorm(spec, Math.min(1, Math.max(0, 1 - (py - PAD) / (H - 2 * PAD))));
    place(spec, item, item.selected, beat, value);
    drag.moved = true;
    redraw(drag.key);
  });

  const release = () => {
    if (!drag) return;
    const item = staged.get(drag.key);
    if (!drag.moved && same(item.history.at(-1), item.points)) item.history.pop();   // a plain selection is not a gesture
    drag = null;
  };
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", () => {
    if (!drag) return;
    const item = staged.get(drag.key);
    item.points = item.history.pop() || item.points;   // a cancelled drag restores the point
    const key = drag.key; drag = null; redraw(key);
  });

  document.addEventListener("keydown", event => {
    const hit = owned(event.target);
    if (!hit) return;
    const {key, spec, item} = hit;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "Escape") {
      if (dirty(item)) { event.preventDefault(); cancel(key); }
      return;
    }
    if (mod && event.key.toLowerCase() === "z" && (item.history.length || item.future.length)) {
      event.preventDefault();
      if (event.shiftKey) { if (item.future.length) { item.history.push(copy(item.points)); item.points = item.future.pop(); } }
      else if (item.history.length) { item.future.push(copy(item.points)); item.points = item.history.pop(); }
      if (item.selected != null && item.selected >= item.points.length) item.selected = item.points.length - 1;
      redraw(key);
      return;
    }
    if (event.key === "Enter" && dirty(item) && !event.target.matches("button")) { event.preventDefault(); apply(key); return; }
    if (!event.target.classList.contains("curve-point")) return;
    const index = Number(event.target.dataset.index);
    item.selected = index;
    const p = item.points[index];
    const coarse = event.shiftKey ? 10 : 1;
    const valueStep = spec.log ? null : (spec.step ?? (spec.high - spec.low) / 100);
    let beat = p.beat, value = p.value;
    if (event.key === "ArrowLeft") beat -= (item.snap || 0.25) * coarse;
    else if (event.key === "ArrowRight") beat += (item.snap || 0.25) * coarse;
    else if (event.key === "ArrowUp") value = spec.log ? value * 2 ** (coarse / 12) : value + valueStep * coarse;
    else if (event.key === "ArrowDown") value = spec.log ? value / 2 ** (coarse / 12) : value - valueStep * coarse;
    else if (["Delete", "Backspace"].includes(event.key)) {
      event.preventDefault();
      if (item.points.length <= (spec.minimum ?? 1)) return;
      remember(item);
      item.points.splice(index, 1);
      item.selected = Math.min(index, item.points.length - 1);
      redraw(key);
      return;
    } else return;
    event.preventDefault();
    remember(item);
    place(spec, item, index, beat, value);
    redraw(key);
  }, true);

  document.addEventListener("change", event => {
    const hit = owned(event.target);
    if (!hit || !event.target.dataset.curveField) return;
    const {key, spec, item} = hit;
    const field = event.target.dataset.curveField, raw = Number(event.target.value);
    if (field === "snap") { item.snap = raw; return; }
    if (item.selected == null || !Number.isFinite(raw)) return;
    if (field === "value" && (raw < spec.low || raw > spec.high)) {
      notice?.(`${raw} is outside ${spec.low} to ${spec.high} ${spec.unit || ""}; the value was not changed.`, true);
      redraw(key, false);
      return;
    }
    remember(item);
    const p = item.points[item.selected];
    if (field === "beat") {
      if (raw < 0 || item.points.some((q, i) => i !== item.selected && q.beat === raw)) { item.history.pop(); redraw(key, false); return; }
      p.beat = raw;
      item.points.sort((a, b) => a.beat - b.beat);
      item.selected = item.points.indexOf(p);
    } else p.value = raw;
    redraw(key, false);
  });

  document.addEventListener("click", event => {
    const hit = owned(event.target);
    const command = event.target.closest?.("[data-curve-command]")?.dataset.curveCommand;
    if (!hit || !command) return;
    const {key, item} = hit;
    if (command === "apply") apply(key);
    else if (command === "cancel") cancel(key);
    else if (command === "remove" && item.selected != null && item.points.length > (hit.spec.minimum ?? 1)) {
      remember(item);
      item.points.splice(item.selected, 1);
      item.selected = item.points.length ? Math.min(item.selected, item.points.length - 1) : null;
      redraw(key, false);
    }
  });

  return {markup, pending: () => [...staged.values()].some(dirty), discard: key => staged.delete(key)};
}
