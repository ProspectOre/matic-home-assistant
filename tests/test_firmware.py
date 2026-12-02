"""Firmware behavior tests split by responsibility."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from custom_components.matic_robot.firmware import (
    FirmwareTracker,
)
from tests.firmware_test_fixtures import _snapshot


@pytest.mark.parametrize("operation", ["version", "snapshot", "remove"])
@pytest.mark.parametrize("failure", [OSError, asyncio.CancelledError])
async def test_firmware_changes_publish_only_after_persistence(
    hass, operation: str, failure: type[BaseException]
) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(async_save=AsyncMock())
    await tracker.async_observe_version("entry", "v168.11", 25)
    await tracker.async_record_snapshot("entry", _snapshot())
    if operation == "snapshot":
        # Production observes the current identity before scheduling its scan.
        await tracker.async_observe_version("entry", "v169.0", 25)
    before = deepcopy(tracker._data)
    summary = tracker.summary("entry")
    listener = MagicMock()
    tracker.async_add_listener("entry", listener)
    events = []
    for event_type in ("matic_robot_firmware_changed", "matic_robot_firmware_analyzed"):
        hass.bus.async_listen(event_type, events.append)

    started = asyncio.Event()
    finish = asyncio.Event()

    async def fail_save(candidate):
        assert candidate != before
        started.set()
        await finish.wait()
        raise failure()

    tracker._store.async_save.side_effect = fail_save

    async def mutate():
        if operation == "version":
            return await tracker.async_observe_version("entry", "v169.0", 26)
        if operation == "snapshot":
            return await tracker.async_record_snapshot(
                "entry", _snapshot("v169.0", status="error")
            )
        return await tracker.async_remove_robot("entry")

    with (
        patch("custom_components.matic_robot.firmware.ir.async_create_issue") as create,
        patch("custom_components.matic_robot.firmware.ir.async_delete_issue") as delete,
    ):
        pending = asyncio.create_task(mutate())
        await asyncio.wait_for(started.wait(), timeout=5)
        assert tracker.summary("entry") == summary
        assert tracker._data == before
        listener.assert_not_called()
        create.assert_not_called()
        delete.assert_not_called()
        finish.set()
        with pytest.raises(failure):
            await pending
        assert tracker._data == before
        assert events == []

        tracker._store.async_save.side_effect = None
        result = await mutate()
        await hass.async_block_till_done()
        assert tracker._data != before
        if operation == "version":
            assert result is True
            assert [event.event_type for event in events] == [
                "matic_robot_firmware_changed"
            ]
            listener.assert_called_once()
        elif operation == "snapshot":
            assert result["firmware_changed"] is True
            assert tracker.summary("entry")["snapshot_count"] == 2
            assert [event.event_type for event in events] == [
                "matic_robot_firmware_analyzed"
            ]
            assert tracker.report("entry")["attention_required"] is False
            assert tracker.summary("entry")["compatibility_status"] == "pending"
            create.assert_not_called()
            listener.assert_called_once()
            confirmation = _snapshot("v169.0", status="error")
            confirmation["captured_at"] = "2026-07-20T00:15:00+00:00"
            await tracker.async_record_snapshot("entry", confirmation)
            assert tracker.report("entry")["attention_required"] is True
            assert tracker.summary("entry")["compatibility_status"] == "regression"
            create.assert_called_once()
            assert listener.call_count == 2
        else:
            assert "entry" not in tracker._data["robots"]
            delete.assert_called_once()


async def test_tracker_loads_observes_and_signals_version_changes(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()

    listener = MagicMock()
    remove_listener = tracker.async_add_listener("entry", listener)
    assert await tracker.async_observe_version("entry", None, None) is False
    assert await tracker.async_observe_version("entry", "v168.11", 25) is False
    assert await tracker.async_observe_version("entry", "v168.11", 25) is False
    listener.assert_called_once()
    remove_listener()

    events = []
    hass.bus.async_listen("matic_robot_firmware_changed", events.append)
    assert (
        await tracker.async_observe_version("entry", "v169.0", 26, device_id="device")
        is True
    )
    await hass.async_block_till_done()

    assert events[0].data == {
        "entry_id": "entry",
        "device_id": "device",
        "previous_version": "v168.11",
        "firmware_version": "v169.0",
        "previous_protocol": 25,
        "protocol_version": 26,
    }


async def test_invalid_occurrence_generation_fails_closed_and_recovers(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(
            return_value={
                "robots": {
                    "entry": {
                        "observed_version": "v168.11",
                        "observed_protocol": 25,
                        "occurrence_generation": True,
                    }
                }
            }
        ),
        async_save=AsyncMock(),
    )
    await tracker.async_load()

    assert tracker.occurrence_generation("entry") == 0
    invalid_capture = await tracker.async_record_snapshot(
        "entry", _snapshot("v168.11"), occurrence_generation=True
    )
    assert invalid_capture["discarded"] is True
    assert invalid_capture["reason"] == "snapshot_generation_invalid"

    assert await tracker.async_observe_version("entry", "v168.12", 25) is True
    assert tracker.occurrence_generation("entry") == 1


async def test_firmware_writers_serialize_commits_without_lost_updates(hass) -> None:
    tracker = FirmwareTracker(hass)
    started = asyncio.Event()
    finish = asyncio.Event()
    saved = []

    async def save(candidate):
        saved.append(deepcopy(candidate))
        if len(saved) == 1:
            started.set()
            await finish.wait()

    tracker._store = SimpleNamespace(async_save=AsyncMock(side_effect=save))
    first = asyncio.create_task(tracker.async_observe_version("first", "v169", 25))
    await started.wait()
    second = asyncio.create_task(tracker.async_observe_version("second", "v170", 26))
    await asyncio.sleep(0)
    assert tracker._store.async_save.await_count == 1
    assert tracker.summary("first")["observed_version"] is None
    assert tracker.summary("second")["observed_version"] is None
    finish.set()
    await asyncio.gather(first, second)
    assert len(saved) == 2
    assert saved[-1] == tracker._data
    assert tracker.summary("first")["observed_version"] == "v169"
    assert tracker.summary("second")["observed_version"] == "v170"
