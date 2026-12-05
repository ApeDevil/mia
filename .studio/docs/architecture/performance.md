# Performances: musical expression without changing the score

Status: Mia 0.9 Musical Expression. Core in `tools/performance.py`, `tools/performance_ops.py`, `tools/timemap.py`,
`tools/capabilities.py`, `tools/vocal_expression.py` and `tools/performance_proposals.py`; Studio in
`mia-ui/performance-ui.js`.

## Ontology

A **Performance** is a named, authored interpretation of unchanged composition material. It is part of the v2
manifest (`performances`, `selected_performance`), so it shares the exact-revision transactions, History, undo
and redo of the composition. It contains no notes. It holds sparse, typed **directives**. Each directive names a
**target** by identities the composition already has and one **parameter** from a versioned registry.

| Term | Meaning |
| --- | --- |
| Neutral | No Performance selected. The authored Events play exactly as written: their beats, gates and velocities are the baseline, never described as quantized notation. |
| Directive | `{id, target, parameter, value, provenance, note?}`. Provenance is `human`, `agent` (with its name) or `proposal` (citing the Proposal). |
| Target | `pattern-event` (a Pattern revision's Event in every placement), `section`, `span`, `clip`, `occurrence` (one Event in one Clip), `vocal-phrase`, `vocal-note`. |
| Performed occurrence | One authored Event in one Clip after the selected Performance: beat, gate, onset milliseconds, velocity, articulation, keyswitch and execution lane. |
| Realization outcome | `applied`, `approximated`, `unsupported`, `unresolved`, `unqualified` or `invalid`, with reasons. |

Dependencies run one way: composition → Performance → capabilities → execution (engine notes, gain envelopes,
sung expression) → render. Analysis, Proposals and Studio read the same projection (`perform`).

## Resolution and combination

Directives resolve per occurrence in this order, and within one level in list order:

    authored Event → pattern-event → section → span → clip → occurrence

| Parameter | Targets | Combination | Realization |
| --- | --- | --- | --- |
| `timing.onset` | all | beats and milliseconds add separately | sample resolution (instrumental); 480-tick grid (sung) |
| `timing.gate` | all | factors multiply | moves note-off; a melisma stays joined |
| `dynamics.level` | instrumental | the last mark replaces the authored velocity; dB and velocity steps add | marks are fixed velocities (ppp 16 … fff 127); dB go through the Instrument's velocity law and are approximated |
| `dynamics.curve` | clip, span, section, vocal | dB add where curves overlap | instrumental: gain before Track effects; sung: USTX `dyn` |
| `articulation` | instrumental | most specific, then latest | keyswitch when declared and present, else a declared gate and level fallback (approximated) |
| `vocal.breathiness`, `vocal.tension` | vocal | amounts add | USTX `brec`, `tenc` |
| `pitch.vibrato` | vocal, instrumental | most specific, then latest | OpenUtau note vibrato; per-note pitch deviation on a native Graph Instrument that reads Note pitch |
| `pitch.bend` | instrumental | cents add | per-note curve (beats from the note start) on a native Graph Instrument that reads Note pitch |
| `expression.curve` | instrumental | most specific replaces | per-note 0–1 curve on a native Graph Instrument that reads Note expression |

`performance_parameters` returns the registry with each schema, range, unit, interpolation and realization text.
No value is clamped silently: a clamp is reported as an approximation, and an impossible timing (before the
arrangement, after the tail, overlapping sung notes, a broken melisma) is reported as invalid. A transaction
that would leave any touched Performance unrealizable is refused, so a written Performance always renders.

## Identity contracts

`project_identity` reports separate digests: `composition` (musical material), `production` (mix and
mastering), `instrumentation` (Instruments, Voices, retained takes), `context` (titles, annotations, names) and
one digest per Performance. Presentation (Track colours) stays outside every digest.

`render_dependency` is the digest of exactly what one render depends on: the composition, production and
instrumentation digests, the selected Performance's identity and its resolved performed digest. Consequences:

- Editing an inactive Performance never makes the current render outdated.
- Two Performances that resolve to the same performed stream share a resolved digest but keep distinct identities.
- A Performance without effective directives resolves to the neutral digest of the same material.
- Historical render manifests are never reserialized; a manifest without the identity field keeps the earlier
  source-checksum rule.

The Studio transport keeps the listening position when the source digest matches, or when only the Performance
changed and the composition digest matches, so two interpretations can be compared at one point.

## Lifecycle

- Occurrence directives record the Pattern revision their Clip played when authored. If the Clip later plays
  another revision, the directive is reported `changed` and is not applied until it is reconfirmed explicitly.
  Revision-pinned directives are never migrated silently.
- A directive whose target no longer exists is kept in the Performance and reported `unresolved`.
- Duplicating a Clip or making it independent (`clip_unique`) copies its directives only on request
  (`copy_performance`), with Event identities remapped for the independent Pattern.
- Performance edits are revisions: undo restores a removed Performance with its directives.
- MP-001 stays on its read-only v1 architecture; v1 projects refuse Performances.

## Time

`TimeMap` is the single beat-to-time conversion with explicit rounding at each boundary: `float_round`
(sfizz events and vocal placement), `decimal_half_up` (Audio Clips), `engine_frame` (DawDreamer scheduling,
floor at the block grid) and MIDI ticks. Beat offsets are applied before the beats-to-seconds conversion and
scale with tempo; millisecond offsets are applied after it and do not. The neutral path reproduces every
historical boundary exactly (`test_time_map_reproduces_every_historical_boundary`).

## Capabilities

`capabilities` separates what the engine can do, what the Instrument or Voice definition provides, and what
Mia has qualified. sfizz reports keyswitches read from the SFZ, its velocity law (`amp_veltrack`) and
high-resolution velocity; Faust reports declared parameters and a linear gain law only where the DSP declares
`gain`; Surge reports velocity only; DiffSinger reports timing, dyn, breath, tension and vibrato with the
voicebank's declared embeddings. A directive the target cannot realize is reported, never dropped.

## Execution lanes

Equal-key overlap (two notes on one key that sound at once) is allowed only where the Instrument engine
realizes independent lanes (`sfizz`, `faust`), at most 8 lanes per Track, or plays every note as its own voice
(native Graph Instruments, without lanes or a lane limit). Each lane is an independent
instance; lanes are summed before Track effects, so effects are not duplicated per lane. A Faust Instrument's
voice budget is shared across its lanes. MIDI export writes each lane to its own track and channel (skipping the
drum channel) and reports when more than 16 tracks must share channels. Engines without lanes refuse such a Performance and name the directives that caused it.

## Level curves

`dynamics.curve` points are `{beat, db}` relative to the target start, `db` −36..12, 1–64 points. Inside the
target the curve is linear in dB and held before the first and after the last point; outside it is 0 dB, with a
10 ms ramp at each target boundary. Overlapping curves add in dB. The envelope is applied after the Instrument
and before Track effects, so reverb follows it; it changes level only, not velocity layers or timbre, and it is
not exported to MIDI (the compile report says so). The rendered response matches the contract to about
0.003 dB (`test_rendered_level_follows_the_curve`: −2.003, −6.003, −10.003 dB measured for −2, −6, −10).

## Sung expression (DiffSinger, Chiaki v1.6)

Vocal directives become renderer input for one phrase: note position, duration and vibrato overrides on the
480-tick grid, and USTX curves. A curve on a phrase is held across the phrase; a curve on a sung note ramps in
and out over 10 ticks. Renderer semantics (OpenUtau 2005b96):

| Curve | Unit and range | Effect in OpenUtau |
| --- | --- | --- |
| `dyn` | 0.1 dB, −239..120 (−240 means silence, so Mia stops at −23.9 dB and reports the limit) | gain after synthesis |
| `brec` | −100..100 | adds amount × 0.12 dB to the predicted breath energy, kept ≤ 0 dB |
| `tenc` | −100..100 | adds amount / 20 to the predicted tension, kept within ±10 |

Measured natively with four renders per case on a synthetic three-note phrase. DiffSinger output varies between
runs (vowel RMS standard deviation about 1.3 dB), so single comparisons are not evidence:

| Case | Vowel level | Share of 4–12 kHz |
| --- | --- | --- |
| neutral | −13.2 ± 1.3 dB | −23.6 ± 3.2 dB |
| breath +60 | −12.4 ± 1.3 dB | −22.9 ± 1.5 dB |
| breath −60 | −16.3 ± 0.9 dB | −25.6 ± 2.7 dB |
| tension +60 | −13.0 ± 0.4 dB | −19.3 ± 1.4 dB |
| tension −60 | −21.5 ± 1.2 dB | −29.7 ± 0.1 dB |

`dyn` ±6 dB measured ±6.2 dB; a 60-cent vibrato measured about 110 cents between the 5th and 95th pitch
percentiles where the neutral note measured 0. Tension is a strong timbral control (negative tension is darker
and markedly quieter); breath increases are small against run-to-run variation, decreases are measurable. A
moved onset moves the note; the consonant keeps its own lead before the note, as DiffSinger places it.

**Retained takes.** A retained take is immutable evidence of one *effective synthesis intent*: the voice,
words, notes and sung expression Mia computes for the phrase (`performance_intent`). A phrase without effective
expression keeps its written intent, so its take is the phrase's own `retained_take`. Since 0.10 a take sung
under a Performance can be retained too (`vocal_take_retain`, or audition with retain); retaining never selects.
Its metadata records provenance evidence: the phrase and, when expressive, the Performance and directive
identities it was sung with. Selecting (`vocal_take_select`) is an exact-revision transaction keyed by the
intent Mia computes; a client never supplies an intent. The neutral intent keeps its single authority, the
phrase's `retained_take`; every other intent is a `take_selections` entry `{phrase, intent, take}` in the v2
manifest. Performances that sing a phrase identically share its take. `vocal_take_unselect` stops using a take
for the current intent and keeps every file. Changing the sung expression leaves the selection and the files in
place: the take becomes historical for the phrase and resolves again when the expression returns. Removing a
Performance never deletes audio. Undo and redo restore selection state as new validated revisions. Unrelated
instrumental, Production or presentation edits do not change a phrase's intent, so they keep its take. Only
DiffSinger realizes sung expression; on eSpeak NG and Piper voices vocal directives are reported unsupported.

## Faust raw-output guard

DawDreamer 0.9.0's polyphonic Faust path can emit one non-repeatable sample when more notes start on the
Instrument's first sounding frame than it has voices. Root cause: the vendored Faust `poly-dsp.h`
`computeLegato` computes `count/2` frames twice, so an odd `count` leaves `fMixBuffer[count-1]` unwritten, and
the buffer is never cleared; the first steal reads uninitialized memory, later steals a stale sample. Faust
fixed this upstream (dfdf3fd712); DawDreamer 0.9.0 vendors an earlier Faust (3c44e5c).

Mia guards on the scheduled engine frames: it refuses such a render and names the fix (more voices, or a later
onset through a Performance). The guard was checked across block sizes against the observed repeatability.
Independently, any raw Instrument output above `RAW_LIMIT` = 64 (+36 dBFS) is refused rather than clipped. That
threshold is an engineering guard, not a loudness rule: the largest legitimate raw peak measured was 12.7 (a
kick with 16 voices at velocity 127). No oscillator phase is reset. A minimal reproduction and a draft upstream
report exist privately and have not been submitted.

## Musical Intelligence

`musical_view` with `performance` attaches the performed record to each occurrence and the Performance's
identity, lanes and gain. Performance facets (`performance.identity`, `performance.timing`,
`performance.dynamics`, `performance.articulation`) are separate from the authored facets, so authored
Observations stay current when only a Performance changes. `performance-timing`, `performance-dynamics` and
`performance-articulation` describe what a Performance does; they make no claim about musical quality.

## Performance Proposals

`performance_proposal_generate` offers fixed styles for a Clip, Section, span or sung phrase
(`performance_proposal_styles`) through the existing Proposal loop: exact source revision, predicted diff and
digest, detached audio previews, attested decisions and at-most-once application. Alternatives only add
Proposal-cited directives to a new or a named Performance and select it; they never create Pattern revisions or
change Clips or Events. Only the Proposal's own apply may write directives that cite it. An alternative the Core
cannot perform (for example pushing the first Clip before the arrangement) is excluded with the Core's reason.
Mia makes no claim that a style suits the music.

## Studio

The Performance selector, create, duplicate, rename and remove sit in the arrangement toolbar. The inspector
shows the directives that reach the selection with their outcomes, an authored-versus-performed comparison for
one placement, contextual authoring (dynamics, timing, articulation and level curves; level, breath, tension,
vibrato and timing on sung phrases), curve point tables, and Proposal suggestions in the Proposal violet. An
optional expression lane under each Track shows performed and authored velocity, onset shifts, articulation
indicators and level curves, or the sung dyn, breath and tension curves. The lane toggle is a local
presentation preference.

## Known limitations

- Expressive take selection is verified with the synthetic DiffSinger test double; the native Chiaki replay on a workstation is still pending.
- Level curves are audio gain only; there is no CC11 or CC7 export of curves.
- Continuous pitch and expression are realized only by native Graph Instruments that read them; every other
  engine reports them unsupported. CC74, pitch-wheel export and Faust parameter automation are not offered.
- Curve editing is a point table; there is no graphical drag editing of curve points.
- No licensed contrasting German male singer is qualified; none was downloaded.
- Native Graph Instruments realize per-note curves at a 32-frame control rate; MIDI export does not carry them.
