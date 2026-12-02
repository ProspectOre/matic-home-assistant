"""Shared fixtures for test_daily_room_limit.py tests."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

from aiohttp.test_utils import make_mocked_request
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import daily_room_limit
from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.http import DAILY_LIMIT_API_URL

SERIAL = "serial"
ROOM_ID = "kitchen"


def _floor():
    return FloorPlan(
        1, "partition", b"partition", (Room(ROOM_ID, "Kitchen", "p", b"k", ()),)
    )


def _state(robot, identity, now, zone="America/Los_Angeles"):
    return daily_room_limit.daily_state(
        robot, ROOM_ID, identity, now=now, timezone=ZoneInfo(zone)
    )


def _daily_limit_request(hass, body, *, admin=True):
    encoded = json.dumps(body).encode()
    request = make_mocked_request(
        "POST",
        DAILY_LIMIT_API_URL.format(entry_id="entry"),
        headers={
            "Content-Type": "application/json",
            "Content-Length": str(len(encoded)),
        },
        app={KEY_HASS: hass},
    )
    request["hass_user"] = SimpleNamespace(is_admin=admin)
    request._read_bytes = encoded
    return request


def _daily_limit_runtime(floor, setter):
    runtime = SimpleNamespace(
        session=SimpleNamespace(
            floor=SimpleNamespace(value=floor),
            info=SimpleNamespace(serial_number=SERIAL),
        ),
        slam_map=SimpleNamespace(floor_plan_is_current=MagicMock(return_value=True)),
        cleaning_plans=SimpleNamespace(
            cadence=SimpleNamespace(async_set_daily_limit=setter)
        ),
    )
    entry = SimpleNamespace(
        domain="matic_robot",
        state=ConfigEntryState.LOADED,
        entry_id="entry",
        runtime_data=runtime,
    )
    hass = SimpleNamespace(
        config_entries=SimpleNamespace(async_get_entry=MagicMock(return_value=entry))
    )
    return hass, runtime
