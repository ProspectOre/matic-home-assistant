"""Matic Map's route for the names of the robot, its floors and rooms."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, nullcontext
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock, patch

import pytest
from aiohttp import web
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import names_view
from custom_components.matic_robot.client import FloorPlan, Room
from custom_components.matic_robot.client.exceptions import (
    CannotConnectError,
    EndpointUnsupportedError,
)
from custom_components.matic_robot.names_view import MaticNamesView
from tests.session_fakes import SYNTHETIC_INFO, hass_running_tasks


class _Request(dict):
    def __init__(self, body: Any = None, *, admin: bool = True, length: int = 0):
        super().__init__(hass_user=SimpleNamespace(is_admin=admin))
        self.content_length = length
        self._body = body
        self.app = {KEY_HASS: hass_running_tasks()}

    async def json(self) -> Any:
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


def _runtime() -> Any:
    """A robot with two floors, two rooms and a photo spot, doing nothing."""
    floors = [SimpleNamespace(mission_id=n, label=f"Floor {n}") for n in (7, 8)]
    rooms = tuple(Room(n, n.title(), n, b"", ()) for n in ("kitchen", "study"))
    plan = FloorPlan(7, "partition", b"", rooms)
    return SimpleNamespace(
        client=SimpleNamespace(
            async_get_info=AsyncMock(
                return_value=SimpleNamespace(name="Robot", answered=True)
            ),
            async_get_displayed_mission=AsyncMock(
                return_value=SimpleNamespace(mapped_floors=floors)
            ),
            async_get_floor_plan=AsyncMock(return_value=plan),
            async_get_active_cleaning_session_state=AsyncMock(return_value=False),
            async_rename_robot=AsyncMock(),
            async_rename_floor=AsyncMock(),
            async_send_room_name=AsyncMock(),
            async_confirm_room_name=AsyncMock(),
        ),
        session=SimpleNamespace(
            info=SimpleNamespace(serial_number="serial"),
            heartbeat=SimpleNamespace(
                async_request_floor_plan_refresh=AsyncMock(),
                async_show_room_name=Mock(),
                async_settle_room_name=AsyncMock(),
            ),
        ),
        photo_tours=SimpleNamespace(running=False),
        cleaning_plans=SimpleNamespace(
            ledger=SimpleNamespace(
                active_run_id=Mock(return_value=None),
                pending_native_reconciliation=Mock(return_value=None),
            ),
            control=SimpleNamespace(
                external_command=Mock(side_effect=lambda _serial: nullcontext())
            ),
        ),
        viewpoints=SimpleNamespace(all=(SimpleNamespace(name="Back door"),)),
    )


async def _send(runtime: Any, method: str, request: _Request) -> tuple[int, Any]:
    with (
        patch.object(names_view, "runtime_for_entry", return_value=runtime),
        patch.object(names_view, "_device", return_value=None),
    ):
        response = await getattr(MaticNamesView(), method)(request, "e")
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    return response.status, json.loads(response.body)


async def test_the_route_lists_what_the_robot_calls_things() -> None:
    assert await _send(_runtime(), "get", _Request()) == (
        200,
        {
            "robot": "Robot",
            "home_assistant": None,
            "floors": [
                {"id": 7, "name": "Floor 7", "active": True},
                {"id": 8, "name": "Floor 8", "active": False},
            ],
            "rooms": [
                {"id": "kitchen", "name": "Kitchen"},
                {"id": "study", "name": "Study"},
            ],
        },
    )


async def test_a_robot_without_a_map_or_a_reported_name_still_answers() -> None:
    runtime = _runtime()
    runtime.client.async_get_info.return_value.name = ""
    runtime.client.async_get_displayed_mission.side_effect = CannotConnectError
    runtime.client.async_get_floor_plan.side_effect = CannotConnectError
    assert await _send(runtime, "get", _Request()) == (
        200,
        {"robot": None, "home_assistant": None, "floors": [], "rooms": []},
    )


async def test_an_unreachable_or_unloaded_robot_has_no_names() -> None:
    runtime = _runtime()
    runtime.client.async_get_info.side_effect = CannotConnectError
    unavailable = {"error": "robot_unavailable"}
    assert await _send(runtime, "get", _Request()) == (409, unavailable)
    assert await _send(None, "get", _Request()) == (404, unavailable)
    assert await _send(None, "put", _Request({"name": "New"})) == (404, unavailable)


@pytest.mark.parametrize(
    "body",
    [
        None,
        [],
        {},
        {"floor": 7},
        {"name": 1},
        {"name": " "},
        {"name": "x" * 65},
        {"name": "two\nlines"},
        {"name": "New", "floor": True},
        {"name": "New", "room": 1},
        {"name": "New", "floor": 7, "room": "study"},
        ValueError("bad"),
    ],
)
async def test_the_route_refuses_a_malformed_body(body: Any) -> None:
    runtime = _runtime()
    refused = (400, {"error": "invalid_name"})
    assert await _send(runtime, "put", _Request(body)) == refused
    runtime.client.async_rename_robot.assert_not_awaited()


async def test_the_route_refuses_an_oversized_body() -> None:
    request = _Request({"name": "New"}, length=1025)
    assert await _send(_runtime(), "put", request) == (400, {"error": "invalid_name"})


@pytest.mark.parametrize(
    ("body", "error"),
    [
        ({"name": "New", "floor": 9}, "unknown"),
        ({"name": "floor 8", "floor": 7}, "name_taken"),
        ({"name": "New", "room": "hall"}, "unknown"),
        # The app writes rooms with and without "the".
        ({"name": "the study", "room": "kitchen"}, "name_taken"),
        ({"name": "back door", "room": "kitchen"}, "name_taken"),
    ],
)
async def test_the_route_refuses_a_name_that_would_confuse(
    body: dict[str, Any], error: str
) -> None:
    runtime = _runtime()
    assert await _send(runtime, "put", _Request(body)) == (409, {"error": error})
    runtime.client.async_rename_floor.assert_not_awaited()
    runtime.client.async_send_room_name.assert_not_awaited()


@pytest.mark.parametrize("busy", ["tour", "plan", "result", "clean", "unclear"])
async def test_a_room_keeps_its_name_while_the_robot_works(busy: str) -> None:
    runtime = _runtime()
    if busy == "tour":
        runtime.photo_tours.running = True
    elif busy == "plan":
        runtime.cleaning_plans.ledger.active_run_id.return_value = "run"
    elif busy == "result":
        ledger = runtime.cleaning_plans.ledger
        ledger.pending_native_reconciliation.return_value = {"room": "Kitchen"}
    else:
        state = True if busy == "clean" else None
        runtime.client.async_get_active_cleaning_session_state.return_value = state
    request = _Request({"name": "New", "room": "study"})
    assert await _send(runtime, "put", request) == (409, {"error": "robot_busy"})
    runtime.client.async_send_room_name.assert_not_awaited()


async def test_commands_wait_for_a_new_room_name_only_until_it_is_sent() -> None:
    runtime = _runtime()
    held = False

    @asynccontextmanager
    async def hold(serial_number: str) -> AsyncGenerator[None]:
        nonlocal held
        assert serial_number == "serial"
        held = True
        yield
        held = False

    def check(*_args: Any) -> bool:
        assert held
        return False

    runtime.cleaning_plans.control.external_command = hold
    client = runtime.client
    client.async_get_active_cleaning_session_state.side_effect = check
    client.async_send_room_name.side_effect = check

    heartbeat = runtime.session.heartbeat
    heartbeat.async_show_room_name.side_effect = check

    def let_go(*_args: Any) -> None:
        assert not held
        # A clean that starts now goes by the name the robot will report.
        heartbeat.async_show_room_name.assert_called_once_with(7, "study", "Den")
        heartbeat.async_settle_room_name.assert_not_awaited()

    client.async_confirm_room_name.side_effect = let_go
    request = _Request({"name": "Den", "room": "study"})
    assert (await _send(runtime, "put", request))[0] == 200
    client.async_send_room_name.assert_awaited_once()
    client.async_confirm_room_name.assert_awaited_once()
    heartbeat.async_settle_room_name.assert_awaited_once_with(confirmed=True)

    runtime.cleaning_plans.control.external_command = Mock(
        side_effect=HomeAssistantError()
    )
    refused = (409, {"error": "robot_unavailable"})
    assert await _send(runtime, "put", request) == refused
    client.async_send_room_name.assert_awaited_once()


async def test_two_rooms_renamed_at_once_do_not_get_the_same_name() -> None:
    runtime = _runtime()
    view = MaticNamesView()
    sent, shown = asyncio.Event(), asyncio.Event()

    async def confirm(*_args: Any) -> None:
        sent.set()
        await shown.wait()
        plan = runtime.client.async_get_floor_plan.return_value
        rooms = (plan.rooms[0], replace(plan.rooms[1], name="Den"))
        runtime.client.async_get_floor_plan.return_value = replace(plan, rooms=rooms)

    runtime.client.async_confirm_room_name.side_effect = confirm

    def rename(room: str) -> asyncio.Task[web.Response]:
        request: Any = _Request({"name": "Den", "room": room})
        return asyncio.create_task(view.put(request, "e"))

    with (
        patch.object(names_view, "runtime_for_entry", return_value=runtime),
        patch.object(names_view, "_device", return_value=None),
    ):
        first = rename("study")
        await sent.wait()
        second = rename("kitchen")
        await asyncio.sleep(0)
        shown.set()
        assert (await first).status == 200
        refused = await second
    assert (refused.status, refused.body) == (409, b'{"error":"name_taken"}')
    runtime.client.async_send_room_name.assert_awaited_once()


async def test_an_unconfirmed_room_name_is_not_kept() -> None:
    runtime = _runtime()
    runtime.client.async_confirm_room_name.side_effect = CannotConnectError()
    request = _Request({"name": "Den", "room": "study"})
    assert await _send(runtime, "put", request) == (409, {"error": "unconfirmed"})
    settle = runtime.session.heartbeat.async_settle_room_name
    settle.assert_awaited_once_with(confirmed=False)


async def test_a_room_can_change_only_the_case_of_its_name() -> None:
    runtime = _runtime()
    status, _body = await _send(
        runtime, "put", _Request({"name": " STUDY ", "room": "study"})
    )
    assert status == 200
    plan = runtime.client.async_get_floor_plan.return_value
    runtime.client.async_send_room_name.assert_awaited_once_with(
        plan, plan.rooms[1], "STUDY"
    )
    runtime.session.heartbeat.async_settle_room_name.assert_awaited_once()


async def test_a_change_the_robot_does_not_confirm_is_reported() -> None:
    runtime = _runtime()
    runtime.client.async_rename_floor.side_effect = CannotConnectError
    request = _Request({"name": "New", "floor": 7})
    assert await _send(runtime, "put", request) == (409, {"error": "unconfirmed"})
    runtime.session.heartbeat.async_request_floor_plan_refresh.assert_not_awaited()


async def test_a_robot_that_reports_no_name_is_not_renamed() -> None:
    runtime = _runtime()
    runtime.client.async_rename_robot.side_effect = EndpointUnsupportedError
    request = _Request({"name": "New"})
    assert await _send(runtime, "put", request) == (409, {"error": "unsupported"})


async def test_a_robot_removed_from_the_device_list_is_still_renamed() -> None:
    runtime = _runtime()
    runtime.session.info = replace(SYNTHETIC_INFO, name="Robot")
    request = _Request({"name": "New"})
    hass = request.app[KEY_HASS]
    hass.config_entries.async_get_entry.return_value.title = "Someone's title"
    assert (await _send(runtime, "put", request))[0] == 200
    runtime.client.async_rename_robot.assert_awaited_once_with("New")
    assert runtime.session.info.name == "New"
    hass.config_entries.async_update_entry.assert_not_called()


async def test_only_administrators_read_or_change_names() -> None:
    for method in ("get", "put"):
        with pytest.raises(Unauthorized):
            await _send(_runtime(), method, _Request({"name": "New"}, admin=False))
