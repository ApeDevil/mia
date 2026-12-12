// SPDX-License-Identifier: GPL-3.0-or-later
import {button, icon, options} from "/ui.js";
import {createCurveEditor} from "/curve-editor.js";
import {createProductionIntelligence} from "/production-intelligence.js";

// Productions: how the performed music becomes delivered audio. Every change is one exact-revision Core
// transaction (production_edit replaces one part of the Production); temporary monitoring lives elsewhere.
const PROCESSOR_LABEL = {gain: "Gain", highpass: "High-pass", lowpass: "Low-pass", peak: "Peak EQ", low_shelf: "Low shelf",
  high_shelf: "High shelf", compressor: "Compressor", limiter: "Limiter", reverb: "Reverb (insert)", reverb_wet: "Reverb (wet return)",
  delay: "Delay", "legacy.track_effects": "Legacy Track effects", "legacy.compressor": "Legacy master compressor"};
const LOUDNESS = [["none", "None (unchanged)"], ["gain", "Static gain to target"], ["loudnorm-dynamic", "Dynamic loudnorm (explicit)"], ["legacy-loudnorm", "Legacy loudnorm"]];

export function createProductionUI({escape, op, redraw, notice, listen = () => {}, jobEvents = null}) {
  let registry = null, busy = false;
  const intelligence = createProductionIntelligence({escape, op, notice});
  const responses = new Map(), pending = new Set();

  const selected = p => (p.productions || []).find(item => item.id === p.selected_production) || null;
  const trackList = p => [...p.tracks, ...(p.vocal_tracks || []), ...(p.audio_tracks || [])];
  const kindOf = track => track.voice ? "vocal" : track.instrument ? "instrumental" : "audio";

  async function ensureRegistry() {
    if (!registry) registry = await op("production_processors", {});
    return registry;
  }

  async function transact(detail, action, args) {
    if (busy) throw new Error("Wait for the current edit to finish.");
    busy = true;
    try { return await op(action, {project_id: detail.project.id, revision: detail.revision, ...args}); }
    finally { busy = false; }
  }

  // ---- Selector beside the Performance selector --------------------------------------------------------
  function toolbar(detail) {
    const p = detail.project;
    if (p.schema_version !== 2) return "";
    const current = p.selected_production || "legacy";
    const active = selected(p);
    const choices = [["legacy", "Legacy (Track mix settings)"], ...(p.productions || []).map(item => [item.id, item.name])];
    return `<span class="toolbar-divider"></span><label class="production-select f-structure" title="The Production that renders">
      ${icon("structure")}<span class="sr-only">Production</span>
      <select id="production-select" aria-label="Production used by the next render" ${detail.protected ? "disabled" : ""}>${options(choices, current)}</select></label>
      ${detail.protected ? "" : `<details class="toolbar-menu production-menu"><summary class="icon-button" title="Production actions" aria-label="Production actions">${icon("mixer")}</summary>
        <div class="toolbar-popover" role="group" aria-label="Production actions">
        <form class="tools" data-production-form="create"><label>New Production <input name="name" maxlength="100" required placeholder="Name"></label>
          <label>Start from <select name="derive">${options([["legacy", "Legacy (exact copy)"], ["blank", "Blank (unity, no processing)"]], "legacy")}</select></label><button>Create</button></form>
        ${active ? `<form class="tools" data-production-form="duplicate"><label>Copy of ${escape(active.name)} <input name="name" maxlength="100" value="${escape(active.name + " copy")}"></label><button>${icon("duplicate")} Duplicate</button></form>
        <form class="tools" data-production-form="rename"><label>Rename <input name="name" maxlength="100" required value="${escape(active.name)}"></label><button>Rename</button></form>
        <button type="button" data-action="production" data-value="remove">${icon("delete")} Remove ${escape(active.name)}</button>` : ""}
        <p class="quiet">Composition and Performances stay unchanged. The selected Production decides how the next render is mixed and mastered.</p></div></details>`}`;
  }

  // ---- Processor parameters and their measured behaviour -------------------------------------------------
  function parameterFields(processor, values, prefix) {
    const spec = registry?.[processor];
    if (!spec) return "";
    return Object.entries(spec.parameters).map(([key, p]) => `<label>${escape(key.replaceAll("_", " "))} <span class="quiet">${escape(p.unit)}</span>
      <input type="number" name="${prefix}${key}" min="${p.minimum}" max="${p.maximum}" step="any" value="${values?.[key] ?? p.default}" required></label>`).join("");
  }

  function responseKey(insert) { return insert.processor + ":" + JSON.stringify(insert.parameters || {}); }

  function loadResponse(insert) {
    const k = responseKey(insert);
    if (responses.has(k) || pending.has(k)) return;
    pending.add(k);
    op("production_processor_response", {processor: insert.processor, parameters: insert.parameters || {}})
      .then(result => { responses.set(k, result); redraw("production"); })
      .catch(error => notice(error.message, true)).finally(() => pending.delete(k));
  }

  // A true picture: the curve the Core measured by running the processor.
  function curve(insert) {
    const r = responses.get(responseKey(insert));
    if (!r) { loadResponse(insert); return `<p class="quiet">Measuring…</p>`; }
    const W = 240, H = 80;
    let xs, ys, lo, hi, caption;
    if (r.kind === "frequency") {
      xs = r.frequency_hz.map(f => Math.log10(f / 20) / 3); ys = r.magnitude_db; lo = Math.min(-24, ...ys); hi = Math.max(12, ...ys);
      caption = `Measured magnitude, 20 Hz – 20 kHz (${Math.min(...ys).toFixed(1)} to ${Math.max(...ys).toFixed(1)} dB)`;
    } else if (r.kind === "transfer") {
      xs = r.input_db.map(v => (v + 60) / 60); ys = r.output_db; lo = -60; hi = 6;
      caption = `Measured output vs input level, ${r.signal}`;
    } else {
      xs = r.energy_db.map((_, i, all) => i / (all.length - 1)); ys = r.energy_db.map(v => Math.max(v, -90)); lo = -90; hi = Math.max(0, ...ys);
      caption = `Measured impulse energy decay, ${r.window_ms} ms windows over 3 s`;
    }
    const pts = xs.map((x, i) => `${(x * W).toFixed(1)},${(H - (ys[i] - lo) / (hi - lo) * H).toFixed(1)}`).join(" ");
    const zero = H - (0 - lo) / (hi - lo) * H;
    return `<figure class="processor-curve"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(caption)}">
      <line class="axis" x1="0" x2="${W}" y1="${zero}" y2="${zero}"/>${r.kind === "transfer" ? `<line class="axis" x1="0" y1="${H - (-60 - lo) / (hi - lo) * H}" x2="${W}" y2="${zero}"/>` : ""}
      <polyline points="${pts}"/></svg><figcaption class="quiet">${escape(caption)}</figcaption></figure>`;
  }

  // ---- Mixer: compact vertical strips ------------------------------------------------------------------
  // Every strip edit (fader, balance, routing, sends, inserts, buses, lanes) is staged in one working copy of
  // the Production and applied as one exact-revision production_edit. Mute and solo are temporary monitoring of
  // the loaded stem set and never write the Production. Meters show measurements of a render, never a simulation.
  const FADER = {low: -80, high: 24};
  const toPosition = db => db <= -40 ? (db + 80) / 40 * 20 : 20 + (db + 40) / 64 * 80;   // 0..100, unity at 82.5
  const toDb = position => Math.round((position <= 20 ? position / 20 * 40 - 80 : (position - 20) / 80 * 64 - 40) * 10) / 10;
  let staged = null, inspecting = null, automationSpec = null, lastDetail = null, lastReview = null, lastMonitor = null;
  let audition = null;   // {job, state, start, end, revision, error, result}
  const clone = value => JSON.parse(JSON.stringify(value));
  const slug = name => (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "bus").slice(0, 60);
  const unique = (base, taken) => { let id = base, n = 2; while (taken.has(id)) id = `${base}-${n++}`; return id; };

  function working(detail) {
    const committed = selected(detail.project);
    if (!committed) { staged = null; return null; }
    if (staged && staged.id !== committed.id) staged = null;
    return staged ? staged.production : committed;
  }
  function stage(detail, part, change) {
    const committed = selected(detail.project);
    if (!staged) staged = {id: committed.id, production: clone(committed), parts: new Set()};
    change(staged.production);
    if (pruneLanes(staged.production)) staged.parts.add("automation");
    if (part === "structure") ["channels", "buses", "master", "automation"].forEach(item => staged.parts.add(item));
    else staged.parts.add(part);
    if (JSON.stringify(staged.production) === JSON.stringify(committed)) staged = null;
  }
  // Mirror of the Core's pruning: a lane whose channel, send, bus or insert is gone leaves with it.
  function pruneLanes(production) {
    const before = (production.automation || []).length;
    if (!before) return false;
    const channels = new Map(production.channels.map(c => [c.track, c]));
    const buses = new Set(production.buses.map(b => b.id));
    const inserts = new Set([...production.master.inserts, ...production.buses.flatMap(b => b.inserts), ...production.channels.flatMap(c => c.inserts)].map(i => i.id));
    production.automation = production.automation.filter(({target: t}) =>
      t.kind === "master" ? production.master.headroom === "none"
      : t.kind === "bus" ? buses.has(t.bus) : t.kind === "insert" ? inserts.has(t.insert)
      : t.kind === "send" ? Boolean(channels.get(t.track)?.sends?.some(s => s.id === t.send)) : channels.has(t.track));
    return production.automation.length !== before;
  }
  function ensureChannel(production, trackId) {
    let channel = production.channels.find(c => c.track === trackId);
    if (!channel) {
      channel = {track: trackId, output: production.default_channel.output, gain_db: 0, pan: 0, inserts: [], sends: []};
      production.channels.push(channel);
    }
    return channel;
  }
  function owner(production, key) {
    if (key === "master") return production.master;
    const cut = key.indexOf(":"), kind = key.slice(0, cut), id = key.slice(cut + 1);
    return kind === "bus" ? production.buses.find(b => b.id === id) : ensureChannel(production, id);
  }
  const partOf = key => key === "master" ? "master" : key.startsWith("bus:") ? "buses" : "channels";

  async function applyStaged(detail, extra = {}) {
    if (!staged && !Object.keys(extra).length) return;
    const production = staged ? staged.production : clone(selected(detail.project));
    const parts = new Set([...(staged?.parts || []), ...Object.keys(extra)]);
    Object.assign(production, extra);
    const changes = Object.fromEntries([...parts].map(part => [part, production[part]]));
    await transact(detail, "production_edit", {production_id: production.id, changes});
    staged = null;
  }

  // The render whose measurements the meters show: this Production's current render, else its newest.
  function meterSource(review, production) {
    const mine = (review?.renders || []).filter(r => r.production?.id === production.id && r.meters);
    const current = mine.find(r => r.current) || mine.find(r => r.production_current);
    if (current) return {render: current, state: "measured"};
    return mine.length ? {render: mine.at(-1), state: "outdated"} : null;
  }

  const meterScale = db => db == null ? 0 : Math.max(0, Math.min(100, (db + 60) / 66 * 100));
  function meterMarkup(name, source, key) {
    const m = source?.render.meters?.[key];
    if (!m) return `<div class="strip-meter" data-state="unavailable" role="img" aria-label="${escape(name)}: no measurement"><span class="meter-note">No measurement</span></div>`;
    const state = m.silent ? "silent" : source.state;
    const bars = [0, 1].map(i => {
      const peak = m.peak_dbfs[i] ?? m.peak_dbfs[0], level = m.max_rms_300ms_dbfs[i] ?? m.max_rms_300ms_dbfs[0];
      const tone = peak == null ? "" : peak > 0 ? "over" : peak > -6 ? "hot" : "";
      return `<span class="meter-bar ${tone}"><span class="meter-fill" style="--level:${meterScale(level)}%"></span><span class="meter-peak" style="--level:${meterScale(peak)}%"></span></span>`;
    }).join("");
    const peaks = m.peak_dbfs.filter(v => v != null);
    const top = peaks.length ? Math.max(...peaks) : null;
    const words = state === "silent" ? "silent" : `peak ${top?.toFixed(1)} dBFS, loudest 300 ms RMS ${Math.max(...m.max_rms_300ms_dbfs.filter(v => v != null)).toFixed(1)} dBFS`;
    return `<div class="strip-meter" data-state="${state}" role="img" aria-label="${escape(name)} ${state === "outdated" ? "(earlier render) " : ""}${words}"
      title="${state === "outdated" ? "Measured in an earlier render of this Production" : "Measured in the current render"}">${bars}
      <span class="meter-readout">${state === "silent" ? "Silent" : top == null ? "—" : top.toFixed(1)}</span>${m.over_full_scale ? `<span class="meter-over" title="The float signal exceeds 0 dBFS; it is not clipped until a fixed-point delivery">&gt;0 dBFS</span>` : ""}</div>`;
  }

  function faderMarkup(name, key, value, {disabled = false, automated = false, label = "Fader"} = {}) {
    return `<div class="strip-fader ${automated ? "automated" : ""}">
      <input type="range" class="fader" min="0" max="100" step="0.1" value="${toPosition(value).toFixed(2)}" data-mix-strip="${escape(key)}" data-mix-field="fader"
        aria-label="${escape(name)} ${label}" aria-valuetext="${value} dB" ${disabled || automated ? "disabled" : ""}>
      <label class="strip-number"><span class="sr-only">${escape(name)} ${label} dB</span><input type="number" min="${FADER.low}" max="${FADER.high}" step="0.1" value="${value}"
        data-mix-strip="${escape(key)}" data-mix-field="gain" ${disabled || automated ? "disabled" : ""}><small>dB</small></label>
      ${automated ? `<small class="quiet" title="An automation lane replaces this value during the render">Automated</small>` : ""}</div>`;
  }

  function monitorToggles(name, id, monitor) {
    const loaded = monitor?.loaded?.includes(id);
    const values = monitor?.settings?.[id] || {};
    const hint = loaded ? "Temporary monitoring of the loaded stem" : "Load this render's stems in the Stem monitor to listen";
    return `<div class="strip-monitor" title="${hint}">${["mute", "solo"].map(control => `<label class="toggle"><input type="checkbox" data-stem="${escape(id)}" data-monitor="${control}"
      ${values[control] ? "checked" : ""} ${loaded ? "" : "disabled"} aria-label="${control === "mute" ? "Mute" : "Solo"} ${escape(name)} (temporary)">${control === "mute" ? "M" : "S"}</label>`).join("")}</div>`;
  }

  function insertChips(inserts, key, editable) {
    return `<ul class="strip-inserts" aria-label="Inserts">${inserts.map((insert, index) => `<li><button type="button" class="chip ${insert.bypass ? "bypassed" : ""}
      ${inspecting === `${key}|${index}` ? "aria-pressed=\"true\"" : ""}" data-action="production" data-value="inspect:${escape(key)}|${index}"
      title="${escape(PROCESSOR_LABEL[insert.processor] || insert.processor)}${insert.bypass ? " (bypassed)" : ""}">${escape(PROCESSOR_LABEL[insert.processor] || insert.processor)}</button></li>`).join("")}
      ${editable ? `<li><button type="button" class="chip add" data-action="production" data-value="inspect:${escape(key)}|new" aria-label="Add insert">+ Insert</button></li>` : ""}</ul>`;
  }

  function stripLanes(production, key) {
    const lanes = production.automation || [];
    if (key === "master") return lanes.filter(l => l.target.kind === "master" || (l.target.kind === "insert" && production.master.inserts.some(i => i.id === l.target.insert)));
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "bus") {
      const bus = production.buses.find(b => b.id === id);
      return lanes.filter(l => (l.target.kind === "bus" && l.target.bus === id) || (l.target.kind === "insert" && bus?.inserts.some(i => i.id === l.target.insert)));
    }
    const channel = production.channels.find(c => c.track === id);
    return lanes.filter(l => ((l.target.kind === "channel" || l.target.kind === "send") && l.target.track === id)
      || (l.target.kind === "insert" && channel?.inserts.some(i => i.id === l.target.insert)));
  }

  function strip({name, key, kind, family, glyph, production, detail, source, review, monitor, body}) {
    const lanes = stripLanes(production, key);
    return `<article class="strip strip-${kind} ${family}" data-strip="${escape(key)}">
      <header>${icon(glyph)}<span class="strip-kind">${{channel: "Channel", group: "Group", aux: "Aux return", master: "Master"}[kind]}</span>
        <h3 title="${escape(name)}">${escape(name)}</h3></header>
      ${body.top || ""}
      <div class="strip-body">${meterMarkup(name, source, key)}${body.fader}</div>
      ${body.bottom || ""}
      <button type="button" class="chip lanes ${lanes.length ? "active" : ""}" data-action="production" data-value="inspect:${escape(key)}|lanes"
        aria-pressed="${inspecting === key + "|lanes"}">Automation${lanes.length ? ` · ${lanes.length}` : ""}</button>
</article>`;
  }

  function mixer(detail, review = null, monitor = null) {
    const p = detail.project;
    lastDetail = detail; lastReview = review; lastMonitor = monitor;
    if (p.schema_version !== 2) return "";
    if (!registry) { ensureRegistry().then(() => redraw("production")).catch(error => notice(error.message, true)); }
    if (!automationSpec) op("production_automation_parameters", {}).then(result => { automationSpec = result; redraw("production"); }).catch(() => {});
    const committed = selected(p);
    const production = working(detail);
    const header = `<section class="surface production-header f-structure"><div class="section-heading"><div>${icon("structure")}
      <h2>${production ? escape(production.name) : "Legacy production"}</h2></div><div class="tools">${toolbar(detail)}</div></div>
      ${production ? "" : `<p class="quiet">Legacy renders from each Track's mix settings, ensemble overrides and the project mastering, exactly as in 0.9. Create a Production to mix with groups, aux returns, automation and explicit master processing.</p>`}</section>`;
    if (!production) return `<div id="production-mixer-root">${header}</div>`;
    const editable = !detail.protected;
    const source = meterSource(review, committed);
    const groups = production.buses.filter(b => b.kind !== "aux"), auxes = production.buses.filter(b => b.kind === "aux");
    const lanesOf = key => new Set((production.automation || []).map(l => JSON.stringify([l.target.kind, l.target.track, l.target.send, l.target.bus, l.target.parameter])));
    const automated = lanesOf();
    const isAutomated = (kind, parameter, extra = {}) => automated.has(JSON.stringify([kind, extra.track, extra.send, extra.bus, parameter]));
    const status = !source ? `<span class="badge">No render of this Production · meters unavailable</span>`
      : source.state === "measured" ? `<span class="badge good">Meters: current render</span>`
      : `<span class="badge historical" title="${escape((source.render.outdated || []).join(", "))}">Meters: earlier render · ${escape((source.render.outdated || ["outdated"])[0])}</span>`;
    const pendingBar = staged ? `<div class="mixer-pending" role="status"><span class="badge pending">${staged.parts.size} unapplied ${staged.parts.size === 1 ? "part" : "parts"}</span>
      <span class="quiet">Staged in the browser only. Apply validates them together as one revision; render to hear them.</span>
      <button type="button" class="primary" data-action="production" data-value="apply">Apply as one revision</button>
      <button type="button" data-action="production" data-value="discard">Discard</button></div>` : "";
    const channelStrips = trackList(p).map(track => {
      const entry = production.channels.find(c => c.track === track.id);
      const c = entry || {track: track.id, output: production.default_channel.output, gain_db: 0, pan: 0, inserts: [], sends: []};
      const key = "channel:" + track.id, kind = kindOf(track);
      const sends = (c.sends || []).map((send, index) => `<li><span class="send-name" title="${escape(send.tap)}">→ ${escape(production.buses.find(b => b.id === send.target)?.name || send.target)}${send.tap === "pre-fader" ? " · pre" : ""}</span>
        <input type="number" min="-80" max="12" step="0.5" value="${send.level_db}" data-mix-strip="${escape(key)}" data-mix-field="send" data-index="${index}" aria-label="Send to ${escape(send.target)} level dB"
          ${editable && !isAutomated("send", "level_db", {track: track.id, send: send.id}) ? "" : "disabled"}>
        ${editable ? `<button type="button" class="icon-button" data-action="production" data-value="remove-send:${escape(track.id)}:${index}" aria-label="Remove send">${icon("delete")}</button>` : ""}</li>`).join("");
      return strip({name: track.name, key, kind: "channel", family: {vocal: "f-voice", audio: "f-audio", instrumental: "f-composition"}[kind],
        glyph: {vocal: "sung", instrumental: "instrument", audio: "audio"}[kind], production, detail, source, review, monitor, body: {
          top: `<label class="strip-route"><span>Out</span><select data-mix-strip="${escape(key)}" data-mix-field="output" ${editable ? "" : "disabled"} aria-label="${escape(track.name)} output">${options(groups.map(b => [b.id, b.name]), c.output)}</select></label>
            ${insertChips(c.inserts, key, editable)}
            <ul class="strip-sends" aria-label="Sends">${sends}${editable && auxes.length ? `<li><button type="button" class="chip add" data-action="production" data-value="add-send:${escape(track.id)}">+ Send</button></li>` : ""}</ul>
            <label class="strip-balance"><span>Bal</span><input type="range" min="-1" max="1" step="0.01" value="${c.pan ?? 0}" data-mix-strip="${escape(key)}" data-mix-field="pan"
              aria-label="${escape(track.name)} balance" aria-valuetext="${c.pan ?? 0}" ${editable && !isAutomated("channel", "pan", {track: track.id}) ? "" : "disabled"}><output>${(c.pan ?? 0).toFixed(2)}</output></label>`,
          fader: faderMarkup(track.name, key, c.gain_db ?? 0, {disabled: !editable, automated: isAutomated("channel", "gain_db", {track: track.id})}),
          bottom: monitorToggles(track.name, track.id, monitor)}});
    }).join("");
    const busStrips = production.buses.map(bus => {
      const key = "bus:" + bus.id;
      return strip({name: bus.name, key, kind: bus.kind === "aux" ? "aux" : "group", family: "f-structure", glyph: "mixer", production, detail, source, review, monitor, body: {
        top: `<label class="strip-route"><span>Out</span><select data-mix-strip="${escape(key)}" data-mix-field="output" ${editable ? "" : "disabled"} aria-label="${escape(bus.name)} output">${options([["master", "Master"], ...groups.filter(b => b.id !== bus.id).map(b => [b.id, b.name])], bus.output)}</select></label>
          ${insertChips(bus.inserts, key, editable)}`,
        fader: faderMarkup(bus.name, key, bus.gain_db ?? 0, {disabled: !editable, automated: isAutomated("bus", "gain_db", {bus: bus.id})}),
        bottom: editable && production.default_channel.output !== bus.id ? `<button type="button" class="chip" data-action="production" data-value="remove-bus:${escape(bus.id)}">Remove</button>` : ""}});
    }).join("");
    const m = production.master;
    const masterStrip = strip({name: "Master", key: "master", kind: "master", family: "f-structure", glyph: "master", production, detail, source, review, monitor, body: {
      top: `<label class="strip-route"><span>Head</span><select data-mix-strip="master" data-mix-field="headroom" ${editable ? "" : "disabled"} aria-label="Master headroom">${options([["none", "Trim"], ["legacy-peak", "Legacy peak"]], m.headroom)}</select></label>
        ${insertChips(m.inserts, "master", editable)}
        <button type="button" class="chip" data-action="production" data-value="inspect:master|delivery" aria-pressed="${inspecting === "master|delivery"}">Loudness · ${escape(LOUDNESS.find(([v]) => v === m.loudness.mode)?.[1] || m.loudness.mode)}</button>`,
      fader: m.headroom === "legacy-peak" ? `<div class="strip-fader"><small class="quiet">Peak to −6 dBFS (Legacy)</small></div>`
        : faderMarkup("Master", "master", m.trim_db ?? 0, {disabled: !editable, automated: isAutomated("master", "trim_db"), label: "trim"}),
      bottom: ""}});
    const addBus = editable ? `<form class="strip strip-add" data-production-form="add-bus"><h3>New bus</h3><label>Name <input name="name" maxlength="100" required></label>
      <label>Kind <select name="kind">${options([["group", "Group"], ["aux", "Aux return"]], "group")}</select></label><button>${icon("add")} Stage bus</button></form>` : "";
    return `<div id="production-mixer-root">` + header + `<section class="workspace-section production-mixer" aria-label="Mixer">
      <div class="mixer-status">${status}<span class="quiet">Measured levels of the rendered strips (channel and bus outputs before master trim). Mute and solo are temporary monitoring.</span></div>
      ${pendingBar}${auditionBar(detail, production)}
      <div class="mixer-strips" role="group" aria-label="Channel strips">${channelStrips}<span class="strip-divider" aria-hidden="true"></span>${busStrips}${masterStrip}${addBus}</div>
      ${inspectorPanel(detail, production, editable)}${intelligence.panel(detail, committed, editable, source && {render: {...source.render, state: source.state}})}</section></div>`;
  }

  // Passage audition of the saved (applied) Production: a job that reuses stored realizations and stages and stops
  // at the master stage, so the edit is heard exactly, before whole-program loudness and delivery.
  function auditionBar(detail, production) {
    const beats = detail.project.beats;
    const mine = audition && audition.project === detail.project.id ? audition : null;
    const fresh = mine && mine.revision === detail.revision;
    const state = !mine ? "" : mine.state === "running" && mine.queued ? `<span class="badge">Queued${mine.position ? ` · position ${mine.position}` : ""}</span> <small class="quiet">Starts when the render before it is done.</small>`
      : mine.state === "running" ? `<span class="badge">Rendering to the master stage…</span>`
      : mine.state === "failed" ? `<span class="badge error">Audition failed</span> <small>${escape(mine.error || "")}</small>`
      : `<span class="badge ${fresh ? "good" : "historical"}">${fresh ? "Exact master stage" : "Earlier revision"}</span>
         <small class="quiet">${mine.result.stage_reuse.reused} stages reused · ${mine.result.stage_reuse.computed} computed · ${mine.result.render_seconds.toFixed(1)} s · no loudness or delivery</small>
         <button type="button" data-action="production" data-value="audition-play">${icon("play")} Play passage</button>`;
    return `<form class="mixer-audition" data-production-form="audition">
      <span class="quiet">Audition the saved mix</span>
      <label>From beat <input type="number" name="start" min="0" max="${beats}" step="1" value="${mine?.start ?? 0}"></label>
      <label>to <input type="number" name="end" min="1" max="${beats}" step="1" value="${mine?.end ?? Math.min(beats, 16)}"></label>
      <button ${staged || mine?.state === "running" ? "disabled" : ""} title="${staged ? "Apply or discard the staged changes first" : "Renders up to the master stage, reusing stored stages"}">Audition passage</button>
      ${state}</form>`;
  }

  // The audition job's state, from the server's job events (#83) or, without them, from reading the job.
  function follow(job) {
    if (!audition || job.id !== audition.job) return false;
    if (job.state === "queued" || job.state === "running" || job.state === "unknown" && !job.error) {
      audition.position = job.state === "queued" ? job.position : null;
      audition.queued = job.state === "queued";
      return false;
    }
    Object.assign(audition, job.state === "passed" ? {state: "passed", result: job.audition, queued: false}
      : {state: "failed", queued: false, error: job.state === "cancelled" ? "Cancelled before it started." : job.error || job.state});
    return true;
  }
  jobEvents?.subscribe(jobs => {
    if (audition?.state !== "running") return;
    const job = jobs.find(item => item.id === audition.job);
    const wasQueued = audition.queued, position = audition.position;
    if (!job) return;
    if (follow(job)) {
      paint();
      if (audition.state === "passed") playAudition();
    } else if (wasQueued !== audition.queued || position !== audition.position) paint();
  });
  async function pollAudition() {
    while (audition?.state === "running" && !jobEvents?.live) {
      await new Promise(resolve => setTimeout(resolve, 900));
      if (jobEvents?.live) return;
      const job = await op("job", {job: audition.job}).catch(error => ({id: audition?.job, state: "failed", error: error.message}));
      if (follow(job)) {
        paint();
        if (audition.state === "passed") playAudition();
      } else if (audition?.queued) paint();
    }
  }
  function playAudition() {
    if (audition?.state !== "passed") return;
    listen(`Audition · beats ${audition.start}–${audition.end}`, {project: audition.project, audition: audition.job},
      {kind: "Audition", project: audition.project, revision: audition.number});
  }

  // Repaint only the mixer from the staged copy (no server round trip) and keep keyboard focus where it was.
  function paint() {
    const root = document.getElementById("production-mixer-root");
    if (!root || !lastDetail) return redraw("production");
    const active = document.activeElement, data = active?.dataset || {};
    const selector = data.mixField ? `[data-mix-strip="${CSS.escape(data.mixStrip)}"][data-mix-field="${data.mixField}"]${data.index != null ? `[data-index="${data.index}"]` : ""}`
      : data.lane ? `[data-lane="${CSS.escape(data.lane)}"][data-lane-field="${data.laneField}"]`
      : active?.matches?.("[data-action=production]") ? `[data-action=production][data-value="${CSS.escape(active.dataset.value)}"]` : null;
    root.outerHTML = mixer(lastDetail, lastReview, lastMonitor);
    if (selector) document.querySelector(`#production-mixer-root ${selector}`)?.focus();
  }

  // ---- Contextual inspector: one processor, the delivery settings, or a strip's automation lanes ---------------
  function inspectorPanel(detail, production, editable) {
    if (!inspecting) return "";
    const [key, what] = inspecting.split("|");
    let target;
    try { target = key === "master" ? production.master : key.startsWith("bus:") ? production.buses.find(b => b.id === key.slice(4)) : production.channels.find(c => c.track === key.slice(8)) || {inserts: [], sends: []}; }
    catch { target = null; }
    if (!target) { inspecting = null; return ""; }
    const name = key === "master" ? "Master" : key.startsWith("bus:") ? target.name : (trackList(detail.project).find(t => t.id === key.slice(8))?.name || key);
    const close = `<button type="button" data-action="production" data-value="inspect:">Close</button>`;
    if (what === "new") return `<section class="surface strip-inspector"><div class="section-heading"><h3>${escape(name)} · add insert</h3>${close}</div>
      <form class="tools" data-production-form="add-insert" data-owner="${escape(key)}"><label>Processor <select name="processor">
        ${options(Object.keys(registry || {}).filter(n => !n.startsWith("legacy.")).map(n => [n, PROCESSOR_LABEL[n] || n]), "peak")}</select></label><button>${icon("add")} Stage insert</button></form></section>`;
    if (what === "delivery") {
      const m = production.master;
      return `<section class="surface strip-inspector"><div class="section-heading"><h3>Master · loudness and delivery</h3>${close}</div>
        <form class="parameter-grid" data-production-form="master">
          <label>Loudness <select name="mode" ${editable ? "" : "disabled"}>${options(LOUDNESS, m.loudness.mode)}</select></label>
          <label>Target <span class="quiet">LUFS</span><input type="number" name="target_lufs" min="-30" max="-8" step="0.1" value="${m.loudness.target_lufs}"></label>
          <label>True-peak ceiling <span class="quiet">dBTP</span><input type="number" name="max_true_peak" min="-6" max="-0.1" step="0.1" value="${m.loudness.max_true_peak}"></label>
          <label>Ceiling exceeded <select name="peak_policy">${options([["limit-gain", "Reduce gain and report"], ["refuse", "Refuse the render"]], m.loudness.peak_policy)}</select></label>
          ${editable ? "<button>Stage</button>" : ""}</form>
        <p class="quiet">Gain-only modes never add dynamics processing; a target that gain alone cannot reach is reported in Review, not forced.</p></section>`;
    }
    if (what === "lanes") return lanesPanel(detail, production, key, name, editable, close);
    const index = Number(what), insert = target.inserts?.[index];
    if (!insert) { inspecting = null; return ""; }
    const spec = registry?.[insert.processor];
    return `<section class="surface strip-inspector"><div class="section-heading"><h3>${escape(name)} · ${escape(PROCESSOR_LABEL[insert.processor] || insert.processor)}${insert.bypass ? " (bypassed)" : ""}</h3>
      <span class="tools">${editable ? `${button(insert.bypass ? "Enable" : "Bypass", "production", `bypass:${key}:${index}`)}${button(icon("delete") + " Remove", "production", `remove-insert:${key}:${index}`)}` : ""}${close}</span></div>
      <form class="parameter-grid" data-production-form="insert" data-owner="${escape(key)}" data-index="${index}">
        ${parameterFields(insert.processor, insert.parameters, "")}${editable ? "<button>Stage</button>" : ""}</form>
      ${curve(insert)}<p class="quiet">${spec?.frozen ? "Frozen 0.9 processor · " : ""}Latency ${spec?.latency_samples ?? 0} samples · tail: ${escape(spec?.tail || "")}</p></section>`;
  }

  function laneTargets(production, key) {
    const params = automationSpec?.parameters || [];
    const find = (kind, parameter) => params.find(r => r.kind === kind && r.parameter === parameter);
    const rows = [];
    const add = (label, target, spec) => spec && rows.push({label, target, spec});
    const insertRows = inserts => inserts.forEach(insert => params.filter(r => r.kind === "insert" && r.processor === insert.processor)
      .forEach(r => add(`${PROCESSOR_LABEL[insert.processor] || insert.processor} ${r.parameter.replace("_hz", "").replace("_db", "")}`, {kind: "insert", insert: insert.id, parameter: r.parameter}, r)));
    if (key === "master") {
      if (production.master.headroom === "none") add("Master trim", {kind: "master", parameter: "trim_db"}, find("master", "trim_db"));
      insertRows(production.master.inserts);
    } else if (key.startsWith("bus:")) {
      const bus = production.buses.find(b => b.id === key.slice(4));
      add("Bus fader", {kind: "bus", bus: bus.id, parameter: "gain_db"}, find("bus", "gain_db"));
      insertRows(bus.inserts);
    } else {
      const track = key.slice(8), channel = production.channels.find(c => c.track === track);
      add("Fader", {kind: "channel", track, parameter: "gain_db"}, find("channel", "gain_db"));
      add("Balance", {kind: "channel", track, parameter: "pan"}, find("channel", "pan"));
      (channel?.sends || []).forEach(send => add(`Send to ${production.buses.find(b => b.id === send.target)?.name || send.target}`, {kind: "send", track, send: send.id, parameter: "level_db"}, find("send", "level_db")));
      insertRows(channel?.inserts || []);
    }
    return rows;
  }
  const sameTarget = (a, b) => ["kind", "track", "send", "bus", "insert", "parameter"].every(k => (a[k] ?? null) === (b[k] ?? null));

  function lanesPanel(detail, production, key, name, editable, close) {
    if (!automationSpec) return `<section class="surface strip-inspector"><p class="quiet">Loading automatable parameters…</p></section>`;
    const targets = laneTargets(production, key);
    const lanes = production.automation || [];
    const beats = detail.project.beats;
    const rows = targets.map((row, i) => {
      const lane = lanes.find(l => sameTarget(l.target, row.target));
      if (!lane) return "";
      return `<div class="lane-editor"><div class="section-heading"><strong>${escape(row.label)}</strong><span class="tools">
        <label>Interpolation <select data-lane="${escape(lane.id)}" data-lane-field="interpolation" ${editable ? "" : "disabled"}>${options([["linear", "Linear"], ["step", "Step"]], lane.interpolation || "linear")}</select></label>
        <label>Smoothing <input type="number" min="0" max="100" step="1" value="${lane.smoothing_ms || 0}" data-lane="${escape(lane.id)}" data-lane-field="smoothing_ms" ${editable ? "" : "disabled"}> ms</label>
        ${editable ? button(icon("delete") + " Remove lane", "production", `remove-lane:${lane.id}`) : ""}</span></div>
        ${curves.markup({key: `lane|${production.id}|${lane.id}`, label: row.label, unit: row.spec.unit === "balance" ? "" : row.spec.unit,
          valueLabel: row.spec.unit === "balance" ? "Balance" : "Value", low: row.spec.minimum, high: row.spec.maximum, log: row.spec.unit === "Hz",
          step: row.spec.unit === "balance" ? 0.05 : 0.5, span: beats, interpolation: lane.interpolation, points: lane.points, minimum: 1, disabled: !editable})}
        <small class="quiet">Resolution: ${escape(row.spec.resolution)}. The lane replaces the static value for the whole render.</small></div>`;
    }).join("");
    const free = targets.filter(row => !lanes.some(l => sameTarget(l.target, row.target)));
    const addForm = editable && free.length ? `<form class="tools" data-production-form="add-lane" data-owner="${escape(key)}"><label>Automate <select name="target">
      ${options(free.map((row, i) => [String(targets.indexOf(row)), row.label]), String(targets.indexOf(free[0])))}</select></label><button>${icon("add")} Stage lane</button></form>` : "";
    return `<section class="surface strip-inspector"><div class="section-heading"><h3>${escape(name)} · automation</h3>${close}</div>
      ${rows || `<p class="quiet">No automation on this strip.</p>`}${addForm}
      <p class="quiet">Lanes belong to this Production, not the score. Applying a curve also applies the other staged mixer changes, as one revision.</p></section>`;
  }

  // Curve Apply commits the lane points together with any staged strip edits.
  const curves = createCurveEditor({escape, notice, commit: async (curveKey, points) => {
    const detail = lastDetail, [, , laneId] = curveKey.split("|");
    stage(detail, "automation", production => { production.automation.find(l => l.id === laneId).points = points; });
    await applyStaged(detail);
    await redraw();
  }});

  // Live strip gestures: update the staged copy and the readouts without a redraw; redraw on commit of the gesture.
  function liveInput(event) {
    const input = event.target;
    if (!input.dataset?.mixField || !lastDetail || input.closest(".curve-editor")) return;
    const key = input.dataset.mixStrip, field = input.dataset.mixField;
    if (field === "fader" || field === "gain") {
      const db = field === "fader" ? toDb(Number(input.value)) : Number(input.value);
      if (!Number.isFinite(db) || db < FADER.low || db > FADER.high) return;
      const strip = input.closest(".strip");
      if (field === "fader") { const number = strip.querySelector('[data-mix-field="gain"]'); if (number) number.value = db; input.setAttribute("aria-valuetext", `${db} dB`); }
      else { const fader = strip.querySelector('[data-mix-field="fader"]'); if (fader) fader.value = toPosition(db); }
      stage(lastDetail, partOf(key), production => {
        const target = owner(production, key);
        if (key === "master") target.trim_db = db; else target.gain_db = db;
      });
    } else if (field === "pan") {
      const value = Number(input.value);
      input.nextElementSibling && (input.nextElementSibling.value = value.toFixed(2));
      input.setAttribute("aria-valuetext", value.toFixed(2));
      stage(lastDetail, "channels", production => { owner(production, key).pan = value; });
    }
  }
  function changeInput(event) {
    const input = event.target;
    if (!lastDetail) return;
    if (input.dataset?.lane) {
      const value = input.dataset.laneField === "smoothing_ms" ? Number(input.value) : input.value;
      if (input.dataset.laneField === "smoothing_ms" && !(value >= 0 && value <= 100)) { notice("Smoothing is 0 to 100 ms; the value was not changed.", true); return; }
      stage(lastDetail, "automation", production => { production.automation.find(l => l.id === input.dataset.lane)[input.dataset.laneField] = value; });
      paint();
      return;
    }
    if (!input.dataset?.mixField || input.closest(".curve-editor")) return;
    const key = input.dataset.mixStrip, field = input.dataset.mixField;
    if (field === "gain" && !(Number(input.value) >= FADER.low && Number(input.value) <= FADER.high)) {
      notice(`Gain is ${FADER.low} to ${FADER.high} dB; the value was not changed.`, true); paint(); return;
    }
    if (field === "output") stage(lastDetail, partOf(key), production => { owner(production, key).output = input.value; });
    if (field === "headroom") stage(lastDetail, "master", production => { production.master.headroom = input.value; });
    if (field === "send") {
      const level = Number(input.value);
      if (!(level >= -80 && level <= 12)) { notice("Send level is −80 to +12 dB; the value was not changed.", true); paint(); return; }
      stage(lastDetail, "channels", production => { owner(production, key).sends[Number(input.dataset.index)].level_db = level; });
    }
    paint();
  }
  document.addEventListener("input", liveInput);
  document.addEventListener("change", changeInput);

  async function submit(form, detail, submitter) {
    const values = Object.fromEntries(new FormData(form));
    const kind = form.dataset.productionForm;
    const active = selected(detail.project);
    if (active && await intelligence.submit(kind, form, detail, active, submitter)) return redraw("production");
    const p = detail.project;
    const immediate = ["create", "duplicate", "rename"].includes(kind);
    try {
      if (kind === "audition") {
        const start = Number(values.start), end = Number(values.end);
        if (!(start >= 0 && end > start)) throw new Error("Choose a passage with an end after its start.");
        const job = await op("production_audition", {project_id: p.id, start, end});
        audition = {job: job.id, project: p.id, revision: detail.revision, number: p.revision, start, end, state: "running", error: job.error};
        follow(job);
        paint();
        if (audition.state === "passed") playAudition();
        else if (!jobEvents?.live) pollAudition();
        return;
      }
      if (kind === "create") {
        const created = await transact(detail, "production_create", {name: values.name.trim(), derive: values.derive});
        await op("production_select", {project_id: p.id, revision: created.revision, production_id: created.changed.id});
      } else if (kind === "duplicate" || kind === "rename") {
        const active = selected(p);
        if (kind === "duplicate") {
          const copy = await transact(detail, "production_duplicate", {production_id: active.id, name: values.name.trim() || null});
          await op("production_select", {project_id: p.id, revision: copy.revision, production_id: copy.changed.id});
        } else await transact(detail, "production_edit", {production_id: active.id, changes: {name: values.name.trim()}});
      } else if (kind === "master") {
        stage(detail, "master", production => Object.assign(production.master.loudness, {mode: values.mode, target_lufs: Number(values.target_lufs),
          max_true_peak: Number(values.max_true_peak), peak_policy: values.peak_policy}));
      } else if (kind === "add-bus") {
        stage(detail, "structure", production => {
          const id = unique(slug(values.name), new Set(production.buses.map(b => b.id)));
          production.buses.push({id, name: values.name.trim(), kind: values.kind, output: "master", gain_db: 0,
            inserts: values.kind === "aux" ? [{id: id + "-reverb", processor: "reverb_wet", parameters: {}, bypass: false}] : []});
        });
      } else if (kind === "add-insert") {
        await ensureRegistry();
        const key = form.dataset.owner;
        stage(detail, partOf(key), production => {
          const target = owner(production, key);
          target.inserts.push({id: unique(values.processor, new Set(allInserts(production))), processor: values.processor, parameters: {}, bypass: false});
          inspecting = `${key}|${target.inserts.length - 1}`;
        });
      } else if (kind === "insert") {
        const key = form.dataset.owner;
        stage(detail, partOf(key), production => {
          owner(production, key).inserts[Number(form.dataset.index)].parameters = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)]));
        });
      } else if (kind === "add-lane") {
        const key = form.dataset.owner, production = working(detail);
        const row = laneTargets(production, key)[Number(values.target)];
        const start = currentValue(production, row.target, row.spec);
        stage(detail, "automation", item => {
          item.automation = item.automation || [];
          item.automation.push({id: unique("lane-" + slug(row.label), new Set(item.automation.map(l => l.id))), target: row.target,
            points: [{beat: 0, value: start}], interpolation: "linear", smoothing_ms: 0});
        });
      }
    } catch (error) { notice(error.message, true); }
    if (immediate) await redraw(); else paint();
  }

  function allInserts(production) {
    return [...production.master.inserts, ...production.buses.flatMap(b => b.inserts), ...production.channels.flatMap(c => c.inserts)].map(i => i.id);
  }
  function currentValue(production, target, spec) {
    let value;
    if (target.kind === "channel") value = production.channels.find(c => c.track === target.track)?.[target.parameter];
    else if (target.kind === "send") value = production.channels.find(c => c.track === target.track)?.sends.find(s => s.id === target.send)?.level_db;
    else if (target.kind === "bus") value = production.buses.find(b => b.id === target.bus)?.gain_db;
    else if (target.kind === "master") value = production.master.trim_db;
    else {
      const insert = [...production.master.inserts, ...production.buses.flatMap(b => b.inserts), ...production.channels.flatMap(c => c.inserts)].find(i => i.id === target.insert);
      value = insert?.parameters?.[target.parameter] ?? registry?.[insert?.processor]?.parameters?.[target.parameter]?.default;
    }
    value = Number.isFinite(value) ? value : (spec.minimum <= 0 && spec.maximum >= 0 ? 0 : spec.minimum);
    return Math.min(spec.maximum, Math.max(spec.minimum, value));
  }

  async function command(value, detail) {
    const p = detail.project;
    const active = selected(p);
    const [name, ...rest] = value.split(":");
    if (active && await intelligence.command(name, rest.join(":"), detail, active)) return redraw("production");
    try {
      if (name === "remove" && active) {
        await transact(detail, "production_remove", {production_id: active.id});
        staged = null; inspecting = null;
        notice(`Removed ${active.name}. Legacy renders until another Production is selected; undo restores it.`);
      } else if (name === "inspect") {
        const target = rest.join(":");
        inspecting = !target || inspecting === target ? null : target;
        if (inspecting && !inspecting.endsWith("|lanes") && !inspecting.endsWith("|delivery")) await ensureRegistry();
        paint();
        return;
      } else if (name === "apply") {
        await applyStaged(detail);
      } else if (name === "audition-play") {
        playAudition();
        return;
      } else if (name === "discard") {
        staged = null;
        paint();
        return;
      } else if (active) {
        if (name === "bypass" || name === "remove-insert") {
          const index = Number(rest.pop()), key = rest.join(":");
          stage(detail, partOf(key), production => {
            const target = owner(production, key);
            if (name === "bypass") target.inserts[index].bypass = !target.inserts[index].bypass;
            else { target.inserts.splice(index, 1); inspecting = null; }
          });
          if (name === "remove-insert") staged?.parts.add("automation");
        } else if (name === "add-send") {
          const track = rest.join(":");
          stage(detail, "channels", production => {
            const channel = ensureChannel(production, track), aux = production.buses.find(b => b.kind === "aux");
            channel.sends = [...(channel.sends || []), {id: unique("send-" + aux.id, new Set(channel.sends.map(s => s.id))), target: aux.id, level_db: -12, tap: "post-fader"}];
          });
        } else if (name === "remove-send") {
          const [track, index] = rest;
          stage(detail, "structure", production => { ensureChannel(production, track).sends.splice(Number(index), 1); });
        } else if (name === "remove-lane") {
          const id = rest.join(":");
          stage(detail, "automation", production => { production.automation = production.automation.filter(l => l.id !== id); });
        } else if (name === "remove-bus") {
          const id = rest.join(":");
          stage(detail, "structure", production => {
            production.buses = production.buses.filter(b => b.id !== id);
            for (const bus of production.buses) if (bus.output === id) bus.output = "master";
            for (const channel of production.channels) {
              if (channel.output === id) channel.output = production.default_channel.output;
              channel.sends = (channel.sends || []).filter(s => s.target !== id);
            }
          });
        }
        paint();
        return;
      }
    } catch (error) { notice(error.message, true); }
    await redraw();
  }

  async function select(element, detail) {
    try { await transact(detail, "production_select", {production_id: element.value}); }
    catch (error) { notice(error.message, true); }
    await redraw();
  }

  return {toolbar, mixer, submit, command, select, ensureRegistry, pending: () => Boolean(staged)};
}

