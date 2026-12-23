"""Persistent, privacy-safe firmware compatibility observations."""

from __future__ import annotations

import asyncio
import hashlib
import secrets
from collections.abc import Callable, Mapping
from copy import deepcopy
from datetime import datetime
from typing import TYPE_CHECKING, Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from . import firmware_reports as reports
from .client import (
    HERMES_ENDPOINTS,
    HermesCollectionEntry,
    HermesEndpoint,
    MaticError,
    MaticHermesClient,
    wire_shape,
)
from .const import DOMAIN, EVENT_FIRMWARE_ANALYZED, EVENT_FIRMWARE_CHANGED
from .repair_placeholders import repair_placeholders

if TYPE_CHECKING:
    from .session import RobotSession

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}.firmware"
MAX_HISTORY = 52
ANALYSIS_VERSION = 2
FIRMWARE_REPAIR_LEARN_MORE_URL = (
    "https://github.com/ProspectOre/matic-home-assistant/"
    "blob/main/docs/firmware-intelligence.md"
)

# Length-delimited values are opaque unless their message nesting has direct
# protocol evidence. Root fields are safe to fingerprint on every bounded
# value; these are the only approved recursive paths. They cover Kabuki's
# repeated state envelopes, the privacy-safe Cues lifecycle, and the observed
# schedule containers needed to diagnose schedule decoding. Schedule shapes
# vary with user configuration and do not establish firmware capabilities.
WIRE_SHAPE_NESTED_PATHS: dict[str, tuple[tuple[int, ...], ...]] = {
    "kabuki_state": ((18,), (18, 17), (18, 21)),
    "latest_pose": (
        (2,),
        (2, 1),
        (3,),
        (3, 1),
        (5,),
        (5, 1),
    ),
    # How a clean ended, without its goals. Room names are never followed.
    "coverage_session_history": (
        (5,),
        (5, 10),
        (5, 10, 5),
        (5, 11),
        (5, 11, 1),
        (5, 11, 1, 1),
        (5, 11, 1, 2),
    ),
    "schedule_events": (
        (1,),
        (1, 1),
        (1, 3),
        (7,),
        (7, 1),
        (7, 1, 7),
        (7, 1, 7, 3),
    ),
}

# Pose envelopes are deliberately decoded only far enough to correlate a live
# position with a floor mission. Their optional field presence depends on the
# robot's localization state, so a one-value firmware sweep cannot treat added
# pose paths as durable release capabilities. Transport availability still
# participates in compatibility drift below.
WIRE_SHAPE_CANDIDATE_EXCLUDED_ENDPOINTS = frozenset({"latest_pose", "schedule_events"})


