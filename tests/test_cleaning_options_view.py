"""Robot settings reads and saves the app-started cleans option."""

import json
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import cleaning_options_view as module


class Request(dict):
    content_type = "application/json"
    content_length = 30
    body: object = None

    async def json(self):
        if self.body is None:
            raise ValueError
        return self.body


@pytest.fixture
def options():
    entry = SimpleNamespace(options={"other": 1})
    hass = Mock()
    hass.config_entries.async_get_entry.return_value = entry
    hass.config_entries.async_update_entry.side_effect = lambda entry, options: setattr(
        entry, "options", options
    )
    request = Request(hass_user=SimpleNamespace(is_admin=True))
    request.app = {KEY_HASS: hass}
    with patch.object(module, "runtime_for_entry", return_value=Mock()) as runtime:
        yield module.MaticCleaningOptionsView(), request, entry, runtime


async def test_reads_the_default_and_saves_a_change(options):
    view, request, entry, _runtime = options
    assert json.loads((await view.get(request, "e")).body) == {"count_app_cleans": True}
    request.body = {"count_app_cleans": False}
    saved = await view.put(request, "e")
    assert json.loads(saved.body) == {"count_app_cleans": False}
    assert saved.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert entry.options == {"other": 1, "include_native_cleanings": False}
    assert json.loads((await view.get(request, "e")).body) == {
        "count_app_cleans": False
    }


@pytest.mark.parametrize(
    "body",
    [None, [], {}, {"count_app_cleans": "no"}, {"count_app_cleans": True, "x": 1}],
)
async def test_refuses_a_malformed_change(options, body):
    view, request, entry, _runtime = options
    request.body = body
    assert (await view.put(request, "e")).status == 400
    assert entry.options == {"other": 1}


async def test_refuses_oversized_or_other_content(options):
    view, request, entry, _runtime = options
    request.body = {"count_app_cleans": False}
    request.content_length = 1025
    assert (await view.put(request, "e")).status == 400
    request.content_length = 30
    request.content_type = "text/plain"
    assert (await view.put(request, "e")).status == 400
    assert entry.options == {"other": 1}


async def test_needs_a_loaded_robot_and_an_administrator(options):
    view, request, entry, runtime = options
    request.body = {"count_app_cleans": False}
    runtime.return_value = None
    assert (await view.get(request, "e")).status == 404
    assert (await view.put(request, "e")).status == 404
    request["hass_user"].is_admin = False
    with pytest.raises(Unauthorized):
        await view.get(request, "e")
    with pytest.raises(Unauthorized):
        await view.put(request, "e")
    assert entry.options == {"other": 1}
