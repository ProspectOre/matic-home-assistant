"""Firmware report behavior tests split by responsibility."""

from __future__ import annotations

import re
from copy import deepcopy
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot import firmware_reports as reports
from custom_components.matic_robot.firmware import FirmwareTracker
from tests.firmware_report_fixtures import NOW, _lease_args, snapshot, start_robot


def test_robots_have_independent_reports() -> None:
    first, second = start_robot(), start_robot()
    new = snapshot(paths=["1:2", "3:2"], captured=NOW + timedelta(minutes=1))
    reports.prepare_release(first, new)
    reports.update_report(first, new, NOW + timedelta(minutes=1))
    assert first["firmware_report"]["findings"]
    assert second["firmware_report"]["findings"] == {}
    assert first["firmware_report"]["id"] != second["firmware_report"]["id"]


def test_routing_change_expiry_reclaim_and_stale_or_wrong_tokens_rejected() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    claimed = reports.claim_report(robot, *args, "secret-one", NOW)
    assert claimed["lease_expires_at"] == (NOW + reports.LEASE_DURATION).isoformat()
    with pytest.raises(ValueError):
        reports.claim_report(robot, *args, "secret-two", NOW + timedelta(minutes=1))
    stale_args = args
    stale_token = claimed["token"]

    reports.configure_investigator(robot, "other_researcher")
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            *stale_args,
            stale_token,
            "known_behavior",
            "ok",
            [],
            NOW + timedelta(minutes=2),
        )
    fresh_args = _lease_args(robot, "other_researcher")
    expired = reports.claim_report(
        robot, *fresh_args, "secret-two", NOW + reports.LEASE_DURATION
    )
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            *fresh_args,
            "wrong-token",
            "known_behavior",
            "ok",
            [],
            NOW + reports.LEASE_DURATION + timedelta(seconds=1),
        )
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            *fresh_args,
            expired["token"],
            "known_behavior",
            "ok",
            [],
            NOW + reports.LEASE_DURATION * 2,
        )
    new_claim = reports.claim_report(
        robot,
        *fresh_args,
        "secret-three",
        NOW + reports.LEASE_DURATION * 2 + timedelta(seconds=1),
    )
    reports.complete_report(
        robot,
        *fresh_args,
        new_claim["token"],
        "known_behavior",
        "assessment",
        ["https://example.org/source"],
        NOW + reports.LEASE_DURATION * 2 + timedelta(seconds=2),
    )


def test_future_claimed_at_is_rebased_and_old_lease_is_invalidated() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "future-lease", NOW)["token"]
    investigation = robot["firmware_report"]["investigation"]
    investigation["claimed_at"] = (NOW + timedelta(hours=2)).isoformat()
    investigation["lease_expires_at"] = (
        NOW + timedelta(hours=2, minutes=30)
    ).isoformat()

    with pytest.raises(ValueError):
        reports.complete_report(
            robot, *args, token, "known_behavior", "too early", [], NOW
        )

    assert reports.has_future_anchor(robot, NOW)
    assert reports.scan_due(robot, NOW)
    assert reports.rebase_future_anchors(robot, NOW)
    assert robot["firmware_report"]["investigation"] == {"status": "pending"}
    with pytest.raises(ValueError):
        reports.complete_report(robot, *args, token, "known_behavior", "stale", [], NOW)

    replacement = reports.claim_report(robot, *args, "replacement", NOW)["token"]
    with pytest.raises(ValueError):
        reports.complete_report(robot, *args, token, "known_behavior", "stale", [], NOW)
    reports.complete_report(
        robot,
        *args,
        replacement,
        "known_behavior",
        "current claim",
        [],
        NOW + timedelta(seconds=1),
    )


