"""Firmware report behavior tests split by responsibility."""

from __future__ import annotations

from copy import deepcopy
from datetime import timedelta

import pytest

from custom_components.matic_robot import firmware_reports as reports
from tests.firmware_report_fixtures import NOW, finding, snapshot, start_robot


def test_release_baseline_survives_history_eviction_and_shape_union() -> None:
    robot: dict = {"history": [snapshot("v0", paths=["1:2"])] * 52}
    current = snapshot("v1", paths=["1:2"])
    baseline = reports.prepare_release(robot, current)
    assert baseline is not None
    assert baseline["firmware_version"] == "v0"
    assert robot["release_evidence"]["baseline_shapes"]["current_version"] == ["1:2"]

    # Newly encountered fields are learned into the release union, so a later
    # omission cannot make an already-seen path look newly introduced.
    for index, paths in enumerate((["1:2", "2:2"], ["1:2"], ["1:2", "2:2"])):
        reports.prepare_release(
            robot,
            snapshot(
                "v1",
                paths=list(paths),
                captured=NOW + timedelta(minutes=index * 15),
            ),
        )
        reports.update_report(
            robot,
            snapshot(
                "v1",
                paths=list(paths),
                captured=NOW + timedelta(minutes=index * 15),
            ),
            NOW + timedelta(minutes=index * 15),
        )
    new_field = finding(robot, "new_field", "current_version", "2:2")
    assert new_field["observation_count"] == 2
    assert new_field["status"] == "observed_again"


def test_prepare_release_can_force_a_new_same_identity_occurrence() -> None:
    robot = start_robot()
    prior_release = deepcopy(robot["release_evidence"])
    prior_report_id = robot["firmware_report"]["id"]
    current = snapshot("v1", captured=NOW + timedelta(minutes=1))

    reports.prepare_release(robot, current, force_new_occurrence=True)
    new_release = robot["release_evidence"]

    assert new_release["key"] == prior_release["key"]
    assert new_release["report_id"] != prior_report_id
    assert new_release["baseline"] == prior_release["last_good"]
    assert new_release["baseline_shapes"] == prior_release["seen_shapes"]

    reports.update_report(robot, current, NOW + timedelta(minutes=1))
    assert robot["firmware_report"]["id"] == new_release["report_id"]
    assert robot["report_history"][-1]["id"] == prior_report_id


def test_identity_includes_protocol_and_analyzer_versions() -> None:
    assert reports.identity(snapshot()) == ["v1", 7, "a1"]
    assert reports.identity(snapshot(protocol=8)) != reports.identity(snapshot())
    assert reports.identity(snapshot(analysis="a2")) != reports.identity(snapshot())


def test_new_field_first_and_repeated_observation_and_timestamp_replay() -> None:
    robot = start_robot()
    changed = snapshot(paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, changed)
    assert reports.update_report(robot, changed, NOW + timedelta(minutes=1))
    item = finding(robot, "new_field", "current_version", "2:2")
    assert item["status"] == "first_observed"
    assert item["observation_count"] == 1

    # An exact captured-at replay is not another independent confirmation.
    assert not reports.update_report(robot, changed, NOW + timedelta(minutes=2))
    assert item["observation_count"] == 1
    repeated = snapshot(paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=16))
    reports.prepare_release(robot, repeated)
    assert reports.update_report(robot, repeated, NOW + timedelta(minutes=16))
    assert item["status"] == "observed_again"
    assert item["observation_count"] == 2


def test_late_new_field_requires_its_own_confirmation_spacing() -> None:
    robot = start_robot()
    first = snapshot(paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=10))
    reports.prepare_release(robot, first)
    reports.update_report(robot, first, NOW + timedelta(minutes=10))
    item = finding(robot, "new_field", "current_version", "2:2")
    assert item["observation_count"] == 1

    early_global_slot = snapshot(
        paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=15)
    )
    reports.prepare_release(robot, early_global_slot)
    reports.update_report(robot, early_global_slot, NOW + timedelta(minutes=15))
    assert item["observation_count"] == 1

    next_global_slot = snapshot(
        paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=30)
    )
    reports.prepare_release(robot, next_global_slot)
    reports.update_report(robot, next_global_slot, NOW + timedelta(minutes=30))
    assert item["observation_count"] == 2
    assert item["status"] == "observed_again"


