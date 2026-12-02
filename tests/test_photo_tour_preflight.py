"""Photo tour: room visits, photo links and the photo view."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
from custom_components.matic_robot.client.exceptions import CannotConnectError
from tests import photo_tour_fakes
from tests.photo_tour_fakes import (
    DOCKED,
    MOVING,
    _commands,
    _entry,
    _hass,
    _parked_in,
    _photo,
    _Photos,
    _run_rooms,
)

clock = photo_tour_fakes.clock
robot_commands = photo_tour_fakes.robot_commands


async def test_tour_ignores_an_older_photo_the_store_had_not_seen() -> None:
    # The read before the snap finds an old photo, which is not the tour's.
    # An old one that lands after the snap is filed by its capture time; see
    # test_photo_library.test_a_requested_photo_goes_to_its_album.
    hass = _hass()
    store = _Photos(_photo(0), None, _photo(1))
    entry = _entry([_parked_in("Kitchen")] * 30, store)

    result = await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert [photo["photo_id"] for photo in result] == ["photo-1"]


async def test_tour_accepts_a_robot_that_never_seems_to_leave() -> None:
    hass = _hass()
    # Sent to the room it is already parked in: the leave wait times out
    # quietly and the robot is photographed where it is.
    states = [_parked_in("Kitchen")] * 30
    entry = _entry(states, _Photos(None, _photo(1)))

    result = await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert [photo["photo_id"] for photo in result] == ["photo-1"]
    assert [command for _, command, _ in _commands(hass)] == [
        "go_to_room",
        "emote",
        "",
    ]
    assert _commands(hass)[-1][0] == "return_to_base"


async def test_tour_resolves_room_id_to_reported_name() -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            _parked_in("The Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
        ],
        _Photos(None, _photo(1)),
        rooms=[SimpleNamespace(id="room-kitchen", name="Kitchen")],
    )

    result = await _run_rooms(
        hass,
        entry,
        "vacuum.matic",
        ["room-kitchen"],
    )

    assert result[0]["room"] == "room-kitchen"
    assert _commands(hass)[0][2] == {"room": "room-kitchen"}
    assert [service for service, _, _ in _commands(hass)] == [
        "robot",
        "robot",
        "return_to_base",
    ]


@pytest.mark.parametrize("reported_area", ["Kitchen", None, "unknown", "unavailable"])
async def test_tour_does_not_accept_a_wrong_or_unknown_room(
    reported_area: str | None,
) -> None:
    hass = _hass()
    # The request for Dining is ignored. A parked robot in Kitchen, or one
    # whose area cannot be read, is not evidence that it reached Dining.
    wrong_area = _parked_in(reported_area)
    entry = _entry(
        [DOCKED, wrong_area] + [wrong_area] * 100,
        _Photos(None, _photo(1)),
        rooms=[
            SimpleNamespace(id="room-kitchen", name="Kitchen"),
            SimpleNamespace(id="room-dining", name="Dining"),
        ],
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Dining"])

    assert raised.value.translation_key == "photo_tour_no_arrival"
    assert raised.value.translation_placeholders == {"room": "Dining"}
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room"]
    hass.bus.async_fire.assert_not_called()


def test_unresolved_room_is_left_for_go_to_room_validation() -> None:
    entry = _entry(
        [],
        _Photos(),
        rooms=[SimpleNamespace(id="room-kitchen", name="Kitchen")],
    )

    assert photo_tours._room_area_name(entry, "missing-room") == "missing-room"


@pytest.mark.parametrize(
    ("states", "arrivals", "key", "placeholders", "docked"),
    [
        # A robot still on its way may have been given another task.
        (
            [DOCKED] + [MOVING] * 200,
            (),
            "photo_tour_no_arrival",
            {"room": "Den"},
            False,
        ),
        (
            [DOCKED, _parked_in("Den"), _parked_in("Den"), _parked_in("Den")],
            (),
            "photo_tour_no_photo",
            {"room": "Den"},
            True,
        ),
        # Docking an unreadable robot could stop a clean it has since started.
        (CannotConnectError("offline"), (), "photo_tour_unreachable", None, False),
    ],
)
async def test_tour_failures_dock_a_robot_still_free(
    states, arrivals, key: str, placeholders, docked: bool
) -> None:
    hass = _hass()
    entry = _entry(states, _Photos(*arrivals))

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Den"])

    assert raised.value.translation_key == key
    assert raised.value.translation_placeholders == placeholders
    assert (("return_to_base", "", None) in _commands(hass)) is docked
    hass.bus.async_fire.assert_not_called()


@pytest.mark.parametrize(
    ("operational", "key", "placeholders"),
    [
        ({"cleaning": True}, "photo_tour_robot_busy", None),
        ({"paused": True}, "photo_tour_robot_busy", None),
        ({"returning": True}, "photo_tour_robot_busy", None),
        ({"battery": 19}, "photo_tour_low_battery", {"battery": "19"}),
    ],
)
async def test_tour_refuses_a_busy_or_flat_robot(
    operational, key: str, placeholders
) -> None:
    hass = _hass()
    entry = _entry([], _Photos(), **operational)

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Den"])

    assert raised.value.translation_key == key
    assert raised.value.translation_placeholders == placeholders
    assert _commands(hass) == []


async def test_tour_requires_opt_in_before_any_command() -> None:
    hass = _hass()
    entry = _entry([DOCKED], _Photos())
    entry.options["photo_allow_unattended"] = False

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_not_opted_in"
    assert _commands(hass) == []


async def test_tour_refuses_a_configured_no_photo_room_before_moving() -> None:
    hass = _hass()
    entry = _entry([DOCKED], _Photos())
    entry.options["photo_no_photo_rooms"] = ["kitchen"]

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_room_blocked"
    assert _commands(hass) == []


async def test_tour_fails_closed_when_saved_no_photo_room_is_stale() -> None:
    hass = _hass()
    entry = _entry([DOCKED], _Photos())
    entry.options["photo_no_photo_rooms"] = ["removed-room-id"]

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_rooms_unavailable"
    assert _commands(hass) == []
