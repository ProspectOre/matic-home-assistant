"""Photo route and viewpoint writes report storage failures privately."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot import photo_route_view, viewpoint_view
from custom_components.matic_robot.photo_route_view import (
    MaticPhotoRoutesView,
    MaticPhotoRouteView,
)
from custom_components.matic_robot.viewpoint_view import (
    MaticViewpointsView,
    MaticViewpointView,
)
from tests.test_photo_route_view import BODY as ROUTE_BODY
from tests.test_photo_route_view import ROUTE
from tests.test_viewpoint_view import BODY as VIEWPOINT_BODY
from tests.test_viewpoint_view import FLOOR, KEY, STOVE, _Request


@pytest.mark.parametrize(
    "operation",
    [
        "viewpoint_post",
        "viewpoint_put",
        "viewpoint_delete",
        "route_post",
        "route_put",
        "route_delete",
    ],
)
async def test_photo_write_failure_returns_private_503(operation):
    failure = HomeAssistantError("private storage detail")
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            viewpoints=SimpleNamespace(
                all=(STOVE,), async_delete=AsyncMock(side_effect=failure)
            ),
            photo_routes=SimpleNamespace(
                get=lambda _: ROUTE, async_delete=AsyncMock(side_effect=failure)
            ),
        )
    )
    request = _Request(
        entry, VIEWPOINT_BODY if operation.startswith("viewpoint") else ROUTE_BODY
    )
    with (
        patch.object(viewpoint_view, "loaded_entry", return_value=entry),
        patch.object(photo_route_view, "loaded_entry", return_value=entry),
        patch.object(viewpoint_view, "current_floor_plan", return_value=FLOOR),
        patch.object(viewpoint_view, "map_session_key", return_value=KEY),
        patch.object(
            viewpoint_view, "async_save_viewpoint", AsyncMock(side_effect=failure)
        ),
        patch.object(
            photo_route_view, "async_save_route", AsyncMock(side_effect=failure)
        ),
    ):
        if operation == "viewpoint_post":
            response = await MaticViewpointsView().post(request, "e")
        elif operation == "viewpoint_put":
            response = await MaticViewpointView().put(request, "e", STOVE.viewpoint_id)
        elif operation == "viewpoint_delete":
            response = await MaticViewpointView().delete(
                request, "e", STOVE.viewpoint_id
            )
        elif operation == "route_post":
            response = await MaticPhotoRoutesView().post(request, "e")
        elif operation == "route_put":
            response = await MaticPhotoRouteView().put(request, "e", ROUTE.route_id)
        else:
            response = await MaticPhotoRouteView().delete(request, "e", ROUTE.route_id)
    assert response.status == 503
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert json.loads(response.body) == {"error": "storage_failed"}


@pytest.mark.parametrize("kind", ["viewpoint", "route"])
async def test_delete_preserves_validation_errors(kind):
    failure = ServiceValidationError("invalid", translation_key="invalid_request")
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            viewpoints=SimpleNamespace(
                all=(STOVE,), async_delete=AsyncMock(side_effect=failure)
            ),
            photo_routes=SimpleNamespace(
                get=lambda _: ROUTE, async_delete=AsyncMock(side_effect=failure)
            ),
        )
    )
    request = _Request(entry)
    with (
        patch.object(viewpoint_view, "loaded_entry", return_value=entry),
        patch.object(photo_route_view, "loaded_entry", return_value=entry),
        pytest.raises(ServiceValidationError) as err,
    ):
        if kind == "viewpoint":
            await MaticViewpointView().delete(request, "e", STOVE.viewpoint_id)
        else:
            await MaticPhotoRouteView().delete(request, "e", ROUTE.route_id)
    assert err.value is failure
