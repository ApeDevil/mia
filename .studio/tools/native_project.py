# SPDX-License-Identifier: GPL-3.0-or-later
"""The native project model (Rust, `mia_core`, #104) behind composition.read_project and the composition
transaction's validation (docs/architecture/rust-core.md).

The Rust core validates a manifest completely: fields with pydantic's coercion rules, each model's own
validator and the rules between entities (placement projection, musical time and the TimeMap, Audio Clip
placement, identities and references). The pydantic models stay the oracle and the runtime objects. When the
native core accepts a document, pydantic still builds and field-checks the objects but skips the cross-entity
validator (``ProjectV2.relationships``, ``Project.relationships``), which is most of Python's validation time.
A refusal is always re-run in Python, so the error a person sees keeps its wording.

Documents whose outcome depends on parts only Python validates (vocal renderers, Production processors, the
chord grammar of chord annotations, number strings, non-finite numbers) are Unsupported and Python decides.

The switch is the environment variable MIA_NATIVE_PROJECT:
- `auto` (default): native when the image carries `mia_core`, otherwise Python;
- `on`: native, and an error if `mia_core` is missing;
- `off`: Python only;
- `check`: Python decides and the native verdict and normalized document must agree with it, or the call
  raises NativeMismatch. The test suite runs in this mode unless the switch is set (tests/conftest.py).
`counts` records which side decided each call.
"""
import json
import os
from collections import Counter

SWITCH = "MIA_NATIVE_PROJECT"
MODES = ("auto", "on", "off", "check")
counts = Counter()
_core = None

# Context passed to model_validate when the native core has accepted the document.
TRUSTED = "native-project-accepted"


class NativeMismatch(AssertionError):
    """The native core and the pydantic oracle disagree about a document (check mode)."""


def mode():
    value = os.environ.get(SWITCH, "auto").strip().lower() or "auto"
    if value not in MODES:
        raise ValueError(f"{SWITCH} must be one of {', '.join(MODES)}, not {value!r}")
    return value


def native():
    """The `mia_core` module when the switch selects it, otherwise None."""
    global _core
    selected = mode()
    if selected == "off":
        return None
    if _core is None:
        try:
            import mia_core
        except ImportError:
            if selected in ("on", "check"):
                raise RuntimeError(f"{SWITCH}={selected} but the native core (mia_core) is not installed") from None
            return None
        if not hasattr(mia_core, "project_check"):
            if selected in ("on", "check"):
                raise RuntimeError(f"{SWITCH}={selected} but this native core has no project model") from None
            return None
        _core = mia_core
    return _core


def trusted(info):
    """Whether a model validator runs on a document the native core has already accepted."""
    return getattr(info, "context", None) == TRUSTED


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _verdict(core, data, value, schema, normalized):
    if data is not None:
        if isinstance(data, str) and data.startswith("\N{ZERO WIDTH NO-BREAK SPACE}"):
            return "unsupported", "text starts with a byte order mark"
        return core.project_check(data, schema, normalized)
    return core.project_check_value(value, schema, normalized)


def validate(model, value, *, data=None, schema=None):
    """``model.model_validate(value)``, with the native core deciding first when the switch selects it.

    ``data`` is the manifest the value was decoded from (bytes or text), when there is one; ``schema`` 2 forces
    composition schema 2 as ``ProjectV2.model_validate`` does, None chooses as read_project does."""
    core = native()
    if core is None:
        counts["python"] += 1
        return model.model_validate(value)
    checking = mode() == "check"
    try:
        status, payload = _verdict(core, data, value, schema, checking)
    except core.Unsupported as reason:      # a value canonical JSON cannot hold exactly (tuples aside)
        status, payload = "unsupported", str(reason)
    if checking:
        return _checked(model, value, status, payload)
    if status == "accepted":
        counts["native"] += 1
        return model.model_validate(value, context=TRUSTED)
    if status == "unsupported":
        counts["python-unsupported"] += 1
        return model.model_validate(value)
    counts["refused"] += 1
    result = model.model_validate(value)       # raises Python's own refusal
    counts["mismatch"] += 1                    # Python accepted what the native core refused: Python's result stands
    return result


def _checked(model, value, status, payload):
    try:
        result = model.model_validate(value)
    except Exception as error:
        counts["checked-refused"] += 1
        if status == "accepted":
            raise NativeMismatch(f"Python refuses ({error}) a project the native core accepts") from error
        raise
    if status == "refused":
        raise NativeMismatch(f"The native core refuses ({payload}) a project Python accepts")
    if status == "accepted":
        if payload != _canonical(result.model_dump()):
            raise NativeMismatch("The native normalized document differs from model_dump()")
        counts["checked-accepted"] += 1
    else:
        counts["checked-unsupported"] += 1
    return result