def test_rapid_failure_reads_do_not_confirm_or_consume_scan_budget() -> None:
    robot = start_robot()
    initial_due = robot["next_firmware_scan_at"]
    for offset in (1, 2, 3):
        failed = snapshot(status="error", captured=NOW + timedelta(minutes=offset))
        reports.prepare_release(robot, failed)
        reports.update_report(robot, failed, NOW + timedelta(minutes=offset))
    item = finding(robot, "read_failure", "current_version")
    report = robot["firmware_report"]
    assert item["observation_count"] == 1
    assert item["status"] == "first_observed"
    assert report["scan_count"] == 1
    assert report.get("failure_scan_count", 0) == 0
    assert robot["next_firmware_scan_at"] == initial_due

    confirmed = snapshot(status="error", captured=NOW + timedelta(minutes=15))
    reports.prepare_release(robot, confirmed)
    reports.update_report(robot, confirmed, NOW + timedelta(minutes=15))
    assert report["scan_count"] == 2
    assert report["failure_scan_count"] == 1
    assert item["observation_count"] == 1  # Only 14 minutes since first sighting.

    repeated = snapshot(status="error", captured=NOW + timedelta(minutes=30))
    reports.prepare_release(robot, repeated)
    reports.update_report(robot, repeated, NOW + timedelta(minutes=30))
    assert item["observation_count"] == 2
    assert item["status"] == "observed_again"


def test_legacy_scan_sample_seeds_confirmation_anchor() -> None:
    robot = start_robot()
    report = robot["firmware_report"]
    expected_due = robot["next_firmware_scan_at"]
    report.pop("last_confirmation_at")
    early = snapshot(captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, early)
    reports.update_report(robot, early, NOW + timedelta(minutes=1))
    assert report["last_confirmation_at"] == NOW.isoformat()
    assert report["scan_count"] == 1
    assert robot["next_firmware_scan_at"] == expected_due


def test_early_recovery_resets_failure_budget_before_a_new_failure() -> None:
    robot = start_robot()
    first_failure_at = NOW + timedelta(minutes=15)
    failed = snapshot(status="error", captured=first_failure_at)
    reports.prepare_release(robot, failed)
    reports.update_report(robot, failed, first_failure_at)
    report = robot["firmware_report"]
    item = finding(robot, "read_failure", "current_version")
    assert report["failure_scan_count"] == 1

    recovery_at = first_failure_at + timedelta(minutes=1)
    recovered = snapshot(status="empty", captured=recovery_at)
    reports.prepare_release(robot, recovered)
    reports.update_report(robot, recovered, recovery_at)
    assert item["status"] == "recovered"
    assert report["failure_scan_count"] == 0

    recurrence_at = first_failure_at + timedelta(minutes=2)
    recurring = snapshot(status="error", captured=recurrence_at)
    reports.prepare_release(robot, recurring)
    reports.update_report(robot, recurring, recurrence_at)
    assert item["status"] == "first_observed"
    assert item["consecutive_observations"] == 1
    assert item["observation_count"] == 1
    assert report["failure_scan_count"] == 0
    assert (
        robot["next_firmware_scan_at"]
        == (first_failure_at + reports.CONFIRMATION_INTERVAL).isoformat()
    )

    recovered_again = snapshot(
        status="empty", captured=first_failure_at + timedelta(minutes=3)
    )
    reports.prepare_release(robot, recovered_again)
    reports.update_report(
        robot, recovered_again, first_failure_at + timedelta(minutes=3)
    )
    assert item["status"] == "recovered"
    assert item["observation_count"] == 1
    assert reports.public_report(robot)["notification_pending"] is False


def test_spaced_recurrence_counts_and_remains_actionable_after_recovery() -> None:
    robot = start_robot()
    first_failure_at = NOW + reports.CONFIRMATION_INTERVAL
    failed = snapshot(status="error", captured=first_failure_at)
    reports.prepare_release(robot, failed)
    reports.update_report(robot, failed, first_failure_at)
    item = finding(robot, "read_failure", "current_version")

    recovered_at = first_failure_at + timedelta(minutes=1)
    recovered = snapshot(status="empty", captured=recovered_at)
    reports.prepare_release(robot, recovered)
    reports.update_report(robot, recovered, recovered_at)
    assert item["status"] == "recovered"
    assert item["observation_count"] == 1

    recurrence_at = first_failure_at + reports.CONFIRMATION_INTERVAL
    recurring = snapshot(status="error", captured=recurrence_at)
    reports.prepare_release(robot, recurring)
    reports.update_report(robot, recurring, recurrence_at)
    assert item["observation_count"] == 2
    assert item["last_confirmation_at"] == recurrence_at.isoformat()

    recovered_again_at = recurrence_at + timedelta(minutes=1)
    recovered_again = snapshot(status="empty", captured=recovered_again_at)
    reports.prepare_release(robot, recovered_again)
    reports.update_report(robot, recovered_again, recovered_again_at)
    assert item["status"] == "recovered"
    assert reports.public_report(robot)["notification_pending"] is True


