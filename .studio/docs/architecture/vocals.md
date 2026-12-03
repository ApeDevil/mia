# Vocal synthesis

The later [German singing and natural speech qualification](vocal-qualification.md) extends this original eSpeak baseline.

Mia owns the performance intent. A Voice represents a performer and renderer selection. A Phrase represents spoken or future sung or whispered delivery, with text, language, a position and duration in beats, and a speech-rate instruction. Multiple Vocal Tracks provide independent performers, panning, gain, EQ, expression and reverb. Ensemble membership can initially be a relationship among tracks. In future singing, syllables align text with stable Event identities from Patterns and Clips. A melisma links one syllable to multiple pitched Events. Backend phoneme sequences and consonant offsets are derived execution information. Synthesized output becomes an independent stem.

A phrase window is an upper bound rather than a request for time stretching. A phrase starts at the authored position, natural synthesis length is preserved, and the remainder is silent. Gaps model rests and breathing space. Windows cannot overlap on the same vocal track. Voices on different tracks can overlap. Text remains plain Unicode with no markup parsing by Mia. Language and performance values are validated before execution. The selected eSpeak adapter only implements speech, speed, register presets and German/English mapping. Whispering, phoneme overrides, vibrato, pitch-contour control, consonant scheduling and singing remain unsupported. Core mix dynamics remain separate from speech expression.

## Engine assessment

