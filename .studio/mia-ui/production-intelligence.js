// SPDX-License-Identifier: GPL-3.0-or-later
import {icon, preference, remember} from "/ui.js";

// Production Intelligence in the Mixer (0.11, P5): the measured `production-mix` Observation of the current render of
// the selected Production, and bounded Production Proposals with their predicted and verified measurements. Everything
// here is read from the Core: no value is simulated in the browser, nothing is a quality score, and an alternative
// changes the Production only through an explicit, revision-checked decision.
const STAGES = [["premaster", "Premaster"], ["delivery", "Delivery"]];
const LOUD = [["integrated_lufs", "Integrated", "LUFS"], ["short_term_max_lufs", "Short-term max", "LUFS"],
  ["loudness_range_lu", "Loudness range", "LU"], ["true_peak_dbtp", "True peak", "dBTP"],
  ["peak_to_loudness_ratio_db", "PLR", "dB"]];

export function createProductionIntelligence({escape, op, notice}) {
  let measured = null;      // {project, revision, production, result}
  let proposal = null;      // {project, production, inspected}
  let verification = {};    // alternative id -> verify result
  let kinds = null;
  let busy = null;
  let render = null;        // the render row the Mixer meters show for this Production (its run identifies it)

  const short = value => String(value || "").slice(0, 10);
  const num = (value, unit = "", digits = 1) => value == null ? "—" : `${Number(value).toFixed(digits)}${unit ? " " + unit : ""}`;
  const signed = (value, unit = "dB") => value == null ? "—" : `${value > 0 ? "+" : ""}${Number(value).toFixed(2)} ${unit}`;
  const mine = (entry, detail, production) => entry && entry.project === detail.project.id && entry.production === production.id;

  function currencyBadge(currency) {
    if (!currency) return "";
    const label = {current: "Current render", stale: "Outdated", unverified: "Unverified", unresolved: "Unresolved"}[currency.status] || currency.status;
    return `<span class="badge ${currency.status === "current" ? "good" : "historical"}" title="${escape(currency.reason || "")}">${escape(label)}</span>`;
  }

  function measurement(detail, production) {
    const entry = mine(measured, detail, production) ? measured : null;
    const run = `<button type="button" data-action="production" data-value="intel-measure" ${busy ? "disabled" : ""}>${icon("observe")} ${entry ? "Measure again" : "Measure the current render"}</button>`;
    if (!render) return `<p class="quiet">Render this Production first; its measurements come from a render, never from a simulation.</p>`;
    if (!entry) return `<div class="tools">${run}</div><p class="quiet">Reads the strip meters, master measurement and premaster spectrum of the render the Mixer shows${render.state === "outdated" ? " (an earlier render: render again for the current state)" : ""}. Measurements, not judgments.</p>`;
    const observation = entry.result.observation;
    const header = `<p>${icon("structure")} <code title="${escape(observation.id)}">${short(observation.id)}</code> · production-mix v${observation.method.version}
      · measured · source r${observation.source.project_revision} <code>${short(observation.source.revision)}</code> ${currencyBadge(entry.result.currency)}
      ${entry.revision !== detail.revision ? `<span class="badge historical">Measured at an earlier revision</span>` : ""}</p>`;
    if (observation.status !== "ok") {
      return `${header}<p><span class="badge">${escape(observation.status.replaceAll("_", " "))}</span> ${escape(observation.reason || "")}</p><div class="tools">${run}</div>`;
    }
    const r = observation.result;
    const loud = `<table class="intel-table"><caption>Loudness and dynamics</caption><thead><tr><th scope="col">Measure</th>${STAGES.map(([, l]) => `<th scope="col">${l}</th>`).join("")}</tr></thead>
      <tbody>${LOUD.map(([key, label, unit]) => `<tr><th scope="row">${label}</th>${STAGES.map(([s]) => `<td>${num(r.loudness?.[s]?.[key], unit)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const staging = `<table class="intel-table"><caption>Gain staging (render meters)</caption><thead><tr><th scope="col">Strip</th><th scope="col">Peak</th><th scope="col">Loudest 300 ms</th><th scope="col">Headroom</th><th scope="col">Flags</th></tr></thead>
      <tbody>${r.gain_staging.map(s => `<tr><th scope="row">${escape(s.strip)} <small class="quiet">${escape(s.role || "")}</small></th><td>${num(s.peak_dbfs, "dBFS")}</td><td>${num(s.max_rms_300ms_dbfs, "dBFS")}</td>
        <td>${num(s.headroom_db, "dB")}</td><td>${[s.over_full_scale ? "float over" : "", s.silent ? "silent" : "", ...s.inserts.filter(i => i.nonlinear && !i.bypass).map(i => "nonlinear " + i.processor)].filter(Boolean).map(escape).join(", ") || "—"}</td></tr>`).join("")}</tbody></table>`;
    const balance = `<table class="intel-table"><caption>Channel balance</caption><thead><tr><th scope="col">Channel</th><th scope="col">Relative to mix</th><th scope="col">Share of channel power</th></tr></thead>
      <tbody>${r.balance.map(b => `<tr><th scope="row">${escape(b.channel)}</th><td>${signed(b.relative_to_mix_db)}</td><td>${b.power_share == null ? "—" : (b.power_share * 100).toFixed(1) + " %"}</td></tr>`).join("")}</tbody></table>`;
    const bands = r.spectrum?.bands ? `<figure class="intel-bands" aria-label="Premaster power by band"><figcaption>Premaster power by band · centroid ${num(r.spectrum.centroid_hz, "Hz", 0)}</figcaption>
      ${r.spectrum.bands.map(b => `<div class="intel-band"><span>${escape(b.band)} <small class="quiet">${b.low_hz}–${b.high_hz} Hz</small></span>
        <meter min="0" max="1" value="${b.power_share}" aria-label="${escape(b.band)} power share"></meter><output>${(b.power_share * 100).toFixed(1)} %</output></div>`).join("")}</figure>`
      : `<p class="quiet">Spectrum: ${escape(r.spectrum?.status || "not measured")}</p>`;
    const integrity = cond => cond ? Object.entries(cond).filter(([, v]) => typeof v === "boolean").map(([k, v]) => `${escape(k.replaceAll("_", " "))}: ${v ? "yes" : "no"}`).join(" · ") : "—";
    const facts = `<dl class="intel-facts">
      <dt>Mix headroom</dt><dd>${num(r.headroom.mix_headroom_db, "dB", 2)} (mix peak ${num(r.headroom.mix_peak_dbfs, "dBFS", 2)})</dd>
      <dt>Master inserts</dt><dd>peak ${signed(r.processors.master_inserts_peak_change_db)} · RMS ${signed(r.processors.master_inserts_rms_change_db)}${r.processors.nonlinear_inserts.length ? " · nonlinear: " + escape(r.processors.nonlinear_inserts.join(", ")) : ""}</dd>
      <dt>Stereo</dt><dd>correlation ${num(r.stereo.correlation, "", 3)} · side to mid ${num(r.stereo.side_to_mid_db, "dB")}</dd>
      <dt>Premaster integrity</dt><dd>${integrity(r.clipping.premaster)}</dd>
      <dt>Delivery integrity</dt><dd>${integrity(r.clipping.delivery)}</dd></dl>`;
    return `${header}${facts}<div class="intel-grid">${loud}${bands}</div>${staging}${balance}
      <p class="quiet">${escape(observation.score?.meaning || "")}. ${observation.assumptions.map(escape).join(". ")}.</p>
      <div class="tools">${run}<button type="button" data-action="production" data-value="intel-pin:${escape(observation.id)}">Keep as evidence</button></div>`;
  }

  function alternativeMarkup(a, inspected, detail) {
    if (a.status === "excluded") return `<li class="alternative"><h4>${escape(a.id)} · ${escape(a.style)}</h4><p class="quiet">Not offered: ${escape(a.reason)}</p></li>`;
    const preview = inspected.previews?.[a.id];
    const previewControls = !preview ? `<button type="button" data-action="production" data-value="intel-preview:${escape(a.id)}">Render preview</button>`
      : preview.state === "running" ? `<span class="badge">Rendering preview…</span> <button type="button" data-action="production" data-value="intel-refresh">Refresh</button>`
      : preview.state === "failed" ? `<span class="badge error">Preview failed</span> <small>${escape(preview.error || "")}</small>`
      : `<audio controls preload="none" src="${escape("/audio?" + new URLSearchParams({project: detail.project.id, proposal_preview: inspected.proposal.id, alternative: a.id}))}"></audio>`;
    const applied = inspected.decisions.some(d => d.kind === "applied" && d.alternative === a.id);
    const check = verification[a.id];
    const verifyMarkup = !applied ? "" : !check ? `<button type="button" data-action="production" data-value="intel-verify:${escape(a.id)}">Compare with the current render</button>`
      : check.state !== "compared" ? `<p class="quiet">${escape(check.reason || check.state)}</p>`
      : `<table class="intel-table"><caption>Promised and measured · ${check.met ? "all met" : "not all met"}${check.render_current ? "" : " · render is not current"}</caption>
          <thead><tr><th scope="col">Measure</th><th scope="col">Strip</th><th scope="col">Promised</th><th scope="col">Measured</th><th scope="col">Met</th></tr></thead>
          <tbody>${check.rows.map(row => `<tr><td>${escape(row.measure)}</td><td>${escape(row.strip)}</td><td>${num(row.value, "", 2)} ± ${row.tolerance}</td><td>${num(row.measured, "", 2)}</td><td>${row.met ? "yes" : "no"}</td></tr>`).join("")}</tbody></table>
        <small class="quiet">${escape(check.meaning)}</small>`;
    return `<li class="alternative" data-alternative="${escape(a.id)}"><h4>${escape(a.id)} · ${escape(a.style)}${applied ? ` <span class="badge good">Applied</span>` : ""}</h4>
      <p>${escape(a.rationale)}</p>
      <p class="quiet">Measured evidence: ${Object.entries(a.evidence || {}).map(([k, v]) => `${escape(k.replaceAll("_", " "))} ${escape(typeof v === "object" ? JSON.stringify(v) : String(v))}`).join(" · ")}</p>
      <p>Predicted after rendering: ${a.expected.map(e => `${escape(e.measure.replaceAll("_", " "))} on ${escape(e.strip)} ${num(e.value, "", 2)} ± ${e.tolerance}`).join("; ") || "—"}</p>
      ${a.not_predicted?.length ? `<p class="quiet">Not predicted: ${a.not_predicted.map(escape).join("; ")}</p>` : ""}
      <details><summary>Predicted change to the Production (${a.predicted.diff.length})</summary><ul>${a.predicted.diff.map(d => `<li>${escape(d.type.replaceAll("_", " "))} ${escape(d.id || "")}</li>`).join("")}</ul>
        <small>Predicted revision <code>${short(a.predicted.revision)}</code></small></details>
      <div class="tools">${previewControls}</div>${verifyMarkup}</li>`;
  }

  function proposals(detail, production, editable) {
    const entry = mine(proposal, detail, production) ? proposal : null;
    const form = editable ? `<form class="intel-generate" data-production-form="intel-generate">
      <fieldset><legend>Kinds</legend>${Object.entries(kinds?.kinds || {}).map(([k, text]) => `<label class="choice" title="${escape(text)}"><input type="checkbox" name="kind" value="${escape(k)}" ${k === "balance-reference" ? "" : "checked"}> ${escape(k.replaceAll("-", " "))}</label>`).join("")}</fieldset>
      <label>Mix peak <input type="number" name="peak_dbfs" value="-6" min="-30" max="0" step="0.5"> dBFS</label>
      <label>Loudness target <input type="number" name="target_lufs" value="-16" min="-30" max="-8" step="0.5"> LUFS</label>
      <label>True-peak ceiling <input type="number" name="max_true_peak" value="-1" min="-6" max="-0.1" step="0.1"> dBTP</label>
      <button ${busy ? "disabled" : ""}>Suggest alternatives</button>
      <p class="quiet">Computed from the current render of ${escape(production.name)}. Only static gain changes are proposed; no compression or limiting is added.</p></form>` : "";
    if (!kinds) return `<div class="tools"><button type="button" data-action="production" data-value="intel-kinds">Show Production suggestions</button></div>`;
    if (!entry) return form;
    const inspected = entry.inspected, record = inspected.proposal, state = inspected.applicability;
    const offered = record.alternatives.filter(a => a.status === "offered");
    const label = {open: "Open", stale: "Stale: the project changed after generation", applied: "Applied", rejected: "Rejected", withdrawn: "Withdrawn"}[state.state] || state.state;
    const decidedBy = preference("decided-by", "");
    return `${form}<section class="proposal" data-proposal="${escape(record.id)}">
      <p>Proposal <code>${short(record.id)}</code> from r${record.source.project_revision} <span class="badge ${state.state === "stale" ? "historical" : ""}">${escape(label)}</span>
        <span class="badge proposal">Production · not applied until you decide</span></p>
      <p class="quiet">${escape(record.rationale)}</p>
      <ul class="intel-alternatives">${record.alternatives.map(a => alternativeMarkup(a, inspected, detail)).join("")}</ul>
      ${state.state === "open" && offered.length && editable ? `<form class="decision-form" data-production-form="intel-decision" data-proposal="${escape(record.id)}">
        <label>Alternative <select name="alternative">${offered.map(a => `<option value="${escape(a.id)}">${escape(a.id)} · ${escape(a.style)}</option>`).join("")}</select></label>
        <label>Decided by <input name="decided_by" value="${escape(decidedBy)}" maxlength="120" required></label>
        <label class="choice"><input type="checkbox" name="confirm" required> I reviewed this alternative and choose to apply it</label>
        <div class="tools"><button name="intent" value="apply">Apply as one revision</button><button name="intent" value="reject" formnovalidate>Reject Proposal</button></div>
        <small>Applying edits only this Production. Render again, then compare with the promise. Decisions are recorded with the name you enter; Mia does not authenticate it.</small></form>` : ""}
      ${inspected.decisions.length ? `<ul class="decisions">${inspected.decisions.map(d => `<li>${escape(d.kind)} by ${escape(d.attestation?.decided_by || "")} via ${escape(d.attestation?.channel || "")}${d.alternative ? " · " + escape(d.alternative) : ""}</li>`).join("")}</ul>` : ""}
    </section>`;
  }

  function panel(detail, production, editable, source = null) {
    if (!production) return "";
    render = source?.render || null;
    return `<details class="production-intelligence f-structure" ${measured || proposal ? "open" : ""}><summary>${icon("observe")} Measured evidence and suggestions</summary>
      <section aria-label="Measured evidence">${measurement(detail, production)}</section>
      <section aria-label="Production suggestions"><h3>Suggestions</h3>${proposals(detail, production, editable)}</section></details>`;
  }

  async function guarded(label, fn) {
    busy = label;
    try { return await fn(); } finally { busy = null; }
  }

  async function refresh(detail) {
    if (!proposal) return;
    proposal.inspected = await op("proposal_inspect", {project_id: detail.project.id, proposal_id: proposal.inspected.proposal.id});
  }

  // Returns true when the command belonged to this panel.
  async function command(name, arg, detail, production) {
    if (!name.startsWith("intel-")) return false;
    try {
      if (name === "intel-measure") {
        const parameters = render?.run ? {run: render.run} : {};
        const result = await guarded("measure", () => op("analysis_run", {project_id: detail.project.id, revision: detail.revision, method: "production-mix", parameters}));
        measured = {project: detail.project.id, revision: detail.revision, production: production.id, result};
      } else if (name === "intel-pin") {
        await op("analysis_pin", {project_id: detail.project.id, observation_id: arg});
        notice("Kept as project evidence in Review.");
      } else if (name === "intel-kinds") {
        kinds = await op("production_proposal_kinds", {});
      } else if (name === "intel-preview") {
        await op("proposal_preview", {project_id: detail.project.id, proposal_id: proposal.inspected.proposal.id, alternative_id: arg});
        await refresh(detail);
      } else if (name === "intel-refresh") {
        await refresh(detail);
      } else if (name === "intel-verify") {
        verification[arg] = await op("production_proposal_verify", {project_id: detail.project.id, proposal_id: proposal.inspected.proposal.id, alternative_id: arg,
          ...(render?.run ? {run: render.run} : {})});
      }
    } catch (error) { notice(error.message, true); }
    return true;
  }

  async function submit(kind, form, detail, production, submitter) {
    if (!kind.startsWith("intel-")) return false;
    const values = Object.fromEntries(new FormData(form));
    try {
      if (kind === "intel-generate") {
        const chosen = new FormData(form).getAll("kind");
        if (!chosen.length) throw new Error("Choose at least one kind.");
        const inspected = await guarded("generate", () => op("production_proposal_generate", {project_id: detail.project.id, revision: detail.revision,
          production_id: production.id, kinds: chosen, peak_dbfs: Number(values.peak_dbfs), target_lufs: Number(values.target_lufs),
          max_true_peak: Number(values.max_true_peak), ...(render?.run ? {run: render.run} : {})}));
        proposal = {project: detail.project.id, production: production.id, inspected};
        verification = {};
      } else if (kind === "intel-decision") {
        const intent = submitter?.value || "apply";
        const decision = {decided_by: values.decided_by, channel: "browser", human_confirmed: Boolean(values.confirm)};
        if (!decision.decided_by) throw new Error("Enter who is deciding.");
        remember("decided-by", decision.decided_by);
        if (intent === "apply") {
          if (!values.confirm) throw new Error("Confirm that you choose this alternative.");
          const result = await op("proposal_apply", {project_id: detail.project.id, proposal_id: form.dataset.proposal,
            alternative_id: values.alternative, revision: detail.revision, decision});
          notice(result.already_applied ? "This alternative was already applied." : "Applied to the Production as one revision. Render, then compare with the promise.");
        } else {
          await op("proposal_reject", {project_id: detail.project.id, proposal_id: form.dataset.proposal, decision});
        }
        await refresh(detail);
      }
    } catch (error) { notice(error.message, true); }
    return true;
  }

  return {panel, command, submit};
}
