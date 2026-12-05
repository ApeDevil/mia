# SPDX-License-Identifier: GPL-3.0-or-later
"""Named Productions (Mia 0.10, M3/M4): how performed music becomes delivered audio.

A Production is complete and self-contained: channels (one per Track identity, in summation order), group and
aux buses, master processing, loudness and delivery. It never holds notes, phrases, directives or audio. A Track
without a channel entry gets the version-stable default channel of the Production's ``defaults`` version.

*Legacy* is the 0.9 pipeline expressed as a Production: it is derived from the Track mix fields, vocal ensemble
overrides and the manifest's mastering, and it is what renders when no named Production is selected. Deriving
a named Production from Legacy copies that configuration; it renders sample-identically at every stage.
"""
from typing import Annotated, Literal

import numpy as np
from pydantic import Field, StringConstraints, model_validator

from .model import Point, Strict
from . import processors
from .automation import Lane, validate as validate_automation
from .timemap import frame_beats

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
LEGACY = "legacy"
MASTER = "master"
DEFAULTS_VERSION = 1
MAX_DEPTH = 8
MAX_INSERTS = 16
LEGACY_GROUPS = ("classical", "electronic")


class Insert(Strict):
    """One processor in an ordered insert chain."""
    id: EntityId
    processor: str
    parameters: dict[str, float] = Field(default_factory=dict)
    bypass: bool = False

    @model_validator(mode="after")
    def known(self):
        processors.resolve(self.processor, self.parameters)
        return self


class Send(Strict):
    """A send from a channel to an aux bus, tapped before (pre) or after (post) the channel fader."""
    id: EntityId
    target: EntityId
    level_db: float = Field(ge=-80, le=12)
    tap: Literal["pre-fader", "post-fader"] = "post-fader"


class Channel(Strict):
    """A Track's channel. Order of the inserts is processing order; the fader is gain, balance and automation.

    Tap positions: realization → Performance level curve → inserts → [pre-fader send] → gain → linear balance →
    automation → edge fade → [post-fader send] → output bus."""
    track: EntityId
    output: EntityId
    gain_db: float = Field(default=0, ge=-80, le=24)
    pan: float = Field(default=0, ge=-1, le=1)
    balance_law: Literal["linear-balance"] = "linear-balance"
    automation: list[Point] = Field(default_factory=list, max_length=4096)
    inserts: list[Insert] = Field(default_factory=list, max_length=MAX_INSERTS)
    sends: list[Send] = Field(default_factory=list, max_length=16)
    edge_fade_ms: float = Field(default=20, ge=0, le=1000)


class Bus(Strict):
    """A group bus (sums channels and groups) or an aux return (fed only by sends)."""
    id: EntityId
    name: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    kind: Literal["group", "aux"] = "group"
    output: EntityId = MASTER
    gain_db: float = Field(default=0, ge=-80, le=24)
    inserts: list[Insert] = Field(default_factory=list, max_length=MAX_INSERTS)


class Loudness(Strict):
    """Explicit normalization. `legacy-loudnorm` is FFmpeg two-pass loudnorm (requests linear; its actual mode
    is recorded). `gain` applies one static gain toward the target and never uses dynamic processing: when the
    true peak would exceed the ceiling the gain is reduced and the shortfall reported (`peak_policy` limit-gain)
    or the render is refused (`refuse`). `loudnorm-dynamic` is explicitly selected dynamic normalization (FFmpeg
    two-pass loudnorm in its dynamic mode, recorded as such). `none` delivers the master unchanged."""
    mode: Literal["none", "gain", "loudnorm-dynamic", "legacy-loudnorm"] = "none"
    target_lufs: float = Field(default=-16, ge=-30, le=-8)
    max_true_peak: float = Field(default=-1, ge=-6, le=-.1)
    peak_policy: Literal["limit-gain", "refuse"] = "limit-gain"


class Master(Strict):
    """Master stage: legacy signal-dependent headroom (Legacy only) or an explicit trim, then inserts."""
    headroom: Literal["legacy-peak", "none"] = "none"
    trim_db: float = Field(default=0, ge=-60, le=24)
    inserts: list[Insert] = Field(default_factory=list, max_length=MAX_INSERTS)
    loudness: Loudness = Field(default_factory=Loudness)
    summation: Literal["legacy-dawdreamer"] = "legacy-dawdreamer"


