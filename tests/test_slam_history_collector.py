"""The history collector captures stable, complete, floor-matched revisions."""

from __future__ import annotations

import asyncio
import weakref
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot import slam_history_collector as history_collector
from custom_components.matic_robot.client.models import FloorPlan
from custom_components.matic_robot.client.slam_tiles import decode_slam_tile
from custom_components.matic_robot.slam_decoded_map import DecodedMap
from custom_components.matic_robot.slam_history import SlamHistoryStore
from custom_components.matic_robot.slam_history_collector import (
    async_capture_current_slam_history,
    async_collect_slam_history,
)
from custom_components.matic_robot.slam_history_format import map_session_key_for_frame
from tests.test_slam_history import _floor_plan, _identity, _scene
from tests.test_slam_map import synthetic_slam_entry


async def test_explicit_capture_persists_stable_scene_and_deduplicates(hass) -> None:
    identity = _identity()
    floor = _floor_plan()
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=identity,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SlamHistoryStore(hass, "explicit-current-capture")
    await history.async_load()
    history._capture_paused = True
    scene = _scene()
    with patch.object(
        history_collector, "_async_history_scene", AsyncMock(return_value=scene)
    ):
        first = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: floor
        )
        second = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: floor
        )
    assert first is not None and first[1] is True
    assert second is not None and second[1] is False
    assert first[0].record_id == second[0].record_id
    assert first[0].map_session_key == map_session_key_for_frame(
        floor.mission_id, floor.partition_id_wire
    )
    assert len(history.catalog()) == 1


async def test_explicit_capture_reuses_only_the_matching_frame(hass) -> None:
    identity = _identity()
    first_floor = _floor_plan()
    second_floor = replace(first_floor, partition_id_wire=b"new-partition")
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=identity,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SlamHistoryStore(hass, "frame-qualified-capture")
    await history.async_load()
    with patch.object(
        history_collector, "_async_history_scene", AsyncMock(return_value=_scene())
    ):
        first = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: first_floor
        )
        second = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: second_floor
        )
        repeated = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: second_floor
        )
    assert first is not None and first[1]
    assert second is not None and second[1]
    assert repeated == (second[0], False)
    assert first[0].snapshot_id == second[0].snapshot_id
    assert first[0].record_id != second[0].record_id
    assert second[0].map_session_key == map_session_key_for_frame(
        second_floor.mission_id, second_floor.partition_id_wire
    )
    await history.async_shutdown()


async def test_overlapping_captures_only_return_durable_records(hass) -> None:
    identity = _identity()
    floor = _floor_plan()
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=identity,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SlamHistoryStore(hass, "overlapping-captures")
    await history.async_load()
    saving, finish_save, second_lookup = (
        asyncio.Event(),
        asyncio.Event(),
        asyncio.Event(),
    )
    first_write = True

    async def save(_):
        nonlocal first_write
        if first_write:
            first_write = False
            saving.set()
            await finish_save.wait()
            raise OSError("disk write failed")

    async def capture():
        return await async_capture_current_slam_history(
            hass, slam_map, history, lambda: floor
        )

    original_lookup = history.async_retained_snapshot

    async def lookup(*args):
        if saving.is_set():
            second_lookup.set()
        return await original_lookup(*args)

    with (
        patch.object(
            history_collector, "_async_history_scene", AsyncMock(return_value=_scene())
        ),
        patch.object(history._store, "async_save", save),
        patch.object(history, "async_retained_snapshot", lookup),
    ):
        first = asyncio.create_task(capture())
        await saving.wait()
        second = asyncio.create_task(capture())
        try:
            await asyncio.wait_for(second_lookup.wait(), timeout=5)
            assert not second.done()
        finally:
            finish_save.set()
        with pytest.raises(OSError, match="disk write failed"):
            await first
        result = await second
        assert result is not None and result[1]
        assert history.catalog() == (result[0],)
    await history.async_shutdown()


@pytest.mark.parametrize("change", ["pixels", "topology", "partition"])
async def test_explicit_capture_during_map_updates(hass, change) -> None:
    identity = _identity()
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=identity,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SlamHistoryStore(hass, "churning-current-capture")
    await history.async_load()

    floor = _floor_plan()

    async def encode_then_change(*_args):
        nonlocal floor
        slam_map.revision += 1
        if change == "topology":
            slam_map.topology_changed_at += 1
        if change == "partition":
            floor = replace(floor, partition_id_wire=b"other-partition")
        return _scene()

    with patch.object(
        history_collector,
        "_async_history_scene",
        AsyncMock(side_effect=encode_then_change),
    ):
        result = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: floor
        )
    if change == "pixels":
        assert result is not None and result[0].revision == 4
    else:
        assert result is None
        assert history.catalog() == ()
    await history.async_shutdown()


