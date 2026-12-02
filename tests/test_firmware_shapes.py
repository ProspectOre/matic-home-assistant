"""Firmware behavior tests split by responsibility."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.firmware import (
    ANALYSIS_VERSION,
    WIRE_SHAPE_NESTED_PATHS,
    FirmwareTracker,
    _compare_snapshots,
    fingerprint_entry,
    snapshot_timestamp,
)
from tests.firmware_test_fixtures import _snapshot
from tests.wire_builders import _bfield, _fixed64, _vfield


async def test_wire_shape_candidates_stay_silent_and_compatible(hass) -> None:
    previous = _snapshot("v168.11", wire_shapes=["1:2"])
    stored = {
        "robots": {
            "entry": {
                "observed_version": "v168.11",
                "observed_protocol": 25,
                "compatibility_status": "compatible",
                "snapshot": previous,
                "history": [previous],
            }
        }
    }
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
    )
    await tracker.async_load()
    assert await tracker.async_observe_version("entry", "v169.0", 25) is True
    events = []
    hass.bus.async_listen("matic_robot_firmware_analyzed", events.append)
    current = _snapshot("v169.0", wire_shapes=["1:2", "18:2", "18:2/17:2"])

    with (
        patch(
            "custom_components.matic_robot.firmware.ir.async_create_issue"
        ) as create_issue,
        patch(
            "custom_components.matic_robot.firmware.ir.async_delete_issue"
        ) as delete_issue,
    ):
        comparison = await tracker.async_record_snapshot("entry", current)
    await hass.async_block_till_done()

    create_issue.assert_not_called()
    delete_issue.assert_called_once()
    assert comparison["wire_shape_changed_endpoints"] == ["current_version"]
    summary = tracker.summary("entry")
    assert summary["compatibility_status"] == "compatible"
    assert summary["wire_shape_changed_endpoints"] == 1
    assert summary["new_wire_shape_count"] == 2
    assert summary["wire_shape_candidate_endpoints"] == ["current_version"]
    assert events[0].data == {
        "entry_id": "entry",
        "firmware_version": "v169.0",
        "protocol_version": 25,
        "compatibility_status": "compatible",
        "analysis_version": ANALYSIS_VERSION,
        "structural_endpoints": 1,
        "wire_shape_count": 3,
        "availability_changed_endpoints": 0,
        "content_changed_endpoints": 1,
        "wire_shape_changed_endpoints": ["current_version"],
        "new_wire_shape_count": 2,
        "new_wire_shapes": {"current_version": ["18:2", "18:2/17:2"]},
    }


def test_activity_dependent_population_is_not_availability_drift() -> None:
    populated = _snapshot()
    empty = _snapshot("v169", status="empty")
    comparison = _compare_snapshots(populated, empty)
    assert comparison["firmware_changed"] is True
    assert comparison["changed_endpoints"] == []
    assert comparison["content_changed_endpoints"] == ["current_version"]


async def test_protocol_metadata_arriving_after_firmware_triggers_resnapshot(
    hass, monkeypatch
) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        lambda: datetime(2026, 7, 20, tzinfo=UTC),
    )
    old_release = _snapshot("v168.11")
    staged_release = _snapshot("v169.9")
    staged_release["protocol_version"] = None
    stored = {
        "robots": {
            "entry": {
                "observed_version": "v169.9",
                "observed_protocol": None,
                "compatibility_status": "compatible",
                "snapshot": staged_release,
                "history": [old_release, staged_release],
            }
        }
    }
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
    )
    await tracker.async_load()

    assert await tracker.async_observe_version("entry", "v169.9", 25) is False
    assert tracker.summary("entry")["compatibility_status"] == "pending"
    assert tracker.needs_snapshot("entry", "v169.9", 25) is True

    final_release = _snapshot("v169.9")
    await tracker.async_record_snapshot("entry", final_release)

    summary = tracker.summary("entry")
    assert summary["observed_protocol"] == 25
    assert summary["compatibility_status"] == "compatible"
    assert tracker.needs_snapshot("entry", "v169.9", 25) is False


async def test_transient_protocol_omission_preserves_last_observation(hass) -> None:
    stored = {
        "robots": {
            "entry": {
                "observed_version": "v169.9",
                "observed_protocol": 25,
                "compatibility_status": "compatible",
            }
        }
    }
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
    )
    await tracker.async_load()

    assert await tracker.async_observe_version("entry", "v169.9", None) is False
    assert tracker.summary("entry")["observed_protocol"] == 25
    tracker._store.async_save.assert_not_awaited()


def test_snapshot_comparison_separates_availability_from_content() -> None:
    previous = _snapshot(value_hash="old")
    content = _compare_snapshots(previous, _snapshot(value_hash="new"))
    assert content["changed_endpoints"] == []
    assert content["content_changed_endpoints"] == ["current_version"]

    compatibility = _compare_snapshots(previous, _snapshot("v169", status="error"))
    assert compatibility == {
        "baseline": False,
        "firmware_changed": True,
        "protocol_changed": False,
        "changed_endpoints": ["current_version"],
        "content_changed_endpoints": ["current_version"],
        "wire_shape_changed_endpoints": [],
        "new_wire_shapes": {},
    }

    added = _snapshot()
    added["endpoints"] = [
        *added["endpoints"],
        {"name": "zones", "kind": "collection", "status": "empty", "entries": []},
    ]
    assert _compare_snapshots(previous, added)["changed_endpoints"] == ["zones"]

    structural = _snapshot("v169", wire_shapes=["1:2", "18:2", "18:2/17:2"])
    structural_comparison = _compare_snapshots(previous, structural)
    assert structural_comparison["wire_shape_changed_endpoints"] == ["current_version"]
    assert structural_comparison["new_wire_shapes"] == {
        "current_version": ["18:2", "18:2/17:2"]
    }

    removed_shape = _compare_snapshots(structural, previous)
    assert removed_shape["wire_shape_changed_endpoints"] == []
    assert removed_shape["new_wire_shapes"] == {}

    legacy = _snapshot()
    legacy_entry = legacy["endpoints"][0]
    assert isinstance(legacy_entry, dict)
    legacy_entry["entries"][0].pop("wire_shape")
    assert _compare_snapshots(legacy, structural)["new_wire_shapes"] == {}

    malformed = _snapshot("v169")
    malformed_entry = malformed["endpoints"][0]
    assert isinstance(malformed_entry, dict)
    malformed_entry["entries"] = [
        {"wire_shape": None},
        {"wire_shape": [1]},
    ]
    assert _compare_snapshots(previous, malformed)["new_wire_shapes"] == {}


def test_analyzer_upgrade_does_not_create_wire_shape_candidates() -> None:
    previous = _snapshot("v168.11", wire_shapes=["1:2"])
    previous["analysis_version"] = ANALYSIS_VERSION - 1
    current = _snapshot("v169.0", wire_shapes=["1:2", "18:2", "18:2/17:2"])

    comparison = _compare_snapshots(previous, current)

    assert comparison["firmware_changed"] is True
    assert comparison["wire_shape_changed_endpoints"] == []
    assert comparison["new_wire_shapes"] == {}


def test_pose_shape_variation_is_not_a_firmware_capability_candidate() -> None:
    previous = _snapshot("v168.11", wire_shapes=["2:2"])
    current = _snapshot("v169.0", wire_shapes=["2:2", "2:2/1:2"])
    for snapshot in (previous, current):
        endpoint = snapshot["endpoints"][0]
        assert isinstance(endpoint, dict)
        endpoint["name"] = "latest_pose"

    comparison = _compare_snapshots(previous, current)

    assert comparison["firmware_changed"] is True
    assert comparison["changed_endpoints"] == []
    assert comparison["content_changed_endpoints"] == ["latest_pose"]
    assert comparison["wire_shape_changed_endpoints"] == []
    assert comparison["new_wire_shapes"] == {}


def test_schedule_fingerprint_recurses_only_through_known_containers() -> None:
    days = _vfield(1, 1) + _vfield(4, 1)
    schedule_time = _vfield(1, 525) + _bfield(4, _bfield(2, b"PrivateZoneZeta"))
    weekly = _bfield(1, days) + _bfield(3, schedule_time)
    room_id = _bfield(2, _fixed64(1, 1) + _fixed64(2, 2))
    target = _bfield(3, _bfield(3, room_id))
    block = _bfield(7, target)
    payload = (
        _bfield(1, weekly)
        + _bfield(2, b"HiddenScheduleZeta")
        + _bfield(7, _bfield(1, block))
    )

    fingerprint = fingerprint_entry(
        HermesCollectionEntry(b"private-key", payload),
        endpoint_name="schedule_events",
    )

    paths = fingerprint["wire_shape"]
    assert isinstance(paths, list)
    assert "1:2/1:2/4:0" in paths
    assert "1:2/3:2/1:0" in paths
    assert "7:2/1:2/7:2/3:2/3:2" in paths
    rendered = repr(fingerprint)
    assert "HiddenScheduleZeta" not in rendered
    assert "PrivateZoneZeta" not in rendered
    assert "private-key" not in rendered
    assert repr(payload) not in rendered
    assert all(len(path.split("/")) <= 5 for path in paths)
    assert all(len(path) <= 4 for path in WIRE_SHAPE_NESTED_PATHS["schedule_events"])


def test_schedule_shapes_do_not_create_firmware_capability_candidates() -> None:
    previous = _snapshot("v168.11", wire_shapes=["1:2"])
    current = _snapshot("v169.0", wire_shapes=["1:2", "1:2/1:2"])
    for snapshot in (previous, current):
        endpoint = snapshot["endpoints"][0]
        assert isinstance(endpoint, dict)
        endpoint["name"] = "schedule_events"

    comparison = _compare_snapshots(previous, current)

    assert comparison["firmware_changed"] is True
    assert comparison["content_changed_endpoints"] == ["schedule_events"]
    assert comparison["wire_shape_changed_endpoints"] == []
    assert comparison["new_wire_shapes"] == {}


def test_schedule_fingerprint_keeps_root_when_nested_field_budget_is_exceeded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from custom_components.matic_robot.client import wire

    monkeypatch.setattr(wire, "MAX_WIRE_SHAPE_FIELDS", 5)
    payload = _bfield(1, _bfield(1, _vfield(1, 1) * 8))

    fingerprint = fingerprint_entry(
        HermesCollectionEntry(b"", payload), endpoint_name="schedule_events"
    )

    assert fingerprint["wire_shape"] == ["1:2"]
    assert fingerprint["wire_shape_root_only"] is True


def test_large_schedule_fingerprint_keeps_root_markers_without_contents() -> None:
    from custom_components.matic_robot.client import wire

    block = b"".join(_vfield(number, 1) for number in range(1, 7))
    block += _bfield(7, _bfield(3, _bfield(3, b"private-room-id")))
    payload = (
        _bfield(2, b"private-schedule-name")
        + _bfield(7, _bfield(1, block) * 32)
        + _bfield(9, b"")
    )
    fingerprint = fingerprint_entry(
        HermesCollectionEntry(b"", payload), endpoint_name="schedule_events"
    )
    assert fingerprint["wire_shape"] == ["2:2", "7:2", "9:2"]
    assert fingerprint["wire_shape_root_only"] is True
    assert "private" not in repr(fingerprint)

    oversized = fingerprint_entry(
        HermesCollectionEntry(b"", b"x" * (wire.MAX_WIRE_SHAPE_BYTES + 1)),
        endpoint_name="schedule_events",
    )
    assert oversized["wire_shape"] is None
    assert "wire_shape_root_only" not in oversized


def test_snapshot_timestamp_uses_home_assistant_utc_clock() -> None:
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=SimpleNamespace(isoformat=MagicMock(return_value="timestamp")),
    ):
        assert snapshot_timestamp() == "timestamp"


def test_fingerprint_entry_keeps_only_hashes_sizes_and_wire_shape() -> None:
    payload = b"\x92\x01\x05\x8a\x01\x02\x12\x00"
    fingerprint = fingerprint_entry(
        HermesCollectionEntry(b"private-key", payload), endpoint_name="kabuki_state"
    )

    assert fingerprint["wire_shape"] == [
        "18:2",
        "18:2/17:2",
        "18:2/17:2/2:2",
    ]


def test_pose_fingerprint_recurses_only_through_verified_envelopes() -> None:
    translation = b"\x00\x00\x80?" * 3
    payload = b"\x12\x10\x0a\x0e\x0a\x0c" + translation + b"\x1a\x02\x08\x01"

    fingerprint = fingerprint_entry(
        HermesCollectionEntry(b"", payload), endpoint_name="latest_pose"
    )

    assert fingerprint["wire_shape"] == [
        "2:2",
        "2:2/1:2",
        "2:2/1:2/1:2",
        "3:2",
        "3:2/1:0",
    ]
    rendered = repr(fingerprint)
    assert "private-key" not in rendered
    assert repr(payload) not in rendered
