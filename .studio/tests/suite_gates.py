# SPDX-License-Identifier: GPL-3.0-or-later
"""Group contracts of the complete suite, held against one pytest JUnit report (host Python, standard library
only). Run after `mia test -ra --junitxml=.cache/ci/all.xml`:

    python3 .studio/tests/suite_gates.py .studio/.cache/ci/all.xml

Each group must reach its count with no failure and no skip; the complete suite allows only the named optional
skips. This is the merge check for `main`, run in the cloud container."""
import sys

import junit_gate

GATES = [
    ["--label", "Procedural fixture", "--exactly", "6",
     "--select", "tests/test_procedural_fixture.py::test_procedural_reference_pipeline",
     "--select", "tests/test_composition.py::test_fixture_projection_matches_real_pipeline",
     "--select", "tests/test_sound_graph.py::test_graph_fixture_renders_and_repeats",
     "--select", "tests/test_sound_graph.py::test_graph_fixture_registers_exact_sampler_and_migrates",
     "--select", "tests/test_graph_instruments.py::test_graph_fixture_registers_in_existing_v2",
     "--select", "tests/test_recorded_audio.py::test_recorded_audio_pipeline"],
    ["--label", "Musical Intelligence", "--at-least", "100",
     "--select", "tests/test_musical_intelligence.py", "--select", "tests/test_symbolic_analysis.py",
     "--select", "tests/test_transactions.py", "--select", "tests/test_transaction_integrity.py",
     "--select", "tests/test_track_applicability.py", "--select", "tests/test_proposals.py",
     "--select", "tests/test_preview_storage.py", "--select", "tests/test_observation_currency.py",
     "--select", "tests/test_realization.py"],
    ["--label", "Extended Intelligence", "--at-least", "98",
     "--select", "tests/test_extended_contracts.py", "--select", "tests/test_acoustic_intelligence.py",
     "--select", "tests/test_render_qualification.py", "--select", "tests/test_transcription.py",
     "--select", "tests/test_compositional_intelligence.py", "--select", "tests/test_creative_intelligence.py",
     "--select", "tests/test_production_intelligence.py", "--select", "tests/test_acoustic_robustness.py"],
    ["--label", "Production equivalence", "--at-least", "42",
     "--select", "tests/test_legacy_equivalence.py", "--select", "tests/test_expressive_takes.py",
     "--select", "tests/test_stage_identities.py", "--select", "tests/test_productions.py",
     "--select", "tests/test_processors_routing.py", "--select", "tests/test_stage_reuse.py"],
    ["--label", "Musical Time", "--at-least", "44",
     "--select", "tests/test_musical_time.py", "--select", "tests/test_musical_time_ops.py",
     "--select", "tests/test_musical_time_render.py"],
    ["--label", "Native Graph Instruments", "--at-least", "50",
     "--select", "tests/test_native_instruments.py", "--select", "tests/test_native_project.py"],
    ["--label", "Native engines", "--at-least", "20",
     "--select", "tests/test_sampler_pitch.py", "--select", "tests/test_equal_key_overlap.py",
     "--select", "tests/test_stage_dependencies.py", "--select", "tests/test_image_profiles.py",
     "--select", "tests/test_ardour_projection.py", "--select", "tests/test_oracles.py",
     "--select", "tests/test_launcher.py", "--select", "tests/test_rust_core.py"],
    ["--label", "Complete suite", "--at-least", "400",
     "--allow-skip", "Optional Chiaki", "--allow-skip", "Optional pinned German Piper",
     "--allow-skip", "workstation check", "--allow-skip", "Vocal add-on"],
]


def main(argv=None):
    (report,) = sys.argv[1:] if argv is None else argv
    failed = [gate[1] for gate in GATES if junit_gate.main([report, *gate])]
    if failed:
        print("Failed gates: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