@pytest.mark.parametrize("reason", ["incomplete", "missing-identity", "decode-error"])
async def test_capture_refuses_missing_or_unreadable_current_map(hass, reason) -> None:
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        mission_identity=None if reason == "missing-identity" else _identity(),
        map_complete=reason != "incomplete",
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SlamHistoryStore(hass, "unavailable-current-capture")
    await history.async_load()
    with patch.object(
        history_collector, "_async_history_scene", AsyncMock(side_effect=DecodeError)
    ) as encode:
        captured = await async_capture_current_slam_history(
            hass, slam_map, history, _floor_plan
        )
    assert captured is None
    assert history.catalog() == ()
    assert encode.await_count == int(reason == "decode-error")
    await history.async_shutdown()


async def test_capture_refuses_missing_floor_plan(hass) -> None:
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        mission_identity=_identity(),
        map_complete=True,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SimpleNamespace(async_add=AsyncMock())
    with patch.object(history_collector, "_async_history_scene", AsyncMock()) as encode:
        result = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: None
        )
    assert result is None
    encode.assert_not_awaited()
    history.async_add.assert_not_awaited()


async def test_capture_refuses_floor_plan_without_wire_partition(hass) -> None:
    floor = replace(_floor_plan(), partition_id_wire=None)
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        mission_identity=_identity(),
        map_complete=True,
        floor_plan_is_current=MagicMock(return_value=True),
    )
    history = SimpleNamespace(async_add=AsyncMock())
    with patch.object(history_collector, "_async_history_scene", AsyncMock()) as encode:
        result = await async_capture_current_slam_history(
            hass, slam_map, history, lambda: floor
        )
    assert result is None
    encode.assert_not_awaited()
    history.async_add.assert_not_awaited()


def _decoded(*entries) -> AsyncMock:
    tiles = tuple(map(decode_slam_tile, entries))
    return AsyncMock(return_value=DecodedMap(1, None, tiles, ()))


async def test_history_collector_captures_stable_complete_revision(hass) -> None:
    listeners = []
    remove_listener = MagicMock()
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_decoded_map=_decoded(synthetic_slam_entry()),
        async_add_listener=MagicMock(
            side_effect=lambda listener: listeners.append(listener) or remove_listener
        ),
    )
    history_added = asyncio.Event()
    history = SimpleNamespace(
        async_add=AsyncMock(side_effect=lambda *_args, **_kwargs: history_added.set())
    )
    task = asyncio.create_task(
        async_collect_slam_history(hass, slam_map, history, _floor_plan)
    )
    try:
        with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
            await asyncio.wait_for(history_added.wait(), timeout=1)
        history.async_add.assert_awaited_once()
        assert history.async_add.await_args.kwargs["map_session_key"] == (
            map_session_key_for_frame(
                _floor_plan().mission_id, _floor_plan().partition_id_wire
            )
        )
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    remove_listener.assert_called_once()


async def test_history_collector_waits_for_matching_floor_identity(hass) -> None:
    remove_map_listener = MagicMock()
    remove_floor_listener = MagicMock()
    floor_listener = None

    def subscribe_floor(callback):
        nonlocal floor_listener
        floor_listener = callback
        return remove_floor_listener

    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_decoded_map=_decoded(synthetic_slam_entry()),
        async_add_listener=MagicMock(return_value=remove_map_listener),
    )
    current_floor = replace(_floor_plan(), mission_id=2)
    history_added = asyncio.Event()
    history = SimpleNamespace(
        async_add=AsyncMock(side_effect=lambda *_args, **_kwargs: history_added.set())
    )
    task = asyncio.create_task(
        async_collect_slam_history(
            hass,
            slam_map,
            history,
            lambda: current_floor,
            subscribe_floor,
        )
    )
    try:
        with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
            for _index in range(5):
                await asyncio.sleep(0)
            history.async_add.assert_not_awaited()
            entry_reads = slam_map.async_decoded_map.await_count
            assert floor_listener is not None
            original_floor_plan_eq = FloorPlan.__eq__
            comparisons = 0

            def count_floor_plan_comparisons(self, other):
                nonlocal comparisons
                comparisons += 1
                return original_floor_plan_eq(self, other)

            current_floor = replace(current_floor)
            with patch.object(FloorPlan, "__eq__", count_floor_plan_comparisons):
                floor_listener()
                assert comparisons == 1
                floor_listener()
                assert comparisons == 1
            for _index in range(5):
                await asyncio.sleep(0)
            assert slam_map.async_decoded_map.await_count == entry_reads
            current_floor = _floor_plan()
            floor_listener()
            await asyncio.wait_for(history_added.wait(), timeout=1)
        history.async_add.assert_awaited_once()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    remove_map_listener.assert_called_once()
    remove_floor_listener.assert_called_once()


