# Mia Alpha architecture

**Music · Intelligence · Art**
Where sound becomes music. The architecture of sound.

Mia extends the local studio in the existing Music-Production workspace. Core owns operations; Library serves reusable resources; Atlas and Matrix project the same sound catalog; Lab renders and compares parameter changes; Studio opens live projects; Masters reads the existing accepted collection. Human and agent interfaces call the same Python operations. Read the [canonical ontology](../ontology/sound-and-music.md) and the [workspace ownership contract](workspace.md).

## Execution and files

- `Shared/Primitives/palette.json` owns generator definitions, adjustable values, bounds, scaling and mappings. Faust oscillators, seeded noise and low-pass filters run through the existing DawDreamer integration. Supported transforms are oscillator frequency and sweep, linear envelope, gain, two-pole low-pass and AM. Generator combinations implement harmonic mixtures and one fixed FM topology. Independent pitch shift, stretch, convolution, reverse, slice, loop, additional resonant filters and Lab spatial effects remain future work. Production retains its existing mixing and effects.
- `Shared/Sounds/reference.json` owns 44 original definitions spanning 13 generators and six authored morphologies. Saved variants have immutable content-derived IDs and exact parent-definition hashes. Variant data inherits source rights. `original-workspace-use` records internal reuse for these original procedurally generated sources. Creative release licensing remains a human decision. No additional recorded source material was imported.
- A preview is 48 kHz mono PCM24. A content-addressed cache includes the exact DSP source, renderer version and numerical-analysis version. Rendered peaks are checked before exposing audio. Shared experiments retain full source snapshots, result profiles and content-addressed audio in `Shared/Sounds/Experiments`. Assets incorporated into projects receive a local registry record, PCM checksum and exact Faust source, with the existing sampler reading a local SFZ.
- Projects retain the existing Pydantic schema, note positions in quarter-note beats, contiguous sections and production revision. Add sampler track checks the expected project-file hash, validates notes and instruments, serializes participating writers, snapshots old state and atomically replaces the spec. Revisions are append-oriented in Alpha. New sampler assignments can record chromatic root key and fine tuning or use native-speed playback across keys. Older mappings continue to use their existing SFZ definitions. See [sampler pitch](../ontology/sound-and-music.md#sampler-pitch). External file editors should coordinate with Mia before concurrent writes.
- Render jobs invoke the existing production pipeline in a separate process under unique run names. Job records live in the local cache. Workers serialize rendering and check that the requested source revision is current. Project Renders and Review retain outputs. The UI can audition completed job audio. Existing CLI rendering, analysis, report, safety gates and Ardour export remain available.
- The UI uses browser JavaScript modules, CSS, SVG and one HTML audio element. A small standard-library Python HTTP adapter serves the authored static files, so the same source runs in development and local use. No Node build or frontend dependency is required. API is fixed-loopback, checks Host and Origin, uses a session token for operations, bounds request sizes and explicitly maps permitted media. It provides no shell or generic filesystem route. Operating UI is optional for headless production.
- In-process native engine work (DawDreamer, sfizz, Surge XT: Sound previews, Track realization for melody auditions, in-process `render_project` such as the Ardour projection) never runs on a request thread. A call from any thread other than the main one is handed to one long-lived engine owner thread (`tools/engine_executor.py`) through a bounded queue of 4 and waited for until a deadline (preview 120 s, audition 600 s, render 3600 s; `MIA_ENGINE_DEADLINE` overrides all). Past it the operation returns HTTP 503 with `refusal: "deadline"` (or `busy` when the queue is full), later engine calls are refused at once while the overdue call still runs, and other operations keep answering; a late result is discarded. Main-thread callers (CLI, render workers, tests) run in place. Graph Sound previews and native auditions already run in bounded subprocesses. DawDreamer 0.9.0 can deadlock when a render starts on a new thread while the thread of the previous render is still exiting, or after an earlier render on another thread (#74, measured in #79); so in the server the owner thread is the only thread that ever renders, and a process that renders on its main thread (CLI, workers) keeps doing so only there.

The Parametric Sound development checkpoints add a typed feed-forward graph path alongside the legacy chain. Read the [sound construction architecture](sound-graphs.md) for registry, compiler, Sound Lab, measured references and sampler operation contracts.

## Measured profile

Method `mia-power-v2` analyzes decoded PCM. It uses a full-signal Hann periodogram with SciPy. Centroid is power-weighted mean frequency, bandwidth its weighted standard deviation, rolloff the frequency below which 85% of power accumulates. Flatness is geometric/arithmetic power mean with epsilon 1e-30. Dominant frequencies are up to five strongest local spectral peaks. Energy is integrated into configurable code-level bands from 20 Hz to 20 kHz and normalized over the full analyzed spectrum. See the [SciPy periodogram API](https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.periodogram.html). The 20 Hz–20 kHz visualization range is conventional and individual hearing varies.

Peak and RMS use normalized full-scale PCM. Crest is 20 log10(peak/RMS). Attack runs from the first approximately 5 ms RMS bin above one tenth of peak envelope to the maximum RMS bin. Persistence is the fraction of bins above that threshold. The waveform uses 128 min/max buckets. The experiment spectrogram uses a 1024-sample window where supported, 50% overlap and max pooling to 24 linear frequency rows and at most 48 time columns. Values are relative to that preview's strongest cell, clipped to −65 dB. Older experiments record the method they used.

Fundamental frequency, pitch confidence, perceptual adjectives and integrated loudness are unestimated in short sound profiles. Dominant frequency, spectral centroid and perceived brightness remain distinct. Musical role and morphology are authored metadata. The Matrix assigns each authored morphology to every band containing at least 20% of measured power. Atlas axes can be switched, pass through finite-value validation and apply logarithmic frequency scaling. It supports zoom, pan, filters, selection and nearby points in the current projection. The coverage report counts sounds exceeding 5% in a band. Real sources, extreme registers, multichannel spatial cues, and perceptual validation remain largely unexplored.

## Interface and tooling

The loopback interface and CLI share Core operations. The six workspace destinations, Arrangement-first Studio, revision-bound transport, and contextual panels follow the [creative workspace UI architecture](creative-workspace.md).

## Operations

```bash
mia start            # the server, in its container (./music ui runs it in the foreground)
./music library search amber
./music library coverage
./music sound inspect amber-chord
./music sound render amber-chord --parameters '{"cutoff":700}'
./music sound variant amber-chord --name 'My variation' --revision EXACT_SOURCE_REVISION --parameters '{"cutoff":700}'
./music experiment run amber-chord --parameter cutoff --values '[700,1600,4200]'
./music mia projects
./music mia project '{"project_id":"MP-002"}'
./music mia render '{"project_id":"MP-002"}'
./music mia job '{"job":"JOB_ID"}'
./music master list
```

`music mia OP JSON` accepts the same arguments as the UI adapter. A refused call says why in words that every client shows alike: the field and the reason for an invalid argument or score, the missing or unexpected argument names, and for material placed past the end of the arrangement the end beat and the remedy (append a Section). The score is never changed by a refusal. The complete list is discoverable: `./music mia operations '{}'` lists every registered operation with its purpose, effect and contract coverage, and `./music mia operation_describe '{"name":"OP"}'` returns its argument and result schemas. Common operations include library, coverage, assets, projects, project, create, sound, preview, variant, experiments, sweep, add_sound, profiles, render, jobs, job and masters. Musical Intelligence operations are described in the [Musical Intelligence architecture](musical-intelligence.md). `add_sound` takes project_id, exact project revision hash, sound_id, an array of note objects, and optional `sample_pitch`. For example:

```bash
./music mia add_sound '{"project_id":"MY-DRAFT","revision":"EXACT_PROJECT_HASH","sound_id":"air-curtain","notes":[{"beat":0,"duration":1,"pitch":60,"velocity":75}],"sample_pitch":{"mode":"native"}}'
```

For a sample known to sound at 110 Hz, use `"sample_pitch":{"mode":"chromatic","root_key":45,"tune_cents":0}`. Omitting the field preserves the Alpha 0.1.0 assignment convention. Use project inspect and the standard production CLI for synchronous headless work. The UI opens at `http://127.0.0.1:8765`.

[Composition architecture](composition.md) describes v2 source ownership, the shared resolver, explicit migration, editing operations and revision history.

## Voice Library

The Library's **Voices** filter, `music library list --kind voice` and Core `library` with `kind: "voice"` use one catalog. Availability is computed from installed runtimes and pinned artifacts. Model and output rights appear as separate metadata. Auditions use `voice_audition` and return a checksum-addressed WAV served by the loopback audio endpoint. These previews use a fixed engineering phrase and are disposable.

Use [vocal ensembles](vocal-ensembles.md) for authoring and retaining parts. Consult the [voice rights matrix](../governance/voice-licensing.md) before attempting to publish a recording.

## Studio monitoring and CLI contracts

`./music mia stem_monitor_manifest '{"project_id":"PROJECT","run":null}'` describes verified track audio for an archived render. Without `run` it uses the project render folder, or when that holds no render (Studio and the `render` operation write job runs) the newest current job run, and returns the run it used; `production_master_report` and `production_passage` follow the same rule. It returns the render source, format, per-stem SHA-256 and estimated decoded bytes, along with the 256 MiB selection budget. Web Audio playback is browser-local. `track_mix_edit` persists a production change with the exact source revision and requires a new production render. See the [Mixer limits and operation](creative-workspace.md#synchronized-stem-monitoring).

## Recorded audio operations

The browser streams authorized local audio to the project-scoped import endpoint. The CLI opens a caller-selected local file and streams it to the same Core intake. All further selection, analysis, transformations and score edits use the existing JSON operation contract. [Recorded audio operations and limits](recorded-audio.md)
