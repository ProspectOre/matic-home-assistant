"""Shared photo-tour fakes and fixtures."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock, patch

import pytest

from custom_components.matic_robot import photo_tours
from custom_components.matic_robot.client.snaps import RobotPhoto
from custom_components.matic_robot.photo_tours import TourStop
from custom_components.matic_robot.robot_controls import (
    RobotControls,
)

START = datetime(2026, 10, 31, 1, 0, tzinfo=UTC)

# Runtime data with a tour runner and nothing else a tour could read.
_RUNNER_ONLY = SimpleNamespace(photo_tours=photo_tours.PhotoTours())


def _state(
    *codes: int, area: str | None = None, battery: int | None = 80
) -> SimpleNamespace:
    return SimpleNamespace(
        state_codes=codes,
        cleaning=119 in codes,
        paused=False,
        returning=104 in codes,
        current_area=area,
        battery_percentage=battery,
    )


DOCKED = _state(100)

MOVING = _state(103)

CLEANING = _state(119)


def _parked_in(area: str | None) -> SimpleNamespace:
    return _state(photo_tours.PARKED_STATE_CODE, area=area)


def _photo(number: int) -> RobotPhoto:
    return RobotPhoto(
        f"photo-{number}",
        START + timedelta(minutes=number),
        f"image-{number}".encode(),
        None,
        4,
        3,
    )


class _Photos:
    """Reveal one queued photo per refresh, or nothing for ``None``.

    The tour refreshes once before each snap, then polls after it. A photo
    goes to the album the last snap asked for, once; any other is manual.
    """

    def __init__(self, *arrivals: RobotPhoto | None) -> None:
        self._arrivals = list(arrivals)
        self._albums: dict[str, list[RobotPhoto]] = {}
        self._saved: dict[str, RobotPhoto] = {}
        self.expected: str | None = None
        self.albums_asked: list[str] = []

    def async_expect_photo(self, album: str):
        self.expected = album
        self.albums_asked.append(album)
        return MagicMock()

    def album(self, album: str) -> list[RobotPhoto]:
        return list(self._albums.get(album, ()))

    async def async_image(
        self, photo_id: str, *, preview: bool = False
    ) -> bytes | None:
        photo = self._saved.get(photo_id)
        if photo is None:
            return None
        return photo.preview or photo.image if preview else photo.image

    async def async_read(self) -> bool:
        arrival = self._arrivals.pop(0) if self._arrivals else None
        if isinstance(arrival, Exception):
            raise arrival
        if arrival is None:
            return False
        album, self.expected = self.expected or "manual", None
        self._albums.setdefault(album, []).append(arrival)
        self._saved[arrival.photo_id] = arrival
        return True

    async_refresh = async_read


def _saved(*photos: RobotPhoto) -> _Photos:
    """A library that already holds ``photos``."""
    library = _Photos()
    library._saved = {photo.photo_id: photo for photo in photos}
    return library


def _entry(
    states,
    store,
    *,
    cleaning=False,
    paused=False,
    returning=False,
    battery=80,
    entry_id="e",
    rooms=None,
):
    client = SimpleNamespace(async_get_state=AsyncMock(side_effect=states))
    operational = SimpleNamespace(
        cleaning=cleaning,
        paused=paused,
        returning=returning,
        battery_percentage=battery,
    )
    entry = SimpleNamespace(
        entry_id=entry_id,
        runtime_data=SimpleNamespace(
            client=client,
            photos=store,
            photo_tours=photo_tours.PhotoTours(),
            session=SimpleNamespace(
                state=SimpleNamespace(value=SimpleNamespace(operational=operational)),
                floor=SimpleNamespace(value=None),
                telemetry=SimpleNamespace(value=None),
                error=SimpleNamespace(value=None),
                heartbeat=SimpleNamespace(async_request_refresh=AsyncMock()),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    mapped_rooms = rooms or [
        SimpleNamespace(
            id=name.lower().replace(" ", "-"),
            protocol_id=name.lower().replace(" ", "-"),
            name=name,
        )
        for name in ("Kitchen", "Dining", "Den", "Hall", "Study", "Living room")
    ]
    entry.runtime_data.session.floor.value = SimpleNamespace(
        rooms=[
            room
            if hasattr(room, "protocol_id")
            else SimpleNamespace(id=room.id, protocol_id=room.id, name=room.name)
            for room in mapped_rooms
        ]
    )
    entry.runtime_data.session.telemetry.value = SimpleNamespace(
        schedules=(), timezone=None
    )
    entry.runtime_data.slam_map = SimpleNamespace(
        floor_plan_is_current=MagicMock(return_value=True)
    )
    entry.options = {
        "photo_allow_unattended": True,
        "photo_no_photo_rooms": [],
        "photo_cooldown_seconds": 0,
    }
    operational.current_area = None
    return entry


def _run_rooms(hass, entry, entity_id, rooms, **kwargs):
    """Run a mission with one room stop per room."""
    return photo_tours.async_run_photo_tour(
        hass, entry, entity_id, [TourStop(room=room) for room in rooms], **kwargs
    )


# What the mission sent, in order: robot commands and Home Assistant actions.
_sent = Mock()


def _hass():
    hass = SimpleNamespace(
        data={},
        services=SimpleNamespace(async_call=AsyncMock()),
        bus=SimpleNamespace(async_fire=MagicMock(), async_listen_once=MagicMock()),
    )
    _sent.attach_mock(hass.services.async_call, "service")
    return hass


@pytest.fixture(autouse=True)
def robot_commands():
    """Record the robot's go to room and snap commands instead of sending them."""
    global _sent
    _sent = Mock()
    _sent.attach_mock(AsyncMock(), "go_to_room")
    _sent.attach_mock(AsyncMock(), "take_photo")

    async def take_photo(robot: RobotControls, album: str) -> None:
        robot._entry.runtime_data.photos.async_expect_photo(album)
        await _sent.take_photo()

    with (
        patch.object(RobotControls, "async_go_to_room", _sent.go_to_room),
        patch.object(RobotControls, "async_take_photo", take_photo),
    ):
        yield


@pytest.fixture(autouse=True)
def clock():
    """Make every poll advance a fake clock instead of waiting."""
    now = [0.0]

    async def sleep(seconds: float) -> None:
        now[0] += seconds

    with (
        patch.object(photo_tours, "monotonic", lambda: now[0]),
        patch.object(photo_tours.asyncio, "sleep", sleep),
        patch.object(
            photo_tours.dt_util,
            "utcnow",
            lambda: START + timedelta(seconds=90),
        ),
    ):
        photo_tours._last_tour_started.clear()
        yield now
        photo_tours._last_tour_started.clear()


def _commands(hass) -> list[tuple[str, str, dict | None]]:
    """List robot commands as ("robot", command, params) and actions by name."""
    commands: list[tuple[str, str, dict | None]] = []
    for name, args, _kwargs in _sent.mock_calls:
        if name == "go_to_room":
            commands.append(("robot", "go_to_room", {"room": args[0]}))
        elif name == "take_photo":
            commands.append(("robot", "emote", {"kind": "snap"}))
        elif name == "service":
            data = args[2]
            commands.append((args[1], data.get("command", ""), data.get("params")))
    return commands


async def _photograph_kitchen(_hass, _entry, _entity, _room, arrivals, _album):
    arrivals.append("Kitchen")
    return _photo(1)
