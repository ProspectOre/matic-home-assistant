"""When the robot left each room, and what outlasts a restart."""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import Mock

import pytest

from custom_components.matic_robot.client import (
    RoomsLeft,
    native_session_hash,
    queue_progress,
)
from tests.client.test_queue_progress import (
    FLOOR,
    HALL,
    KITCHEN,
    STUDY,
    Clean,
)

START = 1_800_000_000.0


class _Clock(datetime):
    clean: Clean

    @classmethod
    def now(cls, tz=None):
        return datetime.fromtimestamp(START + cls.clean.now, tz)


def _hash(payload: bytes, *, active: bool = False) -> str | None:
    return f"hash-{payload.decode()}" if payload else None


@pytest.fixture
def clean(monkeypatch: pytest.MonkeyPatch) -> Clean:
    clean = Clean(monkeypatch)
    monkeypatch.setattr(_Clock, "clean", clean, raising=False)
    monkeypatch.setattr(queue_progress, "datetime", _Clock)
    monkeypatch.setattr(queue_progress, "native_session_hash", _hash)
    return clean


@pytest.fixture
def restarted(clean: Clean, monkeypatch: pytest.MonkeyPatch) -> Clean:
    """Home Assistant started again during ``clean``'s session."""
    again = Clean(monkeypatch)
    again.now = 5000.0
    monkeypatch.setattr(_Clock, "clean", again)
    return again


def _at(clean: Clean) -> datetime:
    return datetime.fromtimestamp(START + clean.now, UTC)


def _finished(clean: Clean, current=HALL, earlier=(KITCHEN, STUDY)):
    goals = [Mock(region_id=room.protocol_id) for room in earlier]
    return {
        done.room.name: done.left_at
        for done in clean.progress.finished_rooms(FLOOR, current, goals)
    }


def test_a_room_is_left_when_the_robot_was_last_cleaning_there(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen", 600)
    left = _at(clean)
    clean.cleans("Study", 900)
    clean.says("Hall", after=1)
    assert _finished(clean) == {"Kitchen": left, "Study": _at(clean)}


def test_a_short_return_after_a_pause_still_moves_the_time(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.says(paused=True)
    clean.says("Kitchen", phase=True, after=300)
    clean.says("Study", after=5)
    assert _finished(clean) == {"Kitchen": _at(clean)}


def test_two_names_of_one_room_count_from_the_later(clean: Clean):
    clean.begins()
    clean.cleans("Kitchen")
    clean.cleans("the Kitchen")
    left = _at(clean)
    clean.cleans("Hall")
    assert _finished(clean) == {"Kitchen": left}


def test_the_room_being_cleaned_is_not_left(clean: Clean):
    clean.progress.on_left = told = Mock()
    assert clean.progress.rooms_left() is None
    clean.begins()
    clean.cleans("Kitchen")
    left = _at(clean)
    assert clean.progress.rooms_left() == RoomsLeft("hash-run", {})
    # Only passing a neighbor isn't leaving.
    clean.says("Study", phase=True)
    assert clean.progress.rooms_left() == RoomsLeft("hash-run", {})
    told.assert_not_called()
    clean.cleans("Study")
    clean.says("Study", phase=True, after=5)
    told.assert_called_once_with(RoomsLeft("hash-run", {"Kitchen": left}))
    # A gap in the reports doesn't turn the room it is in into one it left.
    clean.progress.stream_ended()
    clean.says("Study", after=300)
    assert clean.progress.rooms_left() == RoomsLeft("hash-run", {"Kitchen": left})


@pytest.mark.parametrize("known", [False, True], ids=["before", "after"])
def test_a_room_left_before_a_restart_still_counts(
    clean: Clean, restarted: Clean, known: bool
):
    kept = RoomsLeft("hash-run", {"Kitchen": _at(clean)})
    restarted.session = clean.session = b"run"
    if not known:
        restarted.progress.keep(kept)
    # The first report after a start only names the session.
    restarted.says("Study", phase=True)
    restarted.cleans("Study")
    if known:
        restarted.progress.keep(kept)
    assert _finished(restarted) == {
        "Kitchen": kept.areas["Kitchen"],
        "Study": _at(restarted),
    }
    assert restarted.progress.rooms_left() == kept


def test_a_room_left_in_another_session_does_not_count(clean: Clean, restarted: Clean):
    restarted.session = b"other"
    restarted.progress.keep(RoomsLeft("hash-run", {"Kitchen": _at(clean)}))
    restarted.says("Study", phase=True)
    restarted.cleans("Study")
    restarted.cleans("Hall")
    assert list(_finished(restarted)) == ["Study"]


def test_a_real_session_names_the_rooms_kept(monkeypatch: pytest.MonkeyPatch):
    """An idle robot's session has no hash, so nothing is kept for it."""
    assert native_session_hash(b"", active=True) is None
    clean = Clean(monkeypatch)
    clean.session = b""
    clean.says(charging=True)
    assert clean.progress.rooms_left() is None
