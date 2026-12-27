"""Background writes report failures without leaking storage details."""

import asyncio

import pytest
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.file import WriteError

from custom_components.matic_robot.raising_store import RaisingStore
from tests.ha_versions import replace_writer


@pytest.mark.parametrize("final", [False, True])
async def test_background_write_failure_is_handled(hass, monkeypatch, caplog, final):
    store = RaisingStore(hass, 1, "private-test-key", atomic_writes=True)

    def fail(*_args):
        raise WriteError("private-path")

    replace_writer(monkeypatch, store, fail)
    store.async_delay_save(lambda: {"value": 1}, 60 if final else 0)
    if final:
        hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    else:
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert "Could not save Matic state in background" in caplog.text
    assert "private-path" not in caplog.text
    assert "Error doing job" not in caplog.text


async def test_immediate_write_still_raises(hass, monkeypatch):
    store = RaisingStore(hass, 1, "private-test-key")

    def fail(*_args):
        raise WriteError("private-path")

    replace_writer(monkeypatch, store, fail)
    with pytest.raises(HomeAssistantError, match="Matic state could not be saved"):
        await store.async_save({"value": 1})


@pytest.mark.parametrize("final", [False, True])
async def test_background_write_still_succeeds(hass, final):
    store = RaisingStore(hass, 1, "test-key")
    store.async_delay_save(lambda: {"value": 1}, 60 if final else 0)
    if final:
        hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    else:
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert await store.async_load() == {"value": 1}