class FirmwareTracker:
    """Persist bounded firmware evidence, research ownership, and delivery state."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store = Store[dict[str, Any]](
            hass, STORAGE_VERSION, STORAGE_KEY, private=True
        )
        self._data: dict[str, Any] = {"robots": {}}
        self._listeners: dict[str, set[Callable[[], None]]] = {}
        self._lock = asyncio.Lock()

    async def async_load(self) -> None:
        """Load prior firmware observations."""
        self._data = await self._store.async_load() or {"robots": {}}

    def occurrence_generation(self, robot_id: str) -> int:
        """Return the durable generation for this robot's observed release."""
        generation = (
            self._data.get("robots", {})
            .get(robot_id, {})
            .get("occurrence_generation", 0)
        )
        if (
            isinstance(generation, int)
            and not isinstance(generation, bool)
            and generation >= 0
        ):
            return generation
        return 0

    async def async_observe_version(
        self,
        robot_id: str,
        version: str | None,
        protocol: int | None,
        *,
        device_id: str | None = None,
    ) -> bool:
        """Record a version and create a repair only when it changes."""
        if not isinstance(version, str) or not version.strip():
            return False
        async with self._lock:
            existing = self._data.get("robots", {}).get(robot_id, {})
            previous = existing.get("observed_version")
            previous_protocol = existing.get("observed_protocol")
            if previous == version and previous_protocol == protocol:
                return False
            if (
                previous == version
                and previous_protocol is not None
                and protocol is None
            ):
                return False
            metadata_completed = (
                previous == version
                and previous_protocol is None
                and protocol is not None
            )
            new_occurrence = bool(
                isinstance(previous, str)
                and previous.strip()
                and (
                    previous != version
                    or (
                        previous_protocol is not None
                        and protocol is not None
                        and previous_protocol != protocol
                    )
                )
            )
            candidate = deepcopy(self._data)
            robot = candidate.setdefault("robots", {}).setdefault(robot_id, {})
            robot["observed_version"] = version
            robot["observed_protocol"] = protocol
            robot["compatibility_status"] = "pending"
            # Keep an observation-backed occurrence pending until a matching
            # snapshot is durably recorded. A later rollback to an older
            # release must still be scanned even when history already contains
            # that release's previous occurrence.
            robot["snapshot_pending"] = True
            if new_occurrence:
                generation = robot.get("occurrence_generation", 0)
                if (
                    not isinstance(generation, int)
                    or isinstance(generation, bool)
                    or generation < 0
                ):
                    generation = 0
                robot["occurrence_generation"] = generation + 1
                robot["occurrence_pending"] = True
            await self._store.async_save(candidate)
            self._data = candidate
        self._notify(robot_id)
        if previous is None or metadata_completed:
            return False

        self.hass.bus.async_fire(
            EVENT_FIRMWARE_CHANGED,
            {
                "entry_id": robot_id,
                "device_id": device_id,
                "previous_version": previous,
                "firmware_version": version,
                "previous_protocol": previous_protocol,
                "protocol_version": protocol,
            },
        )
        return True

    async def async_remove_robot(self, robot_id: str) -> None:
        """Forget a removed entry's snapshots and withdraw its repair."""
        async with self._lock:
            if robot_id not in self._data.get("robots", {}):
                return
            candidate = deepcopy(self._data)
            del candidate["robots"][robot_id]
            await self._store.async_save(candidate)
            self._data = candidate
        ir.async_delete_issue(self.hass, DOMAIN, self.issue_id(robot_id))

    async def async_record_snapshot(
        self,
        robot_id: str,
        snapshot: Mapping[str, Any],
        *,
        occurrence_generation: int | None = None,
    ) -> dict[str, Any]:
        """Persist one safe snapshot and return its comparison with the prior one."""
        async with self._lock:
            candidate = deepcopy(self._data)
            robot = candidate.setdefault("robots", {}).setdefault(robot_id, {})
            previous = robot.get("snapshot")
            current = deepcopy(dict(snapshot))
            comparison = _compare_snapshots(previous, current)
            reason = _snapshot_identity_rejection(
                robot,
                current,
                occurrence_generation,
                self.occurrence_generation(robot_id),
            )
            if reason is not None:
                return {**comparison, "discarded": True, "reason": reason}
            _keep_observed_protocol(robot, current)
            now = dt_util.utcnow()
            if _rolls_evidence_back(previous, current, now):
                # A slower overlapping sweep must not roll evidence backward.
                return {**comparison, "discarded": True}
            release_comparison, report_changed = _store_snapshot(robot, current, now)
            await self._store.async_save(candidate)
            self._data = candidate
        self._notify(robot_id)
        self._reconcile_repair(robot_id)
        if report_changed:
            self._publish_report(robot_id)
        snapshot_release_changed = bool(
            comparison["firmware_changed"] or comparison["protocol_changed"]
        )
        if snapshot_release_changed or report_changed:
            self.hass.bus.async_fire(
                EVENT_FIRMWARE_ANALYZED,
                _analyzed_event(robot_id, robot, current, release_comparison),
            )
        return comparison

    @callback
    def _reconcile_repair(self, robot_id: str) -> None:
        """Rebuild the current Repair from durable evidence after any restart."""
        robot = self._data["robots"][robot_id]
        report = robot.get("firmware_report") or {}
        if report.get("attention_required"):
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                self.issue_id(robot_id),
                is_fixable=False,
                is_persistent=True,
                learn_more_url=FIRMWARE_REPAIR_LEARN_MORE_URL,
                severity=ir.IssueSeverity.WARNING,
                translation_key="firmware_regression",
                translation_placeholders={
                    **repair_placeholders(self.hass, robot_id),
                    "previous": str(report.get("previous_version") or "unknown"),
                    "current": str(report.get("firmware_version")),
                    "count": str(report["failed_endpoints"]),
                    "reachable": str(report.get("reachable_endpoints", 0)),
                    "total": str(report.get("endpoint_count", 0)),
                },
            )
        else:
            ir.async_delete_issue(self.hass, DOMAIN, self.issue_id(robot_id))

    @callback
    def replay_reports(self) -> None:
        """Replay hints; consumers reconcile persisted IDs and revisions."""
        for robot_id in self._data.get("robots", {}):
            self._reconcile_repair(robot_id)
            self._publish_report(robot_id)

    @callback
    def _publish_report(self, robot_id: str) -> None:
        report = self.report(robot_id)
        if report:
            self.hass.bus.async_fire(
                f"{DOMAIN}_firmware_report_updated",
                {
                    "entry_id": robot_id,
                    "report_id": report["id"],
                    "revision": report["revision"],
                },
            )

    def report(self, robot_id: str) -> dict[str, Any]:
        """Return cached investigation evidence without reading the robot."""
        return reports.public_report(self._data.get("robots", {}).get(robot_id, {}))

    def report_history(self, robot_id: str) -> list[dict[str, Any]]:
        """Return a bounded retained trail of superseded reports."""
        return deepcopy(
            self._data.get("robots", {}).get(robot_id, {}).get("report_history", [])
        )

    async def _async_update_report[Result](
        self, robot_id: str, update: Callable[[dict[str, Any]], Result]
    ) -> Result:
        async with self._lock:
            candidate = deepcopy(self._data)
            robot = candidate.get("robots", {}).get(robot_id)
            if robot is None:
                raise ValueError("Firmware evidence is not available yet")
            result = update(robot)
            await self._store.async_save(candidate)
            self._data = candidate
        self._notify(robot_id)
        self._publish_report(robot_id)
        return result

    async def async_configure_investigator(self, robot_id: str, provider: str) -> None:
        """Select any investigator slug; existing leases become stale."""
        await self._async_update_report(
            robot_id, lambda robot: reports.configure_investigator(robot, provider)
        )

    async def async_claim_investigation(
        self,
        robot_id: str,
        report_id: str,
        evidence_revision: int,
        routing_revision: int,
        provider: str,
    ) -> dict[str, Any]:
        """Persist one expiring ownership receipt before returning its token."""
        token = secrets.token_urlsafe(24)
        return await self._async_update_report(
            robot_id,
            lambda robot: reports.claim_report(
                robot,
                report_id,
                evidence_revision,
                routing_revision,
                provider,
                token,
                dt_util.utcnow(),
            ),
        )

    async def async_complete_investigation(
        self,
        robot_id: str,
        report_id: str,
        evidence_revision: int,
        routing_revision: int,
        provider: str,
        token: str,
        disposition: str,
        summary: str,
        sources: list[str],
    ) -> None:
        """Store a bounded untrusted assessment, never robot capabilities."""
        await self._async_update_report(
            robot_id,
            lambda robot: reports.complete_report(
                robot,
                report_id,
                evidence_revision,
                routing_revision,
                provider,
                token,
                disposition,
                summary,
                sources,
                dt_util.utcnow(),
            ),
        )

    async def async_notification_action(
        self, robot_id: str, report_id: str, revision: int, action: str
    ) -> None:
        """Acknowledge or mark delivery only for the exact current report."""

        def update(robot: dict[str, Any]) -> None:
            report = robot.get("firmware_report") or {}
            if report.get("id") != report_id or report.get("revision") != revision:
                raise ValueError("This firmware notification has been superseded")
            if action not in ("acknowledge", "delivered", "recheck"):
                raise ValueError("Unknown firmware notification action")
            if action == "recheck":
                # The firmware watch owns bounded scans, including manual requests.
                now = dt_util.utcnow()
                last = dt_util.parse_datetime(report["last_checked_at"])
                assert last is not None
                due = max(now, last + reports.CONFIRMATION_INTERVAL)
                robot["next_firmware_scan_at"] = due.isoformat()
            else:
                key = (
                    "acknowledged_revision"
                    if action == "acknowledge"
                    else "delivered_revision"
                )
                report[key] = revision

        await self._async_update_report(robot_id, update)

    def summary(self, robot_id: str) -> dict[str, Any]:
        """Return a payload-free summary suitable for diagnostics."""
        robot = self._data.get("robots", {}).get(robot_id, {})
        snapshot = robot.get("snapshot") or {}
        comparison = robot.get("last_comparison") or {}
        # Investigator narratives and source URLs are administrator content.
        # Diagnostics and entity attributes expose only structured scan state.
        report = self.report(robot_id)
        report_summary: dict[str, Any] = {
            key: value
            for key in (
                "revision",
                "evidence_revision",
                "scan_count",
                "failed_endpoints",
                "reachable_endpoints",
                "endpoint_count",
                "delivered_revision",
                "acknowledged_revision",
            )
            if isinstance(value := report.get(key), int)
            and not isinstance(value, bool)
            and value >= 0
        }
        if report.get("scan_status") in ("complete", "incomplete"):
            report_summary["scan_status"] = report["scan_status"]
        if isinstance(report.get("attention_required"), bool):
            report_summary["attention_required"] = report["attention_required"]
        if report:
            report_summary["notification_pending"] = report["notification_pending"]
            report_id = report.get("id")
            if (
                isinstance(report_id, str)
                and len(report_id) == 24
                and all(character in "0123456789abcdef" for character in report_id)
            ):
                report_summary["id"] = report_id
            report_summary["firmware_version"] = report.get("firmware_version")
            report_summary["findings"] = []
            for finding in report["findings"]:
                if finding.get("kind") == "new_field":
                    report_summary["findings"].append({"kind": "new_field"})
                elif finding.get("kind") == "read_failure" and (
                    finding.get("status")
                    in ("first_observed", "observed_again", "recovered")
                    and isinstance(count := finding.get("observation_count"), int)
                    and not isinstance(count, bool)
                    and count >= 0
                ):
                    report_summary["findings"].append(
                        {
                            "kind": "read_failure",
                            "status": finding["status"],
                            "observation_count": count,
                        }
                    )
                    token = finding.get("notification_revision")
                    if (
                        isinstance(token, int)
                        and not isinstance(token, bool)
                        and token > 0
                    ):
                        report_summary["findings"][-1]["notification_revision"] = token
            status = report["investigation"].get("status")
            report_summary["investigation"] = {
                "status": status
                if status in ("pending", "claimed", "complete")
                else "pending"
            }
            disposition = report["investigation"].get("disposition")
            if status == "complete" and disposition in (
                "integration_opportunity",
                "compatibility_issue",
            ):
                report_summary["investigation"]["disposition"] = disposition
                token = report["investigation"].get("notification_revision")
                if isinstance(token, int) and not isinstance(token, bool) and token > 0:
                    report_summary["investigation"]["notification_revision"] = token
        return {
            "observed_version": robot.get("observed_version"),
            "observed_protocol": robot.get("observed_protocol"),
            "compatibility_status": robot.get("compatibility_status", "pending"),
            "analysis_version": snapshot.get("analysis_version"),
            "last_snapshot_at": snapshot.get("captured_at"),
            "snapshot_count": len(robot.get("history", [])),
            "endpoint_count": snapshot.get("endpoint_count"),
            "populated_endpoints": snapshot.get("populated_endpoints"),
            "empty_endpoints": snapshot.get("empty_endpoints"),
            "failed_endpoints": snapshot.get("failed_endpoints"),
            "structural_endpoints": snapshot.get("structural_endpoints"),
            "wire_shape_count": snapshot.get("wire_shape_count"),
            "changed_endpoints": comparison.get("changed_endpoints"),
            "content_changed_endpoints": comparison.get("content_changed_endpoints"),
            "wire_shape_changed_endpoints": comparison.get(
                "wire_shape_changed_endpoints"
            ),
            "new_wire_shape_count": comparison.get("new_wire_shape_count"),
            "wire_shape_candidate_endpoints": comparison.get(
                "wire_shape_candidate_endpoints", []
            ),
            "firmware_report_revision": self.report(robot_id).get("revision", 0),
            "firmware_report": report_summary,
        }

    def needs_snapshot(
        self,
        robot_id: str,
        version: str,
        protocol: int | None,
        *,
        context: str | None = None,
    ) -> bool:
        """Return whether this firmware/protocol pair lacks a completed snapshot."""
        if not isinstance(version, str) or not version.strip():
            return False
        snapshot = self._data.get("robots", {}).get(robot_id, {}).get("snapshot", {})
        robot = self._data.get("robots", {}).get(robot_id, {})
        return bool(
            robot.get("snapshot_pending")
            or robot.get("occurrence_pending")
            or snapshot.get("firmware_version") != version
            or (protocol is not None and snapshot.get("protocol_version") != protocol)
            or snapshot.get("analysis_version") != ANALYSIS_VERSION
            or reports.scan_due(
                self._data.get("robots", {}).get(robot_id, {}),
                dt_util.utcnow(),
                context,
            )
        )

    @callback
    def async_add_listener(
        self, robot_id: str, listener: Callable[[], None]
    ) -> Callable[[], None]:
        """Subscribe an entity to firmware observation changes."""
        listeners = self._listeners.setdefault(robot_id, set())
        listeners.add(listener)

        @callback
        def remove_listener() -> None:
            listeners.discard(listener)

        return remove_listener

    @staticmethod
    def issue_id(robot_id: str) -> str:
        """Return a stable non-identifying repair key."""
        digest = hashlib.sha256(robot_id.encode()).hexdigest()[:12]
        return f"firmware_changed_{digest}"

    @callback
    def _notify(self, robot_id: str) -> None:
        for listener in list(self._listeners.get(robot_id, set())):
            listener()


