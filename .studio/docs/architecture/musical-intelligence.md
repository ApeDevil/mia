# Musical Intelligence architecture

Status: 0.7 baseline, extended in 0.11 (Extended Intelligence: acoustic evidence of recordings, transcription, functional harmony, harmonization and bass-line Proposals). Mia has no numbered releases; version names identify bodies of work.

Musical Intelligence lets a person or an agent ask what is in a score, where material recurs, how a render realizes the score, and what bounded variations of selected material would sound like. Mia owns both the authored score and the renderer, so it starts from the score and uses audio only to check realization.

It does not judge quality, does not compose on its own, and never changes the score without an explicit, revision-checked decision. Every result says how it was obtained, from which exact revision, and whether that revision is still current.

## Boundaries

- The authoritative score stays `Composition/project.json` (v2). Analysis results, Proposals and previews are derived or retained evidence and never a second score.
- No language models or neural models. No tempo maps or non-4/4 meter. 0.11 adds no dependency: acoustic methods use librosa, NumPy and SciPy, which were already locked. No MCP server. No upload of private material to external services.
- Estimated material reaches the score only through a Proposal and an explicit decision; transcription never changes the project tempo.
- MP-001 and MP-002 stay read-only. Mutation and proposal-application tests use synthetic fixtures or disposable copies.
- `music21` and `partitura` are optional research oracles in a separate environment and never part of startup. `mir_eval` is a pinned test-only dependency (see Verification).

## Operation registry

`tools/operations.py` is the one registry for Core operations. `mia_core.dispatch`, the CLI (`./music mia OP JSON`) and the loopback UI all use it. Each entry has a name, a purpose, an effect (`read`, `derive`, `mutate`, `create`, `render`, `cache`), availability and, where available, typed argument and result contracts.

- `operations` lists every operation with its contract coverage. `operation_describe` returns the JSON schemas of one operation.
- Coverage is reported, not hidden. In 0.7.0-alpha 130 operations are registered: 47 have complete contracts, 1 has an argument contract only, and 82 legacy operations are untyped. Untyped operations still work exactly as before.
- **Incremental typing.** Every operation added since 0.6.0-alpha must declare complete argument and result contracts; a test enforces this and calls each one to check that its actual result matches the declared schema. Legacy operations gain contracts when they are next changed, never in a bulk rewrite. The one documented exception is the legacy `composition_migrate`, which keeps an argument contract only: it predates the registry and returns either a preview or a migrated project in shapes that 0.7 does not change.

## Knowledge core

`tools/music_theory/` holds the small vocabulary that analysis needs: pitch and interval arithmetic, pitch-class sets, a chord-symbol grammar with round-trip tests, and key profiles. Musical knowledge that is data, not code, lives in versioned collections under `Shared/Knowledge/collections/`:

| Collection | Contents |
|---|---|
| `western-tonal-scales` | Nine diatonic and minor scales as semitone steps |
| `western-tonal-chord-qualities` | Fourteen chord qualities as interval sets |
| `key-profiles` | Krumhansl–Kessler (1982) and Temperley–Kostka–Payne (2007) profiles with citations |
| `western-tonal-intervals` (0.11) | Interval names, sizes and consonance classes (mathematical and terminology claims) |
| `western-tonal-chord-qualities-extended` (0.11) | The fourteen qualities plus ninths, add9, 7sus4, 7♭9 and power chords |
| `harmonic-functions-common-practice` (0.11) | Roman numerals per mode with function, kind (diatonic, secondary, mixture, chromatic) and target |
| `cadence-patterns-common-practice` (0.11) | Authentic, half, plagal and deceptive cadence patterns |
| `progression-preferences-common-practice` (0.11) | Function-pair costs; a stylistic heuristic, not a rule |
| `voice-leading-conventions-common-practice` (0.11) | Parallel and hidden perfects, crossing, overlap, spacing and leaps as conventions |
| `instrument-ranges` (0.11) | Practical and extreme ranges of sixteen instruments and voices |

Since 0.11 every collection may state its `claims` (mathematical, terminology, convention, historical-theory, stylistic-heuristic, preference) and its `depends_on` collections, which `load` validates. The three 0.7 collections are byte-identical, so their Observations stay current.

