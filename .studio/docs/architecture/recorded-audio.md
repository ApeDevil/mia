# Recorded audio

Lab → Sample uses the same Core operations as the CLI. Select an editable project, choose or drop an authorized WAV, FLAC or MP3, and complete the source and permissions fields. Library → Recorded audio displays the selected project's recordings and derived samples. It links to the same Sample Lab. Opening either workspace leaves the score as it was.

## Microphone takes

Sample Lab can record a short take from a microphone connected to the browser, for example a whistle or a hum to use as source material. Choose the input and select **Start recording**. The browser asks for microphone access the first time. While recording, Sample Lab shows the elapsed time, the input level and a clipping indicator. The input is never routed to the speakers. **Stop** finishes the take, **Cancel** discards it, and a take stops by itself at 30 seconds. Stopping, cancelling, reaching the limit, a device failure, changing project or leaving Sample Lab always closes the microphone stream and its audio context. A take that ends through a device failure is discarded.

A finished take stays in the page and is not written anywhere. Sample Lab draws its waveform and reports silence (peak below −60 dBFS) or clipping (samples at full scale) without changing the audio. Select a region by dragging or entering seconds, then audition it or a light variation with gain, linear fades and a playback rate. These previews are computed in the page and played from a local `blob:` URL, without a Core request or a server round trip. The playback rate changes pitch and length together, like sampler transposition. Pitch shift that preserves length and time stretch that preserves pitch stay the existing `pitch-shift` and `time-stretch` recipe steps, which run in Core only when the Recipe is run. **Discard take** drops the take.

**Keep take in project** encodes the complete take as mono PCM 24-bit WAV and sends it through the same recording import as a local file, with the same bounds, loopback restrictions, owner registry and immutable original. The take declares itself self-recorded: method `original`, the source names the microphone, the creator attests that they performed and recorded it, use and modification are allowed, and commercial use and redistribution are allowed only when ticked. Distribution clearance remains pending as for every recording. A take that is never kept, or whose import fails, registers nothing and leaves the arrangement unchanged. Once kept, Sample Lab opens the Recording with the region selected in the recorder, and every existing Sample Lab action applies to it.

The capture boundary (`mia-ui/mic-capture.js` with its AudioWorklet `mic-worklet.js`) is independent of the interface and of project storage. `mia-ui/take-recorder.js` adapts it to Sample Lab. The loopback page allows `blob:` media for these previews. Browser support, device latency and the behaviour of real wired microphones are measured on the owner's workstation, not in the cloud.

## Ownership and identity

A Recording preserves its original encoded bytes. Its project owns both the original and a PCM24 WAV for working audio. The project registry in `Assets/Audio/registry.json` participates in the existing owner-scoped lookup. Recording identities hash the declared provenance, decoded properties and both file checksums. Reimport of the same bytes with the same declarations reuses the record. A different rights declaration creates a separate identity. Each named derivative pins the preceding asset identity, checksum, selection, ordered recipe, renderer and library versions, resulting format and rendered checksum. The original, derivatives and sampled Instrument bundles stay private. Back up these directories with the project and revision history to retain exact reproduction and undo.

The rights record distinguishes creator, acquisition, evidence, recording rights, composition rights, attribution, use, modification, commercial use and redistribution. Mia accepts the owner's attestation for local actions and still reports distribution clearance as pending. Import accepts local bytes. It records no remote URL fetch, runs no URL downloader and gives rights metadata no execution authority. Playback requires use permission. Saving a derivative or processing it with a transformation requires use and modification permission. MP-001 and MP-002 are protected from recording import and persistent edits.

Import accepts 48 MiB of encoded input, 120 seconds of audio, sample rates from 8 to 96 kHz, and at most 12 million sample values. The PCM working copy keeps the original sample rate and mono or left/right stereo channel order. Audio outside the supported channel count, decode bounds or full scale is rejected. libsndfile provides the file decoder. The original encoded data remains available even when the working encoding differs. Uploads use the existing loopback Host, Origin and session token restrictions, a single upload slot and an eight-second read timeout.

## Markers, slices and loops

