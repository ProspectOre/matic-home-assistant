"""Matic Map opens for every user; its data views still require an administrator."""

from __future__ import annotations

import re
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from aiohttp.test_utils import make_mocked_request
from homeassistant.components import frontend, panel_custom
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from custom_components.matic_robot import async_setup
from custom_components.matic_robot.household_map import MaticHouseholdMapView
from custom_components.matic_robot.photos import (
    MaticRobotPhotoPreviewView,
    MaticRobotPhotoView,
)
from custom_components.matic_robot.slam_scene import (
    MaticSlamScenePagesView,
    MaticSlamSceneView,
)

# Photo links in notifications open for any signed-in user; the household view
# never requests them. The live map follows the Map camera's permission
# (tests/e2e/test_household_access.py).
SIGNED_IN_VIEWS = (
    MaticHouseholdMapView,
    MaticRobotPhotoView,
    MaticRobotPhotoPreviewView,
    MaticSlamScenePagesView,
    MaticSlamSceneView,
)
METHODS = ("get", "post", "put", "patch", "delete")


async def _registered_views() -> tuple[list[HomeAssistantView], MagicMock]:
    hass = SimpleNamespace(
        is_running=False,
        http=SimpleNamespace(
            register_view=MagicMock(), async_register_static_paths=AsyncMock()
        ),
        bus=SimpleNamespace(
            async_fire=MagicMock(),
            async_listen=MagicMock(return_value=MagicMock()),
            async_listen_once=MagicMock(return_value=MagicMock()),
        ),
        services=SimpleNamespace(async_register=MagicMock()),
        data={frontend.DATA_EXTRA_MODULE_URL: set()},
    )
    with (
        patch(
            "homeassistant.components.panel_custom.async_register_panel",
            autospec=True,
            side_effect=panel_custom.async_register_panel,
        ) as register_panel,
        patch("custom_components.matic_robot.plans.CleaningPlanManager") as plans,
        patch("custom_components.matic_robot.services.FirmwareTracker") as firmware,
        patch(
            "custom_components.matic_robot.async_register_matic_llm_api",
            return_value=SimpleNamespace(id="matic_robot_operations"),
        ),
        patch("custom_components.matic_robot.async_at_started"),
    ):
        plans.return_value.async_load = AsyncMock()
        firmware.return_value.async_load = AsyncMock()
        assert await async_setup(hass, {}) is True
    views = [call.args[0] for call in hass.http.register_view.call_args_list]
    return [view() if isinstance(view, type) else view for view in views], (
        register_panel
    )


def _non_admin_request(method: str):
    request = make_mocked_request(
        method.upper(), "/", app={KEY_HASS: SimpleNamespace()}
    )
    request["hass_user"] = SimpleNamespace(is_admin=False, id="household")
    return request


async def test_the_panel_is_registered_for_every_user() -> None:
    _views, register_panel = await _registered_views()

    assert register_panel.await_args.kwargs["require_admin"] is False


async def test_every_data_view_refuses_a_user_who_is_not_an_administrator() -> None:
    views, _register_panel = await _registered_views()
    guarded = [view for view in views if not isinstance(view, SIGNED_IN_VIEWS)]
    assert len(views) - len(guarded) == len(SIGNED_IN_VIEWS)

    handlers = 0
    for view in guarded:
        assert view.requires_auth, view.url
        placeholders = re.findall(r"\{(\w+)\}", view.url)
        for method in METHODS:
            handler = getattr(view, method, None)
            if handler is None:
                continue
            handlers += 1
            with pytest.raises(Unauthorized):
                await handler(
                    _non_admin_request(method),
                    **dict.fromkeys(placeholders, "entry"),
                )
    # 26 administrator views; some serve more than one method.
    assert len(guarded) == 26
    assert handlers > len(guarded)
