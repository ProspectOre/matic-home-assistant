"""Requests Matic Map's room endpoint turns away before anything is read."""

from __future__ import annotations

import math
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import room_edit_view
from custom_components.matic_robot.room_edit_view import MaticRoomsView
from tests.session_fakes import hass_running_tasks

KEY = {"map_session_key": "a" * 64}
MERGE = {"action": "merge", "rooms": ["a", "b"], "name": "Test", **KEY}
POINT = {"x": 1.5, "y": 2}
SPLIT = {"action": "split", "room": "a", "start": POINT, "end": POINT, **KEY}
DELETE = {"action": "delete", "room": "a", **KEY}


class _Request(dict):
    def __init__(self, body: Any, *, admin: bool = True, length: int = 0) -> None:
        super().__init__(hass_user=SimpleNamespace(is_admin=admin))
        self.content_length = length
        self._body = body
        self.app = {KEY_HASS: hass_running_tasks()}

    async def json(self) -> Any:
        return self._body


async def _post(request: Any, runtime: Any = None) -> int:
    with patch.object(room_edit_view, "runtime_for_entry", return_value=runtime):
        return (await MaticRoomsView().post(request, "e")).status


@pytest.mark.parametrize(
    "body",
    [
        None,
        {**DELETE, "extra": 1},
        {**DELETE, "action": "rename"},
        {**DELETE, "map_session_key": 5},
        {**DELETE, "room": 5},
        {**MERGE, "rooms": "ab"},
        {**MERGE, "rooms": ["a", 5]},
        {**MERGE, "rooms": ["a"]},
        {**MERGE, "rooms": ["a", "a"]},
        {**MERGE, "rooms": [str(n) for n in range(17)]},
        {**MERGE, "name": " "},
        {**SPLIT, "start": [1, 2]},
        {**SPLIT, "start": {"x": 1}},
        {**SPLIT, "end": {"x": 1, "y": True}},
    ],
)
async def test_a_malformed_edit_is_refused(body: Any) -> None:
    assert await _post(_Request(body), object()) == 400


async def test_a_body_that_is_too_large_is_refused() -> None:
    assert await _post(_Request(DELETE, length=5000), object()) == 400


async def test_a_line_off_any_map_is_refused() -> None:
    body = {**SPLIT, "end": {"x": math.nan, "y": 0}}
    assert await _post(_Request(body), object()) == 409


async def test_a_robot_that_is_not_loaded_is_not_found() -> None:
    assert await _post(_Request(DELETE)) == 404


async def test_only_an_administrator_edits_rooms() -> None:
    with pytest.raises(Unauthorized):
        await _post(_Request(DELETE, admin=False), object())
