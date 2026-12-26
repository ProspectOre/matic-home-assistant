"""Map archive encoding must stay off the event loop."""

import json
import threading
from types import SimpleNamespace

from custom_components.matic_robot import slam_history_archive
from custom_components.matic_robot.slam_history import SlamHistoryStore
from tests.test_slam_history_edges import _add


async def test_archive_size_encoding_runs_in_executor(hass, monkeypatch) -> None:
    store = SlamHistoryStore(hass, "archive-thread")
    await store.async_load()
    record_id = await _add(store)
    loop_thread = threading.get_ident()
    threads = []

    def dumps(*args, **kwargs):
        threads.append(threading.get_ident())
        return json.dumps(*args, **kwargs)

    monkeypatch.setattr(slam_history_archive, "json", SimpleNamespace(dumps=dumps))
    archive = await store.async_export(
        [record_id], expected_generation=store.generation
    )
    assert archive["records"][0]["source_id"] == record_id
    assert threads and all(thread != loop_thread for thread in threads)
    await store.async_shutdown()


async def test_large_archive_negotiates_compression_off_loop(monkeypatch) -> None:
    import asyncio
    from unittest.mock import AsyncMock

    from aiohttp.test_utils import make_mocked_request

    from custom_components.matic_robot.slam_history_view import (
        MaticSlamHistoryExportView,
    )
    from tests.test_slam_scene import _entry, _hass, _json_request, _runtime

    view = MaticSlamHistoryExportView()
    runtime = _runtime()
    selection = {"record_ids": ["a" * 32], "expected_generation": 1}
    loop = asyncio.get_running_loop()
    submit = loop.run_in_executor
    compressed = []

    def record(executor, func, *args):
        if args and args[0] is encoded:
            compressed.append(len(encoded))
        return submit(executor, func, *args)

    monkeypatch.setattr(loop, "run_in_executor", record)
    for size, accepts, expected in [
        (32, "gzip", None),
        (65536, "identity", None),
        (65536, "gzip", "gzip"),
    ]:
        encoded = json.dumps({"records": ["x" * size]}).encode()
        runtime.slam_history.async_export = AsyncMock(return_value=encoded)
        request = _json_request(_hass(_entry(runtime)), "POST", selection, view.url)
        response = await view.post(request, "entry")
        assert response.body == encoded
        assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
        await response.prepare(
            make_mocked_request("POST", "/", headers={"Accept-Encoding": accepts})
        )
        assert response.headers.get("Content-Encoding") == expected
    assert compressed == [len(encoded)]
