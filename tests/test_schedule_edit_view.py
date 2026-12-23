"""Requests the schedules API refuses before it reaches the robot."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import schedule_edit_view as module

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
    request.app = {KEY_HASS: Mock()}
    runtime = Mock()
    runtime.client.schedules = Mock(
        async_set_enabled=AsyncMock(), async_remove=AsyncMock()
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
    assert runtime.client.schedules.mock_calls == []


async def test_refuses_other_content_and_an_unknown_key(schedules):
    view, request, runtime, _lookup = schedules
    request.body = EDIT
    request.content_type = "text/plain"
    assert (await view.delete(request, "e")).status == 400
    request.content_type = "application/json"
    request.content_length = 1025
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
    for method in (view.get, view.put, view.delete):
        with pytest.raises(Unauthorized):
            await method(request, "e")
    assert runtime.client.schedules.mock_calls == []
