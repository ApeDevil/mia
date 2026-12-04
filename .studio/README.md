# Mia studio operations

Run `./music ui` from the workspace root and open `http://127.0.0.1:8765`. See [Mia Core, UI and CLI operations](docs/architecture/mia.md) and the [sound and music ontology](docs/ontology/sound-and-music.md).

On a workstation with the local launcher already installed, use `mia` to open the browser or `mia status` to check the server. The public source checkout starts with `./music ui`.

In the browser, open a project in **Studio** to see its Arrangement. Select a Clip to inspect its pinned Pattern and double-click to open the detail editor. Use **Review** for masters, retained performances and production evidence. Use **Mixer** to load synchronized track stems and make temporary listening adjustments or explicitly save production changes. Library groups Sounds, Instruments, Samples, Voices and project-local Patterns. See the [creative workspace architecture](docs/architecture/creative-workspace.md).

Run the following commands from the workspace root. The project-specific examples use MP-001 from the private workspace. A public checkout starts empty. Create a draft or restore an authorized project first. The absolute path to `music` also works from any directory. Current architecture: [workspace contract](docs/architecture/workspace.md). Agent rules: [AGENTS.md](../AGENTS.md). Historical research is evidence, not current operating instructions.

```bash
./music doctor
./music project list
./music project inspect MP-001
./music project open MP-001 --launch
./music project open MP-001 --review --launch
./music validate MP-001
./music compile MP-001
./music render MP-001 --stems --run my-check
./music analyze MP-001 --run my-check
./music audit MP-001 --run my-check
./music report MP-001 --run my-check
./music session export MP-001 --run my-check
.studio/tools/open-ardour MP-001
./music project create --id MP-002 --title "New Soundscape" --kind soundscape
./music master list
./music master promote MP-001 --acceptance /absolute/path/to/human-acceptance.json
```

In the private workspace, the candidate is `Projects/MP-001-Echoes-of-Tomorrow/Renders/Masters/Echoes of Tomorrow.flac`; open it in an OS audio player or use `xdg-open` with that path. MP-001 is not accepted. Read the architecture before supplying human acceptance. The acceptance JSON binds the SHA-256 of Review/render.json (or Review/Runs/NAME/render.json when promoting with --run NAME). A candidate's validation is not artistic approval.

Render without --run updates current derived outputs. Use a new --run name for comparisons; never overwrite retained references or human DAW edits. Session export rejects an existing session. Ardour contains a one-way projection of one Production (`--production ID`): post-fader channel stems, editable plain group buses, baked buses and aux returns, the master fader, and separate MIDI-reference files, not a native MIDI/instrument round trip. See docs/architecture/production.md (T4).

## Environment

```bash
bash .studio/environment/common.sh
bash .studio/environment/local/extract-ubuntu.sh
bash .studio/environment/build-sfizz.sh
bash .studio/environment/cloud/setup.sh
(cd .studio && .venv/bin/python -m pytest -q)
```

Inspect setup scripts and pinned source manifests before provisioning. Common setup requires uv; network access is needed when caches are empty. `uv sync --frozen` runs inside .studio. Its .python and .cache/uv hold the local interpreter and cache. The root wrapper sets runtime search paths. Cloud setup provisions CPU engines; no display, sound device or GPU is required. Actual hosted cloud has not been tested. GUI tools use project-local extracted libraries through `.studio/tools/ardour-env`; Audacity GUI startup and hardware audio remain unresolved from the original foundation.

Python 3.12.13, DawDreamer 0.9.0, Pedalboard 0.9.26, sfizz 1.2.3, Surge XT 1.3.4, FFmpeg 8.0.1, Faust 2.81.10 and Ardour 9.0 remain the tested versions. Lockfile and source/package manifests pin dependencies. No dependency upgrade is part of migration.

## Retention and continuity

Project Composition/dependencies.json lists required shared resources. Shared/assets.json owns shared sample provenance. Keep sample/license metadata and software notices together when backing up. The immutable historical reference bundle is under project History/MP-001-reference-r3; it is not an accepted release. See [retention](docs/governance/artifact-retention.md). Technical migration evidence is in reports/migration; audio comparisons belong to project Review/Migration. Historical MP-001 creation scripts are archived under History/Foundation/Scripts.

## Public-checkout validation

The GitHub Actions workflow provisions the locked Python dependencies on Ubuntu and runs the schema and shared instrument reference checks, JavaScript syntax check, synthetic project tests and headless procedural renders. It needs no project scores or sample downloads. The three native playback tests require the sfizz C library and report skips when it is unavailable. With sfizz provisioned through the production environment, run them via `(cd .studio && .venv/bin/python -m pytest -q -s tests/test_sampler_pitch.py)`. Full native production, DAW and hardware audio verification are separate.

The [procedural reference fixture](tests/fixtures/procedural-reference/README.md) runs the full 11-second delivery pipeline from isolated test inputs. The [composition foundations proposal](docs/ontology/composition-foundations.md) documents the current score model and the proposed definition-to-placement projection.

The optional [vocal architecture](docs/architecture/vocals.md) documents local eSpeak NG setup, v2 vocal operations and timing policy. See [vocal engine qualification](docs/architecture/vocal-qualification.md) for optional Piper speech and German DiffSinger singing. Instrumental rendering uses the existing frozen environment.

## Local voices

Choose **Library → Voices** to view the six qualified profiles and audition the installed ones. The same registry and fixed preview are available through the CLI. Audition is a technical check. It does not grant output rights or artistic acceptance.

```bash
./music library list --kind voice
./music mia vocal_capabilities
./music mia voice_audition '{"voice_id":"espeak-ng-neutral"}'
```

The base environment renders instrumental projects and replays retained takes without optional voice engines. See the [installation recipe](environment/optional-vocals/README.md), [license matrix](docs/governance/voice-licensing.md) and [retention operations](docs/architecture/vocal-ensembles.md).

### Sampling review

Open **Lab → Sample** to import authorized audio into a project and inspect, select, audition or transform a region. Use an editable v2 project to place an Audio Clip or create a sampled Instrument. The [recorded audio guide](docs/architecture/recorded-audio.md) documents exact frame semantics, retention, shared CLI operations and current limits.