def _snapshot_identity_rejection(
    robot: Mapping[str, Any],
    current: Mapping[str, Any],
    occurrence_generation: int | None,
    current_generation: int,
) -> str | None:
    """Return why a snapshot cannot stand for the robot's observed release."""
    version = current.get("firmware_version")
    if not isinstance(version, str) or not version.strip():
        # Endpoint readings without a firmware identity cannot establish
        # release provenance or become the next release's baseline.
        return "firmware_version_unavailable"
    if occurrence_generation is None:
        occurrence_generation = current_generation
    if (
        not isinstance(occurrence_generation, int)
        or isinstance(occurrence_generation, bool)
        or occurrence_generation < 0
    ):
        return "snapshot_generation_invalid"
    if occurrence_generation != current_generation:
        return "snapshot_occurrence_superseded"
    observed_version = robot.get("observed_version")
    observed_protocol = robot.get("observed_protocol")
    if (
        isinstance(observed_version, str)
        and observed_version.strip()
        and observed_version != version
    ):
        return "snapshot_superseded"
    if (
        observed_version == version
        and observed_protocol is not None
        and current.get("protocol_version") is not None
        and current.get("protocol_version") != observed_protocol
    ):
        return "snapshot_superseded"
    return None


def _keep_observed_protocol(robot: Mapping[str, Any], current: dict[str, Any]) -> None:
    """Fill a snapshot's missing protocol from the release it was observed on."""
    observed_protocol = robot.get("observed_protocol")
    if (
        robot.get("observed_version") == current.get("firmware_version")
        and observed_protocol is not None
        and current.get("protocol_version") is None
    ):
        # A transiently absent protocol reading must not erase the
        # last authenticated identity or keep the release pending.
        current["protocol_version"] = observed_protocol


