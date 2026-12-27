"""What a robot on its way home comes from, whoever sent it out."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot import outing
from custom_components.matic_robot.outing import HOMEWARD_REPORT_SECONDS
from tests.session_fakes import (
    idle_client,
    push_state,
    set_operational,
    start_session,
)
from tests.test_entities import _entry

DOCKED = {"charging": True, "state_codes": (107,)}
CLEANING = {"cleaning": True, "state_codes": (101, 119, 212)}
STOPPED = {"state_codes": (109, 212)}
DRIVING_OUT = {"returning": True, "state_codes": (104, 212)}
DRIVING_HOME = {"returning": True, "state_codes": (104, 105, 212)}
TO_SINK = {
    "returning": True,
    "heading_to_sink": True,
    "state_codes": (104, 212, 301),
}
AT_SINK = {"waiting_for_refill": True, "state_codes": (212, 300)}
NOTHING = {
    "charging": False,
    "cleaning": False,
    "paused": False,
    "returning": False,
    "low_charge": False,
    "heading_to_sink": False,
    "waiting_for_refill": False,
    "error_codes": (),
}


class Trip:
    """A robot whose reports follow one another."""

    def __init__(self, *reports: dict[str, Any]) -> None:
        self.session = _entry().runtime_data.session
        self.visit = self.session.visit
        self.session.state.subscribe(self.visit.async_state_changed)
        self.report(*reports)

    def report(self, *reports: dict[str, Any]) -> None:
        for report in reports:
            set_operational(self.session, **(NOTHING | report))

    @property
    def shown(self) -> tuple[str | None, str | None]:
        return self.visit.going_to, self.visit.returning_from


def test_a_robot_comes_home_from_a_clean_until_it_docks() -> None:
    trip = Trip(DOCKED, CLEANING)
    assert trip.shown == (None, None)
    trip.report(DRIVING_HOME)
    assert trip.shown == (None, "clean")
    # A finished clean can keep its task flag on the way home and at the dock.
    trip.report(DRIVING_HOME | {"cleaning": True, "state_codes": (104, 105, 119)})
    assert trip.shown == (None, "clean")
    trip.report(DOCKED | {"cleaning": True}, DRIVING_HOME)
    assert trip.shown == (None, None)


def test_a_stopped_clean_is_still_a_clean() -> None:
    assert Trip(DOCKED, CLEANING, STOPPED, DRIVING_HOME).shown == (None, "clean")


def test_a_clean_survives_a_recharge() -> None:
    recharging = DOCKED | {"cleaning": True, "low_charge": True}
    trip = Trip(DOCKED, CLEANING, recharging, STOPPED, DRIVING_HOME)
    assert trip.shown == (None, "clean")


def test_a_refill_nobody_sent_from_home_assistant() -> None:
    trip = Trip(DOCKED, TO_SINK)
    assert trip.shown == ("sink", None)
    trip.report(AT_SINK)
    assert trip.shown == (None, None)
    trip.report(DRIVING_HOME)
    assert trip.shown == (None, "sink")


def test_a_trip_from_the_sink_to_a_room_is_not_the_way_home() -> None:
    trip = Trip(DOCKED, TO_SINK, AT_SINK, DRIVING_OUT)
    assert trip.shown == (None, None)


def test_a_refill_in_a_clean_leaves_it_a_clean() -> None:
    held = {"cleaning": True}
    trip = Trip(DOCKED, CLEANING, AT_SINK | held, CLEANING, DRIVING_HOME)
    assert trip.shown == (None, "clean")
    # Sent home from the sink, without finishing the clean.
    trip = Trip(DOCKED, CLEANING, AT_SINK | held, DRIVING_HOME)
    assert trip.shown == (None, "clean")


def test_a_trip_after_a_clean_is_not_yet_the_way_home() -> None:
    trip = Trip(DOCKED, CLEANING, STOPPED, DRIVING_OUT)
    assert trip.shown == (None, None)
    trip.report(DRIVING_HOME)
    assert trip.shown == (None, "clean")


@pytest.mark.parametrize(
    ("destination", "there", "comes_from"),
    [
        ("sink", AT_SINK, "sink"),
        ("sink", STOPPED, "clean"),
        ("room", STOPPED, "visit"),
        ("spot", STOPPED, "visit"),
        ("viewpoint", STOPPED, "visit"),
    ],
)
def test_a_trip_home_assistant_sent(
    monkeypatch: pytest.MonkeyPatch,
    destination: str,
    there: dict[str, Any],
    comes_from: str,
) -> None:
    """A sink trip stopped on the way leaves the clean before it."""
    now = [100.0]
    monkeypatch.setattr(outing, "monotonic", lambda: now[0])
    trip = Trip(DOCKED, CLEANING, STOPPED)
    trip.visit.begin(destination)
    trip.report(DRIVING_OUT)
    assert trip.shown == (destination, None)
    now[0] += HOMEWARD_REPORT_SECONDS + 1
    trip.report(there, DRIVING_HOME)
    assert trip.shown == (None, comes_from)


@pytest.mark.parametrize(
    "halt",
    [
        {"paused": True, "state_codes": (109, 200)},
        {"error_codes": (999,), "state_codes": (212,)},
    ],
)
def test_a_robot_that_never_got_to_the_sink(halt: dict[str, Any]) -> None:
    trip = Trip(DOCKED, CLEANING, STOPPED)
    trip.visit.begin("sink")
    trip.report(DRIVING_OUT, halt, DRIVING_HOME)
    assert trip.shown == (None, "clean")


def test_a_visit_sent_from_the_matic_app() -> None:
    assert Trip(DOCKED, DRIVING_OUT, STOPPED, DRIVING_HOME).shown == (None, "visit")


@pytest.mark.parametrize("errand", [CLEANING, AT_SINK])
@pytest.mark.parametrize(
    ("seconds", "comes_from"), [(HOMEWARD_REPORT_SECONDS + 1, "visit"), (3, None)]
)
def test_a_visit_from_the_app_after_an_errand(
    monkeypatch: pytest.MonkeyPatch,
    errand: dict[str, Any],
    seconds: float,
    comes_from: str | None,
) -> None:
    """A short drive may be one home that was stopped, so it changes nothing."""
    now = [100.0]
    monkeypatch.setattr(outing, "monotonic", lambda: now[0])
    trip = Trip(DOCKED, errand, STOPPED, DRIVING_OUT)
    now[0] += seconds
    trip.report(DRIVING_OUT | {"battery_percentage": 70}, STOPPED, DRIVING_HOME)
    before = "clean" if errand is CLEANING else "sink"
    assert trip.shown == (None, comes_from or before)


def test_a_drive_from_a_visit_to_another_room_is_not_the_way_home() -> None:
    trip = Trip(DOCKED, DRIVING_OUT, STOPPED, DRIVING_OUT)
    assert trip.shown == (None, None)
    trip.report(STOPPED, DRIVING_HOME)
    assert trip.shown == (None, "visit")


def test_nothing_is_said_about_what_home_assistant_did_not_see() -> None:
    assert Trip(DRIVING_HOME).shown == (None, None)
    assert Trip(STOPPED, DRIVING_HOME).shown == (None, None)


async def test_a_robot_docked_when_home_assistant_starts(hass: HomeAssistant) -> None:
    client = idle_client()
    idle = client.async_get_state.return_value
    client.async_get_state.return_value = replace(idle, **DOCKED)
    session = await start_session(hass, client)
    await push_state(session, replace(idle, **STOPPED))
    await push_state(session, replace(idle, **DRIVING_HOME))
    assert session.visit.returning_from == "visit"
    await session.async_stop()
