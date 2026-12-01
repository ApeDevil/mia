# Mia

Music · Intelligence · Art

*Where sound becomes music.*

Mia is a local-first, open-source, programmable studio for exploring sound, shaping it with parameters, arranging musical material, and producing audio. Its ontology connects signals, sound objects, instruments, arrangements, productions and accepted masters. The browser, CLI, Codex and Claude Code use the same file-based project model and Python operations.

## Mia 0.4.0-alpha · Interactive Creative Studio

- **Core and Library** expose versioned procedural definitions, physical parameter units, provenance, measured descriptors, and source assets.
- **Atlas and Matrix** explore recorded measurements on switchable axes and compare authored sound shapes across frequency bands.
- **Lab and Experiments** render Faust previews, compare variations and save derived sound objects and bounded parameter sweeps.
- **Studio** opens on the Arrangement. Edit Clips, Pattern notes and triggers, sung phrases and spoken text in context. Choose verified retained performances and monitor synchronized stems from the Mixer. Studio runs isolated CPU renders through the existing production pipeline.
- **Voices** lists the six qualified profiles and supports local auditions. Optional runtimes provide German and English speech, German singing and independent ensembles. Project History can retain exact vocal takes for offline replay.
- **Masters** shows recordings that have received explicit human acceptance.

The pipeline runs on CPU with DawDreamer, Faust, sfizz, Surge XT, Pedalboard and FFmpeg. Project JSON is authoritative. Native Ardour sessions are separate editable projections. Read the [ontology](.studio/docs/ontology/sound-and-music.md) and [architecture](.studio/docs/architecture/mia.md).

## Set up and launch on Ubuntu

Clone the source and install [uv](https://docs.astral.sh/uv/getting-started/installation/) and use the pinned Python environment:

```bash
git clone https://github.com/ApeDevil/mia.git
cd mia
bash .studio/environment/common.sh
./music ui
```

Open [Mia on loopback](http://127.0.0.1:8765). The browser uses the bundled HTML, CSS, and JavaScript directly. For native production dependencies and CPU-only setup, see the [studio operations guide](.studio/README.md). The complete workstation and hosted-cloud provisioning paths have different requirements.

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

The [published 0.4.0-alpha release](https://github.com/ApeDevil/mia/tree/v0.4.0-alpha) is the development baseline. Parametric Sound Architecture is the next milestone. See the [optional voice installation](.studio/environment/optional-vocals/README.md), [voice qualifications and rights](.studio/docs/governance/voice-licensing.md), [roadmap](.studio/docs/roadmap/STATUS.md) and [changelog](CHANGELOG.md).
