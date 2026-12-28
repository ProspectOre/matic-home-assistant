"""Photo settings use the current robot and reject stale privacy changes."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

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
    runtime.photo_tours.progress = None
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
        patch.object(module, "validate_ai_task_entity"),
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
        "clear": None,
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
    revision = json.loads((await view.get(request, "e")).body)["revision"]
    for body in (
        None,
        [],
        {},
        {
            "revision": revision,
            "allowed": True,
            "blocked": ["missing"],
            "seconds": 60,
            "clear": None,
        },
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


async def test_saved_photo_question(controls):
    view, request, entry, loaded, _ = controls
    runtime = entry.runtime_data
    request["hass_user"].id = "owner"
    runtime.photos.async_image = AsyncMock(return_value=b"selected")
    body = {
        "photo_id": "p1",
        "question": " Is it open? ",
        "ai_task_entity_id": "ai_task.local",
        "consent": True,
    }
    with (
        patch.object(module, "photo_attachment_source") as source,
        patch.object(module, "validate_ai_task_entity") as validate,
        patch.object(
            module,
            "async_answer_about_photo",
            return_value={"summary": "Closed", "extra": "private"},
        ) as answer,
    ):
        source.return_value.capture_entry_generation.return_value = 7
        for malformed in (
            {"consent": 1},
            {"consent": False},
            {"url": "other"},
            {"question": " "},
            {"question": "x" * 501},
            {"ai_task_entity_id": "camera.other"},
        ):
            request.body = body | malformed
            assert (await view.post(request, "e")).status == 400
        request.body = body
        request["hass_user"].is_admin = False
        with pytest.raises(Unauthorized):
            await view.post(request, "e")
        request["hass_user"].is_admin = True
        runtime.photos.async_image.assert_not_called()
        loaded.side_effect = [runtime, None]
        assert (await view.post(request, "e")).status == 404
        loaded.side_effect = None
        answer.assert_not_called()
        response = await view.post(request, "e")
        assert json.loads(response.body) == {"summary": "Closed"}
        assert "no-store" in response.headers["Cache-Control"]
        validate.assert_called_once_with(request.app[KEY_HASS], "ai_task.local")
        assert answer.await_args.args[1:6] == (
            entry,
            "p1",
            b"selected",
            "Is it open?",
            "ai_task.local",
        )
        assert answer.await_args.args[6].user_id == "owner"
        assert answer.await_args.kwargs["attachment_generation"] == 7
        answer.side_effect = module.HomeAssistantError("secret provider error")
        assert (await view.post(request, "e")).status == 503


async def test_disable_tours_without_a_map_preserves_existing_exclusions(controls):
    view, request, entry, _, _ = controls
    entry.options = {
        module.CONF_PHOTO_ALLOW_UNATTENDED: True,
        module.CONF_PHOTO_NO_PHOTO_ROOMS: ["k"],
    }
    entry.runtime_data.session.floor.value = None
    current = json.loads((await view.get(request, "e")).body)
    change = {
        "revision": current["revision"],
        "seconds": current["seconds"],
        "allowed": False,
        "blocked": ["k"],
        "clear": None,
    }
    for invalid in (
        {"blocked": []},
        {"allowed": True},
        {"seconds": 0},
        {"revision": "old"},
    ):
        request.body = change | invalid
        assert (await view.put(request, "e")).status == 409
    request.body = change
    saved = json.loads((await view.put(request, "e")).body)
    assert saved["allowed"] is False
    assert saved["blocked"] == ["k"]


async def test_clearing_is_unset_until_chosen_and_can_be_turned_off_without_a_map(
    controls,
):
    view, request, entry, _, _ = controls
    current = json.loads((await view.get(request, "e")).body)
    assert current["clear"] is None
    keep = {key: current[key] for key in ("allowed", "blocked", "seconds")}

    async def save(revision, clear):
        request.body = {**keep, "revision": revision, "clear": clear}
        response = await view.put(request, "e")
        return response.status, json.loads(response.body or "{}")

    # Saving other settings leaves the question open.
    status, current = await save(current["revision"], None)
    assert status == 200 and module.CONF_PHOTO_CLEAR_ROBOT not in entry.options
    assert (await save(current["revision"], "yes"))[0] == 400
    status, current = await save(current["revision"], True)
    assert status == 200 and entry.options[module.CONF_PHOTO_CLEAR_ROBOT] is True

    entry.runtime_data.session.floor.value = None
    current = json.loads((await view.get(request, "e")).body)
    assert (await save(current["revision"], True))[0] == 409
    status, current = await save(current["revision"], False)
    assert status == 200 and entry.options[module.CONF_PHOTO_CLEAR_ROBOT] is False
    assert (await save(current["revision"], True))[0] == 409
