# Procedural timing fixture

This 11-second engineering fixture contains eight seconds of scheduled events and a three-second tail. It uses two original Faust definitions, a gated sine and a filtered deterministic noise generator. The noise engine ignores MIDI pitch. Its events vary the MIDI key deliberately so a pitched noise source would fail the intended engineering contract. No recording, sample library, private score or retained production artifact is used.

## Provenance and fixture rights

The workspace owner approved [CC0-1.0 for the original fixture score and DSP definitions](LICENSE.md). Those definitions call upstream Faust standard-library functions at render time. The library and the GPL-3.0-or-later test harness retain their own terms. The project rights value remains the existing schema value for pending artistic approval and does not broaden this dedication. Render output is temporary test evidence.

## Reproduce

From the repository root, run `(cd .studio && .venv/bin/python -m pytest -q -s tests/test_procedural_fixture.py)`. Use `--basetemp` with an unused scratch directory to inspect retained test output. The test copies the fixture to a temporary studio and runs the standard MIDI compiler, Faust/DawDreamer renderer, Pedalboard and FFmpeg delivery chain. The CPU workflow has a required fixture step and requires the named test to pass without a skip. It runs without SFZ, Ardour or recordings.