def _rolls_evidence_back(
    previous: Mapping[str, Any] | None, current: Mapping[str, Any], now: datetime
) -> bool:
    """Return whether a snapshot is dated ahead of now or behind the stored one."""
    current_is_future = reports.is_future_timestamp(current.get("captured_at"), now)
    previous_is_future = bool(
        previous and reports.is_future_timestamp(previous.get("captured_at"), now)
    )
    return bool(
        current_is_future
        or (
            previous
            and not previous_is_future
            and current.get("captured_at", "") < previous.get("captured_at", "")
        )
    )


def _store_snapshot(
    robot: dict[str, Any], current: dict[str, Any], now: datetime
) -> tuple[dict[str, Any], bool]:
    """Make a snapshot the robot's latest evidence.

    Returns its comparison with the release baseline and whether the
    firmware report changed.
    """
    history = robot.setdefault("history", [])
    observed = robot.get("observed_version") == current.get("firmware_version")
    baseline = reports.prepare_release(
        robot,
        current,
        force_new_occurrence=bool(observed and robot.get("occurrence_pending")),
    )
    release_comparison = _compare_snapshots(baseline, current)
    report_changed = reports.update_report(robot, current, now)
    robot["snapshot"] = current
    if observed:
        robot.pop("snapshot_pending", None)
        robot.pop("occurrence_pending", None)
    report = robot["firmware_report"]
    if report["failed_endpoints"]:
        robot["compatibility_status"] = (
            "regression" if report["attention_required"] else "pending"
        )
    elif not baseline:
        robot["compatibility_status"] = "baseline"
    else:
        robot["compatibility_status"] = "compatible"
    robot["last_comparison"] = {
        "changed_endpoints": len(release_comparison["changed_endpoints"]),
        "content_changed_endpoints": len(
            release_comparison["content_changed_endpoints"]
        ),
        "wire_shape_changed_endpoints": len(
            release_comparison["wire_shape_changed_endpoints"]
        ),
        "new_wire_shape_count": _new_wire_shape_count(release_comparison),
        "wire_shape_candidate_endpoints": release_comparison[
            "wire_shape_changed_endpoints"
        ],
    }
    history.append(current)
    del history[:-MAX_HISTORY]
    return release_comparison, report_changed


