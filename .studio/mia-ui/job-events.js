// SPDX-License-Identifier: GPL-3.0-or-later
// Job and chart state pushed by the server (#83): one EventSource per page on GET /api/events. Every `jobs` event
// carries the whole recent job list. Listeners get each list as it arrives. Only when the stream cannot be opened
// (the server refused it, or an older server) does the page fall back to reading `jobs` every few seconds while a
// job is unfinished.
const ACTIVE = new Set(["queued", "running"]);

export function unfinished(job) {
  return ACTIVE.has(job.state) || job.charts === "pending";
}

export function createJobEvents(read, {interval = 1800} = {}) {
  const listeners = new Set();
  let source = null, live = false, latest = null, timer = null;

  function deliver(jobs) {
    latest = jobs;
    for (const listener of listeners) {
      try { listener(jobs); } catch (error) { console.error(error); }
    }
    if (!live) schedule();
  }
  function schedule() {
    clearTimeout(timer);
    timer = latest?.some(unfinished) ? setTimeout(() => read().then(deliver, schedule), interval) : null;
  }
  function open() {
    if (source || typeof EventSource === "undefined") return;
    source = new EventSource("/api/events");
    source.addEventListener("open", () => { live = true; clearTimeout(timer); timer = null; });
    source.addEventListener("jobs", event => deliver(JSON.parse(event.data)));
    source.addEventListener("error", () => {
      // CLOSED means the server refused the stream: fall back to reading. CONNECTING retries on its own.
      if (source.readyState === EventSource.CLOSED) { live = false; source = null; schedule(); }
    });
  }
  return {
    subscribe(listener) { listeners.add(listener); open(); return () => listeners.delete(listener); },
    // Something this page started (a render, a cancel): read once now; the stream reports what follows.
    refresh() { return read().then(jobs => { deliver(jobs); return jobs; }); },
    watch(jobs) { latest = jobs; if (!live) schedule(); },
    get live() { return live; },
    get latest() { return latest; },
    close() { source?.close(); source = null; live = false; clearTimeout(timer); },
  };
}