def test_claim_self_recovers_an_impossible_future_claim() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    old_token = reports.claim_report(robot, *args, "old", NOW)["token"]
    robot["firmware_report"]["investigation"]["claimed_at"] = (
        NOW + timedelta(hours=1)
    ).isoformat()

    replacement = reports.claim_report(robot, *args, "new", NOW)["token"]

    assert replacement != old_token
    assert robot["firmware_report"]["investigation"]["status"] == "claimed"
    with pytest.raises(ValueError):
        reports.complete_report(
            robot, *args, old_token, "known_behavior", "stale", [], NOW
        )


def test_claim_waits_for_a_fresh_snapshot_then_rebases_report_anchors() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    future = NOW + timedelta(hours=2)
    robot["snapshot"] = snapshot(captured=future)
    robot["firmware_report"]["last_checked_at"] = future.isoformat()
    before = deepcopy(robot)

    with pytest.raises(ValueError, match="fresh firmware snapshot"):
        reports.claim_report(robot, *args, "blocked-lease", NOW)
    assert robot == before
    assert robot["firmware_report"]["investigation"] == {"status": "pending"}

    robot["snapshot"] = snapshot(captured=NOW)
    replacement = reports.claim_report(robot, *args, "current-lease", NOW)
    assert not reports.has_future_anchor(robot, NOW)
    assert robot["firmware_report"]["last_checked_at"] == NOW.isoformat()
    reports.complete_report(
        robot,
        *args,
        replacement["token"],
        "needs_evidence",
        "The current claim can be completed.",
        [],
        NOW + timedelta(seconds=1),
    )
    assert robot["firmware_report"]["investigation"]["status"] == "complete"


def test_normal_future_lease_expiry_is_not_clock_skew() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    claimed = reports.claim_report(robot, *args, "lease", NOW)

    assert reports.has_future_anchor(robot, NOW) is False
    assert reports.rebase_future_anchors(robot, NOW) is False
    with pytest.raises(ValueError, match="already being investigated"):
        reports.claim_report(robot, *args, "another", NOW + timedelta(minutes=1))
    assert (
        robot["firmware_report"]["investigation"]["lease_expires_at"]
        == claimed["lease_expires_at"]
    )


def test_clock_rebase_does_not_resurrect_an_expired_active_lease() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "old-lease", NOW)["token"]
    investigation = robot["firmware_report"]["investigation"]
    investigation["claimed_at"] = (NOW - timedelta(hours=1)).isoformat()
    investigation["lease_expires_at"] = (NOW + timedelta(minutes=10)).isoformat()
    robot["firmware_report"]["last_checked_at"] = (NOW + timedelta(hours=2)).isoformat()

    assert reports.has_future_anchor(robot, NOW)
    with pytest.raises(ValueError):
        reports.complete_report(
            robot, *args, token, "known_behavior", "resurrected", [], NOW
        )
    assert reports.rebase_future_anchors(robot, NOW)
    assert robot["firmware_report"]["investigation"] == {"status": "pending"}
    with pytest.raises(ValueError):
        reports.complete_report(robot, *args, token, "known_behavior", "stale", [], NOW)

    reports.claim_report(robot, *args, "new-lease", NOW)


def test_completed_investigation_survives_unrelated_clock_rebase() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "lease", NOW)["token"]
    reports.complete_report(
        robot,
        *args,
        token,
        "known_behavior",
        "completed",
        [],
        NOW + timedelta(seconds=1),
    )
    report = robot["firmware_report"]
    report["last_sample_at"] = (NOW + timedelta(hours=2)).isoformat()

    assert reports.rebase_future_anchors(robot, NOW)
    assert report["investigation"]["status"] == "complete"


def test_completed_assessment_is_untrusted_and_cannot_enable_capabilities() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "private-token", NOW)["token"]
    reports.complete_report(
        robot,
        *args,
        token,
        "integration_opportunity",
        "Try enabling a feature",
        [],
        NOW + timedelta(minutes=1),
    )
    public = reports.public_report(robot)
    assert public["research_is_untrusted"] is True
    assert public["investigation"]["disposition"] == "integration_opportunity"
    assert all(not f["supported_capability"] for f in public["findings"])
    assert "supported_capabilities" not in public
    assert "private-token" not in repr(public)