def _new_wire_shape_count(release_comparison: Mapping[str, Any]) -> int:
    """Count the wire shapes a release added across its endpoints."""
    return sum(len(shapes) for shapes in release_comparison["new_wire_shapes"].values())


def _analyzed_event(
    robot_id: str,
    robot: Mapping[str, Any],
    current: Mapping[str, Any],
    release_comparison: Mapping[str, Any],
) -> dict[str, Any]:
    """Build the event that announces a recorded snapshot's analysis."""
    return {
        "entry_id": robot_id,
        "firmware_version": current.get("firmware_version"),
        "protocol_version": current.get("protocol_version"),
        "compatibility_status": robot["compatibility_status"],
        "analysis_version": current.get("analysis_version"),
        "structural_endpoints": current.get("structural_endpoints"),
        "wire_shape_count": current.get("wire_shape_count"),
        "availability_changed_endpoints": len(release_comparison["changed_endpoints"]),
        "content_changed_endpoints": len(
            release_comparison["content_changed_endpoints"]
        ),
        "wire_shape_changed_endpoints": release_comparison[
            "wire_shape_changed_endpoints"
        ],
        "new_wire_shape_count": _new_wire_shape_count(release_comparison),
        "new_wire_shapes": release_comparison["new_wire_shapes"],
    }


