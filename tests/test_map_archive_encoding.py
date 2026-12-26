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