def test_report_history_and_public_shape_are_bounded_and_private() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    report = robot["firmware_report"]
    report["investigation"].update(
        {"status": "claimed", "lease_hash": reports.digest("secret")}
    )
    public = reports.public_report(robot)
    assert "lease_hash" not in public["investigation"]
    assert public["findings"] == []
    assert "private-token" not in repr(public)

    # Changing release identity archives a public copy; retained history is capped.
    for n in range(reports.MAX_REPORT_HISTORY + 3):
        moment = NOW + timedelta(days=n + 1)
        changed = snapshot(f"v{n + 2}", captured=moment)
        reports.prepare_release(robot, changed)
        reports.update_report(robot, changed, moment)
    assert len(robot["report_history"]) == reports.MAX_REPORT_HISTORY
    assert all(
        "lease_hash" not in r.get("investigation", {}) for r in robot["report_history"]
    )


def test_shape_projection_allows_only_known_endpoints_and_bounded_numeric_paths() -> (
    None
):
    projected = reports.shapes(
        snapshot(
            endpoints=[
                {
                    "name": "current_version",
                    "status": "populated",
                    "entries": [
                        {"wire_shape": ["1:2", "999999999:5", "raw robot text", "0:2"]}
                    ],
                },
                {
                    "name": "latest_pose",
                    "status": "populated",
                    "entries": [{"wire_shape": ["1:2"]}],
                },
                {
                    "name": "unregistered_endpoint",
                    "status": "populated",
                    "entries": [{"wire_shape": ["1:2"]}],
                },
            ]
        )
    )
    assert projected == {"current_version": ["1:2", "999999999:5"]}


def test_legacy_snapshot_upgrade_and_missing_protocol_preserve_release_identity() -> (
    None
):
    robot: dict = {
        "snapshot": snapshot("v0", protocol=9, captured=NOW - timedelta(hours=1)),
    }
    reports.prepare_release(robot, snapshot("v0", protocol=None))
    assert robot["release_evidence"]["key"] == ["v0", 9, "a1"]
    assert robot["release_evidence"]["baseline"] is None


def test_metadata_and_degraded_releases_preserve_last_good_baseline() -> None:
    robot: dict = {}
    reports.prepare_release(robot, snapshot("v1", protocol=None, captured=NOW))
    reports.prepare_release(
        robot, snapshot("v1", protocol=9, captured=NOW + timedelta(minutes=1))
    )
    assert robot["release_evidence"]["key"] == ["v1", 9, "a1"]
    assert robot["release_evidence"]["baseline"] is None

    good_v1 = snapshot("v1", protocol=9, captured=NOW + timedelta(minutes=2))
    reports.prepare_release(robot, good_v1)
    missing_protocol = snapshot(
        "v1", protocol=None, captured=NOW + timedelta(minutes=3)
    )
    reports.prepare_release(robot, missing_protocol)
    assert missing_protocol["protocol_version"] is None
    assert robot["release_evidence"]["last_good"]["protocol_version"] == 9
    degraded_v2 = snapshot(
        "v2",
        protocol=10,
        captured=NOW + timedelta(minutes=4),
        endpoints=[{"name": "current_version", "status": "error", "entries": []}],
    )
    reports.prepare_release(robot, degraded_v2)
    degraded_v3 = snapshot(
        "v3",
        protocol=11,
        captured=NOW + timedelta(minutes=5),
        endpoints=[{"name": "current_version", "status": "error", "entries": []}],
    )
    reports.prepare_release(robot, degraded_v3)
    assert robot["release_evidence"]["baseline"]["firmware_version"] == "v1"
    assert robot["release_evidence"]["baseline_shapes"]["current_version"] == ["1:2"]
    assert robot["release_evidence"]["baseline"]["protocol_version"] == 9


