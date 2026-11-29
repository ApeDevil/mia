# Mia Alpha — 29 November 2026

Mia adds a measured procedural library, Atlas, Matrix, Lab, Experiments, project timeline and local listening monitor. MP-002 Afterimage Study demonstrates a saved variant carried into a 30-second project through the existing sampler and production engines. The public source checkout omits both private reference projects and workstation reports. See [architecture](../architecture/mia.md).

Next development phase: improve sampler root-key mapping and validate editable clip placement, then extend perceptual evaluation with human listening studies. Hosted-cloud execution and artistic acceptance are pending. Review the workspace migration and Mia Alpha before committing.

# Workspace migration — 28 November 2026

Final verification 29 November 2026: four-domain layout is implemented and pending human review before commit/push. All 29 tests pass. Migration-check decoded PCM matches all 14 original WAVs exactly; measured master remains −16.06 LUFS / −1.00 dBTP. Original Ardour session opened graphically and passed read-only nine-track verification. MP-001 revision 3 and acceptance status are unchanged. See ../../reports/migration/REPORT.md for current tests and evidence, and ../architecture/workspace.md for current paths. The following foundation history retains its original measurement context.

# Current status — 28 November 2026

Phase 1: functioning CPU reference studio and first composition delivered locally; desktop hardware playback and human release approval remain open. Read README.md for commands and Projects/MP-001-Echoes-of-Tomorrow/Review for evidence.

## Completed

- Empty workspace inspected, original brief preserved, Git initialized on codex/local/studio-foundation. No remote or push.
- Locked Python 3.12.13 environment; DawDreamer 0.9.0, Pedalboard 0.9.26, NumPy/SciPy/SoundFile/librosa/Mido/pretty_midi/Pydantic/pytest installed locally.
- Official Ubuntu Ardour 9.0, Audacity 3.7.7 (GUI startup unresolved), FFmpeg 8.0.1, Faust 2.81.10, Rubber Band 4.0.0 and supporting libraries extracted project-locally. sfizz 1.2.3 built from pinned source; Surge XT 1.3.4 loads and renders.
- Strict source schema; MIDI compiler; three real instrument backends; track effects/expression, buses, mastering, analysis, rights audit, representative repetition and local HTML report.
- MP-001 revision 3: 72 bars at 96 BPM, nine tracks, 188 seconds including tail, original notes and DSP, 141 individually hashed CC0 sample files. WAV/FLAC/MP3, float stems, editable JSON/MIDI and an Ardour audio-stem session.
- Twelve meaningful tests pass. Headless local simulation with DISPLAY unset passes; all nine representative tracks match sample-for-sample in the latest paired trial. Earlier Surge trials showed residual differences up to about 2.6e-5 even with retrigger, so cross-run/platform bit identity is not guaranteed.
- Native Ardour engine reopened/resaved nine tracks and verified all region positions and lengths. The native graphical editor also opened the complete session and displayed waveforms/markers at 96 BPM (.studio/reports/environment/ardour-session-open.png). A real human editing/recording/playback round trip is unverified.
- Shared AGENTS/CLAUDE instructions, ontology, nine ADRs, research register, rights governance, setup scripts and local artifact-retention policy.

## Limitations and deviations

1. Sudo cannot gain privileges in this execution environment. Desktop applications are project-local extractions, not system-installed launcher entries. Wrapper scripts configure their library paths. Normal system setup script is provided but was not executed successfully here.
2. Ardour packaged version is 9.0; upstream 9.10 was identified. Source/region insertion requires a bounded XML adapter on 9.0. Native editable MIDI/plugin projection, volume automation retesting, repeated DAW exports and bidirectional reconciliation remain future work. Headless load emitted a dummy-backend port-connection warning; this is preserved in the log.
3. Real desktop audio backend setup is pending. Initial Ardour GUI startup logged a busy ALSA device. No system audio configuration was changed. GUI smoke evidence is in .studio/reports/environment.
4. GPU hardware is RTX 3070, but nvidia-smi cannot communicate with its driver. No compute backend or neural execution is validated. No neural models, Basic Pitch, music21, Csound or SuperCollider installed; unnecessary for this first production.
5. No actual Claude Cloud, Codex Cloud or external CI execution occurred. The local no-display/no-soundcard renderer is verified. Fresh network-free setup needs prepared archives and caches.
6. sfizz is a C-library adapter, not an installed graphical SFZ plugin. Surge is locally extracted. Upstream sample downloads and archives are pinned with hashes; OS package hashes are recorded but future apt availability is not guaranteed.
7. No aesthetic listening claim. Human review, rights-holder/distribution-license choice and release approval are pending. Local reference retention is not an off-machine backup.
8. German BGH primary document fetch was blocked (403); docket/date are corroborated, but its reasoning is not marked primary-source verified. No legal exception is used by MP-001.

## Next phase

First listen to the master and stems, record musical feedback, then revise the composition from that feedback. Configure Ardour's actual desktop audio backend and test a real edit/save/reopen round trip while preserving source authority. Evaluate 9.10 native source/MIDI bindings, implement a narrow semantic change proposal (not unrestricted sync), and validate a clean hosted CPU environment. Choose artifact backup/LFS storage and creative distribution terms only with the user's approval. Neural generation remains optional later work.

## Final measured evidence

Final master: -16.06 LUFS integrated, -1.00 dBTP, 11.90 LU loudness range, 188.0 seconds, final-second RMS approximately -107 dBFS. Full production took 44.13 seconds with 798,940 KiB peak resident memory on this workstation. All nine full-duration stems matched the previous revision-3 render sample-for-sample; FLOAT WAV containers differed in metadata. The latest representative headless pair also matched all nine tracks. See full-stem-comparison.json and reproducibility.json.

Audacity follow-up: packages and libraries are present, but the isolated GUI did not reach a confirmed usable window. File-access tracing initialized a temporary project; the exact startup blocker remains unresolved. Do not call its GUI verified. Ardour is the verified graphical audio-editing path. Full delivery report: reports/FINAL-REPORT.md.
