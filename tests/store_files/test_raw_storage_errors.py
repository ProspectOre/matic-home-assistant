"""Storage failures before the file writer must reach callers safely."""

from unittest.mock import Mock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from tests.ha_versions import redirect_store
from tests.test_photo_library import _id, _library, _snap


@pytest.mark.asyncio
async def test_blocked_photo_index_rolls_back_and_retries(tmp_path):
    hass = HomeAssistant(str(tmp_path))
    library = _library(hass, _snap(1))
    await library.async_read()
    blocked = tmp_path / "private-blocked"
    blocked.write_text("not a directory")
    original = library._store.path
    redirect_store(library._store, blocked / "index")
    library._schedule_retry = Mock()
    try:
        with pytest.raises(
            HomeAssistantError, match="Matic state could not be saved"
        ) as exc:
            await library.async_set_starred(_id(1), True)
        assert "private-blocked" not in str(exc.value)
        assert not library.photo(_id(1)).starred
        library._schedule_retry.assert_called_once()
    finally:
        redirect_store(library._store, original)
        await library.async_shutdown()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "callback", ["_async_callback_delayed_write", "_async_callback_final_write"]
)
async def test_background_blocked_storage_redacts(tmp_path, caplog, callback):
    from custom_components.matic_robot.raising_store import RaisingStore

    hass = HomeAssistant(str(tmp_path))
    store = RaisingStore(hass, 1, "test.private")
    blocked = tmp_path / "private-blocked"
    blocked.write_text("not a directory")
    redirect_store(store, blocked / "index")
    store._data = {"version": 1, "key": "test.private", "data": {}}
    if callback == "_async_callback_final_write":
        await store._async_callback_final_write(None)
    else:
        await store._async_callback_delayed_write()
    assert "Could not save Matic state in background" in caplog.text
    assert "private-blocked" not in caplog.text