def test_legacy_current_report_id_survives_upgrade_and_restart() -> None:
    robot = start_robot()
    report_id = robot["firmware_report"]["id"]
    robot["release_evidence"].pop("report_id")
    current = snapshot("v1", captured=NOW)
    reports.prepare_release(robot, current)
    reports.update_report(robot, current, NOW)
    assert robot["release_evidence"]["report_id"] == report_id
    assert robot["firmware_report"]["id"] == report_id

    restored = deepcopy(robot)
    reports.prepare_release(restored, current)
    reports.update_report(restored, current, NOW)
    assert restored["firmware_report"]["id"] == report_id


def test_legacy_id_colliding_with_history_is_rotated() -> None:
    robot = start_robot()
    legacy_id = robot["firmware_report"]["id"]
    robot["report_history"] = [deepcopy(reports.public_report(robot))]
    robot["release_evidence"].pop("report_id")
    current = snapshot("v1", captured=NOW)
    reports.prepare_release(robot, current)
    assert robot["release_evidence"]["report_id"] != legacy_id
    reports.update_report(robot, current, NOW)
    assert robot["firmware_report"]["id"] != legacy_id


def test_metadata_completion_preserves_legacy_report_occurrence_id() -> None:
    robot: dict = {}
    initial = snapshot("v1", protocol=None)
    reports.prepare_release(robot, initial)
    reports.update_report(robot, initial, NOW)
    report_id = robot["firmware_report"]["id"]
    reports.configure_investigator(robot, "researcher")
    claim_args = _lease_args(robot)
    token = reports.claim_report(robot, *claim_args, "metadata-bound", NOW)["token"]
    evidence_revision = robot["firmware_report"]["evidence_revision"]
    robot["release_evidence"].pop("report_id")

    completed = snapshot("v1", protocol=9, captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, completed)
    reports.update_report(robot, completed, NOW + timedelta(minutes=1))
    assert robot["firmware_report"]["id"] == report_id
    assert robot["firmware_report"]["protocol_version"] == 9
    assert robot["firmware_report"]["evidence_revision"] > evidence_revision
    assert robot.get("report_history", []) == []
    with pytest.raises(ValueError, match="evidence or investigator routing changed"):
        reports.complete_report(
            robot,
            *claim_args,
            token,
            "known_behavior",
            "Old protocol metadata",
            [],
            NOW + timedelta(minutes=2),
        )


async def test_rollback_creates_new_report_id_and_rejects_stale_notification(
    hass,
) -> None:
    robot = start_robot()
    original = reports.public_report(robot)
    moment = NOW  # Frozen wall time still needs distinct release occurrence IDs.

    for version in ("v2", "v1"):
        current = snapshot(version, captured=moment)
        reports.prepare_release(robot, current)
        reports.update_report(robot, current, moment)
    restored_report = reports.public_report(robot)
    assert restored_report["id"] != original["id"]
    assert re.fullmatch(r"[0-9a-f]{24}", restored_report["id"])
    assert restored_report["revision"] == original["revision"]

    tracker = FirmwareTracker(hass)
    tracker._store = SimpleNamespace(async_save=AsyncMock())
    tracker._data = {"robots": {"entry": robot}}
    with pytest.raises(ValueError, match="superseded"):
        await tracker.async_notification_action(
            "entry", original["id"], original["revision"], "acknowledge"
        )
    assert tracker.report("entry")["acknowledged_revision"] == 0
    tracker._store.async_save.assert_not_awaited()


def test_new_report_id_retries_a_collision_with_retained_ids(monkeypatch) -> None:
    robot = {
        "firmware_report": {"id": "current"},
        "report_history": [{"id": "archived"}],
    }
    generated = iter(("current", "archived", "fresh"))
    monkeypatch.setattr(reports.secrets, "token_hex", lambda _size: next(generated))
    assert reports._new_report_id(robot) == "fresh"