def test_missing_baseline_endpoint_does_not_create_false_new_field() -> None:
    old = snapshot(
        "v0", endpoints=[{"name": "current_version", "status": "empty", "entries": []}]
    )
    robot: dict = {"history": [old]}
    current = snapshot("v1", paths=["1:2"])
    reports.prepare_release(robot, current)
    reports.update_report(robot, current, NOW)
    assert not any(
        f["kind"] == "new_field" for f in robot["firmware_report"]["findings"].values()
    )


def test_read_failure_recovery_then_recurring_failure() -> None:
    robot = start_robot()
    failed = snapshot(status="error", captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, failed)
    reports.update_report(robot, failed, NOW + timedelta(minutes=1))
    item = finding(robot, "read_failure", "current_version")
    assert item["status"] == "first_observed"

    recovered = snapshot(status="empty", captured=NOW + timedelta(minutes=2))
    reports.prepare_release(robot, recovered)
    reports.update_report(robot, recovered, NOW + timedelta(minutes=2))
    assert item["status"] == "recovered"
    recurring = snapshot(status="error", captured=NOW + timedelta(minutes=3))
    reports.prepare_release(robot, recurring)
    reports.update_report(robot, recurring, NOW + timedelta(minutes=3))
    assert item["status"] == "first_observed"
    assert item["consecutive_observations"] == 1


def test_missing_fields_do_not_resolve_existing_capability_observation() -> None:
    robot = start_robot()
    expanded = snapshot(paths=["1:2", "2:2"], captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, expanded)
    reports.update_report(robot, expanded, NOW + timedelta(minutes=1))
    item = finding(robot, "new_field", "current_version", "2:2")
    before = deepcopy(item)
    absent = snapshot(status="empty", paths=[], captured=NOW + timedelta(minutes=2))
    reports.prepare_release(robot, absent)
    reports.update_report(robot, absent, NOW + timedelta(minutes=2))
    assert item["status"] == before["status"]
    assert item["observation_count"] == before["observation_count"]
    assert item["supported_capability"] is False


def test_scan_cadence_confirmation_cap_and_natural_context() -> None:
    robot = start_robot()
    assert (
        robot["next_firmware_scan_at"]
        == (NOW + reports.CONFIRMATION_INTERVAL).isoformat()
    )
    at_15 = NOW + reports.CONFIRMATION_INTERVAL
    assert reports.scan_due(robot, at_15)
    for offset in (15, 30):
        moment = NOW + timedelta(minutes=offset)
        sample = snapshot(captured=moment)
        reports.prepare_release(robot, sample)
        reports.update_report(robot, sample, moment)
    after_cap = NOW + timedelta(minutes=30)
    assert (
        robot["next_firmware_scan_at"]
        == (after_cap + reports.DISCOVERY_INTERVAL).isoformat()
    )
    assert not reports.scan_due(robot, after_cap + timedelta(minutes=5))
    # A distinct safe state context can prompt a natural sample after an hour.
    assert not reports.scan_due(robot, after_cap + timedelta(minutes=59), "cleaning")
    natural_at = after_cap + reports.STATE_SAMPLE_INTERVAL
    assert reports.scan_due(robot, natural_at, "cleaning")
    natural = snapshot(captured=natural_at)
    natural["observation_context"] = "cleaning"
    reports.prepare_release(robot, natural)
    reports.update_report(robot, natural, natural_at)
    assert not reports.scan_due(robot, natural_at, "cleaning")


