"""A photo check that can't photograph one stop, and what it reports."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
from custom_components.matic_robot.client import CannotConnectError
from custom_components.matic_robot.photo_check_result import (
    PhotoCheck,
    PhotoCheckFailed,
)
from custom_components.matic_robot.photo_tours import TourStop
from tests import test_photo_tours
from tests.test_photo_tours import (
    DOCKED,
    MOVING,
    _commands,
    _entry,
    _hass,
    _parked_in,
    _photo,
    _Photos,
)

# The photo tour tests' fake clock and recorded robot commands, both autouse.
clock = test_photo_tours.clock
robot_commands = test_photo_tours.robot_commands


class _Robot:
    """A robot that parks where it is sent, except in the rooms it can't enter."""

    def __init__(self, blocked: dict[str, SimpleNamespace] | None = None) -> None:
        self.state: SimpleNamespace | Exception = DOCKED
        self.blocked = blocked or {}

    async def go_to(self, room: str) -> None:
        self.state = self.blocked.get(room) or _parked_in(room)

    async def read(self) -> SimpleNamespace:
        if isinstance(self.state, Exception):
            raise self.state
        return self.state


async def _check(
    robot: _Robot, rooms: list[str], *arrivals, **options
) -> tuple[PhotoCheck | PhotoCheckFailed, SimpleNamespace, SimpleNamespace]:
    """Run a check of ``rooms``; ``arrivals`` are what each photo read finds."""
    hass, entry = _hass(), _entry([], _Photos(*arrivals))
    entry.runtime_data.client.async_get_state = robot.read
    # Where the robot was before the check.
    if isinstance(robot.state, SimpleNamespace):
        entry.runtime_data.session.state.value.operational = SimpleNamespace(
            **{**vars(robot.state), "current_area": "Study"}
        )
    test_photo_tours._sent.go_to_room.side_effect = robot.go_to
    try:
        check = await photo_tours.async_run_photo_tour(
            hass,
            entry,
            "vacuum.matic",
            [TourStop(room=room) for room in rooms],
            **options,
        )
    except PhotoCheckFailed as err:
        return err, hass, entry
    return check, hass, entry


def _finished(hass: SimpleNamespace) -> dict:
    """The one finished event, which comes last."""
    names = [call.args[0] for call in hass.bus.async_fire.call_args_list]
    assert names.count("matic_robot_photo_check_finished") == 1
    name, data = hass.bus.async_fire.call_args.args
    assert name == "matic_robot_photo_check_finished"
    return data


# One read before each snap, then one read every two seconds for 40 seconds.
NO_PHOTO = [None] * 21


async def test_a_stop_without_a_photo_is_missed_and_the_check_goes_on() -> None:
    check, hass, _ = await _check(
        _Robot(),
        ["Kitchen", "Den", "Hall"],
        *(None, _photo(1)),
        *NO_PHOTO,
        *(None, _photo(2)),
        route="Morning check",
    )

    assert isinstance(check, PhotoCheck)
    assert [photo["room"] for photo in check.photos] == ["Kitchen", "Hall"]
    (missed,) = check.missed
    assert missed.stop == {"room": "Den"}
    assert missed.error.translation_key == "photo_tour_no_photo"
    assert _commands(hass)[-1][0] == "return_to_base"
    assert _finished(hass) == {
        "entity_id": "vacuum.matic",
        "route": "Morning check",
        "photos": check.photos,
        "missed": [{"room": "Den", "reason": "photo_tour_no_photo"}],
        "error": None,
    }


async def test_a_robot_still_parked_at_the_last_stop_is_sent_to_the_next() -> None:
    # The robot never leaves the kitchen for the den.
    robot = _Robot({"Den": _parked_in("Kitchen")})
    check, hass, _ = await _check(
        robot, ["Kitchen", "Den", "Hall"], None, _photo(1), None, _photo(2)
    )

    assert isinstance(check, PhotoCheck)
    assert [photo["room"] for photo in check.photos] == ["Kitchen", "Hall"]
    assert _finished(hass)["missed"] == [
        {"room": "Den", "reason": "photo_tour_no_arrival"}
    ]


@pytest.mark.parametrize(
    "left_as",
    [
        MOVING,
        # Parked somewhere the check never sent it.
        _parked_in("Study"),
    ],
)
async def test_a_robot_that_may_have_another_task_ends_the_check(left_as) -> None:
    robot = _Robot({"Den": left_as})
    failed, hass, _ = await _check(robot, ["Kitchen", "Den", "Hall"], None, _photo(1))

    assert isinstance(failed, PhotoCheckFailed)
    assert failed.translation_key == "photo_tour_no_arrival"
    assert failed.translation_placeholders == {"room": "Den"}
    # The kitchen's photo is still handed over.
    assert [photo["room"] for photo in failed.check.photos] == ["Kitchen"]
    assert [command for _, command, _ in _commands(hass)] == [
        "go_to_room",
        "emote",
        "go_to_room",
    ]
    finished = _finished(hass)
    assert finished["error"] == "photo_tour_no_arrival"
    assert [photo["photo_id"] for photo in finished["photos"]] == ["photo-1"]


