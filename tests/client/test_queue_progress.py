"""Follow a clean the way the robot reported real ones."""

from __future__ import annotations

from unittest.mock import Mock

import pytest

from custom_components.matic_robot.client import (
    MaticHermesClient,
    hermes_reads,
    queue_progress,
)
from custom_components.matic_robot.client.commands import QueueChangeError
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.client.models import (
    FloorPlan,
    HermesCollectionEntry,
    Room,
)
from custom_components.matic_robot.client.queue_progress import QueueProgress
from tests.queue_reports import report

ROOMS = tuple(
    Room(f"id-{name.lower()}", name, name.lower(), b"", ())
    for name in ("Kitchen", "Study", "Hall")
)
KITCHEN, STUDY, HALL = ROOMS
FLOOR = FloorPlan(42, "floor", b"partition", ROOMS)
QUEUE = ["kitchen", "study", "hall"]
OLD, RUN, OTHER = b"old", b"run", b"other"


class Clean:
    """One robot's reports, with the clock and session the test sets."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = 1000.0
        self.session = OLD
        self.area: str | None = None
        self.progress = QueueProgress()
        monkeypatch.setattr(queue_progress, "monotonic", lambda: self.now)

    def says(self, area=None, *, phase=False, after=0.0, **flags) -> None:
        self.now += after
        self.area = area
        if self.progress.observe(report(area, phase=phase, **flags)):
            self.progress.identify(self.session)

    def begins(self) -> None:
        """Leave the dock with a new session."""
        self.says(charging=True)
        self.session = RUN
        self.says()

    def cleans(self, area: str, seconds: float = 40) -> None:
        self.says(area, phase=True)
        self.says(area, phase=True, after=seconds)

    def on(self, regions=QUEUE) -> tuple[Room | None, bool]:
        return self.progress.current_room(FLOOR, self.session, self.area, regions)


@pytest.fixture
def clean(monkeypatch: pytest.MonkeyPatch) -> Clean:
    return Clean(monkeypatch)


def test_the_first_room_is_current_on_the_way_through_another(clean: Clean):
    clean.begins()
    assert clean.on() == (KITCHEN, True)
    clean.says("the Study", after=5)
    assert clean.on() == (KITCHEN, True)
    clean.says("the Kitchen", after=13)
    assert clean.on() == (KITCHEN, True)


def test_a_passing_neighbor_is_not_a_new_room(clean: Clean):
    clean.begins()
    clean.says("Kitchen", phase=True)
    clean.says("Study", phase=True, after=5)
    assert clean.on() == (KITCHEN, False)
    clean.cleans("Kitchen")
    clean.says("Study", phase=True)
    clean.says("Study", phase=True, after=20)
    assert clean.on() == (KITCHEN, False)
    clean.cleans("Kitchen")
    assert clean.on() == (KITCHEN, True)


def test_a_room_is_reached_after_a_stay_with_a_phase(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Study")
    clean.says("Study", after=28)
    clean.says("Study", after=5)
    # A slow drive: no phase yet, however long it takes.
    assert clean.on() == (KITCHEN, False)
    clean.says("Study", phase=True)
    assert clean.on() == (STUDY, True)
    # A phase that drops out mid-room changes nothing.
    clean.says("Study", after=50)
    assert clean.on() == (STUDY, True)
    # Neither does crossing the finished room on the way to the next.
    clean.says("Kitchen")
    assert clean.on() == (STUDY, False)


def test_time_with_the_lid_open_is_not_time_spent_cleaning(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Study", phase=True)
    clean.says("Study", after=5, cleaning=True, lid_open=True)
    clean.says("Study", phase=True, after=52)
    assert clean.on() == (KITCHEN, False)
    clean.says("Study", phase=True, after=30)
    assert clean.on() == (STUDY, True)


@pytest.mark.parametrize("settled", [False, True])
def test_a_room_named_again_counts_once_the_robot_stayed(clean: Clean, settled: bool):
    clean.begins()
    clean.cleans("Kitchen", 40 if settled else 10)
    # The Study is a neighbor, or the next room, which names the Kitchen now.
    clean.says("Study", phase=True, after=5)
    clean.says("Kitchen", phase=True, after=15)
    assert clean.on() == (KITCHEN, False)
    clean.now += 31
    assert clean.on() == (KITCHEN, True)


def test_a_stay_is_judged_when_asked_without_another_report(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Study", phase=True)
    clean.now += 31
    assert clean.on() == (STUDY, True)


@pytest.mark.parametrize("ends", ["area", "pause", "stream"])
def test_a_stay_counts_when_it_ends_without_another_report(clean: Clean, ends: str):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Study", phase=True)
    clean.now += 300
    if ends == "pause":
        clean.says("Study", paused=True)
    elif ends == "stream":
        clean.progress.stream_ended()
    # Back through the finished Kitchen on the way to the Hall.
    clean.says("Kitchen")
    assert clean.on() == (STUDY, False)


def test_pausing_ends_a_stay_and_keeps_the_room(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Study", phase=True)
    clean.says("Study", paused=True, after=5)
    clean.says("Study", paused=True, after=60)
    assert clean.on() == (KITCHEN, False)
    clean.says("Study", phase=True, after=5)
    assert clean.on() == (KITCHEN, False)


def test_a_trip_to_the_sink_is_not_a_stay(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    for _ in range(2):
        clean.says("Study", phase=True, after=40, cleaning=True, heading_to_sink=True)
    assert clean.on() == (KITCHEN, False)


def test_a_recharge_keeps_the_same_clean(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.cleans("Study")
    clean.says(returning=True)
    clean.says(charging=True)
    clean.says("Kitchen", after=600)
    assert clean.on() == (STUDY, False)
    clean.cleans("Study")
    assert clean.on() == (STUDY, True)


def test_a_restart_waits_for_a_room_to_be_reached(clean: Clean):
    clean.session = RUN
    clean.says("Study")
    assert clean.on() == (None, False)
    clean.says("Study", phase=True, after=40)
    assert clean.on() == (STUDY, True)


def test_a_restart_during_a_recharge_is_not_a_new_clean(clean: Clean):
    clean.session = RUN
    clean.says(charging=True)
    clean.says("Study")
    assert clean.on() == (None, False)


def test_a_clean_that_replaces_this_one_starts_over(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.session = OTHER
    # The stay so far belongs to the replaced clean.
    assert clean.on() == (None, False)
    clean.says("Kitchen", phase=True, after=5)
    assert clean.on() == (None, False)
    clean.says("Kitchen", phase=True, after=40)
    assert clean.on() == (KITCHEN, True)


def test_the_session_key_may_arrive_after_the_first_report(clean: Clean):
    clean.says(charging=True)
    clean.session = b""
    clean.says("Study")
    clean.progress.identify(None)
    clean.session = RUN
    assert clean.on() == (KITCHEN, True)


def test_a_robot_that_reports_no_phase_is_known_only_in_its_first_room(clean: Clean):
    clean.begins()
    clean.says("Kitchen")
    assert clean.on() == (KITCHEN, True)
    clean.says("Study", after=600)
    assert clean.on() == (None, False)


def test_a_plan_that_repeats_its_first_room_is_uncertain(clean: Clean):
    clean.begins()
    assert clean.on([*QUEUE, "kitchen"]) == (None, False)
    assert clean.on(["elsewhere"]) == (None, False)


def test_a_skipped_room_is_forgotten(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.cleans("Study")
    clean.progress.room_left()
    clean.says("Kitchen")
    assert clean.on(["kitchen", "hall"]) == (None, False)


@pytest.mark.parametrize(("gap", "room"), [(5, KITCHEN), (40, None)])
def test_a_long_gap_in_the_reports_starts_over(clean: Clean, gap: int, room):
    clean.begins()
    clean.cleans("Kitchen")
    clean.progress.stream_ended()
    clean.now += gap
    # Asked while the reports are still missing, and again once they are back.
    assert clean.on() == (room, room is not None)
    clean.says("Kitchen")
    assert clean.on() == (room, room is not None)


def test_a_long_gap_starts_over_at_the_next_report(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.progress.stream_ended()
    clean.says("Kitchen", after=40)
    assert clean.on() == (None, False)


def test_an_uncertain_room_refuses_a_change(clean: Clean):
    clean.begins()
    assert clean.progress.require_room(FLOOR, RUN, None, QUEUE) == KITCHEN
    clean.cleans("Kitchen")
    for area, session in (("Study", RUN), ("Kitchen", OTHER)):
        with pytest.raises(QueueChangeError, match="current_room_unknown"):
            clean.progress.require_room(FLOOR, session, area, QUEUE)


async def test_the_state_stream_reads_the_session_beside_the_reports(monkeypatch):
    """A slow or failed session read never holds up a state."""
    client = MaticHermesClient("robot.invalid", 16320)
    states = iter([report("Kitchen"), report("Kitchen"), report("Kitchen")])
    monkeypatch.setattr(
        hermes_reads, "decode_operational_state", lambda _: next(states)
    )
    waiting = hermes_reads.asyncio.Event()
    reads = 0

    async def entries(_name):
        for _ in range(3):
            yield HermesCollectionEntry(b"", b"")

    async def identity():
        nonlocal reads
        reads += 1
        if reads == 1:
            raise MaticError("lost")
        await waiting.wait()

    monkeypatch.setattr(client, "async_subscribe_collection_entries", entries)
    monkeypatch.setattr(client, "async_get_cleaning_session_identity", identity)

    async for _state in client.async_subscribe_state():
        await hermes_reads.asyncio.sleep(0)

    # The failed read is tried again with the next report, one at a time.
    assert reads == 2
    task = client._identify_task
    assert task is not None
    await hermes_reads.asyncio.wait([task])
    assert task.cancelled()


def _finished(clean: Clean, current: Room, *earlier: Room) -> list[str]:
    goals = [Mock(region_id=room.protocol_id) for room in earlier]
    return [
        done.room.name for done in clean.progress.finished_rooms(FLOOR, current, goals)
    ]


def test_a_finished_room_is_one_the_robot_cleaned_and_left(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.cleans("the Study")
    clean.cleans("Hall")
    assert _finished(clean, HALL, KITCHEN, STUDY) == ["Kitchen", "Study"]
    # Only rooms ahead of the current one, which itself isn't finished.
    assert _finished(clean, STUDY, KITCHEN) == ["Kitchen"]
    assert _finished(clean, KITCHEN, KITCHEN, STUDY) == ["Study"]


def test_a_room_driven_through_is_not_finished(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen", 20)
    # Slowly, with no phase, however long it takes.
    clean.says("Study")
    clean.says("Study", after=90)
    clean.cleans("Hall")
    assert _finished(clean, HALL, KITCHEN, STUDY) == []


def test_a_phase_that_drops_out_neither_adds_nor_removes_a_room(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says("Kitchen", after=50)
    clean.says("Study", after=5)
    clean.says("Study", after=50)
    clean.cleans("Hall")
    assert _finished(clean, HALL, KITCHEN, STUDY) == ["Kitchen"]


def test_a_dropped_room_is_not_finished(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.cleans("Study")
    clean.progress.room_left()
    clean.progress.room_left()
    clean.cleans("Hall")
    assert _finished(clean, HALL, KITCHEN, STUDY) == ["Kitchen"]


def test_finished_rooms_outlast_missed_states_of_the_same_clean(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.progress.stream_ended()
    clean.cleans("Study", 0)
    clean.now += 300
    clean.progress.stream_ended()
    clean.now += 300
    clean.says("Hall")
    assert _finished(clean, HALL, KITCHEN, STUDY) == ["Kitchen", "Study"]
    clean.session = OTHER
    clean.progress.identify(OTHER)
    assert _finished(clean, HALL, KITCHEN, STUDY) == []


def test_the_rooms_cleaned_so_far_are_known_by_their_region(clean: Clean) -> None:
    clean.begins()
    assert clean.progress.cleaned_regions(FLOOR) == frozenset()
    clean.cleans("Kitchen")
    clean.cleans("A room no longer on the map")
    clean.cleans("Study")

    assert clean.progress.cleaned_regions(FLOOR) == {"kitchen", "study"}
