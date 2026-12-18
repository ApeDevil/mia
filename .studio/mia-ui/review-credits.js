// SPDX-License-Identifier: GPL-3.0-or-later
import {preference, remember} from "/ui.js";

const GROUPS = [
  ["unresolved", "Unresolved", "No source names a credit yet."],
  ["inherited", "Inherited", "Suggested by the asset, an exception, the project or your profile; not yet confirmed."],
  ["confirmed", "Confirmed", "Every resolved credit was confirmed by a person."],
];
const MATERIAL = {original: "Original", external: "External", mixed: "Mixed", generated: "Generated", undeclared: "Undeclared"};
const ORIGIN = {asset: "from the asset", item: "exception", project: "project default", profile: "your profile", confirmed: "confirmed"};
const ROLES = [["creator", "Creator"], ["composer", "Composer"], ["performer", "Performer"], ["producer", "Producer"],
  ["material_description", "Material description"], ["language", "Language"]];
const INTENTS = [["private", "Private", "Listening and renders on this machine; pending credits never block them."],
  ["master", "Master", "A human-accepted master: confirm the credits of your own material once."],
  ["export", "Export", "A copy that leaves the workspace: every source must permit redistribution as recorded."]];
const STANDING = {confirmed: ["good", "Confirmed for this render"], reused: ["good", "Confirmed for an earlier render of the same material"],
  outstanding: ["pending", "Not yet confirmed for this output"], uncredited: ["warning", "No credit resolves"]};
const ACTIONS = {external: "Mark as external material", attribute: "Edit attribution", revert: "Revert to defaults"};

