# SPDX-License-Identifier: GPL-3.0-or-later
"""Analysis methods, typed Observations, their disposable cache, pinning and staleness.

An Observation's identity is the digest of what it depends on: method, version and implementation digest, parameters, scope,
knowledge collection references and the digests of the musical-view facets the method reads. The
source revision is provenance, not identity, so an edit that does not touch a method's facets (a mix
change, a rename, a velocity change for a duration-weighted key estimate) leaves the observation current.

Observations are never written into the score. The cache under .studio/.cache/mia/observations is
disposable; `analysis_pin` retains an exact copy in the project's Review/Analysis folder.
"""
from functools import lru_cache
from pathlib import Path
import json
from dataclasses import dataclass, field
from typing import Callable

from pydantic import BaseModel, ConfigDict, ValidationError

from . import paths
from .intelligence_contracts import Observation, Scope
from .mia_sound import atomic_json, canonical, digest
from .musical_view import FACETS, PERFORMANCE_FACETS, attach_performance, build, facets, select, source_bytes


class Parameters(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True)
class Method:
    id: str
    version: int
    category: str
    level: str
    purpose: str
    facets: tuple[str, ...]
    applicability: str
    compute: Callable                      # (view, rows, parameters) -> Outcome
    parameters: type[BaseModel] = Parameters
    knowledge: Callable = lambda parameters: ()   # parameters -> collection ids
    # Material the method reads beyond the scope (e.g. a motif search space): (view, parameters) -> rows.
    context: Callable = lambda view, parameters: []
    # Inputs outside the musical view, e.g. a render: (view, parameters) -> {facet name: digest}.
    extra: Callable = lambda view, parameters: {}
    score: dict | None = None
    # "score": the method reads the musical view. "audio": it reads one audio subject (tools/audio_subjects.py) and
    # compute is (signal, rate, subject, parameters) -> Outcome; it never needs a score.
    subject: str = "score"

    def describe(self):
        return {"id": self.id, "version": self.version, "category": self.category, "level": self.level,
                "purpose": self.purpose, "facets": list(self.facets),
                "knowledge": sorted(set(self.knowledge(self.parameters()))) if self._defaults_valid() else [],
                "applicability": self.applicability, "score": self.score, "subject": self.subject,
                "parameters_schema": self.parameters.model_json_schema()}

    def _defaults_valid(self):
        try:
            self.parameters()
            return True
        except ValidationError:
            return False


@dataclass
class Outcome:
    status: str
    result: object = None
    assumptions: list = field(default_factory=list)
    reason: str | None = None


_METHODS = {}


def register(method):
    if method.id in _METHODS:
        raise RuntimeError(f"Duplicate analysis method {method.id}")
    _METHODS[method.id] = method
    return method


def registry():
    from . import (analysis_acoustic, analysis_audio, analysis_development, analysis_harmony, analysis_motif,  # noqa: F401  Registers the methods.
                   analysis_performance, analysis_production, analysis_symbolic)
    return _METHODS


def get_method(identifier):
    table = registry()
    if identifier not in table:
        raise ValueError(f"Unknown analysis method {identifier}")
    return table[identifier]


def methods():
    return {"methods": [m.describe() for m in sorted(registry().values(), key=lambda m: m.id)]}


def knowledge_references(ids):
    from .music_theory.knowledge import reference
    return [reference(i) for i in sorted(set(ids))]


def cache_file(observation_id):
    if len(observation_id) != 64 or any(c not in "0123456789abcdef" for c in observation_id):
        raise ValueError("Invalid observation identity")
    return paths.resolve(f"studio:.cache/mia/observations/{observation_id}.json")


def pinned_file(project_id, observation_id):
    cache_file(observation_id)
    return paths.resolve(f"project:Review/Analysis/{observation_id}.json", project_id)


def _scope(scope):
    try:
        return Scope.model_validate(scope or {}).model_dump(exclude_none=True, mode="json")
    except ValidationError as error:
        raise ValueError(f"Invalid scope: {error.errors(include_url=False)}") from None


def _parameters(selected, parameters):
    try:
        return selected.parameters.model_validate(parameters or {})
    except ValidationError as error:
        raise ValueError(f"Invalid parameters for {selected.id}: {error.errors(include_url=False)}") from None


def reads_performance(selected):
    return any(name in PERFORMANCE_FACETS for name in selected.facets)


