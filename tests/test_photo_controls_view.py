"""Photo settings use the current robot and reject stale privacy changes."""

import json
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import photo_controls_view as module
from custom_components.matic_robot.photo_controls_view import MaticPhotoControlsView


class Request(dict):
    content_type = "application/json"
    content_length = 100
    body = None

    async def json(self):
        if self.body is None:
            raise ValueError
        return self.body


@pytest.fixture
def controls():
    room = SimpleNamespace(name="Kitchen", id="k")
    runtime = Mock()
    runtime.session.floor.value = SimpleNamespace(rooms=[room], mission_id=1)
    runtime.session.info.serial_number = "robot"
    runtime.photo_tours.running = False
    entry = SimpleNamespace(entry_id="e", runtime_data=runtime, options={"other": 1})
    hass = Mock()
    hass.config_entries.async_get_entry.return_value = entry
    hass.config_entries.async_update_entry.side_effect = lambda entry, options: setattr(
        entry, "options", options
    )
    hass.states.async_all.return_value = [
        SimpleNamespace(state="idle", name="Local", entity_id="ai_task.local")
    ]
    request = Request(hass_user=SimpleNamespace(is_admin=True))
    request.app = {KEY_HASS: hass}
    with (
        patch.object(module, "runtime_for_entry", return_value=runtime) as loaded,
        patch.object(module.er, "async_get") as registry,
        patch.object(module, "entry_vacuum_entity_id", return_value="vacuum.matic"),
    ):
        registry.return_value.async_get_entity_id.return_value = "button.snap"
        registry.return_value.async_get.return_value.config_entry_id = "e"
        yield MaticPhotoControlsView(), request, entry, loaded, registry.return_value


async def test_privacy(controls):
    view, request, entry, _, registry = controls
    initial = json.loads((await view.get(request, "e")).body)
    assert initial["button"] == "button.snap"
    assert initial["tasks"] == {"ai_task.local": "Local"}
    assert not initial["allowed"] and initial["seconds"] == 900
    request.body = {
        "revision": initial["revision"],
        "allowed": True,
        "blocked": ["k"],
        "seconds": 60,
    }
    saved = json.loads((await view.put(request, "e")).body)
    assert saved["blocked"] == ["k"] and saved["allowed"] and saved["seconds"] == 60
    assert entry.options["other"] == 1
    assert (await view.put(request, "e")).status == 409
    registry.async_get.return_value.config_entry_id = "other"
    assert json.loads((await view.get(request, "e")).body)["button"] is None
    registry.async_get_entity_id.return_value = None
    entry.runtime_data.session.floor.value = None
    assert not json.loads((await view.get(request, "e")).body)["rooms"]
    request.body["blocked"] = []
    assert (await view.put(request, "e")).status == 409


async def test_invalid_or_unavailable(controls):
    view, request, _, loaded, _registry = controls
    for body in (
        None,
        [],
        {},
        {"revision": "a", "allowed": True, "blocked": ["missing"], "seconds": 60},
    ):
        request.body = body
        assert (await view.put(request, "e")).status == 400
    request.content_length = 100000
    assert (await view.put(request, "e")).status == 400
    request.content_length = 100
    loaded.return_value = None
    assert (await view.get(request, "e")).status == 404
    assert (await view.put(request, "e")).status == 404
    request["hass_user"].is_admin = False
    for method in (view.get, view.put):
        with pytest.raises(Unauthorized):
            await method(request, "e")