export function createReviewCredits({escape, op, notice, selected}) {
  let data = null, key = null, loading = null, error = null, editor = null, busy = false;
  const picked = {assets: new Set(), tracks: new Set(), clips: new Set()};
  const container = () => document.querySelector("[data-review-credits]");
  const paint = () => { const box = container(); if (box) box.innerHTML = body(); };
  const clear = () => { for (const set of Object.values(picked)) set.clear(); };
  const count = () => picked.assets.size + picked.tracks.size + picked.clips.size;
  const selection = () => Object.fromEntries(Object.entries(picked).filter(([, set]) => set.size).map(([name, set]) => [name, [...set]]));
  let detail = null, run = null;
  let final = null, finalError = null, intent = "private", confirming = false;

  async function load(force = false) {
    const wanted = `${detail.project.id}|${run ?? ""}|${detail.revision}`;
    if (!force && (wanted === key || loading === wanted)) return;
    if (key && !key.startsWith(detail.project.id + "|")) { clear(); editor = null; }
    loading = wanted;
    try {
      const args = {project_id: detail.project.id};
      if (typeof run === "string") args.run = run;
      [data, final] = await Promise.all([op("output_credits", args), op("output_finalize", {...args, intent})]);
      error = null; finalError = null;
    } catch (failure) { error = failure.message; }
    if (loading === wanted) { key = wanted; loading = null; }
    paint();
  }

  function markup(current, shownRun) {
    detail = current; run = shownRun;
    void load();
    return `<div class="review-credits" data-review-credits aria-live="polite">${body()}</div>`;
  }

  const trackNames = () => {
    const p = detail.project, names = {};
    for (const track of [...(p.tracks || []), ...(p.audio_tracks || []), ...(p.vocal_tracks || [])]) names[track.id] = track.name || track.id;
    return names;
  };

  function uses(subject, names) {
    const refs = subject.provenance?.references || [];
    if (!refs.length) return subject.id === "project" ? "The arrangement" : "Not placed in the current score";
    const clips = refs.filter(ref => ref.kind === "audio-clip"), instruments = refs.filter(ref => ref.kind === "instrument");
    const tracks = [...new Set(clips.map(ref => names[ref.track] || ref.track))];
    const parts = [];
    if (clips.length) parts.push(`${clips.length} ${clips.length === 1 ? "clip" : "clips"} on ${tracks.map(escape).join(", ")}`);
    if (instruments.length) parts.push(`Instrument ${[...new Set(instruments.map(ref => ref.instrument))].map(escape).join(", ")}`);
    return parts.join(" · ");
  }

  function credits(subject) {
    const shown = subject.items.filter(item => item.status !== "unresolved");
    if (!shown.length) return `<small class="quiet">No credits resolve</small>`;
    return shown.map(item => `<small><span class="quiet">${ROLES.find(([role]) => role === item.role)[1]}</span> ${escape(item.value)}
      <span class="badge ${item.status === "confirmed" ? "good" : "pending"}">${ORIGIN[item.origin] || item.origin}</span>${item.differs ? ' <span class="badge warning">differs from the current suggestion</span>' : ""}</small>`).join("<br>");
  }

  function row(subject, names) {
    const project = subject.id === "project", restricted = subject.permissions?.restrictions || [];
    const check = project || data.protected ? "" : `<input type="checkbox" data-credit-subject="${escape(subject.id)}" ${picked.assets.has(subject.id) ? "checked" : ""} aria-label="Select ${escape(subject.name)}">`;
    return `<li class="credit-row" data-credit-row="${escape(subject.id)}">
      <label class="credit-name">${check}<strong>${escape(subject.name)}</strong></label>
      <span class="credit-badges"><span class="badge">${project ? "Project" : MATERIAL[subject.material] || subject.material}</span>
        ${subject.marked_external ? '<span class="badge warning" data-credit-marked>Marked external</span>' : ""}
        ${subject.permissions?.status === "unresolved" ? '<span class="badge pending">Permissions unresolved</span>' : ""}
        ${restricted.map(name => `<span class="badge historical">${escape(name)}</span>`).join(" ")}</span>
      <small class="quiet">${uses(subject, names)}</small>
      <div class="credit-values">${credits(subject)}</div></li>`;
  }

  function trackChoices(names) {
    const used = new Set();
    for (const subject of data.subjects) for (const ref of subject.provenance?.references || []) if (ref.track) used.add(ref.track);
    const p = detail.project, assets = new Set(data.subjects.map(subject => subject.id));
    for (const track of p.tracks || []) {
      const instrument = (p.instruments || []).find(item => item.id === track.instrument);
      if (instrument?.assets?.some(asset => assets.has(asset))) used.add(track.id);
    }
    if (!used.size) return "";
    return `<fieldset class="credit-tracks"><legend>Select whole tracks</legend>${[...used].map(id =>
      `<label><input type="checkbox" data-credit-track="${escape(id)}" ${picked.tracks.has(id) ? "checked" : ""}> ${escape(names[id] || id)}</label>`).join("")}</fieldset>`;
  }

  function editorMarkup() {
    if (!editor) return "";
    const names = Object.fromEntries(data.subjects.map(subject => [subject.id, subject.name]));
    const form = editor.action === "attribute" ? `<div class="credit-fields">${ROLES.map(([role, label]) =>
      `<label>${label} <input name="${role}" data-credit-value="${role}" maxlength="${role === "language" ? 35 : role === "material_description" ? 300 : 180}"
        value="${escape(editor.values[role] || "")}"></label>`).join("")}</div>
      <p class="quiet">Empty fields stay as they are. Credits an asset states itself are kept.</p>
      <button type="button" data-credit-preview>Preview</button>` : "";
    const outcome = editor.preview ? `<ul class="credit-outcomes">${editor.preview.outcomes.map(entry => `<li data-credit-outcome="${escape(entry.subject)}">
        <strong>${escape(names[entry.subject] || entry.name)}</strong>
        <small>${entry.changes.length ? "Changes " + entry.changes.map(change => change === "external" ? "the external mark" : change.replace("_", " ")).join(", ") : "Nothing changes"}</small>
        ${entry.kept.length ? `<small class="quiet" data-credit-kept> Kept from the asset: ${entry.kept.map(role => role.replace("_", " ")).join(", ")}</small>` : ""}
        ${entry.via.length > 1 ? `<small class="quiet"> Named ${entry.via.length} times in the selection; edited once</small>` : ""}</li>`).join("")}</ul>` : "";
    const changes = editor.preview?.outcomes.some(entry => entry.changes.length);
    return `<section class="credit-editor surface" data-credit-editor="${editor.action}" aria-label="${ACTIONS[editor.action]}">
      <h4>${ACTIONS[editor.action]}</h4>${form}${outcome}
      ${editor.error ? `<p class="error">${escape(editor.error)}</p>` : ""}
      <div class="tools"><button type="button" class="primary" data-credit-apply ${changes && !busy ? "" : "disabled"}>Apply</button>
        <button type="button" data-credit-cancel>Cancel</button></div></section>`;
  }

  function body() {
    if (error) return `<p class="error">${escape(error)}</p>`;
    if (!data || data.project_id !== detail?.project.id) return `<p class="quiet">Reading the credits of this song…</p>`;
    const names = trackNames(), by = Object.fromEntries(data.subjects.map(subject => [subject.id, subject]));
    const source = data.render ? `the r${data.render.revision ?? "?"} render${data.render.current ? "" : " (not current)"}` : "the current song (not rendered yet)";
    const groups = GROUPS.map(([group, title, meaning]) => {
      const members = data.groups[group].map(id => by[id]).filter(Boolean);
      return `<section class="credit-group" data-credit-group="${group}"><h4>${title} <small class="quiet">${members.length}</small></h4>
        <p class="quiet">${meaning}</p>${members.length ? `<ul>${members.map(subject => row(subject, names)).join("")}</ul>` : ""}</section>`;
    }).join("");
    const arrangement = selected?.();
    const actions = data.protected ? '<p class="quiet">This reference project is protected; its credits are read-only.</p>'
      : `${trackChoices(names)}<div class="credit-actions tools" role="group" aria-label="Edit selected material">
        <small class="quiet" data-credit-count>${count()} selected</small>
        ${arrangement ? `<button type="button" data-credit-arrangement>Add the Arrangement selection</button>` : ""}
        ${Object.entries(ACTIONS).map(([action, label]) => `<button type="button" data-credit-action="${action}" ${count() && !editor ? "" : "disabled"}>${label}</button>`).join("")}
        ${count() ? `<button type="button" data-credit-clear>Clear selection</button>` : ""}</div>${editorMarkup()}`;
    return `<p class="quiet" data-credit-source>Material used by ${source}. ${data.pending
      ? `${data.pending} ${data.pending === 1 ? "item has" : "items have"} pending credits; private previews and renders are not blocked.`
      : "No credits are pending."}${data.summary.unresolved_permissions ? ` ${data.summary.unresolved_permissions} with unresolved permissions.` : ""}</p>
      ${groups}${actions}${finalMarkup()}`;
  }

  const roleName = role => ROLES.find(([name]) => name === role)?.[1] || role;
  const creditText = credits => Object.entries(credits).map(([role, value]) => `${roleName(role)} ${escape(value)}`).join(" · ") || "No credits resolve";

  function finalMarkup() {
    if (!final) return finalError ? `<p class="error">${escape(finalError)}</p>` : "";
    const choices = INTENTS.map(([value, label, meaning]) => `<label title="${escape(meaning)}"><input type="radio" name="final-intent"
      data-final-intent="${value}" value="${value}" ${intent === value ? "checked" : ""}> ${label}</label>`).join("");
    const meaning = INTENTS.find(([value]) => value === intent)[2];
    const contributions = final.contributions.map(entry => { const [tone, label] = STANDING[entry.status];
      return `<li data-final-contribution="${escape(entry.subject)}"><strong>${escape(entry.name)}</strong>
        <span class="badge ${tone}">${label}</span><small>${creditText(entry.credits)}</small></li>`; }).join("");
    const contributors = final.contributors.map(person => `${escape(person.name)} <span class="quiet">(${person.roles.map(roleName).join(", ")})</span>`).join("; ");
    const exceptions = final.exceptions.map(entry => `<li data-final-exception="${escape(entry.subject)}"><strong>${escape(entry.name)}</strong>
      <span class="badge">${MATERIAL[entry.material] || entry.material}</span>${entry.marked_external ? ' <span class="badge warning">Marked external</span>' : ""}
      <small>${creditText(entry.credits)}${entry.permissions ? ` · permissions ${entry.permissions.status}${entry.permissions.restrictions.length ? ": " + entry.permissions.restrictions.map(escape).join(", ") : ""}` : ""}</small></li>`).join("");
    const requirements = final.requirements.map(entry => `<li data-final-requirement="${entry.kind}">${escape(entry.detail)}</li>`).join("");
    const blockers = final.blockers.map(entry => `<li data-final-blocker="${escape(entry.subject)}">${escape(entry.reason)}</li>`).join("");
    const credited = final.contributions.filter(entry => Object.keys(entry.credits).length);
    const open = final.render && !final.blockers.length && credited.some(entry => entry.status === "outstanding") && !final.protected;
    const state = final.ready ? `<p class="final-ready" data-final-ready>Ready for this ${intent} output.</p>`
      : final.requirements.length ? `<p class="quiet">Outstanding for this ${intent} output:</p>` : "";
    return `<section class="final-credits surface" data-final-credits aria-label="Final credits for this output">
      <h4>Final credits for this output</h4>
      <fieldset class="final-intents"><legend>Intended output</legend>${choices}</fieldset><p class="quiet">${meaning}</p>
      <h5>Your original contributions</h5>${contributions ? `<ul>${contributions}</ul>` : '<p class="quiet">None in this output.</p>'}
      <p data-final-contributors><span class="quiet">Contributors</span> ${contributors || "none credited yet"}</p>
      <h5>Exceptions</h5>${exceptions ? `<ul>${exceptions}</ul><p class="quiet">Their credits stay as their sources state them; they are not confirmed on your behalf.</p>` : '<p class="quiet">No external material.</p>'}
      ${finalError ? `<p class="error" role="alert">${escape(finalError)}</p>` : ""}${state}${requirements ? `<ul class="final-requirements">${requirements}</ul>` : ""}
      ${blockers ? `<p class="error">Refused for this ${intent} output; credits cannot change permissions:</p><ul class="final-blockers">${blockers}</ul>` : ""}
      ${open ? `<form class="final-confirm" data-final-form>
        <label>Decided by <input name="decided_by" value="${escape(preference("decided-by", ""))}" maxlength="120" required></label>
        <label><input type="checkbox" name="confirm" required> I confirm these credits of my original material for this output.</label>
        <button type="submit" class="primary" data-final-confirm ${confirming ? "disabled" : ""}>Confirm credits once</button></form>`
        : final.confirmation ? `<p class="quiet" data-final-confirmed>Confirmed for this render on ${escape(final.confirmation.at)}.</p>`
        : credited.length && credited.every(entry => entry.status === "reused") ? '<p class="quiet" data-final-confirmed>Confirmed for an earlier render of the same material; nothing to confirm again.</p>' : ""}
    </section>`;
  }

  async function finalize(form) {
    const values = Object.fromEntries(new FormData(form));
    const decision = {decided_by: String(values.decided_by || "").trim(), channel: "browser", human_confirmed: Boolean(values.confirm)};
    if (!decision.decided_by) { finalError = "Enter who is deciding."; paint(); return; }
    remember("decided-by", decision.decided_by);
    confirming = true; paint();
    try {
      const args = {project_id: detail.project.id, revision: final.revision, intent, fingerprint: final.fingerprint, decision};
      if (typeof run === "string") args.run = run;
      await op("output_credits_confirm", args);
      notice("Credits confirmed once for this output; permissions, the score and the audio are unchanged.");
      confirming = false;
      await load(true);
    } catch (failure) { confirming = false; finalError = failure.message; paint(); }
  }

  async function preview() {
    busy = true; paint();
    try {
      const values = Object.fromEntries(Object.entries(editor.values).filter(([, value]) => value.trim()));
      editor.preview = await op("credit_exceptions_edit", {project_id: detail.project.id, revision: data.revision, selection: selection(),
        action: editor.action, ...(editor.action === "attribute" ? {values} : {}), preview:true});
      editor.sent = values; editor.error = null;
    } catch (failure) { editor.preview = null; editor.error = failure.message; }
    busy = false; paint();
  }

  async function apply() {
    busy = true; paint();
    try {
      const result = await op("credit_exceptions_edit", {project_id: detail.project.id, revision: data.revision, selection: selection(),
        action: editor.action, ...(editor.action === "attribute" ? {values: editor.sent} : {})});
      const changed = result.outcomes.filter(entry => entry.changes.length).length;
      editor = null; clear();
      notice(`Credits updated for ${changed} ${changed === 1 ? "item" : "items"}; the score, the audio and their rights are unchanged.`);
      busy = false;
      await load(true);
    } catch (failure) { busy = false; editor.error = failure.message; paint(); }
  }

  document.addEventListener("change", event => {
    const target = event.target;
    if (!target.closest?.("[data-review-credits]")) return;
    const subject = target.dataset.creditSubject, track = target.dataset.creditTrack;
    if (target.dataset.finalIntent) { intent = target.dataset.finalIntent; void load(true); return; }
    if (subject) picked.assets[target.checked ? "add" : "delete"](subject);
    else if (track) picked.tracks[target.checked ? "add" : "delete"](track);
    else return;
    paint();
  });
  document.addEventListener("submit", event => {
    const form = event.target.closest?.("[data-review-credits] [data-final-form]");
    if (!form) return;
    event.preventDefault();
    if (!confirming) void finalize(form);
  });
  document.addEventListener("input", event => {
    const role = event.target.dataset?.creditValue;
    if (role && editor) { editor.values[role] = event.target.value; editor.preview = null; }
  });
  document.addEventListener("click", event => {
    const target = event.target.closest?.("[data-review-credits] button");
    if (!target || busy) return;
    const data_ = target.dataset;
    if (data_.creditAction) {
      editor = {action: data_.creditAction, values: {}, preview: null, error: null};
      if (editor.action === "attribute") { paint(); container()?.querySelector("[data-credit-value]")?.focus(); }
      else void preview();
    } else if ("creditPreview" in data_) void preview();
    else if ("creditApply" in data_) void apply();
    else if ("creditCancel" in data_) { editor = null; paint(); container()?.querySelector("[data-credit-action]")?.focus(); }
    else if ("creditClear" in data_) { clear(); paint(); }
    else if ("creditArrangement" in data_) {
      const chosen = selected?.();
      if (chosen?.clip) picked.clips.add(chosen.clip); else if (chosen?.track) picked.tracks.add(chosen.track);
      paint();
    }
  });

  return {markup, reload: () => detail && load(true)};
}