def performed_view(view, selected, typed):
    """A copy of the view with the method's Performance attached, for methods that read the performed layer."""
    if not reads_performance(selected):
        return view
    import copy
    from .composition import read_project
    raw, _ = source_bytes(view["source"]["project_id"], view["source"]["revision"])
    return attach_performance(copy.deepcopy(view), read_project(raw), typed.performance)


def read_rows(view, rows, selected, typed):
    """Scope rows followed by any additional context rows, each occurrence once, in a stable order."""
    from .musical_view import ref_key
    seen, result = set(), []
    for row in [*rows, *selected.context(view, typed)]:
        key = ref_key(row["ref"])
        if key not in seen:
            seen.add(key)
            result.append(row)
    return result


# Declared implementation dependencies. A method's implementation digest covers its own module, the
# shared modules below and, per module, the helpers and runtime libraries it is known to use. This is a
# declared set, not a proof of every transitive dependency: other changes that alter a method's output
# (for example in composition parsing) must raise the method version.
IMPLEMENTATION_COMMON = ("analysis.py", "musical_view.py", "music_theory/__init__.py", "music_theory/chords.py",
                         "music_theory/interval.py", "music_theory/keys.py", "music_theory/knowledge.py",
                         "music_theory/pcset.py", "music_theory/pitch.py")
IMPLEMENTATION_MODULES = {"tools.analysis_motif": ("analysis_symbolic.py",), "tools.analysis_harmony": ("analysis_symbolic.py",),
                          "tools.analysis_development": ("analysis_symbolic.py", "analysis_motif.py"),
                          "tools.analysis_performance": ("performance.py", "capabilities.py", "timemap.py",
                                                         "vocal_expression.py", "composition.py"),
                          "tools.analysis_production": ("analysis_acoustic.py", "mastering.py", "production.py"),
                          "tools.analysis_audio": ("audio_subjects.py", "pcm.py")}
IMPLEMENTATION_RUNTIME = {"tools.analysis_acoustic": ("librosa", "numpy", "scipy"), "tools.analysis_production": ("numpy", "scipy"),
                          "tools.analysis_audio": ("librosa", "numpy", "scipy", "soundfile")}


@lru_cache(maxsize=None)
def _implementation(source):
    import hashlib
    return hashlib.sha256(Path(source).read_bytes()).hexdigest()


def implementation(selected):
    """Digest of the declared code and runtime libraries that compute a method. A corrected implementation
    never serves an older cached result even when its declared version was not raised."""
    import importlib.metadata
    import inspect
    module = selected.compute.__module__
    base = Path(__file__).parent
    files = {Path(inspect.getsourcefile(selected.compute)).name, *IMPLEMENTATION_COMMON, *IMPLEMENTATION_MODULES.get(module, ())}
    code = {name: _implementation(base / name) for name in sorted(files)}
    runtime = {name: importlib.metadata.version(name) for name in IMPLEMENTATION_RUNTIME.get(module, ())}
    return digest({"code": code, "runtime": runtime})


def identity(project_id, selected, scope, parameters, knowledge, dependencies):
    """Content address of an Observation. It includes the owning project: identical inputs in two projects
    are two Observations, each with its own source."""
    return digest({"project": project_id, "method": [selected.id, selected.version], "implementation": implementation(selected), "scope": scope,
                   "parameters": parameters, "knowledge": knowledge, "facets": dependencies})