Each collection names its tradition, assumptions, sources, licence and verification, and has a content digest. Research provenance: the key-profile values agree digit for digit with the independent music21 10.5.2 transcription, used only as a cross-check; the printed tables in the primary publications were not re-read for this release, and the Aarden Essen profiles are excluded because the provenance of the commonly circulated minor profile could not be verified. Scale and chord-quality definitions are common music-theory knowledge with textbook and research citations. Collections encode Western tonal assumptions; results that use them are interpretations within that tradition, not general facts about music. Observations record the digests they used, so a changed collection makes dependent results stale. `knowledge_collections` lists them.

## Musical view and identity

`musical_view` is a read-only, identity-preserving projection of one exact revision (current or retained in `History/Composition/`). Every occurrence carries a reference that survives edits:

- `pattern-event`: Track, Clip, Pattern, Pattern revision and Event. `pattern_revision` is provenance only; identity is Clip plus Event, so re-pinning a Clip does not make every result stale.
- `vocal-note`: Track, phrase, note, syllable and lyrics.
- `legacy-note`: Track and note index (v1 scores; read only).

Audio Clips appear as placements only. The view computes layered digests (facets): `selection`, `pitch`, `timing`, `velocity`, `sections`, `tempo`, `track_context`, `legacy_tonal`, `annotations` and `audio`. A scope selects Tracks, a section, a beat window or explicit occurrences.

## Observations

`analysis_run` runs one method on one scope of one revision and returns an Observation (`tools/intelligence_contracts.py`). Its identity is a digest of the owning project, method and version, the method's implementation digest, scope, parameters, knowledge digests and the facet digests the method reads. Identical inputs return the cached record (`studio:.cache/mia/observations/`). `analysis_pin` retains it immutably as project Review evidence (`Review/Analysis/`), and `analysis_evidence` lists retained Observations with their currency without recomputing anything.

### Implementation identity

The implementation digest (`tools/analysis.py`, `implementation`) hashes a *declared* set of source files and runtime versions: the shared analysis, musical view and music-theory modules for every method, `analysis_symbolic.py` for motif discovery, and the `librosa`, `numpy` and `scipy` versions for acoustic methods. It is recorded in the identity and in the Observation's `dependencies.implementation`.

It is a declared set, not proof of every transitive dependency. A change elsewhere that changes a method's output (another helper module, a dependency not listed, data files) must either add that file to the declared set or raise the method's version. Both are reviewed as part of the change.

Consequences:

- A corrected implementation changes the identity, so ordinary analysis never serves a result cached by earlier code; it computes a new Observation.
- Retained Observations are never rewritten. Under changed code they are reported as `stale` with `changed: ["implementation"]`: valid historical evidence of the earlier code, not a current result.
- Records written before implementation digests existed stay readable. When all other inputs still match, their currency is `unverified`, because whether the current code would give the same result cannot be checked; a changed facet or knowledge digest still makes them `stale`.

**Currency** is layered. `analysis_inspect` and `analysis_evidence` compare the method version, implementation digest, facet and knowledge digests with the current state and report `current`, `stale` (with what changed: `method_version`, `implementation`, a knowledge collection or the facets), `unverified` (a record without an implementation digest whose other inputs match) or `unresolved` (the selection no longer exists). A new revision that does not touch the inputs leaves a result current.

**Category** is semantic: `authored` (asserted by a person), `measured` (read from audio by a declared estimator), `derived` (a deterministic consequence of authored data), `estimated` (a ranked hypothesis about authored data), `interpretation` (stored judgement; Mia never computes one), `proposal` and `decision`.

**Status** separates valid answers from non-answers: `ok` and the valid negative `no_qualifying_result`, versus `not_applicable`, `insufficient_evidence`, `ambiguous`, `unsupported` and `unavailable` (the method could not run, for example without a render of this revision). A missing render is never reported as a negative result.

**Scores** are never probabilities. Each estimated method documents what its score means and what it may be compared with, normally only candidates within one Observation.

### Methods

