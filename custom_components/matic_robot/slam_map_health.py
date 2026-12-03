"""Content-free map health and cross-layer coverage."""

from collections.abc import Collection, Set
from dataclasses import dataclass

from .map_schema import MapBootstrapState, MapHealthState, MapStreamState


@dataclass(frozen=True, slots=True)
class SlamMapHealth:
    """Bounded, content-free health details for the private map cache."""

    state: MapHealthState
    complete: bool
    truncated: bool
    photo_tiles: int
    structure_tiles: int
    overlapping_tiles: int
    layer_overlap: float
    dropped_photo_tiles: int
    dropped_structure_tiles: int
    invalid_tiles: int
    stream_state: MapStreamState
    stream_failures: int
    bootstrap_state: MapBootstrapState
    bootstrap_photo_seen: bool
    bootstrap_structure_seen: bool
    bootstrap_failures: int


def map_health_state(
    truncated: bool,
    stream: MapStreamState,
    invalid_tiles: int,
    complete: bool,
    *,
    empty: bool,
) -> MapHealthState:
    if truncated:
        return "truncated"
    if stream == "retrying" or invalid_tiles:
        return "degraded"
    if complete:
        return "ready"
    if empty:
        return "empty" if stream == "idle" else "collecting"
    return "incomplete"


def combined_stream_state(states: Collection[MapStreamState]) -> MapStreamState:
    if "retrying" in states:
        return "retrying"
    if states and all(state == "connected" for state in states):
        return "connected"
    if any(state in ("connecting", "connected") for state in states):
        return "connecting"
    return "idle"


def layer_overlap(photo: Set[str], structure: Set[str]) -> tuple[int, float]:
    """Return content-free cross-layer page-grid coverage."""
    largest_layer = max(len(photo), len(structure))
    if largest_layer == 0:
        return 0, 0.0
    overlap = len(photo & structure)
    return overlap, overlap / largest_layer
