# SPDX-License-Identifier: GPL-3.0-or-later
"""Authoritative, presentation-free sound construction data."""
from typing import Annotated, Literal

from pydantic import Field

from .model import Strict

SAMPLE_RATE = 48_000
MAX_NODES = 32
MAX_CONNECTIONS = 64
MAX_SECONDS = 8
Identifier = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]{0,47}$")]
Number = Annotated[float, Field(strict=True, allow_inf_nan=False)]


class Node(Strict):
    id: Identifier
    primitive: Identifier
    parameters: dict[Identifier, Number] = Field(default_factory=dict, max_length=12)


class Port(Strict):
    node: Identifier
    port: Identifier = "out"


class Connection(Strict):
    source: Port
    target: Port


class Modulation(Strict):
    source: Port
    node: Identifier
    parameter: Identifier
    depth: Number
    offset: Number = 0.0


class ExposedParameter(Strict):
    id: Identifier
    label: str = Field(min_length=1, max_length=48)
    node: Identifier
    parameter: Identifier


class SoundGraph(Strict):
    schema_version: Literal[1] = 1
    registry_version: Literal[1] = 1
    sample_rate: Literal[48000] = SAMPLE_RATE
    duration: Number = Field(ge=.125, le=MAX_SECONDS)
    nodes: list[Node] = Field(min_length=1, max_length=MAX_NODES)
    connections: list[Connection] = Field(default_factory=list, max_length=MAX_CONNECTIONS)
    modulation: list[Modulation] = Field(default_factory=list, max_length=MAX_CONNECTIONS)
    exposed: list[ExposedParameter] = Field(default_factory=list, max_length=24)
    output: Port
