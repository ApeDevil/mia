# Research register — 28 November 2026

## Imported evidence (not independently rerun as a suite)

The user supplied prior ChatGPT/Claude research in `2026-11-28-user-brief.md`. No original Phase 0 report, check IDs or raw outputs were present in the initially empty workspace. Do not fabricate them. The supplied counts are 114 checks: 100 verified, 4 failed, 4 unavailable, 3 documented/unverified, 3 untested. They describe a reported Ubuntu 24.04, 2-core, 7.8-GiB headless Claude Cloud environment.

Reported verified: JSON-to-multitrack MIDI; Faust/sfizz/Surge/DawDreamer instruments; effects, buses, automation, stems, Pedalboard mastering; 24/29 repeated outputs identical; 42-second lines rendered under a second by Faust, Csound and SuperCollider; 42 Ardour 8.4 scripting checks; virtual-display GUI; semantic comparison detected one mute despite 1,623 changed XML lines; Basic Pitch CPU transcription; technical detection of silence/corrupt samples.

Reported limitations/failures: Ardour headless import workarounds, solo-based stem export, volume automation failure, repeated export crashes; SuperCollider display/root workarounds; corrupt initial LMMS stem samples. Reported unavailable: neural model repositories/dependencies inaccessible. Untested: real human desktop round trip; full neural execution. No item-level mapping of the 114 checks was supplied.

## Independent evidence in this repository

See reports/environment/doctor.json and package-manifest.json for actual workstation/runtime capabilities; reports/tests.txt for tests; reports/MP-001 for render, audio, rights, repeated-render and Ardour evidence. These are narrower tests and do not reproduce the imported 114-check suite. Failed experiments remain described in STATUS and creative notes. This machine is Ubuntu 26.04, not the imported cloud host.

## Documentation-based findings

- DawDreamer official Faust guide: https://dirt.design/DawDreamer/user_guide/faust_processor.html — MIDI-driven polyphony, explicit processor graphs and parameter controls. The installed wheel is 0.9.0; the online guide identifies itself as 0.9.1, so APIs were exercised locally.
- sfizz 1.2.3 official release: https://github.com/sfztools/sfizz/releases/tag/1.2.3 ; BSD-2-Clause source license preserved. The upstream repository page was marked archived in June 2026; future maintenance selection needs review, but this pinned engine works locally.
- Surge stable 1.3.4: https://surge-synthesizer.github.io/downloads/index.html ; official release assets, not a nightly.
- VSCO CE: https://versilian-studios.com/vsco-community/ and pinned https://github.com/sgossner/VSCO-2-CE/tree/440300901dfe9275fd84e0b7763af1f8443ae62e — CC0. Actual license file preserved, each acquired sample hashed.
- Ardour 9.10 release: https://ardour.org/whatsnew.html — released November 10, 2026. Ubuntu candidate here is 9.0.0+ds-1ubuntu2; no 9.10 binding claims are marked locally verified.

Decisions belong in docs/decisions and active gaps in docs/roadmap/STATUS.md, not solely in this historical register.