// ---- A/B: two renders on one clock, temporary and clip-safe loudness matching -----------------------------
// Both sources start at the same context time; switching only ramps two gains. Matching attenuates the louder
// render to the quieter one's measured integrated loudness (never boosts), so it cannot clip. Nothing is saved.
export function createABGraph(context, a, b, destination = context.destination) {
  const gains = [context.createGain(), context.createGain()], master = context.createGain();
  master.gain.value = .5;
  gains.forEach(g => g.connect(master));
  master.connect(destination);
  const loud = [a.lufs, b.lufs];
  const matched = loud.every(Number.isFinite);
  const trim = matched ? loud.map(l => Math.min(1, 10 ** ((Math.min(...loud) - l) / 20))) : [1, 1];
  let sources = [], active = 0, match = matched;
  function level(i) { return (i === active ? 1 : 0) * (match ? trim[i] : 1); }
  function apply() { gains.forEach((g, i) => g.gain.setTargetAtTime(level(i), context.currentTime, .008)); }
  function start(offset = 0) {
    stop();
    const when = context.currentTime + .05;
    sources = [a.buffer, b.buffer].map((buffer, i) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gains[i]);
      source.start(when, offset);
      return source;
    });
    apply();
  }
  function stop() { for (const s of sources) { s.stop(); s.disconnect(); } sources = []; }
  return {start, stop, matched, trim,
    choose(i) { active = i; apply(); },
    setMatching(value) { match = value && matched; apply(); },
    close() { stop(); gains.forEach(g => g.disconnect()); master.disconnect(); }};
}
