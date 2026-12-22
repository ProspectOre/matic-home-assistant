"""Bounded SLAM pages awaiting two-layer confirmation of a map mission."""

from __future__ import annotations

import asyncio
from collections import OrderedDict, deque
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from operator import attrgetter
from time import monotonic

from google.protobuf.message import DecodeError

from .client import (
    HermesCollectionEntry,
    MaticHermesClient,
    SlamStructureTile,
    SlamTile,
)
from .map_schema import MapStreamState
from .slam_decoded_map import PageDigests, SlamMapIdentity
from .slam_snapshot import (
    enforce_collection_bounds,
    entry_bytes,
    increment_count,
    tile_key,
)

# A reopened stream sends its saved pages first, one acknowledgment at a time.
RESEND_WINDOW_SECONDS = 60
RESEND_CHECK_TIMEOUT = 4


@dataclass(slots=True)
class MissionCandidate:
    """Bounded pages waiting for cross-layer mission confirmation."""

    generation: int
    first_seen_at: float
    entries: dict[str, HermesCollectionEntry]
    structure_entries: dict[str, HermesCollectionEntry]
    mission_id: int | None
    blocks_active: bool = True
    truncated: bool = False
    dropped_photo_tiles: int = 0
    dropped_structure_tiles: int = 0
    raw_bytes: int = 0
    digests: PageDigests = field(default_factory=PageDigests)