| Candidate | Capability and integration | Rights and evidence |
|---|---|---|
| eSpeak NG | Headless CPU formant synthesis with German and English voices. No model download, GPU or ML runtime. Rate and base register are controllable. Constrained synthetic speech is useful for timing and narration tests. Neither exact duration nor MIDI pitch is exposed. | GPL-3.0-or-later software and packaged voice data. Uses the system package with separate upstream notices. No sampled or cloned speaker is used. The workstation runs 1.52.0. [Upstream languages and implementation](https://github.com/espeak-ng/espeak-ng/blob/master/docs/languages.md). |
| Piper | Maintained GPL successor, CPU ONNX TTS and optional accelerator depending on runtime. Headless interfaces exist. German and English depend on the selected model. Length scaling is not exact placement or singing. Voice and model configuration files add provisioning. | Review exact weights and all training ancestry. Upstream identifies permissive retrains and cautions that reused model names can also resolve to restricted versions. No weights selected or downloaded here. [Maintainer's licensing assessment](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/LICENSING.md). |
| Kokoro | 82M-parameter TTS. Its upstream model card documents English and additional languages, but does not establish an approved German voice for this milestone. Upstream Python workflow adds neural inference dependencies. Optional ONNX integration needs independent verification. | Published model card states Apache-2.0. Verify the specific speaker assets, attribution and language support before use. [Upstream model card](https://huggingface.co/hexgrad/Kokoro-82M). |
| OpenVPI DiffSinger | Genuine note-controlled singing, with durations, pitch and phoneme features dependent on the model. Training and native inference tooling have heavier dependencies. Exported models can be rendered on CPU through an ONNX host. | Code and model terms are separate. No specific licensed German singer, phonemizer and headless timing path was qualified together. [Upstream implementation](https://github.com/openvpi/DiffSinger). |
| OpenUtau | Singing host with resamplers and DiffSinger backends. Its DiffSinger path uses CPU by default and documents optional DirectML/CoreML. German and English phonemizers exist for supported banks. Editor workflows do not establish a complete unattended adapter. | Engine, resampler, vocoder and bank can have different licenses. A phonemizer does not confer bank access or distribution rights. No bank installed. [Voicebank requirements](https://github.com/openutau/OpenUtau/wiki/Singer-Settings-and-Requirements), [DiffSinger support](https://github.com/openutau/OpenUtau/wiki/DiffSinger-support), [phonemizers](https://github.com/openutau/OpenUtau/wiki/Phonemizers). |

Candidate RAM, storage, speed, perceived quality and repeatability are unmeasured except for the installed speech backend. Those values depend on the exact voice, runtime and hardware. A claim of production-quality German singing would require a separately acquired and cleared bank, test sentences and sung phrases, controlled timing and pitch, and human pronunciation review.

## Local setup and operation

The instrumental app uses the existing frozen Python environment. On Ubuntu, install the optional `libespeak-ng1` and `espeak-ng-data` packages if they are missing. No native installation is performed by Mia. For a deliberately provisioned alternate installation, point `MIA_ESPEAK_LIBRARY` at its shared library and `MIA_ESPEAK_DATA` at the matching `espeak-ng-data` directory. Both are workstation settings, independent of the project. Record the package version and use the render's digests to compare installations. No engine, data file or model is downloaded by Mia.

```bash
./music mia vocal_capabilities
./music mia composition_inspect '{"project_id":"MY-DRAFT"}'
./music mia voice_add '{"project_id":"MY-DRAFT","revision":"SOURCE_SHA","name":"Narrator","renderer":"espeak-ng","profile":"deep"}'
./music mia vocal_track_add '{"project_id":"MY-DRAFT","revision":"NEW_SHA","name":"Spoken intro","voice":"VOICE_ID","phrases":[{"id":"intro-line","start":1,"duration":8,"language":"de","text":"Guten Morgen aus dem Tonstudio.","words_per_minute":135}]}'
./music render MY-DRAFT --stems --run vocal-review
./music analyze MY-DRAFT --run vocal-review
./music report MY-DRAFT --run vocal-review
```

Create a speech-only v2 draft with `./music project create --id MY-DRAFT --title "Voice draft" --schema-version 2`. Its default four-beat extent is suitable for the shortest test phrases. Longer arrangements require intentional project extent and section setup. For an existing v1 instrumental draft, first use the normal explicit migration preview and confirmation. `vocal_track_edit` takes `track_id` and a `changes` object with allowed mix fields, performer or phrases. Only pass replacement phrase arrays when intending to edit their text or timing. Retain IDs of surviving phrases. `vocal_track_remove` takes `track_id`. These are normal locked, revision-aware composition edits with snapshot history. Select a new Voice on a Vocal Track to change renderer or profile without rewriting its Phrases. The Studio timeline shows authored phrase windows. Editing is via the shared Core/CLI in this milestone. The current browser has no lyrics editor.

The render manifest records phrase position, source text digest, settings, backend version, native rate, library and voice-data hashes, normalized decoded-PCM and WAV hashes, and cache outcome. The optional system voice data is not a licensed third-party neural voicebank. Normalized speech is resampled once to 48 kHz. It enters the existing stereo gain, panning, EQ, reverb, automation, bus mix and mastering stages. No vocal pitch bars are written to MIDI. Vocal lanes are exported as audio when exporting stems or using the existing session path.

Phrase caching depends on text, language, rate, voice profile, renderer/data fingerprints and the resampling version. Moving a phrase or changing mix parameters reuses its source speech. Engine, text and performance setting changes invalidate that key. Defaults remain local, and no path or settings from a project can launch a different executable. WAV bytes can vary with container metadata while decoded PCM remains unchanged. The cache is disposable. The score and renderer provenance can regenerate the intended output.

## Measured workstation benchmark

eSpeak NG 1.52.0, Ubuntu package build 1.52.0+dfsg-5build1. Native 22.05 kHz mono, delivered as 48 kHz float PCM. The installed executable library occupied 511,528 bytes and voice data occupied 24,152,227 bytes. Additional trained model storage was zero. An isolated fresh Python/C worker took about 0.03 s wall time and 18,116 KiB peak RSS. The whole benchmark process including NumPy and SciPy reached 114,368 KiB peak RSS.

| Phrase and mode | Speech length | Elapsed | Real-time factor |
|---|---:|---:|---:|
| German key sentence, first synthesis and conversion | 4.337 s | 0.678 s | 0.156 |
| Same sentence, warm parent, new native worker | 4.337 s | 0.055 s | 0.013 |
| Same sentence, cached PCM | 4.337 s | 0.014 s | 0.003 |
| English original sentence, warm parent, new worker | 4.269 s | 0.052 s | 0.012 |

This is one workstation trial per mode. The cold measurement includes the first fingerprint and import of SciPy's resampler. The warm measurements do not imply a persistent native process or warm OS caches on every machine. The three German trials produced identical decoded PCM. A diagnostic native IPA trace emitted the German diphthong in *einsamen* and the devoiced final consonant in *Weg*. This verifies language-dependent phoneme selection. Human intelligibility, cadence, naturalness and musical suitability require listening. The upstream describes the method as formant speech with less natural delivery than recording-based systems. [Engine overview and license](https://github.com/espeak-ng/espeak-ng).

## Singing gate

OpenUtau is MIT-licensed. Check [its release notes](https://github.com/openutau/OpenUtau/wiki/Release-Notes) for current versions and format revisions. [OpenVPI lists DiffSinger's code terms](https://github.com/openvpi/DiffSinger/blob/main/LICENSE); banks, vocoders and models have separate terms. To qualify a German singer, pin and independently clear those artifacts, establish a headless interface and validate syllables, pronunciation, absolute note pitches and duration control with a human listening review. Do not buy naturalness by pitch-shifting narration. The first private demonstration is a 35.58-second spoken prologue. The proposed sung verses, duet, mixed choir and four-to-five-minute production remain pending.

## Native Studio authoring in 0.4.0-alpha

The contextual editor supports spoken text, sung notes, syllable assignments, rests and melismas on editable v2 tracks. Phrase auditions and retained performance selection use Core. Selection verifies the retained checksum and provenance against the phrase; optional engines remain separately installed. German pronunciation and ensemble quality still await human listening. An independently licensed contrasting male singer remains unqualified.

## Sung expression in Performances (0.9)

A Performance can shape sung phrases on DiffSinger voices: level (`dyn`), breath (`brec`), tension (`tenc`), vibrato and note timing on the 480-tick grid. The authored phrase is unchanged. A phrase the selected Performance changes is sung for its effective intent: a take retained and selected for that intent is replayed exactly, otherwise the phrase is synthesized again while its written-phrase take stays selected for neutral. Other phrases keep theirs. Selections are keyed by the intent Mia computes; see [Performances](performance.md). Measured responses and limits are in [Performances](performance.md#sung-expression-diffsinger-chiaki-v16).
