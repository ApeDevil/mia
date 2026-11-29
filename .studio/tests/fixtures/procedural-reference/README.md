# Procedural timing fixture

This 11-second engineering fixture contains eight seconds of scheduled events and a three-second tail. It uses two original Faust definitions, a gated sine and a filtered deterministic noise generator. The noise engine ignores MIDI pitch. Its events vary the MIDI key deliberately so a pitched noise source would fail the intended engineering contract. No recording, sample library, private score or retained production artifact is used.

## Provenance and fixture rights

The score and two DSP definitions in this directory were authored for the Mia 0.1.2 engineering test. They use upstream Faust standard-library functions, whose notices remain separate. The proposed distribution terms for these fixture inputs are CC0-1.0, subject to the owner's explicit approval before publication. The test code remains covered by the repository's software license. The project rights value is the existing pending-review value and does not authorize release. Render outputs are temporary verification material and are outside the proposed publication scope.

## Reproduce

From the repository root, run `(cd .studio && .venv/bin/python -m pytest -q -s tests/test_procedural_fixture.py)`. Use `--basetemp` with an unused scratch directory to inspect retained test output. The test copies the fixture to a temporary studio and runs the standard MIDI compiler, Faust/DawDreamer renderer, Pedalboard and FFmpeg delivery chain. GitHub's existing CPU workflow discovers this test without requiring SFZ, Ardour or recordings.
