// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon} from '/ui.js';

const MINUS = '\u2212';
const MONITOR = [['mute', 'M', 'Mute'], ['solo', 'S', 'Solo']];
const tenth = value => Math.round(value * 10) / 10;

export function gainText(gainDb) {
  const value = tenth(Number(gainDb) || 0);
  if (value === 0) return '0 dB';
  return `${value > 0 ? '+' : MINUS}${Math.abs(value)} dB`;
}

export function panText(pan) {
  const percent = Math.round(Math.abs(Number(pan) || 0) * 100);
  if (percent === 0) return 'C';
  return `${pan < 0 ? 'L' : 'R'}${percent}`;
}

export function panWords(pan) {
  const percent = Math.round(Math.abs(Number(pan) || 0) * 100);
  return percent === 0 ? 'centre' : `${percent}% ${pan < 0 ? 'left' : 'right'}`;
}

export function mixSummary(track) {
  const gain = gainText(track.gain_db), pan = panText(track.pan);
  return {gain, pan, words: `gain ${gain.replace(MINUS, 'minus ').replace('+', 'plus ')}, pan ${panWords(track.pan)}`};
}

export function trackHeaderMarkup({track, glyph, source, pressed, tag}) {
  const mix = mixSummary(track), name = escape(track.name);
  return `<div class="track-header" data-track-header="${escape(track.id)}">
    <button class="track-head" type="button" data-action="composition" data-command="track" data-value="${escape(track.id)}" aria-pressed="${pressed}" title="${name}${source ? ` · ${escape(source)}` : ''}">
      <i class="stripe" aria-hidden="true"></i>${icon(glyph)}<span class="name"><strong>${name}</strong><small>${escape(source)}</small></span>${tag ? '<i class="tag-dot" aria-hidden="true"></i>' : ''}</button>
    <button type="button" class="track-mix" data-action="track-mix" data-value="${escape(track.id)}" aria-label="Mix of ${name}: ${escape(mix.words)}" title="Mix: ${escape(mix.gain)} · pan ${escape(mix.pan)}"><span class="track-mix-values num"><span>${escape(mix.gain)}</span><span>${escape(mix.pan)}</span></span></button>
    <span class="track-controls" role="group" aria-label="Monitor and record ${name}">${MONITOR.map(([control, letter, label]) =>
      `<button type="button" class="track-toggle" data-action="track-monitor" data-value="${escape(track.id)}" data-control="${control}" aria-pressed="false" aria-disabled="true" aria-label="${label} ${name}">${letter}</button>`).join('')}<button type="button" class="track-toggle track-arm" data-action="track-arm" data-value="${escape(track.id)}" aria-pressed="false" aria-disabled="true" aria-label="Arm ${name} for recording">${icon('record')}</button></span>
    <span class="track-level" data-track-level="${escape(track.id)}" data-level="none" aria-hidden="true"><i></i></span></div>`;
}
