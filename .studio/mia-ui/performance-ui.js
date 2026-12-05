// SPDX-License-Identifier: GPL-3.0-or-later
import {timeMap} from '/musical-time.js';
import {icon, preference, remember} from "/ui.js";
import {createCurveEditor} from "/curve-editor.js";

// Performances: authored interpretations of unchanged composition material. Every change is an exact-revision
// Core transaction; this module only stages forms and shows what the Core reports (applicability, realization).
const MARKS = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"];
const ARTICULATIONS = ["legato", "tenuto", "portato", "staccato", "staccatissimo", "accent", "marcato"];
const LABEL = {"timing.onset": "Onset", "timing.gate": "Gate", "dynamics.level": "Dynamics", "dynamics.curve": "Level curve", "articulation": "Articulation",
  "vocal.breathiness": "Breath", "vocal.tension": "Tension", "pitch.vibrato": "Vibrato"};
const OUTCOME = {applied: "good", approximated: "warning", invalid: "error", unsupported: "error", unresolved: "historical",
  unqualified: "warning", changed: "warning", historical: "historical", superseded: "historical", inactive: "historical"};
const TARGET = {"pattern-event": "Every placement", occurrence: "This placement", clip: "Whole Clip", section: "Section", span: "Span",
  "vocal-phrase": "Vocal phrase", "vocal-note": "Vocal note"};

