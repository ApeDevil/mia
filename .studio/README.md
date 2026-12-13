# Mia studio operations

Run `mia` (or `python3 .studio/tools/launcher.py`) from the workspace and open `http://127.0.0.1:8765`. See [Mia Core, UI and CLI operations](docs/architecture/mia.md) and the [sound and music ontology](docs/ontology/sound-and-music.md).

Use `mia` to start Mia in its container and open the browser, or `mia status` to check it. Register the command and the Start Mia shortcut with `./music install-launcher`.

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

Mia runs in its canonical container; see the [container architecture](docs/architecture/container.md). Render workers, caches and other resource use follow [Cost-Efficient Design](docs/architecture/cost-efficient-design.md): declared limits with tests, and `production_storage` reports every cache area. The host needs rootless Podman, the system Python 3 for the launcher, and a browser.

```bash
mia build             # build localhost/mia:env-<digest> from container/Containerfile (python3 .studio/tools/launcher.py build)
mia build --profile vocal   # the image with the voice runtimes (profiles: core, studio, vocal; MIA_PROFILE)
mia start | stop | restart | status | logs
mia test -q           # the test suite inside the container; pytest arguments pass through
mia shell             # a shell inside the container
mia doctor            # Podman, image, mounts, port and Mia's runtime
mia info              # source, environment digest, container and mounts
mia update            # rebuild when the dependency definition changed, then restart
```

Creative work lives in a separate artist workspace: create it once with `mia workspace init ~/Music/Mia` (or any folder outside this checkout); `mia workspace` shows the active one. Machine-local settings live in `mia.env` in the machine state folder (`${XDG_STATE_HOME:-~/.local/state}/mia`; `mia info` prints it; a legacy combined checkout keeps `.studio/state/container.env`) (`KEY=VALUE`): `MIA_WORKSPACE`, `MIA_PROFILE` (`studio` by default; `core` headless, `vocal` with the voice runtimes), `MIA_PORT`, `MIA_CONTAINER_NETWORK` (`auto`, `published`, `host`), `MIA_DIFFSINGER_BANK` and `MIA_PIPER_MODELS` (voice model folders mounted read-only), `MIA_BUILD_CA_BUNDLE` (a TLS-intercepting proxy's CA, mounted for the build only), `MIA_BUILD_JOBS` (image stages built at once, default 3; `1` for hosts short of memory), `MIA_MEMORY`, `MIA_CPUS`. Recovery: `mia stop` removes the container but never data; a missing or broken image is rebuilt with `mia build`; logs are in the state folder's `cache/mia/launcher/server.log`.

The image pins Ubuntu 26.04 by digest and the qualified versions: Python 3.12.13 with `uv.lock`, DawDreamer 0.9.0, Pedalboard 0.9.26, sfizz 1.2.3 (built from the pinned source), Surge XT 1.3.4, FFmpeg 8.0.1, Ardour 9.0, eSpeak NG 1.52.0, Piper 1.8.0 and the OpenUtau/DiffSinger runner on .NET 10.0.15. `container/system-packages.txt` lists the pinned Ubuntu packages. No display, sound device or GPU is required. Interactive Ardour and Audacity are desktop applications outside Mia's runtime.

## Retention and continuity

Project Composition/dependencies.json lists required shared resources. Shared/assets.json owns shared sample provenance. Keep sample/license metadata and software notices together when backing up. The immutable historical reference bundle is under project History/MP-001-reference-r3; it is not an accepted release. See [retention](docs/governance/artifact-retention.md). Technical migration evidence is in reports/migration; audio comparisons belong to project Review/Migration. Historical MP-001 creation scripts are archived under History/Foundation/Scripts.

## Public-checkout validation

The GitHub Actions workflow builds the canonical image (cached by environment digest) and runs every check inside it: the JavaScript syntax check on the runner, then the mandatory fixture, Musical Intelligence, Legacy-equivalence and native-engine groups (sfizz, eSpeak NG, Ardour 9 `luasession`, test oracles) and the complete suite. Only the model-dependent Chiaki and Piper tests and the `--workstation` checks may skip. It needs no project scores, models or sample downloads. Hardware audio verification is separate.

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
