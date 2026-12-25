"""Requests Matic Map's zone endpoints turn away."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest
from aiohttp import web
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.http import async_finish
from custom_components.matic_robot.zone_edit_view import (
    MaticZonesView,
    MaticZoneView,
)

CIRCLE = {"x": 1.5, "y": 2, "radius": 0.3}
BODY = {"kind": "no_go", "circles": [CIRCLE], "map_session_key": "a" * 64}


class _Request(dict):
    content_length = None

    def __init__(
        self, body: Any = None, *, loaded: bool = True, admin: bool = True
    ) -> None:
        super().__init__(hass_user=SimpleNamespace(is_admin=admin))
        self._body = body
        entry = (
            SimpleNamespace(
                domain=DOMAIN, state=ConfigEntryState.LOADED, runtime_data=object()
            )
            if loaded
            else None
        )
        entries = SimpleNamespace(async_get_entry=lambda _id: entry)
        self.app = {KEY_HASS: SimpleNamespace(config_entries=entries)}

    async def json(self) -> Any:
        return self._body


@pytest.mark.parametrize(
    "body",
    [
        None,
        {**BODY, "extra": 1},
        {**BODY, "kind": "stairs"},
        {**BODY, "circles": CIRCLE},
        {**BODY, "circles": [CIRCLE, None]},
        {**BODY, "circles": [CIRCLE, {**CIRCLE, "x": "1"}]},
        {**BODY, "circles": [{**CIRCLE, "radius": True}]},
        {**BODY, "circles": [{"x": 1, "y": 1}]},
        {**BODY, "map_session_key": 5},
    ],
)
async def test_a_malformed_area_is_refused(body: Any) -> None:
    response = await MaticZonesView().post(_Request(body), "e")
    assert response.status == 400


async def test_a_robot_that_is_not_loaded_is_not_found() -> None:
    request = _Request(BODY, loaded=False)
    assert (await MaticZonesView().post(request, "e")).status == 404
    assert (await MaticZoneView().delete(request, "e", "7-0-0-a")).status == 404


async def test_only_an_administrator_edits_the_map() -> None:
    request = _Request(BODY, admin=False)
    with pytest.raises(Unauthorized):
        await MaticZonesView().post(request, "e")
    with pytest.raises(Unauthorized):
        await MaticZoneView().delete(request, "e", "7-0-0-a")


async def test_an_edit_outlives_the_page_that_asked_for_it(hass: HomeAssistant) -> None:
    sent, confirmed, shown = asyncio.Event(), asyncio.Event(), []

    async def edit() -> web.Response:
        sent.set()
        await confirmed.wait()
        shown.append("zone")
        return web.Response()

    request = hass.async_create_task(async_finish(hass, edit(), "edit"))
    await sent.wait()
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request
    confirmed.set()
    await hass.async_block_till_done()
    assert shown == ["zone"]