Named markers are exact source-frame positions bound to one asset and its working WAV checksum. Use the marker form to author a position, snap explicitly to the nearest visible candidate, move or remove a selected marker, or center the waveform on it. Amber marks show transient candidates. Blue marks show saved positions. Accept and reject are explicit actions. Rejecting a candidate affects the current analysis view. Markers do not change the underlying audio. Waveform drag changes a transient selection until the pointer gesture completes. A cancelled gesture leaves the selection and source definitions intact.

A retained slice stores the exact half-open source interval and optional predecessor identity in the project-owned segment registry under `Assets/Audio/Segments`. It can be auditioned or placed directly without materializing another PCM file. A variation saves a new definition and preserves its parent. Creating an Instrument from a selected slice materializes a derived Sample first and pins that sample's checksum in the Instrument bundle. Repeating the same extraction reuses its immutable asset identity. A slice and its derived Sample remain private.

Loop audition sets integer source boundaries and an explicit repeat count. It plays a disposable repeated preview. Use a repeat recipe to retain the processed audio or set **Production repeats** to repeat the selected interval on the Audio Clip. Crossfade is a recipe parameter. Production Clip repetition uses exact source length without a crossfade. A confirmed BPM belongs to the source view and computes the displayed length in beats. It neither changes project tempo nor alters the source frame count.

## Inspect, extract and transform

Waveforms report min and max per channel at up to 512 buckets. Drag a region or enter exact source frames. Frames are zero-based, with an inclusive start and exclusive end. Numerical inputs and Fit complete recording are available when working from the keyboard. Audition source and Audition selection share the global transport. Leaving a recipe result unnamed produces a disposable audition in the local cache. Naming the result registers a new reusable Sample. Use an empty recipe to extract the selection into a separate asset.

| Step | Parameters and behavior |
| --- | --- |
| `trim` | `start`, `end`, relative to the preceding step's output |
| `reverse` | Reverse the time axis, keeping channels in order |
| `gain` | `db`, a constant linear multiplier derived from decibels |
| `fade-in`, `fade-out` | `frames` at the current stage's sample rate, linear amplitude envelope |
| `resample` | `rate`, polyphase resampling with the reduced rational rate ratio |
| `channels` | `channels` of 1 or 2, using left/right mean to downmix and copying mono to upmix |
| `repeat` | `count` and optional `crossfade_frames`, a linear crossfade between copies |
| `pitch-shift` | `semitones` within ±12, with preserved frame count |
| `time-stretch` | `speed` from 0.5 to 2, producing approximately input frames ÷ speed at the same sample rate |

A recipe runs up to 12 ordered steps and validates each resulting length and rate. Above-full-scale results require the artist to adjust gain. Mia retains the exact recipe WAV for later use. Algorithm versions identify the environment for reproduction. Cross-platform bit identity is unqualified. The two pitch/time effects use the existing librosa phase vocoder with a reference input range of 2,048 frames to 20 seconds. Their recipe identities additionally record librosa, soxr and Numba. Pitch shifting aims to preserve length. Time stretching aims to preserve pitch. The stereo sine qualification held measured frequencies within 3 Hz and preserved both channels. Polyphonic, phase-sensitive and transient-rich signals may smear or acquire phase artifacts. Sampler transposition instead changes playback rate. Sample-rate conversion changes frame count and rate together while preserving physical duration.

Technical analysis uses a window up to eight seconds. Peak and RMS are measured per channel. A Hann-window periodogram yields power centroid, bandwidth, 85% rolloff, flatness, the strongest spectral bin and energy fractions by band. The spectrogram reduces short-time power to a small relative dB grid. Transient candidates are rises in a 2 ms peak envelope and depend on chosen sensitivity and minimum separation. Fundamental and tempo estimates are unavailable. Recorded material stays outside the Sound Object Atlas and Matrix until compatible descriptors are qualified.

## Authoritative v2 arrangement

An Audio Clip owns an ID, an Audio Track reference, the asset ID and exact WAV checksum, the pinned source rate, the source-frame interval, the start beat, gain, integer repetition and fades in output frames. A Pattern Clip keeps its existing Pattern revision and event semantics. An Audio Track owns bus routing, mix gain, pan, effects and expression. It has no Instrument and produces no MIDI. Empty audio tracks remain available for editing and are omitted from execution.

