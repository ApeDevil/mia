// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference} from '/ui.js';
import {songReach, timeMap} from '/musical-time.js';
import {pageContext} from '/page-audio.js';
import {BEAT_LIMITS, cycleOf, phaseAt, scheduleWindow} from '/beat-maker-model.js';
import {DYNAMICS, FALLBACK_SCALES} from '/keyboard-model.js';
import {createAudition, referenceSound} from '/keyboard-audition.js';
import {createSoundLibrary} from '/live-instrument.js';
import {createToolInput} from '/tool-input.js';
import {BASS_GRIDS, BASS_HIGH, BASS_LIMITS, BASS_LOW, BASS_REGISTERS, bassKeys, bassPlan, bassSettings, freshLoop, loopTiming, noteSpan, placeNote, removeNote, resizeLoop}
  from '/bass-loop-model.js';

const LOOP_GAIN = 0.2;
const RELEASE = 0.12;
const fixed = value => Number(value.toFixed(3));
const playable = row => row.live?.mode === 'sampled' || row.live?.mode === 'graph';
const rowKey = row => `${row.source}:${row.id}`;
let targetModule = null;
const loadTargets = () => (targetModule ??= import('/melody-plan.js'));

export function createBassLoop({op, transport, anchor = () => 0, refresh = async () => {}, onDraft = () => {}, live = null}) {
  let detail = null, host = null, inputHost = null, loop = freshLoop(), message = '', alert = false, selected = null;
  let history = [], redone = [], recording = false, withSong = false, layered = null, shift = 0, frame = 0;
  let listing = null, listingProject = null, soundKey = 'reference', preparing = null, target = '', repeats = 1, busy = false, added = null;
  let origin = null, horizon = 0, interval = null, position = 0, output = null, loopVoices = [];
  const skipped = new Set(), held = new Map();
  const audition = createAudition({gain: 0.5});
  const library = createSoundLibrary({op});
  let sound = referenceSound, melodyTargets = null;

  const map = () => timeMap(detail.project);
  const start = () => anchor();
  const cycle = () => cycleOf(map(), start(), loop.bars);
  const timing = () => loopTiming(loop, map(), start());
  const writable = () => Boolean(detail && !detail.protected && detail.project.schema_version === 2);
  const settings = () => bassSettings(preference('keyboard-settings', {}) || {}, shift);
  const where = beat => `bar ${map().label(beat)}`;
  const skipKey = (pass, id) => `${pass}.${id}`;
  const skips = event => skipped.has(skipKey(event.pass, event.id));
  function say(text, isAlert = false) { message = text; alert = isAlert; paintMessage(); }

  const input = createToolInput({tool: 'bass', keys: inputKeys, press, lift, controls: inputControls, onControl: inputControl, status: inputStatus});

  function inputKeys(layout) {
    const {keys} = bassKeys(layout, settings(), FALLBACK_SCALES), shown = new Map();
    for (const [id, action] of keys) shown.set(id, {...action, label: action.name, detail: action.altered ? '♭' : String(action.degree),
      name: `${action.name}${action.altered ? ' (lowered)' : `, degree ${action.degree}`}`, tone: action.altered ? 'tag-grey' : 'tag-blue'});
    return shown;
  }
  function inputControls() {
    const running = playing(), s = settings();
    return `<button type="button" data-input="loop" aria-pressed="${running}">${icon(running ? 'stop' : 'play')}<span class="label-text">${running ? 'Stop loop' : 'Play loop'}</span></button>
      <button type="button" class="tool-input-record" data-input="record" aria-pressed="${recording}">${icon('record')}<span class="label-text">Record</span></button>
      <span class="tool-input-octave" role="group" aria-label="Octave">
        <button type="button" class="icon-only" data-input="octave-down" aria-label="Octave down" title="Octave down" ${s.left <= BASS_LOW ? 'disabled' : ''}>${icon('minus')}</button>
        <output data-input-octave>C${s.left}–C${s.right + 1}</output>
        <button type="button" class="icon-only" data-input="octave-up" aria-label="Octave up" title="Octave up" ${s.right >= BASS_HIGH ? 'disabled' : ''}>${icon('add')}</button></span>`;
  }
  function inputStatus() {
    if (!recording) return '';
    return playing() ? 'Recording into the loop.' : 'Record is armed: play the loop.';
  }
  function inputControl(name) {
    if (name === 'loop') { if (playing()) stop(); else play(); }
    if (name === 'record') { recording = !recording; if (!recording) skipped.clear(); }
    if (name === 'octave-down' || name === 'octave-up') {
      releaseHeld();
      const next = shift + (name === 'octave-up' ? 1 : -1), s = bassSettings({}, next);
      if (s.left === BASS_REGISTERS.left + next && s.right === BASS_REGISTERS.right + next) shift = next;
    }
    input.repaint();
  }

  function heardDelay(ctx) {
    const stamp = ctx.getOutputTimestamp?.();
    if (stamp?.performanceTime > 0) return stamp.contextTime - stamp.performanceTime / 1000 - ctx.currentTime;
    return -((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) - performance.now() / 1000;
  }
  function heardPhase(at) {
    const ctx = pageContext(), offset = heardDelay(ctx) + at / 1000;
    if (layered) return phaseAt(timing(), map().seconds(start()), live.time() + offset, map());
    if (origin === null) return null;
    return phaseAt(timing(), origin, ctx.currentTime + offset, map());
  }
  function press(action, at, source) {
    if (!detail) return;
    const velocity = DYNAMICS[settings().dynamics]?.[1] ?? 80;
    const note = {id: `${source}:${at}`, key: action.key, velocity};
    audition.on(note, at);
    held.set(source, {note, phase: recording ? heardPhase(at) : null});
  }
  function lift(action, at, source) {
    const entry = held.get(source);
    if (!entry) return;
    held.delete(source);
    audition.off(entry.note);
    if (!entry.phase) return;
    const end = heardPhase(at);
    if (!end) return;
    const beats = cycle().beats, from = entry.phase.fraction * beats;
    const length = Math.max(BASS_LIMITS.minimum, (end.pass - entry.phase.pass) * beats + end.fraction * beats - from);
    const placed = placeNote(loop, {key: entry.note.key, velocity: entry.note.velocity, start: from, length}, beats);
    if (placed.refused) { say(placed.refused, true); return; }
    const wraps = placed.note.onset < from - beats / 2;
    skipped.add(skipKey(entry.phase.pass + (wraps ? 1 : 0), placed.note.id));
    for (const key of skipped) if (Number(key.split('.')[0]) < end.pass - 1) skipped.delete(key);
    commit(placed.loop, `Recorded ${entry.note.key}`);
  }
  function releaseHeld() { for (const entry of held.values()) audition.off(entry.note); held.clear(); }

  function commit(next, text) {
    history = [...history.slice(1 - BASS_LIMITS.history), {loop, text}];
    redone = [];
    loop = next;
    changed(text);
  }
  function changed(text = '') {
    if (text) message = text;
    edited();
    paint();
  }
  function undo() {
    const entry = history.pop();
    if (!entry) return;
    redone.push({loop, text: entry.text});
    loop = entry.loop;
    changed(`Undone: ${entry.text}`);
  }
  function redo() {
    const entry = redone.pop();
    if (!entry) return;
    history.push({loop, text: entry.text});
    loop = entry.loop;
    changed(`Redone: ${entry.text}`);
  }

  function loopVoice(ctx, destination, event, when) {
    const voice = sound.voice(ctx, destination, {id: event.id, key: event.key, velocity: event.velocity}, when);
    if (!voice) return null;
    const ends = voice.release(when + event.gateSeconds) + RELEASE;
    let done = false;
    voice.onEnded = () => { done = true; voice.disconnect?.(); };
    return {when, ends, get done() { return done; }, stop(at) { voice.cut(Math.max(at, when), 0.01); }};
  }
  function ensureOutput(ctx) {
    if (output) return output;
    output = ctx.createGain();
    output.gain.value = LOOP_GAIN;
    output.connect(ctx.destination);
    return output;
  }
  function tick() {
    if (origin === null) return;
    const ctx = pageContext(), now = ctx.currentTime, until = now + BEAT_LIMITS.lookahead;
    for (const event of scheduleWindow(timing(), origin, Math.max(horizon, now), until)) {
      if (skips(event)) continue;
      const voice = loopVoice(ctx, ensureOutput(ctx), event, event.at);
      if (voice) loopVoices.push(voice);
    }
    horizon = until;
    loopVoices = loopVoices.filter(voice => !voice.done && voice.ends > now - 0.05);
  }
  function edited() {
    if (layered) { live.relayer(); return; }
    if (origin === null) return;
    const now = pageContext().currentTime;
    for (const voice of loopVoices) if (voice.when > now) voice.stop(voice.when);
    loopVoices = loopVoices.filter(voice => voice.when <= now);
    horizon = now;
    tick();
  }
  const playing = () => Boolean(layered) || origin !== null;
  const deck = {
    get duration() { return detail ? cycle().seconds : 0; },
    stems: [],
    play: () => playAlone(),
    pause: () => pauseAlone(),
    seek: seconds => { const was = origin !== null; if (was) pauseAlone(); position = Math.max(0, Number(seconds) || 0) % (cycle().seconds || 1); if (was) playAlone(); },
    time: () => origin === null ? position : phaseAt(timing(), origin, pageContext().currentTime).seconds,
    playing: () => origin !== null,
    volume: value => { if (output) output.gain.value = LOOP_GAIN * Number(value); },
    meters: () => ({master: 0, tracks: []}),
    scrubVoices: () => ({context: pageContext(), duration: detail ? cycle().seconds : 0, voices: []}),
    close: () => pauseAlone({rewind: true}),
    probe: () => ({bassLoop: true}),
  };
  function playAlone() {
    if (origin !== null || !detail) return;
    const ctx = pageContext();
    if (ctx.state === 'suspended') void ctx.resume();
    origin = ctx.currentTime + 0.05 - (position % (cycle().seconds || 1));
    horizon = ctx.currentTime;
    tick();
    interval = setInterval(tick, BEAT_LIMITS.interval * 1000);
    startFrames();
    paintState();
  }
  function pauseAlone({rewind = false} = {}) {
    if (origin === null) { if (rewind) position = 0; return; }
    const ctx = pageContext();
    position = rewind ? 0 : phaseAt(timing(), origin, ctx.currentTime).seconds;
    clearInterval(interval);
    interval = null;
    origin = null;
    for (const voice of loopVoices) voice.stop(ctx.currentTime);
    loopVoices = [];
    skipped.clear();
    stopFrames();
    paintState();
  }
  const layer = {
    id: 'bass-loop',
    due(from, until) {
      if (!detail) return [];
      return scheduleWindow(timing(), map().seconds(start()), from, until).filter(event => !skips(event)).map(event => ({...event, id: `${event.pass}.${event.id}`}));
    },
    sound: (ctx, destination, event, when) => loopVoice(ctx, destination, event, when) || {when, ends: when, done: true, stop() {}},
    ended() { if (!layered) return; layered = null; live.hide([]); stopFrames(); paintState(); },
  };
  function play() {
    if (!detail) return;
    if (withSong && live?.live(detail)) {
      layered = {started: !live.playing()};
      live.addLayer(layer);
      if (layered.started) live.start(map().seconds(start()));
      startFrames();
      paintState();
      return;
    }
    transport.loadDeck(deck, {kind: 'Audition', name: 'Bass loop', identity: `${loop.bars} bar${loop.bars === 1 ? '' : 's'}`});
    playAlone();
    transport.refresh();
  }
  function stop() {
    if (layered) {
      const was = layered;
      layered = null;
      live.removeLayer(layer.id);
      if (was.started) live.pause();
      skipped.clear();
      stopFrames();
      paintState();
      return;
    }
    pauseAlone({rewind: true});
    transport.refresh();
  }
  function phase() {
    if (layered) return phaseAt(timing(), map().seconds(start()), live.time(), map());
    if (origin === null) return {pass: 0, fraction: 0, seconds: 0};
    return phaseAt(timing(), origin, pageContext().currentTime, map());
  }
  function startFrames() { cancelAnimationFrame(frame); frame = requestAnimationFrame(step); }
  function stopFrames() { cancelAnimationFrame(frame); frame = 0; paintPlayhead(); }
  function step() {
    frame = 0;
    if (!playing() || !host?.isConnected) return;
    paintPlayhead();
    frame = requestAnimationFrame(step);
  }

  async function loadListing() {
    const project = detail?.project.id;
    if (!project || listingProject === project) return;
    listingProject = project;
    try {
      melodyTargets ??= (await loadTargets()).melodyTargets;
      const result = await op('live_instruments', {project_id: project});
      if (listingProject === project) listing = result.instruments.filter(row => row.source === 'project');
    } catch (error) { listing = []; say(`The Instruments could not be read: ${error.message}`, true); }
    paint();
  }
  async function chooseSound(value) {
    if (value === 'reference') { soundKey = value; sound = referenceSound; audition.setSound(sound); edited(); paint(); return; }
    const row = listing?.find(entry => rowKey(entry) === value);
    if (!row) return;
    if (!playable(row)) { say(`${row.name} cannot play live here.`, true); paint(); return; }
    preparing = row;
    paint();
    try {
      const result = await library.prepare(detail.project.id, row, {context: audition.open()});
      if (preparing !== row) return;
      sound = result.sound;
      soundKey = value;
      audition.setSound(sound);
      if (!target && row.instrument_id) target = `instrument:${row.instrument_id}`;
      say(`${row.name} plays the bass.`);
      edited();
    } catch (error) { say(`${row.name} was not prepared: ${error.message}`, true); }
    finally { if (preparing === row) preparing = null; paint(); }
  }

  function targetChoices() {
    if (!detail || !melodyTargets) return {tracks: [], instruments: []};
    const {tracks, instruments} = melodyTargets(detail.project);
    return {tracks: tracks.filter(track => !track.reason), instruments: instruments.filter(item => !item.reason)};
  }
  function chosenTarget() {
    const {tracks, instruments} = targetChoices();
    const valid = target.startsWith('track:') ? tracks.some(track => `track:${track.id}` === target) : instruments.some(item => `instrument:${item.id}` === target);
    if (valid) return target;
    return instruments[0] ? `instrument:${instruments[0].id}` : tracks[0] ? `track:${tracks[0].id}` : '';
  }
  async function addToSong() {
    if (!writable() || busy) return;
    const chosen = chosenTarget();
    if (!chosen) { say('Add a pitched Instrument to the project first.', true); return; }
    busy = true;
    paint();
    try {
      const current = await op('composition_inspect', {project_id: detail.project.id});
      const p = current.project, c = cycleOf(timeMap(p), start(), loop.bars);
      const [kind, id] = chosen.split(':');
      const plan = bassPlan({loop, beats: c.beats, anchor: start(), arrangement: p.beats, repeats, songEnd: end => songReach(p, end).songEnd,
        target: kind === 'track' ? {track: id} : {instrument: id, trackName: 'Bass'}});
      const result = await op('composition_apply', {project_id: p.id, revision: current.revision, steps: plan.steps});
      added = {project: p.id, revision: result.revision};
      say(`Added ${plan.notes} notes at ${where(plan.first)}${repeats > 1 ? `, ${repeats} times` : ''}${plan.extendBy ? `, extending the song to ${where(plan.songEnd)}` : ''}.`);
      await refresh();
    } catch (error) { say(error.message, true); }
    finally { busy = false; paint(); }
  }
  async function undoAdd() {
    if (!added || busy) return;
    busy = true;
    try {
      const current = await op('composition_inspect', {project_id: added.project});
      if (current.revision !== added.revision) { say('The project changed after the bass was added; use Undo in Studio.', true); added = null; return; }
      await op('composition_undo', {project_id: added.project, revision: added.revision});
      added = null;
      say('Undone: the previous revision was restored as a new revision.');
      await refresh();
    } catch (error) { say(error.message, true); }
    finally { busy = false; paint(); }
  }

  function roll() {
    const c = cycle(), span = noteSpan(loop, c.beats), rows = span.high - span.low + 1, W = 1000, rowH = 12, H = rows * rowH;
    const x = beat => fixed(beat / c.beats * W), y = key => (span.high - key) * rowH;
    const lines = [];
    for (let beat = 0; beat <= c.beats + 1e-9; beat += 1) lines.push(`<line class="bass-grid${Math.abs(beat % (c.beats / c.bars)) < 1e-9 ? ' bar' : ''}" x1="${x(beat)}" x2="${x(beat)}" y1="0" y2="${H}"/>`);
    for (let key = span.low; key <= span.high; key++) if (key % 12 === settings().root % 12) lines.push(`<rect class="bass-tonic" x="0" y="${y(key)}" width="${W}" height="${rowH}"/>`);
    const notes = loop.notes.map(note => `<rect class="bass-note${note.id === selected ? ' selected' : ''}" data-bass-note="${note.id}" tabindex="0" role="button"
      aria-label="${escape(`Note ${note.key} at beat ${fixed(note.onset)}, ${fixed(note.duration)} beats`)}" x="${x(note.onset)}" y="${y(note.key) + 1}" width="${Math.max(3, x(note.duration) - 1)}" height="${rowH - 2}" rx="2"/>`).join('');
    return `<svg class="bass-roll" data-bass-roll viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="group" aria-label="Bass loop notes">${lines.join('')}${notes}
      <line class="bass-playhead" data-bass-playhead x1="0" x2="0" y1="0" y2="${H}"/></svg>`;
  }
  function soundOptions() {
    const rows = (listing || []).map(row => `<option value="${escape(rowKey(row))}" ${rowKey(row) === soundKey ? 'selected' : ''} ${playable(row) ? '' : 'disabled'}>${escape(row.name)}</option>`).join('');
    return `<option value="reference" ${soundKey === 'reference' ? 'selected' : ''}>Reference tone</option>${rows}`;
  }
  function targetOptions() {
    const {tracks, instruments} = targetChoices(), chosen = chosenTarget();
    return [...instruments.map(item => `<option value="instrument:${escape(item.id)}" ${chosen === `instrument:${item.id}` ? 'selected' : ''}>New Track · ${escape(item.name)}</option>`),
      ...tracks.map(track => `<option value="track:${escape(track.id)}" ${chosen === `track:${track.id}` ? 'selected' : ''}>${escape(track.name)}</option>`)].join('');
  }
  function paint() {
    if (!host || !detail) return;
    const running = playing(), targets = targetOptions();
    host.innerHTML = `<div class="bass-loop" data-bass-loop>
      <div class="bass-bar" role="group" aria-label="Bass loop">
        <button type="button" data-bass="${running ? 'stop' : 'play'}">${icon(running ? 'stop' : 'play')}<span class="label-text">${running ? 'Stop' : 'Play'}</span></button>
        <label class="bass-song"><input type="checkbox" name="bass-song" ${withSong ? 'checked' : ''}><span>With the song</span></label>
        <label>${icon('timeline')}<span class="label-text">Bars</span><select name="bass-bars">${Array.from({length: BASS_LIMITS.maxBars}, (_, i) => `<option ${loop.bars === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>
        <label>${icon('quantize')}<span class="label-text">Grid</span><select name="bass-grid">${BASS_GRIDS.map(([id]) => `<option value="${id}" ${loop.grid === id ? 'selected' : ''}>${id === 'off' ? 'Off' : id}</option>`).join('')}</select></label>
        <label>${icon('instrument')}<span class="label-text">Sound</span><select name="bass-sound" ${preparing ? 'disabled' : ''}>${soundOptions()}</select></label>
        <span class="bass-edit" role="group" aria-label="Edit">
          <button type="button" class="icon-only" data-bass="undo" aria-label="Undo" title="Undo" ${history.length ? '' : 'disabled'}>${icon('undo')}</button>
          <button type="button" class="icon-only" data-bass="redo" aria-label="Redo" title="Redo" ${redone.length ? '' : 'disabled'}>${icon('redo')}</button>
          <button type="button" class="icon-only" data-bass="delete" aria-label="Delete note" title="Delete note" ${selected ? '' : 'disabled'}>${icon('delete')}</button>
          <button type="button" data-bass="clear" ${loop.notes.length ? '' : 'disabled'}>${icon('silence')}<span class="label-text">Clear</span></button></span>
        <output class="bass-count" data-bass-count>${loop.notes.length} note${loop.notes.length === 1 ? '' : 's'}</output>
      </div>
      <div class="bass-lane" data-bass-lane>${roll()}</div>
      <div class="bass-add" role="group" aria-label="Add to Studio">
        <label>${icon('arrangement')}<span class="label-text">Track</span><select name="bass-target" ${targets ? '' : 'disabled'}>${targets || '<option value="">No pitched Instrument</option>'}</select></label>
        <label><span class="label-text">Times</span><input type="number" name="bass-repeats" min="1" max="${BASS_LIMITS.repeats}" value="${repeats}"></label>
        <button type="button" class="primary" data-bass="add" ${writable() && loop.notes.length && targets && !busy ? '' : 'disabled'}>${icon('add')}<span class="label-text">Add to Studio</span></button>
        ${added ? `<button type="button" data-bass="undo-add">${icon('undo')}<span class="label-text">Undo add</span></button>` : ''}
        <p class="bass-message${alert ? ' alert' : ' ui-note'}" data-bass-message role="status" aria-live="polite">${escape(message)}</p>
      </div></div>`;
    paintPlayhead();
    onDraft();
  }
  function paintMessage() {
    const line = host?.querySelector('[data-bass-message]');
    if (!line) return;
    line.textContent = message;
    line.className = `bass-message${alert ? ' alert' : ' ui-note'}`;
  }
  function paintState() { paint(); input.repaint(); }
  function paintPlayhead() {
    const head = host?.querySelector('[data-bass-playhead]');
    if (!head || !detail) return;
    const x = fixed((playing() ? phase().fraction : 0) * 1000);
    if (head.getAttribute('x1') !== String(x)) { head.setAttribute('x1', x); head.setAttribute('x2', x); }
  }

  function onClick(event) {
    const note = event.target.closest('[data-bass-note]');
    if (note) { selected = note.dataset.bassNote; paint(); host.querySelector(`[data-bass-note="${CSS.escape(selected)}"]`)?.focus({preventScroll: true}); return; }
    const button = event.target.closest('[data-bass]');
    if (!button || button.disabled) return;
    const action = button.dataset.bass;
    if (action === 'play') play();
    if (action === 'stop') stop();
    if (action === 'undo') undo();
    if (action === 'redo') redo();
    if (action === 'delete' && selected) { const id = selected; selected = null; commit(removeNote(loop, id), 'Deleted a note'); }
    if (action === 'clear') { selected = null; commit({...loop, notes: []}, 'Cleared the loop'); }
    if (action === 'add') void addToSong();
    if (action === 'undo-add') void undoAdd();
    if (['play', 'stop'].includes(action)) { input.repaint(); host.querySelector('[data-bass=play], [data-bass=stop]')?.focus({preventScroll: true}); }
  }
  function onChange(event) {
    const {name, value} = event.target;
    if (name === 'bass-bars') { const bar = map().barOf(start()).length; commit(resizeLoop(loop, Number(value), bar), `The loop is ${value} bar${value === '1' ? '' : 's'}`); }
    if (name === 'bass-grid') { loop = {...loop, grid: value}; paint(); }
    if (name === 'bass-sound') void chooseSound(value);
    if (name === 'bass-target') target = value;
    if (name === 'bass-repeats') repeats = Math.max(1, Math.min(BASS_LIMITS.repeats, Math.round(Number(value)) || 1));
    if (name === 'bass-song') { withSong = event.target.checked; if (playing()) { stop(); play(); } }
  }
  function onKey(event) {
    const note = event.target.closest?.('[data-bass-note]');
    if (note && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      event.stopPropagation();
      selected = null;
      commit(removeNote(loop, note.dataset.bassNote), 'Deleted a note');
    }
  }
  const LISTENERS = [['click', onClick], ['change', onChange], ['keydown', onKey]];
  function listen(node, on) { for (const [name, fn] of LISTENERS) node?.[on ? 'addEventListener' : 'removeEventListener'](name, fn); }

  return {
    async mount(next, nextDetail, {input: nextInput = null} = {}) {
      if (host !== next) { listen(host, false); host = next; listen(host, true); }
      if (detail?.project.id !== nextDetail.project.id) { listingProject = null; listing = null; target = ''; added = null; if (soundKey !== 'reference') void chooseSound('reference'); }
      detail = nextDetail;
      if (nextInput !== inputHost) { if (inputHost) input.unmount(); inputHost = nextInput; if (inputHost) input.mount(inputHost); }
      paint();
      await loadListing();
    },
    setDetail(next) { if (detail && next.project.id !== detail.project.id) { listingProject = null; listing = null; } detail = next; edited(); paint(); void loadListing(); },
    anchorChanged() { if (!host) return; edited(); paint(); },
    draft() {
      if (!detail || !loop.notes.length) return null;
      const c = cycle();
      return {start: c.start, end: c.start + c.beats * repeats, notes: loop.notes.length, bars: c.bars};
    },
    unmount() {
      if (playing()) stop();
      releaseHeld();
      audition.allOff();
      if (inputHost) { input.unmount(); inputHost = null; }
      listen(host, false);
      if (host) host.innerHTML = '';
      host = null;
    },
    probe: Object.freeze({
      loop: () => JSON.parse(JSON.stringify(loop)),
      playing,
      phase: () => phase(),
      recording: () => recording,
      sound: () => sound.identity.key,
      settings: () => settings(),
      skipped: () => [...skipped],
      history: () => history.map(entry => entry.text),
      added: () => added && {...added},
      input: () => Object.fromEntries(Object.entries(input.probe).map(([name, fn]) => [name, fn()])),
      voices: () => loopVoices.length,
    }),
  };
}