| Method | Category | Level | Question |
|---|---|---|---|
| `pitch-class-distribution` | derived | meso | Duration-weighted and counted pitch-class content |
| `key-candidates` | estimated | meso | Ranked major and minor keys by profile correlation |
| `chord-candidates` | estimated | meso | Ranked root and quality templates per span |
| `harmony-comparison` | estimated | meso | Authored harmony labels against chord estimates of the sounding material |
| `harmonic-rhythm` | derived | macro | Where and how often authored harmony changes |
| `melodic-intervals` | derived | micro | Successive intervals, contour, steps and leaps |
| `register` | derived | micro | Range, median and octave distribution |
| `rhythm-profile` | derived | micro | Durations, inter-onset intervals, metric positions, syncopation |
| `dynamics` | derived | micro | Authored velocity range per Track and section |
| `section-profile` | derived | macro | Activity, density, texture and register per section |
| `section-similarity` | derived | macro | Pairwise section similarity with each component reported |
| `motif-recurrence` | derived | meso | Where selected material recurs (point-set matching) |
| `motif-discovery` | estimated | meso | Repeated compact point patterns per Track (windowed SIA) |
| `realization` | measured | acoustic | How a render of the same revision realizes pitch and onsets |
| `motif-development` | derived | meso | Sequences, fragments, expansions, contractions, interval substitutions and embellished statements of a motif (0.11) |
| `section-contrast` | estimated | macro | Changes of density, register, texture, instrumentation and harmonic rhythm between sections, each separately (0.11) |
| `harmonic-function` | estimated | meso | Roman numerals and tonic, predominant or dominant function in a given or estimated key, with modulation candidates (0.11) |
| `cadence-candidates` | estimated | macro | Authentic, half, plagal and deceptive cadence candidates at phrase ends (0.11) |
| `voice-leading` | derived | micro | Motion types, common tones and differences from voice-leading conventions between monophonic Tracks (0.11) |
| `voice-leading-inferred` | estimated | micro | The same with voices inferred from polyphonic Tracks of constant texture (0.11) |
| `pitch-contour` | measured | acoustic | f0 over time, voicing, range and tuning offset of an audio subject (0.11) |
| `note-candidates` | estimated | acoustic | Candidate notes and transitions of monophonic audio (0.11) |
| `onsets` | measured | acoustic | Onset times, strengths and density of an audio subject (0.11) |
| `tempo-candidates` | estimated | acoustic | Ranked tempo candidates with metrical relations and beat candidates (0.11) |
| `tonal-candidates` | estimated | acoustic | Pitch-class distribution, key readings and optional chord candidates of audio (0.11) |

`analysis_methods` returns each method's parameters schema, inputs, knowledge and applicability. Tonal methods exclude triggers and Tracks authored as unpitched. Tracks without authored pitchedness are included with a recorded assumption unless `unknown_pitchedness` is `exclude`.

### Motif recurrence

The query is a set of occurrences. Matches are classified in priority order: exact, transposed, diatonic transposition (only with an explicit scale context), register displacement, augmentation or diminution, order-preserving rhythmic variation, and partial (at least 75 % of the points and at least `minimum_points`). Each match reports its occurrences, whether it overlaps the query, and how it is reused: `structural-reuse` (the same Pattern revision placed again), `same-pattern-family` or `independent`. Trivial queries are flagged and large searches are truncated explicitly.

## Annotations and track context

Two additive v2 fields hold authored musical assertions. Both are omitted when empty, so unchanged projects keep their exact bytes, and neither affects rendering.

- `track_context`: per Track, `roles` (melody, bass, harmony, percussion and others) and `pitchedness` (`pitched`, `unpitched`, `mixed`, `unknown`) as separate facts. Set with `track_context_set`.
- `annotations`: kinds `key`, `chord`, `motif`, `phrase`, `cadence`, `form` and `comment`. A target cites occurrences, a Pattern revision, a beat span or a section. Provenance is `human`, `accepted-observation` (a person adopting an Observation, which keeps its ID), `legacy-migration` `agent` (an assertion an agent recorded, with the agent's name and optionally the Observation it came from) or, since 0.11, `proposal` (written by an applied Proposal, naming it; only that Proposal's application can write it). `annotation_add` requires the caller to state the source; nothing is assumed. An `agent` assertion is never a human decision, and `annotation_edit` cannot change attribution: a person who adopts an agent's assertion adds their own annotation. The source is stated by the caller and is not authenticated. Edit with `annotation_add`, `annotation_edit` and `annotation_remove`.
- `annotation_status` reports each annotation with its attribution and one of four states: `current` (the cited material exists and is placed as cited), `historical` (a cited Pattern revision still exists but no current Clip places it; a valid reference, not an error), `changed` (cited occurrences changed pitch or timing since they were asserted) and `unresolved` (cited material no longer exists). Review lists them.

