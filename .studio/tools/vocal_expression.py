# SPDX-License-Identifier: GPL-3.0-or-later
"""Vocal expression directives: resolution against authored phrases and notes (see performance.py)."""


def resolve(project, performance, statuses):
    """Return per-phrase vocal expression. Until a Voice realizes a parameter it is reported unsupported."""
    result = {}
    if performance is None:
        return result
    for directive in performance.directives:
        if directive.target.kind not in ("vocal-phrase", "vocal-note"):
            continue
        status = statuses[directive.id]
        if status["applicability"] == "current":
            status["outcomes"]["unsupported"] = status["outcomes"].get("unsupported", 0) + 1
            status["reasons"] = sorted({*status["reasons"], "vocal expression is not realized yet"})
            status["outcome"] = "unsupported"
    return result