export function createPerformanceUI({escape, op, redraw, notice, editor}) {
  const statuses = new Map();   // revision:performance -> performance_status result
  const views = new Map();      // revision:performance -> performance_view occurrences by clip:event
  const pending = new Set();
  const suggestions = new Map(); // revision:target -> inspected Performance Proposal
  const performed = new Map();   // revision:performance -> whole performance_view (lanes)
  let showLanes = preference("performance-lanes", false);
  let boundProject = null, busy = false, current = null;
  // Graphical curve editing: staged locally, one directive_edit on Apply (the same editor as Production lanes).
  const curves = createCurveEditor({escape, notice, commit: async (curveKey, points) => {
    const [, performance, directive] = curveKey.split("|");
    const d = selected(current.project)?.directives.find(item => item.id === directive);
    const field = d.parameter === "dynamics.curve" ? "db" : "value";
    await transact(current, "directive_edit", {performance_id: performance, directive_id: directive,
      changes: {value: {...d.value, points: points.map(p => ({beat: p.beat, [field]: p.value}))}}});
    await redraw();
  }});

  const selected = p => (p.performances || []).find(item => item.id === p.selected_performance) || null;
  const key = (detail, id) => detail.revision + ":" + id;

  function bind(detail) {
    if (detail.project.id === boundProject) return;
    boundProject = detail.project.id;
    statuses.clear(); views.clear(); pending.clear(); suggestions.clear(); performed.clear();
  }

  // Fetch derived reports once per exact revision; the redraw shows them when they arrive.
  function load(detail, id) {
    const k = key(detail, id);
    if (statuses.has(k) || pending.has(k)) return;
    pending.add(k);
    Promise.all([
      op("performance_status", {project_id: detail.project.id, performance_id: id, revision: detail.revision}),
      op("performance_view", {project_id: detail.project.id, performance_id: id, revision: detail.revision}),
    ]).then(([status, view]) => {
      statuses.set(k, status);
      views.set(k, new Map(view.occurrences.map(o => [o.clip + ":" + o.event, o])));
      performed.set(k, view);
      if (boundProject === detail.project.id) redraw("selection");
    }).catch(error => notice(error.message, true)).finally(() => pending.delete(k));
  }

  const value = d => {
    const v = d.value;
    if (d.parameter === "timing.onset") return [v.beats ? `${v.beats > 0 ? "+" : ""}${v.beats} beats` : "", v.ms ? `${v.ms > 0 ? "+" : ""}${v.ms} ms` : ""].filter(Boolean).join(" ");
    if (d.parameter === "timing.gate") return `× ${v.factor}`;
    if (d.parameter === "dynamics.curve") return v.points.map(point => `${point.db > 0 ? "+" : ""}${point.db} dB @${point.beat}`).join(" → ");
    if (d.parameter === "vocal.breathiness" || d.parameter === "vocal.tension") return v.points.map(point => `${point.value > 0 ? "+" : ""}${point.value} @${point.beat}`).join(" → ");
    if (d.parameter === "pitch.vibrato") return v.length_percent ? `${v.depth_cents} cents, ${v.period_ms} ms, ${v.length_percent}%` : "none";
    if (d.parameter === "dynamics.level") return v.mark || (v.db != null ? `${v.db > 0 ? "+" : ""}${v.db} dB` : `${v.steps > 0 ? "+" : ""}${v.steps} velocity`);
    return v.name;
  };

  // ---- Toolbar: which Performance production renders, and creating one -------------------------------
  function toolbar(detail) {
    const p = detail.project;
    if (p.schema_version !== 2) return "";
    bind(detail);
    const current = p.selected_performance || "neutral";
    const choices = [["neutral", "Neutral (as written)"], ...(p.performances || []).map(item => [item.id, item.name])];
    const choice = ([id, name]) => `<option value="${escape(id)}" ${id === current ? "selected" : ""}>${escape(name)}</option>`;
    const active = selected(p);
    return `<span class="toolbar-divider"></span><label class="performance-select" title="The Performance that production renders">
      ${icon("expression")}<span class="sr-only">Performance</span>
      <select id="performance-select" aria-label="Performance rendered by production" ${detail.protected ? "disabled" : ""}>${choices.map(choice).join("")}</select></label>
      ${active ? `<button type="button" class="icon-button" data-action="performance" data-value="lanes" aria-pressed="${showLanes}" title="Show dynamics, timing and articulation lanes" aria-label="Expression lanes">${icon("expression")}</button>` : ""}
      ${detail.protected ? "" : `<details class="toolbar-menu performance-menu"><summary class="icon-button" title="Performance actions" aria-label="Performance actions">${icon("add")}</summary>
        <div class="toolbar-popover" role="group" aria-label="Performance actions">
        <form class="tools" data-performance-form="performance_create"><label>New Performance <input name="name" maxlength="100" required placeholder="Name"></label><button>Create</button></form>
        ${active ? `<form class="tools" data-performance-form="performance_duplicate"><label>Copy of ${escape(active.name)} <input name="name" maxlength="100" value="${escape(active.name + " copy")}"></label><button>${icon("duplicate")} Duplicate</button></form>
        <form class="tools" data-performance-form="performance_edit"><label>Rename <input name="name" maxlength="100" required value="${escape(active.name)}"></label><button>Rename</button></form>
        <button type="button" data-action="performance" data-value="remove">${icon("delete")} Remove ${escape(active.name)}</button>` : ""}
        <p class="quiet">Composition stays unchanged. Selecting a Performance is saved and decides what the next render plays.</p></div></details>`}`;
  }

  // ---- Expression lanes: what the selected Performance plays, beside each Track ----------------------
  const ARTICULATION_GLYPH = {staccato: "·", staccatissimo: "ˈ", accent: ">", marcato: "^", tenuto: "–", portato: "⌒", legato: "◡"};
  const DB_TOP = 12, DB_BOTTOM = -36;
  const dbY = db => 100 * (DB_TOP - db) / (DB_TOP - DB_BOTTOM);

  function laneRow(detail, track, percent) {
    const p = detail.project, active = selected(p);
    if (!showLanes || !active || p.schema_version !== 2) return "";
    load(detail, active.id);
    const view = performed.get(key(detail, active.id));
    if (!view) return `<div class="arrange-row expression-row"><div class="track-head expression-head"><small>Expression</small></div><div class="track-lane expression-lane"><small class="quiet">Loading…</small></div></div>`;
    const beats = p.beats;
    let svg = "", marks = "", label = "";
    if (track.phrases) {
      // Sung phrases: dyn (dB), breath and tension curves from the realized expression.
      const shapes = view.vocal?.[track.id] || {};
      const scale = {dyn: v => dbY(v / 10), brec: v => 50 - v / 2.2, tenc: v => 50 - v / 2.2};
      for (const phrase of track.phrases) {
        for (const [abbr, knots] of Object.entries(shapes[phrase.id]?.curves || {}))
          svg += `<polyline class="lane-curve ${abbr}" points="${knots.map(([x, y]) => `${phrase.start + x / 480},${scale[abbr](y).toFixed(2)}`).join(" ")}"><title>${abbr}</title></polyline>`;
        for (const [noteId, change] of Object.entries(shapes[phrase.id]?.notes || {})) {
          const note = phrase.melody?.notes.find(n => n.id === noteId);
          if (note && change.position != null && change.position !== note.beat * 480)
            marks += `<span class="lane-shift" style="--from:${percent(phrase.start + note.beat)}%;--to:${percent(phrase.start + change.position / 480)}%" title="Sung onset moved"></span>`;
          if (change.vibrato) marks += `<span class="lane-glyph" style="--at:${percent(phrase.start + (note?.beat || 0))}%" title="Vibrato ${change.vibrato.depth} cents">∿</span>`;
        }
      }
      label = "Level · breath · tension";
    } else {
      const rows = view.occurrences.filter(o => o.track === track.id);
      for (const o of rows) {
        const authored = 100 - 100 * o.authored.velocity / 127, played = 100 - 100 * (o.velocity_hd ?? o.velocity) / 127;
        svg += `<line class="lane-authored" x1="${o.authored.beat}" x2="${o.authored.beat + o.authored.duration}" y1="${authored}" y2="${authored}"/>`;
        svg += `<line class="lane-velocity ${o.velocity !== o.authored.velocity ? "changed" : ""}" x1="${o.beat}" x2="${o.beat}" y1="100" y2="${played}"/>`;
        if (o.beat !== o.authored.beat || o.offset_ms)
          marks += `<span class="lane-shift" style="--from:${percent(o.authored.beat)}%;--to:${percent(timeMap(p).beats(timeMap(p).seconds(o.beat) + o.offset_ms / 1000))}%" title="Onset ${o.offset_ms ? o.offset_ms + " ms" : ""}"></span>`;
        if (o.articulation) marks += `<span class="lane-glyph" style="--at:${percent(o.beat)}%" title="${escape(o.articulation)}${o.keyswitch == null ? " (approximated)" : ""}">${ARTICULATION_GLYPH[o.articulation] || "•"}</span>`;
      }
      const gain = view.gain?.[track.id];
      if (gain?.length) svg += `<polyline class="lane-curve dyn" points="${[[0, 0], ...gain, [beats, 0]].map(([b, d]) => `${b},${dbY(d).toFixed(2)}`).join(" ")}"><title>Level curve</title></polyline>`;
      label = "Velocity · timing · level";
    }
    return `<div class="arrange-row expression-row" data-expression-track="${escape(track.id)}"><div class="track-head expression-head" title="${label}">${label}</div>
      <div class="track-lane expression-lane" aria-label="${escape(active.name)} expression for ${escape(track.name)}">
      <svg viewBox="0 0 ${beats} 100" preserveAspectRatio="none" aria-hidden="true"><line class="lane-zero" x1="0" x2="${beats}" y1="${dbY(0)}" y2="${dbY(0)}"/>${svg}</svg>${marks}</div></div>`;
  }

  // ---- Arrangement: mark Clips that the selected Performance shapes --------------------------------
  function clipMark(detail, clip) {
    const active = selected(detail.project);
    if (!active) return "";
    const count = active.directives.filter(d => d.target.clip === clip.id).length;
    return count ? `<i class="performance-mark" title="${count} expression ${count === 1 ? "directive" : "directives"} in ${escape(active.name)}" aria-hidden="true">${icon("expression")}</i>` : "";
  }
  const clipLabel = (detail, clip) => {
    const active = selected(detail.project);
    const count = active ? active.directives.filter(d => d.target.clip === clip.id).length : 0;
    return count ? ` · ${count} in ${active.name}` : "";
  };

  // ---- Inspector: directives that reach the selection, their realization, and authoring --------------
  function targets(detail) {
    const {p, clip, pattern, event} = editor().state(detail);
    const context = editor().selection.context;
    const section = p.sections[editor().selection.section];
    if (context === "event" && event && clip) return [
      {kind: "occurrence", clip: clip.id, event: event.id},
      {kind: "pattern-event", pattern: pattern.id, pattern_revision: pattern.revision, event: event.id}];
    if (context === "event" && event) return [{kind: "pattern-event", pattern: pattern.id, pattern_revision: pattern.revision, event: event.id}];
    if (context === "clip" && clip) return [{kind: "clip", clip: clip.id}];
    if (context === "section" && section) return [{kind: "section", section: section.id}];
    if (context === "phrase") {
      const {phrase: id, vocalNote, track} = editor().selection;
      const phrase = (p.vocal_tracks || []).find(t => t.id === track)?.phrases.find(item => item.id === id);
      if (!phrase || phrase.delivery !== "sung") return [];   // Only sung DiffSinger phrases realize expression.
      const aim = {kind: "vocal-phrase", track, phrase: id};
      return vocalNote ? [{kind: "vocal-note", track, phrase: id, note: vocalNote}, aim] : [aim];
    }
    return [];
  }

  function reaches(directive, detail) {
    const {clip, pattern, event} = editor().state(detail);
    const context = editor().selection.context;
    const t = directive.target;
    const section = detail.project.sections[editor().selection.section];
    if (context === "section") return t.kind === "section" && t.section === section?.id;
    if (context === "phrase") return t.phrase === editor().selection.phrase && (t.kind === "vocal-phrase" || !editor().selection.vocalNote || t.note === editor().selection.vocalNote);
    if (context === "clip") return t.clip === clip?.id;
    if (context === "event") return (t.kind === "occurrence" && t.clip === clip?.id && t.event === event?.id) ||
      (t.kind === "pattern-event" && t.pattern === pattern?.id && t.event === event?.id) || (t.kind === "clip" && t.clip === clip?.id);
    return false;
  }

  function comparison(detail, id) {
    const {clip, event} = editor().state(detail);
    if (editor().selection.context !== "event" || !clip || !event) return "";
    const row = views.get(key(detail, id))?.get(clip.id + ":" + event.id);
    if (!row) return "";
    const changed = (a, b) => a !== b ? "changed" : "";
    const line = (label, authored, performed) => `<tr class="${changed(authored, performed)}"><th scope="row">${label}</th><td>${escape(authored)}</td><td>${escape(performed)}</td></tr>`;
    return `<table class="performed-compare"><caption>This placement, authored and performed</caption>
      <thead><tr><th></th><th scope="col">Authored</th><th scope="col">Performed</th></tr></thead><tbody>
      ${line("Beat", row.authored.beat, row.beat)}${line("Offset", "0 ms", row.offset_ms + " ms")}
      ${line("Gate", row.authored.duration, row.duration)}${line("Velocity", row.authored.velocity, row.velocity_hd ?? row.velocity)}
      ${line("Articulation", "none", row.articulation || "none")}${row.lane ? line("Lane", 0, row.lane) : ""}</tbody></table>`;
  }

  function authoring(detail, aims) {
    if (!aims.length || detail.protected) return "";
    const scope = aims.length > 1 ? `<label>Applies to <select name="scope">${aims.map((aim, i) =>
      `<option value="${i}">${TARGET[aim.kind]}</option>`).join("")}</select></label>` : `<input type="hidden" name="scope" value="0">`;
    const form = (parameter, fields, label) => `<form class="tools performance-form" data-performance-form="directive_add" data-parameter="${parameter}">${scope}${fields}<button>${label}</button></form>`;
    if (aims[0].kind.startsWith("vocal")) return `<details class="performance-author"><summary>${icon("add")} Add expression</summary>
      ${form("vocal.level", `<label>Level dB <input type="number" name="db" value="-3" min="-24" max="12" step="0.5" required></label>`, "Change level")}
      ${form("vocal.breathiness", `<label>Breath <input type="number" name="amount" value="30" min="-100" max="100" step="5" required></label>`, "Set breath")}
      ${form("vocal.tension", `<label>Tension <input type="number" name="amount" value="20" min="-100" max="100" step="5" required></label>`, "Set tension")}
      ${form("pitch.vibrato", `<label>Vibrato depth cents <input type="number" name="depth" value="35" min="0" max="200" step="5" required></label>
        <label>Period ms <input type="number" name="period" value="175" min="5" max="500" step="5" required></label>
        <label>Length % <input type="number" name="length" value="60" min="0" max="100" step="5" required></label>`, "Set vibrato")}
      ${form("timing.onset", `<label>Onset ms <input type="number" name="ms" value="-20" min="-500" max="500" step="1" required></label>`, "Shift onset")}
      ${form("timing.gate", `<label>Gate × <input type="number" name="factor" value="0.9" min="0.05" max="4" step="0.05" required></label>`, "Change gate")}
      <small class="quiet">Sung on the 480-tick grid by DiffSinger. A retained take stays selected for the written phrase; a phrase this Performance changes is sung again.</small>
      </details>`;
    return `<details class="performance-author"><summary>${icon("add")} Add expression</summary>
      ${form("dynamics.level", `<label>Dynamic <select name="mark">${MARKS.map(m => `<option ${m === "mf" ? "selected" : ""}>${m}</option>`).join("")}</select></label>`, "Set dynamic")}
      ${form("dynamics.db", `<label>Level change dB <input type="number" name="db" value="3" min="-24" max="12" step="0.5" required></label>`, "Change level")}
      ${form("timing.onset", `<label>Onset ms <input type="number" name="ms" value="-10" min="-500" max="500" step="1" required></label>`, "Shift onset")}
      ${form("timing.gate", `<label>Gate × <input type="number" name="factor" value="0.8" min="0.05" max="4" step="0.05" required></label>`, "Change gate")}
      ${form("articulation", `<label>Articulation <select name="name">${ARTICULATIONS.map(a => `<option>${a}</option>`).join("")}</select></label>`, "Articulate")}
      ${["clip", "section"].includes(aims[0].kind) ? `<form class="tools performance-form" data-performance-form="directive_add" data-parameter="dynamics.curve">
        <input type="hidden" name="scope" value="0"><label>Level from dB <input type="number" name="from" value="0" min="-36" max="12" step="0.5" required></label>
        <label>to dB <input type="number" name="to" value="-6" min="-36" max="12" step="0.5" required></label><button>Shape level</button>
        <small class="quiet">Gain before Track effects: level only, timbre unchanged.</small></form>` : ""}
      </details>`;
  }

  function inspector(detail) {
    const p = detail.project;
    if (p.schema_version !== 2) return "";
    bind(detail);
    current = detail;
    const aims = targets(detail);
    if (!aims.length) return "";
    const active = selected(p);
    if (!active) return `<section class="performance-panel"><h3>${icon("expression")} Performance</h3>
      <p class="quiet">Neutral plays the score exactly as written. Create or select a Performance in the toolbar to shape this material without changing it.</p></section>`;
    load(detail, active.id);
    const status = statuses.get(key(detail, active.id));
    const report = new Map((status?.directives || []).map(d => [d.directive, d]));
    const rows = active.directives.filter(d => reaches(d, detail)).map(d => {
      const r = report.get(d.id);
      const state = r ? (r.applicability === "current" || r.applicability === "followed" ? r.outcome : r.applicability) : "checking";
      const reasons = r ? [r.detail, ...r.reasons].filter(Boolean).join(" · ") : "";
      return `<li class="directive-row"><span><strong>${LABEL[d.parameter]}</strong> ${escape(value(d))}
        <small>${TARGET[d.target.kind]}${d.provenance.source === "agent" ? " · by " + escape(d.provenance.agent) : d.provenance.source === "proposal" ? " · from a Proposal" : ""}</small></span>
        <span class="badge ${OUTCOME[state] || ""}" title="${escape(reasons)}">${escape(state)}</span>
        ${detail.protected ? "" : `${r?.applicability === "changed" ? `<button type="button" data-action="performance" data-value="reconfirm:${escape(d.id)}" title="Apply to the Clip's current Pattern revision">Reconfirm</button>` : ""}
        <button type="button" class="icon-button" data-action="performance" data-value="directive_remove:${escape(d.id)}" title="Remove directive" aria-label="Remove ${LABEL[d.parameter]} directive">${icon("delete")}</button>`}
        ${d.value.points ? curveEditor(d, active, detail) : ""}</li>`;
    }).join("");
    const errors = status?.errors?.length ? `<p class="notice-inline error">${icon("error")} This Performance cannot be rendered: ${escape(status.errors[0])}${status.errors.length > 1 ? ` (and ${status.errors.length - 1} more)` : ""}</p>` : "";
    return `<section class="performance-panel"><h3>${icon("expression")} ${escape(active.name)}</h3>${errors}
      ${rows ? `<ul class="directive-list">${rows}</ul>` : `<p class="quiet">No expression reaches this selection; it plays as written.</p>`}
      ${comparison(detail, active.id)}${authoring(detail, aims)}${suggest(detail, aims)}</section>`;
  }

  // Curve points in the shared graphical editor: keyboard-operable, numeric fields for the selected point,
  // staged until Apply sends one exact-revision directive_edit.
  function curveEditor(d, active, detail) {
    const level = d.parameter === "dynamics.curve";
    const field = level ? "db" : "value";
    let length = null;
    try { length = ["clip", "section"].includes(d.target.kind) ? span(detail, d.target) : null; } catch { length = null; }
    return `<details class="curve-edit" ${detail.protected ? "" : "open"}><summary>${level ? "Level curve" : LABEL[d.parameter] + " curve"}</summary>
      ${curves.markup({key: `perf|${active.id}|${d.id}`, label: LABEL[d.parameter], unit: level ? "dB" : "",
        valueLabel: level ? "Level" : "Amount", low: level ? -36 : -100, high: level ? 12 : 100, step: level ? 0.5 : 1,
        span: length, points: d.value.points.map(p => ({beat: p.beat, value: p[field]})), minimum: 1,
        disabled: detail.protected || d.provenance.source === "proposal"})}
      <small class="quiet">Beats count from the start of the target; the first and last values hold outside the points.</small></details>`;
  }

  // ---- Performance Proposals: inert alternatives that only add directives -------------------------------
  const PROPOSABLE = ["clip", "section", "span", "vocal-phrase"];
  const aimKey = (detail, aim) => detail.revision + ":" + JSON.stringify(aim);

  function suggest(detail, aims) {
    const aim = aims.find(a => PROPOSABLE.includes(a.kind));
    if (!aim || detail.protected) return "";
    const inspected = suggestions.get(aimKey(detail, aim));
    if (!inspected) return `<form class="tools performance-form proposal-request" data-performance-form="proposal_generate">
      <button>${icon("expression")} Suggest expression</button>
      <small class="quiet">Rule-based alternatives for this ${TARGET[aim.kind].toLowerCase()}. Nothing changes until you apply one.</small></form>`;
    const record = inspected.proposal, state = inspected.applicability.state;
    const offered = record.alternatives.filter(a => a.status === "offered");
    const preview = id => {
      const p = inspected.previews[id];
      if (!p) return `<button type="button" data-action="performance" data-value="preview:${record.id}:${id}">Render preview</button>`;
      if (p.state === "running") return `<span class="badge">Rendering…</span> <button type="button" data-action="performance" data-value="refresh:${record.id}">Refresh</button>`;
      if (p.state === "failed") return `<span class="badge error">Preview failed</span> <small>${escape(p.error)}</small>`;
      const src = "/audio?" + new URLSearchParams({project: record.project_id, proposal_preview: record.id, alternative: id});
      return `<audio controls preload="none" src="${escape(src)}"></audio>`;
    };
    const rows = record.alternatives.map(a => `<li class="proposal-alternative">
      <strong>${escape(a.style)}</strong> <small>${escape(a.rationale)}</small>
      ${a.status === "excluded" ? `<small class="quiet">Excluded: ${escape(a.reason)}</small>` :
        `<small>${a.directives.map(d => `${LABEL[d.parameter]} ${escape(value(d))}`).join(" · ")}</small><span class="tools">${preview(a.id)}</span>`}</li>`).join("");
    const into = record.scope.performance_id ? (detail.project.performances || []).find(p => p.id === record.scope.performance_id)?.name || "the chosen Performance" : "a new Performance";
    const label = {open: "Open", stale: "Stale: the project changed", applied: "Applied", rejected: "Rejected", withdrawn: "Withdrawn"}[state];
    const decide = state === "open" && offered.length ? `<form class="decision-form" data-performance-form="proposal_decide" data-proposal="${record.id}">
      <label>Alternative <select name="alternative">${offered.map(a => `<option value="${a.id}">${escape(a.style)}</option>`).join("")}</select></label>
      <label>Decided by <input name="decided_by" value="${escape(preference("decided-by", ""))}" maxlength="120" required></label>
      <label class="choice"><input type="checkbox" name="confirm" required> I listened and choose to apply it</label>
      <div class="tools"><button name="intent" value="apply">Apply as one revision</button><button name="intent" value="reject" formnovalidate>Reject</button></div></form>` : "";
    return `<section class="performance-proposal"><h4><span class="badge proposal">Proposal · not applied</span> ${escape(label)}</h4>
      <p class="quiet">${escape(record.rationale)} Applying one adds its directives to ${escape(into)} and selects it; Patterns, Clips and Events stay unchanged.</p>
      <div class="tools"><span>Original</span>${preview("original")}</div>
      <ul class="directive-list">${rows}</ul>${decide}</section>`;
  }

  // ---- Commands --------------------------------------------------------------------------------------
  async function transact(detail, action, args) {
    if (busy) throw new Error("Wait for the current edit to finish.");
    busy = true;
    try { return await op(action, {project_id: detail.project.id, revision: detail.revision, ...args}); }
    finally { busy = false; }
  }

  async function select(element, detail) {
    try { await transact(detail, "performance_select", {performance_id: element.value}); }
    catch (error) { notice(error.message, true); }
    await redraw();
  }

  async function command(value, detail) {
    const active = selected(detail.project);
    const [name, id] = value.split(":");
    if (name === "remove" && active) {
      await transact(detail, "performance_remove", {performance_id: active.id});
      notice(`Removed ${active.name}. Undo restores it with its ${active.directives.length} directives.`);
    } else if (name === "directive_remove" && active) {
      await transact(detail, "directive_remove", {performance_id: active.id, directive_id: id});
    } else if (name === "lanes") {
      showLanes = !showLanes;
      remember("performance-lanes", showLanes);
    } else if (name === "preview") {
      const [, proposal, alternative] = value.split(":");
      await op("proposal_preview", {project_id: detail.project.id, proposal_id: proposal, alternative_id: alternative});
      await refresh(detail, proposal);
    } else if (name === "refresh") {
      await refresh(detail, id);
    } else if (name === "reconfirm" && active) {
      await transact(detail, "directive_edit", {performance_id: active.id, directive_id: id, changes: {reconfirm: true}});
    }
    await redraw();
  }

  // Length in beats of a curve target, so a two-point curve spans it exactly.
  function span(detail, target) {
    const p = detail.project;
    if (target.kind === "clip") return p.clips.find(c => c.id === target.clip).duration;
    const section = p.sections.find(item => item.id === target.section);
    return section.end - section.start;
  }

  async function refresh(detail, proposal) {
    const inspected = await op("proposal_inspect", {project_id: detail.project.id, proposal_id: proposal});
    for (const [k, item] of suggestions) if (item.proposal.id === proposal) suggestions.set(k, inspected);
  }

  async function submit(form, detail, submitter) {
    const values = Object.fromEntries(new FormData(form));
    const action = form.dataset.performanceForm;
    const active = selected(detail.project);
    if (action === "performance_create") {
      const created = await transact(detail, "performance_create", {name: values.name.trim()});
      // A new Performance is selected so that authoring continues in it; the user can switch back to Neutral.
      await op("performance_select", {project_id: detail.project.id, revision: created.revision, performance_id: created.changed.id});
    } else if (action === "performance_duplicate") {
      const copy = await transact(detail, "performance_duplicate", {performance_id: active.id, name: values.name.trim() || null});
      await op("performance_select", {project_id: detail.project.id, revision: copy.revision, performance_id: copy.changed.id});
    } else if (action === "performance_edit") {
      await transact(detail, "performance_edit", {performance_id: active.id, changes: {name: values.name.trim()}});
    } else if (action === "proposal_generate") {
      const aim = targets(detail).find(a => PROPOSABLE.includes(a.kind));
      const args = {project_id: detail.project.id, revision: detail.revision, target: aim};
      if (active) args.performance_id = active.id;
      suggestions.set(aimKey(detail, aim), await op("performance_proposal_generate", args));
    } else if (action === "proposal_decide") {
      const intent = submitter?.value || "apply";
      const decision = {decided_by: values.decided_by, channel: "browser", human_confirmed: Boolean(values.confirm)};
      if (!decision.decided_by) throw new Error("Enter who is deciding.");
      remember("decided-by", decision.decided_by);
      if (intent === "reject") await op("proposal_reject", {project_id: detail.project.id, proposal_id: form.dataset.proposal, decision});
      else await op("proposal_apply", {project_id: detail.project.id, proposal_id: form.dataset.proposal, alternative_id: values.alternative,
        revision: detail.revision, decision});
      await refresh(detail, form.dataset.proposal);
    } else if (action === "directive_add") {
      const target = targets(detail)[Number(values.scope || 0)];
      const parameter = form.dataset.parameter;
      let payload = {
        "dynamics.level": ["dynamics.level", {mark: values.mark}],
        "dynamics.db": ["dynamics.level", {db: Number(values.db)}],
        "timing.onset": ["timing.onset", {ms: Number(values.ms)}],
        "timing.gate": ["timing.gate", {factor: Number(values.factor)}],
        "articulation": ["articulation", {name: values.name}],
        "vocal.level": ["dynamics.curve", {points: [{beat: 0, db: Number(values.db)}]}],
        "vocal.breathiness": ["vocal.breathiness", {points: [{beat: 0, value: Number(values.amount)}]}],
        "vocal.tension": ["vocal.tension", {points: [{beat: 0, value: Number(values.amount)}]}],
        "pitch.vibrato": ["pitch.vibrato", {depth_cents: Number(values.depth), period_ms: Number(values.period), length_percent: Number(values.length)}],
        "dynamics.curve": () => ["dynamics.curve", {points: [{beat: 0, db: Number(values.from)}, {beat: span(detail, target), db: Number(values.to)}]}],
      }[parameter];
      if (typeof payload === "function") payload = payload();
      await transact(detail, "directive_add", {performance_id: active.id,
        directive: {target, parameter: payload[0], value: payload[1], provenance: {source: "human"}}});
    }
    await redraw();
  }

  return {toolbar, inspector, clipMark, clipLabel, laneRow, select, command, submit};
}