An annotation cites material and never copies it. Occurrence targets store a fingerprint when asserted. `annotation_status` reports each annotation as `current`, `changed` (the cited material's pitch or timing changed) or `unresolved` (cited material no longer exists). Mia never retargets an annotation; the author reconfirms, edits or removes it.

Tonal methods state every exclusion as an assumption: trigger events, Tracks authored as unpitched, undeclared Tracks when `unknown_pitchedness` is `exclude`, Tracks excluded by parameter, and Audio Clips, which are recorded audio and never part of symbolic analysis. Running a method with `unknown_pitchedness` `include` and `exclude` gives two separate Observations to compare. Nothing is inferred from Track or instrument names.

Legacy `key` and `harmony` text stays readable and unchanged. `annotation_migrate_legacy` previews typed annotations with a token and applies them only with that token, in one revision. Labels that do not parse are reported and kept as text. Legacy harmony has no timing, so each label is given an equal span and that assumption is recorded on every migrated annotation. `harmony-comparison` on legacy labels reports `insufficient_evidence` when the equal spans do not fall on whole bars, since the labels then probably summarise the progression rather than follow it.

## Atomic edits

- `pattern_derive` creates a new revision of a Pattern family (`mode: revision`) or an independent Pattern (`mode: family`) from a complete event list, preserving Event identities that survive.
- The semantic diff compares a new Pattern revision with the revision its re-pinned Clips played before, not with an unrelated later revision.
- `composition_apply` runs up to 64 steps of the existing editing operations as one transaction: one revision, one undo entry, one semantic diff. A step can reference a field returned by an earlier step with `{"$ref": [step, "field"]}`. With `identity_seed`, new identities are deterministic, which lets a dry run predict the exact result.

## Proposals

A Proposal is an inert, immutable record of alternatives for selected Pattern notes. `proposal_generate` applies bounded transformations (chromatic and diatonic transposition, chromatic and diatonic inversion, retrograde, augmentation, diminution, rhythmic displacement, and chains of up to four), checks constraints (scale, key range, register shift, span, event count, duration), and computes each offered alternative's exact predicted diff and revision with a dry run. Excluded alternatives keep their reason, stated in musical terms. The record also checks the original selection against the same constraints; when the original itself fails one, the Proposal says so, because alternatives that keep its pitches then fail it too. The rationale states that Mia makes no claim that any alternative is better.

Storage is project-owned and private: `Experiments/Proposals/<id>/proposal.json` (written once), `decisions/` (append-only), and `intents/`. The Proposal ID is a digest of the source revision and the request, so repeating a request returns the same Proposal.

- **Preview.** `proposal_preview` renders an alternative or the original in a separate process, in a detached copy of the workspace under `studio:.cache/mia/proposal-previews/`. Project Assets, retained vocal takes (`History/VocalTakes`) and Shared are hard-linked into the copy. The project is never touched.
- **Apply.** `proposal_apply` requires the exact current revision, an offered alternative and a decision naming who decided and through which channel (`browser`, `cli`, `agent`). An agent cannot mark a decision as human-confirmed. The apply writes an intent, runs the predicted batch, verifies that the actual diff and revision equal the prediction, and records the decision. A Proposal is applied at most once.
- **Recovery.** If a process stops between commit and decision, the next access records the decision as recovered when the expected revision exists, and as abandoned otherwise.
- **Staleness.** A Proposal whose source revision is no longer current is stale and cannot be applied. Applied content is recognized by its authored digest, so undo followed by redo shows it as current again.
- **Channel and transport.** The decision's channel must match the transport that actually carried the request: `browser` only through the loopback UI, `cli` only through `./music mia` (or in-process Core calls), and `agent` through any. The UI asks for a named decider and an explicit confirmation before Apply; the CLI and the operation description state which decision is required. An agent cannot mark a decision as human-confirmed.
- **Authentication.** Decisions are local, self-reported attestations. Each record keeps the claimed identity (`identity: claimed, not verified`), the channel, the observed transport and `authentication: none: local, self-reported attestation`. This is not cryptographic proof of who decided, and Mia does not add an authentication system. Undo and redo never remove a decision.
- **Preview storage.** A preview renders a whole detached project; on the synthetic fixture one alternative retains about 66 MB, and on full-length studies one preview set can retain several hundred megabytes to more than 1.5 GB, almost all of it stems and intermediate mixes. Compaction keeps roughly a tenth. Nothing is removed automatically. `proposal_preview_storage` reports consumption per Proposal and alternative, the cache budget (2 GiB by default, `MIA_PREVIEW_BUDGET_MIB`), and which previews are still referenced: running previews, previews of open and current Proposals, and the applied alternative and original of an applied Proposal (decision evidence). `proposal_preview_prune` lists, and with `confirm` removes, either unreferenced previews (stale, rejected or withdrawn Proposals, unchosen alternatives, failed renders, Proposals that no longer exist) or only the intermediate render files of rendered previews, keeping the listening audio and Review reports. Above the budget a new preview is refused with the reclaimable amounts; an existing preview is still served. A rendered original is reused by hard link for every Proposal from the same source revision.

## Acoustic realization

`realization` compares the score with one render of the same revision. If no finished render is bound to that exact revision, the result is `unavailable` with the reason, naming any named render runs that are bound to it; it is never a negative finding.

- **Pitch** (monophonic pitched Tracks): pYIN voicing with YIN f0 in a window per note, guarded by 40 ms after the attack and 120 ms after the previous note's release, with a 60 ms minimum. Deviation is reported in cents against 12-TET at A4 = 440 Hz, after subtracting the estimator's own deviation measured on a pure tone at the same frequency.
- **Onsets** (triggers and unpitched Tracks): spectral-flux onset detection with a 50 ms tolerance. Per-event offsets are raw. The estimator's latency, measured on impulses, is reported beside them and subtracted only in a separately named summary value. An onset beyond the tolerance is not matched, but the nearest unclaimed acoustic onset within 250 ms is reported, and the summary warns when most onsets have one, so a systematic offset larger than the tolerance is not mistaken for missed detections.
- **Pitch calibration** is the estimator's deviation on a pure tone at the intended frequency, never at the measured one, so it cannot absorb a real detuning. For low notes it is several cents (about 7 cents at D2 with the default frames); `raw_cents`, `estimator_bias_cents` and `deviation_cents` are all reported.
- **Octave ambiguity**: an estimate within 50 cents of a whole number of octaves from the intended pitch is reported as `octave-ambiguous`, not as a deviation, because single-f0 estimators lock onto harmonics and subharmonics.
- **Sections**: RMS energy per section.
- Skips are explicit: vocal Tracks, polyphonic material for pitch, mixed or unpitched Tracks for pitch, and missing stems. Tempo is the authored tempo; none is estimated from audio.

## Extended Intelligence (0.11)

0.11 widens what Mia can read and offer while keeping the Observation and Proposal architecture. The approved decisions: no new dependency; additive Observation `subject` and score `kind`; transcription is a Proposal with three kinds of alternative and never changes the project tempo; a new annotation provenance `proposal`; musical-time changes deferred.

- **Audio subjects.** An audio method reads one `subject` instead of a musical scope: a registered project asset (`asset`, with its expected checksum), a retained vocal take (`vocal-take`) or a file of a finished render (`render`, with the run and a manifest-relative path such as `Stems/<track>.wav`), optionally a frame interval and a channel. `tools/audio_subjects.py` verifies the checksum against the asset registry or render manifest, refuses a render file that the render did not write itself (its manifest lists such leftovers of earlier renders in `outputs` but not in `written`), and records the file checksum and the decoded-PCM identity of the interval. Currency follows the audio, not the score: a changed or missing file makes the Observation `stale` or `unresolved`, and a score edit does not.
- **Acoustic methods** (`tools/analysis_audio.py`, 22.05 kHz analysis): `pitch-contour` (pYIN), `note-candidates` (Viterbi over semitone states with a rest state; a repeated note splits only at a re-attack whose level dips below 0.85 of its recent level and rises again, at least 60 ms into the note; a note's onset is the earliest acoustic onset reaching half the strength of the strongest within 60 ms of its pitch evidence, never reaching back to the previous note's attack), `onsets` (spectral flux; `minimum_interval_seconds` controls the shortest spacing), `tempo-candidates` (onset-autocorrelation candidates with metrical relations; a candidate is consistent when it or its simplest subdivision explains the onsets beyond chance, against a threshold calibrated on random onset times; ambiguity between metrical levels is reported, not resolved, and unrelated competing pulses make the result `ambiguous` without a beat grid) and `tonal-candidates` (CQT chroma with the 0.7 key profiles). Estimates are hypotheses; none changes a project.
- **Qualification on Mia's own renders.** `tests/test_render_qualification.py` renders an original legato phrase through the production pipeline and uses the authored score as reference: all 14 pitches recovered, note onsets within 30 ms, the project tempo among the top tempo candidates and C major among the top two key readings. Measured limit on that material: each settling attack also gives a second spectral-flux peak 45–110 ms later at the default spacing; a 120 ms minimum interval removes them. This qualifies the measurement chain on easy synthetic material, not transcription of recorded performances.
- **Robustness corrections** (after 0.11; `pitch-contour` and `note-candidates` version 2, `tempo-candidates` version 2). Low register: material whose voiced median lies below F2 (87.3 Hz) is analysed again with a 186 ms window, because pYIN's voicing probability falls with pitch at the 93 ms window; `fmin_hz` defaults to 30 Hz (B0); the applicability gate is the duration-weighted voicing of the note candidates, so rests and tails no longer count against a sparse bass (the old voiced-frame mean is reported as `voiced_frame_voicing_probability`). Frames below -90 dBFS are never voiced, and candidates more than 20 dB below the loud notes (release and reverb tails) are listed as `quiet_candidates` rather than offered; with less than 1 s of note time the gate uses the lower of the note and voiced-frame readings. Octave: a note whose fundamental lies more than 30 dB below its harmonics 2 to 4 carries `octave_uncertain` with the octave above as `alternative_pitch_midi`; the estimate is kept and transcription Proposals list such notes. Tempo: grid support is reported but no longer required, because the correct grid of composed parts with rests and long notes often has under half its positions occupied; onsets within 90 ms count once for the pulse; quadruple and quarter count as metrical relatives. Original synthetic development and qualification fixtures (`tests/robustness_fixtures.py`, `tests/robustness_report.py`) keep tuning separate from acceptance. Known limits: notes shorter than about 110 ms below F2 lose voicing evidence; a missing fundamental is marked uncertain even where listeners hear the written octave; dense sixteenths at fast tempi still abstain; about one in nine short (14-note) rubato excerpts yields a consistent pulse; a dotted-quarter (2:3) pulse can lead and is then offered with a beat grid, flagged only as metrical ambiguity.
- **Transcription** (`transcription_proposal_generate`): a `note-candidates` Observation becomes an inert Proposal with up to three kinds of alternative: `measured` (every note at its measured time at the interpretation tempo), `quantized-<grid>` (grids 1/4, 1/8, 1/16, 1/8T, 1/16T, spelled as identifiers such as `quantized-1-16t`, each Event's displacement listed) and `performed-<grid>` (the quantized Pattern plus a new named Performance whose `timing.onset` and `timing.gate` directives restore the measured timing; corrections outside a directive's bounds are listed, never clamped). Each adds a new Track. The interpretation tempo converts seconds to beats; the project tempo is unchanged. Notes that would start after the end of the arrangement (a render tail, a longer recording) are listed in `outside_arrangement` and not written; the arrangement is never lengthened. The performed alternative adds its directives in one `directives_add` step, so a long phrase keeps it. The record lists its limits: constant tempo and 4/4, monophonic only, no pitch bends, no measured velocity.
- **Functional harmony** (`tools/analysis_harmony.py`): `harmonic-function` reads `chord-candidates` (version 3: extended vocabulary and inversions) as Roman numerals in a given or estimated key; a chord the collection does not list is `unexplained`, not wrong. When a candidate's third does not sound (an open fifth, a seventh chord without its third), every entry on that root with the same other tones is a reading, marked `third: absent`, so no major or minor quality is asserted. Local key windows are modulation candidates. `cadence-candidates` finds listed cadence patterns at phrase ends (section ends, the end of scope and an optional phrase grid; Mia does not detect phrases). `voice-leading` compares authored voices with the conventions collection and calls each finding a difference from convention.
- **Development** (`tools/analysis_development.py`): `motif-development` relates a motif to its sequences, fragments, expansions and contractions, interval substitutions and embellishments (which must keep the structural onsets); `section-contrast` reports each factor of change separately and computes no tension score.
- **Creative Proposals** (`tools/creative_proposals.py`): `harmonization_proposal_generate` searches progressions for a placed melody over the functions collection (span fit, transition cost from the preferences heuristic, an ending on the tonic), voices them below the melody with minimal motion, lists non-chord tones, places the accompaniment at every Clip of the melody and offers up to four alternatives that differ in at least a quarter of their spans. `bass_line_proposal_generate` writes one line per style (sustained root, root and fifth, inversion-led, approach tones, arpeggio, pedal and a rhythm taken from a percussion Track) from chord annotations, a harmonization alternative or an Observation, with instrument-range checks. `creative_proposal_styles` lists styles, complexities and constraints.
- **Creative constraints** (`tools/creative_constraints.py`, `CreativeConstraints` contract): hard constraints (scale, key range, register shift, span, event count, duration, density and `preserve` of Tracks, melody or rhythm checked against the predicted manifest) exclude an alternative with the reason; named preferences are bounded weights from 0 to 10. When no alternative meets every hard constraint the Proposal names the conflicting ones; nothing is relaxed.
- **Proposal provenance.** Annotations written by an applied Proposal carry `provenance: {source: "proposal", proposal: <id>}`. Core refuses that source outside the application of that exact Proposal, so it cannot be forged.
- **Discovery.** `operation_describe` reports each operation's resources (inline or worker, bound, cost) and documented failure kinds. `operation_search` resolves common names (BPM, detect key, audio to MIDI, pitch tracking, LUFS, onset detection and others) to the canonical operation and method, then falls back to purpose words.
- **Costs** (cloud CPU, 4 cores, fallback environment, 60 s of synthetic monophonic audio): `pitch-contour` 4.5 s, `note-candidates` 3.6 s, `onsets` 0.2 s, `tempo-candidates` 0.7 s, `tonal-candidates` 0.2 s, peak memory about 550 MB. Pitch methods dominate; the interval limit is 3600 s.

## Studio

Musical Intelligence adds no navigation destination. In Studio:

- The inspector has an **Understanding** disclosure for the selected Clip, Pattern, Track, section or project. It runs key candidates, register, melodic intervals and rhythm profile on that scope, and shows category, status, score meaning, assumptions and evidence, the source revision, and currency. A result from an earlier revision offers a currency check.
- The Editor adds Understanding for the selected Pattern placement, **Find related material** (motif recurrence of the placed Pattern), and **Alternatives**: original and each alternative as a pitch-time plot, rationale, constraint results, predicted change, a detached audio preview, and Apply or Reject with a named decider and explicit confirmation.
- The arrangement can show related passages as an overlay row. It is off by default and shows only results computed from the current revision.
- The inspector's results offer **Keep as evidence** (`analysis_pin`).
- Since 0.11 Understanding also runs `harmonic-function`, `cadence-candidates` and `voice-leading`. The Editor adds **Harmonize and bass line**: Harmonize… for a placed melody, and Bass line… from chord annotations or an offered harmonization alternative, each with progression, non-chord tones, style, range, constraints, predicted change, detached preview and the same explicit decision.
- Sample Lab adds **Analysis** of the selected interval: a pitch-time plot with the measured contour solid, note candidates hollow and dashed, measured onset ticks and estimated beat candidates, plus tempo and key candidate lists with category, status and assumptions. **Transcribe…** generates a transcription Proposal from the note candidates with an Instrument, an interpretation tempo (the project tempo or a consistent tempo candidate), a start beat and grids, and shows its alternatives with displacements, predicted change, preview and the decision form.
- Review has a **Realization** panel that names the score revision and the render revision, a **Retained analysis evidence** list (`analysis_evidence`) that shows each kept Observation's source revision and explicit currency (current, historical evidence, unverified or unresolved), and a **Preview storage** panel that reports cache use against its budget and what pruning could reclaim. Pruning itself stays an explicit, confirmed Core operation.

## Privacy and retention

Observations, Proposals, decisions and previews of a private project stay in that project or in the ignored studio cache. They are not part of public commits. Public tests use only the original synthetic `MI-SYNTH` fixture in `tests/mi_support.py`. Private evaluation findings are retained outside the public source history.

## Verification

- `tests/test_musical_intelligence.py`, `test_symbolic_analysis.py`, `test_transactions.py`, `test_transaction_integrity.py`, `test_track_applicability.py`, `test_proposals.py`, `test_preview_storage.py`, `test_observation_currency.py` and `test_realization.py` cover the registry and contracts, view identity, every method on planted ground truth, staleness, annotations, Track context on mixed material, atomic batches, concurrent writers, undo bounds, proposal decisions and recovery, preview storage, and realization against deliberately detuned and delayed renders, including offsets beyond the tolerance, and implementation currency (cache invalidation, helper-module changes, retained and pre-digest records).
- Hosted CPU CI runs these modules in their own step and fails on any skip, so they never depend on optional oracles.
- `tests/browser/verify-understanding.cjs` drives Studio on a disposable `MI-SYNTH` workspace at 1280 × 720, 1920 × 1080 and 2560 × 1440, including a detached preview rendered through the subprocess path.
- `mir_eval` cross-checks are test-only and skip when it is absent; it is never imported by the runtime.
- 0.11: `test_extended_contracts.py`, `test_acoustic_intelligence.py` (held-out synthetic material for every acoustic method), `test_render_qualification.py`, `test_transcription.py`, `test_compositional_intelligence.py` and `test_creative_intelligence.py`; `tests/browser/verify-extended.cjs` drives Understanding, Harmonize, Bass line, Sample Lab analysis and a transcription decision on a disposable `MI-SYNTH` workspace.

## Rendering guarantees after an edit

Three guarantees are distinct and are stated separately:

1. **Unrelated authored material is preserved.** An edit changes only the material it names; the Core verifies this on the score, and semantic diffs report it. This holds.
2. **Identical creative states reproduce.** Rendering the same revision with the same inputs gives the same audio. This holds for the reference projects examined; see the voice-stealing caveat below.
3. **Acoustic locality is not guaranteed.** A stateful synthesizer can sound different after an edit elsewhere on the same Track. In a private qualification study, an early edit changed a later passage of a polyphonic Faust instrument on the same Track, while the other stems stayed bit-identical.

A controlled comparison against 0.6.0-alpha on disposable copies of that project found identical stems in both versions for both states, so 0.7.0-alpha introduced no rendering change and the effect is pre-existing. Replacing only the instrument's free-running oscillators with phase reset at each note-on confined the difference to the edited notes and their release, and synthetic probes reproduced this: with phase reset the later passage stayed identical in all 24 cases; with free-running phase a pitch edit changed later notes even after a 30-second gap, and a timing-only edit did not. The cause is legitimate synthesizer state: each pooled voice carries its oscillator phase from note to note. With a single voice under heavy voice stealing, repeated renders of identical input were not always byte-identical in synthetic probes; this is a separate open question. Declared per-note phase behaviour, the voice-stealing investigation and an optional per-stem locality report are proposed as follow-up work; none changes the Faust execution architecture in this release.

## Resources

- The preview cache has a 2 GiB budget (`MIA_PREVIEW_BUDGET_MIB`). `proposal_preview_storage` inspects it; `proposal_preview_prune` removes only unreferenced previews or intermediate files, and only with `confirm`. Nothing is evicted automatically; above the budget a new preview is refused with what pruning could reclaim. Identical previews are reused.
- Each preview renders the whole project in a detached copy, so its time and disk cost grow with the project: tens of seconds and tens of megabytes for a short synthetic project, more for a long arrangement. Partial previews of the changed region are a future opportunity.
- Stem monitoring keeps its 256 MiB decoded-audio budget.

## Known limitations

- Acoustic estimation of recordings (0.11) is monophonic for pitch and notes, assumes a steady pulse for tempo and Western tonal profiles for key; it is qualified on synthetic material and Mia's own renders, not on a corpus of recorded performances.
- Transcription assumes constant tempo and 4/4 and writes no pitch bends or measured velocity.
- Polyphonic pitch realization and vocal realization remain unsupported.
- Western tonal assumptions limit some analytical methods. Key and chord results are interpretations within that tradition; the private eight-project evaluation is not a general accuracy benchmark, and Proposal alternatives are not ranked or claimed to be better.
- Undeclared pitchedness requires an explicit analytical assumption: a Track without declared pitchedness is treated as pitched, the assumption is shown, and `unknown_pitchedness: exclude` or authored Track context avoids it.
- Harmonization follows one tradition's functions and a stylistic heuristic for progressions; it does not model style, melody-harmony interaction beyond chord tones, or voice-leading beyond nearest motion. Bass-line styles are rule-based.
- Full-project preview rendering remains resource-intensive.
- Acoustic locality is not guaranteed for stateful synthesis (see above).
- Equal-pitch overlap handling remains a separate composition architecture limitation: MIDI note-off and the sampler are addressed by key only, so affected v1 scores stay read-only; see [equal-key overlap](equal-key-overlap.md).
- Human decision identity is not cryptographically authenticated; the decider name and annotation source are stated by the caller.
- Most legacy operations remain discoverable but untyped.
- The implementation digest covers a declared set of modules and runtime versions, not every transitive dependency; other output-changing changes must raise the method version.
- General tempo maps and non-4/4 meters remain unsupported.
- Neural source separation and advanced beat warping remain deferred.
- Native editable Ardour Audio Clip regions remain deferred.
- Screen-reader and physical-device qualification remain open.
- Artistic listening and acceptance remain human responsibilities.
- The synthesis, voice, attribution and licensing restrictions documented for earlier releases remain in force; see [voice licensing](../governance/voice-licensing.md).

## Deferred

Language-model interpretation, polyphonic transcription, tempo maps and Musical Time (deferred by decision in 0.11), non-4/4 meter, pitch spelling, and promotion of Patterns or annotations to Shared remain future work. Performance timing is still baked into authored beats.
