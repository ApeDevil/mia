# Mia

Music · Intelligence · Art

*Where sound becomes music.*

Mia is a local-first, open-source, programmable studio for exploring sound, shaping it with parameters, arranging musical material, and producing audio. Its ontology connects signals, sound objects, instruments, arrangements, productions and accepted masters. The browser, CLI, Codex and Claude Code use the same file-based project model and Python operations.

## Mia 0.7.0-alpha · Musical Intelligence

- **Understanding** in Studio reads the selected Clip, Pattern, Track, section or arrangement and shows typed Observations: key and chord candidates, register, intervals, rhythm and motif recurrence. Each says whether it is authored, derived, estimated or measured, what its score means, and whether it is still current for the score, knowledge and analysis code.
- **Find related material** locates restatements, transpositions and variations of a placed Pattern and can show them as an optional arrangement overlay.
- **Alternatives** generates inert, bounded motif variations with constraints, a predicted diff and a detached audio preview. Nothing changes until a person confirms one, which applies it as one revision that undo reverses.
- **Annotations** record key, chord, motif, phrase, cadence, form and comment assertions with explicit attribution. **Review** adds Realization, retained analysis evidence, annotation status and preview storage.
- Key and chord results are interpretations within Western tonal assumptions, and alternatives are not ranked as better. Read the [Musical Intelligence guide](.studio/docs/architecture/musical-intelligence.md).

### Sampling & Remixing (0.6.0-alpha)

- **Sample Lab** imports authorized local WAV, FLAC and MP3, preserves exact originals and rights, and supports waveform selection, markers, retained slices, looping and offline transformation recipes. Open recordings from **Library → Recorded audio**.
- **Sampling in Studio** uses named sampled Instruments and native v2 Audio Clips. The same source can be triggered by a Pattern or placed as audio. Rendered Audio Tracks participate in Mixer, Review and stem-based Ardour export.
- **Core and Library** expose 44 legacy procedural sounds and 12 graph-based references with exact source revisions and measured descriptors.
- **Atlas and Matrix** explore recorded measurements on switchable axes and compare authored sound shapes across frequency bands.
- **Sound Lab** constructs typed Sound Graphs, exposes parameters in Shape, and auditions Faust previews. Save Sound Objects, apply compatible Presets, and retain bounded parameter sweeps.
- **Studio** turns a graph Sound Object into a playable sample Instrument in an existing v2 score. Replace a shared Instrument or make an independent variation for one track. Studio opens on the Arrangement. Edit Clips, Pattern notes and triggers, sung phrases and spoken text in context. Choose verified retained performances and monitor synchronized stems from the Mixer. Studio runs isolated CPU renders through the existing production pipeline.
- **Voices** lists the six qualified profiles and supports local auditions. Optional runtimes provide German and English speech, German singing and independent ensembles. Project History can retain exact vocal takes for offline replay.
- **Masters** shows recordings that have received explicit human acceptance.

The pipeline runs on CPU with DawDreamer, Faust, sfizz, Surge XT, Pedalboard and FFmpeg. Project JSON is authoritative. Native Ardour sessions are separate editable projections. Read the [Musical Intelligence guide](.studio/docs/architecture/musical-intelligence.md), [recorded audio guide](.studio/docs/architecture/recorded-audio.md), [ontology](.studio/docs/ontology/sound-and-music.md) and [architecture](.studio/docs/architecture/mia.md).

## Set up and launch on Ubuntu

Clone the source and install [uv](https://docs.astral.sh/uv/getting-started/installation/) and use the pinned Python environment:

```bash
git clone https://github.com/ApeDevil/mia.git
cd mia
bash .studio/environment/common.sh
./music ui
```

Open [Mia on loopback](http://127.0.0.1:8765). On a registered workstation, run `mia` or open **Start Mia** in Files. The browser uses the bundled HTML, CSS, and JavaScript directly. For native production dependencies and CPU-only setup, see the [studio operations guide](.studio/README.md). The complete workstation and hosted-cloud provisioning paths have different requirements.

```bash
./music library coverage
./music library list --kind voice
./music mia vocal_capabilities
./music sound inspect amber-chord
./music sound render amber-chord --parameters '{"cutoff":900}'
./music project list
./music doctor
(cd .studio && .venv/bin/python -m pytest -q)
```

`Projects/` owns compositions and their history. `Shared/` owns reusable creative assets. `Masters/` is the accepted listening collection. `.studio/` owns the software, environment, and documentation. Set up agent sessions with [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md).

## Rights and roadmap

Mia software is licensed under [GPL-3.0-or-later](LICENSE). Creative sources, audio recordings, and third-party material have separate [rights and provenance](.studio/docs/governance/licensing.md). This public checkout starts with no musical projects or accepted masters. It includes the original procedural definitions and VSCO acquisition manifests, without recorded samples. Private productions, recordings, optional models and runtime bundles stay in the workstation. See [restoring authorized local work](.studio/docs/workflows/local-projects.md).

Graph previews are mono and offline. Stem monitoring caps decoded audio at 256 MiB. Select fewer stems for large arrangements or use master playback from Review. Voice engines and models are optional. [Sound Graph and sampler contracts](.studio/docs/architecture/sound-graphs.md) · [Voice qualifications and rights](.studio/docs/governance/voice-licensing.md) · [Roadmap](.studio/docs/roadmap/STATUS.md) · [Changelog](CHANGELOG.md)