def _compare_snapshots(
    previous: Mapping[str, Any] | None, current: Mapping[str, Any]
) -> dict[str, Any]:
    """Compare safe endpoint fingerprints without exposing payloads."""
    if previous is None:
        return {
            "baseline": True,
            "firmware_changed": False,
            "protocol_changed": False,
            "changed_endpoints": [],
            "content_changed_endpoints": [],
            "wire_shape_changed_endpoints": [],
            "new_wire_shapes": {},
        }
    previous_endpoints = {item["name"]: item for item in previous.get("endpoints", [])}
    current_endpoints = {item["name"]: item for item in current.get("endpoints", [])}
    names = previous_endpoints.keys() | current_endpoints.keys()
    availability_changed = sorted(
        name
        for name in names
        if _compatibility_signature(previous_endpoints.get(name))
        != _compatibility_signature(current_endpoints.get(name))
    )
    content_changed = sorted(
        name
        for name in names
        if previous_endpoints.get(name) != current_endpoints.get(name)
    )
    new_wire_shapes: dict[str, list[str]] = {}
    wire_shapes_comparable = previous.get(
        "analysis_version"
    ) is not None and previous.get("analysis_version") == current.get(
        "analysis_version"
    )
    for name in sorted(previous_endpoints.keys() & current_endpoints.keys()):
        if (
            not wire_shapes_comparable
            or name in WIRE_SHAPE_CANDIDATE_EXCLUDED_ENDPOINTS
        ):
            continue
        previous_shapes = _endpoint_wire_shapes(previous_endpoints[name])
        current_shapes = _endpoint_wire_shapes(current_endpoints[name])
        # An old snapshot or an opaque/non-protobuf payload establishes no
        # structural baseline. Never turn a checker upgrade into a candidate.
        if previous_shapes is None or current_shapes is None:
            continue
        added = sorted(
            path
            for path in current_shapes - previous_shapes
            if not reports.follows_use(name, path)
        )
        if added:
            new_wire_shapes[name] = added
    return {
        "baseline": False,
        "firmware_changed": _release_changed(
            previous.get("firmware_version"), current.get("firmware_version")
        ),
        "protocol_changed": _release_changed(
            previous.get("protocol_version"), current.get("protocol_version")
        ),
        "changed_endpoints": availability_changed,
        "content_changed_endpoints": content_changed,
        "wire_shape_changed_endpoints": sorted(new_wire_shapes),
        "new_wire_shapes": new_wire_shapes,
    }


