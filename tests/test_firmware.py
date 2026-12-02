"""Firmware observation, comparison, and retention tests."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from custom_components.matic_robot import firmware_reports as reports
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.firmware import (
    ANALYSIS_VERSION,
    MAX_HISTORY,
    WIRE_SHAPE_NESTED_PATHS,
    FirmwareTracker,
    _compare_snapshots,
    fingerprint_entry,
    snapshot_timestamp,
)
from tests.wire_builders import _bfield, _fixed64, _vfield


def _snapshot(
    version: str = "v168.11",
    *,
    status: str = "populated",
    value_hash: str = "one",
    wire_shapes: list[str] | None = None,
) -> dict[str, object]:
    return {
        "analysis_version": ANALYSIS_VERSION,
        "captured_at": "2026-07-20T00:00:00+00:00",
        "firmware_version": version,
        "protocol_version": 25,
        "endpoint_count": 1,
        "populated_endpoints": int(status == "populated"),
        "empty_endpoints": int(status == "empty"),
        "failed_endpoints": int(status == "error"),
        "structural_endpoints": 1,
        "wire_shape_count": len(wire_shapes) if wire_shapes is not None else 1,
        "endpoints": [
            {
                "name": "current_version",
                "kind": "property",
                "status": status,
                "entries": [
                    {
                        "value_sha256": value_hash,
                        "wire_shape": wire_shapes
                        if wire_shapes is not None
                        else ["1:2"],
                    }
                ],
            }
        ],
    }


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


async def test_diagnostic_report_excludes_untrusted_research(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._data = {
        "robots": {
            "entry": {
                "firmware_report": {
                    "revision": 2,
                    "evidence_revision": 1,
                    "scan_count": 3,
                    "failed_endpoints": 0,
                    "scan_status": "complete",
                    "attention_required": False,
                    "findings": {},
                    "delivered_revision": 2,
                    "acknowledged_revision": 2,
                    "investigation": {
                        "status": "complete",
                        "summary": "password=synthetic-secret",
                        "sources": ["https://example.com/?token=synthetic-secret"],
                    },
                    "investigation_history": [{"summary": "synthetic-secret"}],
                }
            }
        }
    }
    summary = tracker.summary("entry")
    assert summary["firmware_report"] == {
        "revision": 2,
        "delivered_revision": 2,
        "acknowledged_revision": 2,
        "evidence_revision": 1,
        "scan_count": 3,
        "failed_endpoints": 0,
        "scan_status": "complete",
        "attention_required": False,
        "notification_pending": False,
        "firmware_version": None,
        "findings": [],
        "investigation": {"status": "complete"},
    }
    assert "synthetic-secret" not in repr(summary)
    assert "synthetic-secret" in repr(tracker.report("entry"))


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
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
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


async def test_first_failed_scan_is_pending_and_distinct_repeat_requires_attention(
    hass,
) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()

    first = _snapshot("v169.0", status="error")
    await tracker.async_record_snapshot("entry", first)
    report = tracker.report("entry")
    assert report["scan_status"] == "incomplete"
    assert report["attention_required"] is False
    assert report["findings"][0]["status"] == "first_observed"
    assert report["findings"][0]["observation_count"] == 1
    assert tracker.summary("entry")["compatibility_status"] == "pending"

    # Replaying the same captured sample does not count as independent proof.
    await tracker.async_record_snapshot("entry", first)
    assert tracker.report("entry")["findings"][0]["observation_count"] == 1
    assert tracker.report("entry")["attention_required"] is False

    repeated = _snapshot("v169.0", status="error")
    repeated["captured_at"] = "2026-07-20T00:15:00+00:00"
    await tracker.async_record_snapshot("entry", repeated)
    report = tracker.report("entry")
    assert report["attention_required"] is True
    assert report["findings"][0]["status"] == "observed_again"
    assert report["findings"][0]["observation_count"] == 2
    assert tracker.summary("entry")["compatibility_status"] == "regression"


async def test_report_replay_and_notification_actions_are_revision_bound(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    bad = _snapshot(status="error")
    await tracker.async_record_snapshot("entry", bad)
    bad2 = _snapshot(status="error")
    bad2["captured_at"] = "2026-07-20T00:15:00+00:00"
    await tracker.async_record_snapshot("entry", bad2)
    current = tracker.report("entry")
    events = []
    hass.bus.async_listen("matic_robot_firmware_report_updated", events.append)
    tracker.replay_reports()
    await hass.async_block_till_done()
    assert events[-1].data == {
        "entry_id": "entry",
        "report_id": current["id"],
        "revision": current["revision"],
    }

    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=datetime(2026, 7, 20, 1, tzinfo=UTC),
    ):
        await tracker.async_notification_action(
            "entry", current["id"], current["revision"], "delivered"
        )
        await tracker.async_notification_action(
            "entry", current["id"], current["revision"], "acknowledge"
        )
    assert tracker.report("entry")["delivered_revision"] == current["revision"]
    assert tracker.report("entry")["acknowledged_revision"] == current["revision"]
    assert tracker.report("entry")["notification_pending"] is False
    with pytest.raises(ValueError, match="superseded"):
        await tracker.async_notification_action(
            "entry", current["id"], current["revision"] + 1, "acknowledge"
        )
    with pytest.raises(ValueError, match="Unknown"):
        await tracker.async_notification_action(
            "entry", current["id"], current["revision"], "other"
        )


async def test_scan_save_failure_is_atomic_and_report_receipt_persists(hass) -> None:
    stored = {"robots": {"entry": {"history": [], "snapshot": None}}}
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored),
        async_save=AsyncMock(side_effect=OSError("disk")),
    )
    await tracker.async_load()
    before = tracker.summary("entry")
    with pytest.raises(OSError, match="disk"):
        await tracker.async_record_snapshot("entry", _snapshot())
    assert tracker.summary("entry") == before

    tracker._store.async_save.side_effect = None
    await tracker.async_record_snapshot("entry", _snapshot())
    await tracker.async_configure_investigator("entry", "researcher")
    report = tracker.report("entry")
    receipt = await tracker.async_claim_investigation(
        "entry",
        report["id"],
        report["evidence_revision"],
        report["routing_revision"],
        "researcher",
    )
    assert tracker.report("entry")["investigation"]["status"] == "claimed"
    assert "lease_hash" not in tracker.report("entry")["investigation"]
    await tracker.async_complete_investigation(
        "entry",
        report["id"],
        report["evidence_revision"],
        report["routing_revision"],
        "researcher",
        receipt["token"],
        "known_behavior",
        "Synthetic review",
        ["https://example.org/source"],
    )
    public = tracker.report("entry")
    assert public["investigation"]["status"] == "complete"
    assert public["investigation"]["summary"] == "Synthetic review"
    assert tracker.report_history("entry") == []


async def test_older_captured_sweep_cannot_roll_back_report(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    newer = _snapshot(status="error")
    newer["captured_at"] = "2026-07-20T00:15:00+00:00"
    await tracker.async_record_snapshot("entry", newer)
    before = tracker.report("entry")
    older = _snapshot(status="populated")
    older["captured_at"] = "2026-07-20T00:00:00+00:00"
    result = await tracker.async_record_snapshot("entry", older)
    assert result.get("discarded") is True
    assert tracker.report("entry") == before


async def test_future_capture_is_discarded_and_clock_rollback_rebases_confirmations(
    hass,
) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    forward_now = datetime(2026, 7, 20, 12, tzinfo=UTC)
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=forward_now,
    ):
        baseline = _snapshot("v168.11")
        baseline["captured_at"] = "2026-07-20T11:30:00+00:00"
        await tracker.async_record_snapshot("entry", baseline)
        first_failure = _snapshot("v168.11", status="error")
        first_failure["captured_at"] = "2026-07-20T11:45:00+00:00"
        await tracker.async_record_snapshot("entry", first_failure)
        repeated_failure = _snapshot("v168.11", status="error")
        repeated_failure["captured_at"] = "2026-07-20T12:00:00+00:00"
        await tracker.async_record_snapshot("entry", repeated_failure)

    before = tracker.report("entry")
    assert before["attention_required"] is True
    assert before["findings"][0]["status"] == "observed_again"
    assert before["findings"][0]["observation_count"] == 2
    prior_history_count = tracker.summary("entry")["snapshot_count"]

    corrected_now = datetime(2026, 7, 20, 11, tzinfo=UTC)
    robot = tracker._data["robots"]["entry"]
    assert reports.scan_due(robot, corrected_now) is True
    attempted_future = _snapshot("v168.11", status="error")
    attempted_future["captured_at"] = "2026-07-20T11:01:00+00:00"
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=corrected_now,
    ):
        discarded = await tracker.async_record_snapshot("entry", attempted_future)
        current = _snapshot("v168.11", status="error")
        current["captured_at"] = corrected_now.isoformat()
        accepted = await tracker.async_record_snapshot("entry", current)

    assert discarded["discarded"] is True
    assert accepted.get("discarded") is not True
    robot = tracker._data["robots"]["entry"]
    report = tracker.report("entry")
    assert report["attention_required"] is True
    assert report["findings"][0]["status"] == "observed_again"
    assert report["findings"][0]["observation_count"] == 2
    assert report["findings"][0]["last_confirmation_at"] == corrected_now.isoformat()
    assert report["last_confirmation_at"] == corrected_now.isoformat()
    assert report["scan_count"] == 0
    assert report["failure_scan_count"] == 0
    assert tracker.summary("entry")["snapshot_count"] == prior_history_count + 1
    assert (
        tracker._data["robots"]["entry"]["next_firmware_scan_at"]
        == (corrected_now + timedelta(minutes=15)).isoformat()
    )
    robot["snapshot"]["captured_at"] = corrected_now.isoformat()
    assert not reports.scan_due(robot, corrected_now + timedelta(minutes=5))
    assert reports.scan_due(robot, corrected_now + timedelta(minutes=15))

    confirmation = _snapshot("v168.11", status="error")
    confirmation["captured_at"] = (corrected_now + timedelta(minutes=15)).isoformat()
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=corrected_now + timedelta(minutes=15),
    ):
        await tracker.async_record_snapshot("entry", confirmation)
    assert tracker.report("entry")["findings"][0]["observation_count"] == 3


@pytest.mark.parametrize("change", ["firmware", "protocol"])
async def test_release_change_recovers_from_future_snapshot(hass, change: str) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    forward_now = datetime(2026, 7, 20, 12, tzinfo=UTC)
    future = _snapshot("v168.11")
    future["captured_at"] = forward_now.isoformat()
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=forward_now,
    ):
        await tracker.async_record_snapshot("entry", future)
    previous_id = tracker.report("entry")["id"]

    corrected_now = datetime(2026, 7, 20, 11, tzinfo=UTC)
    current = _snapshot("v169.0" if change == "firmware" else "v168.11")
    if change == "protocol":
        current["protocol_version"] = 26
    current["captured_at"] = corrected_now.isoformat()
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=corrected_now,
    ):
        result = await tracker.async_record_snapshot("entry", current)

    assert result.get("discarded") is not True
    report = tracker.report("entry")
    assert report["id"] != previous_id
    assert report["scan_count"] == 1
    assert report["last_confirmation_at"] == corrected_now.isoformat()
    assert tracker._data["robots"]["entry"]["snapshot"]["captured_at"] == (
        corrected_now.isoformat()
    )


async def test_report_mutation_failure_and_recheck_floor(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(async_save=AsyncMock())
    with pytest.raises(ValueError, match="not available"):
        await tracker.async_configure_investigator("missing", "researcher")
    now = datetime(2026, 7, 20, 1, tzinfo=UTC)
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow", return_value=now
    ):
        await tracker.async_record_snapshot("entry", _snapshot())
        report = tracker.report("entry")
        await tracker.async_notification_action(
            "entry", report["id"], report["revision"], "recheck"
        )
    assert tracker.report("entry")["next_check_at"] == "2026-07-20T01:15:00+00:00"
    tracker._store.async_save.side_effect = OSError("disk full")
    before = tracker.report("entry")
    with pytest.raises(OSError, match="disk full"):
        await tracker.async_configure_investigator("entry", "researcher")
    assert tracker.report("entry") == before


async def test_removed_robots_forget_history_and_withdraw_repairs(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value={"robots": {"entry": {}}}),
        async_save=AsyncMock(),
    )
    await tracker.async_load()

    with patch(
        "custom_components.matic_robot.firmware.ir.async_delete_issue"
    ) as delete_issue:
        await tracker.async_remove_robot("missing")
        delete_issue.assert_not_called()
        await tracker.async_remove_robot("entry")

    delete_issue.assert_called_once()
    assert tracker._data["robots"] == {}
    tracker._store.async_save.assert_awaited_once()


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


def test_unreadable_version_is_not_reported_as_a_release_change() -> None:
    """A version that could not be read is not an OTA."""
    known = _snapshot("v172.12")
    unreadable = _snapshot("v172.12")
    unreadable["protocol_version"] = None

    lost = _compare_snapshots(known, unreadable)
    assert lost["protocol_changed"] is False
    assert lost["firmware_changed"] is False

    regained = _compare_snapshots(unreadable, known)
    assert regained["protocol_changed"] is False
    assert regained["firmware_changed"] is False

    missing_firmware = _snapshot("v172.12")
    missing_firmware["firmware_version"] = None
    assert _compare_snapshots(known, missing_firmware)["firmware_changed"] is False

    upgraded = _snapshot("v173.0")
    assert _compare_snapshots(known, upgraded)["firmware_changed"] is True
    protocol_bump = _snapshot("v172.12")
    protocol_bump["protocol_version"] = 26
    assert _compare_snapshots(known, protocol_bump)["protocol_changed"] is True


async def test_missing_firmware_version_preserves_release_and_report(hass) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    await tracker.async_record_snapshot("entry", _snapshot("v169.9"))
    baseline = _snapshot("v169.9", status="error")
    baseline["captured_at"] = "2026-07-20T00:15:00+00:00"
    with patch(
        "custom_components.matic_robot.firmware.dt_util.utcnow",
        return_value=datetime(2026, 7, 20, 0, 15, tzinfo=UTC),
    ):
        await tracker.async_record_snapshot("entry", baseline)

    before = deepcopy(tracker._data)
    saves_before = tracker._store.async_save.await_count
    missing = _snapshot("v169.9", status="empty")
    missing["firmware_version"] = None
    missing["protocol_version"] = None
    missing["captured_at"] = "2026-07-20T00:30:00+00:00"
    result = await tracker.async_record_snapshot("entry", missing)

    assert result["discarded"] is True
    assert result["reason"] == "firmware_version_unavailable"
    assert tracker._data == before
    assert tracker._store.async_save.await_count == saves_before


async def test_snapshot_pending_survives_failed_release_and_rollback(
    hass, monkeypatch
) -> None:
    class MemoryStore:
        data = None
        fail_next_save = False

        async def async_load(self):
            return deepcopy(self.data)

        async def async_save(self, data):
            if self.fail_next_save:
                self.fail_next_save = False
                raise OSError("synthetic store failure")
            self.data = deepcopy(data)

    clock = [datetime(2026, 7, 20, tzinfo=UTC)]
    monkeypatch.setattr(
        "custom_components.matic_robot.firmware.dt_util.utcnow", lambda: clock[0]
    )
    tracker = FirmwareTracker(hass)
    store = MemoryStore()
    tracker._store = store
    await tracker.async_load()

    assert await tracker.async_observe_version("entry", "v168.11", 25) is False
    await tracker.async_record_snapshot("entry", _snapshot("v168.11"))
    first_occurrence_generation = tracker.occurrence_generation("entry")
    assert "snapshot_pending" not in tracker._data["robots"]["entry"]
    assert "occurrence_pending" not in tracker._data["robots"]["entry"]
    assert tracker.needs_snapshot("entry", "v168.11", 25) is False
    original_report = tracker.report("entry")
    original_report_id = original_report["id"]
    original_revision = original_report["revision"]

    assert await tracker.async_observe_version("entry", "v169.0", 26) is True
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    assert tracker.needs_snapshot("entry", "v169.0", 26) is True
    stale_candidate = _snapshot("v168.11")
    stale = await tracker.async_record_snapshot("entry", stale_candidate)
    assert stale["discarded"] is True
    assert stale["reason"] == "snapshot_superseded"
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    # The B capture failed or was cancelled. When firmware returns to A, the
    # old A snapshot cannot satisfy this newly observed occurrence.
    assert await tracker.async_observe_version("entry", "v168.11", 25) is True
    assert tracker.needs_snapshot("entry", "v168.11", 25) is True

    stale_aba = _snapshot("v168.11")
    stale_aba_result = await tracker.async_record_snapshot(
        "entry",
        stale_aba,
        occurrence_generation=first_occurrence_generation,
    )
    assert stale_aba_result["discarded"] is True
    assert stale_aba_result["reason"] == "snapshot_occurrence_superseded"
    assert tracker.occurrence_generation("entry") == first_occurrence_generation + 2
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    assert tracker.report("entry")["id"] == original_report_id

    mismatched = _snapshot("v168.11")
    mismatched["protocol_version"] = 26
    rejected = await tracker.async_record_snapshot("entry", mismatched)
    assert rejected["discarded"] is True
    assert rejected["reason"] == "snapshot_superseded"
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    assert tracker.report("entry")["id"] == original_report_id

    store.fail_next_save = True
    rollback = _snapshot("v168.11")
    rollback["captured_at"] = "2026-07-20T00:15:00+00:00"
    clock[0] = datetime(2026, 7, 20, 0, 15, tzinfo=UTC)
    with pytest.raises(OSError, match="synthetic store failure"):
        await tracker.async_record_snapshot("entry", rollback)
    assert tracker._data["robots"]["entry"]["snapshot_pending"] is True
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    assert store.data["robots"]["entry"]["snapshot_pending"] is True
    assert store.data["robots"]["entry"]["occurrence_pending"] is True

    reloaded = FirmwareTracker(hass)
    reloaded._store = store
    await reloaded.async_load()
    assert reloaded.occurrence_generation("entry") == first_occurrence_generation + 2
    assert reloaded.needs_snapshot("entry", "v168.11", 25) is True
    await reloaded.async_record_snapshot("entry", rollback)
    assert "snapshot_pending" not in reloaded._data["robots"]["entry"]
    assert "occurrence_pending" not in reloaded._data["robots"]["entry"]
    assert reloaded.needs_snapshot("entry", "v168.11", 25) is False
    assert reloaded.report("entry")["id"] != original_report_id
    assert reloaded.report("entry")["firmware_version"] == "v168.11"
    assert reloaded._data["robots"]["entry"]["release_evidence"]["key"][0] == (
        "v168.11"
    )
    assert all(
        item["firmware_version"] != "v169.0"
        for item in reloaded._data["robots"]["entry"]["history"]
    )
    assert all(
        item["firmware_version"] != "v169.0"
        for item in reloaded._data["robots"]["entry"].get("report_history", [])
    )
    state_after_rollback = deepcopy(reloaded._data)
    late_b = _snapshot("v169.0")
    late_b["captured_at"] = "2026-07-20T00:16:00+00:00"
    late_result = await reloaded.async_record_snapshot("entry", late_b)
    assert late_result["discarded"] is True
    assert late_result["reason"] == "snapshot_superseded"
    assert reloaded._data == state_after_rollback
    with pytest.raises(ValueError, match="superseded"):
        await reloaded.async_notification_action(
            "entry", original_report_id, original_revision, "acknowledge"
        )


async def test_missing_snapshot_protocol_uses_authenticated_known_identity(
    hass, monkeypatch
) -> None:
    clock = [datetime(2026, 7, 20, tzinfo=UTC)]
    monkeypatch.setattr(
        "custom_components.matic_robot.firmware.dt_util.utcnow", lambda: clock[0]
    )
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()
    await tracker.async_observe_version("entry", "v168.11", 25)
    await tracker.async_record_snapshot("entry", _snapshot("v168.11"))
    prior_report_id = tracker.report("entry")["id"]

    assert await tracker.async_observe_version("entry", "v168.11", 26) is True
    assert tracker._data["robots"]["entry"]["occurrence_pending"] is True
    clock[0] = datetime(2026, 7, 20, 0, 15, tzinfo=UTC)
    incomplete = _snapshot("v168.11")
    incomplete["protocol_version"] = None
    incomplete["captured_at"] = clock[0].isoformat()
    await tracker.async_record_snapshot("entry", incomplete)

    robot = tracker._data["robots"]["entry"]
    assert robot["snapshot"]["protocol_version"] == 26
    assert robot["release_evidence"]["key"][1] == 26
    assert "occurrence_pending" not in robot
    assert tracker.report("entry")["id"] != prior_report_id
    assert tracker.needs_snapshot("entry", "v168.11", 26) is False


async def test_blank_firmware_identity_does_not_observe_or_request_snapshot(
    hass,
) -> None:
    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    await tracker.async_load()

    assert await tracker.async_observe_version("entry", "", 25) is False
    assert await tracker.async_observe_version("entry", "   ", None) is False
    assert tracker.needs_snapshot("entry", "", 25) is False
    assert tracker.needs_snapshot("entry", "   ", None) is False
    assert tracker._data == {"robots": {}}
    tracker._store.async_save.assert_not_awaited()