async def test_a_robot_lost_after_a_missed_stop_ends_the_check(monkeypatch) -> None:
    robot = _Robot()

    async def no_photo(*_args) -> None:
        robot.state = CannotConnectError("offline")
        raise photo_tours._error("photo_tour_no_photo", room="Kitchen")

    monkeypatch.setattr(photo_tours, "_async_photograph", no_photo)
    failed, _, _ = await _check(robot, ["Kitchen", "Den"])

    assert isinstance(failed, PhotoCheckFailed)
    assert failed.translation_key == "photo_tour_no_photo"


async def test_a_check_that_misses_every_stop_fails_with_the_first_reason() -> None:
    failed, hass, _ = await _check(_Robot(), ["Kitchen", "Den"], *NO_PHOTO, *NO_PHOTO)

    assert isinstance(failed, PhotoCheckFailed)
    assert failed.translation_placeholders == {"room": "Kitchen"}
    assert len(failed.check.missed) == 2
    assert _finished(hass)["error"] == "photo_tour_no_photo"
    assert _commands(hass)[-1][0] == "return_to_base"


async def test_a_refused_check_never_finishes() -> None:
    hass = _hass()
    entry = _entry([], _Photos(), cleaning=True)

    with pytest.raises(HomeAssistantError) as raised:
        await photo_tours.async_run_photo_tour(
            hass, entry, "vacuum.matic", [TourStop(room="Den")]
        )

    assert not isinstance(raised.value, PhotoCheckFailed)
    hass.bus.async_fire.assert_not_called()


async def test_progress_names_every_stop_and_where_it_stands(monkeypatch) -> None:
    seen: list[list[str]] = []
    robot = _Robot({"Den": _parked_in("Kitchen")})
    original = photo_tours._async_photograph

    async def photograph(hass, entry, *args) -> object:
        progress = entry.runtime_data.photo_tours.progress
        assert [stop["name"] for stop in progress["stops"]] == [
            "Kitchen",
            "Den",
            "Hall",
        ]
        assert progress["route"] == "Morning check"
        seen.append([stop["state"] for stop in progress["stops"]])
        return await original(hass, entry, *args)

    monkeypatch.setattr(photo_tours, "_async_photograph", photograph)
    await _check(
        robot,
        ["Kitchen", "Den", "Hall"],
        *(None, _photo(1), None, _photo(2)),
        route="Morning check",
    )

    assert seen == [
        ["now", "waiting", "waiting"],
        ["saved", "now", "waiting"],
        ["saved", "missed", "now"],
    ]


async def test_the_rest_of_a_missed_look_around_is_skipped(monkeypatch) -> None:
    desk = TourStop(room="Study", look_around=3)
    hall = TourStop(room="Hall")
    shots = [
        *(photo_tours._Shot(desk, "Study", index=0) for _ in range(3)),
        photo_tours._Shot(hall, "Hall", index=1),
    ]
    monkeypatch.setattr(photo_tours, "tour_shots", lambda _entry, _stops: shots)
    # It never leaves the dock for the study.
    robot = _Robot({"Study": DOCKED})

    check, hass, _ = await _check(robot, ["Kitchen"], None, _photo(1))

    assert isinstance(check, PhotoCheck)
    assert [missed.stop for missed in check.missed] == [{"room": "Study"}]
    # One try at the study, then the hall.
    sent = [data["room"] for _, name, data in _commands(hass) if name == "go_to_room"]
    assert sent == ["Study", "Hall"]


async def test_a_robot_sent_elsewhere_before_the_first_stop_is_left_alone() -> None:
    # Someone sent it to the hall while it was on its way to the den.
    robot = _Robot({"Den": _parked_in("Hall")})
    failed, hass, _ = await _check(robot, ["Den", "Kitchen"])

    assert isinstance(failed, PhotoCheckFailed)
    assert [name for _, name, _ in _commands(hass)] == ["go_to_room"]


async def test_parking_in_the_docks_room_is_still_a_change_of_task() -> None:
    # The last area report is Study. Going from charging to parked there
    # cannot be mistaken for a robot that stayed on its dock.
    robot = _Robot({"Den": _parked_in("Study")})
    failed, hass, _ = await _check(robot, ["Den", "Kitchen"])
    assert isinstance(failed, PhotoCheckFailed)
    assert failed.check.set_out
    assert [name for _, name, _ in _commands(hass)] == ["go_to_room"]


