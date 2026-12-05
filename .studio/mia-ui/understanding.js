// SPDX-License-Identifier: GPL-3.0-or-later
// Musical Intelligence in Studio: contextual Understanding, related material, Alternatives,
// an optional arrangement overlay and the Review Realization panel. Every result is a shared Core
// Observation or Proposal; this module only presents them. Nothing here writes the score except
// an explicit, revision-checked proposal_apply.
import {json, preference, remember} from "/ui.js";

const METHODS = ["key-candidates", "register", "melodic-intervals", "rhythm-profile", "harmonic-function", "cadence-candidates", "voice-leading"];
const CATEGORY = {
  authored: "Authored", measured: "Measured", derived: "Derived", estimated: "Estimated",
  interpretation: "Interpretation", proposal: "Proposal", decision: "Decision",
};
const STATUS = {
  ok: "Result", no_qualifying_result: "No qualifying result", not_applicable: "Not applicable",
  insufficient_evidence: "Insufficient evidence", ambiguous: "Ambiguous", unsupported: "Unsupported",
  unavailable: "Unavailable",
};
const CURRENCY = {
  current: "Current", stale: "Historical", unverified: "Unverified (unknown)", unresolved: "Unresolved",
};
// A stale Observation is historical evidence, not a fault; unverified is unknown, not negative.
const currencyClass = status => ({current: "good", stale: "historical", unverified: "", unresolved: "warning"})[status] ?? "";