class MissionCandidates:
    """Keep pending missions by recency and remember superseded missions."""

    def __init__(self, retired_limit: int) -> None:
        self.pending: OrderedDict[str, MissionCandidate] = OrderedDict()
        self.retired: deque[str] = deque(maxlen=retired_limit)
        self._candidate_generation = 0
        self.selection_pending = False
        # Layers whose stream reopened and has delivered nothing since.
        self._reopened: set[bool] = set()
        # Per layer, the inactive floors' pages a reopened stream may resend.
        self._resendable: dict[bool, set[tuple[str, str]]] = {}
        self._resend_until = 0.0

    def clear(self) -> None:
        self.pending.clear()
        self.retired.clear()
        self._resendable.clear()
        self._candidate_generation = 0
        self.selection_pending = False

    def follow_stream(self, structural: bool, state: MapStreamState) -> None:
        """Expect nothing of a new subscription until the floor is read again."""
        if state == "connecting":
            self._resendable.pop(structural, None)
            self._reopened.add(structural)

    async def async_expect(
        self,
        client: MaticHermesClient,
        structural: bool,
        verified_mission: Callable[[], int | None],
    ) -> None:
        """Before a reopened layer's first page, learn what it may send again.

        A subscription starts with every page the robot keeps, other floors'
        included. One identical copy of a page already held for an inactive
        floor says nothing about a floor switch, provided the robot still
        selects the verified floor since the stream reopened.
        """
        if structural not in self._reopened:
            return
        self._reopened.remove(structural)
        if verified_mission() is None or not self.pending:
            return
        try:
            async with asyncio.timeout(RESEND_CHECK_TIMEOUT):
                state = await client.async_get_displayed_mission()
        except Exception:
            # Without the robot's answer every page counts as a possible switch.
            return
        if (
            state.active_floor is None
            or state.active_floor.mission_id != verified_mission()
        ):
            return
        self._resend_until = monotonic() + RESEND_WINDOW_SECONDS
        self._resendable[structural] = {
            (token, key)
            for token, candidate in self.pending.items()
            if not candidate.blocks_active
            for key in (
                candidate.structure_entries if structural else candidate.entries
            )
        }

    def _is_resend(
        self, candidate: MissionCandidate, page: tuple[str, str], structural: bool
    ) -> bool:
        """Use up a page's one expected resend; a second copy is new evidence."""
        expected = self._resendable.get(structural, set())
        if page not in expected:
            return False
        expected.remove(page)
        return not (
            self.selection_pending
            or candidate.blocks_active
            or monotonic() > self._resend_until
        )

    def select(self, mission_id: int | None) -> None:
        self.selection_pending = False
        self._resendable.clear()
        self.pending = OrderedDict(
            (token, candidate)
            for token, candidate in self.pending.items()
            if mission_id is not None and candidate.mission_id == mission_id
        )
        # A mapped floor can become current again later in the same HA session.
        # Explicit robot selection makes those pages authoritative, rather than
        # delayed evidence from the previously selected floor.
        self.retired.clear()

    @property
    def blocks_active(self) -> bool:
        return self.selection_pending or any(
            candidate.blocks_active for candidate in self.pending.values()
        )

    async def async_confirm_inactive(
        self,
        client: MaticHermesClient,
        identity: SlamMapIdentity | None,
        read: Callable[
            [MaticHermesClient, str, bool, str],
            Coroutine[None, None, tuple[HermesCollectionEntry, ...]],
        ],
    ) -> bool:
        """Distinguish retained pages from a switch before the normal deadline.

        Require both live layers, then read the robot's actual selection without
        an expected-floor override. Never apply snapshot tiles over newer data.
        """
        if identity is None or identity.mission_id is None:
            return False
        try:
            async with asyncio.timeout(4):
                async with asyncio.TaskGroup() as group:
                    photo = group.create_task(
                        read(
                            client, "map_compressed_rgb", False, identity.mission_token
                        )
                    )
                    structure = group.create_task(
                        read(client, "map_integrated", True, identity.mission_token)
                    )
                if not photo.result() or not structure.result():
                    return False
                state = await client.async_get_displayed_mission()
        except Exception:
            # A failed snapshot is never evidence for either floor.
            return False
        floors = {
            floor.mission_id: floor.mission_token for floor in state.mapped_floors
        }
        return (
            state.active_floor is not None
            and state.active_floor.mission_id == identity.mission_id
            and state.active_floor.mission_token == identity.mission_token
            and all(
                candidate.mission_id is not None
                and candidate.mission_id != identity.mission_id
                and floors.get(candidate.mission_id) == token
                for token, candidate in self.pending.items()
                if candidate.blocks_active
            )
        )

    def relax_before(self, cutoff: float) -> bool:
        relaxed = False
        for candidate in self.pending.values():
            if candidate.blocks_active and candidate.first_seen_at <= cutoff:
                candidate.blocks_active = False
                relaxed = True
        return relaxed

    def latest_complete(
        self, expected_mission_id: int | None
    ) -> tuple[str, MissionCandidate] | None:
        best: tuple[str, MissionCandidate] | None = None
        for token, candidate in self.pending.items():
            if self.can_promote(candidate, expected_mission_id) and (
                best is None or candidate.generation > best[1].generation
            ):
                best = token, candidate
        return best

    def add_page(
        self,
        entry: HermesCollectionEntry,
        tile: SlamTile | SlamStructureTile,
        digest: bytes,
        *,
        structural: bool,
        allow_retired: bool,
        blocks_active: bool,
        now: float,
        max_missions: int,
    ) -> MissionCandidate | None:
        """Admit the page and classify whether active-map proof needs renewing."""
        mission_token = tile.mission_token
        if mission_token in self.retired and not allow_retired:
            return None
        if (candidate := self.pending.get(mission_token)) is None:
            if len(self.pending) >= max_missions:
                evicted_token, _candidate = self.pending.popitem(last=False)
                self.retired.append(evicted_token)
            self._candidate_generation += 1
            candidate = MissionCandidate(
                generation=self._candidate_generation,
                first_seen_at=now,
                entries={},
                structure_entries={},
                mission_id=tile.mission_id,
                blocks_active=blocks_active,
            )
            self.pending[mission_token] = candidate
        else:
            self.pending.move_to_end(mission_token)
            if (
                candidate.mission_id is not None
                and tile.mission_id is not None
                and candidate.mission_id != tile.mission_id
            ):
                raise DecodeError("candidate SLAM mission identity is inconsistent")
            if candidate.mission_id is None:
                candidate.mission_id = tile.mission_id
        target = candidate.structure_entries if structural else candidate.entries
        key = tile_key(tile)
        digests = candidate.digests.layer(structural)
        previous = target.get(key)
        resent = self._is_resend(candidate, (mission_token, key), structural)
        fresh_page = (
            previous is None
            or digests[key] != digest
            or (previous.sequence_start_ns, previous.sequence_no)
            != (entry.sequence_start_ns, entry.sequence_no)
        )
        if (
            self.selection_pending
            and candidate.blocks_active
            and not fresh_page
            and entry.sequence_start_ns is not None
            and entry.sequence_no is not None
        ):
            # The map is already fenced. An identical tracked transmission
            # adds no evidence and must not retire the in-flight floor proof.
            return None
        candidate.raw_bytes += entry_bytes(entry) - entry_bytes(previous)
        target[key] = entry
        unchanged = previous is not None and digests[key] == digest
        digests[key] = digest
        if resent and unchanged:
            return None
        # Fresh candidate evidence starts a bounded classification window.
        # Even an unchanged replay remains contrary live-stream evidence and
        # must immediately fail closed; ``blocks_active`` only controls whether
        # delayed active pages may subsequently re-establish two-layer proof.
        if blocks_active and fresh_page:
            if not candidate.blocks_active:
                candidate.first_seen_at = now
            candidate.blocks_active = True
        return candidate

    def promote(
        self, token: str, candidate: MissionCandidate, previous_token: str | None
    ) -> None:
        """Remove the selected candidate and retire older missions."""
        if previous_token is not None:
            self.retired.append(previous_token)
        for older_token, pending in tuple(self.pending.items()):
            if pending.generation < candidate.generation:
                self.pending.pop(older_token)
                self.retired.append(older_token)
        self.pending.pop(token)

    def can_promote(
        self, candidate: MissionCandidate, expected_mission_id: int | None
    ) -> bool:
        """Return whether no newer unclassified candidate outranks ``candidate``."""
        return (
            not self.selection_pending
            and bool(candidate.entries and candidate.structure_entries)
            and (
                expected_mission_id is None
                or candidate.mission_id == expected_mission_id
            )
            and not any(
                pending.blocks_active and pending.generation > candidate.generation
                for pending in self.pending.values()
            )
        )

    def enforce_bounds(
        self,
        candidate: MissionCandidate,
        *,
        max_tiles: int,
        max_bytes: int,
        max_counter: int,
    ) -> None:
        """Bound one candidate, then the raw bytes shared by all candidates."""
        self._bound_candidate(
            candidate,
            max_tiles=max_tiles,
            max_counter=max_counter,
            max_bytes=max_bytes,
        )
        # Older candidates yield first: the newest observed mission remains
        # authoritative until classified. The newest candidate only shrinks
        # once every other candidate is empty.
        excess = self.raw_bytes - max_bytes
        if excess <= 0:
            return
        oldest_first = iter(sorted(self.pending.values(), key=attrgetter("generation")))
        while excess > 0:
            pending = next(oldest_first)
            previous_bytes = pending.raw_bytes
            self._bound_candidate(
                pending,
                max_tiles=max_tiles,
                max_counter=max_counter,
                max_bytes=max(0, previous_bytes - excess),
            )
            excess -= previous_bytes - pending.raw_bytes

    @property
    def raw_bytes(self) -> int:
        """Return raw key/value bytes retained by every pending candidate."""
        return sum(candidate.raw_bytes for candidate in self.pending.values())

    @staticmethod
    def _bound_candidate(
        candidate: MissionCandidate, *, max_tiles: int, max_bytes: int, max_counter: int
    ) -> None:
        eviction = enforce_collection_bounds(
            candidate.entries,
            candidate.structure_entries,
            candidate.digests,
            raw_bytes=candidate.raw_bytes,
            max_tiles=max_tiles,
            max_bytes=max_bytes,
        )
        if eviction is not None:
            dropped_photo, dropped_structure, candidate.raw_bytes = eviction
            candidate.truncated = True
            candidate.dropped_photo_tiles = increment_count(
                candidate.dropped_photo_tiles, dropped_photo, maximum=max_counter
            )
            candidate.dropped_structure_tiles = increment_count(
                candidate.dropped_structure_tiles,
                dropped_structure,
                maximum=max_counter,
            )