Mia computes the absolute placement frame as round-half-up of `beat × 60 × 48000 / tempo`, using decimal beat arithmetic. Rendering repeats the selected source frames first, then resamples as a single interval. The output count is the ceiling of source-region frames × repeats × production rate ÷ source rate. This avoids rounding on each loop boundary. Mono feeds both output channels. Overlapping Clips on one lane sum in stored order before track effects. Clip fades are linear and cannot overlap. The arrangement bounds exclude the render tail. Render tails, bus processing, loudness normalization and final production use the shared pipeline.

Studio shows the waveform from the exact selected interval. Drag to move on an audio lane, or Shift-drag to duplicate. The inspector exposes numerical placement, trim, repeat, gain, fades, duplication and removal. Splitting currently supports unrepeated, unfaded source at the 48 kHz production rate so the two Clips preserve the PCM seam. The first Clip keeps its ID. Open source in Sample Lab follows the project asset identity.

All score changes use the same exact-revision transaction and validated journal as musical edits. Undo and redo retain the intended media through source identity and checksum. The exact pinned WAV and a complete available original lineage are checked before rendering. Older scores remain readable with their existing projection and require explicit migration before adding Audio Clips.

## Recorded-sample Instruments and production

Sample Lab can create a regular one-region sfizz Instrument from a recording or Sample. Choose native speed or chromatic root key and tuning. Enter an Instrument name and optionally assign it to an existing compatible track in the same transaction. Use the existing Studio controls to assign an unbound Instrument or create a new instrumental track. Explicit shared replacement changes the Instrument used by every assigned track. An independent variation creates a new Instrument for one selected track. Retained immutable bundles under `Assets/AudioSamplers` preserve prior mappings and source ancestry. Instrument assignment and Audio Clip placement are independent.

Each rendered Audio Track produces one aligned stereo stem. Mixer and Review use its render revision, alongside instrumental and vocal stems. Monitor controls stay temporary. Saving production gain, balance or routing uses the existing revision-checked mix operation. The decoded-audio monitor budget stays at 256 MiB. Select fewer stems or play the render candidate when an arrangement exceeds the budget. Ardour export uses the existing one-stem-per-track projection and refuses an existing session directory. Editable source regions in Ardour are outside this checkpoint.

## Core and CLI

```bash
./music audio-import PROJECT /absolute/path/to/recording.wav "$(cat /absolute/path/to/rights.json)"
./music mia audio_list '{"project_id":"PROJECT"}'
./music mia audio_waveform '{"project_id":"PROJECT","asset_id":"ASSET","expected":"SHA256","start":0,"end":48000}'
./music mia audio_transform '{"project_id":"PROJECT","asset_id":"ASSET","expected":"SHA256","recipe":{"start":0,"end":48000,"steps":[{"op":"reverse"}]},"name":"Reverse slice"}'
```

- `library` accepts `kind: "recording"` with `project_id`. `audio_measure` takes the same asset arguments as `audio_waveform`, with optional `sensitivity` and `separation_ms`.
- `audio_track_create` takes a track name and optional mix settings. `audio_clip_add` takes clip fields and either an existing `track` or `new_track` name. Creation of a track and clip together is one score transaction.
- `audio_clip_edit` takes `clip_id` and `changes`. `audio_clip_remove` takes `clip_id`. `audio_clip_duplicate` takes optional destination `track` and `start`. `audio_clip_split` takes `source_frame`. All take `project_id` and the score `revision`.
- `audio_segments` returns the markers, retained slices, confirmed source tempo and an independent revision for the exact source. `audio_segments_edit` takes that revision, an `action` of `marker_add`, `marker_edit`, `marker_remove`, `slice_save` or `confirm_tempo`, and the corresponding `changes`. `audio_slice_sample` takes the exact asset arguments and a retained `slice_id`.
- `audio_instrument_create` takes `project_id`, score `revision`, exact asset arguments, a `sample_pitch` mapping and optional `name` and `track_id`. `audio_instrument_replace` also takes `instrument_id` and `scope` of `shared` or `track`. Variation requires `track_id`. Omit `sample_pitch` to preserve the existing mapping.
- `track_mix_edit`, `composition_undo`, `composition_redo`, `./music render`, `analyze`, `audit`, `reproduce`, `report` and `session export` retain their existing entry points.

Advanced waveform grid and acoustic estimation, beat warping and source separation remain open. Preview cancellation discards the outstanding response before it can audition. An already running bounded Core calculation can finish and cache its result. No model or new dependency is required for Sampling and Remixing.