async def test_history_collector_retries_churn_and_skips_incomplete(hass) -> None:
    listener = None

    def subscribe(callback):
        nonlocal listener
        listener = callback
        return MagicMock()

    slam_map = SimpleNamespace(
        revision=1,
        topology_changed_at=1.0,
        map_complete=False,
        mission_identity=_identity(),
        async_decoded_map=_decoded(synthetic_slam_entry()),
        async_add_listener=MagicMock(side_effect=subscribe),
    )
    history = SimpleNamespace(async_add=AsyncMock())
    task = asyncio.create_task(
        async_collect_slam_history(hass, slam_map, history, _floor_plan)
    )
    with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
        await asyncio.sleep(0)
        assert listener is not None
        slam_map.map_complete = True
        slam_map.revision = 2
        listener()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        slam_map.revision = 3
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    captured = [call.args[1] for call in history.async_add.await_args_list]
    assert captured == sorted(set(captured))
    assert set(captured) <= {2, 3}


@pytest.mark.parametrize(
    ("entries", "complete"),
    [((synthetic_slam_entry(),), False), ((), True)],
)
async def test_history_collector_skips_incomplete_or_undecodable_scene(
    entries, complete
) -> None:
    remove_listener = MagicMock()
    slam_map = SimpleNamespace(
        revision=1,
        topology_changed_at=1.0,
        map_complete=complete,
        mission_identity=_identity(),
        async_decoded_map=_decoded(*entries),
        async_add_listener=MagicMock(return_value=remove_listener),
    )
    history = SimpleNamespace(async_add=AsyncMock())
    fake_hass = SimpleNamespace(
        async_add_executor_job=AsyncMock(side_effect=lambda target: target())
    )
    task = asyncio.create_task(
        async_collect_slam_history(fake_hass, slam_map, history, _floor_plan)
    )
    try:
        with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
            for _index in range(5):
                await asyncio.sleep(0)
        history.async_add.assert_not_awaited()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    remove_listener.assert_called_once()


async def test_history_collector_discards_scene_after_topology_change() -> None:
    remove_listener = MagicMock()
    slam_map = SimpleNamespace(
        revision=1,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_decoded_map=_decoded(synthetic_slam_entry()),
        async_add_listener=MagicMock(return_value=remove_listener),
    )

    async def encode_then_advance(target):
        scene = target()
        slam_map.topology_changed_at += 1
        slam_map.revision = 2
        return scene

    fake_hass = SimpleNamespace(async_add_executor_job=encode_then_advance)
    history = SimpleNamespace(async_add=AsyncMock())
    task = asyncio.create_task(
        async_collect_slam_history(fake_hass, slam_map, history, _floor_plan)
    )
    try:
        with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
            for _index in range(10):
                if slam_map.revision == 2:
                    break
                await asyncio.sleep(0)
        history.async_add.assert_not_awaited()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    remove_listener.assert_called_once()


async def test_history_collector_releases_the_decoded_map_while_waiting(hass) -> None:
    decoded = DecodedMap(1, None, (decode_slam_tile(synthetic_slam_entry()),), ())
    released = weakref.ref(decoded)
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_decoded_map=AsyncMock(return_value=decoded),
        async_add_listener=MagicMock(return_value=MagicMock()),
    )
    del decoded
    history_added = asyncio.Event()
    history = SimpleNamespace(
        async_add=AsyncMock(side_effect=lambda *_args, **_kwargs: history_added.set())
    )
    task = asyncio.create_task(
        async_collect_slam_history(hass, slam_map, history, _floor_plan)
    )
    try:
        with patch.object(history_collector, "MAP_SETTLE_SECONDS", 0):
            await asyncio.wait_for(history_added.wait(), timeout=1)
        slam_map.async_decoded_map.return_value = None
        await asyncio.sleep(0)
        assert released() is None
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_continuous_pixels_get_one_checkpoint_per_interval(hass, monkeypatch):
    floor = _floor_plan()
    history = SlamHistoryStore(hass, "pixel-updates")
    await history.async_load()
    listeners = []
    slam_map = SimpleNamespace(
        revision=1,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_decoded_map=_decoded(synthetic_slam_entry()),
        async_add_listener=lambda listener: (
            listeners.append(listener) or listeners.clear
        ),
    )
    real_sleep = asyncio.sleep
    waits = 0
    throttled = asyncio.Event()

    async def settle(_seconds):
        nonlocal waits
        waits += 1
        slam_map.revision += 1
        listeners[0]()
        if waits == 4:
            throttled.set()
        await real_sleep(0)
        asyncio.get_running_loop().call_soon(listeners[0])

    # Substitute the collector's clock without changing Home Assistant's event loop.
    monkeypatch.setattr(
        history_collector, "asyncio", SimpleNamespace(Event=asyncio.Event, sleep=settle)
    )
    task = asyncio.create_task(
        async_collect_slam_history(hass, slam_map, history, lambda: floor)
    )
    try:
        await asyncio.wait_for(throttled.wait(), timeout=5)
        (snapshot,) = history.catalog()
        assert snapshot.revision == 2
        assert snapshot.map_session_key == map_session_key_for_frame(
            floor.mission_id, floor.partition_id_wire
        )
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await history.async_shutdown()
