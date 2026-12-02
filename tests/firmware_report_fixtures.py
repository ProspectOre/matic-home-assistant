"""Synthetic report fixtures shared by firmware report tests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from custom_components.matic_robot import firmware_reports as reports

NOW = datetime(2026, 10, 5, 12, 0, tzinfo=UTC)


def snapshot(
    version: str = "v1",
    *,
    protocol: int | None = 7,
    analysis: str = "a1",
    captured: datetime = NOW,
    status: str = "populated",
    paths: list[str] | None = None,
    endpoints: list[dict] | None = None,
) -> dict:
    names = endpoints or [
        {
            "name": "current_version",
            "status": status,
            "entries": [{"wire_shape": paths if paths is not None else ["1:2"]}],
        }
    ]
    return {
        "firmware_version": version,
        "protocol_version": protocol,
        "analysis_version": analysis,
        "captured_at": captured.isoformat(),
        "endpoint_count": len(names),
        "populated_endpoints": sum(e["status"] == "populated" for e in names),
        "empty_endpoints": sum(e["status"] == "empty" for e in names),
        "failed_endpoints": sum(e["status"] == "error" for e in names),
        "endpoints": names,
    }


def start_robot(current: dict | None = None) -> dict:
    robot: dict = {}
    baseline = snapshot("v0", captured=NOW - timedelta(days=1))
    reports.prepare_release(robot, baseline)
    current = current or snapshot()
    reports.prepare_release(robot, current)
    reports.update_report(robot, current, NOW)
    return robot


def finding(robot: dict, kind: str, endpoint: str, path: str | None = None) -> dict:
    return next(
        item
        for item in robot["firmware_report"]["findings"].values()
        if item["kind"] == kind
        and item["endpoint"] == endpoint
        and item["path"] == path
    )


def _lease_args(robot: dict, provider: str = "researcher") -> tuple:
    report = robot["firmware_report"]
    return (
        report["id"],
        report["evidence_revision"],
        robot.get("routing_revision", 0),
        provider,
    )
