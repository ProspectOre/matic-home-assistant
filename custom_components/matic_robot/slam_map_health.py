"""Content-free map health and cross-layer coverage."""

from collections.abc import Collection, Set
from dataclasses import dataclass

from .map_schema import MapBootstrapState, MapHealthState, MapStreamState


@dataclass(frozen=True, slots=True)
class SlamMapHealth:
    """Bounded, content-free health details for the private map cache."""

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
    live_verified: bool

    @property
    def unsupported(self) -> bool:
        """Whether the robot sent map pages and a whole layer of them can't be read.

        A first read that failed says nothing about the pages, and one bad page
        beside readable ones is damage, not a format this integration lacks.
        """
        return (
            self.invalid_tiles > 0
            and not self.live_verified
            and self.bootstrap_state == "complete"
            and not (self.bootstrap_photo_seen and self.bootstrap_structure_seen)
        )

    @property
    def state(self) -> MapHealthState:
        """The one word for this map's health, worst first."""
        if self.unsupported:
            return "unsupported"
        if self.truncated:
            return "truncated"
        if self.stream_state == "retrying" or self.invalid_tiles:
            return "degraded"
        if self.complete:
            return "ready"
        if not self.photo_tiles and not self.structure_tiles:
            return "empty" if self.stream_state == "idle" else "collecting"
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
