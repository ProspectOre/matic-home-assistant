"""Map history commits return a private error if storage fails."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import slam_history_view as views
from custom_components.matic_robot.http import PRIVATE_NO_STORE_HEADERS
from tests.test_slam_scene import _entry, _hass, _json_request, _runtime


@pytest.mark.parametrize("operation", ["capture", "rename", "import"])
async def test_history_write_error_is_private(monkeypatch, operation):
    runtime = _runtime()
    runtime.slam_map.map_complete = True
    runtime.slam_map.floor_plan_is_current = MagicMock(return_value=True)
    write = AsyncMock(side_effect=HomeAssistantError("private storage detail"))
    changes = {"expected_generation": 0, "request_id": "change-1"}
    if operation == "capture":
        view = views.MaticSlamHistoryCurrentView()
        monkeypatch.setattr(views, "async_capture_current_slam_history", write)
        data = {}
    elif operation == "rename":
        view = views.MaticSlamHistoryManageView()
        runtime.slam_history.async_mutate = write
        data = {
            **changes,
            "action": "rename",
            "name": "Kitchen",
            "record_ids": ["a" * 32],
        }
    else:
        view = views.MaticSlamHistoryImportView()
        runtime.slam_history.async_import = write
        data = {
            **changes,
            "archive": {"format": "matic-map-archive", "version": 1, "records": []},
        }
    response = await view.post(
        _json_request(_hass(_entry(runtime)), "POST", data, view.url), "entry"
    )
    write.assert_awaited_once()
    assert response.status == 503
    assert "private storage detail" not in response.text
    for key, value in PRIVATE_NO_STORE_HEADERS.items():
        assert response.headers[key] == value