def run(project_id, method, revision=None, scope=None, parameters=None, *, view=None, subject=None):
    """Run one method on an exact revision (the current one when omitted). Audio methods take a `subject` instead of
    a scope; the revision is then provenance only."""
    selected = get_method(method)
    scope = _scope(scope)
    typed = _parameters(selected, parameters)
    params = typed.model_dump(mode="json")
    if (selected.subject == "audio") != (subject is not None):
        raise ValueError(f"{selected.id} needs " + ("an audio subject" if selected.subject == "audio" else "no audio subject; it reads the score"))
    if selected.subject == "audio" and scope:
        raise ValueError("Audio methods take a subject, not a musical scope")
    if view is None:
        raw, sha = source_bytes(project_id, revision)
        view = build(raw, sha)
    if selected.subject == "audio":
        return _run_audio(project_id, selected, typed, params, view, subject)
    view = performed_view(view, selected, typed)
    rows = select(view, scope)
    knowledge = knowledge_references(selected.knowledge(typed))
    dependencies = {**facets(view, read_rows(view, rows, selected, typed), selected.facets), **selected.extra(view, typed)}
    observation_id = identity(view["source"]["project_id"], selected, scope, params, knowledge, dependencies)
    file = cache_file(observation_id)
    if file.exists():
        cached = Observation.model_validate_json(file.read_bytes())
        return {"observation": cached.model_dump(mode="json"), "cache": "hit", "pinned": False,
                "currency": {"status": "current", "revision": view["source"]["revision"], "changed": [], "reason": None}}
    outcome = selected.compute(view, rows, typed)
    observation = Observation(
        id=observation_id, method={"id": selected.id, "version": selected.version}, category=selected.category,
        status=outcome.status, scope=scope, parameters=params,
        source={k: view["source"][k] for k in ("project_id", "revision", "project_revision")},
        dependencies={"facets": dependencies, "knowledge": knowledge, "implementation": implementation(selected)},
        assumptions=outcome.assumptions,
        score=selected.score, result=outcome.result, reason=outcome.reason)
    value = observation.model_dump(mode="json")
    canonical(value)  # Rejects NaN or infinities before anything is cached.
    try:
        atomic_json(file, value)
    except FileExistsError:
        pass  # A concurrent identical computation already cached the same content-addressed record.
    return {"observation": value, "cache": "miss", "pinned": False,
            "currency": {"status": "current", "revision": view["source"]["revision"], "changed": [], "reason": None}}


def _run_audio(project_id, selected, typed, params, view, request):
    from . import audio_subjects
    subject, signal, rate = audio_subjects.resolve(project_id, request)
    dependencies = audio_subjects.dependency(subject)
    knowledge = knowledge_references(selected.knowledge(typed))
    observation_id = identity(view["source"]["project_id"], selected, {"subject": subject}, params, knowledge, dependencies)
    current = {"status": "current", "revision": view["source"]["revision"], "changed": [], "reason": None}
    file = cache_file(observation_id)
    if file.exists():
        cached = Observation.model_validate_json(file.read_bytes())
        return {"observation": cached.model_dump(mode="json"), "cache": "hit", "pinned": False, "currency": current}
    import time
    started = time.perf_counter()
    outcome = selected.compute(signal, rate, subject, typed)
    observation = Observation(
        id=observation_id, method={"id": selected.id, "version": selected.version}, category=selected.category,
        status=outcome.status, scope={}, subject=subject, parameters=params,
        source={k: view["source"][k] for k in ("project_id", "revision", "project_revision")},
        dependencies={"facets": dependencies, "knowledge": knowledge, "implementation": implementation(selected)},
        assumptions=outcome.assumptions, score=selected.score, result=outcome.result, reason=outcome.reason,
        cost={"seconds": round(time.perf_counter() - started, 3), "audio_seconds": round(len(signal) / rate, 3)})
    value = observation.model_dump(mode="json")
    canonical(value)
    try:
        atomic_json(file, value)
    except FileExistsError:
        pass
    return {"observation": value, "cache": "miss", "pinned": False, "currency": current}


def _audio_currency(observation, project_id, selected, sha):
    from . import audio_subjects
    try:
        subject, _, _ = audio_subjects.resolve(project_id, audio_subjects.request_of(observation.subject))
    except (ValueError, FileNotFoundError, OSError) as error:
        return {"status": "unresolved", "revision": sha, "changed": ["audio"], "reason": f"The analysed audio no longer resolves: {error}"}
    changed = sorted(k for k, v in audio_subjects.dependency(subject).items() if observation.dependencies.facets.get(k) != v)
    typed = selected.parameters.model_validate(observation.parameters)
    current_knowledge = {k["id"]: k["digest"] for k in knowledge_references(selected.knowledge(typed))}
    changed += sorted(f"knowledge:{k.id}" for k in observation.dependencies.knowledge if current_knowledge.get(k.id) != k.digest)
    if changed:
        return {"status": "stale", "revision": sha, "changed": changed, "reason": "The analysed audio or knowledge changed"}
    return {"status": "current", "revision": sha, "changed": [], "reason": None}


