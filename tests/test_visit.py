"""When the robot's returning report is a trip Home Assistant sent."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.matic_robot import visit
from custom_components.matic_robot.client import UserCommand
from custom_components.matic_robot.stop_return import mark_stop_transmitted
from custom_components.matic_robot.vacuum import MaticVacuum
from tests.plans.fakes import memory_manager
from tests.session_fakes import set_operational
from tests.test_entities import _entry

DRIVING = {"returning": True, "state_codes": (104, 105)}
PARKED = {"returning": False, "state_codes": (109, 212)}


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    now = [100.0]
    monkeypatch.setattr(visit, "monotonic", lambda: now[0])
    return now


def _session() -> Any:
    session = _entry().runtime_data.session
    session.state.subscribe(session.visit.async_state_changed)
    return session


def test_a_trip_lasts_from_departure_to_arrival(clock: list[float]) -> None:
    session = _session()
    session.visit.begin("spot")
    assert session.visit.going_to is None
    set_operational(session, battery_percentage=70)
    set_operational(session, **DRIVING)
    assert session.visit.going_to == "spot"
    clock[0] += 600
    set_operational(session, battery_percentage=69)
    assert session.visit.going_to == "spot"
    set_operational(session, **PARKED)
    set_operational(session, **DRIVING)
    assert session.visit.going_to is None


def test_a_robot_that_waits_while_returning_has_arrived(clock: list[float]) -> None:
    session = _session()
    session.visit.begin("room")
    set_operational(session, **DRIVING)
    set_operational(session, returning=True, state_codes=(104, 109))
    assert session.visit.going_to is None
    set_operational(session, **DRIVING)
    assert session.visit.going_to is None


@pytest.mark.parametrize("seen_driving", [True, False])
def test_a_robot_that_maps_on_from_a_spot_has_arrived(
    clock: list[float], seen_driving: bool
) -> None:
    session = _session()
    session.visit.begin("spot")
    if seen_driving:
        set_operational(session, **DRIVING)
    set_operational(session, returning=True, state_codes=(103,))
    assert session.visit.going_to is None
    clock[0] += visit.DEPARTURE_SECONDS + 1
    set_operational(session, battery_percentage=69)
    set_operational(session, **DRIVING)
    assert session.visit.going_to is None


def test_a_robot_that_never_set_off_is_not_on_the_trip(clock: list[float]) -> None:
    session = _session()
    session.visit.begin("room")
    clock[0] += visit.DEPARTURE_SECONDS + 1
    set_operational(session, **DRIVING)
    assert session.visit.going_to is None


async def test_docking_an_idle_robot_ends_the_trip(hass) -> None:
    entry = _entry(idle=True)
    entry.runtime_data.cleaning_plans = memory_manager(hass)
    session = entry.runtime_data.session
    session.visit.begin("spot")
    await MaticVacuum(entry).async_return_to_base()
    session.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.DOCK, on_transmitted=mark_stop_transmitted
    )
    set_operational(session, **DRIVING)
    assert session.visit.going_to is None


def test_a_robot_already_driving_has_set_off(clock: list[float]) -> None:
    session = _session()
    set_operational(session, **DRIVING)
    session.visit.begin("spot")
    clock[0] += visit.DEPARTURE_SECONDS + 1
    set_operational(session, battery_percentage=69)
    assert session.visit.going_to == "spot"
    set_operational(session, **PARKED)
    assert session.visit.going_to is None
