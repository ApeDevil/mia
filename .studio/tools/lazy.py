# SPDX-License-Identifier: GPL-3.0-or-later
"""Deferred imports for the JSON paths (#94).

`module("numpy")` returns the real module object, registered in `sys.modules`, whose code runs on its first
attribute access. `numeric()` does this for numpy and soundfile before Mia's modules import them, so every
`import numpy as np` of Mia's binds the deferred module: reading a project, listing jobs or answering a composition
edit never loads them, while every function that does touch them behaves exactly as before. A module that is
already imported is returned as it is. Python's own `importlib.util.LazyLoader` does the work (thread-safe since
3.12.3), so the module is the same object everywhere (patching it in a test patches it for every user).

No module source changes: stage identities hash the source of some modules whole (stages.code), so the deferral
happens here, at the entry points (tools.mia_cli, tools.mia_core, tools.operations), not in those files."""
import importlib.util
import sys
import threading
import types

_guard = threading.Lock()
# What an `import numpy` statement reads from a module already in sys.modules (to see whether it is still being
# initialized). The plain LazyLoader module loads itself on any attribute, so such a statement would load it.
_IMPORT_STATEMENT = frozenset({"__spec__", "__name__"})
_Lazy = getattr(importlib.util, "_LazyModule", None)


_switch = threading.Lock()


class _Deferred(types.ModuleType):
    """An unloaded deferred module that an import statement may bind without loading it: any other attribute hands
    it to the LazyLoader module class, which loads it (thread-safe) and makes it an ordinary module."""

    def __getattribute__(self, attr):
        if attr in _IMPORT_STATEMENT:
            return object.__getattribute__(self, attr)
        with _switch:
            if object.__getattribute__(self, "__class__") is _Deferred:
                self.__class__ = _Lazy
        return getattr(self, attr)


def module(name):
    loaded = sys.modules.get(name)
    if loaded is not None:
        return loaded
    with _guard:
        loaded = sys.modules.get(name)
        if loaded is not None:
            return loaded
        spec = importlib.util.find_spec(name)
        if spec is None:
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)
        loader = importlib.util.LazyLoader(spec.loader)
        spec.loader = loader
        value = importlib.util.module_from_spec(spec)
        sys.modules[name] = value
        loader.exec_module(value)
        if _Lazy is not None and type(value) is _Lazy:
            value.__class__ = _Deferred
        parent, _, child = name.rpartition(".")
        if parent and parent in sys.modules:
            setattr(sys.modules[parent], child, value)
        return value


NUMERIC = ("numpy", "soundfile")


def numeric():
    """Defer numpy and soundfile until first use (see the module text)."""
    for name in NUMERIC:
        module(name)