class DefaultChannel(Strict):
    output: EntityId


class Production(Strict):
    id: EntityId
    name: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    description: str | None = Field(default=None, max_length=2000, exclude_if=lambda value: value is None)
    defaults: Literal[1] = DEFAULTS_VERSION
    derived_from: Literal["legacy"] | None = Field(default=None, exclude_if=lambda value: value is None)
    channels: list[Channel] = Field(default_factory=list, max_length=256)
    buses: list[Bus] = Field(min_length=1, max_length=64)
    default_channel: DefaultChannel
    master: Master = Field(default_factory=Master)
    # T1: Production automation lanes; omitted when empty so earlier Productions keep their exact bytes.
    automation: list[Lane] = Field(default_factory=list, max_length=256, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def routing(self):
        validate_routing(self)
        validate_automation(self)
        return self


def validate_routing(production):
    """Refuse dangling, duplicate, cyclic or too-deep routes and invalid targets."""
    buses = {}
    for bus in production.buses:
        if bus.id in buses or bus.id == MASTER:
            raise ValueError(f"Duplicate or reserved bus id {bus.id}")
        buses[bus.id] = bus
    tracks = [channel.track for channel in production.channels]
    if len(tracks) != len(set(tracks)):
        raise ValueError("A Track has more than one channel in this Production")
    groups = {key for key, bus in buses.items() if bus.kind == "group"}
    for channel in [*production.channels, production.default_channel]:
        if channel.output not in groups:
            raise ValueError(f"Channel output {channel.output} is not a group bus of this Production")
    for channel in production.channels:
        targets = [send.target for send in channel.sends]
        if len(targets) != len(set(targets)) or len({s.id for s in channel.sends}) != len(channel.sends):
            raise ValueError(f"Duplicate send on channel {channel.track}")
        for target in targets:
            if buses.get(target) is None or buses[target].kind != "aux":
                raise ValueError(f"Send target {target} is not an aux bus of this Production")
    for bus in buses.values():
        if bus.output != MASTER and (buses.get(bus.output) is None or buses[bus.output].kind != "group"):
            raise ValueError(f"Bus {bus.id} outputs to {bus.output}, which is not a group bus or the master")
    for bus in buses.values():
        seen, current, depth = {bus.id}, bus, 0
        while current.output != MASTER:
            current = buses[current.output]
            depth += 1
            if current.id in seen:
                raise ValueError(f"Bus routing cycle through {current.id}")
            if depth > MAX_DEPTH:
                raise ValueError(f"Bus routing deeper than {MAX_DEPTH} levels")
            seen.add(current.id)
    inserts = [i.id for i in production.master.inserts] + [i.id for b in production.buses for i in b.inserts] \
        + [i.id for c in production.channels for i in c.inserts]
    if len(inserts) != len(set(inserts)):
        raise ValueError("Insert ids must be unique within a Production")
    total = len(inserts) + sum(len(c.sends) for c in production.channels)
    if total > 512:
        raise ValueError("This Production exceeds the processing budget of 512 inserts and sends")


def bus_order(production):
    """Buses in processing order: every bus after all buses feeding it, ties in authored order."""
    remaining = list(production.buses)
    ordered = []
    while remaining:
        for bus in remaining:
            feeders = [b for b in remaining if b.output == bus.id]
            if not feeders:
                ordered.append(bus)
                remaining.remove(bus)
                break
    return ordered


# ---------------------------------------------------------------------------------------------- Legacy derivation

def legacy_channel(track):
    """The 0.9 channel of an execution Track (ensemble overrides already applied by execution)."""
    effects = track.effects.model_dump()
    return Channel(track=track.id, output=track.bus, gain_db=track.gain_db, pan=track.pan,
                   automation=list(track.expression or []),
                   inserts=[Insert(id=f"fx-{track.id}"[:96], processor="legacy.track_effects", parameters=effects)])


def legacy(p, *, identity=LEGACY, name="Legacy"):
    """The Legacy Production of an execution project: exactly what 0.9 rendered."""
    return Production(
        id=identity, name=name, derived_from="legacy",
        channels=[legacy_channel(t) for t in p.tracks],
        buses=[Bus(id=g, name=g.capitalize()) for g in LEGACY_GROUPS],
        default_channel=DefaultChannel(output=LEGACY_GROUPS[0]),
        master=Master(headroom="legacy-peak",
                      inserts=[Insert(id="master-compressor", processor="legacy.compressor",
                                      parameters={"threshold_db": p.mastering.compressor_threshold,
                                                  "ratio": p.mastering.compressor_ratio})],
                      loudness=Loudness(mode="legacy-loudnorm", target_lufs=p.mastering.target_lufs,
                                        max_true_peak=p.mastering.max_true_peak)))


def blank(identity, name):
    """A new Production: one group bus, unity defaults, no processing, no normalization."""
    return Production(id=identity, name=name, buses=[Bus(id="main", name="Main")],
                      default_channel=DefaultChannel(output="main"))


def find(source, production=None):
    """The authored Production a render uses: a named one, the selected one, or None for Legacy."""
    if production == LEGACY:
        return None
    productions = getattr(source, "productions", None) or []
    wanted = getattr(source, "selected_production", None) if production is None else production
    if wanted is None:
        return None
    item = next((item for item in productions if item.id == wanted), None)
    if item is None:
        raise ValueError(f"Unknown Production {wanted}")
    return item


def channel_for(production, track):
    """The channel of a Track: its entry, or the default channel of the Production's defaults version."""
    entry = next((c for c in production.channels if c.track == track.id), None)
    if entry is not None:
        return entry
    if production.defaults != 1:
        raise ValueError(f"Unsupported channel defaults version {production.defaults}")
    return Channel(track=track.id, output=production.default_channel.output)


def summation_order(production, tracks):
    """Channels sum in the Production's channel order (persistent routing identities), then defaulted Tracks
    in Track order. For Legacy this is exactly the 0.9 Track order."""
    present = {t.id: t for t in tracks}
    listed = [present[c.track] for c in production.channels if c.track in present]
    return listed + [t for t in tracks if t.id not in {c.track for c in production.channels}]


# ---------------------------------------------------------------------------------------------- Signal

def run_inserts(inserts, x, rate, lanes=None, tempo=None):
    """An insert chain; an insert with an automated parameter runs through tools.automation."""
    from .automation import apply_insert
    for insert in inserts:
        if insert.bypass:
            continue
        lane = next((lane for key, lane in (lanes or {}).items() if key[0] == "insert" and key[4] == insert.id), None)
        x = apply_insert(insert, lane, x, rate, tempo) if lane is not None else processors.apply(insert.processor, insert.parameters, x, rate)
    return x


def channel_signal(x, channel, rate, tempo, *, on_pre_fader=None, lanes=None):
    """Inserts, fader (gain, linear balance, automation), edge fade. Legacy arithmetic order and dtype.
    Production automation lanes (T1) replace the static fader gain or balance per sample."""
    from .automation import control, gain_envelope
    x = run_inserts(channel.inserts, x, rate, lanes, tempo)
    if on_pre_fader is not None:
        on_pre_fader(x.copy())
    lanes = lanes or {}
    fader = lanes.get(("channel", channel.track, None, None, None, "gain_db"))
    balance = lanes.get(("channel", channel.track, None, None, None, "pan"))
    if fader is None:
        x *= 10 ** (channel.gain_db / 20)
    else:
        x *= gain_envelope(fader, x.shape[1], rate, tempo)
    if balance is None:
        x[0] *= min(1, 1 - channel.pan)
        x[1] *= min(1, 1 + channel.pan)
    else:
        pan = control(balance, x.shape[1], rate, tempo)
        x[0] *= np.minimum(1, 1 - pan).astype(np.float32)
        x[1] *= np.minimum(1, 1 + pan).astype(np.float32)
    if channel.automation:
        env = np.interp(frame_beats(x.shape[1], rate, tempo), [v.beat for v in channel.automation],
                        [v.value for v in channel.automation]).astype(np.float32)
        x *= env
    fade = min(round(channel.edge_fade_ms / 1000 * rate), x.shape[1])
    if fade:
        x[:, -fade:] *= np.linspace(1, 0, fade)
    return x


def gain(x, db):
    if db:
        x *= 10 ** (db / 20)
    return x


def describe(production):
    """JSON form of a Production for records and identities."""
    return production.model_dump(mode="json")
