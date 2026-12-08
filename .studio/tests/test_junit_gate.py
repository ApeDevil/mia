# SPDX-License-Identifier: GPL-3.0-or-later
"""The CI gate holds one complete JUnit report to each group contract that used to need its own pytest run."""
from tests import junit_gate

REPORT = """<?xml version="1.0"?>
<testsuites><testsuite name="pytest">
 <testcase classname="tests.test_alpha" name="test_one"/>
 <testcase classname="tests.test_alpha" name="test_two[a]"/>
 <testcase classname="tests.test_alpha" name="test_two[b]"/>
 <testcase classname="tests.test_alpha" name="test_twofold"/>
 <testcase classname="tests.test_alpha_extra" name="test_one"/>
 <testcase classname="tests.test_beta.TestGroup" name="test_inner"/>
 <testcase classname="tests.test_gamma" name="test_optional"><skipped message="Optional model missing"/></testcase>
 <testcase classname="tests.test_delta" name="test_broken"><failure message="boom"/></testcase>
</testsuite></testsuites>
"""


def gate(tmp_path, *arguments):
    report = tmp_path / "report.xml"
    report.write_text(REPORT)
    return junit_gate.main([str(report), *arguments])


def test_selects_whole_modules_without_neighbouring_prefixes(tmp_path, capsys):
    assert gate(tmp_path, "--select", "tests/test_alpha.py", "--exactly", "4") == 0
    assert gate(tmp_path, "--select", "tests/test_beta.py", "--exactly", "1") == 0
    assert "1 tests, 0 skipped" in capsys.readouterr().out


def test_selects_one_test_with_its_parametrizations_only(tmp_path):
    assert gate(tmp_path, "--select", "tests/test_alpha.py::test_two", "--exactly", "2") == 0
    assert gate(tmp_path, "--select", "tests/test_alpha.py::test_one", "--select",
                "tests/test_alpha_extra.py::test_one", "--exactly", "2") == 0


def test_group_keeps_failures_skips_and_counts_binding(tmp_path, capsys):
    assert gate(tmp_path, "--select", "tests/test_delta.py") == 1
    assert gate(tmp_path, "--select", "tests/test_gamma.py") == 1
    assert gate(tmp_path, "--select", "tests/test_gamma.py", "--allow-skip", "Optional model") == 0
    assert gate(tmp_path, "--select", "tests/test_alpha.py", "--at-least", "5") == 1
    assert gate(tmp_path, "--select", "tests/test_missing.py", "--label", "Missing") == 1
    assert "Missing: 0 tests" in capsys.readouterr().out


def test_without_selection_the_whole_report_is_gated(tmp_path):
    assert gate(tmp_path, "--at-least", "8", "--allow-skip", "Optional") == 1  # the failure still counts
