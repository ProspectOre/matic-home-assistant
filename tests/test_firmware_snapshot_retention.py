"""Firmware snapshot history retention and issue reporting."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from custom_components.matic_robot.firmware import (
    ANALYSIS_VERSION,
    MAX_HISTORY,
    FirmwareTracker,
)
from tests.firmware_test_fixtures import _snapshot


async def test_tracker_persists_snapshots_caps_history_and_summarizes(
    hass, monkeypatch
) -> None:
    clock = [datetime(2026, 7, 20, tzinfo=UTC)]
    monkeypatch.setattr(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        lambda: clock[0],
    )
    stored = {"robots": {"entry": {"history": [_snapshot()] * MAX_HISTORY}}}
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored),
        async_save=AsyncMock(),
    )
    await tracker.async_load()

    with patch(
        "custom_components.matic_robot.firmware.ir.async_delete_issue"
    ) as delete_issue:
        comparison = await tracker.async_record_snapshot("entry", _snapshot("v169.0"))

    assert comparison["baseline"] is True
    assert len(tracker._data["robots"]["entry"]["history"]) == MAX_HISTORY
    summary = tracker.summary("entry")
    assert {
        key: value
        for key, value in summary.items()
        if key not in ("firmware_report", "firmware_report_revision")
    } == {
        "observed_version": None,
        "observed_protocol": None,
        "compatibility_status": "compatible",
        "analysis_version": ANALYSIS_VERSION,
        "last_snapshot_at": "2026-07-20T00:00:00+00:00",
        "snapshot_count": MAX_HISTORY,
        "endpoint_count": 1,
        "populated_endpoints": 1,
        "empty_endpoints": 0,
        "failed_endpoints": 0,
        "structural_endpoints": 1,
        "wire_shape_count": 1,
        "changed_endpoints": 0,
        "content_changed_endpoints": 0,
        "wire_shape_changed_endpoints": 0,
        "new_wire_shape_count": 0,
        "wire_shape_candidate_endpoints": [],
    }
    assert tracker.summary("missing")["snapshot_count"] == 0
    assert summary["firmware_report"]["scan_status"] == "complete"
    assert summary["firmware_report_revision"] == tracker.report("entry")["revision"]
    assert tracker.needs_snapshot("entry", "v169.0", 25) is False
    # An unreadable protocol version is missing information, not a new
    # release: re-snapshotting on it turned a connection blip into a
    # firmware-change event.
    assert tracker.needs_snapshot("entry", "v169.0", None) is False
    assert tracker.needs_snapshot("entry", "v170", 25) is True
    legacy_snapshot = _snapshot("v169.0")
    legacy_snapshot.pop("analysis_version")
    tracker._data["robots"]["legacy"] = {"snapshot": legacy_snapshot}
    assert tracker.needs_snapshot("legacy", "v169.0", 25) is True
    assert FirmwareTracker.issue_id("entry") == "firmware_changed_923fe53966c6"
    delete_issue.assert_called_once()

    analysis_events = []
    hass.bus.async_listen("matic_robot_firmware_analyzed", analysis_events.append)
    with patch(
        "custom_components.matic_robot.firmware.ir.async_create_issue"
    ) as create_issue:
        await tracker.async_record_snapshot("entry", _snapshot("v170", status="error"))
    await hass.async_block_till_done()
    create_issue.assert_not_called()
    assert tracker.summary("entry")["compatibility_status"] == "pending"
    failed_again = _snapshot("v170", status="error")
    failed_again["captured_at"] = "2026-07-20T00:15:00+00:00"
    clock[0] = datetime(2026, 7, 20, 0, 15, tzinfo=UTC)
    with patch(
        "custom_components.matic_robot.firmware.ir.async_create_issue"
    ) as create_issue:
        await tracker.async_record_snapshot("entry", failed_again)
    await hass.async_block_till_done()
    assert create_issue.call_args.kwargs["translation_key"] == "firmware_regression"
    assert create_issue.call_args.kwargs["translation_placeholders"] == {
        "name": "Matic (Unofficial)",
        "device_url": "/config/integrations/integration/matic_robot",
        "previous": "v169.0",
        "current": "v170",
        "count": "1",
        "reachable": "0",
        "total": "1",
    }
    assert create_issue.call_args.kwargs["learn_more_url"].endswith(
        "docs/firmware-intelligence.md"
    )
    assert "entry" not in create_issue.call_args.args[2]
    assert analysis_events[-1].data == {
        "entry_id": "entry",
        "firmware_version": "v170",
        "protocol_version": 25,
        "compatibility_status": "regression",
        "analysis_version": ANALYSIS_VERSION,
        "structural_endpoints": 1,
        "wire_shape_count": 1,
        "availability_changed_endpoints": 1,
        "content_changed_endpoints": 1,
        "wire_shape_changed_endpoints": [],
        "new_wire_shape_count": 0,
        "new_wire_shapes": {},
    }

    with patch(
        "custom_components.matic_robot.firmware.ir.async_delete_issue"
    ) as resolved:
        recovered = _snapshot("v170")
        recovered["captured_at"] = "2026-07-20T00:30:00+00:00"
        clock[0] = datetime(2026, 7, 20, 0, 30, tzinfo=UTC)
        await tracker.async_record_snapshot("entry", recovered)
    resolved.assert_called_once()
    assert tracker.summary("entry")["compatibility_status"] == "compatible"