def currency(observation, project_id):
    """Compare an observation's dependencies with the current revision of its project."""
    raw, sha = source_bytes(project_id)
    view = build(raw, sha)
    try:
        selected = get_method(observation.method.id)
    except ValueError:
        return {"status": "unresolved", "revision": sha, "changed": [], "reason": "The method is no longer available"}
    if selected.version != observation.method.version:
        return {"status": "stale", "revision": sha, "changed": ["method"], "reason": "The method version changed"}
    recorded = observation.dependencies.implementation
    if recorded is not None and recorded != implementation(selected):
        return {"status": "stale", "revision": sha, "changed": ["implementation"],
                "reason": "The method's implementation changed since this observation was computed; it is historical evidence of the earlier code. Run the analysis again for a current result"}
    if observation.subject is not None:
        return _audio_currency(observation, project_id, selected, sha)
    try:
        typed = selected.parameters.model_validate(observation.parameters)
        view = performed_view(view, selected, typed)
        rows = select(view, observation.scope)
    except (ValidationError, ValueError) as error:
        return {"status": "unresolved", "revision": sha, "changed": ["selection"], "reason": str(error)}
    try:
        known = FACETS + PERFORMANCE_FACETS
        now = {**facets(view, read_rows(view, rows, selected, typed), [f for f in observation.dependencies.facets if f in known]),
               **selected.extra(view, typed)}
    except (ValidationError, ValueError) as error:
        return {"status": "unresolved", "revision": sha, "changed": ["selection"], "reason": str(error)}
    changed = sorted(name for name, value in observation.dependencies.facets.items() if now[name] != value)
    try:
        current_knowledge = {k["id"]: k["digest"] for k in knowledge_references(selected.knowledge(typed))}
    except (ValidationError, ValueError) as error:
        return {"status": "unresolved", "revision": sha, "changed": ["knowledge"], "reason": str(error)}
    changed += sorted(f"knowledge:{k.id}" for k in observation.dependencies.knowledge if current_knowledge.get(k.id) != k.digest)
    if changed:
        return {"status": "stale", "revision": sha, "changed": changed, "reason": "Inputs changed since this observation was computed"}
    if recorded is None:
        return {"status": "unverified", "revision": sha, "changed": [],
                "reason": "Musical inputs and knowledge are unchanged, but this observation predates implementation digests, so "
                          "whether the current code would give the same result cannot be verified. Run the analysis again for a current result"}
    return {"status": "current", "revision": sha, "changed": [], "reason": None}


def _load(project_id, observation_id):
    pinned = pinned_file(project_id, observation_id)
    for file, source in ((pinned, "pinned"), (cache_file(observation_id), "hit")):
        if file.exists():
            observation = Observation.model_validate_json(file.read_bytes())
            if observation.id != observation_id or observation.source.project_id != _project_id(project_id):
                raise ValueError("Observation record does not belong to this project or identity")
            return observation, source, file is pinned
    raise ValueError("Unknown observation; run the analysis again")


def _project_id(project_id):
    return json.loads(paths.locate(project_id).read_bytes())["id"]


def inspect(project_id, observation_id):
    observation, source, pinned = _load(project_id, observation_id)
    return {"observation": observation.model_dump(mode="json"), "cache": source, "pinned": pinned,
            "currency": currency(observation, project_id)}


def evidence(project_id):
    """Retained (pinned) Observations of a project with their currency, newest source revision first.
    Records are read as retained; nothing is recomputed or rewritten."""
    folder = paths.resolve("project:Review/Analysis", project_id)
    items = []
    for file in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            observation = Observation.model_validate_json(file.read_bytes())
        except (ValidationError, ValueError):
            items.append({"id": file.stem, "readable": False})
            continue
        items.append({"id": observation.id, "readable": True, "method": observation.method.model_dump(),
                      **({"subject": observation.subject} if observation.subject is not None else {}),
                      "category": observation.category, "status": observation.status,
                      "source": observation.source.model_dump(), "scope": observation.scope,
                      "has_implementation_digest": observation.dependencies.implementation is not None,
                      "currency": currency(observation, project_id)})
    items.sort(key=lambda item: (not item["readable"], -(item.get("source") or {}).get("project_revision", 0)))
    return {"project_id": project_id, "evidence": items}


def pin(project_id, observation_id):
    """Retain an observation as immutable project Review evidence. Pinning never edits the score."""
    observation, _, _ = _load(project_id, observation_id)
    target = pinned_file(project_id, observation_id)
    value = observation.model_dump(mode="json")
    if target.exists():
        if json.loads(target.read_bytes()) != value:
            raise ValueError("A different pinned observation already uses this identity")
    else:
        try:
            atomic_json(target, value)
        except FileExistsError:
            pass
    return {"observation": value, "cache": "pinned", "pinned": True, "currency": currency(observation, project_id)}