async def test_a_new_destination_after_a_miss_stops_the_next_drive(monkeypatch) -> None:
    robot = _Robot({"Den": DOCKED})
    photograph = photo_tours._async_photograph
    visits = 0

    async def interrupt(*args):
        nonlocal visits
        visits += 1
        if visits == 2:
            robot.state = _parked_in("Hall")
        return await photograph(*args)

    monkeypatch.setattr(photo_tours, "_async_photograph", interrupt)
    failed, hass, _ = await _check(robot, ["Den", "Kitchen"])
    assert visits == 2
    assert isinstance(failed, PhotoCheckFailed)
    assert failed.translation_key == "photo_tour_robot_busy"
    assert [name for _, name, _ in _commands(hass)] == ["go_to_room"]


@pytest.mark.parametrize("start", [DOCKED, _parked_in("Study")])
async def test_a_robot_that_never_left_is_sent_to_the_second_stop(start) -> None:
    robot = _Robot({"Den": start})
    robot.state = start
    check, _, _ = await _check(robot, ["Den", "Kitchen"], None, _photo(1))

    assert isinstance(check, PhotoCheck)
    assert [photo["room"] for photo in check.photos] == ["Kitchen"]


async def test_a_robot_that_stands_still_off_its_dock_is_sent_to_the_next_stop() -> (
    None
):
    """It was idle away from the dock and never moved for the first stop."""
    idle = SimpleNamespace(
        **{**vars(DOCKED), "is_charging": False, "current_area": "Study"}
    )
    robot = _Robot({"Den": idle})
    robot.state = idle
    check, _, _ = await _check(robot, ["Den", "Kitchen"], None, _photo(1))

    assert isinstance(check, PhotoCheck)
    assert [photo["room"] for photo in check.photos] == ["Kitchen"]


async def test_a_robot_sent_home_on_the_way_stays_home() -> None:
    """Someone docks it from the Matic app before it reaches the first stop."""
    robot = _Robot({"Den": MOVING})
    reads = 0

    async def read() -> SimpleNamespace:
        nonlocal reads
        reads += 1
        return DOCKED if reads > 5 else robot.state

    robot.read = read
    failed, hass, _ = await _check(robot, ["Den", "Kitchen"])

    assert isinstance(failed, PhotoCheckFailed)
    assert [name for _, name, _ in _commands(hass)] == ["go_to_room"]


async def test_a_robot_parked_in_the_last_missed_room_is_docked(monkeypatch) -> None:
    robot = _Robot()

    async def off_the_spot(*_args) -> None:
        robot.state = _parked_in("Den")
        raise photo_tours._error("photo_tour_no_arrival", room="Den")

    monkeypatch.setattr(photo_tours, "_async_photograph", off_the_spot)
    _, hass, _ = await _check(robot, ["Den"])

    assert _commands(hass)[-1][0] == "return_to_base"


@pytest.mark.parametrize("error", [asyncio.CancelledError(), RuntimeError("bug")])
async def test_a_check_cut_off_from_outside_still_finishes(monkeypatch, error) -> None:
    """An automation that restarts cancels the action it is waiting for."""
    hass, entry = _hass(), _entry([], _Photos())
    entry.runtime_data.client.async_get_state = _Robot().read
    monkeypatch.setattr(photo_tours, "_async_photograph", AsyncMock(side_effect=error))

    with pytest.raises(type(error)):
        await photo_tours.async_run_photo_tour(
            hass, entry, "vacuum.matic", [TourStop(room="Den")]
        )

    assert _finished(hass)["error"] == "photo_tour_stopped"


@pytest.mark.parametrize("own", [True, False])
async def test_a_late_photo_is_never_given_to_the_next_stop(clock, own: bool) -> None:
    """The den's photo arrives while the check waits for the hall's."""

    def taken_at(name: str, seconds: float) -> SimpleNamespace:
        return SimpleNamespace(
            photo_id=name,
            captured_at=test_photo_tours.START + timedelta(seconds=seconds),
        )

    def now() -> datetime:
        return test_photo_tours.START + timedelta(seconds=clock[0])

    with patch.object(photo_tours.dt_util, "utcnow", now):
        check, _, _ = await _check(
            _Robot(),
            ["Den", "Hall"],
            *NO_PHOTO,
            None,
            taken_at("late", 9),
            *([taken_at("own", 60)] if own else []),
        )

    if own:
        assert isinstance(check, PhotoCheck)
        assert [(p["room"], p["photo_id"]) for p in check.photos] == [("Hall", "own")]
    else:
        assert isinstance(check, PhotoCheckFailed)
        assert [item.stop for item in check.check.missed] == [
            {"room": "Den"},
            {"room": "Hall"},
        ]
