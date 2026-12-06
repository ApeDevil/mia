// SPDX-License-Identifier: GPL-3.0-or-later
// The melody transcription worker (#30): created only when the artist asks for a transcription, terminated when the
// job finishes, is cancelled or is replaced. It receives samples, runs melody-transcriber.js off the page's main
// thread and posts progress and one result or error. It makes no network request.
import {transcribeMelody, isCancelled} from "/melody-transcriber.js";

self.onmessage = ({data}) => {
  const {job, samples, sampleRate} = data;
  let last = 0;
  try {
    const result = transcribeMelody(samples, sampleRate, {progress: fraction => {
      if (fraction - last >= 0.04 || fraction === 1) { last = fraction; self.postMessage({job, progress: fraction}); }
    }});
    self.postMessage({job, result});
  } catch (error) {
    self.postMessage({job, error: isCancelled(error) ? 'cancelled' : (error?.message || 'The transcription failed')});
  }
};