def _release_changed(previous: object, current: object) -> bool:
    """Report a release change only when both readings are known.

    A version the robot could not report is missing information, not a new
    release.  Comparing it directly made a transient connection failure look
    like an OTA in both directions - once when the reading was lost and again
    when it returned - so an unknown reading never counts as a change.
    """
    if previous is None or current is None:
        return False
    return previous != current


def _endpoint_wire_shapes(endpoint: Mapping[str, Any]) -> frozenset[str] | None:
    """Return one endpoint's value-free shapes, or no comparable baseline."""
    shapes: set[str] = set()
    observed = False
    for entry in endpoint.get("entries", []):
        if not isinstance(entry, Mapping) or "wire_shape" not in entry:
            continue
        wire_shape_value = entry.get("wire_shape")
        if wire_shape_value is None:
            continue
        if not isinstance(wire_shape_value, list) or not all(
            isinstance(item, str) for item in wire_shape_value
        ):
            continue
        observed = True
        shapes.update(wire_shape_value)
    return frozenset(shapes) if observed else None


def _compatibility_signature(endpoint: Mapping[str, Any] | None) -> tuple[Any, ...]:
    """Return only transport-level fields that indicate compatibility drift.

    Populated and empty both mean the endpoint answered; whether it held data
    at sweep time depends on robot activity, not firmware capability.
    """
    if endpoint is None:
        return ()
    status = endpoint.get("status")
    if status in ("populated", "empty"):
        status = "reachable"
    return (
        endpoint.get("kind"),
        status,
        endpoint.get("error_type"),
    )


