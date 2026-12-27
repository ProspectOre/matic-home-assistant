"""Follow which queued room the robot is cleaning."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from time import monotonic

from .commands import CoverageUpdateGoal, QueueChangeError
from .coverage_goals import CoveragePlanGoal
from .coverage_receipts import native_session_hash
from .floor_plan import resolve_current_queue_room
from .models import FloorPlan, RobotOperationalState, Room

# While it cleans one room, the robot can name a neighbor for up to 20 seconds.
# A longer stay with a cleaning phase means it is cleaning there.
SETTLED_SECONDS = 30.0


@dataclass(frozen=True, slots=True)
class FinishedRoom:
    """A room the robot cleaned and left by itself."""

    room: Room
    # When the robot was last seen cleaning there.
    left_at: datetime


# Gets the rooms the robot finished before a queue change is sent.
type FinishedRooms = Callable[[tuple[FinishedRoom, ...]], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class RoomsLeft:
    """The areas one session cleaned and left, to keep across a restart."""

    session_hash: str
    # Each area by the name the robot gave it, and when it was left.
    areas: Mapping[str, datetime]


@dataclass(slots=True)
class _Stay:
    """One unbroken report of the same area while cleaning."""

    area: str | None
    since: float
    phase: bool = False


@dataclass(frozen=True, slots=True)
class QueueChange:
    """A queue change the robot confirmed."""

    current: Room
    # Rooms it took out of the queue that had no earlier turn in this clean.
    dropped: tuple[Room, ...] = ()

    @classmethod
    def confirmed(
        cls,
        floor: FloorPlan,
        current: Room,
        earlier: Sequence[CoveragePlanGoal],
        queued: Sequence[CoveragePlanGoal],
        kept: Sequence[CoverageUpdateGoal],
    ) -> QueueChange:
        """Compare the goals queued before the change with those kept."""
        gone = {goal.region_id for goal in queued}
        gone -= {goal.region_id for goal in earlier}
        gone -= {goal.region_id for goal in kept}
        return cls(current, tuple(r for r in floor.rooms if r.protocol_id in gone))


class QueueProgress:
    """Tell the room being cleaned from one the robot only drives through.

    The robot's plan keeps finished rooms and doesn't mark them, and its area
    is where it is, not what it cleans. It reports no cleaning phase on the way
    to a room, but a phase can also drop out for most of a minute mid-room, so
    a missing phase proves nothing. A room counts as reached once the robot
    stayed in it and reported a phase there.
    """

    def __init__(self) -> None:
        # The session the rest is about: empty for none, None when unknown.
        self._identity: bytes | None = None
        self._active: bool | None = None
        self._bound = False
        # The robot was idle since the session above was last seen running.
        self._idle = False
        # The session was followed from its start.
        self._fresh = False
        self._reached: str | None = None
        # Every room reached in one session and when the robot was last seen
        # cleaning there, kept through a gap in the states.
        self._cleaned: dict[str, datetime] = {}
        self._cleaned_in: bytes | None = None
        # The last of them, which the robot may still be cleaning.
        self._latest: str | None = None
        # What was kept from before a restart, until its session is seen.
        self._kept: RoomsLeft | None = None
        # Gets the areas left each time the robot is found cleaning another.
        self.on_left: Callable[[RoomsLeft], None] | None = None
        self._phase = False
        # Since a phase, the robot named another area and hasn't settled again.
        self._moved = False
        self._area: str | None = None
        self._areas: set[str | None] = set()
        self._stay: _Stay | None = None
        self._lost_at: float | None = None

    def observe(self, state: RobotOperationalState) -> bool:
        """Record one pushed state; return whether the session must be read."""
        now = monotonic()
        self._settle()
        self._forget_after_gap()
        self._lost_at = None
        active = state.native_session_activity()
        if active is None:
            self._stay = None
            return False
        if active is not self._active:
            self._active = active
            self._bound = False
        self._idle = self._idle or not active
        if (
            not state.cleaning
            or state.paused
            or state.refill_trip
            or state.held_by_lid
            or state.recharge_and_resume
        ):
            self._stay = None
        else:
            if self._stay is None or self._stay.area != state.current_area:
                self._stay = _Stay(state.current_area, now)
            self._moved |= self._phase and state.current_area != self._area
            self._area = state.current_area
            self._areas.add(state.current_area)
            if state.cleaning_phase is not None:
                self._stay.phase = self._phase = True
        return not self._bound

    def identify(self, identity: bytes | None) -> None:
        """Tie what was observed to the robot's session."""
        if identity is None or (self._active and not identity):
            return
        if identity != self._cleaned_in:
            self._cleaned, self._cleaned_in = {}, identity
            self._latest = None
            self._take_kept()
        if identity != self._identity:
            # What came before belongs to another session, except the stay
            # that began when the robot left its idle state.
            self._fresh = bool(
                self._active and self._idle and self._identity is not None
            )
            stay = self._stay
            if stay is not None and not self._fresh:
                stay = self._stay = _Stay(stay.area, monotonic())
            self._reached = None
            self._phase = stay is not None and stay.phase
            self._moved = False
            self._areas = set() if stay is None else {stay.area}
            self._identity = identity
        else:
            self._settle()
        self._bound = True
        self._idle = not self._active

    def _settle(self) -> None:
        """Count the room reached once the stay, up to now, is long enough."""
        stay = self._stay
        if stay is None or not stay.phase or stay.area is None:
            return
        before = self._latest
        if monotonic() - stay.since >= SETTLED_SECONDS:
            self._reached, self._fresh, self._moved = stay.area, False, False
            self._latest = stay.area
        if stay.area == self._latest:
            self._cleaned[stay.area] = datetime.now(UTC)
        if self._latest != before and self.on_left is not None:
            left = self.rooms_left()
            if left is not None and left.areas:
                self.on_left(left)

    def _forget_after_gap(self) -> None:
        """Start over once states were missed for long enough to clean elsewhere."""
        if self._lost_at is not None and monotonic() - self._lost_at > SETTLED_SECONDS:
            self._identity, self._bound = None, False

    def room_left(self) -> None:
        """Forget the reached room, which a queue change dropped."""
        if self._reached is not None:
            self._cleaned.pop(self._reached, None)
        self._reached = self._stay = self._latest = None

    def rooms_left(self) -> RoomsLeft | None:
        """Return the areas this session cleaned and then left for another."""
        session_hash = native_session_hash(self._cleaned_in or b"", active=True)
        if session_hash is None:
            return None
        return RoomsLeft(
            session_hash,
            {a: at for a, at in self._cleaned.items() if a != self._latest},
        )

    def keep(self, rooms: RoomsLeft) -> None:
        """Take back what ``rooms_left`` returned before a restart.

        It counts only in the session it was seen in.
        """
        self._kept = rooms
        self._take_kept()

    def _take_kept(self) -> None:
        kept = self._kept
        if kept is not None and kept.session_hash == native_session_hash(
            self._cleaned_in or b"", active=True
        ):
            self._cleaned = {**kept.areas, **self._cleaned}
            self._kept = None

    def finished_rooms(
        self, floor: FloorPlan, current: Room, earlier: Sequence[CoveragePlanGoal]
    ) -> tuple[FinishedRoom, ...]:
        """Return the rooms the robot cleaned and left by itself for ``current``.

        ``earlier`` is the plan's goals ahead of the current room. A room the
        robot only drove through was never reached, so it is not among them.
        """
        ahead = {goal.region_id for goal in earlier} - {current.protocol_id}
        left: dict[str, datetime] = {}
        for area, at in self._cleaned.items():
            room = resolve_current_queue_room(floor.rooms, area)
            if room is not None and room.protocol_id in ahead:
                left[room.id] = max(at, left.get(room.id, at))
        return tuple(
            FinishedRoom(room, left[room.id]) for room in floor.rooms if room.id in left
        )

    def cleaned_regions(self, floor: FloorPlan) -> frozenset[str]:
        """Return every room the robot was seen cleaning in this session."""
        rooms = (resolve_current_queue_room(floor.rooms, a) for a in self._cleaned)
        return frozenset(room.protocol_id for room in rooms if room is not None)

    def stream_ended(self) -> None:
        """Note that states are missed from here on."""
        self._settle()
        self._stay = None
        self._lost_at = monotonic()

    def require_room(
        self,
        floor: FloorPlan,
        identity: bytes,
        area: str | None,
        regions: Sequence[str],
    ) -> Room:
        """Return the queue's current room, or refuse the change if uncertain."""
        room, certain = self.current_room(floor, identity, area, regions)
        if room is None or not certain:
            raise QueueChangeError("current_room_unknown")
        return room

    def current_room(
        self,
        floor: FloorPlan,
        identity: bytes,
        area: str | None,
        regions: Sequence[str],
    ) -> tuple[Room | None, bool]:
        """Return the queue's current room and whether that is certain.

        ``regions`` is the plan's rooms in order. The room is uncertain while
        the robot is between rooms or names another room than the last one it
        is known to have cleaned. A room it names again counts once it stayed:
        it may have finished that room and now clean its neighbor.
        """
        self._forget_after_gap()
        self.identify(identity)
        here = resolve_current_queue_room(floor.rooms, area)
        if self._reached is not None:
            room = resolve_current_queue_room(floor.rooms, self._reached)
            return room, room is not None and room == here and not self._moved
        first = next((r for r in floor.rooms if r.protocol_id == regions[0]), None)
        if not self._fresh or first is None or regions.count(regions[0]) > 1:
            return None, False
        if here == first:
            return first, not self._moved
        if self._phase:
            return first, False
        # Nothing was cleaned yet, unless the robot already left the first room
        # and doesn't report phases.
        left = any(
            resolve_current_queue_room(floor.rooms, seen) == first
            for seen in self._areas
        )
        return (None, False) if left else (first, True)
