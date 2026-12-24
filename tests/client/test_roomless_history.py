"""How a drawn area's clean ended, from a record that names no room."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.cleaning_session import (
    decode_cleaning_session,
)
from custom_components.matic_robot.client.models import CleaningSession
from tests.wire_builders import _bfield, _vfield

FINISHED = _bfield(10, _bfield(5, _bfield(1, b"")))
STOPPED = _bfield(10, _bfield(8, _bfield(1, b"")))


def _mode(mode: int, status: int | None, seconds: int | None = None) -> bytes:
    summary = b"" if status is None else _vfield(5, status)
    if seconds is not None:
        summary += _bfield(4, _vfield(1, seconds))
    return _bfield(2, _vfield(1, mode) + _bfield(2, summary))


def _area(*modes: bytes) -> bytes:
    """One result whose key names no room."""
    details = _bfield(1, b"Custom Area") + b"".join(modes)
    return _bfield(1, _bfield(1, _bfield(3, b"")) + _bfield(2, details))


def _session(results: bytes, stop: bytes = FINISHED) -> CleaningSession:
    summary = (
        _bfield(3, _bfield(1, _vfield(1, 1_000)))
        + _bfield(4, _bfield(1, _vfield(1, 1_060)))
        + _bfield(9, b"")
        + stop
        + _bfield(11, results)
    )
    session = decode_cleaning_session(_bfield(5, summary))
    assert session is not None
    # No room is named or credited, whatever the record says.
    assert session.visited_rooms == session.completed_rooms == ()
    assert session.mode_results == ()
    assert session.duration_seconds == 60
    return session


@pytest.mark.parametrize(
    ("modes", "kind", "completed"),
    [
        ((_mode(0, None), _mode(1, 0)), "not_started", False),
        ((_mode(0, 0, 0), _mode(1, 0)), "not_started", False),
        ((_mode(0, 2, 40), _mode(1, 0)), "incomplete", False),
        # Nothing here proves an area was covered.
        ((_mode(0, 2, 40), _mode(1, 2, 20)), "completed", None),
        # The robot tried for a moment, then gave up.
        ((_mode(0, None, 2), _mode(1, None)), "not_started", False),
        ((_mode(0, 9),), None, None),
        ((_bfield(2, _vfield(1, 0)),), None, None),
        ((), None, None),
    ],
)
def test_an_areas_passes_say_how_it_ended(
    modes: tuple[bytes, ...], kind: str | None, completed: bool | None
) -> None:
    session = _session(_area(*modes))
    assert (session.completion_kind, session.completed) == (kind, completed)
    assert session.stop_reason == "finished"


@pytest.mark.parametrize("results", [b"", b"\xff", _vfield(1, 1)])
def test_unreadable_results_still_tell_how_the_clean_was_stopped(
    results: bytes,
) -> None:
    session = _session(results, STOPPED)
    assert (session.completion_kind, session.completed) == (None, None)
    assert session.stop_reason == "stopped"


def test_a_clean_without_a_stop_reason_was_ended_by_the_robot() -> None:
    assert _session(b"", b"").stop_reason == "bot_cancelled"
