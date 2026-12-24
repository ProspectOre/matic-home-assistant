"""Requests the schedules API refuses before it reaches the robot."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import schedule_edit_view as module
from tests.session_fakes import hass_running_tasks

EDIT = {"id": "0a", "revision": "r"}


class Request(dict):
    content_type = "application/json"
    content_length = 30
    body: object = None

    async def json(self):
        if self.body is None:
            raise ValueError
        return self.body


@pytest.fixture
def schedules():
    request = Request(hass_user=SimpleNamespace(is_admin=True))
    request.app = {KEY_HASS: hass_running_tasks()}
    runtime = Mock()
    runtime.client.async_get_sink_posture = AsyncMock()
    runtime.client.schedules = Mock(
        async_set_enabled=AsyncMock(),
        async_remove=AsyncMock(),
        async_home_zone=AsyncMock(return_value=b"z"),
    )
    with patch.object(module, "runtime_for_entry", return_value=runtime) as lookup:
        yield module.MaticSchedulesView(), request, runtime, lookup


@pytest.mark.parametrize(
    ("method", "body"),
    [
        ("put", None),
        ("put", []),
        ("put", EDIT),
        ("put", {**EDIT, "enabled": 1}),
        ("put", {**EDIT, "id": 7, "enabled": True}),
        ("put", {**EDIT, "id": "xyz", "enabled": True}),
        ("put", {**EDIT, "weekdays": "monday", "minute": 1}),
        ("put", {**EDIT, "weekdays": [], "minute": 1}),
        ("put", {**EDIT, "weekdays": ["monday"], "minute": 1, "name": " "}),
        ("put", {**EDIT, "weekdays": ["monday"], "minute": 1, "rooms": ["r"]}),
        ("post", {"kind": "refill", "weekdays": ["monday"], "minute": 1440}),
        ("post", {"kind": "cleaning", "weekdays": ["monday"], "minute": 1}),
        ("delete", {**EDIT, "enabled": True}),
        ("delete", {**EDIT, "revision": None}),
    ],
)
async def test_refuses_a_malformed_edit(schedules, method, body):
    view, request, runtime, _lookup = schedules
    request.body = body
    refused = await getattr(view, method)(request, "e")
    assert (refused.status, json.loads(refused.body)) == (
        400,
        {"error": "invalid_request"},
    )
    runtime.client.schedules.async_set_enabled.assert_not_awaited()
    runtime.client.schedules.async_change.assert_not_called()
    runtime.client.schedules.async_add.assert_not_called()
    runtime.client.schedules.async_remove.assert_not_awaited()


async def test_refuses_other_content_and_an_unknown_key(schedules):
    view, request, runtime, _lookup = schedules
    request.body = EDIT
    request.content_type = "text/plain"
    assert (await view.delete(request, "e")).status == 400
    request.content_type = "application/json"
    request.content_length = 16385
    assert (await view.delete(request, "e")).status == 400
    runtime.client.schedules.async_remove.assert_not_awaited()
    request.content_length = 30
    runtime.client.schedules.async_remove.side_effect = ValueError
    assert (await view.delete(request, "e")).status == 400


async def test_needs_a_loaded_robot_and_an_administrator(schedules):
    view, request, runtime, lookup = schedules
    request.body = EDIT
    lookup.return_value = None
    assert (await view.get(request, "e")).status == 404
    assert (await view.delete(request, "e")).status == 404
    request["hass_user"].is_admin = False
    for method in (view.get, view.post, view.put, view.delete):
        with pytest.raises(Unauthorized):
            await method(request, "e")
    assert runtime.client.schedules.mock_calls == []


async def test_adds_nothing_without_a_floor(schedules):
    view, request, runtime, _lookup = schedules
    runtime.session.floor.value = None
    request.body = {"kind": "refill", "weekdays": ["monday"], "minute": 480}
    assert (await view.post(request, "e")).status == 400
    runtime.client.schedules.async_add.assert_not_called()
    request.body = {
        **EDIT,
        "weekdays": ["monday"],
        "minute": 480,
        "rooms": ["r"],
        "cleaning_mode": "mop",
        "coverage_setting": "quick",
    }
    assert (await view.put(request, "e")).status == 400
    runtime.client.schedules.async_change.assert_not_called()


@pytest.mark.parametrize("floor", [None, object()])
async def test_a_robot_without_refills_or_a_sink_offers_none(schedules, floor):
    view, request, runtime, _lookup = schedules
    unsupported = module.EndpointUnsupportedError
    runtime.session.floor.value = floor and SimpleNamespace(rooms=())

    async def read(kind):
        if kind is module.ScheduleKind.REFILL:
            raise unsupported
        return ()

    runtime.client.schedules.async_read = read
    runtime.client.async_get_sink_posture.side_effect = unsupported
    listed = json.loads((await view.get(request, "e")).body)
    assert listed == {"schedules": [], "rooms": [], "can_add_refill": False}