@pytest.mark.parametrize(
    "anchor",
    [
        "snapshot",
        "first_seen_at",
        "last_checked_at",
        "last_sample_at",
        "last_confirmation_at",
        "finding_confirmation",
        "finding_first_seen",
    ],
)
def test_future_anchors_make_scans_due_and_rebase_confirmation_budget(anchor) -> None:
    robot = start_robot()
    report = robot["firmware_report"]
    future = (NOW + timedelta(hours=2)).isoformat()
    if anchor == "snapshot":
        robot["snapshot"] = snapshot(captured=NOW + timedelta(hours=2))
    elif anchor.startswith("finding_"):
        report["findings"]["synthetic"] = {
            "id": "synthetic",
            "kind": "read_failure",
            "endpoint": "current_version",
            "path": None,
            "status": "first_observed",
            "first_seen_at": future
            if anchor == "finding_first_seen"
            else NOW.isoformat(),
            "last_confirmation_at": (
                future if anchor == "finding_confirmation" else NOW.isoformat()
            ),
            "observation_count": 1,
            "consecutive_observations": 1,
        }
    else:
        report[anchor] = future
    report["scan_count"] = 3
    report["failure_scan_count"] = 3

    assert reports.has_future_anchor(robot, NOW)
    assert reports.scan_due(robot, NOW) is True
    assert reports.rebase_future_anchors(robot, NOW) is True
    assert report["last_confirmation_at"] == NOW.isoformat()
    assert report["last_checked_at"] == NOW.isoformat()
    assert report["scan_count"] == 0
    assert report["failure_scan_count"] == 0
    assert all(
        finding["last_confirmation_at"] == NOW.isoformat()
        and finding["first_seen_at"] == NOW.isoformat()
        for finding in report["findings"].values()
    )
    if anchor == "snapshot":
        robot["snapshot"]["captured_at"] = NOW.isoformat()
    assert reports.rebase_future_anchors(robot, NOW) is False


def test_future_timestamp_parser_rejects_missing_and_malformed_values() -> None:
    assert not reports.is_future_timestamp(None, NOW)
    assert not reports.is_future_timestamp("not-a-timestamp", NOW)
    assert reports.is_future_timestamp(
        (NOW + timedelta(seconds=1)).replace(tzinfo=None).isoformat(), NOW
    )


def test_future_scheduled_deadline_alone_does_not_trigger_rebase() -> None:
    robot = start_robot()
    report = robot["firmware_report"]
    report["next_check_at"] = (NOW + timedelta(hours=2)).isoformat()
    report["scan_count"] = 3
    report["failure_scan_count"] = 2
    robot["next_firmware_scan_at"] = (NOW + timedelta(hours=2)).isoformat()

    assert not reports.has_future_anchor(robot, NOW)
    assert reports.scan_due(robot, NOW) is False
    assert reports.rebase_future_anchors(robot, NOW) is False
    assert report["scan_count"] == 3
    assert report["failure_scan_count"] == 2


def test_rebase_preserves_historical_report_and_finding_times() -> None:
    robot = start_robot()
    report = robot["firmware_report"]
    old = (NOW - timedelta(days=2)).isoformat()
    future = (NOW + timedelta(hours=2)).isoformat()
    report["first_seen_at"] = old
    report["last_sample_at"] = future
    report["findings"]["historical"] = {
        "id": "historical",
        "kind": "read_failure",
        "endpoint": "current_version",
        "path": None,
        "status": "first_observed",
        "first_seen_at": old,
        "last_confirmation_at": old,
        "observation_count": 1,
        "consecutive_observations": 1,
    }

    assert reports.rebase_future_anchors(robot, NOW)
    assert report["first_seen_at"] == old
    historical = report["findings"]["historical"]
    assert historical["first_seen_at"] == old
    assert historical["last_confirmation_at"] == old
    assert report["last_confirmation_at"] == NOW.isoformat()


def test_missing_firmware_version_cannot_create_release_or_report() -> None:
    unversioned = snapshot(captured=NOW)
    unversioned["firmware_version"] = "  "
    robot: dict = {"history": [unversioned], "snapshot": unversioned}

    assert reports.prepare_release(robot, unversioned) is None
    assert "release_evidence" not in robot
    assert reports.update_report(robot, unversioned, NOW) is False
    assert "firmware_report" not in robot

    robot = start_robot()
    before_release = deepcopy(robot["release_evidence"])
    before_report = deepcopy(robot["firmware_report"])
    assert reports.prepare_release(robot, unversioned) == before_release["baseline"]
    assert robot["release_evidence"] == before_release
    assert reports.update_report(robot, unversioned, NOW) is False
    assert robot["firmware_report"] == before_report


def test_unversioned_legacy_history_cannot_become_a_release_baseline() -> None:
    legacy = snapshot("v0", captured=NOW - timedelta(days=1))
    legacy["firmware_version"] = None
    robot: dict = {"history": [legacy]}

    reports.prepare_release(robot, snapshot("v1"))

    assert robot["release_evidence"]["key"] == ["v1", 7, "a1"]
    assert robot["release_evidence"]["baseline"] is None
