"""Regression checks for photo and history storage failures."""

from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.file import WriteError

from custom_components.matic_robot.photo_routes import PhotoRoutes, RouteStop
from custom_components.matic_robot.slam_history import SlamHistoryStore
from custom_components.matic_robot.viewpoints import Viewpoints
from tests.test_viewpoints import FLOOR


@pytest.mark.parametrize("bad", [None, 7, {}])
async def test_route_store_ignores_non_list(hass, monkeypatch, bad) -> None:
    store = PhotoRoutes(hass, "bad-routes")
    monkeypatch.setattr(
        store._store, "async_load", AsyncMock(return_value={"routes": bad})
    )
    await store.async_load()
    assert store.all == ()


def _fail_write(_mode, _data):
    raise WriteError("synthetic disk failure")


async def test_route_save_failure_does_not_publish_memory(hass, monkeypatch) -> None:
    store = PhotoRoutes(hass, "failed-routes")
    monkeypatch.setattr(store._store, "_write_prepared_data", _fail_write)
    with pytest.raises(HomeAssistantError):
        await store.async_save("Trip", 7, (RouteStop("Study", "study"),))
    assert store.all == ()


async def test_viewpoint_save_failure_does_not_publish_memory(
    hass, monkeypatch
) -> None:
    store = Viewpoints(hass, "failed-viewpoints")
    monkeypatch.setattr(store._store, "_write_prepared_data", _fail_write)
    with pytest.raises(HomeAssistantError):
        await store.async_save("Desk", FLOOR, (), set(), x=3, y=1, heading=0)
    assert store.all == ()


async def test_history_persist_reports_disk_failure(hass, monkeypatch) -> None:
    store = SlamHistoryStore(hass, "failed-history")
    await store.async_load()
    monkeypatch.setattr(store._store, "_write_prepared_data", _fail_write)
    with pytest.raises(HomeAssistantError):
        await store._persist_locked()


@pytest.mark.parametrize("kind", ["routes", "viewpoints"])
async def test_concurrent_saves_keep_both_records(hass, monkeypatch, kind) -> None:
    import asyncio

    entered = asyncio.Event()
    release = asyncio.Event()
    store = (
        PhotoRoutes(hass, "concurrent")
        if kind == "routes"
        else Viewpoints(hass, "concurrent")
    )
    save = store._store.async_save
    calls = 0

    async def hold(data):
        nonlocal calls
        calls += 1
        if calls == 1:
            entered.set()
            await release.wait()
        await save(data)

    monkeypatch.setattr(store._store, "async_save", hold)

    async def create(name):
        if kind == "routes":
            return await store.async_save(name, 7, (RouteStop("Study", "study"),))
        return await store.async_save(name, FLOOR, (), set(), x=3, y=1, heading=0)

    first = asyncio.create_task(create("First"))
    await entered.wait()
    second = asyncio.create_task(create("Second"))
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(first, second)
    assert {record.name for record in store.all} == {"First", "Second"}


async def test_viewpoint_delete_publishes_only_after_save(hass, monkeypatch) -> None:
    store = Viewpoints(hass, "delete-viewpoints")
    point = await store.async_save("Desk", FLOOR, (), set(), x=3, y=1, heading=0)
    monkeypatch.setattr(store._store, "_write_prepared_data", _fail_write)
    with pytest.raises(HomeAssistantError):
        await store.async_delete(point.viewpoint_id)
    assert store.all == (point,)
