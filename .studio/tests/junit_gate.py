# SPDX-License-Identifier: GPL-3.0-or-later
"""CI gate over a pytest JUnit report (host Python, standard library only): fail on any failure or error, on a
skip that is not explicitly allowed, or when fewer (or other) tests ran than required. Prints every skip.

--select limits the gate to part of the report, so one complete run can be held to several group contracts
without running those groups again: `tests/test_x.py` selects a module, `tests/test_x.py::test_y` one test
(with its parametrizations)."""
import argparse
import sys
from xml.etree import ElementTree


def selected(test, selectors):
    if not selectors:
        return True
    module, name = test.get("classname", ""), test.get("name", "")
    for selector in selectors:
        path, _, wanted = selector.partition("::")
        dotted = path.removesuffix(".py").replace("/", ".")
        if module != dotted and not module.startswith(dotted + "."):
            continue
        if not wanted or name == wanted or name.startswith(wanted + "["):
            return True
    return False


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("report")
    parser.add_argument("--exactly", type=int)
    parser.add_argument("--at-least", type=int, default=1)
    parser.add_argument("--allow-skip", action="append", default=[], help="substring of an allowed skip reason")
    parser.add_argument("--select", action="append", default=[], metavar="PATH[::TEST]",
                        help="gate only these test modules or tests (repeatable)")
    parser.add_argument("--label", help="name of the gated group in the summary")
    args = parser.parse_args(argv)
    tests = [test for test in ElementTree.parse(args.report).iter("testcase") if selected(test, args.select)]
    problems, skips = [], []
    for test in tests:
        name = f'{test.get("classname")}::{test.get("name")}'
        for tag in ("failure", "error"):
            if test.find(tag) is not None:
                problems.append(f"{tag}: {name}")
        skipped = test.find("skipped")
        if skipped is not None:
            reason = skipped.get("message", "")
            skips.append(f"{name}: {reason}")
            if not any(allowed in reason for allowed in args.allow_skip):
                problems.append(f"unexpected skip: {name}: {reason}")
    if args.exactly is not None and len(tests) != args.exactly:
        problems.append(f"{len(tests)} tests ran, {args.exactly} required")
    if len(tests) < args.at_least:
        problems.append(f"{len(tests)} tests ran, at least {args.at_least} required")
    print(f"{args.label + ': ' if args.label else ''}{len(tests)} tests, {len(skips)} skipped")
    for skip in skips:
        print(f"  skipped {skip}")
    for problem in problems:
        print(f"  PROBLEM {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