def test_legacy_missing_protocol_last_good_is_normalized_on_release_change() -> None:
    old = snapshot("v1", protocol=None, captured=NOW)
    robot = {
        "release_evidence": {
            "key": ["v1", 9, "a1"],
            "report_id": "legacy-id",
            "baseline": None,
            "baseline_shapes": {},
            "seen_shapes": {"current_version": ["1:2"]},
            "last_good": old,
            "contexts": [],
        }
    }
    current = snapshot("v2", protocol=10, captured=NOW + timedelta(minutes=1))
    reports.prepare_release(robot, current)
    assert current["protocol_version"] == 10
    assert robot["release_evidence"]["baseline"]["protocol_version"] == 9


def test_public_report_without_a_report_and_investigator_provider_validation() -> None:
    assert reports.public_report({}) == {}
    robot: dict = {}
    for invalid in ("", "Manual", "has spaces", "a" * 49):
        with pytest.raises(ValueError):
            reports.configure_investigator(robot, invalid)
    reports.configure_investigator(robot, "manual")
    assert robot == {}
    reports.configure_investigator(robot, "researcher")
    routing_revision = robot["routing_revision"]
    reports.configure_investigator(robot, "researcher")
    assert robot["routing_revision"] == routing_revision


def test_finding_count_is_bounded_and_additional_observations_are_ignored() -> None:
    robot = start_robot()
    field_paths = [
        "1:2",
        *(f"{index}:2" for index in range(2, reports.MAX_FIELD_FINDINGS + 3)),
    ]
    expanded = snapshot(paths=field_paths, captured=NOW + timedelta(minutes=15))
    reports.prepare_release(robot, expanded)
    reports.update_report(robot, expanded, NOW + timedelta(minutes=15))
    report = robot["firmware_report"]
    assert (
        sum(f["kind"] == "new_field" for f in report["findings"].values())
        == reports.MAX_FIELD_FINDINGS
    )

    failed_endpoints = [
        {"name": name, "status": "error", "entries": []}
        for name in reports.HERMES_ENDPOINT_NAMES
    ]
    failed = snapshot(
        endpoints=failed_endpoints,
        captured=NOW + timedelta(minutes=30),
    )
    reports.prepare_release(robot, failed)
    reports.update_report(robot, failed, NOW + timedelta(minutes=30))
    assert sum(f["kind"] == "read_failure" for f in report["findings"].values()) == len(
        reports.HERMES_ENDPOINT_NAMES
    )
    assert len(report["findings"]) == reports.MAX_FINDINGS
    assert report["finding_limit_reached"] is True


def test_report_claim_and_completion_reject_missing_or_stale_report_context() -> None:
    robot = start_robot()
    with pytest.raises(ValueError):
        reports.claim_report({}, "missing", 0, 0, "researcher", "token", NOW)
    with pytest.raises(ValueError):
        reports.complete_report(
            {},
            "missing",
            0,
            0,
            "researcher",
            "token",
            "known_behavior",
            "summary",
            [],
            NOW,
        )
    with pytest.raises(ValueError):
        reports.claim_report(robot, "wrong-report", 0, 0, "researcher", "token", NOW)
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            "wrong-report",
            0,
            0,
            "researcher",
            "token",
            "known_behavior",
            "summary",
            [],
            NOW,
        )
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = "lease"
    with pytest.raises(ValueError):
        reports.complete_report(
            robot, *args, token, "known_behavior", "summary", [], NOW
        )
    claimed = reports.claim_report(robot, *args, token, NOW)
    assert claimed["token"] == token
    for stale_args in (
        (args[0], args[1] + 1, args[2], args[3]),
        (args[0], args[1], args[2] + 1, args[3]),
        (args[0], args[1], args[2], "another_provider"),
        (args[0], args[1], args[2], "manual"),
    ):
        with pytest.raises(ValueError):
            reports.complete_report(
                robot,
                *stale_args,
                token,
                "known_behavior",
                "summary",
                [],
                NOW + timedelta(minutes=1),
            )
    manual_robot = start_robot()
    manual_report = manual_robot["firmware_report"]
    with pytest.raises(ValueError):
        reports.claim_report(
            manual_robot,
            manual_report["id"],
            manual_report["evidence_revision"],
            0,
            "manual",
            "token",
            NOW,
        )


