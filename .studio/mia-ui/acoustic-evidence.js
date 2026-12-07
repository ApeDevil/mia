// SPDX-License-Identifier: GPL-3.0-or-later
// Acoustic evidence in Sample Lab (Mia 0.11): pitch contour, note, onset, tempo and key candidates of the selected
// interval, and Transcribe, which offers the estimated notes as an inert transcription Proposal. Every value comes from
// a Core Observation of the exact audio interval; estimates are drawn hollow and dashed and say so, measurements solid.
// Nothing here writes the score except an explicit, revision-checked proposal_apply with a named decision.
import {escape, preference, remember} from "/ui.js";

const METHODS = ["pitch-contour", "note-candidates", "onsets", "tempo-candidates", "tonal-candidates"];
const STATUS = {ok: "Result", no_qualifying_result: "No qualifying result", not_applicable: "Not applicable",
  insufficient_evidence: "Insufficient evidence", ambiguous: "Ambiguous", unsupported: "Unsupported", unavailable: "Unavailable"};
const CATEGORY = {measured: "Measured", estimated: "Estimated", derived: "Derived"};
const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const short = sha => sha ? sha.slice(0, 12) : "none";

export function createAcousticEvidence({op}) {
  let results = null;        // {key, items: {method: ObservationResult}}
  let transcription = null;  // inspected Proposal
  const keyOf = (project, asset, selection) => `${project}:${asset.id}:${asset.sha256}:${selection[0]}:${selection[1]}`;
  const subject = (asset, selection) => ({kind: "asset", id: asset.id, expected: asset.sha256, frames: [selection[0], selection[1]]});

  function head(o) {
    return `<div class="observation-head"><strong>${escape(o.method.id)}</strong>
      <span class="epistemic ${escape(o.category)}">${CATEGORY[o.category] || escape(o.category)}</span>
      <span class="badge">${STATUS[o.status] || escape(o.status)}</span></div>`;
  }

  function plot(items, seconds) {
    const contour = items["pitch-contour"]?.observation, notes = items["note-candidates"]?.observation;
    const onsets = items["onsets"]?.observation, tempo = items["tempo-candidates"]?.observation;
    const points = contour?.result?.contour?.points || [];
    const candidates = notes?.result?.notes || [];
    const keys = [...points.map(p => p[1]).filter(v => v != null), ...candidates.map(n => n.pitch_midi)];
    if (!keys.length && !onsets?.result?.onsets?.length) return `<p class="quiet">No pitch or onset evidence to draw for this interval.</p>`;
    const low = Math.floor(Math.min(...keys, 60)) - 1, high = Math.ceil(Math.max(...keys, 61)) + 1;
    const W = 600, H = 160, x = s => (W * s / seconds).toFixed(1), y = k => (H - 12 - (H - 24) * (k - low) / (high - low)).toFixed(1);
    const segments = [];
    let current = [];
    for (const [t, k] of points) {
      if (k == null) { if (current.length) segments.push(current); current = []; } else current.push(`${x(t)} ${y(k)}`);
    }
    if (current.length) segments.push(current);
    const grid = [];
    for (let k = Math.ceil(low); k <= high; k++) if (k % 12 === 0) grid.push(`<path class="acoustic-grid" d="M0 ${y(k)}H${W}"/><text class="acoustic-label" x="2" y="${Number(y(k)) - 2}">C${k / 12 - 1}</text>`);
    const beats = tempo?.status === "ok" ? tempo.result.beat_candidates?.seconds || [] : [];
    return `<svg class="chart acoustic-plot" viewBox="0 0 ${W} ${H}" role="img"
        aria-label="Pitch contour from MIDI ${low} to ${high} over ${seconds.toFixed(2)} seconds with ${candidates.length} note candidates">
      ${grid.join("")}
      ${beats.map(b => `<path class="acoustic-beat" d="M${x(b)} 0V${H}"><title>Beat candidate (estimated)</title></path>`).join("")}
      ${(onsets?.result?.onsets || []).map(o => `<path class="acoustic-onset" d="M${x(o.seconds)} ${H - 10}V${H}"><title>Onset ${o.seconds} s (measured)</title></path>`).join("")}
      ${candidates.map(n => `<rect class="acoustic-note" x="${x(n.onset)}" y="${Number(y(n.pitch_midi)) - 4}" width="${Math.max(2, x(n.offset) - x(n.onset))}" height="8">
        <title>Note candidate ${NAMES[n.pitch_midi % 12]}${Math.floor(n.pitch_midi / 12) - 1} · ${n.onset}–${n.offset} s · ${n.deviation_cents > 0 ? "+" : ""}${n.deviation_cents} cents (estimated)</title></rect>`).join("")}
      ${segments.map(s => `<path class="acoustic-contour" d="M${s.join("L")}"><title>Pitch contour (measured)</title></path>`).join("")}
    </svg>
    <p class="legend quiet"><span class="key contour"></span>Measured pitch contour · <span class="key note"></span>Estimated note candidates (hollow)
      · <span class="key onset"></span>Measured onsets${beats.length ? ' · <span class="key beat"></span>Estimated beat candidates' : ""}</p>`;
  }

  function summary(o) {
    const r = o.result;
    if (!r || (o.status !== "ok" && o.status !== "ambiguous"))
      return `<p class="quiet">${escape(o.reason || STATUS[o.status])}${o.method.id === "tempo-candidates" ? " Tempo candidates are estimates, never the project tempo." : ""}</p>`;
    switch (o.method.id) {
      case "pitch-contour":
        return `<p>Range MIDI ${r.pitch_range_midi?.map(v => v.toFixed(1)).join("–") ?? "—"} · tuning offset ${r.tuning_offset_cents ?? "—"} cents at A4 = ${r.reference_hz} Hz</p>`;
      case "note-candidates":
        return `<p>${r.notes.length} note candidates · ${r.transitions.length} transitions or ornaments kept apart${r.octave_uncertain_notes ? ` · ${r.octave_uncertain_notes} with an uncertain octave (absent fundamental)` : ""}</p>`;
      case "onsets":
        return `<p>${r.count} onsets · ${r.density_per_second ?? "—"} per second</p>`;
      case "tempo-candidates":
        return `<table class="intel-table"><caption>Tempo candidates (estimated; not the project tempo)</caption>
          <thead><tr><th scope="col">BPM</th><th scope="col">Relation</th><th scope="col">Grid support</th><th scope="col">Explained beyond chance</th><th scope="col">Consistent</th></tr></thead>
          <tbody>${r.candidates.map(c => `<tr><td>${c.bpm}</td><td>${escape(c.relation_to_first)}</td><td>${c.grid_support}</td><td>${c.explained_beyond_chance ?? "—"}</td><td>${c.consistent ? "yes" : "no"}</td></tr>`).join("")}</tbody></table>
          ${r.metrical_level_ambiguous ? '<p class="quiet">Several metrical levels fit; Mia does not choose one.</p>' : ""}
          ${r.competing_pulses ? `<p class="quiet">Competing pulses (${r.competing_pulses.join(", ")} BPM) are not metrical relatives; no beat grid is offered.</p>` : ""}`;
      case "tonal-candidates":
        return `<p>${r.candidates.slice(0, 3).map(c => `${escape(c.tonic)} ${escape(c.mode)} (${c.correlation.toFixed(2)})`).join(" · ")}</p>`;
    }
    return "";
  }

  function transcribeForm(detail, items, writable) {
    const notes = items["note-candidates"]?.observation;
    if (!writable) return `<p class="quiet">Use an editable v2 project to transcribe into Studio.</p>`;
    if (!notes || notes.status !== "ok") return `<p class="quiet">Transcribe needs note candidates with a result for this interval.</p>`;
    const tempo = items["tempo-candidates"]?.observation;
    const consistent = tempo?.status === "ok" ? tempo.result.candidates.filter(c => c.consistent) : [];
    const instruments = detail.project.instruments || [];
    return `<form class="tools transcribe-form" data-sample-form="transcribe">
      <input type="hidden" name="observation" value="${escape(notes.id)}">
      <label>Instrument for a new Track <select name="instrument" required>${instruments.map(i => `<option value="${escape(i.id)}">${escape(i.name || i.id)}</option>`).join("")}</select></label>
      <label>Interpretation tempo <select name="tempo"><option value="">Project tempo (${detail.project.tempo} BPM)</option>
        ${consistent.map(c => `<option value="${c.bpm}">${c.bpm} BPM candidate (estimated)</option>`).join("")}</select></label>
      <label>Start at beat <input type="number" name="anchor" min="0" step="any" value="0" required></label>
      <fieldset><legend>Grids</legend>${["1/8", "1/16", "1/8T"].map(g => `<label class="choice"><input type="checkbox" name="grid" value="${g}" ${g === "1/16" ? "checked" : ""}> ${g}</label>`).join("")}</fieldset>
      <button>Transcribe…</button>
      <p class="quiet">Offers measured, quantized and quantized-with-Performance alternatives. Nothing is written until you apply one; the project tempo never changes.</p></form>`;
  }

  function proposalMarkup(detail, inspected, writable) {
    const record = inspected.proposal, state = inspected.applicability;
    const offered = record.alternatives.filter(a => a.status === "offered");
    const decidedBy = preference("decided-by", "");
    const previewOf = id => inspected.previews[id];
    const preview = id => {
      const p = previewOf(id);
      if (!p) return `<button type="button" data-sample="transcribe-preview" data-value="${escape(id)}">Render preview</button>`;
      if (p.state === "running") return `<span class="badge">Rendering preview…</span> <button type="button" data-sample="transcribe-refresh">Refresh</button>`;
      if (p.state === "failed") return `<span class="badge error">Preview failed</span>`;
      return `<audio controls preload="none" src="${escape("/audio?" + new URLSearchParams({project: record.project_id, proposal_preview: record.id, alternative: id}))}"></audio>`;
    };
    return `<section class="proposal transcription" data-proposal="${escape(record.id)}">
      <p>Transcription Proposal <code>${short(record.id)}</code> · <span class="badge proposal">Proposal · not applied</span>
        <span class="badge">${escape({open: "Open", stale: "Stale: the project changed", applied: "Applied", rejected: "Rejected", withdrawn: "Withdrawn"}[state.state] || state.state)}</span></p>
      <p class="quiet">${escape(record.rationale)}</p>
      <ul class="quiet">${record.notes.map(n => `<li>${escape(n)}</li>`).join("")}</ul>
      <details><summary>Limits</summary><ul>${record.limits.map(l => `<li>${escape(l)}</li>`).join("")}</ul></details>
      <ol class="alternatives">${record.alternatives.map(a => {
        const moved = (a.placements || []).filter(p => p.displacement_beats !== 0);
        const worst = moved.reduce((m, p) => Math.max(m, Math.abs(p.displacement_ms)), 0);
        return `<li class="alternative" data-alternative="${escape(a.id)}"><h4>${escape(a.id)} · ${escape(a.layer || "")}</h4>
          <p>${escape(a.rationale)}</p>
          ${a.status === "excluded" ? `<p class="quiet">Excluded: ${escape(a.reason)}</p>` : `
          <p class="quiet">${(a.placements || []).length} Events · ${moved.length} moved to the grid${moved.length ? `, at most ${worst.toFixed(0)} ms` : ""}
            ${a.merged?.length ? ` · ${a.merged.length} merged` : ""}${a.unrestored?.length ? ` · ${a.unrestored.length} timings outside directive bounds (listed, not clamped)` : ""}</p>
          <details><summary>Predicted change (${a.predicted.diff.length})</summary><ul>${a.predicted.diff.slice(0, 40).map(d => `<li>${escape(d.type.replaceAll("_", " "))}</li>`).join("")}</ul></details>
          <div class="tools">${preview(a.id)}</div>`}</li>`;
      }).join("")}</ol>
      ${state.state === "open" && offered.length && writable ? `<form class="decision-form" data-sample-form="transcribe-decide">
        <label>Alternative <select name="alternative">${offered.map(a => `<option value="${escape(a.id)}">${escape(a.id)}</option>`).join("")}</select></label>
        <label>Decided by <input name="decided_by" value="${escape(decidedBy)}" maxlength="120" required></label>
        <label class="choice"><input type="checkbox" name="confirm"> I reviewed this alternative and choose to apply it</label>
        <label>Decision <select name="intent"><option value="apply">Apply as one revision</option><option value="reject">Reject Proposal</option></select></label>
        <button>Record decision</button>
        <small>Decisions are recorded locally with the name you enter; Mia does not authenticate it.</small></form>` : ""}
    </section>`;
  }

  function section({detail, asset, selection, owner, writable}) {
    const key = keyOf(owner, asset, selection);
    const entry = results?.key === key ? results : null;
    const seconds = (selection[1] - selection[0]) / asset.sample_rate;
    const body = entry ? `${plot(entry.items, seconds)}
      ${METHODS.map(m => entry.items[m] ? `<div class="observation" data-method="${m}">${head(entry.items[m].observation)}${summary(entry.items[m].observation)}
        <small>Assumes: ${entry.items[m].observation.assumptions.map(escape).join("; ")}</small></div>` : "").join("")}
      <h3>Transcribe</h3>${transcription && transcription.proposal.scope.subject.id === asset.id ? proposalMarkup(detail, transcription, writable) : ""}
      ${transcribeForm(detail, entry.items, writable)}` : "";
    return `<section class="surface acoustic-evidence"><h2>Analysis</h2>
      <p class="quiet">Pitch, note, onset, tempo and key evidence of frames ${selection[0]}–${selection[1]} (${seconds.toFixed(2)} s).
        Measurements are solid; estimates are hollow or dashed and are hypotheses, not facts.</p>
      <div class="tools"><button type="button" data-sample="acoustic">${entry ? "Analyse again" : "Analyse selection"}</button></div>${body}</section>`;
  }

  async function analyse({owner, asset, selection, progress}) {
    const items = {};
    for (const [index, method] of METHODS.entries()) {
      progress?.(`Analysing: ${method} (${index + 1} of ${METHODS.length})…`);
      items[method] = await op("analysis_run", {project_id: owner, method, subject: subject(asset, selection),
        parameters: {}});
    }
    results = {key: keyOf(owner, asset, selection), items};
    return "Analysis complete. Estimates are hypotheses; nothing was written.";
  }

  async function transcribe({owner, values, form}) {
    const detail = await op("composition_inspect", {project_id: owner});
    const grids = [...form.querySelectorAll("[name=grid]:checked")].map(i => i.value);
    transcription = await op("transcription_proposal_generate", {project_id: owner, revision: detail.revision,
      observation_id: values.observation, instrument_id: values.instrument, anchor_beat: Number(values.anchor),
      grids: grids.length ? grids : ["1/16"], ...(values.tempo ? {tempo: Number(values.tempo)} : {})});
    return "Transcription offered. Nothing is written until you apply an alternative.";
  }

  async function refresh(owner) {
    if (transcription) transcription = await op("proposal_inspect", {project_id: owner, proposal_id: transcription.proposal.id});
  }

  async function preview(owner, alternative) {
    await op("proposal_preview", {project_id: owner, proposal_id: transcription.proposal.id, alternative_id: alternative});
    await refresh(owner);
  }

  async function decide({owner, values}) {
    const decision = {decided_by: values.decided_by, channel: "browser", human_confirmed: Boolean(values.confirm)};
    if (!decision.decided_by) throw new Error("Enter who is deciding.");
    remember("decided-by", decision.decided_by);
    const proposal = transcription.proposal.id;
    if (values.intent === "reject") {
      await op("proposal_reject", {project_id: owner, proposal_id: proposal, decision});
      await refresh(owner);
      return "Transcription rejected; the recording and its analysis are unchanged.";
    }
    if (!values.confirm) throw new Error("Confirm that you choose this alternative.");
    const detail = await op("composition_inspect", {project_id: owner});
    await op("proposal_apply", {project_id: owner, proposal_id: proposal, alternative_id: values.alternative,
      revision: detail.revision, decision});
    await refresh(owner);
    return "Applied as one revision. Undo in Studio restores the previous revision.";
  }

  // The finished analysis of exactly this interval, for drawing it as a lane (#39), or null.
  const current = ({owner, asset, selection}) => results?.key === keyOf(owner, asset, selection) ? results.items : null;

  return {section, analyse, transcribe, preview, decide, refresh, current};
}