export function createUnderstanding({escape, op, redraw, notice, editor}) {
  const state = detail => editor().state(detail);
  const results = new Map();     // scope key -> {revision, items:[ObservationResult], currency}
  const related = new Map();     // pattern placement key -> {revision, result, clip}
  const proposals = new Map();   // pattern id:revision -> inspected Proposal
  const creative = new Map();    // proposal id -> {pattern: id:revision it was generated from, inspected}
  const open = {};               // disclosure state survives redraws, but is not persisted
  let boundProject = null;
  // Every result above belongs to one project; switching projects forgets them rather than showing them elsewhere.
  const bind = detail => {
    const id = detail?.project?.id;
    if (id === boundProject) return;
    boundProject = id;
    results.clear(); related.clear(); proposals.clear(); creative.clear();
    realizationResult = evidenceResult = storageResult = annotationResult = null;
  };
  let overlay = false, realizationResult = null, evidenceResult = null, storageResult = null, annotationResult = null, scales = null, busy = false;
  const short = sha => sha ? sha.slice(0, 12) : "none";
  const btn = (label, command, value = "", extra = "") =>
    `<button type="button" data-action="understanding" data-value="${escape(command + (value ? ":" + value : ""))}" ${extra}>${label}</button>`;
  const disclosure = (key, summary, body, cls = "") =>
    `<details class="understanding ${cls}" data-disclosure="${escape(key)}" ${open[key] ? "open" : ""}><summary>${summary}</summary>${body}</details>`;
  document.addEventListener("toggle", event => {
    const key = event.target?.dataset?.disclosure;
    if (key) open[key] = event.target.open;
  }, true);

  // ---- Scope of the current Studio selection --------------------------------------------------
  function placement(detail) {
    const {p, clip, pattern} = state(detail);
    if (clip) return clip;
    if (!pattern) return null;
    return p.clips?.find(c => c.pattern === pattern.id && c.pattern_revision === pattern.revision) || null;
  }

  function scopeOf(detail) {
    const {p} = state(detail);
    if (p.schema_version !== 2) return {key: "project", scope: {}, label: "Whole arrangement"};
    const tracks = [...p.tracks, ...(p.vocal_tracks || []), ...(p.audio_tracks || [])];
    const name = id => tracks.find(t => t.id === id)?.name || id;
    const context = editor().selection.context;
    if (context === "section" && p.sections[editor().selection.section]) {
      const section = p.sections[editor().selection.section];
      return {key: "section:" + section.id, scope: {section: section.id}, label: "Section " + section.name};
    }
    if (["clip", "pattern", "event"].includes(context)) {
      const clip = placement(detail);
      if (!clip) return {key: null, label: "This Pattern revision is not placed on a Track", scope: null};
      return {key: `clip:${clip.id}:${clip.start}:${clip.duration}:${clip.track}`,
              scope: {tracks: [clip.track], beats: [clip.start, clip.start + clip.duration]},
              label: `${name(clip.track)} · beats ${clip.start}–${clip.start + clip.duration}`, clip};
    }
    if (editor().selection.track && tracks.some(t => t.id === editor().selection.track) && context === "track")
      return {key: "track:" + editor().selection.track, scope: {tracks: [editor().selection.track]}, label: "Track " + name(editor().selection.track)};
    return {key: "project", scope: {}, label: "Whole arrangement"};
  }

  // ---- Presentation of Observations ---------------------------------------------------------------
  function currencyLabel(entry, detail) {
    if (entry.currency) {
      const c = entry.currency;
      return c.status === "current"
        ? `<span class="badge good">Current at ${short(c.revision)}</span>`
        : `<span class="badge ${currencyClass(c.status)}">${CURRENCY[c.status]}: ${escape(c.changed.join(", ") || c.reason || "")}</span>`;
    }
    if (entry.revision === detail.revision) return `<span class="badge good">Current revision</span>`;
    return `<span class="badge historical">Historical: computed from an earlier revision</span> ${btn("Check what changed", "currency")}`;
  }

  function summary(observation, p) {
    const r = observation.result;
    if (observation.status !== "ok" || !r) return escape(observation.reason || STATUS[observation.status]);
    const id = observation.method.id;
    if (id === "key-candidates") {
      const [first, second] = r.candidates;
      return `${escape(first.key)} (correlation ${first.correlation.toFixed(2)})${second ? `, then ${escape(second.key)} (${second.correlation.toFixed(2)})` : ""}` +
        (r.authored?.text ? ` · authored “${escape(r.authored.text)}”${r.authored.rank ? ` ranks ${r.authored.rank}` : " is not parsed"}` : "");
    }
    if (id === "register") {
      const o = r.overall;
      return o ? `MIDI ${o.lowest}–${o.highest}, median ${o.median}` : "No pitched notes";
    }
    if (id === "melodic-intervals") {
      const steps = Object.values(r.tracks || {}).flatMap(t => t.steps || []);
      const leaps = steps.filter(s => Math.abs(s.semitones) > 2).length;
      return `${steps.length} successive intervals · ${steps.length - leaps} steps or repeats · ${leaps} leaps`;
    }
    if (id === "rhythm-profile") {
      const tracks = Object.values(r.tracks || {});
      const onsets = tracks.reduce((n, t) => n + t.onsets, 0), syncopated = tracks.reduce((n, t) => n + t.syncopated_onsets, 0);
      return `${onsets} onsets in ${r.meter} · ${syncopated} syncopated`;
    }
    if (id === "harmonic-function") {
      const readings = (r.spans || []).filter(s => s.readings?.length).map(s => s.readings[0].numeral + (s.readings[0].third === "absent" ? " (no third)" : ""));
      return `${escape(r.keys?.[0]?.key || "")} · ${escape(readings.slice(0, 12).join(" ") || "no readings")}${readings.length > 12 ? " …" : ""}` +
        ` · ${r.counts?.unexplained || 0} unexplained in this tradition` +
        (r.modulation_candidates?.length ? ` · ${r.modulation_candidates.length} modulation candidates` : "");
    }
    if (id === "cadence-candidates")
      return (r.cadences || []).slice(0, 6).map(c => `${escape(c.cadence)} at beat ${escape(String(c.end))} (${escape(c.key)})`).join(" · ") || "No cadence candidates";
    if (id === "voice-leading")
      return `${(r.order_high_to_low || []).length} voices · ${r.differences_total} differences from convention (not errors)` +
        (r.not_separated?.length ? ` · ${r.not_separated.length} Tracks not separable into voices` : "");
    return "See the evidence below";
  }

  function observationMarkup(item, p) {
    const o = item.observation;
    return `<div class="observation" data-method="${escape(o.method.id)}">
      <div class="observation-head"><strong>${escape(o.method.id)}</strong>
        <span class="epistemic ${escape(o.category)}">${CATEGORY[o.category]}</span><span class="badge">${STATUS[o.status]}</span></div>
      <p>${summary(o, p)}</p>
      ${o.score ? `<small>${escape(o.score.meaning)}. Not a probability; comparable ${escape(o.score.comparable.toLowerCase())}.</small>` : ""}
      ${o.assumptions.length ? `<small>Assumes: ${o.assumptions.map(escape).join("; ")}</small>` : ""}
      <details><summary>Evidence</summary>${json({id: o.id, source: o.source, scope: o.scope, parameters: o.parameters, result: o.result})}</details>
      <div class="tools">${item.pinned ? '<span class="badge good">Kept as evidence</span>' : btn("Keep as evidence", "pin", o.id)}</div></div>`;
  }

  function sourceLine(detail) {
    return `<p class="quiet understanding-source">Source: creative r${detail.project.revision} · <code>${short(detail.revision)}</code></p>`;
  }

  function understandingBody(detail) {
    const target = scopeOf(detail);
    if (!target.key) return `<p class="quiet">${escape(target.label)}.</p>`;
    const entry = results.get(target.key);
    const p = detail.project;
    return `${sourceLine(detail)}<p class="quiet">Scope: ${escape(target.label)}</p>
      ${entry ? `<p>Computed from <code>${short(entry.revision)}</code> ${currencyLabel(entry, detail)}</p>` +
        entry.items.map(item => observationMarkup(item, p)).join("") : ""}
      <div class="tools">${btn(entry ? "Analyse again" : "Analyse selection", "analyse")}</div>
      <p class="quiet">Estimates rank hypotheses about the authored score. They are not judgements of quality.</p>`;
  }

  function inspector(detail) {
    bind(detail);
    if (["phrase", "audioClip"].includes(editor().selection.context)) return "";
    if (detail.project.schema_version !== 2 && !detail.project.tracks?.length) return "";
    return disclosure("understanding", "Understanding", `<div id="understanding-body">${understandingBody(detail)}</div>`);
  }

  // ---- Editor: related material and alternatives ---------------------------------------------
  function relatedMarkup(detail) {
    const clip = placement(detail);
    const {pattern} = state(detail);
    if (!pattern) return "";
    if (!clip) return `<p class="quiet">Place this Pattern revision on a Track to find related material in context.</p>`;
    const key = `${clip.id}:${pattern.id}:${pattern.revision}`;
    const entry = related.get(key);
    const p = detail.project;
    const name = id => [...p.tracks, ...(p.vocal_tracks || [])].find(t => t.id === id)?.name || id;
    let body = "";
    if (entry) {
      const o = entry.result.observation, r = o.result;
      body = `<p>Query: ${r ? r.query.points : 0} notes as placed at beat ${clip.start} · computed from <code>${short(entry.revision)}</code>
        ${entry.revision === detail.revision ? '<span class="badge good">Current revision</span>' : '<span class="badge historical">Historical: computed from an earlier revision</span>'}
        <span class="epistemic ${escape(o.category)}">${CATEGORY[o.category]}</span></p>`;
      if (o.status !== "ok") body += `<p class="quiet">${escape(o.reason || STATUS[o.status])}</p>`;
      else {
        const matches = r.matches.filter(m => !m.overlaps_query);
        body += `<p class="quiet">${matches.length} related passages${r.truncated ? " (truncated)" : ""}${r.query.trivial ? " · the query is trivial (repeated pitch or rhythm)" : ""}.</p>
          <ol class="related-list">${matches.slice(0, 40).map(m => {
            const target = m.occurrences.find(ref => ref.kind === "pattern-event")?.clip;
            const shift = m.transposition ? ` · ${m.transposition > 0 ? "+" : ""}${m.transposition} semitones` :
              m.scale_step_shift ? ` · ${m.scale_step_shift > 0 ? "+" : ""}${m.scale_step_shift} scale steps` : "";
            return `<li><span><strong>${escape(m.relationship)}</strong>${escape(shift)}${m.time_scale !== 1 ? ` · ×${m.time_scale} time` : ""}
              <small>${escape(name(m.track))} · beats ${m.start}–${m.end} · ${m.matched}/${m.of} notes · ${escape(m.reuse)}</small></span>
              ${target ? `<button type="button" data-action="composition" data-command="clip" data-value="${escape(target)}">Select</button>` : ""}</li>`;
          }).join("")}</ol>`;
      }
    }
    return `<div class="tools">${btn(entry ? "Find related material again" : "Find related material", "related")}
      ${entry ? btn(overlay ? "Hide arrangement overlay" : "Show on arrangement", "overlay") : ""}</div>${body}`;
  }

  function staff(events, length) {
    // The musical content itself: a compact pitch-time plot of the original or an alternative.
    if (!events?.length) return "";
    const keys = events.map(e => e.key), low = Math.min(...keys), spread = Math.max(8, Math.max(...keys) - low);
    const end = Math.max(length, ...events.map(e => e.beat + e.duration));
    return `<svg class="event-miniature proposal-staff" viewBox="0 0 1000 40" preserveAspectRatio="none" role="img"
      aria-label="${escape(events.map(e => e.key + " at beat " + e.beat).join(", "))}">
      <path d="${events.map(e => `M${(1000 * e.beat / end).toFixed(2)} ${(35 - 30 * (e.key - low) / spread).toFixed(2)}h${Math.max(4, 1000 * e.duration / end).toFixed(2)}`).join(" ")}"/></svg>`;
  }

  function alternativesForm(detail, pattern) {
    const notes = pattern.events.filter(e => e.kind === "note");
    if (notes.length < 2) return `<p class="quiet">Alternatives need at least two pitched notes in this Pattern revision.</p>`;
    if (!scales) return `<div class="tools">${btn("Offer alternatives…", "alternatives")}</div>`;
    const tonic = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
    const check = (name, label, input = "") => `<label class="choice"><input type="checkbox" name="${name}" ${["chromatic", "inversion", "retrograde"].includes(name) ? "checked" : ""}> ${label}${input}</label>`;
    const number = (name, value, min, max, step = 1) => ` <input type="number" name="${name}" value="${value}" min="${min}" max="${max}" step="${step}" aria-label="${name}">`;
    return `<form class="alternatives-form" data-understanding-form="proposal">
      <fieldset><legend>Transformations of the ${notes.length} notes</legend>
        ${check("chromatic", "Chromatic transposition, semitones", number("semitones", 5, -48, 48))}
        ${check("diatonic", "Diatonic transposition, scale steps", number("steps", 1, -28, 28))}
        ${check("inversion", "Inversion around the first note")}
        ${check("retrograde", "Retrograde")}
        ${check("augmentation", "Augmentation ×2")}
        ${check("diminution", "Diminution ×½")}
        ${check("displacement", "Rhythmic displacement, beats", number("beats", 0.5, -16, 16, 0.25))}</fieldset>
      <fieldset><legend>Constraints</legend>
        <label>Scale <select name="tonic"><option value="">No scale constraint</option>${tonic.map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select>
        <select name="scale">${scales.map(s => `<option>${escape(s)}</option>`).join("")}</select></label>
        <label>Lowest key${number("low", 0, 0, 127)}</label><label>Highest key${number("high", 127, 0, 127)}</label>
        <label>Largest extent, beats${number("duration", pattern.duration, 0.25, 256, 0.25)}</label></fieldset>
      <label>Application <select name="mode"><option value="family">Derive a new Pattern; nothing existing changes</option>
        <option value="revision">New revision of this Pattern on its Clips</option></select></label>
      <button>Generate alternatives</button>
      <p class="quiet">Alternatives are inert until you apply one. They are variations, not improvements.</p></form>`;
  }

  function decisionMarkup(detail, inspected) {
    const record = inspected.proposal, state_ = inspected.applicability;
    const offered = record.alternatives.filter(a => a.status === "offered");
    const decisions = inspected.decisions.map(d => `<li>${escape(d.kind)} by ${escape(d.attestation?.decided_by || "")} via ${escape(d.attestation?.channel || "")}${d.alternative ? " · " + escape(d.alternative) : ""}</li>`).join("");
    return `${state_.state === "open" && offered.length && !detail.protected ? `<form class="decision-form" data-understanding-form="decision" data-proposal="${escape(record.id)}">
        <label>Alternative <select name="alternative">${offered.map(a => `<option value="${escape(a.id)}">${escape(a.id)}${a.style ? " · " + escape(a.style) : ""}</option>`).join("")}</select></label>
        <label>Decided by <input name="decided_by" value="${escape(preference("decided-by", ""))}" maxlength="120" required></label>
        <label class="choice"><input type="checkbox" name="confirm" required> I reviewed this alternative and choose to apply it</label>
        <div class="tools"><button name="intent" value="apply">Apply as one revision</button><button name="intent" value="reject" formnovalidate>Reject Proposal</button></div>
        <small>Decisions are recorded locally with the name you enter; Mia does not authenticate it.</small></form>` : ""}
      ${decisions ? `<ul class="decisions">${decisions}</ul>` : ""}`;
  }

  function previewButtons(record, inspected, id) {
    const p = inspected.previews[id];
    if (!p) return btn("Render preview", "preview", `${record.id}:${id}`);
    if (p.state === "running") return `<span class="badge">Rendering preview…</span> ${btn("Refresh", "inspect", record.id)}`;
    if (p.state === "failed") return `<span class="badge error">Preview failed</span> <small>${escape(p.error)}</small>`;
    const src = "/audio?" + new URLSearchParams({project: record.project_id, proposal_preview: record.id, alternative: id});
    return `<audio controls preload="none" src="${escape(src)}"></audio><small>Rendered in a detached copy · ${p.passed ? "technical checks passed" : "technical checks did not pass"}</small>`;
  }

  // Harmonization and bass-line Proposals (0.11): progression, non-chord tones, style, range, constraints, diff.
  function creativeMarkup(detail, inspected) {
    const record = inspected.proposal, state_ = inspected.applicability;
    const what = record.scope.kind === "harmonization" ? "Harmonization" : "Bass line";
    const status = {open: "Open", stale: "Stale: the project changed after generation", applied: "Applied", rejected: "Rejected", withdrawn: "Withdrawn"}[state_.state];
    const alternative = a => `<div class="alternative" data-alternative="${escape(a.id)}">
      <h4>${escape(a.id)}${a.style ? " · " + escape(a.style) : ""}</h4><p>${escape(a.rationale || "")}</p>
      ${a.progression ? `<p class="progression">${a.progression.map(s => `<span title="${escape(s.function)} · beats ${s.start}–${s.end}">${escape(s.numeral)} <small>${escape(s.symbol)}</small></span>`).join(" · ")}</p>` : ""}
      ${a.non_chord_tones?.length ? `<small>${a.non_chord_tones.reduce((n, s) => n + s.notes.length, 0)} melody notes are non-chord tones under this progression</small>` : ""}
      ${a.range ? `<small>Range MIDI ${a.range.lowest}–${a.range.highest} (${escape(a.range.entry)})${a.range.outside_practical ? ` · ${a.range.outside_practical} outside the practical range` : ""}</small>` : ""}
      ${(a.warnings || []).map(w => `<small class="warning">${escape(w)}</small>`).join("")}
      ${a.status === "excluded" ? `<p class="quiet">Excluded: ${escape(a.reason)}</p>` : `
      <ul class="constraints">${(a.constraints || []).map(c => `<li>${c.passed ? "Meets" : "Fails"} ${escape(c.name)}: ${escape(c.detail)}</li>`).join("") || "<li>No constraints requested</li>"}</ul>
      <details><summary>Predicted change (${a.predicted.diff.length})</summary><ul>${a.predicted.diff.slice(0, 60).map(d => `<li>${escape(d.type.replaceAll("_", " "))} · ${escape(d.id || "")}</li>`).join("")}</ul>
        <small>Predicted revision <code>${short(a.predicted.revision)}</code></small></details>
      <div class="tools">${previewButtons(record, inspected, a.id)}</div>`}</div>`;
    return `<section class="proposal" data-proposal="${escape(record.id)}">
      <p>${what} Proposal <code>${short(record.id)}</code> from r${record.source.project_revision}
        <span class="badge ${state_.state === "stale" ? "historical" : ""}">${escape(status)}</span> <span class="badge proposal">Proposal · not applied</span></p>
      <p class="quiet">${escape(record.rationale)}</p>
      ${(record.notes || []).length ? `<ul class="quiet">${record.notes.map(n => `<li>${escape(n)}</li>`).join("")}</ul>` : ""}
      ${record.alternatives.map(alternative).join("")}${decisionMarkup(detail, inspected)}</section>`;
  }

  function creativeForms(detail, pattern) {
    if (detail.protected) return "";
    const instruments = (detail.project.instruments || []).map(i => `<option value="${escape(i.id)}">${escape(i.name || i.id)}</option>`).join("");
    if (!instruments) return `<p class="quiet">Harmonize and Bass line need an Instrument for the new Track.</p>`;
    const notes = pattern.events.filter(e => e.kind === "note");
    const placed = placement(detail);
    const harmonize = notes.length >= 2 && placed ? `<form class="alternatives-form" data-understanding-form="harmonize">
      <fieldset><legend>Harmonize this melody</legend>
        <label>Key <input name="key" placeholder="${escape(detail.project.key || "From key candidates")}" maxlength="40"></label>
        <label>Harmonic rhythm <select name="rhythm"><option value="bar">One chord per bar</option><option value="half-bar">Two per bar</option></select></label>
        <label>Complexity <select name="complexity"><option value="triads">Triads</option><option value="sevenths" selected>Sevenths</option><option value="chromatic">Secondary, mixture and chromatic</option></select></label>
        <label>Instrument <select name="instrument">${instruments}</select></label>
        <label class="choice"><input type="checkbox" name="annotations"> Also annotate the chords</label></fieldset>
      <button>Harmonize…</button></form>` : "";
    const chords = (detail.project.annotations || []).some(a => a.kind === "chord");
    const harmonies = [...creative.values()].map(c => c.inspected).filter(i => i.proposal.scope.kind === "harmonization");
    const bass = chords || harmonies.length ? `<form class="alternatives-form" data-understanding-form="bass">
      <fieldset><legend>Bass line from chords</legend>
        <label>Chords <select name="chords">${chords ? '<option value="annotations">Chord annotations</option>' : ""}
          ${harmonies.flatMap(i => i.proposal.alternatives.filter(a => a.status === "offered").map(a =>
            `<option value="${escape(i.proposal.id)}:${escape(a.id)}">Harmonization ${short(i.proposal.id)} · ${escape(a.id)}</option>`)).join("")}</select></label>
        <label>Instrument <select name="instrument">${instruments}</select></label>
        <label>Rhythm from Track <select name="rhythm_track"><option value="">None</option>${detail.project.tracks.map(t => `<option value="${escape(t.id)}">${escape(t.name)}</option>`).join("")}</select></label></fieldset>
      <button>Bass line…</button></form>` : "";
    return harmonize || bass ? `${harmonize}${bass}<p class="quiet">Both add a new Track only when you apply an alternative. They are possibilities, not improvements.</p>` : "";
  }

  function proposalMarkup(detail, inspected) {
    if (["harmonization", "bass-line"].includes(inspected.proposal.scope.kind)) return creativeMarkup(detail, inspected);
    const record = inspected.proposal, state_ = inspected.applicability;
    const original = record.scope.original;
    const length = Math.max(...original.map(e => e.beat + e.duration));
    const decidedBy = preference("decided-by", "");
    const offered = record.alternatives.filter(a => a.status === "offered");
    const previewOf = id => inspected.previews[id];
    const previewControls = id => {
      const p = previewOf(id);
      if (!p) return btn("Render preview", "preview", `${record.id}:${id}`);
      if (p.state === "running") return `<span class="badge">Rendering preview…</span> ${btn("Refresh", "inspect", record.id)}`;
      if (p.state === "failed") return `<span class="badge error">Preview failed</span> <small>${escape(p.error)}</small>`;
      const src = "/audio?" + new URLSearchParams({project: record.project_id, proposal_preview: record.id, alternative: id});
      return `<audio controls preload="none" src="${escape(src)}"></audio><small>Rendered in a detached copy · ${p.passed ? "technical checks passed" : "technical checks did not pass"}</small>`;
    };
    const status = {open: "Open", stale: "Stale: the project changed after generation", applied: "Applied", rejected: "Rejected", withdrawn: "Withdrawn"}[state_.state];
    const decisions = inspected.decisions.map(d => `<li>${escape(d.kind)} by ${escape(d.attestation?.decided_by || "")} via ${escape(d.attestation?.channel || "")}${d.alternative ? " · " + escape(d.alternative) : ""}</li>`).join("");
    return `<section class="proposal" data-proposal="${escape(record.id)}">
      <p>Proposal <code>${short(record.id)}</code> from r${record.source.project_revision} · <code>${short(record.source.revision)}</code>
        <span class="badge ${state_.state === "stale" ? "historical" : ""}">${escape(status)}</span> <span class="badge proposal">Proposal · not applied</span></p>
      <p class="quiet">${escape(record.rationale)}</p>
      <div class="alternative original"><h4>Original</h4>${staff(original, length)}${previewControls("original")}</div>
      ${record.alternatives.map(a => `<div class="alternative" data-alternative="${escape(a.id)}">
        <h4>${escape(a.id)} · ${escape(a.rationale || a.transformation.kind)}</h4>
        ${a.status === "excluded" ? `<p class="quiet">Excluded: ${escape(a.reason)}</p>` : `
        ${staff(a.events, length)}
        <ul class="constraints">${a.constraints.map(c => `<li>${c.passed ? "Meets" : "Fails"} ${escape(c.name)}: ${escape(c.detail)}</li>`).join("") || "<li>No constraints requested</li>"}</ul>
        <small>Recognized as ${escape(a.evidence.recognized_as)} of the original · contour ${escape(a.evidence.contour.original)} → ${escape(a.evidence.contour.variant)}</small>
        <details><summary>Predicted change (${a.predicted.diff.length})</summary><ul>${a.predicted.diff.map(d => `<li>${escape(d.type.replaceAll("_", " "))} · ${escape(d.id || "")}</li>`).join("")}</ul>
          <small>Predicted revision <code>${short(a.predicted.revision)}</code></small></details>
        <div class="tools">${previewControls(a.id)}</div>`}
      </div>`).join("")}
      ${state_.state === "open" && offered.length && !detail.protected ? `<form class="decision-form" data-understanding-form="decision" data-proposal="${escape(record.id)}">
        <label>Alternative <select name="alternative">${offered.map(a => `<option value="${escape(a.id)}">${escape(a.id)}</option>`).join("")}</select></label>
        <label>Decided by <input name="decided_by" value="${escape(decidedBy)}" maxlength="120" required></label>
        <label class="choice"><input type="checkbox" name="confirm" required> I reviewed this alternative and choose to apply it</label>
        <div class="tools"><button name="intent" value="apply">Apply as one revision</button><button name="intent" value="reject" formnovalidate>Reject Proposal</button></div>
        <small>Decisions are recorded locally with the name you enter; Mia does not authenticate it.</small></form>` : ""}
      ${decisions ? `<ul class="decisions">${decisions}</ul>` : ""}</section>`;
  }

  function editorPanels(detail) {
    bind(detail);
    const {p, pattern} = state(detail);
    if (p.schema_version !== 2 || !pattern) return "";
    const key = `${pattern.id}:${pattern.revision}`;
    const inspected = proposals.get(key);
    return disclosure("understanding-editor", "Understanding", understandingBody(detail)) +
      disclosure("related", "Find related material", relatedMarkup(detail)) +
      disclosure("alternatives", "Alternatives", (inspected ? proposalMarkup(detail, inspected) : "") +
        (detail.protected ? '<p class="quiet">This project is protected; alternatives cannot be generated.</p>' : alternativesForm(detail, pattern))) +
      (detail.protected ? "" : disclosure("creative", "Harmonize and bass line",
        [...creative.values()].filter(i => i.pattern === key).map(i => proposalMarkup(detail, i.inspected)).join("") + creativeForms(detail, pattern)));
  }

  // ---- Arrangement overlay (off by default) -----------------------------------------------------
  function overlayRow(detail, percent) {
    bind(detail);
    if (!overlay) return "";
    const p = detail.project;
    const name = id => [...p.tracks, ...(p.vocal_tracks || [])].find(t => t.id === id)?.name || id;
    const found = [];
    for (const entry of related.values()) {
      const r = entry.result.observation.result;
      if (r && entry.revision === detail.revision) found.push(...r.matches);
    }
    // Overlapping passages are stacked so that each stays readable.
    const ends = [];
    const marks = found.sort((a, b) => a.start - b.start).map(m => {
      let row = ends.findIndex(end => end <= m.start);
      if (row === -1) row = ends.length;
      ends[row] = m.end;
      const label = `${m.overlaps_query ? "query" : m.relationship} · ${name(m.track)}`;
      return `<span class="overlay-mark ${m.overlaps_query ? "query" : ""}" title="${escape(label + " · beats " + m.start + "–" + m.end)}"
        style="--at:${percent(m.start)}%;--length:${percent(Math.max(m.end - m.start, .25))}%;top:${4 + row * 25}px">${escape(label)}</span>`;
    });
    return `<div class="arrange-row overlay-row"><div class="track-head">Related material<small>Derived</small></div>
      <div class="track-lane overlay-lane" style="min-height:${Math.max(1, ends.length) * 25 + 8}px">${marks.join("") || '<small class="quiet">No related-material result for the current revision. Run Find related material in the Editor.</small>'}</div></div>`;
  }

  function overlayToggle() {
    return btn(overlay ? "Hide analysis overlay" : "Analysis overlay", "overlay", "", `aria-pressed="${overlay}"`);
  }

  // ---- Review: realization ------------------------------------------------------------------
  function realization(detail) {
    bind(detail);
    const r = realizationResult?.project === detail.project.id ? realizationResult : null;
    let body = `<p class="quiet">Compares the authored score with the render of the same revision. Measured values carry the estimator's limits.</p>`;
    if (r) {
      const o = r.result.observation;
      const render = o.result?.render;
      body += `<p>Score <code>${short(o.source.revision)}</code> · render ${render ? escape(render.run || "project candidate") + " of <code>" + short(render.source_revision) + "</code>" : "not available"}
        <span class="epistemic ${escape(o.category)}">${CATEGORY[o.category]}</span><span class="badge">${STATUS[o.status]}</span>
        ${o.source.revision === detail.revision ? "" : '<span class="badge historical">Historical: the score changed since this comparison</span>'}</p>`;
      if (o.status !== "ok") body += `<p>${escape(o.reason || "")}</p>`;
      if (o.result?.tracks) body += `<table class="realization"><thead><tr><th>Track</th><th>Pitch</th><th>Onsets</th></tr></thead><tbody>
        ${Object.entries(o.result.tracks).map(([track, t]) => `<tr><td>${escape(track)}</td>
          <td>${t.pitch?.skipped ? escape(t.pitch.skipped) : t.pitch ? `${t.pitch.summary.within_50_cents}/${t.pitch.summary.measured} within 50 cents${t.pitch.summary.median_cents != null ? ` · median ${t.pitch.summary.median_cents} cents` : ""}` : "—"}</td>
          <td>${t.onsets ? `${t.onsets.summary.matched}/${t.onsets.summary.authored} matched${t.onsets.summary.median_offset_after_estimator_bias_ms != null ? ` · median ${t.onsets.summary.median_offset_after_estimator_bias_ms} ms after estimator bias` : ""}` : "—"}</td></tr>`).join("")}</tbody></table>`;
      const skipped = o.result?.skipped || [];
      if (skipped.length) body += `<ul class="quiet">${skipped.map(s => `<li>${escape(s.track)}: ${escape(s.reason)}</li>`).join("")}</ul>`;
      if (o.assumptions.length) body += `<small>Assumes: ${o.assumptions.map(escape).join("; ")}</small>`;
      body += `<details><summary>Evidence</summary>${json(o)}</details>`;
    }
    return `<section class="surface realization-panel"><h2>Realization</h2>${body}
      <div class="tools">${btn(r ? "Compare again" : "Compare score and render", "realization")}</div></section>`;
  }

  function evidencePanel(detail) {
    const e = evidenceResult?.project === detail.project.id ? evidenceResult.result.evidence : null;
    let body = `<p class="quiet">Observations kept as evidence stay exactly as computed. Their currency says whether the score, knowledge and analysis code still match.</p>`;
    if (e && !e.length) body += `<p class="quiet">No Observation has been kept as evidence yet.</p>`;
    if (e?.length) body += `<table class="evidence-list"><thead><tr><th>Method</th><th>Computed from</th><th>Currency</th></tr></thead><tbody>
      ${e.map(item => item.readable ? `<tr data-observation="${escape(item.id)}"><td>${escape(item.method.id)} v${item.method.version}
          <span class="epistemic ${escape(item.category)}">${CATEGORY[item.category]}</span></td>
        <td>r${item.source.project_revision} · <code>${short(item.source.revision)}</code></td>
        <td><span class="badge ${currencyClass(item.currency.status)}">${item.currency.status === "stale" ? "Historical evidence" : CURRENCY[item.currency.status]}</span>
          ${item.currency.changed.length ? escape(item.currency.changed.join(", ")) : ""}
          ${item.currency.status === "current" ? "" : `<small>${escape(item.currency.reason || "")}</small>`}</td></tr>`
        : `<tr><td colspan="3">${escape(item.id)}: unreadable record</td></tr>`).join("")}</tbody></table>`;
    return `<section class="surface evidence-panel"><h2>Retained analysis evidence</h2>${body}
      <div class="tools">${btn(e ? "Check again" : "Show retained evidence", "evidence")}</div></section>${annotationPanel(detail)}${storagePanel(detail)}`;
  }

  const ANNOTATION_STATUS = {current: "Active in the arrangement", historical: "Historical reference: not placed",
    changed: "Cited material changed", unresolved: "Unresolved"};
  function attribution(a) {
    if (a.source === "agent") return `Agent · ${escape(a.agent || "unnamed")} · not a human decision`;
    return {human: "Person (stated, not authenticated)", "accepted-observation": "Person, from an Observation",
            "legacy-migration": "Migrated from legacy text",
            proposal: `From applied Proposal ${short(a.proposal)} (a person's decision)`}[a.source] || escape(a.source || "unknown");
  }
  function annotationPanel(detail) {
    const r = annotationResult?.project === detail.project.id ? annotationResult.result : null;
    const text = v => escape(v ? v.text || v.label || v.symbol || (v.tonic ? `${v.tonic} ${v.mode}` : JSON.stringify(v)) : "");
    let body = `<p class="quiet">Annotations cite material and are never retargeted. Their status says whether that material is still placed as cited.</p>`;
    if (r && !r.annotations.length) body += `<p class="quiet">This revision has no annotations.</p>`;
    if (r?.annotations.length) body += `<table class="annotation-list"><thead><tr><th>Annotation</th><th>Status</th><th>Asserted by</th></tr></thead><tbody>
      ${r.annotations.map(a => `<tr data-annotation="${escape(a.id)}"><td>${escape(a.kind)} · ${text(a.value)} <small>${escape(a.target || "")}</small></td>
        <td><span class="badge ${{current: "good", historical: "historical"}[a.status] || "warning"}">${ANNOTATION_STATUS[a.status] || escape(a.status)}</span>
          ${a.reason ? `<small>${escape(a.reason)}</small>` : ""}</td><td>${attribution(a)}</td></tr>`).join("")}</tbody></table>`;
    return `<section class="surface annotation-panel"><h2>Annotations</h2>${body}
      <div class="tools">${btn(r ? "Check again" : "Show annotations", "annotations")}</div></section>`;
  }

  function storagePanel(detail) {
    const r = storageResult?.project === detail.project.id ? storageResult.result : null;
    const mib = bytes => `${(bytes / 1048576).toFixed(1)} MiB`;
    const body = r ? `<p>${mib(r.cache_bytes)} of the ${mib(r.budget_bytes)} preview budget is in use
        <span class="badge ${r.over_budget ? "warning" : "good"}">${r.over_budget ? "Over budget: new previews are refused" : "Within budget"}</span></p>
      <p class="quiet">This project: ${r.previews.length} preview${r.previews.length === 1 ? "" : "s"}, ${mib(r.unique_bytes)};
        ${mib(r.reclaimable_unreferenced_bytes)} no longer referenced, ${mib(r.reclaimable_intermediate_bytes)} of intermediate render files.
        ${escape(r.policy)}</p>`
      : `<p class="quiet">Previews of Proposals render the whole project in a detached copy and are kept for reuse.</p>`;
    return `<section class="surface preview-storage"><h2>Preview storage</h2>${body}
      <div class="tools">${btn(r ? "Check again" : "Show preview storage", "storage")}</div></section>`;
  }

  // ---- Commands -----------------------------------------------------------------------------
  async function guarded(task) {
    if (busy) throw new Error("Wait for the current analysis to finish.");
    busy = true;
    try { return await task(); } finally { busy = false; }
  }

  async function analyse(detail) {
    const target = scopeOf(detail);
    if (!target.key) throw new Error(target.label);
    const items = [];
    for (const method of METHODS)
      items.push(await op("analysis_run", {project_id: detail.project.id, revision: detail.revision, method, scope: target.scope}));
    results.set(target.key, {revision: detail.revision, items, currency: null});
  }

  async function currency(detail) {
    const entry = results.get(scopeOf(detail).key);
    if (!entry) return;
    const checks = await Promise.all(entry.items.map(item =>
      op("analysis_inspect", {project_id: detail.project.id, observation_id: item.observation.id})));
    const changed = [...new Set(checks.flatMap(c => c.currency.changed))];
    const any = state_ => checks.some(c => c.currency.status === state_);
    const status = any("unresolved") ? "unresolved" : changed.length ? "stale" : any("unverified") ? "unverified" : "current";
    entry.currency = {status, revision: detail.revision, changed, reason: checks.find(c => c.currency.reason)?.currency.reason};
  }

  async function findRelated(detail) {
    const clip = placement(detail);
    const {pattern} = state(detail);
    const view = await op("musical_view", {project_id: detail.project.id, revision: detail.revision,
      scope: {tracks: [clip.track], beats: [clip.start, clip.start + clip.duration]}});
    const refs = view.occurrences.filter(o => o.ref.kind === "pattern-event" && o.ref.clip === clip.id && o.kind === "note").map(o => o.ref);
    if (refs.length < 2) throw new Error("Related material needs at least two placed notes.");
    const result = await op("analysis_run", {project_id: detail.project.id, revision: detail.revision,
      method: "motif-recurrence", scope: {occurrences: refs}});
    related.set(`${clip.id}:${pattern.id}:${pattern.revision}`, {revision: detail.revision, result, clip});
  }

  async function refreshProposal(detail, id) {
    const inspected = await op("proposal_inspect", {project_id: detail.project.id, proposal_id: id});
    const scope = inspected.proposal.scope;
    if (creative.has(id)) { creative.get(id).inspected = inspected; return inspected; }
    proposals.set(`${scope.pattern_id}:${scope.pattern_revision}`, inspected);
    return inspected;
  }

  async function command(value, detail) {
    bind(detail);
    const [name, ...rest] = value.split(":");
    const arg = rest.join(":");
    if (name === "overlay") { overlay = !overlay; return redraw(); }
    await guarded(async () => {
      if (name === "analyse") await analyse(detail);
      else if (name === "currency") await currency(detail);
      else if (name === "related") await findRelated(detail);
      else if (name === "alternatives") {
        const catalog = await op("knowledge_collections");
        scales = catalog.collections.find(c => c.id === "western-tonal-scales")?.entries || [];
      } else if (name === "inspect") await refreshProposal(detail, arg);
      else if (name === "preview") {
        const [proposal, alternative] = arg.split(":");
        await op("proposal_preview", {project_id: detail.project.id, proposal_id: proposal, alternative_id: alternative});
        await refreshProposal(detail, proposal);
      } else if (name === "pin") {
        await op("analysis_pin", {project_id: detail.project.id, observation_id: arg});
        for (const entry of results.values()) for (const item of entry.items) if (item.observation.id === arg) item.pinned = true;
      } else if (name === "annotations") {
        annotationResult = {project: detail.project.id, result: await op("annotation_status", {project_id: detail.project.id})};
      } else if (name === "storage") {
        storageResult = {project: detail.project.id, result: await op("proposal_preview_storage", {project_id: detail.project.id})};
      } else if (name === "evidence") {
        evidenceResult = {project: detail.project.id, result: await op("analysis_evidence", {project_id: detail.project.id})};
      } else if (name === "realization") {
        realizationResult = {project: detail.project.id,
          result: await op("realization", {project_id: detail.project.id, revision: detail.revision})};
      }
    });
    await redraw(["realization", "evidence", "storage", "annotations"].includes(name) ? undefined : "selection");
  }

  async function submit(form, detail, submitter) {
    bind(detail);
    const values = Object.fromEntries(new FormData(form));
    if (["harmonize", "bass"].includes(form.dataset.understandingForm)) {
      const {pattern} = state(detail);
      const base = {project_id: detail.project.id, revision: detail.revision, instrument_id: values.instrument};
      let inspected;
      if (form.dataset.understandingForm === "harmonize") {
        inspected = await guarded(() => op("harmonization_proposal_generate", {...base, pattern_id: pattern.id, pattern_revision: pattern.revision,
          harmonic_rhythm: values.rhythm, complexity: values.complexity, annotations: Boolean(values.annotations),
          ...(values.key ? {key: values.key} : {})}));
      } else {
        const [proposal_id, alternative_id] = values.chords.split(":");
        const chords = values.chords === "annotations" ? {kind: "annotations"} : {kind: "proposal", proposal_id, alternative_id};
        inspected = await guarded(() => op("bass_line_proposal_generate", {...base, chords, ...(values.rhythm_track ? {rhythm_track: values.rhythm_track} : {})}));
      }
      creative.set(inspected.proposal.id, {pattern: `${pattern.id}:${pattern.revision}`, inspected});
      open.creative = true;
      return redraw("selection");
    }
    if (form.dataset.understandingForm === "proposal") {
      const {pattern} = state(detail);
      const transformations = [];
      if (values.chromatic) transformations.push({kind: "chromatic-transposition", semitones: Number(values.semitones)});
      if (values.diatonic) transformations.push({kind: "diatonic-transposition", steps: Number(values.steps)});
      if (values.inversion) transformations.push({kind: "inversion"});
      if (values.retrograde) transformations.push({kind: "retrograde"});
      if (values.augmentation) transformations.push({kind: "augmentation", factor: 2});
      if (values.diminution) transformations.push({kind: "diminution", factor: 0.5});
      if (values.displacement) transformations.push({kind: "rhythmic-displacement", beats: Number(values.beats)});
      if (!transformations.length) throw new Error("Choose at least one transformation.");
      const constraints = {key_range: [Number(values.low), Number(values.high)], duration: Number(values.duration)};
      if (values.tonic !== "") constraints.scale = {tonic_pitch_class: Number(values.tonic), scale: values.scale};
      const notes = pattern.events.filter(e => e.kind === "note").map(e => e.id);
      const inspected = await guarded(() => op("proposal_generate", {project_id: detail.project.id, revision: detail.revision,
        pattern_id: pattern.id, pattern_revision: pattern.revision, event_ids: notes, transformations, constraints,
        application: {mode: values.mode}}));
      const scope = inspected.proposal.scope;
      proposals.set(`${scope.pattern_id}:${scope.pattern_revision}`, inspected);
      open.alternatives = true;
      return redraw("selection");
    }
    // An explicit decision: the submitter chose Apply or Reject and named themself.
    const intent = submitter?.value || "apply";
    const decision = {decided_by: values.decided_by, channel: "browser", human_confirmed: Boolean(values.confirm)};
    if (!decision.decided_by) throw new Error("Enter who is deciding.");
    remember("decided-by", decision.decided_by);
    const proposal = form.dataset.proposal;
    if (intent === "apply") {
      if (!values.confirm) throw new Error("Confirm that you choose this alternative.");
      const result = await guarded(() => op("proposal_apply", {project_id: detail.project.id, proposal_id: proposal,
        alternative_id: values.alternative, revision: detail.revision, decision}));
      const changed = Array.isArray(result.changed) ? result.changed : [result.changed];
      const derived = changed.find(item => item?.events) || null;
      if (derived) Object.assign(editor().selection, {pattern: derived.id, revision: derived.revision, clip: null, event: null, context: "pattern"});
      await refreshProposal(detail, proposal);
      await redraw();
      return notice(result.already_applied ? "This alternative was already applied." : "Applied as one revision. Undo restores the previous revision.");
    }
    await guarded(() => op("proposal_reject", {project_id: detail.project.id, proposal_id: proposal, decision}));
    await refreshProposal(detail, proposal);
    return redraw();
  }

  return {inspector, editorPanels, overlayRow, overlayToggle, realization, evidencePanel, command, submit,
          get overlay() { return overlay; }};
}