def test_completed_report_cannot_be_claimed_again() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "claim", NOW)["token"]
    reports.complete_report(
        robot,
        *args,
        token,
        "known_behavior",
        "documented",
        [],
        NOW + timedelta(minutes=1),
    )
    with pytest.raises(ValueError):
        reports.claim_report(robot, *args, "another", NOW + timedelta(minutes=2))


@pytest.mark.parametrize(
    ("disposition", "summary", "sources"),
    [
        ("unknown", "summary", []),
        ("known_behavior", "  \n", []),
        ("known_behavior", "x" * 2001, []),
        ("known_behavior", "summary", ["https://example.org"] * 6),
    ],
)
def test_assessment_content_is_bounded(
    disposition: str, summary: str, sources: list[str]
) -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "lease", NOW)["token"]
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            *args,
            token,
            disposition,
            summary,
            sources,
            NOW + timedelta(minutes=1),
        )
    assert robot["firmware_report"]["investigation"]["status"] == "claimed"


@pytest.mark.parametrize(
    "source",
    [
        "http://example.org/path",
        "https:///missing-host",
        "https://user:pass@example.org/private",
        "https://example.org/" + "x" * 510,
        "https://example.org:notaport/path",
        "https://example.org:444/path",
        "https://127.0.0.1/path",
        "https://192.0.2.4/path",
        "https://localhost/path",
        "https://robot.local/path",
        "https://service.internal/path",
        "https://singlelabel/path",
    ],
)
def test_assessment_sources_must_be_public_bounded_https_urls(source: str) -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    token = reports.claim_report(robot, *args, "lease", NOW)["token"]
    with pytest.raises(ValueError):
        reports.complete_report(
            robot,
            *args,
            token,
            "known_behavior",
            "summary",
            [source],
            NOW + timedelta(minutes=1),
        )


def test_investigation_history_is_bounded_and_never_contains_lease_hashes() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    for index in range(7):
        provider = robot["investigator"]
        args = _lease_args(robot, provider)
        token = f"claim-{index}"
        reports.claim_report(robot, *args, token, NOW + timedelta(minutes=index * 31))
        reports.configure_investigator(robot, f"provider_{index}")
    history = robot["firmware_report"]["investigation_history"]
    assert len(history) == 4
    assert all("lease_hash" not in item for item in history)
    assert all("claim-" not in repr(item) for item in history)


def test_expired_claim_is_archived_before_reclaim_without_lease_secrets() -> None:
    robot = start_robot()
    reports.configure_investigator(robot, "researcher")
    args = _lease_args(robot)
    moment = NOW
    tokens = []

    for index in range(7):
        token = f"expired-claim-{index}"
        tokens.append(token)
        reports.claim_report(robot, *args, token, moment)
        moment += reports.LEASE_DURATION

    history = robot["firmware_report"]["investigation_history"]
    assert len(history) == 4
    assert all(item["status"] == "claimed" for item in history)
    assert all(item["provider"] == "researcher" for item in history)
    assert all("lease_hash" not in item for item in history)
    assert all(token not in repr(history) for token in tokens)

    public = reports.public_report(robot)
    assert "lease_hash" not in repr(public)
    assert all(token not in repr(public) for token in tokens)
    assert robot["firmware_report"]["investigation"]["status"] == "claimed"


def test_shape_union_and_projection_are_capped() -> None:
    many_paths = [f"{index}:2" for index in range(1, 514)]
    projected = reports.shapes(snapshot(paths=many_paths))
    assert len(projected["current_version"]) == 512
    merged: dict[str, list[str]] = {"current_version": ["1:2"]}
    reports._merge_shapes(merged, {"current_version": many_paths})
    assert len(merged["current_version"]) == 512