def snapshot_timestamp() -> str:
    """Return one normalized timestamp for a persisted snapshot."""
    return dt_util.utcnow().isoformat()


def fingerprint_entry(
    value: HermesCollectionEntry, *, endpoint_name: str | None = None
) -> dict[str, Any]:
    """Return irreversible metadata for one Hermes value."""
    shape = wire_shape(
        value.value,
        nested_message_paths=WIRE_SHAPE_NESTED_PATHS.get(endpoint_name or "", ()),
    )
    root_only = False
    if endpoint_name == "schedule_events" and shape is None:
        # A schedule can contain hundreds of per-room blocks. Retain bounded
        # outer fields when nested inspection exhausts its separate budget.
        shape = wire_shape(value.value)
        root_only = shape is not None
    fingerprint = {
        "key_size": len(value.key),
        "value_size": len(value.value),
        "key_sha256": hashlib.sha256(value.key).hexdigest(),
        "value_sha256": hashlib.sha256(value.value).hexdigest(),
        "wire_shape": list(shape) if shape is not None else None,
    }
    if root_only:
        fingerprint["wire_shape_root_only"] = True
    return fingerprint


async def _async_snapshot_endpoint(
    client: MaticHermesClient,
    endpoint: HermesEndpoint,
    semaphore: asyncio.Semaphore,
) -> dict[str, Any]:
    """Read one endpoint into a payload-free compatibility record."""
    try:
        async with semaphore:
            values = await client.async_inspect_endpoint(endpoint.name, limit=1)
    except MaticError as err:
        return {
            "name": endpoint.name,
            "kind": endpoint.kind,
            "sensitivity": endpoint.sensitivity,
            "status": "error",
            "error_type": type(err).__name__,
            "entries": [],
        }
    return {
        "name": endpoint.name,
        "kind": endpoint.kind,
        "sensitivity": endpoint.sensitivity,
        "status": "populated" if values else "empty",
        "entries": [
            fingerprint_entry(value, endpoint_name=endpoint.name) for value in values
        ],
    }


async def async_build_firmware_snapshot(session: RobotSession) -> dict[str, Any]:
    """Capture every known endpoint without retaining any payload bytes."""
    captured_at = snapshot_timestamp()
    semaphore = asyncio.Semaphore(4)
    endpoints = await asyncio.gather(
        *(
            _async_snapshot_endpoint(session.client, endpoint, semaphore)
            for endpoint in HERMES_ENDPOINTS
        )
    )
    telemetry = session.telemetry.value
    operational = session.state.value.operational
    firmware_version = telemetry.software_version or operational.software_version
    structural_endpoints = sum(
        any(entry.get("wire_shape") is not None for entry in endpoint["entries"])
        for endpoint in endpoints
    )
    wire_shape_count = sum(
        len(entry["wire_shape"])
        for endpoint in endpoints
        for entry in endpoint["entries"]
        if entry.get("wire_shape") is not None
    )
    return {
        "analysis_version": ANALYSIS_VERSION,
        "captured_at": captured_at,
        "firmware_version": firmware_version,
        "observation_context": operational.activity.value,
        "protocol_version": telemetry.protocol_version,
        "endpoint_count": len(endpoints),
        "populated_endpoints": sum(
            endpoint["status"] == "populated" for endpoint in endpoints
        ),
        "empty_endpoints": sum(endpoint["status"] == "empty" for endpoint in endpoints),
        "failed_endpoints": sum(
            endpoint["status"] == "error" for endpoint in endpoints
        ),
        "structural_endpoints": structural_endpoints,
        "wire_shape_count": wire_shape_count,
        "endpoints": endpoints,
    }
