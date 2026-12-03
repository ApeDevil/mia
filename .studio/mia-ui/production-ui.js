// SPDX-License-Identifier: GPL-3.0-or-later
import {button, icon, options} from "/ui.js";

// Productions: how the performed music becomes delivered audio. Every change is one exact-revision Core
// transaction (production_edit replaces one part of the Production); temporary monitoring lives elsewhere.
const PROCESSOR_LABEL = {gain: "Gain", highpass: "High-pass", lowpass: "Low-pass", peak: "Peak EQ", low_shelf: "Low shelf",
  high_shelf: "High shelf", compressor: "Compressor", limiter: "Limiter", reverb: "Reverb (insert)", reverb_wet: "Reverb (wet return)",
  delay: "Delay", "legacy.track_effects": "Legacy Track effects", "legacy.compressor": "Legacy master compressor"};
const LOUDNESS = [["none", "None (unchanged)"], ["gain", "Static gain to target"], ["legacy-loudnorm", "Legacy loudnorm"]];

export function createProductionUI({escape, op, redraw, notice}) {
  let registry = null, busy = false;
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

  function insertRows(inserts, owner) {
    return inserts.map((insert, index) => `<div class="insert ${insert.bypass ? "bypassed" : ""}">
      <div class="section-heading"><strong>${escape(PROCESSOR_LABEL[insert.processor] || insert.processor)}</strong>
        <span class="tools">${button(insert.bypass ? "Enable" : "Bypass", "production", `bypass:${owner}:${index}`)}
        ${button(icon("delete"), "production", `remove-insert:${owner}:${index}`)}</span></div>
      <details><summary>Parameters${registry?.[insert.processor]?.frozen ? " · frozen 0.9 processor" : ""}</summary>
        <form class="parameter-grid" data-production-form="insert" data-owner="${escape(owner)}" data-index="${index}">
          ${parameterFields(insert.processor, insert.parameters, "")}<button>Apply</button></form>
        ${curve(insert)}<p class="quiet">Latency ${registry?.[insert.processor]?.latency_samples ?? 0} samples · tail: ${escape(registry?.[insert.processor]?.tail || "")}</p></details></div>`).join("")
      + `<form class="tools" data-production-form="add-insert" data-owner="${escape(owner)}"><label>Add insert <select name="processor">
        ${options(Object.keys(registry || {}).filter(name => !name.startsWith("legacy.")).map(name => [name, PROCESSOR_LABEL[name] || name]), "peak")}</select></label><button>${icon("add")} Add</button></form>`;
  }

  // ---- Mixer ------------------------------------------------------------------------------------------------
  function mixer(detail) {
    const p = detail.project;
    const production = selected(p);
    if (p.schema_version !== 2) return "";
    if (!registry) { ensureRegistry().then(() => redraw("production")).catch(error => notice(error.message, true)); }
    const header = `<section class="surface production-header f-structure"><div class="section-heading"><div>${icon("structure")}
      <h2>${production ? escape(production.name) : "Legacy production"}</h2></div><div class="tools">${toolbar(detail)}</div></div>
      <p class="quiet">${production ? `Named Production${production.derived_from === "legacy" ? ", derived from Legacy" : ""}. Saved settings; render again to hear changes.`
        : "Legacy renders from each Track's mix settings, ensemble overrides and the project mastering, exactly as in 0.9. Create a Production to mix with groups, aux returns and explicit master processing."}</p></section>`;
    if (!production) return header;
    const groups = production.buses.filter(b => b.kind !== "aux"), auxes = production.buses.filter(b => b.kind === "aux");
    const channelOf = id => production.channels.find(c => c.track === id);
    const strips = trackList(p).map(track => {
      const entry = channelOf(track.id);
      const c = entry || {track: track.id, output: production.default_channel.output, gain_db: 0, pan: 0, inserts: [], sends: [], automation: []};
      return `<article class="channel ${kindOf(track) === "vocal" ? "f-voice" : kindOf(track) === "audio" ? "f-audio" : "f-composition"}">
        <div class="section-heading">${icon({vocal: "sung", instrumental: "instrument", audio: "audio"}[kindOf(track)])}<span class="badge">${entry ? "Channel" : "Default channel"}</span></div>
        <h3>${escape(track.name)}</h3>
        <form class="parameter-grid" data-production-form="channel" data-track="${escape(track.id)}">
          <label>Output <select name="output">${options(groups.map(b => [b.id, b.name]), c.output)}</select></label>
          <label>Fader <span class="quiet">dB</span><input type="number" name="gain_db" min="-80" max="24" step="0.1" value="${c.gain_db ?? 0}"></label>
          <label>Balance <span class="quiet">L −1 … +1 R</span><input type="number" name="pan" min="-1" max="1" step="0.01" value="${c.pan ?? 0}"></label>
          <button>Apply</button></form>
        <details><summary>Inserts (${c.inserts.length})</summary>${entry ? insertRows(c.inserts, "channel:" + track.id) : `<p class="quiet">Apply the channel once to add inserts.</p>`}</details>
        <details><summary>Sends (${(c.sends || []).length})</summary>
          ${(c.sends || []).map((s, i) => `<p>${escape(production.buses.find(b => b.id === s.target)?.name || s.target)} · ${s.level_db} dB · ${s.tap}
            ${button(icon("delete"), "production", `remove-send:${track.id}:${i}`)}</p>`).join("")}
          ${entry && auxes.length ? `<form class="tools" data-production-form="add-send" data-track="${escape(track.id)}">
            <select name="target" aria-label="Aux return">${options(auxes.map(b => [b.id, b.name]), auxes[0].id)}</select>
            <input type="number" name="level_db" min="-80" max="12" step="0.5" value="-12" aria-label="Send level dB">
            <select name="tap" aria-label="Tap">${options([["post-fader", "Post-fader"], ["pre-fader", "Pre-fader"]], "post-fader")}</select><button>Add send</button></form>`
            : `<p class="quiet">${auxes.length ? "Apply the channel once to add sends." : "Add an aux return to send to it."}</p>`}</details></article>`;
    }).join("");
    const busStrips = production.buses.map(bus => `<article class="channel f-structure">
      <div class="section-heading">${icon("mixer")}<span class="badge">${bus.kind === "aux" ? "Aux return" : "Group"}</span></div>
      <h3>${escape(bus.name)}</h3>
      <form class="parameter-grid" data-production-form="bus" data-bus="${escape(bus.id)}">
        <label>Output <select name="output">${options([["master", "Master"], ...groups.filter(b => b.id !== bus.id).map(b => [b.id, b.name])], bus.output)}</select></label>
        <label>Gain <span class="quiet">dB</span><input type="number" name="gain_db" min="-80" max="24" step="0.1" value="${bus.gain_db ?? 0}"></label><button>Apply</button></form>
      <details><summary>Inserts (${bus.inserts.length})</summary>${insertRows(bus.inserts, "bus:" + bus.id)}</details>
      ${production.default_channel.output === bus.id ? "" : button(icon("delete") + " Remove bus", "production", `remove-bus:${bus.id}`)}</article>`).join("");
    const m = production.master;
    const master = `<article class="channel f-structure master-strip"><div class="section-heading">${icon("master")}<span class="badge">Master</span></div><h3>Master</h3>
      <form class="parameter-grid" data-production-form="master">
        <label>Headroom <select name="headroom">${options([["none", "Explicit trim"], ["legacy-peak", "Legacy peak to −6 dBFS"]], m.headroom)}</select></label>
        <label>Trim <span class="quiet">dB</span><input type="number" name="trim_db" min="-60" max="24" step="0.1" value="${m.trim_db ?? 0}"></label>
        <label>Loudness <select name="mode">${options(LOUDNESS, m.loudness.mode)}</select></label>
        <label>Target <span class="quiet">LUFS</span><input type="number" name="target_lufs" min="-30" max="-8" step="0.1" value="${m.loudness.target_lufs}"></label>
        <label>True-peak ceiling <span class="quiet">dBTP</span><input type="number" name="max_true_peak" min="-6" max="-0.1" step="0.1" value="${m.loudness.max_true_peak}"></label>
        <label>Ceiling exceeded <select name="peak_policy">${options([["limit-gain", "Reduce gain and report"], ["refuse", "Refuse the render"]], m.loudness.peak_policy)}</select></label>
        <button>Apply</button></form>
      <details><summary>Inserts (${m.inserts.length})</summary>${insertRows(m.inserts, "master")}</details></article>`;
    return header + `<section class="workspace-section production-mixer"><h2>Channels</h2><div class="channels">${strips}</div>
      <h2>Buses and master</h2><div class="channels">${busStrips}${master}</div>
      ${detail.protected ? "" : `<form class="tools" data-production-form="add-bus"><label>New bus <input name="name" maxlength="100" required placeholder="Name"></label>
        <label>Kind <select name="kind">${options([["group", "Group"], ["aux", "Aux return (wet reverb)"]], "group")}</select></label><button>${icon("add")} Add bus</button></form>`}</section>`;
  }

  // ---- Edits: one complete part of the Production per transaction --------------------------------------------
  const clone = value => JSON.parse(JSON.stringify(value));
  const slug = name => (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "bus").slice(0, 60);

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
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    return kind === "bus" ? production.buses.find(b => b.id === id) : ensureChannel(production, id);
  }

  async function save(detail, production, parts) {
    const changes = Object.fromEntries(parts.map(part => [part, production[part]]));
    await transact(detail, "production_edit", {production_id: production.id, changes});
  }

  async function submit(form, detail) {
    const values = Object.fromEntries(new FormData(form));
    const kind = form.dataset.productionForm;
    const p = detail.project;
    try {
      if (kind === "create") {
        const created = await transact(detail, "production_create", {name: values.name.trim(), derive: values.derive});
        await op("production_select", {project_id: p.id, revision: created.revision, production_id: created.changed.id});
      } else if (kind === "duplicate" || kind === "rename") {
        const active = selected(p);
        if (kind === "duplicate") {
          const copy = await transact(detail, "production_duplicate", {production_id: active.id, name: values.name.trim() || null});
          await op("production_select", {project_id: p.id, revision: copy.revision, production_id: copy.changed.id});
        } else await transact(detail, "production_edit", {production_id: active.id, changes: {name: values.name.trim()}});
      } else {
        const production = clone(selected(p));
        if (kind === "channel") {
          Object.assign(ensureChannel(production, form.dataset.track), {output: values.output, gain_db: Number(values.gain_db), pan: Number(values.pan)});
          await save(detail, production, ["channels"]);
        } else if (kind === "bus") {
          Object.assign(production.buses.find(b => b.id === form.dataset.bus), {output: values.output, gain_db: Number(values.gain_db)});
          await save(detail, production, ["buses"]);
        } else if (kind === "master") {
          Object.assign(production.master, {headroom: values.headroom, trim_db: Number(values.trim_db)});
          Object.assign(production.master.loudness, {mode: values.mode, target_lufs: Number(values.target_lufs),
            max_true_peak: Number(values.max_true_peak), peak_policy: values.peak_policy});
          await save(detail, production, ["master"]);
        } else if (kind === "add-bus") {
          let id = slug(values.name), n = 2;
          while (production.buses.some(b => b.id === id)) id = slug(values.name) + "-" + n++;
          production.buses.push({id, name: values.name.trim(), kind: values.kind, output: "master", gain_db: 0,
            inserts: values.kind === "aux" ? [{id: id + "-reverb", processor: "reverb_wet", parameters: {}, bypass: false}] : []});
          await save(detail, production, ["buses"]);
        } else if (kind === "add-send") {
          const channel = ensureChannel(production, form.dataset.track);
          channel.sends = [...(channel.sends || []), {id: "send-" + Date.now().toString(36), target: values.target, level_db: Number(values.level_db), tap: values.tap}];
          await save(detail, production, ["channels"]);
        } else if (kind === "add-insert" || kind === "insert") {
          const target = owner(production, form.dataset.owner);
          if (kind === "add-insert") {
            await ensureRegistry();
            target.inserts.push({id: values.processor + "-" + Date.now().toString(36), processor: values.processor, parameters: {}, bypass: false});
          } else {
            const insert = target.inserts[Number(form.dataset.index)];
            insert.parameters = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)]));
          }
          const key = form.dataset.owner;
          await save(detail, production, [key === "master" ? "master" : key.startsWith("bus:") ? "buses" : "channels"]);
        }
      }
    } catch (error) { notice(error.message, true); }
    await redraw();
  }

  async function command(value, detail) {
    const p = detail.project;
    const active = selected(p);
    const [name, ...rest] = value.split(":");
    try {
      if (name === "remove" && active) {
        await transact(detail, "production_remove", {production_id: active.id});
        notice(`Removed ${active.name}. Legacy renders until another Production is selected; undo restores it.`);
      } else if (active) {
        const production = clone(active);
        if (name === "bypass" || name === "remove-insert") {
          const index = Number(rest.pop()), key = rest.join(":"), target = owner(production, key);
          if (name === "bypass") target.inserts[index].bypass = !target.inserts[index].bypass; else target.inserts.splice(index, 1);
          await save(detail, production, [key === "master" ? "master" : key.startsWith("bus:") ? "buses" : "channels"]);
        } else if (name === "remove-send") {
          const [track, index] = rest;
          ensureChannel(production, track).sends.splice(Number(index), 1);
          await save(detail, production, ["channels"]);
        } else if (name === "remove-bus") {
          const id = rest.join(":");
          production.buses = production.buses.filter(b => b.id !== id);
          for (const bus of production.buses) if (bus.output === id) bus.output = "master";
          for (const channel of production.channels) {
            if (channel.output === id) channel.output = production.default_channel.output;
            channel.sends = (channel.sends || []).filter(s => s.target !== id);
          }
          await save(detail, production, ["channels", "buses"]);
        }
      }
    } catch (error) { notice(error.message, true); }
    await redraw();
  }

  async function select(element, detail) {
    try { await transact(detail, "production_select", {production_id: element.value}); }
    catch (error) { notice(error.message, true); }
    await redraw();
  }

  return {toolbar, mixer, submit, command, select, ensureRegistry};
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
