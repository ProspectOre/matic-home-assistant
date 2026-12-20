"""Durable, named, room-aware cleaning plans for Matic robots."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import struct
from collections import Counter
from collections.abc import (
    AsyncIterator,
    Callable,
    Coroutine,
    Iterable,
    Iterator,
    Mapping,
    MutableMapping,
    Sequence,
)
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from copy import deepcopy
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta
from statistics import median
from time import monotonic
from typing import Any, Literal, TypeVar, cast, override
from uuid import UUID

from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.file import WriteError
from homeassistant.util.json import SerializationError

from .area_binding import (
    _MAX_PERSISTED_ROOM_FRAME_POINTS_PER_ROBOT,
    ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
    BOUNDED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
    HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
    MAP_BINDING_VERSION,
    SCOPED_MAP_BINDING_VERSION,
    SHAPE_ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
    AreaBindingStatus,
    _graft_legacy_room_frame_boundaries,
    _room_geometry_index,
    area_binding_status,
    binding_for_area,
    floor_plan_geometry_fingerprint,
    room_frame_point_count,
    total_room_frame_point_count,
)
from .area_geometry import GeometryTooComplex
from .cadence import (
    CoverageCadenceRequiresVacuumError,
    cadence_snapshot,
    normalize_cadence_policy,
)
from .cadence_accounting import (
    apply_verified_cadence as _apply_verified_cadence,
)
from .cadence_accounting import (
    validated_cadence_snapshot as _validated_cadence_snapshot,
)
from .cadence_accounting import (
    validated_cadence_snapshots as _validated_cadence_snapshots,
)
from .client.commands import CleaningMode, CoverageSetting
from .client.coverage_receipts import (
    CoverageReceipt,
    CoverageVerifier,
    coverage_floor_hash,
    coverage_region_hash,
    native_session_hash,
)
from .client.models import CleaningSessionRecord, FloorPlan, Room
from .completion_ledger import reset_progress as reset_completion_progress
from .const import (
    DATA_PLAN_MANAGER,
    DOMAIN,
    EVENT_PLAN_DOCKED,
    MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE,
    MAX_ROOM_SEQUENCE_SIZE,
)
from .coverage_accounting import (
    CoverageEvidence,
    async_confirm_completed_coverage,
    coverage_evidence_from_storage,
    verified_room_coverage,
)
from .native_cadence import import_native_cadence
from .native_completion import (
    RobotEnded,
    is_session_hash,
    match_single_room_completions,
)
from .native_completion import native_room_key as _native_room_key
from .room_identity import room_cadence_identity as room_cadence_identity
from .room_statistics import (
    NativeRoomStatistic,
    native_room_statistics_by_session,
    native_statistics_have_ambiguous_floor,
)

_LOGGER = logging.getLogger(__name__)
_MetadataResult = TypeVar("_MetadataResult")
_CommandAdmission = tuple[Literal["open", "managed_only", "closed"], int]
_OPEN_COMMAND_ADMISSION: _CommandAdmission = ("open", 0)


class _MetadataLockLease:
    """Track precisely which transaction locks are still owned by a worker."""

    def __init__(self) -> None:
        self._locks: list[asyncio.Lock] = []

    def add(self, lock: asyncio.Lock) -> None:
        self._locks.append(lock)

    def release(self, lock: asyncio.Lock) -> None:
        if lock in self._locks:
            self._locks.remove(lock)
            lock.release()

    def release_all(self) -> None:
        while self._locks:
            self._locks.pop().release()


STORAGE_VERSION = 1
STORAGE_MINOR_VERSION = 13
STORAGE_KEY = f"{DOMAIN}.plans"
PLAN_MOTION_TOKEN = "_matic_plan_run"
PLAN_FLOOR_TOKEN = "_matic_plan_floor"
PLAN_SESSION_ID = "_matic_plan_session"
PLAN_SESSION_REVISION = "_matic_plan_session_revision"
_PLAN_FLOOR_TOKEN_DOMAIN = b"matic-managed-plan-floor-v2\0"
DURATION_HISTORY_MAX_SAMPLES = 7
DURATION_CONFIDENCE_MIN_SAMPLES = 3
DURATION_PROFILE_KEYS = tuple(
    f"{mode}:{coverage}"
    for mode in ("vacuum", "mop", "vacuum_and_mop")
    for coverage in ("quick", "standard", "heavy_duty")
)
NATIVE_COMPLETION_DEDUP_MAX_KEYS = 64
MAX_SAVED_PLANS_PER_ROBOT = 256
MAX_LAST_MANAGED_RUN_ROOMS = 128
MANUAL_ROOM_SEQUENCE_PLAN_ID = "__matic_manual_room_sequence__"
ROTATION_FUTURE_TOLERANCE_SECONDS = 24 * 60 * 60
# Matic's native STOP is graceful: it can keep the current task alive for
# roughly ten minutes before returning to the dock.  Keep a small safety
# margin for both command fencing and late native-session reconciliation.
OEM_STOP_RECONCILIATION_SECONDS = 12 * 60
OEM_STOP_FENCE_SECONDS = OEM_STOP_RECONCILIATION_SECONDS
STOP_FENCE_EXPIRES_AT = "stop_fence_expires_at"
STOP_FENCE_RUN_ID = "stop_fence_run_id"

# These are the only terminal outcomes exposed for a managed run.  ``running``
# remains an internal in-flight marker; room history keeps its own evidence
# state and is never inferred from this run-level value.
RUN_OUTCOMES = (
    "completed",
    "stopped_docked",
    "recharge_suspended",
    "cancelled",
    "failed",
    "unverified",
)
RunOutcome = Literal[
    "completed",
    "stopped_docked",
    "recharge_suspended",
    "cancelled",
    "failed",
    "unverified",
]
RUN_PROVENANCE = ("automation", "user", "internal", "external_unknown")
RunProvenance = Literal["automation", "user", "internal", "external_unknown"]

_LEGACY_RUN_OUTCOMES: dict[str, RunOutcome] = {
    "partial": "unverified",
    "stopped": "cancelled",
    "interrupted": "unverified",
}


def normalize_run_outcome(value: str) -> RunOutcome:
    """Map older persisted labels into the explicit terminal vocabulary."""
    if value in RUN_OUTCOMES:
        return cast(RunOutcome, value)
    return _LEGACY_RUN_OUTCOMES.get(value, "unverified")


def normalize_run_provenance(value: str | None) -> RunProvenance:
    """Keep provenance bounded and free of account identifiers."""
    if value in RUN_PROVENANCE:
        return cast(RunProvenance, value)
    return "external_unknown"


def public_managed_run_summary(value: Any) -> dict[str, Any] | None:
    """Return public run status without plan-scoped room-evidence internals."""
    if not isinstance(value, Mapping):
        return None
    summary = dict(value)
    for key in (
        "recovery_checkpoint",
        "room_roster",
        "room_roster_complete",
        "completed_room_ids",
    ):
        summary.pop(key, None)
    return summary


def public_plan_history(value: Any) -> dict[str, Any]:
    """Hide plan-scoped run evidence from the broad history sensor payload."""
    if not isinstance(value, Mapping):
        return {}
    history = deepcopy(dict(value))
    for rotation in history.values():
        if isinstance(rotation, dict):
            rotation.pop("last_managed_run", None)
    return history


class SavedPlanLimitError(HomeAssistantError):
    """Raised when a robot already has the maximum saved plans."""


class MetadataAdmissionClosedError(HomeAssistantError):
    """Raised when a user metadata write reaches an unloading robot."""


class AreaFramePointLimitError(ValueError):
    """Raised when saved area room-frame snapshots exceed storage capacity."""


class AreaSavePreconditionError(ValueError):
    """Raised when an area save's identity or map precondition changed."""

    def __init__(self, *, not_found: bool = False) -> None:
        super().__init__("saved-area precondition changed before commit")
        self.not_found = not_found


class RoomSequenceLimitError(ValueError):
    """Raised when a cleaning definition exceeds the supported room count."""


class PlanDisabledError(ValueError):
    """Raised when a run names a plan that is turned off."""


class EmptyPlanError(ValueError):
    """Raised when a run names a plan without rooms."""


class DuplicateRoomError(ValueError):
    """Raised when one cleaning definition names the same room twice."""


class CadenceBindingError(ValueError):
    """Raised when active shared cadence lacks a verified map binding."""


class SharedRoomScheduleStaleError(ValueError):
    """Raised when the confirmation no longer describes this schedule."""


class SharedRoomScheduleMapChangedError(ValueError):
    """Raised when this schedule is not bound to the current room map."""


class SharedRoomScheduleLockedError(ValueError):
    """Raised when a run or cadence mutation owns this shared room schedule."""


class PlanRoomMissingError(ValueError):
    """Raised when a plan names rooms the robot's current map no longer has."""

    def __init__(self, room_ids: Sequence[str]) -> None:
        super().__init__("plan rooms are not on the current map")
        self.room_ids = tuple(room_ids)


class PlanAreaMissingError(ValueError):
    """Raised when a plan names a saved custom area that no longer exists."""


class PlanAreaMapChangedError(ValueError):
    """Raised when a plan's custom area is not bound to the current map."""


class DuplicatePlanAreaError(ValueError):
    """Raised when one plan names the same custom area twice."""


class PlanAreaLimitError(RoomSequenceLimitError):
    """Raised when a plan names more custom areas than it can hold."""


class AreaInUseError(ValueError):
    """Raised when deleting an area would leave a plan with nothing to clean."""

    def __init__(self, plan_names: Sequence[str]) -> None:
        super().__init__("custom area is the only entry of a plan")
        self.plan_names = tuple(plan_names)


@dataclass(frozen=True, slots=True)
class _StopFence:
    """One live native STOP fence and the identity of its accepted command."""

    deadline: float
    token: int


@dataclass(frozen=True, slots=True)
class _PreparedRunReservation:
    """Freeze every policy that governs one queued managed run."""

    plan_id: str
    run_id: str
    rooms: Mapping[str, tuple[str, str | None]]
    shared_schedule_rooms: frozenset[str]
    finish_current_room: bool
    finish_current_room_threshold: int


@dataclass(frozen=True, slots=True)
class _CadenceMutation:
    """Describe the persisted cadence rows currently being written."""

    plan_id: str
    plan_room_ids: frozenset[str]
    shared_room_ids: frozenset[str]
    deletes_plan: bool = False


@dataclass(frozen=True, slots=True)
class CleaningRoom:
    """One mapped room and its saved cleaning preferences."""

    room_id: str
    name: str
    cleaning_mode: str
    coverage_setting: str


def effective_room_settings(room: CleaningRoom) -> tuple[str, str]:
    """Return settings that affect the goals emitted for one room.

    Mop goals always use the standard goal setting; retain the stored value on
    ``CleaningRoom`` while excluding that unused vacuum preference from
    mission grouping and mixed-dispatch decisions.
    """
    return (
        room.cleaning_mode,
        CoverageSetting.STANDARD.value
        if room.cleaning_mode == CleaningMode.MOP.value
        else room.coverage_setting,
    )


_ROOM_ENTRY_KEYS = frozenset({"kind", "room_id"})
_AREA_ENTRY_KEYS = frozenset({"kind", "area_id", "cleaning_mode", "coverage_setting"})
_CLEANING_MODES = frozenset(mode.value for mode in CleaningMode)
_COVERAGE_SETTINGS = frozenset(setting.value for setting in CoverageSetting)


def _plan_room_ids(rooms: object) -> list[str]:
    """Return the stable IDs of a stored plan's well-formed room settings."""
    if not isinstance(rooms, list):
        return []
    return [
        str(room["room_id"])
        for room in rooms
        if isinstance(room, Mapping) and room.get("room_id")
    ]


def _validated_entries(raw: object) -> list[dict[str, Any]]:
    """Copy typed plan entries, rejecting unknown kinds and stray fields."""
    if not isinstance(raw, list):
        raise ValueError("plan entries are invalid")
    entries: list[dict[str, Any]] = []
    for item in raw:
        kind = item.get("kind") if isinstance(item, Mapping) else None
        if kind == "room" and set(item) == _ROOM_ENTRY_KEYS:
            room_id = item["room_id"]
            if isinstance(room_id, str) and room_id:
                entries.append({"kind": "room", "room_id": room_id})
                continue
        if kind == "area" and set(item) == _AREA_ENTRY_KEYS:
            area_id = item["area_id"]
            if (
                isinstance(area_id, str)
                and area_id
                and item["cleaning_mode"] in _CLEANING_MODES
                and item["coverage_setting"] in _COVERAGE_SETTINGS
            ):
                entries.append(
                    {
                        "kind": "area",
                        "area_id": area_id,
                        "cleaning_mode": item["cleaning_mode"],
                        "coverage_setting": item["coverage_setting"],
                    }
                )
                continue
        raise ValueError("plan entries are invalid")
    return entries


def plan_entries(plan: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Return a plan's ordered room and custom-area entries.

    ``rooms`` keeps every room's settings and cadence exactly as before areas
    existed; ``entries`` owns the order and each area's settings. The room
    references in ``entries`` must name the stored rooms in the same order.
    """
    room_ids = _plan_room_ids(plan.get("rooms", []))
    raw = plan.get("entries")
    if raw is None:
        return [{"kind": "room", "room_id": room_id} for room_id in room_ids]
    entries = _validated_entries(raw)
    if [entry["room_id"] for entry in entries if entry["kind"] == "room"] != room_ids:
        raise ValueError("plan entries do not match its rooms")
    return entries


def _stored_entries(plan: object) -> list[Mapping[str, Any]]:
    """Read stored entries leniently for cleanup that must never fail."""
    entries = plan.get("entries") if isinstance(plan, Mapping) else None
    if not isinstance(entries, list):
        return []
    return [entry for entry in entries if isinstance(entry, Mapping)]


def plan_area_fingerprint(area: Mapping[str, Any]) -> str:
    """Fingerprint the saved geometry and map binding one area entry runs."""
    payload = {
        "circles": area.get("circles"),
        "map_binding": area.get("map_binding"),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(b"matic-plan-area-v1\0" + encoded).hexdigest()


def entry_mission_boundaries(
    entries: Sequence[Mapping[str, Any]], *, single_room_missions: bool = False
) -> list[int]:
    """Return entry offsets where a run must start a new robot mission.

    Rooms and drawn areas cannot share one native mission: each area is its
    own leg. With Smart Stop enabled, every room also gets its own mission.
    """
    boundaries: list[int] = []
    offset = 0
    rooms: list[CleaningRoom] = []

    def close_rooms() -> None:
        nonlocal offset
        for group in leg_groups(
            rooms,
            mixed_settings=True,
            single_room_missions=single_room_missions,
        ):
            offset += len(group)
            boundaries.append(offset)
        rooms.clear()

    for entry in entries:
        if entry.get("kind") == "area":
            close_rooms()
            offset += 1
            boundaries.append(offset)
            continue
        rooms.append(
            CleaningRoom(
                str(entry["room_id"]),
                str(entry["name"]),
                str(entry["cleaning_mode"]),
                str(entry["coverage_setting"]),
            )
        )
    close_rooms()
    return boundaries[:-1]


@dataclass(frozen=True, slots=True)
class AreaLeg:
    """One saved custom area in a plan run: always a native mission of its own.

    ``fingerprint`` is the area's geometry and map binding when the run was
    prepared; the area is checked against it again just before dispatch.
    """

    area_id: str
    name: str
    cleaning_mode: str
    coverage_setting: str
    fingerprint: str


type PlanLeg = list[CleaningRoom] | AreaLeg

_RUN_AREA_ENTRY_KEYS = frozenset(
    {"kind", "area_id", "name", "cleaning_mode", "coverage_setting", "fingerprint"}
)


def run_entries(preview_entries: object) -> list[dict[str, str]] | None:
    """Return the run-order entries a checkpoint keeps for a plan with areas.

    A plan without areas keeps its legacy checkpoint exactly (``None``): its
    legs are ``leg_groups`` of the rooms alone.
    """
    if not isinstance(preview_entries, list) or not any(
        isinstance(entry, Mapping) and entry.get("kind") == "area"
        for entry in preview_entries
    ):
        return None
    return [
        {
            "kind": "area",
            "area_id": str(entry["area_id"]),
            "name": str(entry["name"]),
            "cleaning_mode": str(entry["cleaning_mode"]),
            "coverage_setting": str(entry["coverage_setting"]),
            "fingerprint": str(entry["binding_fingerprint"]),
        }
        if entry["kind"] == "area"
        else {"kind": "room", "room_id": str(entry["room_id"])}
        for entry in preview_entries
    ]


def plan_legs(
    rooms: Sequence[CleaningRoom],
    entries: object,
    *,
    mixed_settings: bool = False,
    preserve_legacy_settings: bool = False,
    single_room_missions: bool = False,
) -> list[PlanLeg]:
    """Split a run into its native missions, in entry order.

    Without area entries this is ``leg_groups``. Each area is a leg of its
    own, and the rooms between two areas group as ``leg_groups`` would. The
    room entries must name ``rooms`` in the same order.
    """
    if entries is None:
        return list(
            leg_groups(
                rooms,
                mixed_settings=mixed_settings,
                preserve_legacy_settings=preserve_legacy_settings,
                single_room_missions=single_room_missions,
            )
        )
    if not isinstance(entries, list):
        raise ValueError("run entries are invalid")
    legs: list[PlanLeg] = []
    pending: list[CleaningRoom] = []
    position = 0

    def close_rooms() -> None:
        legs.extend(
            leg_groups(
                pending,
                mixed_settings=mixed_settings,
                preserve_legacy_settings=preserve_legacy_settings,
                single_room_missions=single_room_missions,
            )
        )
        pending.clear()

    for entry in entries:
        kind = entry.get("kind") if isinstance(entry, Mapping) else None
        if kind == "room":
            if position >= len(rooms) or rooms[position].room_id != entry.get(
                "room_id"
            ):
                raise ValueError("run entries do not match its rooms")
            pending.append(rooms[position])
            position += 1
            continue
        if (
            kind == "area"
            and set(entry) == _RUN_AREA_ENTRY_KEYS
            and all(
                isinstance(entry[key], str) and entry[key]
                for key in _RUN_AREA_ENTRY_KEYS
            )
            and entry["cleaning_mode"] in _CLEANING_MODES
            and entry["coverage_setting"] in _COVERAGE_SETTINGS
            and len(entry["fingerprint"]) == 64
        ):
            close_rooms()
            legs.append(
                AreaLeg(
                    entry["area_id"],
                    entry["name"],
                    entry["cleaning_mode"],
                    entry["coverage_setting"],
                    entry["fingerprint"],
                )
            )
            continue
        raise ValueError("run entries are invalid")
    if position != len(rooms):
        raise ValueError("run entries do not match its rooms")
    close_rooms()
    return legs


def _dispatching_room_leg(checkpoint: Mapping[str, Any]) -> bool:
    """Whether the checkpoint's current leg is rooms, the only mixed dispatch."""
    index = checkpoint.get("leg_index")
    if checkpoint.get("entries") is None:
        # Without areas every room shares the one mixed first leg.
        return index == 0
    try:
        legs = checkpoint_legs(checkpoint)
    except KeyError, TypeError, ValueError:
        return False
    return (
        type(index) is int and 0 <= index < len(legs) and isinstance(legs[index], list)
    )


def checkpoint_legs(checkpoint: Mapping[str, Any]) -> list[PlanLeg]:
    """Rebuild a durable run's legs from its checkpoint."""
    return plan_legs(
        [CleaningRoom(**room) for room in checkpoint["rooms"]],
        checkpoint.get("entries"),
        mixed_settings=checkpoint.get("mixed_settings") is True,
        preserve_legacy_settings=checkpoint.get("mixed_settings") is not True,
        single_room_missions=checkpoint.get("single_room_missions") is True,
    )


@dataclass(frozen=True, slots=True)
class _RotationCandidate:
    """One room or area's trusted rotation key and selection metadata."""

    index: int
    room: CleaningRoom | AreaLeg
    effective_timestamp: float | None
    effective_value: str | None
    source: str | None
    last_result: str | None
    last_completion: str | None
    completion_basis: str | None = None


def plan_floor_token(floor_plan: FloorPlan) -> str:
    """Bind native room commands to floor and room identities, not render geometry.

    Normal coverage sends mission, partition and room IDs, never boundaries.
    Geometry refinement must not invalidate those targets between plan legs or
    while waiting for the command lock. Coordinate-based custom areas use their
    separate local-geometry binding and must not use this token.
    """
    digest = hashlib.sha256(_PLAN_FLOOR_TOKEN_DOMAIN)

    def add(value: bytes) -> None:
        digest.update(struct.pack(">I", len(value)))
        digest.update(value)

    digest.update(struct.pack(">q", floor_plan.mission_id))
    add(floor_plan.partition_id_wire)
    add(floor_plan.partition_protocol_id.encode())
    room_identities = sorted(
        (
            room.id_wire,
            room.protocol_id.encode(),
            room.id.encode(),
        )
        for room in floor_plan.rooms
    )
    digest.update(struct.pack(">I", len(room_identities)))
    for id_wire, protocol_id, room_id in room_identities:
        add(id_wire)
        add(protocol_id)
        add(room_id)
    return digest.hexdigest()


def leg_groups(
    rooms: Sequence[CleaningRoom],
    *,
    mixed_settings: bool = False,
    preserve_legacy_settings: bool = False,
    single_room_missions: bool = False,
) -> list[list[CleaningRoom]]:
    """Group consecutive rooms that can share one native mission.

    Per-room goals keep effective settings transitions inside one native
    mission. Firmware owns any required resource servicing. Old checkpoints
    retain their original stored-setting boundaries during restart recovery.
    """

    def group_key(room: CleaningRoom) -> tuple[str, str]:
        if preserve_legacy_settings:
            return room.cleaning_mode, room.coverage_setting
        return effective_room_settings(room)

    groups: list[list[CleaningRoom]] = []
    for room in rooms:
        if single_room_missions:
            groups.append([room])
            continue
        previous = groups[-1][-1] if groups else None
        if previous is not None and (
            mixed_settings or group_key(previous) == group_key(room)
        ):
            groups[-1].append(room)
        else:
            groups.append([room])
    return groups


@dataclass(frozen=True, slots=True)
class PlanStopDecision:
    """How an active managed plan should respond to a stop request."""

    behavior: Literal["not_running", "immediate", "after_room"]
    estimated_progress: int | None = None
    threshold: int | None = None


@dataclass(frozen=True, slots=True)
class AreaBindingUpgradeResult:
    """Outcome of one legacy-area migration attempt."""

    upgraded: int
    pending: bool


class ManagedMotionReplacedError(HomeAssistantError):
    """A newer command superseded a managed plan command."""


def _is_manual_room_sequence_plan_id(plan_id: object) -> bool:
    """Identify the private namespace used by unsaved Map Studio runs."""
    return isinstance(plan_id, str) and (
        plan_id == MANUAL_ROOM_SEQUENCE_PLAN_ID
        or plan_id.startswith(f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_")
    )


def _next_manual_room_sequence_plan_id(
    plans: Mapping[str, Any], reserved_ids: Iterable[str] = ()
) -> str:
    """Choose an internal ID that cannot shadow a saved plan or live reservation."""
    unavailable = set(plans) | set(reserved_ids)
    suffix = 0
    while True:
        candidate = (
            MANUAL_ROOM_SEQUENCE_PLAN_ID
            if suffix == 0
            else f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_{suffix}"
        )
        if candidate not in unavailable:
            return candidate
        suffix += 1


def _move_legacy_manual_rotation(
    robot: dict[str, Any], run_id: str, manual_plan_id: str
) -> None:
    """Move only rotation rows owned by one legacy manual run."""
    rotations = robot.get("rotations")
    if not isinstance(rotations, dict):
        return
    legacy = rotations.get("quick_clean")
    if not isinstance(legacy, dict):
        return
    legacy_rooms = legacy.get("rooms")
    if not isinstance(legacy_rooms, dict):
        return
    owned_rooms = [
        (room_id, record)
        for room_id, record in legacy_rooms.items()
        if isinstance(record, dict) and record.get("run_id") == run_id
    ]
    if not owned_rooms:
        return
    target = rotations.get(manual_plan_id)
    if not isinstance(target, dict):
        target = {"rooms": {}}
        rotations[manual_plan_id] = target
    target_rooms = target.get("rooms")
    if not isinstance(target_rooms, dict):
        target_rooms = {}
        target["rooms"] = target_rooms
    for room_id, record in owned_rooms:
        existing = target_rooms.get(room_id)
        if not isinstance(existing, dict):
            target_rooms[room_id] = record
        else:
            source_time = _latest_timestamp_value(
                record.get("last_opportunity"), record.get("last_completed")
            )
            target_time = _latest_timestamp_value(
                existing.get("last_opportunity"), existing.get("last_completed")
            )
            source_is_newer = target_time is None or (
                source_time is not None and source_time[0] > target_time[0]
            )
            selected = record if source_is_newer else existing
            source_completion = _latest_timestamp_value(record.get("last_completed"))
            target_completion = _latest_timestamp_value(existing.get("last_completed"))
            newest_completion: tuple[float, str] | None = None
            completion_duration: int | float | None = None
            source_duration = _valid_duration_seconds(
                record.get("last_duration_seconds")
            )
            target_duration = _valid_duration_seconds(
                existing.get("last_duration_seconds")
            )
            source_completion_wins = source_completion is not None and (
                target_completion is None
                or source_completion[0] > target_completion[0]
                or (
                    source_completion[0] == target_completion[0]
                    and (source_duration is not None or target_duration is None)
                )
            )
            if source_completion_wins:
                # Equal instants permit either row's duration; prefer source
                # deterministically when both durations are valid.
                newest_completion = source_completion
                completion_duration = source_duration
            elif target_completion is not None:
                newest_completion = target_completion
                completion_duration = target_duration
            if newest_completion is not None:
                # Row ownership describes the latest run and must keep its
                # run_id/result pair. Completion time is an independent
                # aggregate: a newer failed/manual attempt can own the row
                # while the other row still has the latest verified completion.
                # Keep only duration evidence attached to that completion;
                # do not merge duration history or counts without run provenance.
                selected["last_completed"] = newest_completion[1]
                if completion_duration is not None:
                    selected["last_duration_seconds"] = completion_duration
                else:
                    selected.pop("last_duration_seconds", None)
            target_rooms[room_id] = selected
        legacy_rooms.pop(room_id, None)


def _valid_duration_seconds(value: object) -> int | float | None:
    """Return positive finite duration evidence in seconds."""
    if (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and (isinstance(value, int) or math.isfinite(value))
        and value > 0
    ):
        return value
    return None


def _quarantine_legacy_manual_cadence(robot: dict[str, Any]) -> None:
    """Preserve, but stop trusting, private progress for the legacy ID collision."""
    plans = robot.get("plans")
    quick_clean = plans.get("quick_clean") if isinstance(plans, Mapping) else None
    plan_rooms = quick_clean.get("rooms") if isinstance(quick_clean, Mapping) else None
    if not isinstance(plan_rooms, list):
        return
    cadence_by_room: dict[str, Mapping[str, Any]] = {}
    for room in plan_rooms:
        if not isinstance(room, Mapping) or not isinstance(room.get("room_id"), str):
            continue
        policy = room.get("cadence")
        if not isinstance(policy, Mapping) or policy.get("scope", "plan") == "shared":
            continue
        cadence_by_room[room["room_id"]] = policy
    if not cadence_by_room:
        return
    all_progress = robot.get("plan_room_cadence")
    if not isinstance(all_progress, dict):
        all_progress = {}
        robot["plan_room_cadence"] = all_progress
    progress_by_room = all_progress.get("quick_clean")
    if not isinstance(progress_by_room, dict):
        progress_by_room = {}
        all_progress["quick_clean"] = progress_by_room
    for room_id, policy in cadence_by_room.items():
        modes = [
            mode
            for mode, field in (
                ("mop", "mop_every_n"),
                ("coverage", "coverage_every_n"),
            )
            if isinstance(policy.get(field), int)
            and not isinstance(policy.get(field), bool)
            and 1 <= policy[field] <= 100
        ]
        if not modes:
            continue
        record = progress_by_room.get(room_id)
        if not isinstance(record, dict):
            record = {}
            progress_by_room[room_id] = record
        existing = record.get("unverified_modes")
        unverified = (
            {
                mode
                for mode in existing
                if isinstance(mode, str) and mode in ("mop", "coverage")
            }
            if isinstance(existing, list)
            else set()
        )
        record["unverified_modes"] = [
            mode for mode in ("mop", "coverage") if mode in unverified | set(modes)
        ]


def _unverified_cadence_modes(record: object, policy: Mapping[str, Any]) -> list[str]:
    """Return active cadence modes whose persisted progress needs owner reset."""
    raw_modes = record.get("unverified_modes") if isinstance(record, Mapping) else None
    if not isinstance(raw_modes, list):
        return []
    stored = {
        mode
        for mode in raw_modes
        if isinstance(mode, str) and mode in ("mop", "coverage")
    }
    return [
        mode
        for mode, field in (("mop", "mop_every_n"), ("coverage", "coverage_every_n"))
        if mode in stored and policy.get(field) is not None
    ]


def _migrate_legacy_manual_room_run(robot: dict[str, Any]) -> bool:
    """Isolate a persisted pre-0.5 room run from saved Quick Clean policy."""
    run = robot.get("last_run")
    if (
        not isinstance(run, dict)
        or run.get("plan_id") != "quick_clean"
        or run.get("service") != "clean_room_sequence"
    ):
        return False
    run_id = run.get("run_id")
    if not isinstance(run_id, str) or not run_id:
        return False

    raw_plans = robot.get("plans")
    plans = raw_plans if isinstance(raw_plans, Mapping) else {}
    plan_id = _next_manual_room_sequence_plan_id(plans)
    _move_legacy_manual_rotation(robot, run_id, plan_id)
    run["plan_id"] = plan_id
    run["plan_name"] = "Map Studio room clean"

    checkpoint = run.get("recovery_checkpoint")
    if isinstance(checkpoint, dict):
        checkpoint_data = checkpoint.get("data")
        if (
            isinstance(checkpoint_data, dict)
            and checkpoint_data.get("plan_id") == "quick_clean"
        ):
            checkpoint_data["plan_id"] = plan_id
        snapshots = _validated_cadence_snapshots(checkpoint.get("cadence_by_room"))
        shared_snapshots = {
            room_id: snapshot
            for room_id, snapshot in (snapshots or {}).items()
            if snapshot.get("scope") == "shared"
        }
        if shared_snapshots:
            checkpoint["cadence_by_room"] = shared_snapshots
        else:
            checkpoint.pop("cadence_by_room", None)

    active = robot.get("active_plan")
    if (
        isinstance(active, dict)
        and active.get("run_id") == run_id
        and active.get("plan_id") == "quick_clean"
    ):
        active["plan_id"] = plan_id
        active["plan_name"] = "Map Studio room clean"

    raw_pending = robot.get("pending_native_reconciliation")
    pending = _validated_native_reconciliation(raw_pending)
    if (
        pending is not None
        and pending.get("run_id") == run_id
        and pending.get("plan_id") == "quick_clean"
    ):
        old_key = _native_reconciliation_key(pending)
        pending["plan_id"] = plan_id
        cadence_state = pending.get("cadence_state")
        if (
            not isinstance(cadence_state, Mapping)
            or cadence_state.get("scope") != "shared"
        ):
            pending.pop("cadence_state", None)
        new_key = _native_reconciliation_key(pending)
        robot["pending_native_reconciliation"] = pending
        dedup = robot.get("native_completion_dedup")
        if isinstance(dedup, list) and old_key in dedup:
            robot["native_completion_dedup"] = [
                new_key if key == old_key else key for key in dedup
            ]
    return True


def _stamp_plan_entries(robot: dict[str, Any]) -> None:
    """Record every existing plan's rooms as its ordered room entries.

    One-way: an older build fails closed on this minor version instead of
    running a plan whose custom areas it cannot see.
    """
    plans = robot.get("plans")
    if not isinstance(plans, dict):
        return
    for plan in plans.values():
        if isinstance(plan, dict) and "entries" not in plan:
            plan["entries"] = [
                {"kind": "room", "room_id": room_id}
                for room_id in _plan_room_ids(plan.get("rooms"))
            ]


class _CleaningPlanStore(Store[dict[str, Any]]):
    """Private plan storage with fail-closed schema migrations."""

    @override
    async def _async_write_data(self, data: dict[str, Any]) -> None:
        """Make failed writes visible to the caller's accounting rollback."""
        try:
            await super()._async_write_data(data)
        except SerializationError, WriteError:
            # Store otherwise logs these errors and returns a successful await.
            # Keep its atomic writer and locks, but do not acknowledge a failed
            # commit or expose serialization payloads in a service error.
            raise HomeAssistantError("Cleaning plan state could not be saved") from None

    @override
    async def _async_migrate_func(
        self,
        old_major_version: int,
        old_minor_version: int,
        old_data: dict[str, Any],
    ) -> dict[str, Any]:
        """Migrate local planning state without inventing completion history."""
        if old_major_version != STORAGE_VERSION:
            raise ValueError(f"unsupported plan storage version {old_major_version}")
        if old_minor_version > STORAGE_MINOR_VERSION:
            raise ValueError(
                f"unsupported plan storage minor version {old_minor_version}"
            )
        robots = old_data.get("robots")
        if isinstance(robots, dict):
            for robot in robots.values():
                if not isinstance(robot, dict):
                    continue
                if old_minor_version < 2:
                    areas = robot.get("areas")
                    if isinstance(areas, dict):
                        for area in areas.values():
                            if isinstance(area, dict):
                                area.setdefault("schema_version", 0)
                if old_minor_version < 3:
                    rotations = robot.get("rotations")
                    if isinstance(rotations, dict):
                        for rotation in rotations.values():
                            if not isinstance(rotation, dict):
                                continue
                            room_records = rotation.get("rooms")
                            if isinstance(room_records, dict):
                                for record in room_records.values():
                                    _migrate_room_opportunity(record)
                    rooms = robot.get("rooms")
                    if isinstance(rooms, dict):
                        for record in rooms.values():
                            _migrate_room_opportunity(record)
                if old_minor_version < 5:
                    robot.setdefault("last_run", None)
                if old_minor_version < 6:
                    robot.setdefault("shared_room_cadence", {})
                if old_minor_version < 7:
                    robot.setdefault("plan_room_cadence", {})
                if old_minor_version < 8:
                    robot.setdefault("native_completion_dedup", [])
                if old_minor_version < 9:
                    _migrate_legacy_manual_room_run(robot)
                if old_minor_version < 10:
                    _quarantine_legacy_manual_cadence(robot)
                    run = robot.get("last_run")
                    if (
                        isinstance(run, Mapping)
                        and run.get("service") == "clean_room_sequence"
                        and _is_manual_room_sequence_plan_id(run.get("plan_id"))
                        and isinstance(run.get("run_id"), str)
                    ):
                        _move_legacy_manual_rotation(
                            robot, run["run_id"], run["plan_id"]
                        )
                if old_minor_version < 11:
                    _stamp_plan_entries(robot)
                if old_minor_version < 12:
                    rotations = robot.get("rotations")
                    if isinstance(rotations, dict):
                        for rotation in rotations.values():
                            if not isinstance(rotation, dict):
                                continue
                            records = rotation.get("rooms")
                            if isinstance(records, dict):
                                for record in records.values():
                                    if isinstance(record, dict):
                                        _normalize_duration_profiles(record)
        return old_data


class CleaningPlanManager:
    """Persist room-native plans, outcomes, selection, and recovery state."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store = _CleaningPlanStore(
            hass,
            STORAGE_VERSION,
            STORAGE_KEY,
            private=True,
            minor_version=STORAGE_MINOR_VERSION,
        )
        self._data: dict[str, Any] = self._empty_data()
        self._listeners: dict[str, set[Callable[[], None]]] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._native_history_locks: dict[str, asyncio.Lock] = {}
        self._state_locks: dict[str, asyncio.Lock] = {}
        self._plan_write_locks: dict[str, asyncio.Lock] = {}
        self._store_lock = asyncio.Lock()
        self._cancel_events: dict[str, asyncio.Event] = {}
        self._finish_room_events: dict[str, asyncio.Event] = {}
        self._command_locks: dict[str, asyncio.Lock] = {}
        self._motion_generations: dict[str, int] = {}
        self._stop_request_generations: dict[str, int] = {}
        self._managed_motion: dict[str, int] = {}
        self._stop_dispatch_reservations: dict[str, tuple[int, int]] = {}
        self._run_tasks: dict[str, asyncio.Task[None]] = {}
        self._reconciliation_tasks: dict[str, set[asyncio.Task[None]]] = {}
        self._dock_reconciliation_tasks: dict[str, set[asyncio.Task[None]]] = {}
        self._dock_reconciliation_run_ids: dict[
            str, dict[asyncio.Task[None], str | None]
        ] = {}
        self._dock_scope_cleanups: dict[
            str,
            dict[
                str,
                tuple[Callable[[str | None], None], Callable[[], str | None] | None],
            ],
        ] = {}
        self._native_history_saves: dict[str, set[asyncio.Event]] = {}
        self._metadata_persistence_tasks: dict[str, set[asyncio.Task[Any]]] = {}
        self._metadata_admissions: dict[str, int] = {}
        self._metadata_admission_idle: dict[str, asyncio.Event] = {}
        self._metadata_admission_closed: set[str] = set()
        self._command_admission: dict[str, _CommandAdmission] = {}
        self._reconciliation_removal_pending: set[str] = set()
        self._removed_robots: set[str] = set()
        self._robot_generations: dict[str, int] = {}
        self._cancellation_reasons: dict[str, str] = {}
        self._managed_stop_dispatch: ContextVar[
            tuple[str, int | None, int | None] | None
        ] = ContextVar(f"matic_managed_stop_dispatch_{id(self)}", default=None)
        self._stop_fences: dict[str, _StopFence] = {}
        self._stop_fence_sequence = 0
        self._prepared_runs: dict[str, _PreparedRunReservation] = {}
        self._pending_cadence_mutations: dict[str, dict[object, _CadenceMutation]] = {}
        self._manual_room_sequence_reservations: dict[str, set[str]] = {}

    @staticmethod
    def _empty_data() -> dict[str, Any]:
        return {"robots": {}}

    async def async_load(self) -> None:
        """Load current room-native state and recover interrupted work."""
        stored = await self._store.async_load()
        self._data = stored if isinstance(stored, dict) else self._empty_data()

        recovered = stored is not None and not isinstance(stored, dict)
        robots = self._data.get("robots")
        if not isinstance(robots, dict):
            robots = {}
            self._data["robots"] = robots
            recovered = True
        for serial_number, robot in tuple(robots.items()):
            if not isinstance(robot, dict):
                robots.pop(serial_number)
                recovered = True
                continue
            recovered = self._normalize_robot(robot) or recovered
            last_run = robot.get("last_run")
            if isinstance(last_run, dict) and last_run.get("outcome") == "running":
                if not isinstance(last_run.get("recovery_checkpoint"), dict):
                    recovered_at = dt_util.utcnow().isoformat()
                    last_run.update(
                        {
                            "outcome": "unverified",
                            "reason_code": "home_assistant_restart",
                            "cause": "home_assistant",
                            "ended_at": None,
                            "recovered_at": recovered_at,
                        }
                    )
                    _sync_last_managed_run(robot, last_run, create=True)
                    recovered = True
                else:
                    last_run.update(
                        {
                            "reason_code": "home_assistant_restart",
                            "cause": "home_assistant",
                            "recovery_status": "recovering",
                            "recovered_at": dt_util.utcnow().isoformat(),
                        }
                    )
                    recovered = True
            fence_value = robot.get(STOP_FENCE_EXPIRES_AT)
            fence_remaining = _stop_fence_remaining_seconds(fence_value)
            if fence_value is not None:
                if fence_remaining is None or fence_remaining <= 0:
                    robot.pop(STOP_FENCE_EXPIRES_AT, None)
                    robot.pop(STOP_FENCE_RUN_ID, None)
                    fence_remaining = None
                    recovered = True
                else:
                    self._arm_stop_pending(str(serial_number), fence_remaining)
            pending = _validated_native_reconciliation(
                robot.get("pending_native_reconciliation")
            )
            if pending is not None:
                remaining = _native_reconciliation_remaining_seconds(pending)
                if remaining <= 0:
                    robot.pop("pending_native_reconciliation", None)
                    _sync_projection_after_native_reconciliation(robot, pending)
                    recovered = True
                else:
                    self._arm_stop_pending(str(serial_number), remaining)
                    if fence_remaining is None or remaining > fence_remaining:
                        robot[STOP_FENCE_EXPIRES_AT] = pending["expires_at"]
                        fence_remaining = remaining
                        recovered = True
            active = robot.get("active_plan")
            recoverable = (
                isinstance(last_run, dict)
                and last_run.get("outcome") == "running"
                and isinstance(last_run.get("recovery_checkpoint"), dict)
            )
            if recoverable and isinstance(last_run, dict):
                checkpoint = last_run["recovery_checkpoint"]
                if checkpoint.get("stop_intent") == "after_room":
                    self.finish_room_event(str(serial_number)).set()
                room_records = checkpoint.get("rooms", [])
                self.restore_prepared_run(
                    str(serial_number),
                    str(last_run["plan_id"]),
                    str(last_run["run_id"]),
                    [
                        str(room["room_id"])
                        for room in room_records
                        if isinstance(room, Mapping) and room.get("room_id")
                    ],
                    checkpoint.get("cadence_by_room")
                    if isinstance(checkpoint.get("cadence_by_room"), Mapping)
                    else None,
                    finish_current_room=(
                        checkpoint.get("finish_current_room")
                        if isinstance(checkpoint.get("finish_current_room"), bool)
                        else None
                    ),
                    finish_current_room_threshold=(
                        checkpoint.get("finish_current_room_threshold")
                        if isinstance(
                            checkpoint.get("finish_current_room_threshold"), int
                        )
                        and not isinstance(
                            checkpoint.get("finish_current_room_threshold"), bool
                        )
                        else None
                    ),
                )
            if (
                active
                and recoverable
                and isinstance(last_run, dict)
                and active.get("run_id") == last_run.get("run_id")
                and active.get("plan_id") == last_run.get("plan_id")
            ):
                active["status"] = "recovering"
                recovered = True
            elif active:
                if "room_id" in active:
                    # A custom area keeps no per-room record to interrupt.
                    rotation = robot["rotations"].setdefault(
                        active["plan_id"], {"rooms": {}}
                    )
                    record = rotation["rooms"].setdefault(active["room_id"], {})
                    record.update(
                        {
                            "last_result": "interrupted",
                            "last_interrupted": dt_util.utcnow().isoformat(),
                            "last_error": (
                                "Home Assistant restarted while cleaning this room"
                            ),
                        }
                    )
                robot["last_interrupted_plan"] = deepcopy(active)
                robot["active_plan"] = None
                recovered = True
            if not recoverable and _close_unfinished_room_records(
                robot, recovered_at=dt_util.utcnow().isoformat()
            ):
                recovered = True
            if not recoverable and _close_unfinished_area_records(
                robot, ended_at=dt_util.utcnow().isoformat()
            ):
                recovered = True
        if recovered:
            async with self._store_lock:
                await self._store.async_save(self._data)

    def lock(self, serial_number: str) -> asyncio.Lock:
        """Return the single-flight plan lock for one robot."""
        return self._locks.setdefault(serial_number, asyncio.Lock())

    @callback
    def reserve_prepared_run(
        self,
        serial_number: str,
        plan_id: str,
        run_id: str,
        room_ids: Iterable[str],
        cadence_by_room: Mapping[str, Mapping[str, Any]] | None = None,
        *,
        finish_current_room: bool | None = None,
        finish_current_room_threshold: int | None = None,
    ) -> None:
        """Reserve queued room cadence before the executor's first await."""
        existing = self._prepared_runs.get(serial_number)
        if existing is not None:
            if existing.run_id == run_id:
                return
            raise HomeAssistantError("A managed cadence run already owns the robot")
        plan = self._robot(serial_number)["plans"].get(plan_id, {})
        stop_enabled, stop_threshold = _managed_stop_policy(plan)
        if finish_current_room is not None:
            stop_enabled = finish_current_room
        if finish_current_room_threshold is not None:
            stop_threshold = _bounded_stop_threshold(finish_current_room_threshold)
        normalized_room_ids = tuple(dict.fromkeys(str(room_id) for room_id in room_ids))
        snapshots = cadence_by_room if isinstance(cadence_by_room, Mapping) else {}
        plan_rooms = {
            str(room.get("room_id")): room
            for room in plan.get("rooms", [])
            if isinstance(room, Mapping) and room.get("room_id")
        }
        reservations: dict[str, tuple[str, str | None]] = {}
        shared_schedule_rooms: set[str] = set()
        for room_id in normalized_room_ids:
            raw = plan_rooms.get(room_id, {})
            policy = raw.get("cadence") if isinstance(raw, Mapping) else None
            snapshot = snapshots.get(room_id)
            scope = snapshot.get("scope") if isinstance(snapshot, Mapping) else None
            if scope not in {"plan", "shared"}:
                scope = (
                    policy.get("scope")
                    if isinstance(policy, Mapping)
                    and policy.get("scope") in {"plan", "shared"}
                    else "plan"
                )
            identity = (
                snapshot.get("identity") if isinstance(snapshot, Mapping) else None
            )
            if not isinstance(identity, str):
                identity = (
                    raw.get("cadence_identity")
                    if isinstance(raw, Mapping)
                    and isinstance(raw.get("cadence_identity"), str)
                    else None
                )
            if identity is None and scope == "shared":
                schedule = self._robot(serial_number)["shared_room_cadence"].get(
                    room_id
                )
                if isinstance(schedule, Mapping) and isinstance(
                    schedule.get("identity"), str
                ):
                    identity = schedule["identity"]
            reservations[room_id] = (str(scope), identity)
            if scope == "shared" or (
                isinstance(snapshot, Mapping)
                and snapshot.get("shared_schedule_participating") is True
            ):
                shared_schedule_rooms.add(room_id)
        for mutation in self._pending_cadence_mutations.get(serial_number, {}).values():
            if mutation.plan_id == plan_id and (
                mutation.deletes_plan
                or set(reservations).intersection(mutation.plan_room_ids)
            ):
                raise HomeAssistantError("Queued room cadence is being saved")
            if shared_schedule_rooms.intersection(mutation.shared_room_ids):
                raise HomeAssistantError("Queued shared cadence is being saved")
        self._prepared_runs[serial_number] = _PreparedRunReservation(
            plan_id,
            run_id,
            reservations,
            frozenset(shared_schedule_rooms),
            stop_enabled,
            stop_threshold,
        )

    @callback
    def restore_prepared_run(
        self,
        serial_number: str,
        plan_id: str,
        run_id: str,
        room_ids: Iterable[str],
        cadence_by_room: Mapping[str, Mapping[str, Any]] | None = None,
        *,
        finish_current_room: bool | None = None,
        finish_current_room_threshold: int | None = None,
    ) -> None:
        """Restore ownership from the durable recovery checkpoint."""
        if room_ids:
            self.reserve_prepared_run(
                serial_number,
                plan_id,
                run_id,
                room_ids,
                cadence_by_room,
                finish_current_room=finish_current_room,
                finish_current_room_threshold=finish_current_room_threshold,
            )

    @callback
    def release_prepared_run(self, serial_number: str, run_id: str) -> None:
        """Release only the reservation owned by the finishing managed run."""
        reservation = self._prepared_runs.get(serial_number)
        if reservation is not None and reservation.run_id == run_id:
            self._prepared_runs.pop(serial_number, None)

    @callback
    def prepared_run_stop_policy(
        self, serial_number: str, run_id: str
    ) -> tuple[bool, int]:
        """Read the stop policy captured during prepared-run admission."""
        reservation = self._prepared_runs.get(serial_number)
        if reservation is None or reservation.run_id != run_id:
            raise HomeAssistantError("Managed run does not own its prepared policy")
        return (
            reservation.finish_current_room,
            reservation.finish_current_room_threshold,
        )

    def _begin_cadence_mutation(
        self,
        serial_number: str,
        mutation: _CadenceMutation,
    ) -> object:
        token = object()
        self._pending_cadence_mutations.setdefault(serial_number, {})[token] = mutation
        return token

    def _end_cadence_mutation(self, serial_number: str, token: object) -> None:
        # Managed mutation workers are drained before robot removal clears
        # this registry, so every registered token has a corresponding owner.
        pending = self._pending_cadence_mutations[serial_number]
        pending.pop(token, None)
        if not pending:
            self._pending_cadence_mutations.pop(serial_number, None)

    def _assert_cadence_reservation_edit_allowed(
        self,
        serial_number: str,
        plan_id: str,
        plan_room_ids: Iterable[str],
        shared_room_ids: Iterable[str],
        *,
        deletes_plan: bool = False,
    ) -> None:
        reservation = self._prepared_runs.get(serial_number)
        if reservation is None:
            return
        changed_plan_rooms = set(plan_room_ids)
        changed_shared_rooms = set(shared_room_ids)
        reserved_shared_rooms = reservation.shared_schedule_rooms
        if reservation.plan_id == plan_id and (
            deletes_plan or changed_plan_rooms.intersection(reservation.rooms)
        ):
            raise ValueError("room cadence is reserved by the queued managed run")
        if changed_shared_rooms.intersection(reserved_shared_rooms):
            raise ValueError(
                "shared room cadence is reserved by the queued managed run"
            )

    def native_history_lock(self, serial_number: str) -> asyncio.Lock:
        """Serialize native-history persistence without claiming plan ownership."""
        return self._native_history_locks.setdefault(serial_number, asyncio.Lock())

    def state_lock(self, serial_number: str) -> asyncio.Lock:
        """Serialize persisted state changes with robot removal."""
        return self._state_locks.setdefault(serial_number, asyncio.Lock())

    def plan_write_lock(self, serial_number: str) -> asyncio.Lock:
        """Serialize saved-plan and cadence edits through their storage commit."""
        return self._plan_write_locks.setdefault(serial_number, asyncio.Lock())

    def command_lock(self, serial_number: str) -> asyncio.Lock:
        """Serialize commands that can change one robot's active task."""
        return self._command_locks.setdefault(serial_number, asyncio.Lock())

    @callback
    def mark_stop_pending(
        self,
        serial_number: str,
        duration_seconds: float = OEM_STOP_FENCE_SECONDS,
        *,
        run_id: str | None = None,
    ) -> None:
        """Fence replacement motion while Matic's native STOP settles."""
        self._arm_stop_pending(serial_number, duration_seconds, renew=True)
        self._robot(serial_number)[STOP_FENCE_EXPIRES_AT] = (
            dt_util.utcnow() + timedelta(seconds=duration_seconds)
        ).isoformat()
        robot = self._robot(serial_number)
        robot.pop(STOP_FENCE_RUN_ID, None)
        if run_id is not None:
            robot[STOP_FENCE_RUN_ID] = run_id

    async def async_mark_stop_pending(
        self,
        serial_number: str,
        duration_seconds: float = OEM_STOP_FENCE_SECONDS,
        *,
        run_id: str | None = None,
    ) -> None:
        """Persist an accepted OEM STOP before releasing command ownership."""
        if serial_number in self._metadata_admission_closed:
            return
        self.mark_stop_pending(serial_number, duration_seconds, run_id=run_id)
        await self._async_save_and_notify(serial_number)

    @callback
    def stop_pending(self, serial_number: str) -> bool:
        """Return whether an OEM stop countdown is still in its settle window."""
        fence = self._stop_fences.get(serial_number)
        if fence is None:
            return False
        if monotonic() >= fence.deadline:
            self._stop_fences.pop(serial_number, None)
            self._robot(serial_number).pop(STOP_FENCE_EXPIRES_AT, None)
            self._robot(serial_number).pop(STOP_FENCE_RUN_ID, None)
            return False
        return True

    @callback
    def clear_stop_pending(self, serial_number: str) -> bool:
        """Clear a completed OEM stop fence after the robot reaches a stable state."""
        removed = self._stop_fences.pop(serial_number, None) is not None
        owner_removed = (
            self._robot(serial_number).pop(STOP_FENCE_RUN_ID, None) is not None
        )
        return (
            self._robot(serial_number).pop(STOP_FENCE_EXPIRES_AT, None) is not None
            or removed
            or owner_removed
        )

    def stop_fence_token(self, serial_number: str) -> int | None:
        """Return the identity of the current live STOP fence, if any."""
        if not self.stop_pending(serial_number):
            return None
        fence = self._stop_fences.get(serial_number)
        return fence.token if fence is not None else None

    def pending_stop_run_id(self, serial_number: str) -> str | None:
        """Restore only a live stop fence still belonging to the last managed run."""
        robot = self._robot(serial_number)
        owner = robot.get(STOP_FENCE_RUN_ID)
        run = robot.get("last_run")
        if (
            self.stop_pending(serial_number)
            and isinstance(owner, str)
            and isinstance(run, dict)
            and run.get("run_id") == owner
            and run.get("outcome") in {"running", "cancelled", "unverified", "failed"}
        ):
            return owner
        return None

    async def async_clear_stop_pending(
        self, serial_number: str, *, run_id: str | None = None
    ) -> None:
        """Persist removal of a fence after the robot becomes stable.

        When ``run_id`` is supplied, only that run may roll back its fence.
        This keeps a failed STOP from clearing a newer run's accepted fence.
        """
        if serial_number in self._metadata_admission_closed or (
            run_id is not None
            and self._robot(serial_number).get(STOP_FENCE_RUN_ID) != run_id
        ):
            return
        if self.clear_stop_pending(serial_number):
            await self._async_save_and_notify(serial_number)

    async def async_clear_stop_pending_if_token(
        self, serial_number: str, stop_fence_token: int, *, run_id: str | None
    ) -> bool:
        """Clear an observed stop only if its original fence still owns it."""
        if serial_number in self._metadata_admission_closed or (
            self.stop_fence_token(serial_number) != stop_fence_token
            or self._robot(serial_number).get(STOP_FENCE_RUN_ID) != run_id
        ):
            return False
        self.clear_stop_pending(serial_number)
        await self._async_save_and_notify(serial_number)
        return True

    @callback
    def _arm_stop_pending(
        self, serial_number: str, duration_seconds: float, *, renew: bool = False
    ) -> None:
        """Restore one monotonic fence without changing its wall-clock expiry."""
        deadline = monotonic() + duration_seconds
        current = self._stop_fences.get(serial_number)
        if current is not None:
            deadline = max(deadline, current.deadline)
            if not renew:
                if deadline != current.deadline:
                    self._stop_fences[serial_number] = _StopFence(
                        deadline=deadline, token=current.token
                    )
                return
        self._stop_fence_sequence += 1
        self._stop_fences[serial_number] = _StopFence(
            deadline=deadline, token=self._stop_fence_sequence
        )

    @callback
    def motion_generation(self, serial_number: str) -> int:
        """Read the ordering fence for a command that has not dispatched yet."""
        return self._motion_generations.get(serial_number, 0)

    @callback
    def stop_request_generation(self, serial_number: str) -> int:
        """Read the fence for direct motion queued before a Stop request."""
        return self._stop_request_generations.get(serial_number, 0)

    @callback
    def begin_managed_motion(self, serial_number: str) -> int:
        """Claim a generation token for one managed plan run."""
        self.require_command_admission(serial_number)
        generation = self._motion_generations.get(serial_number, 0) + 1
        self._motion_generations[serial_number] = generation
        self._managed_motion[serial_number] = generation
        return generation

    @callback
    def managed_motion_is_current(self, serial_number: str, token: int) -> bool:
        """Return whether a plan still owns the robot's motion generation."""
        return self._managed_motion.get(serial_number) == token

    @callback
    def has_managed_task(self, serial_number: str) -> bool:
        """Return whether a plan run or persisted active room still exists."""
        return self.lock(serial_number).locked() or bool(
            self._robot(serial_number).get("active_plan")
        )

    @callback
    def end_managed_motion(self, serial_number: str, token: int) -> None:
        """Release ownership without disturbing a newer replacement command."""
        if self._managed_motion.get(serial_number) == token:
            self._managed_motion.pop(serial_number, None)

    @callback
    def replace_managed_motion(self, serial_number: str) -> bool:
        """Transfer motion ownership to an admitted independent command."""
        replaced = False
        if self.cancel(serial_number) or self.recovery_run(serial_number) is not None:
            self.cancellation_event(serial_number).set()
            dispatch = self._managed_stop_dispatch.get()
            if dispatch is None or dispatch[0] != serial_number:
                self._cancellation_reasons[serial_number] = "motion_replaced"
                replaced = True
        self.cancel_reconciliation_tasks(serial_number)
        # Keep the settle countdown active, but revoke its persisted run owner:
        # replacement motion must not resume an obsolete dock watcher after a
        # Home Assistant restart.
        stop_owner_removed = (
            self._robot(serial_number).pop(STOP_FENCE_RUN_ID, None) is not None
        )
        reconciliation_removed = (
            self._robot(serial_number).pop("pending_native_reconciliation", None)
            is not None
        ) or bool(self._native_history_saves.get(serial_number))
        reconciliation_removed = stop_owner_removed or reconciliation_removed
        if reconciliation_removed:
            self._reconciliation_removal_pending.add(serial_number)
        self._motion_generations[serial_number] = (
            self._motion_generations.get(serial_number, 0) + 1
        )
        self._managed_motion.pop(serial_number, None)
        active = self._robot(serial_number).get("active_plan")
        if replaced and isinstance(active, Mapping) and active.get("room_id"):
            self._notify_listeners(serial_number)
        return reconciliation_removed

    @contextmanager
    def managed_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int | None = None,
        expected_stop_generation: int | None = None,
    ) -> Iterator[None]:
        """Keep an admitted physical Stop scoped to its original owner."""
        token = self._managed_stop_dispatch.set(
            (serial_number, expected_generation, expected_stop_generation)
        )
        try:
            yield
        finally:
            self._managed_stop_dispatch.reset(token)

    @callback
    def managed_stop_dispatch_generations(
        self, serial_number: str
    ) -> tuple[int, int] | None:
        """Return the expected generations for this task's managed Stop."""
        dispatch = self._managed_stop_dispatch.get()
        if (
            dispatch is None
            or dispatch[0] != serial_number
            or dispatch[1] is None
            or dispatch[2] is None
        ):
            return None
        return dispatch[1], dispatch[2]

    @callback
    def reserve_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int,
        expected_stop_generation: int,
    ) -> None:
        """Block RESUME until this accepted Stop reaches its dispatch path."""
        self._stop_dispatch_reservations[serial_number] = (
            expected_generation,
            expected_stop_generation,
        )

    @callback
    def release_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int,
        expected_stop_generation: int,
    ) -> None:
        """Release only the reservation owned by this Stop request."""
        expected = (expected_generation, expected_stop_generation)
        if self._stop_dispatch_reservations.get(serial_number) == expected:
            self._stop_dispatch_reservations.pop(serial_number, None)

    @callback
    def stop_dispatch_pending(self, serial_number: str) -> bool:
        """Return whether an accepted Stop is still crossing the HA service boundary."""
        return serial_number in self._stop_dispatch_reservations

    async def async_replace_managed_motion(self, serial_number: str) -> int:
        """Persist replacement ownership before its independent command runs."""
        reconciliation_removed = self.replace_managed_motion(serial_number)
        generation = self.motion_generation(serial_number)
        await self._async_persist_reconciliation_removal(
            serial_number, reconciliation_removed
        )
        return generation

    @callback
    def register_run_task(self, serial_number: str) -> None:
        """Tie the current managed run to config-entry lifecycle cleanup."""
        task = asyncio.current_task()
        if task is None:
            raise RuntimeError("managed plan has no current task")
        self._run_tasks[serial_number] = cast(asyncio.Task[None], task)

    @callback
    def unregister_run_task(self, serial_number: str) -> None:
        """Forget only the current run task, preserving a newer replacement."""
        if self._run_tasks.get(serial_number) is asyncio.current_task():
            self._run_tasks.pop(serial_number, None)
        self._cancellation_reasons.pop(serial_number, None)

    @callback
    def register_reconciliation_task(
        self,
        serial_number: str,
        task: asyncio.Task[None],
        *,
        dock: bool = False,
        run_id: str | None = None,
    ) -> None:
        """Tie a late native-completion watcher to this robot's lifecycle."""
        tasks = self._reconciliation_tasks.setdefault(serial_number, set())
        tasks.add(task)
        if dock:
            self._dock_reconciliation_tasks.setdefault(serial_number, set()).add(task)
            self._dock_reconciliation_run_ids.setdefault(serial_number, {})[task] = (
                run_id
            )

        def _discard(done: asyncio.Task[None]) -> None:
            current = self._reconciliation_tasks.get(serial_number)
            if current is None:
                return
            current.discard(done)
            if not current:
                self._reconciliation_tasks.pop(serial_number, None)
            if dock:
                dock_current = self._dock_reconciliation_tasks.get(serial_number)
                if dock_current is not None:
                    dock_current.discard(done)
                if not dock_current:
                    self._dock_reconciliation_tasks.pop(serial_number, None)
                    self._dock_reconciliation_run_ids.pop(serial_number, None)
                    cleanup = (
                        self._dock_scope_cleanups.pop(serial_number, {}).get(run_id)
                        if run_id is not None
                        else None
                    )
                    if cleanup is not None:
                        set_scope, get_scope = cleanup
                        if get_scope is None or get_scope() == run_id:
                            set_scope(None)
                else:
                    run_ids = self._dock_reconciliation_run_ids.get(serial_number)
                    if run_ids is not None:
                        run_ids.pop(done, None)

        task.add_done_callback(_discard)

    @callback
    def dock_reconciliation_active(self, serial_number: str) -> bool:
        """Return whether a dock watcher still owns this robot's scope."""
        return bool(self._dock_reconciliation_tasks.get(serial_number))

    @callback
    def defer_activity_scope_cleanup(
        self,
        serial_number: str,
        run_id: str,
        set_run_id: Callable[[str | None], None],
        get_run_id: Callable[[], str | None] | None,
    ) -> bool:
        """Release a run scope when its specific dock watcher terminates."""
        run_ids = self._dock_reconciliation_run_ids.get(serial_number, {})
        tasks = tuple(
            task
            for task in self._dock_reconciliation_tasks.get(serial_number, ())
            if run_ids.get(task) == run_id
        )
        if not tasks or (get_run_id is not None and get_run_id() not in {None, run_id}):
            return False
        if get_run_id is not None and get_run_id() is None:
            set_run_id(run_id)

        remaining = set(tasks)

        def _release(done: asyncio.Task[None]) -> None:
            remaining.discard(done)
            if not remaining and (get_run_id is None or get_run_id() == run_id):
                set_run_id(None)

        for task in tasks:
            task.add_done_callback(_release)
        self._dock_scope_cleanups.setdefault(serial_number, {})[run_id] = (
            set_run_id,
            get_run_id,
        )
        return True

    @callback
    def cancel_reconciliation_tasks(self, serial_number: str) -> None:
        """Cancel obsolete late-completion watchers without blocking."""
        for task in tuple(self._reconciliation_tasks.pop(serial_number, set())):
            task.cancel()
        self._dock_reconciliation_tasks.pop(serial_number, None)
        self._dock_reconciliation_run_ids.pop(serial_number, None)
        self._dock_scope_cleanups.pop(serial_number, None)

    def cancellation_reason(self, serial_number: str) -> str | None:
        """Return the lifecycle reason attached to the current cancellation."""
        return self._cancellation_reasons.get(serial_number)

    @callback
    def mark_managed_stop(self, serial_number: str) -> None:
        """Authorize an in-flight dock upgrade for a graceful managed stop."""
        self._cancellation_reasons[serial_number] = "managed_stop"

    async def async_cancel_and_wait(
        self, serial_number: str, *, preserve_run: bool = False
    ) -> None:
        """Interrupt a managed run and wait before its client can be closed."""
        task = self._run_tasks.get(serial_number)
        if task is not None and not task.done():
            if self._cancellation_reasons.get(serial_number) not in {
                "managed_stop",
                "motion_replaced",
            }:
                self._cancellation_reasons[serial_number] = (
                    "home_assistant_shutdown" if preserve_run else "config_entry_unload"
                )
            self.finish_room_event(serial_number).clear()
            self.cancellation_event(serial_number).set()
            if task is not asyncio.current_task():
                await asyncio.gather(task, return_exceptions=True)

        reconciliation_tasks = tuple(
            self._reconciliation_tasks.pop(serial_number, set())
        )
        self._dock_reconciliation_tasks.pop(serial_number, None)
        for reconciliation_task in reconciliation_tasks:
            reconciliation_task.cancel()
        if reconciliation_tasks:
            await asyncio.gather(*reconciliation_tasks, return_exceptions=True)

        await self._async_wait_metadata_persistence(serial_number)

    async def async_close_metadata_admission_and_wait(self, serial_number: str) -> None:
        """Reject new metadata work and drain every caller admitted before closure."""
        self._metadata_admission_closed.add(serial_number)
        await self._async_wait_metadata_persistence(serial_number)

    async def async_close_command_admission_and_wait(self, serial_number: str) -> None:
        """Reject new external commands and wait for the current owner to exit."""
        _state, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        self._command_admission[serial_number] = ("closed", epoch + 1)
        async with self.command_lock(serial_number):
            pass

    @callback
    def begin_command_teardown(self, serial_number: str) -> None:
        """Fence external commands while current managed work settles."""
        state, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        if state == "open":
            self._command_admission[serial_number] = ("managed_only", epoch + 1)

    @callback
    def command_admission_open(self, serial_number: str) -> bool:
        """Return whether an external command may dispatch for this entry."""
        return (
            self._command_admission.get(serial_number, _OPEN_COMMAND_ADMISSION)[0]
            == "open"
            and serial_number not in self._removed_robots
        )

    @callback
    def command_admission_epoch(self, serial_number: str) -> int:
        """Return the current epoch for binding an admitted dispatch."""
        return self._command_admission.get(serial_number, _OPEN_COMMAND_ADMISSION)[1]

    def require_command_admission(
        self,
        serial_number: str,
        *,
        managed_owner: bool = False,
        expected_epoch: int | None = None,
    ) -> None:
        """Raise when a command reaches dispatch after its owner has closed."""
        admission, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        if (
            (expected_epoch is not None and expected_epoch != epoch)
            or serial_number in self._removed_robots
            or admission == "closed"
            or (admission == "managed_only" and not managed_owner)
        ):
            raise HomeAssistantError("Matic commands are unavailable during unload")

    @asynccontextmanager
    async def external_command(self, serial_number: str) -> AsyncIterator[None]:
        """Admit one external command while holding its dispatch lock."""
        _admission, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        self.require_command_admission(serial_number, expected_epoch=epoch)
        async with self.command_lock(serial_number):
            self.require_command_admission(serial_number, expected_epoch=epoch)
            yield

    @callback
    def reopen_metadata_admission(self, serial_number: str) -> None:
        """Reopen command and metadata admission after a failed config-entry unload."""
        self._metadata_admission_closed.discard(serial_number)
        _state, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        self._command_admission[serial_number] = ("open", epoch + 1)

    @callback
    def activate_robot(self, serial_number: str) -> int:
        """Clear removal state when a config entry activates this robot."""
        self._removed_robots.discard(serial_number)
        self._metadata_admission_closed.discard(serial_number)
        _state, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        self._command_admission[serial_number] = ("open", epoch + 1)
        generation = self._robot_generations.get(serial_number, 0) + 1
        self._robot_generations[serial_number] = generation
        return generation

    def robot_generation(self, serial_number: str) -> int:
        """Return the current config-entry generation for a robot."""
        return self._robot_generations.get(serial_number, 0)

    async def async_remove_robot(self, serial_number: str) -> None:
        """Cancel work and erase one robot's private persisted planning data."""
        self._removed_robots.add(serial_number)
        await self.async_cancel_and_wait(serial_number)
        await self.async_close_command_admission_and_wait(serial_number)
        await self.async_close_metadata_admission_and_wait(serial_number)
        for done in tuple(self._native_history_saves.get(serial_number, ())):
            await done.wait()

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                robots = self._data.get("robots")
                if isinstance(robots, dict):
                    removed = robots.pop(serial_number, None)
                    if removed is not None:
                        try:
                            await self._store.async_save(self._data)
                        except BaseException:
                            robots[serial_number] = removed
                            raise
                        return True
                return False

        def forget_runtime_state(_removed: bool) -> None:
            self._listeners.pop(serial_number, None)
            self._stop_fences.pop(serial_number, None)
            self._stop_dispatch_reservations.pop(serial_number, None)
            self._reconciliation_removal_pending.discard(serial_number)
            self._prepared_runs.pop(serial_number, None)
            self._pending_cadence_mutations.pop(serial_number, None)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(
                self.native_history_lock(serial_number),
                self.lock(serial_number),
                self.command_lock(serial_number),
            ),
            after_commit=forget_runtime_state,
            allow_removed=True,
            allow_closed=True,
        )

    @asynccontextmanager
    async def external_motion(
        self,
        serial_number: str,
        *,
        expected_generation: int | None = None,
        expected_stop_generation: int | None = None,
    ) -> AsyncIterator[int | None]:
        """Replace managed ownership only for an admitted, current command."""
        _admission, epoch = self._command_admission.get(
            serial_number, _OPEN_COMMAND_ADMISSION
        )
        self.require_command_admission(serial_number, expected_epoch=epoch)
        async with self.command_lock(serial_number):
            self.require_command_admission(serial_number, expected_epoch=epoch)
            if (
                expected_generation is not None
                and self.motion_generation(serial_number) != expected_generation
            ) or (
                expected_stop_generation is not None
                and self.stop_request_generation(serial_number)
                != expected_stop_generation
            ):
                yield None
            else:
                reconciliation_removed = self.replace_managed_motion(serial_number)
                generation = self.motion_generation(serial_number)
                await self._async_persist_reconciliation_removal(
                    serial_number, reconciliation_removed
                )
                yield generation

    @asynccontextmanager
    async def managed_command(
        self,
        serial_number: str,
        token: int,
        *,
        teardown_cleanup: bool = False,
    ) -> AsyncIterator[None]:
        """Serialize a plan command and reject a superseded generation."""
        async with self.command_lock(serial_number):
            self.require_command_admission(
                serial_number, managed_owner=teardown_cleanup
            )
            if not self.managed_motion_is_current(serial_number, token):
                raise ManagedMotionReplacedError("managed motion was replaced")
            reconciliation_removed = (
                self._robot(serial_number).pop("pending_native_reconciliation", None)
                is not None
            )
            await self._async_persist_reconciliation_removal(
                serial_number, reconciliation_removed
            )
            self.require_command_admission(
                serial_number, managed_owner=teardown_cleanup
            )
            if not self.managed_motion_is_current(serial_number, token):
                raise ManagedMotionReplacedError("managed motion was replaced")
            yield

    @asynccontextmanager
    async def managed_reconciliation(
        self, serial_number: str, token: int
    ) -> AsyncIterator[bool]:
        """Serialize a late-completion marker and report current ownership."""
        async with self.command_lock(serial_number):
            yield self.managed_motion_is_current(serial_number, token)

    def cancellation_event(self, serial_number: str) -> asyncio.Event:
        """Return the cancellation signal for the current managed run."""
        return self._cancel_events.setdefault(serial_number, asyncio.Event())

    def finish_room_event(self, serial_number: str) -> asyncio.Event:
        """Return the graceful-stop signal for the current managed run."""
        return self._finish_room_events.setdefault(serial_number, asyncio.Event())

    @callback
    def prepare_run(self, serial_number: str) -> asyncio.Event:
        """Clear and return the cancellation signal for a new managed run."""
        event = self.cancellation_event(serial_number)
        event.clear()
        self._cancellation_reasons.pop(serial_number, None)
        self.finish_room_event(serial_number).clear()
        return event

    @callback
    def cancel(self, serial_number: str) -> bool:
        """Request cancellation and report whether a plan is active."""
        if not self.lock(serial_number).locked():
            return False
        self.finish_room_event(serial_number).clear()
        self.cancellation_event(serial_number).set()
        return True

    @callback
    def request_stop(
        self, serial_number: str, *, stop_now: bool = False
    ) -> PlanStopDecision:
        """Apply the active plan's immediate-or-after-room stop policy."""
        self._stop_request_generations[serial_number] = (
            self.stop_request_generation(serial_number) + 1
        )

        def fence_new_motion() -> None:
            self._motion_generations[serial_number] = (
                self.motion_generation(serial_number) + 1
            )

        if stop_now:
            robot = self._robot(serial_number)
            active = robot.get("active_plan")
            last_run = robot.get("last_run")
            checkpoint = (
                last_run.get("recovery_checkpoint")
                if isinstance(last_run, Mapping)
                and last_run.get("outcome") == "running"
                and isinstance(active, Mapping)
                and last_run.get("run_id") == active.get("run_id")
                else None
            )
            if (
                not isinstance(active, Mapping)
                or not (active.get("room_id") or active.get("area_id"))
                or active.get("status") == "verifying"
                or not isinstance(checkpoint, Mapping)
                or checkpoint.get("stop_intent") != "after_room"
                or not self.finish_room_event(serial_number).is_set()
                or self.cancellation_reason(serial_number) == "motion_replaced"
            ):
                # The current room may have completed between the UI read and
                # the explicit override. Keep the accepted graceful stop and
                # let its existing dock path finish without a duplicate dock.
                return PlanStopDecision("after_room")

        # Fence undispatched direct starts/resumes even if no managed lock is
        # held yet. A graceful stop keeps the current managed owner intact so
        # its active room can reach the room-boundary STOP.
        if not self.lock(serial_number).locked():
            fence_new_motion()
            if stop_now:
                self.finish_room_event(serial_number).clear()
                self.cancellation_event(serial_number).set()
                self._cancellation_reasons[serial_number] = "managed_stop"
                return PlanStopDecision("immediate")
            if self.recovery_run(serial_number) is not None:
                self.cancellation_event(serial_number).set()
                self._cancellation_reasons[serial_number] = "managed_stop"
                return PlanStopDecision("immediate")
            return PlanStopDecision("not_running")

        robot = self._robot(serial_number)
        active = robot.get("active_plan")
        if active is None:
            fence_new_motion()
            self.cancel(serial_number)
            self._cancellation_reasons.setdefault(serial_number, "managed_stop")
            return PlanStopDecision("immediate")
        if self._cancellation_reasons.get(serial_number) == "motion_replaced":
            # An external command may already have replaced this persisted
            # plan's owner while its executor is still unwinding. In that
            # interval the active-plan snapshot is stale: honoring its
            # after-room policy would return without stopping the new owner.
            fence_new_motion()
            self.cancel(serial_number)
            return PlanStopDecision("immediate")
        if stop_now:
            fence_new_motion()
            self.finish_room_event(serial_number).clear()
            self.cancellation_event(serial_number).set()
            self._cancellation_reasons[serial_number] = "managed_stop"
            return PlanStopDecision("immediate")
        if self.finish_room_event(serial_number).is_set():
            return PlanStopDecision("after_room")
        frozen_policy = active if _has_frozen_stop_policy(active) else None
        last_run = robot.get("last_run")
        checkpoint = (
            last_run.get("recovery_checkpoint")
            if isinstance(last_run, Mapping)
            and last_run.get("run_id") == active.get("run_id")
            else None
        )
        if frozen_policy is None and _has_frozen_stop_policy(checkpoint):
            frozen_policy = checkpoint
        if frozen_policy is None:
            frozen_policy = robot["plans"].get(active["plan_id"], {})
        finish_current_room, threshold = _managed_stop_policy(frozen_policy)
        if not finish_current_room:
            fence_new_motion()
            self.cancel(serial_number)
            self._cancellation_reasons.setdefault(serial_number, "managed_stop")
            return PlanStopDecision("immediate")
        if "room_id" not in active:
            # A custom area has no duration history to estimate progress from,
            # so finishing the current entry means finishing the area.
            self.cancellation_event(serial_number).clear()
            self.finish_room_event(serial_number).set()
            return PlanStopDecision("after_room", None, threshold)
        progress = _room_timing(robot, active, dt_util.utcnow())["estimated_percent"]
        if progress is not None and progress < threshold:
            fence_new_motion()
            self.cancel(serial_number)
            self._cancellation_reasons.setdefault(serial_number, "managed_stop")
            return PlanStopDecision("immediate", progress, threshold)

        self.cancellation_event(serial_number).clear()
        self.finish_room_event(serial_number).set()
        return PlanStopDecision("after_room", progress, threshold)

    @callback
    def async_add_listener(
        self, serial_number: str, listener: Callable[[], None]
    ) -> Callable[[], None]:
        """Subscribe an entity to plan or history changes for one robot."""
        listeners = self._listeners.setdefault(serial_number, set())
        listeners.add(listener)

        @callback
        def remove_listener() -> None:
            listeners.discard(listener)

        return remove_listener

    def plans(self, serial_number: str) -> dict[str, dict[str, Any]]:
        """Return a copy of all saved plan definitions."""
        plans: dict[str, dict[str, Any]] = self._robot(serial_number)["plans"]
        return deepcopy(plans)

    def reserve_manual_room_sequence_plan_id(self, serial_number: str) -> str:
        """Reserve an unsaved identity for a manual Map Studio room run."""
        robot = self._robot(serial_number)
        reservations = self._manual_room_sequence_reservations.setdefault(
            serial_number, set()
        )
        unavailable = set(reservations)
        last_run = robot.get("last_run")
        if (
            isinstance(last_run, Mapping)
            and last_run.get("outcome") == "running"
            and _is_manual_room_sequence_plan_id(last_run.get("plan_id"))
        ):
            unavailable.add(str(last_run["plan_id"]))
        for owner in (
            robot.get("active_plan"),
            robot.get("pending_native_reconciliation"),
        ):
            if isinstance(owner, Mapping) and _is_manual_room_sequence_plan_id(
                owner.get("plan_id")
            ):
                unavailable.add(str(owner["plan_id"]))
        plan_id = _next_manual_room_sequence_plan_id(robot["plans"], unavailable)
        reservations.add(plan_id)
        return plan_id

    def release_manual_room_sequence_plan_id(
        self, serial_number: str, plan_id: str
    ) -> None:
        """Release the transient identity after its executor has fully settled."""
        reservations = self._manual_room_sequence_reservations.get(serial_number)
        if reservations is None:
            return
        reservations.discard(plan_id)
        if not reservations:
            self._manual_room_sequence_reservations.pop(serial_number, None)

    @callback
    def pending_native_reconciliation(
        self, serial_number: str
    ) -> dict[str, Any] | None:
        """Return a copy of the exact late-completion marker, when present."""
        pending = _validated_native_reconciliation(
            self._robot(serial_number).get("pending_native_reconciliation")
        )
        return deepcopy(pending) if pending is not None else None

    async def async_set_native_cleanings_enabled(
        self, serial_number: str, enabled: bool
    ) -> None:
        """Persist activation before importing history; never backfill old runs."""
        if not isinstance(enabled, bool):
            raise ValueError("native cleanings option must be boolean")

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                robot = self._robot(serial_number)
                state = robot.get("native_cleanings")
                if isinstance(state, dict) and state.get("enabled") is enabled:
                    return False
                before = deepcopy(robot)
                robot["native_cleanings"] = {
                    "enabled": enabled,
                    "since": dt_util.utcnow().isoformat(),
                }
                await self._async_save_with_rollback(serial_number, before)
                return True

        await self._async_run_owned_metadata(serial_number, commit, notify=True)

    async def async_import_native_history(
        self,
        serial_number: str,
        floor_plan: FloorPlan | None,
        records: Iterable[CleaningSessionRecord],
        *,
        generation: int | None = None,
        coverage_verifier: CoverageVerifier | None = None,
        current_floor_plan: Callable[[], FloorPlan | None] | None = None,
    ) -> bool:
        """Import history through the legacy boolean result interface."""
        return bool(
            await self.async_process_native_history(
                serial_number,
                floor_plan,
                records,
                generation=generation,
                coverage_verifier=coverage_verifier,
                current_floor_plan=current_floor_plan,
            )
        )

    async def async_process_native_history(
        self,
        serial_number: str,
        floor_plan: FloorPlan | None,
        records: Iterable[CleaningSessionRecord],
        *,
        generation: int | None = None,
        coverage_verifier: CoverageVerifier | None = None,
        current_floor_plan: Callable[[], FloorPlan | None] | None = None,
    ) -> bool | None:
        """Process history; return None when admission or floor identity rejects it."""
        if floor_plan is None:
            return None
        entry_generation = self.robot_generation(serial_number)
        proof_generation = self.motion_generation(serial_number)
        records = tuple(records)
        proof_pending = self.pending_native_reconciliation(serial_number)
        verified_coverage = None
        if proof_pending is not None:
            evidence = coverage_evidence_from_storage(
                proof_pending.get("coverage_evidence")
            )
            if evidence is not None:
                matches = match_single_room_completions(
                    records,
                    session_hash=proof_pending.get("session_hash"),
                    room_name=proof_pending["room"],
                    cleaning_mode=proof_pending.get("cleaning_mode"),
                    dispatched_at=cast(
                        datetime, dt_util.parse_datetime(proof_pending["dispatched_at"])
                    ),
                    now=dt_util.utcnow(),
                    legacy_policy="room_list",
                )
                if len(matches) == 1:
                    verified_coverage = await async_confirm_completed_coverage(
                        evidence.receipt,
                        native_session_hash(matches[0].record.key),
                        coverage_verifier,
                    )
        reconciled: list[dict[str, Any]] = []

        async def commit(lease: _MetadataLockLease) -> bool | None:
            motion_generation = self.motion_generation(serial_number)
            lease.release(self.command_lock(serial_number))
            async with self._store_lock:
                if (
                    serial_number in self._removed_robots
                    or self.robot_generation(serial_number) != entry_generation
                    or self.motion_generation(serial_number) != motion_generation
                    or (
                        generation is not None
                        and generation != self.robot_generation(serial_number)
                    )
                ):
                    return None
                if current_floor_plan is not None:
                    current_floor = current_floor_plan()
                    if current_floor is None or plan_floor_token(
                        current_floor
                    ) != plan_floor_token(floor_plan):
                        return None
                return await self._async_import_native_history(
                    serial_number,
                    floor_plan,
                    records,
                    generation=generation,
                    reconciled=reconciled,
                    verified_coverage_receipt=verified_coverage
                    if proof_generation == motion_generation
                    and self.pending_native_reconciliation(serial_number)
                    == proof_pending
                    and current_floor_plan is not None
                    and (current_floor := current_floor_plan()) is not None
                    and plan_floor_token(current_floor) == plan_floor_token(floor_plan)
                    else None,
                )

        def after_commit(changed: bool | None) -> None:
            if not changed:
                return
            self._notify_listeners(serial_number)
            for marker in reconciled:
                entity_id = er.async_get(self.hass).async_get_entity_id(
                    "vacuum", DOMAIN, f"{serial_number}_vacuum"
                )
                self.hass.bus.async_fire(
                    f"{DOMAIN}_room_reconciled",
                    {
                        **({"entity_id": entity_id} if entity_id else {}),
                        "plan_id": marker["plan_id"],
                        "room_id": marker["room_id"],
                        "room": marker["room"],
                        **(
                            {"run_id": marker["run_id"]} if marker.get("run_id") else {}
                        ),
                        "native_stop_reconciled": True,
                        "reason_code": "native_reconciled_completion",
                        "cause": "late_native_history",
                    },
                )

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(
                self.plan_write_lock(serial_number),
                self.native_history_lock(serial_number),
                self.command_lock(serial_number),
            ),
            after_commit=after_commit,
        )
        return result

    async def _async_import_native_history(
        self,
        serial_number: str,
        floor_plan: FloorPlan,
        records: Iterable[CleaningSessionRecord],
        *,
        generation: int | None,
        reconciled: list[dict[str, Any]],
        verified_coverage_receipt: CoverageReceipt | None = None,
    ) -> bool:
        """Import and reconcile native history under the plan-write lock."""
        robot = self._robot(serial_number)
        before = deepcopy(robot)
        records = tuple(records)
        changed = _import_native_room_activity(robot, floor_plan, records)
        changed = import_native_cadence(robot, floor_plan, records) or changed
        changed = (
            _reconcile_pending_native_history(
                robot,
                floor_plan,
                records,
                on_reconciled=reconciled.append,
                verified_coverage_receipt=verified_coverage_receipt,
            )
            or changed
        )
        if (
            not changed
            or serial_number in self._removed_robots
            or (
                generation is not None
                and generation != self.robot_generation(serial_number)
            )
        ):
            return False
        await self._async_save_native_history(serial_number, before)
        return True

    def areas(self, serial_number: str) -> dict[str, dict[str, Any]]:
        """Return a private copy of locally saved drawn areas."""
        areas: dict[str, dict[str, Any]] = self._robot(serial_number)["areas"]
        return deepcopy(areas)

    async def async_upgrade_area_bindings(
        self, serial_number: str, floor_plan: FloorPlan | None
    ) -> AreaBindingUpgradeResult:
        """Upgrade verified area bindings without rebasing tolerated drift."""

        async def commit(_lease: _MetadataLockLease) -> AreaBindingUpgradeResult:
            async with self._store_lock:
                areas_before = deepcopy(self._robot(serial_number)["areas"])
                try:
                    result = await self._async_upgrade_area_bindings_transaction(
                        serial_number, floor_plan
                    )
                    if result.upgraded:
                        await self._store.async_save(self._data)
                except BaseException:
                    self._robot(serial_number)["areas"] = areas_before
                    raise
                return result

        def notify_if_upgraded(result: AreaBindingUpgradeResult) -> None:
            if result.upgraded:
                self._notify_listeners(serial_number)

        result = await self._async_run_owned_metadata(
            serial_number, commit, after_commit=notify_if_upgraded
        )
        return cast(AreaBindingUpgradeResult, result)

    async def _async_upgrade_area_bindings_transaction(
        self, serial_number: str, floor_plan: FloorPlan | None
    ) -> AreaBindingUpgradeResult:
        """Apply a verified Area binding migration inside its Store transaction."""
        upgraded = 0
        pending = False
        room_geometry = None
        areas = self._robot(serial_number)["areas"]
        staged: list[tuple[MutableMapping[str, Any], dict[str, Any]]] = []
        for area in areas.values():
            if not isinstance(area, MutableMapping):
                continue
            binding = area.get("map_binding")
            if not isinstance(binding, Mapping):
                continue
            version = binding.get("version")
            if isinstance(version, bool) or not isinstance(version, int):
                continue
            if version not in {
                MAP_BINDING_VERSION,
                HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                BOUNDED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                SHAPE_ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                SCOPED_MAP_BINDING_VERSION,
            }:
                continue
            if version in {
                ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                SHAPE_ANCHORED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
            }:
                continue
            if version == SCOPED_MAP_BINDING_VERSION:
                anchors = binding.get("translation_room_anchors")
                if (
                    isinstance(anchors, list)
                    and anchors
                    and all(
                        isinstance(anchor, Mapping) and "boundary_mm" in anchor
                        for anchor in anchors
                    )
                ):
                    continue
            circles = area.get("circles")
            if not isinstance(circles, list):
                continue
            if floor_plan is None:
                pending = True
                continue
            if version in {
                HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                BOUNDED_HASH_ONLY_SCOPED_MAP_BINDING_VERSION,
                SCOPED_MAP_BINDING_VERSION,
            }:
                if room_geometry is None:
                    room_geometry = _room_geometry_index(floor_plan)
                current_room_anchors: list[dict[str, Any]] = []
                status = area_binding_status(
                    area,
                    floor_plan,
                    room_geometry=room_geometry,
                    _current_room_anchors=current_room_anchors,
                )
            else:
                # Whole-map bindings can reject mission, partition, or map
                # changes without constructing any polygon geometry index.
                status = area_binding_status(area, floor_plan)
            if status is not AreaBindingStatus.CURRENT:
                pending = pending or status in {
                    AreaBindingStatus.GEOMETRY_CHANGED,
                    AreaBindingStatus.INVALID,
                }
                continue
            if version == SCOPED_MAP_BINDING_VERSION and str(
                binding.get("geometry_sha256", "")
            ).casefold() != floor_plan_geometry_fingerprint(floor_plan):
                try:
                    # Keep the index and work budget already used by status.
                    assert room_geometry is not None
                    grafted_binding = _graft_legacy_room_frame_boundaries(
                        binding,
                        current_room_anchors,
                        room_geometry=room_geometry,
                    )
                except GeometryTooComplex:
                    # Exact anchor-only migration shares the status query's
                    # request budget and fails closed when that budget ends.
                    return AreaBindingUpgradeResult(0, True)
                if grafted_binding is None:
                    # Do not partially commit another migration if a candidate
                    # legacy frame cannot be proven without rebasing.
                    return AreaBindingUpgradeResult(0, True)
                staged.append((area, grafted_binding))
                continue
            if room_geometry is None:
                room_geometry = _room_geometry_index(floor_plan)
            try:
                upgraded_binding = binding_for_area(
                    floor_plan, circles, room_geometry=room_geometry
                )
            except GeometryTooComplex:
                # Status verification and replacement share one bounded index.
                # If replacement exhausts it, keep the migration pending for a
                # later map revision instead of silently treating it as done.
                pending = True
                continue
            except KeyError, TypeError, ValueError:
                continue
            staged.append((area, upgraded_binding))
        projected_points = total_room_frame_point_count(areas)
        for area, upgraded_binding in staged:
            projected_points += room_frame_point_count(
                {"map_binding": upgraded_binding}
            ) - room_frame_point_count(area)
        if projected_points > _MAX_PERSISTED_ROOM_FRAME_POINTS_PER_ROBOT:
            return AreaBindingUpgradeResult(0, True)
        for area, upgraded_binding in staged:
            area["map_binding"] = upgraded_binding
            upgraded += 1
        return AreaBindingUpgradeResult(upgraded, pending)

    def area(self, serial_number: str, reference: str | None = None) -> dict[str, Any]:
        """Return one locally saved area by stable ID or exact name."""
        robot = self._robot(serial_number)
        areas = robot["areas"]
        requested = reference or robot.get("selected_area")
        if requested in areas:
            return {"id": requested, **deepcopy(areas[requested])}
        folded = (requested or "").casefold()
        for key, value in areas.items():
            if str(value.get("name", key)).casefold() == folded:
                return {"id": key, **deepcopy(value)}
        raise KeyError(requested)

    async def async_save_area(
        self,
        serial_number: str,
        area_id: str,
        area: Mapping[str, Any],
        *,
        precondition: Callable[[], None] | None = None,
    ) -> None:
        """Create or replace a private local drawn-area definition."""

        def save(robot: dict[str, Any]) -> None:
            areas = robot["areas"]
            projected_points = (
                total_room_frame_point_count(areas)
                - room_frame_point_count(areas.get(area_id, {}))
                + room_frame_point_count(area)
            )
            if projected_points > _MAX_PERSISTED_ROOM_FRAME_POINTS_PER_ROBOT:
                raise AreaFramePointLimitError(
                    "aggregate room frame boundary point limit exceeded"
                )
            robot["areas"][area_id] = deepcopy(dict(area))
            robot["selected_area"] = area_id

        await self._async_mutate_area_metadata(
            serial_number, save, precondition=precondition
        )

    async def async_delete_area(self, serial_number: str, area_id: str) -> None:
        """Delete one local drawn area and every plan entry that names it.

        The area and its plan entries leave in one store commit. A plan that
        would be left with nothing to clean refuses the whole deletion.
        """

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._user_metadata_store_transaction(serial_number):
                robot = self._robot(serial_number)
                using = self.plans_using_area(serial_number, area_id)
                emptied = [
                    str(robot["plans"][plan_id].get("name", plan_id))
                    for plan_id in using
                    if all(
                        entry.get("kind") == "area" and entry.get("area_id") == area_id
                        for entry in _stored_entries(robot["plans"][plan_id])
                    )
                ]
                if emptied:
                    raise AreaInUseError(emptied)
                before = deepcopy(robot)
                for plan_id in using:
                    plan = robot["plans"][plan_id]
                    plan["entries"] = [
                        entry
                        for entry in plan["entries"]
                        if not (
                            isinstance(entry, Mapping)
                            and entry.get("kind") == "area"
                            and entry.get("area_id") == area_id
                        )
                    ]
                robot["areas"].pop(area_id, None)
                robot["area_history"].pop(area_id, None)
                for rotation in robot["rotations"].values():
                    rotation.get("areas", {}).pop(area_id, None)
                if robot.get("selected_area") == area_id:
                    robot["selected_area"] = next(iter(robot["areas"]), None)
                await self._async_save_with_rollback(serial_number, before)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )

    async def async_select_area(self, serial_number: str, area_id: str) -> None:
        """Persist the custom area used by native entities."""

        def select(robot: dict[str, Any]) -> None:
            if area_id not in robot["areas"]:
                raise KeyError(area_id)
            robot["selected_area"] = area_id

        await self._async_mutate_area_metadata(serial_number, select)

    def plan(self, serial_number: str, plan_id: str | None = None) -> dict[str, Any]:
        """Return one saved plan by ID, name, or current selection."""
        robot = self._robot(serial_number)
        plans = robot["plans"]
        requested = plan_id or robot.get("selected_plan")
        if requested in plans:
            return {"id": requested, **deepcopy(plans[requested])}
        folded = (requested or "").casefold()
        for key, value in plans.items():
            if str(value.get("name", key)).casefold() == folded:
                return {"id": key, **deepcopy(value)}
        raise KeyError(requested)

    async def async_save_plan(
        self,
        serial_number: str,
        plan_id: str,
        plan: Mapping[str, Any],
        *,
        select: bool = True,
        floor_token: str | None = None,
        room_identities: Mapping[str, str] | None = None,
    ) -> None:
        """Create or replace a validated room-native plan definition."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._user_metadata_store_transaction(serial_number):
                await self._async_save_plan(
                    serial_number,
                    plan_id,
                    plan,
                    select=select,
                    floor_token=floor_token,
                    room_identities=room_identities,
                )

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )

    async def _async_save_plan(
        self,
        serial_number: str,
        plan_id: str,
        plan: Mapping[str, Any],
        *,
        select: bool,
        floor_token: str | None,
        room_identities: Mapping[str, str] | None,
    ) -> None:
        """Create or replace a validated room-native plan definition."""
        robot = self._robot(serial_number)
        before = deepcopy(robot)
        plans = robot["plans"]
        if plan_id not in plans and _is_manual_room_sequence_plan_id(plan_id):
            raise ValueError("This ID is reserved for manual Map Studio room runs")
        if plan_id not in plans and len(plans) >= MAX_SAVED_PLANS_PER_ROBOT:
            raise SavedPlanLimitError(
                "A Matic robot can have at most "
                f"{MAX_SAVED_PLANS_PER_ROBOT} saved plans"
            )
        saved_plan = deepcopy(dict(plan))
        raw_rooms = saved_plan.get("rooms", [])
        previous_rooms: Sequence[object] = ()
        if isinstance(raw_rooms, Sequence) and not isinstance(raw_rooms, (str, bytes)):
            previous_plan = plans.get(plan_id, {})
            raw_previous_rooms = (
                previous_plan.get("rooms", [])
                if isinstance(previous_plan, Mapping)
                else []
            )
            previous_rooms = (
                raw_previous_rooms
                if isinstance(raw_previous_rooms, Sequence)
                and not isinstance(raw_previous_rooms, (str, bytes))
                else ()
            )
            previous_count = len(previous_rooms)
            previous_room_ids = Counter(
                str(room["room_id"])
                for room in previous_rooms
                if isinstance(room, Mapping) and room.get("room_id")
            )
            raw_room_ids = [
                str(room["room_id"])
                for room in raw_rooms
                if isinstance(room, Mapping) and room.get("room_id")
            ]
            legacy_room_reduction = (
                MAX_ROOM_SEQUENCE_SIZE
                < len(raw_rooms)
                <= MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE
                and previous_count > MAX_ROOM_SEQUENCE_SIZE
                and len(raw_rooms) < previous_count
                and len(raw_room_ids) == len(raw_rooms)
                and len(set(raw_room_ids)) == len(raw_room_ids)
                and not (Counter(raw_room_ids) - previous_room_ids)
            )
            if len(raw_rooms) > MAX_ROOM_SEQUENCE_SIZE and not legacy_room_reduction:
                raise RoomSequenceLimitError(
                    f"A plan can include at most {MAX_ROOM_SEQUENCE_SIZE} rooms"
                )
        prior_rooms = {
            str(room.get("room_id")): room
            for room in previous_rooms
            if isinstance(room, Mapping) and room.get("room_id")
        }
        normalized_rooms: list[dict[str, Any]] = []
        shared_updates: list[tuple[str, dict[str, Any]]] = []
        reset_private_progress: set[str] = set()
        binding_error: CadenceBindingError | None = None
        shared_cadence = self._robot(serial_number).get("shared_room_cadence", {})
        room_identities = room_identities or {}

        def valid_binding_token(value: object) -> bool:
            """Accept only tokens produced by the native binding helpers."""
            return (
                isinstance(value, str)
                and len(value) == 64
                and all(char in "0123456789abcdef" for char in value)
            )

        for raw_room in saved_plan.get("rooms", []):
            if not isinstance(raw_room, Mapping):
                raise ValueError("plan contains an invalid room")
            room = deepcopy(dict(raw_room))
            room_id = str(room.get("room_id", ""))
            inherited = prior_rooms.get(room_id, {})
            identity = room_identities.get(room_id) or inherited.get("cadence_identity")
            if (
                room_identities.get(room_id)
                and inherited.get("cadence_identity")
                and room_identities[room_id] != inherited["cadence_identity"]
            ):
                reset_private_progress.add(room_id)
            prior_cadence = (
                self._robot(serial_number)["plan_room_cadence"]
                .get(plan_id, {})
                .get(room_id)
            )
            if (
                identity is not None
                and isinstance(prior_cadence, Mapping)
                and prior_cadence.get("identity") != identity
            ):
                # Legacy progress without a map binding cannot be adopted by
                # the first verified floor identity during an edit.
                reset_private_progress.add(room_id)
            old_policy = inherited.get("cadence")
            try:
                normalized_old_policy = (
                    normalize_cadence_policy(
                        old_policy,
                        cleaning_mode=str(inherited.get("cleaning_mode", "vacuum")),
                        coverage_setting=str(
                            inherited.get("coverage_setting", "standard")
                        ),
                    )
                    if old_policy is not None
                    else None
                )
            except CoverageCadenceRequiresVacuumError:
                # Keep the previous shared-policy comparison meaningful when
                # repairing only the room's incompatible cleaning mode.
                normalized_old_policy = normalize_cadence_policy(
                    old_policy,
                    cleaning_mode="vacuum",
                    coverage_setting=str(inherited.get("coverage_setting", "standard")),
                )
            except ValueError:
                normalized_old_policy = None
            # An omitted field must not silently discard an inherited policy
            # that is inapplicable to the selected mode. Explicitly clear it
            # or choose a compatible mode before saving the plan.
            cadence_value = room.get("cadence", normalized_old_policy)
            if cadence_value is not None:
                policy = normalize_cadence_policy(
                    cadence_value,
                    cleaning_mode=str(room.get("cleaning_mode", "vacuum")),
                    coverage_setting=str(room.get("coverage_setting", "standard")),
                )
                schedule = shared_cadence.get(room_id)
                policy_marker = {
                    key: value for key, value in policy.items() if key != "scope"
                }
                old_marker = (
                    {
                        key: value
                        for key, value in normalized_old_policy.items()
                        if key != "scope"
                    }
                    if normalized_old_policy is not None
                    else None
                )
                if (
                    policy["scope"] == "shared"
                    and isinstance(schedule, Mapping)
                    and isinstance(schedule.get("policy"), Mapping)
                    and (not identity or schedule.get("identity") in {None, identity})
                    and (
                        not isinstance(old_policy, Mapping)
                        or old_policy.get("scope") != "shared"
                        or policy_marker == old_marker
                    )
                ):
                    policy = normalize_cadence_policy(
                        {"scope": "shared", **schedule["policy"]},
                        cleaning_mode=str(room.get("cleaning_mode", "vacuum")),
                        coverage_setting=str(room.get("coverage_setting", "standard")),
                    )
                elif (
                    policy["scope"] == "plan"
                    and isinstance(old_policy, Mapping)
                    and old_policy.get("scope") == "shared"
                ):
                    reset_private_progress.add(room_id)
                active_shared = policy["scope"] == "shared" and (
                    policy["mop_every_n"] is not None
                    or policy["coverage_every_n"] is not None
                )
                if active_shared:
                    bound_identity = room_identities.get(room_id)
                    has_verified_binding = valid_binding_token(
                        floor_token
                    ) and valid_binding_token(bound_identity)
                    schedule_identity = (
                        schedule.get("identity")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    schedule_floor = (
                        schedule.get("floor_token")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    schedule_policy = (
                        schedule.get("policy")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    previously_bound_shared_room = (
                        isinstance(old_policy, Mapping)
                        and old_policy.get("scope") == "shared"
                        and valid_binding_token(inherited.get("cadence_identity"))
                        and inherited.get("cadence_identity") == schedule_identity
                    )
                    schedule_is_bound = (
                        valid_binding_token(schedule_identity)
                        and valid_binding_token(schedule_floor)
                        and floor_token is None
                        and bound_identity is None
                        and previously_bound_shared_room
                        and isinstance(schedule_policy, Mapping)
                        and dict(schedule_policy)
                        == {
                            key: value
                            for key, value in policy.items()
                            if key != "scope"
                        }
                    )
                    if not has_verified_binding and not schedule_is_bound:
                        binding_error = CadenceBindingError(
                            "active shared room cadence requires a verified floor "
                            "and room binding"
                        )
                elif policy["scope"] == "shared" and not isinstance(schedule, Mapping):
                    # A disabled shared policy is retained in the plan for
                    # compatibility, but it does not create an unbound shared
                    # schedule that a later run could mistake for durable state.
                    shared_updates = [
                        item for item in shared_updates if item[0] != room_id
                    ]
                room["cadence"] = policy
                if identity is not None:
                    room["cadence_identity"] = identity
                if policy["scope"] == "shared" and (
                    active_shared or isinstance(schedule, Mapping)
                ):
                    policy_marker = {
                        key: value for key, value in policy.items() if key != "scope"
                    }
                    schedule_policy = (
                        schedule.get("policy")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    schedule_identity = (
                        schedule.get("identity")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    schedule_floor = (
                        schedule.get("floor_token")
                        if isinstance(schedule, Mapping)
                        else None
                    )
                    if (
                        not isinstance(schedule_policy, Mapping)
                        or dict(schedule_policy) != policy_marker
                        or (identity is not None and schedule_identity != identity)
                        or (floor_token is not None and schedule_floor != floor_token)
                    ):
                        shared_updates.append((room_id, policy))
            normalized_rooms.append(room)
        saved_plan["rooms"] = normalized_rooms
        saved_plan["entries"] = self._normalized_plan_entries(
            robot, saved_plan.get("entries"), normalized_rooms
        )
        retained_room_ids = {room["room_id"] for room in normalized_rooms}
        reset_private_progress.update(set(prior_rooms) - retained_room_ids)
        changed_plan_rooms = {
            room_id
            for room_id in set(prior_rooms).union(
                room["room_id"] for room in normalized_rooms
            )
            if (
                prior_rooms.get(room_id, {}).get("cadence"),
                prior_rooms.get(room_id, {}).get("cadence_identity"),
            )
            != next(
                (
                    (room.get("cadence"), room.get("cadence_identity"))
                    for room in normalized_rooms
                    if room["room_id"] == room_id
                ),
                None,
            )
        }
        changed_plan_rooms.update(reset_private_progress)
        changed_shared_rooms = {room_id for room_id, _policy in shared_updates}
        self._assert_cadence_edit_allowed(
            serial_number,
            plan_id,
            saved_plan,
            shared_updates,
            changed_plan_rooms=changed_plan_rooms,
        )
        if binding_error is not None:
            raise binding_error
        private_records = (
            self._robot(serial_number)
            .setdefault("plan_room_cadence", {})
            .setdefault(plan_id, {})
        )
        for room_id in reset_private_progress:
            private_records.pop(room_id, None)
        for room_id, policy in shared_updates:
            room_identity = room_identities.get(room_id)
            if room_identity is None:
                room_identity = next(
                    (
                        raw.get("cadence_identity")
                        for raw in normalized_rooms
                        if raw.get("room_id") == room_id
                    ),
                    None,
                )
            schedules = self._robot(serial_number).setdefault("shared_room_cadence", {})
            schedule = schedules.get(room_id)
            if not isinstance(schedule, dict):
                schedule = {
                    "progress": {"mop": 0, "coverage": 0},
                    "identity": room_identity,
                    "native_since": dt_util.utcnow().isoformat(),
                }
                schedules[room_id] = schedule
            elif (
                room_identity is not None and schedule.get("identity") != room_identity
            ):
                # A reused room ID on a different native floor identity starts
                # a new shared schedule and cannot inherit ambiguous progress.
                schedule["progress"] = {"mop": 0, "coverage": 0}
                schedule.pop("accounting", None)
                schedule.pop("native_events", None)
                schedule.pop("native_binding", None)
                schedule["native_since"] = dt_util.utcnow().isoformat()
                schedule["identity"] = room_identity
            elif floor_token is not None and schedule.get("floor_token") != floor_token:
                # A verified floor rebind must not carry progress from an
                # older map whose room identity happened to remain stable.
                schedule["progress"] = {"mop": 0, "coverage": 0}
                schedule.pop("accounting", None)
                schedule.pop("native_events", None)
                schedule.pop("native_binding", None)
                schedule["native_since"] = dt_util.utcnow().isoformat()
            schedule["policy"] = {
                key: value for key, value in policy.items() if key != "scope"
            }
            if floor_token is not None:
                schedule["floor_token"] = floor_token
            schedule["revision"] = min(
                2_147_483_647, _stored_count(schedule, "revision") + 1
            )
        plans[plan_id] = saved_plan
        if select or robot.get("selected_plan") is None:
            robot["selected_plan"] = plan_id
        mutation_token = self._begin_cadence_mutation(
            serial_number,
            _CadenceMutation(
                plan_id,
                frozenset(changed_plan_rooms),
                frozenset(changed_shared_rooms),
            ),
        )
        try:
            await self._async_save_with_rollback(serial_number, before)
        finally:
            self._end_cadence_mutation(serial_number, mutation_token)

    @staticmethod
    def _normalized_plan_entries(
        robot: Mapping[str, Any],
        raw_entries: object,
        rooms: Sequence[Mapping[str, Any]],
    ) -> list[dict[str, Any]]:
        """Validate the entry order against the saved rooms and areas."""
        entries = plan_entries({"rooms": list(rooms), "entries": raw_entries})
        area_ids = [entry["area_id"] for entry in entries if entry["kind"] == "area"]
        if len(area_ids) > MAX_ROOM_SEQUENCE_SIZE:
            raise PlanAreaLimitError(
                f"A plan can include at most {MAX_ROOM_SEQUENCE_SIZE} custom areas"
            )
        if len(set(area_ids)) != len(area_ids):
            raise DuplicatePlanAreaError("a custom area appears more than once")
        if any(area_id not in robot["areas"] for area_id in area_ids):
            raise PlanAreaMissingError("plan custom area is missing")
        return entries

    def plans_using_area(self, serial_number: str, area_id: str) -> list[str]:
        """Return the IDs of saved plans that clean one custom area."""
        return sorted(
            plan_id
            for plan_id, plan in self._robot(serial_number)["plans"].items()
            if any(
                entry.get("kind") == "area" and entry.get("area_id") == area_id
                for entry in _stored_entries(plan)
            )
        )

    async def async_delete_plan(self, serial_number: str, plan_id: str) -> None:
        """Delete one saved plan without deleting unrelated history."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._user_metadata_store_transaction(serial_number):
                await self._async_delete_plan(serial_number, plan_id)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )

    async def _async_delete_plan(self, serial_number: str, plan_id: str) -> None:
        """Delete one saved plan without deleting unrelated history."""
        robot = self._robot(serial_number)
        active = robot.get("active_plan")
        pending = _validated_native_reconciliation(
            robot.get("pending_native_reconciliation")
        )
        if isinstance(active, Mapping) and active.get("plan_id") == plan_id:
            raise ValueError("plan cannot be deleted while it is running")
        if pending is not None and pending["plan_id"] == plan_id:
            raise ValueError(
                "plan cannot be deleted while completion is being verified"
            )
        self._assert_cadence_reservation_edit_allowed(
            serial_number,
            plan_id,
            (
                str(room.get("room_id"))
                for room in robot["plans"].get(plan_id, {}).get("rooms", [])
                if isinstance(room, Mapping) and room.get("room_id")
            ),
            (),
            deletes_plan=True,
        )
        before = deepcopy(robot)
        plan_room_ids = frozenset(
            str(room.get("room_id"))
            for room in robot["plans"].get(plan_id, {}).get("rooms", [])
            if isinstance(room, Mapping) and room.get("room_id")
        )
        robot["plans"].pop(plan_id, None)
        rotation = robot["rotations"].get(plan_id)
        if isinstance(rotation, dict):
            rotation.pop("last_managed_run", None)
        robot["rotation_resets"].pop(plan_id, None)
        robot["plan_room_cadence"].pop(plan_id, None)
        if robot.get("selected_plan") == plan_id:
            robot["selected_plan"] = next(iter(robot["plans"]), None)
        mutation_token = self._begin_cadence_mutation(
            serial_number,
            _CadenceMutation(plan_id, plan_room_ids, frozenset(), deletes_plan=True),
        )
        try:
            await self._async_save_with_rollback(serial_number, before)
        finally:
            self._end_cadence_mutation(serial_number, mutation_token)

    async def async_select_plan(self, serial_number: str, plan_id: str) -> None:
        """Persist the selected plan used by native entities."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._user_metadata_store_transaction(serial_number):
                robot = self._robot(serial_number)
                if plan_id not in robot["plans"]:
                    raise KeyError(plan_id)
                before = deepcopy(robot)
                robot["selected_plan"] = plan_id
                await self._async_save_with_rollback(serial_number, before)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )

    async def async_reset_history(
        self, serial_number: str, plan_id: str | None = None
    ) -> None:
        """Reset one plan's room and area history or all managed history."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._user_metadata_store_transaction(serial_number):
                robot = self._robot(serial_number)
                if plan_id is not None and plan_id not in robot["plans"]:
                    raise KeyError(plan_id)
                before = deepcopy(robot)
                pending = _validated_native_reconciliation(
                    robot.get("pending_native_reconciliation")
                )
                clear_reconciliation = plan_id is None or (
                    pending is not None and pending["plan_id"] == plan_id
                )
                if clear_reconciliation:
                    robot.pop("pending_native_reconciliation", None)
                if plan_id is None:
                    robot["rotations"] = {}
                    robot["rooms"] = {}
                    robot["area_history"] = {}
                    reset_at = dt_util.utcnow().isoformat()
                    reset_plan_ids = set(robot["plans"])
                    last_run = robot.get("last_run")
                    if isinstance(last_run, Mapping) and isinstance(
                        last_run.get("plan_id"), str
                    ):
                        reset_plan_ids.add(last_run["plan_id"])
                    if pending is not None:
                        reset_plan_ids.add(pending["plan_id"])
                    robot["rotation_resets"] = dict.fromkeys(reset_plan_ids, reset_at)
                else:
                    robot["rotations"].pop(plan_id, None)
                    robot["rotation_resets"][plan_id] = dt_util.utcnow().isoformat()
                await self._async_save_with_rollback(serial_number, before)
                if clear_reconciliation:
                    self.cancel_reconciliation_tasks(serial_number)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            notify=True,
            reject_on_admission_close=True,
        )

    def rooms_for_plan(
        self,
        serial_number: str,
        room_map: Mapping[str, str],
        plan_id: str | None = None,
    ) -> tuple[dict[str, Any], list[CleaningRoom]]:
        """Resolve a saved plan's rooms against the robot's live map."""
        plan = self.plan(serial_number, plan_id)
        if not plan.get("enabled", True):
            raise PlanDisabledError("plan is disabled")
        raw = plan.get("rooms", [])
        if not isinstance(raw, list) or not raw:
            raise EmptyPlanError("plan has no rooms")
        if any(not isinstance(room, Mapping) for room in raw):
            raise ValueError("plan contains an invalid room")
        return plan, resolve_rooms(raw, dict(room_map))

    def preview(
        self,
        serial_number: str,
        room_map: Mapping[str, str],
        plan_id: str | None = None,
        *,
        floor_token: str | None = None,
        room_identities: Mapping[str, str] | None = None,
        intelligent: bool | None = None,
        floor_plan: FloorPlan | None = None,
    ) -> dict[str, Any]:
        """Return the next complete execution order without changing state.

        Intelligent rotation ranks rooms and custom areas together. Saved
        order preserves every entry's exact position. Areas must match the map.
        """
        plan = self.plan(serial_number, plan_id)
        entries = plan_entries(plan)
        areas = [entry for entry in entries if entry["kind"] == "area"]
        area_projections: dict[str, dict[str, Any]] = {}
        if not areas:
            plan, rooms = self.rooms_for_plan(serial_number, room_map, plan["id"])
        else:
            if not plan.get("enabled", True):
                raise PlanDisabledError("plan is disabled")
            raw = plan.get("rooms", [])
            if not isinstance(raw, list) or any(
                not isinstance(room, Mapping) for room in raw
            ):
                raise ValueError("plan contains an invalid room")
            rooms = resolve_rooms(raw, dict(room_map))
            area_projections = {
                entry["area_id"]: self._preview_area(serial_number, entry, floor_plan)
                for entry in areas
            }
        use_intelligent = (
            plan.get("run_behavior", "intelligent") == "intelligent"
            if intelligent is None
            else intelligent
        )
        room_by_id = {room.room_id: room for room in rooms}
        targets: list[CleaningRoom | AreaLeg] = [
            AreaLeg(
                entry["area_id"],
                area_projections[entry["area_id"]]["name"],
                entry["cleaning_mode"],
                entry["coverage_setting"],
                area_projections[entry["area_id"]]["binding_fingerprint"],
            )
            if entry["kind"] == "area"
            else room_by_id[entry["room_id"]]
            for entry in entries
        ]
        candidates = self._rotation_candidates(serial_number, plan["id"], targets)
        ordered_candidates = (
            sorted(candidates, key=_rotation_sort_key)
            if use_intelligent
            else candidates
        )
        ordered_targets = [candidate.room for candidate in ordered_candidates]
        chosen = [
            target for target in ordered_targets if isinstance(target, CleaningRoom)
        ]
        effective, cadence = self.resolve_cadence(
            serial_number,
            plan["id"],
            chosen,
            floor_token=floor_token,
            room_identities=room_identities,
        )
        preview_rooms = [
            {**asdict(room), "cadence": cadence[room.room_id]} for room in effective
        ]
        effective_by_id = {room["room_id"]: room for room in preview_rooms}
        preview_entries = [
            area_projections[target.area_id]
            if isinstance(target, AreaLeg)
            else {"kind": "room", **effective_by_id[target.room_id]}
            for target in ordered_targets
        ]
        return {
            "valid": True,
            "plan_id": plan["id"],
            "plan_name": plan.get("name", plan["id"]),
            "intelligent": use_intelligent,
            "run_behavior": plan.get("run_behavior", "intelligent"),
            "rotation_basis": (
                "least_recent_opportunity" if use_intelligent else "saved_order"
            ),
            "rooms": preview_rooms,
            "entries": preview_entries,
            **({"area_count": len(areas)} if areas else {}),
            "rotation": _rotation_details(
                ordered_candidates, intelligent=use_intelligent
            ),
            "room_count": len(effective),
            "return_to_base": bool(plan.get("return_to_base", True)),
            "finish_current_room": bool(plan.get("finish_current_room", False)),
            "finish_current_room_threshold": int(
                plan.get("finish_current_room_threshold", 50)
            ),
            "start_timeout": int(plan.get("start_timeout", 120)),
            "completion_timeout": int(plan.get("completion_timeout", 21600)),
        }

    def _preview_area(
        self,
        serial_number: str,
        entry: Mapping[str, Any],
        floor_plan: FloorPlan | None,
    ) -> dict[str, Any]:
        """Project one area entry, failing closed unless it fits this map."""
        area = self._robot(serial_number)["areas"].get(entry["area_id"])
        if not isinstance(area, Mapping):
            raise PlanAreaMissingError("plan custom area is missing")
        status = (
            area_binding_status(area, floor_plan)
            if floor_plan is not None
            else AreaBindingStatus.INVALID
        )
        if status is not AreaBindingStatus.CURRENT:
            raise PlanAreaMapChangedError("plan custom area is not on this map")
        return {
            "kind": "area",
            "area_id": entry["area_id"],
            "name": str(area.get("name", entry["area_id"])),
            "cleaning_mode": entry["cleaning_mode"],
            "coverage_setting": entry["coverage_setting"],
            "binding_status": status.value,
            "binding_fingerprint": plan_area_fingerprint(area),
        }

    def resolve_cadence(
        self,
        serial_number: str,
        plan_id: str | None,
        rooms: Sequence[CleaningRoom],
        *,
        floor_token: str | None = None,
        room_identities: Mapping[str, str] | None = None,
        use_shared_schedule: bool = False,
        apply_due_settings: bool = True,
    ) -> tuple[list[CleaningRoom], dict[str, dict[str, Any]]]:
        """Resolve per-room effective settings from one durable policy source."""
        robot = self._robot(serial_number)
        plan = robot["plans"].get(plan_id, {}) if plan_id is not None else {}
        plan_rooms = {
            str(raw.get("room_id")): raw
            for raw in plan.get("rooms", [])
            if isinstance(raw, Mapping) and raw.get("room_id")
        }
        schedules = robot.get("shared_room_cadence", {})
        room_identities = room_identities or {}
        resolved: list[CleaningRoom] = []
        snapshots: dict[str, dict[str, Any]] = {}
        for room in rooms:
            validation_mode = room.cleaning_mode if apply_due_settings else "vacuum"
            raw = plan_rooms.get(room.room_id, {})
            policy_value = raw.get("cadence") if isinstance(raw, Mapping) else None
            expected_identity = (
                room_identities.get(room.room_id) if room_identities else None
            )
            stored_identity = (
                raw.get("cadence_identity") if isinstance(raw, Mapping) else None
            )
            if (
                isinstance(stored_identity, str)
                and expected_identity is not None
                and stored_identity != expected_identity
                and isinstance(policy_value, Mapping)
            ):
                raise ValueError("room cadence belongs to a different map")
            policy: dict[str, Any] | None = None
            progress: Mapping[str, Any] | None = None
            if policy_value is not None and not isinstance(policy_value, Mapping):
                raise ValueError("room cadence must be an object")
            if (
                isinstance(policy_value, Mapping)
                and policy_value.get("scope") == "shared"
            ):
                schedule = (
                    schedules.get(room.room_id)
                    if isinstance(schedules, Mapping)
                    else None
                )
                if isinstance(schedule, Mapping) and isinstance(
                    schedule.get("policy"), Mapping
                ):
                    if (
                        expected_identity is not None
                        and schedule.get("identity") != expected_identity
                    ):
                        raise ValueError(
                            "shared room cadence belongs to a different map"
                        )
                    if (
                        floor_token is not None
                        and schedule.get("floor_token") is not None
                        and schedule.get("floor_token") != floor_token
                    ):
                        raise ValueError(
                            "shared room cadence belongs to a different map"
                        )
                    policy = normalize_cadence_policy(
                        {"scope": "shared", **schedule["policy"]},
                        # Shared schedules are defined against their saved normal
                        # vacuum mode. A one-time caller's selected mode is an
                        # override, not a redefinition of that schedule.
                        cleaning_mode=(
                            "vacuum"
                            if use_shared_schedule
                            else str(raw.get("cleaning_mode", "vacuum"))
                        ),
                        coverage_setting=room.coverage_setting,
                    )
                    progress = schedule.get("progress")
                elif (
                    policy_value.get("mop_every_n") is not None
                    or policy_value.get("coverage_every_n") is not None
                ):
                    raise ValueError("shared room cadence is unavailable")
            elif use_shared_schedule:
                schedule = (
                    schedules.get(room.room_id)
                    if isinstance(schedules, Mapping)
                    else None
                )
                if isinstance(schedule, Mapping) and isinstance(
                    schedule.get("policy"), Mapping
                ):
                    if (
                        expected_identity is not None
                        and schedule.get("identity") != expected_identity
                    ):
                        raise ValueError(
                            "shared room cadence belongs to a different map"
                        )
                    if (
                        floor_token is not None
                        and schedule.get("floor_token") is not None
                        and schedule.get("floor_token") != floor_token
                    ):
                        raise ValueError(
                            "shared room cadence belongs to a different map"
                        )
                    policy = normalize_cadence_policy(
                        {"scope": "shared", **schedule["policy"]},
                        # A manual one-time mode must not invalidate the shared
                        # schedule it is borrowing.
                        cleaning_mode="vacuum",
                        coverage_setting=room.coverage_setting,
                    )
                    progress = schedule.get("progress")
            elif isinstance(policy_value, Mapping) and plan_id is not None:
                policy = normalize_cadence_policy(
                    policy_value,
                    cleaning_mode=validation_mode,
                    coverage_setting=room.coverage_setting,
                )
                plan_records = robot["plan_room_cadence"].get(plan_id, {})
                progress_record = (
                    plan_records.get(room.room_id, {})
                    if isinstance(plan_records, Mapping)
                    else {}
                )
                if (
                    isinstance(progress_record, Mapping)
                    and expected_identity is not None
                    and progress_record.get("identity") not in {None, expected_identity}
                ):
                    raise ValueError("room cadence progress belongs to a different map")
                blocked_modes = _unverified_cadence_modes(progress_record, policy)
                if blocked_modes:
                    raise ValueError(
                        "room cadence progress is unverified; reset "
                        + " and ".join(blocked_modes)
                        + " before use"
                    )
                progress = (
                    progress_record.get("progress")
                    if isinstance(progress_record, Mapping)
                    else None
                )
            if policy is None:
                snapshots[room.room_id] = {
                    "scope": "plan",
                    "shared_schedule_participating": use_shared_schedule,
                    "mop_every_n": None,
                    "coverage_every_n": None,
                    "periodic_coverage_setting": None,
                    "mop_progress": 0,
                    "coverage_progress": 0,
                    "mop_due": False,
                    "coverage_due": False,
                    "effective_cleaning_mode": room.cleaning_mode,
                    "effective_coverage_setting": room.coverage_setting,
                    "next_mop_in": None,
                    "next_coverage_in": None,
                    "schedule_active": False,
                }
                resolved.append(room)
                continue
            snapshot = cadence_snapshot(
                policy,
                progress,
                cleaning_mode=room.cleaning_mode,
                coverage_setting=room.coverage_setting,
            )
            snapshot["shared_schedule_participating"] = (
                use_shared_schedule or snapshot.get("scope") == "shared"
            )
            if snapshot["effective_cleaning_mode"] == "mop":
                # A borrowed vacuum-strength schedule cannot change a mop-only
                # one-time run. Due coverage stays due for a vacuum run.
                snapshot["effective_coverage_setting"] = room.coverage_setting
            if not apply_due_settings:
                # A tracked one-off may explicitly keep its chosen settings.
                # Keep the shared due state in the checkpoint so compatible
                # verified work can satisfy it, while omitted due work stays due.
                snapshot["effective_cleaning_mode"] = room.cleaning_mode
                snapshot["effective_coverage_setting"] = room.coverage_setting
            snapshot["schedule_active"] = bool(
                policy["mop_every_n"] is not None
                or policy["coverage_every_n"] is not None
            )
            snapshots[room.room_id] = snapshot
            resolved.append(
                CleaningRoom(
                    room.room_id,
                    room.name,
                    str(snapshot["effective_cleaning_mode"]),
                    str(snapshot["effective_coverage_setting"]),
                )
            )
        return resolved, snapshots

    def cadence_progress(
        self, serial_number: str, plan_id: str, room_id: str
    ) -> dict[str, int]:
        """Return current bounded progress for one room's selected scope."""
        robot = self._robot(serial_number)
        plan = robot["plans"].get(plan_id, {})
        room = next(
            (
                item
                for item in plan.get("rooms", [])
                if isinstance(item, Mapping) and item.get("room_id") == room_id
            ),
            {},
        )
        policy = room.get("cadence") if isinstance(room, Mapping) else None
        if isinstance(policy, Mapping) and policy.get("scope") == "shared":
            schedule = robot["shared_room_cadence"].get(room_id, {})
            progress = (
                schedule.get("progress", {}) if isinstance(schedule, Mapping) else {}
            )
        else:
            records = robot["plan_room_cadence"].get(plan_id, {})
            record = records.get(room_id, {}) if isinstance(records, Mapping) else {}
            progress = record.get("progress", {}) if isinstance(record, Mapping) else {}
        return {
            "mop": _stored_count(progress, "mop"),
            "coverage": _stored_count(progress, "coverage"),
        }

    def shared_cadence_delete_token(
        self, serial_number: str, room_id: str
    ) -> str | None:
        """Bind one shared-schedule deletion to its record and every consumer.

        A dialog must be refreshed if cadence progress, the schedule policy, or
        any consumer plan changes before deletion is confirmed.
        """
        robot = self._robot(serial_number)
        schedule = robot.get("shared_room_cadence", {}).get(room_id)
        if not isinstance(schedule, Mapping):
            return None
        consumers = [
            {"plan_id": plan_id, "plan": plan}
            for plan_id, plan in sorted(robot["plans"].items())
            if isinstance(plan, Mapping)
            and any(
                isinstance(room, Mapping)
                and room.get("room_id") == room_id
                and isinstance(room.get("cadence"), Mapping)
                and room["cadence"].get("scope") == "shared"
                for room in plan.get("rooms", [])
            )
        ]
        payload = {"room_id": room_id, "schedule": schedule, "consumers": consumers}
        encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(b"matic-shared-cadence-delete-v1\0" + encoded).hexdigest()

    async def async_delete_room_schedule(
        self,
        serial_number: str,
        room_id: str,
        expected_token: str,
        *,
        floor_token: str,
        identity: str,
    ) -> dict[str, Any]:
        """Delete one shared schedule and detach every saved consumer atomically."""

        async def commit(_lease: _MetadataLockLease) -> dict[str, Any]:
            async with self._user_metadata_store_transaction(serial_number):
                robot = self._robot(serial_number)
                schedule = robot.get("shared_room_cadence", {}).get(room_id)
                if not isinstance(schedule, Mapping):
                    raise SharedRoomScheduleStaleError(
                        "shared room schedule no longer exists"
                    )
                if (
                    not isinstance(floor_token, str)
                    or len(floor_token) != 64
                    or not isinstance(identity, str)
                    or len(identity) != 64
                    or schedule.get("floor_token") != floor_token
                    or schedule.get("identity") != identity
                ):
                    raise SharedRoomScheduleMapChangedError(
                        "shared room schedule belongs to a different map"
                    )
                if (
                    self.shared_cadence_delete_token(serial_number, room_id)
                    != expected_token
                ):
                    raise SharedRoomScheduleStaleError(
                        "shared room schedule changed; refresh before deleting"
                    )

                active = robot.get("active_plan")
                pending = _validated_native_reconciliation(
                    robot.get("pending_native_reconciliation")
                )
                if isinstance(active, Mapping) and active.get("room_id") == room_id:
                    raise SharedRoomScheduleLockedError(
                        "shared room schedule is in use by an active room"
                    )
                if pending is not None and pending.get("room_id") == room_id:
                    raise SharedRoomScheduleLockedError(
                        "shared room schedule is awaiting completion verification"
                    )
                reservation = self._prepared_runs.get(serial_number)
                if reservation is not None and (
                    room_id in reservation.shared_schedule_rooms
                    or (
                        reservation.plan_id
                        in {
                            plan_id
                            for plan_id, _room in self._shared_cadence_consumers(
                                robot, room_id
                            )
                        }
                        and room_id in reservation.rooms
                    )
                ):
                    raise SharedRoomScheduleLockedError(
                        "shared room schedule is reserved by a queued managed run"
                    )
                consumers = self._shared_cadence_consumers(robot, room_id)
                for mutation in self._pending_cadence_mutations.get(
                    serial_number, {}
                ).values():
                    if room_id in mutation.shared_room_ids or (
                        mutation.plan_id in {plan_id for plan_id, _room in consumers}
                        and room_id in mutation.plan_room_ids
                    ):
                        raise SharedRoomScheduleLockedError(
                            "shared room schedule is being saved"
                        )

                before = deepcopy(robot)
                shared = robot["shared_room_cadence"]
                shared.pop(room_id)
                plan_room_ids: dict[str, set[str]] = {}
                for plan_id, room in consumers:
                    room.pop("cadence", None)
                    room.pop("cadence_identity", None)
                    # A former private schedule may have left dormant counters.
                    # Removing its shared replacement must not resurrect them
                    # when this plan later creates a new private schedule.
                    private_records = robot["plan_room_cadence"].get(plan_id)
                    if isinstance(private_records, MutableMapping):
                        private_records.pop(room_id, None)
                    plan_room_ids.setdefault(plan_id, set()).add(room_id)
                mutation_tokens = [
                    self._begin_cadence_mutation(
                        serial_number,
                        _CadenceMutation(
                            plan_id,
                            frozenset(changed_rooms),
                            frozenset({room_id}),
                        ),
                    )
                    for plan_id, changed_rooms in sorted(plan_room_ids.items())
                ]
                if not mutation_tokens:
                    mutation_tokens.append(
                        self._begin_cadence_mutation(
                            serial_number,
                            _CadenceMutation("", frozenset(), frozenset({room_id})),
                        )
                    )
                try:
                    await self._async_save_with_rollback(serial_number, before)
                finally:
                    for token in mutation_tokens:
                        self._end_cadence_mutation(serial_number, token)
                return {
                    "room_id": room_id,
                    "affected_plan_ids": sorted(plan_room_ids),
                }

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )
        return cast(dict[str, Any], result)

    @staticmethod
    def _shared_cadence_consumers(
        robot: Mapping[str, Any], room_id: str
    ) -> list[tuple[str, MutableMapping[str, Any]]]:
        """Return each mutable saved room that references a shared schedule."""
        consumers: list[tuple[str, MutableMapping[str, Any]]] = []
        plans = robot.get("plans", {})
        if not isinstance(plans, Mapping):
            return consumers
        for plan_id, plan in plans.items():
            if not isinstance(plan_id, str) or not isinstance(plan, MutableMapping):
                continue
            rooms = plan.get("rooms", [])
            if not isinstance(rooms, list):
                continue
            consumers.extend(
                (plan_id, room)
                for room in rooms
                if (
                    isinstance(room, MutableMapping)
                    and room.get("room_id") == room_id
                    and isinstance(room.get("cadence"), Mapping)
                    and room["cadence"].get("scope") == "shared"
                )
            )
        return consumers

    def cadence_editor_state(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        floor_token: str | None = None,
        identity: str | None = None,
        use_shared_schedule: bool = False,
    ) -> dict[str, Any]:
        """Project editable policy and effective cadence from one authority."""
        robot = self._robot(serial_number)
        raw_room = next(
            (
                item
                for item in robot["plans"].get(plan_id, {}).get("rooms", [])
                if isinstance(item, Mapping) and item.get("room_id") == room.room_id
            ),
            None,
        )
        stored_policy = (
            raw_room.get("cadence") if isinstance(raw_room, Mapping) else None
        )
        shared_selected = use_shared_schedule or (
            isinstance(stored_policy, Mapping)
            and stored_policy.get("scope") == "shared"
        )
        if shared_selected:
            schedule = robot["shared_room_cadence"].get(room.room_id)
            if isinstance(schedule, Mapping) and isinstance(
                schedule.get("policy"), Mapping
            ):
                stored_policy = {"scope": "shared", **schedule["policy"]}
            elif use_shared_schedule:
                stored_policy = None
        policy: dict[str, Any] | None = None
        try:
            policy = (
                normalize_cadence_policy(
                    stored_policy,
                    cleaning_mode=(
                        str(raw_room.get("cleaning_mode", room.cleaning_mode))
                        if isinstance(raw_room, Mapping) and not use_shared_schedule
                        else room.cleaning_mode
                    ),
                    coverage_setting=(
                        str(raw_room.get("coverage_setting", room.coverage_setting))
                        if isinstance(raw_room, Mapping) and not use_shared_schedule
                        else room.coverage_setting
                    ),
                )
                if stored_policy is not None
                else None
            )
            if policy is not None and not shared_selected:
                records = robot["plan_room_cadence"].get(plan_id, {})
                record = (
                    records.get(room.room_id, {})
                    if isinstance(records, Mapping)
                    else {}
                )
                unverified_modes = _unverified_cadence_modes(record, policy)
                if unverified_modes:
                    return {
                        "cadence": policy,
                        "cadence_progress": None,
                        "cadence_reasons": [
                            f"{mode}_progress_unverified" for mode in unverified_modes
                        ],
                    }
            _effective, snapshots = self.resolve_cadence(
                serial_number,
                plan_id,
                [room],
                floor_token=floor_token,
                room_identities={room.room_id: identity} if identity else None,
                use_shared_schedule=use_shared_schedule,
            )
        except ValueError as err:
            message = str(err)
            if isinstance(err, CoverageCadenceRequiresVacuumError):
                # Preserve this otherwise valid policy in the editor so it
                # can be cleared or used after switching to a vacuum mode.
                policy = normalize_cadence_policy(
                    stored_policy,
                    cleaning_mode="vacuum",
                    coverage_setting=room.coverage_setting,
                )
            reason = (
                "coverage_requires_vacuum"
                if isinstance(err, CoverageCadenceRequiresVacuumError)
                else "identity_changed"
                if "different map" in message
                else "shared_schedule_unavailable"
                if "unavailable" in message
                else "cadence_progress_unverified"
                if "progress is unverified" in message
                else "invalid_cadence_policy"
            )
            return {
                "cadence": policy,
                "cadence_progress": None,
                "cadence_reasons": [reason],
            }
        progress = snapshots[room.room_id]
        return {
            "cadence": policy,
            "cadence_progress": progress,
            "cadence_reasons": [
                reason
                for reason, is_due in (
                    ("mop_due", progress["mop_due"]),
                    ("coverage_due", progress["coverage_due"]),
                )
                if is_due
            ],
        }

    async def async_reset_cadence(
        self,
        serial_number: str,
        plan_id: str,
        room_ids: Sequence[str] | None = None,
        *,
        modes: Sequence[str] | None = None,
    ) -> dict[str, list[str]]:
        """Reset selected cadence modes separately from cleaning history.

        Omitting ``modes`` preserves the original full-reset behavior. A caller
        can reset only mop or coverage cadence while retaining the other
        counter and its one-time due request.
        """

        async def commit(_lease: _MetadataLockLease) -> dict[str, list[str]]:
            async with self._user_metadata_store_transaction(serial_number):
                return await self._async_reset_cadence(
                    serial_number,
                    plan_id,
                    room_ids,
                    modes=modes,
                )

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            notify=True,
            reject_on_admission_close=True,
        )
        return cast(dict[str, list[str]], result)

    async def _async_reset_cadence(
        self,
        serial_number: str,
        plan_id: str,
        room_ids: Sequence[str] | None = None,
        *,
        modes: Sequence[str] | None = None,
    ) -> dict[str, list[str]]:
        """Apply a cadence reset while holding the per-robot plan-write lock."""
        requested_modes = set(("mop", "coverage") if modes is None else modes)
        if not requested_modes or requested_modes - {"mop", "coverage"}:
            raise ValueError("cadence reset modes must be mop and/or coverage")
        reset_modes: list[str] = [
            mode for mode in ("mop", "coverage") if mode in requested_modes
        ]
        robot = self._robot(serial_number)
        active = robot.get("active_plan")
        pending = _validated_native_reconciliation(
            robot.get("pending_native_reconciliation")
        )
        selected = set(room_ids or ())
        plan = robot["plans"].get(plan_id, {})
        plan_rooms = {
            str(room.get("room_id")): room
            for room in plan.get("rooms", [])
            if isinstance(room, Mapping) and room.get("room_id")
        }
        target_ids = [
            room_id for room_id in plan_rooms if not selected or room_id in selected
        ]
        shared_ids = {
            room_id
            for room_id in target_ids
            if isinstance(plan_rooms.get(room_id), Mapping)
            and isinstance(plan_rooms[room_id].get("cadence"), Mapping)
            and plan_rooms[room_id]["cadence"].get("scope") == "shared"
        }
        if selected - set(plan_rooms):
            raise ValueError("room is not part of the selected plan")
        if (
            isinstance(active, Mapping)
            and active.get("room_id") in target_ids
            and (
                active.get("plan_id") == plan_id or active.get("room_id") in shared_ids
            )
        ):
            raise ValueError("room cadence cannot reset while its plan is running")
        if (
            pending is not None
            and pending["room_id"] in target_ids
            and (pending["plan_id"] == plan_id or pending["room_id"] in shared_ids)
        ):
            raise ValueError(
                "room cadence cannot reset while completion is being verified"
            )
        self._assert_cadence_reservation_edit_allowed(
            serial_number, plan_id, target_ids, shared_ids
        )
        before = deepcopy(robot)
        private = robot["plan_room_cadence"].setdefault(plan_id, {})
        shared = robot["shared_room_cadence"]
        for room_id in target_ids:
            raw = plan_rooms.get(room_id, {})
            policy = raw.get("cadence") if isinstance(raw, Mapping) else None
            if isinstance(policy, Mapping) and policy.get("scope") == "shared":
                schedule = shared.get(room_id)
                if isinstance(schedule, dict):
                    # _robot() has already normalized each persisted progress
                    # record before this policy mutation begins.
                    reset_completion_progress(
                        schedule, reset_modes, at=dt_util.utcnow().timestamp()
                    )
                    policy = schedule.get("policy")
                    if isinstance(policy, dict):
                        for mode in reset_modes:
                            policy[f"do_{mode}_next"] = False
            else:
                record = private.get(room_id)
                if isinstance(record, dict):
                    progress = record["progress"]
                    for mode in reset_modes:
                        progress[mode] = 0
                    unverified = record.get("unverified_modes")
                    if isinstance(unverified, list):
                        remaining = [
                            mode
                            for mode in unverified
                            if isinstance(mode, str)
                            and mode in ("mop", "coverage")
                            and mode not in reset_modes
                        ]
                        if remaining:
                            record["unverified_modes"] = remaining
                        else:
                            record.pop("unverified_modes", None)
                policy = raw.get("cadence") if isinstance(raw, Mapping) else None
                if isinstance(policy, dict):
                    for mode in reset_modes:
                        policy[f"do_{mode}_next"] = False
        mutation_token = self._begin_cadence_mutation(
            serial_number,
            _CadenceMutation(
                plan_id,
                frozenset(set(target_ids) - shared_ids),
                frozenset(shared_ids),
            ),
        )
        try:
            await self._async_save_with_rollback(serial_number, before)
        finally:
            self._end_cadence_mutation(serial_number, mutation_token)
        return {"reset_room_ids": target_ids, "reset_modes": reset_modes}

    def _assert_cadence_edit_allowed(
        self,
        serial_number: str,
        plan_id: str,
        new_plan: Mapping[str, Any],
        shared_updates: Sequence[tuple[str, Mapping[str, Any]]],
        *,
        changed_plan_rooms: Iterable[str] = (),
    ) -> None:
        """Keep policy and frozen run settings stable through reconciliation."""
        robot = self._robot(serial_number)
        self._assert_cadence_reservation_edit_allowed(
            serial_number,
            plan_id,
            changed_plan_rooms,
            (room_id for room_id, _policy in shared_updates),
        )
        active = robot.get("active_plan")
        pending = _validated_native_reconciliation(
            robot.get("pending_native_reconciliation")
        )
        if isinstance(active, Mapping) and active.get("plan_id") == plan_id:
            active_room_id = active.get("room_id")
            old_plan = robot["plans"].get(plan_id, {})
            old_room = next(
                (
                    room
                    for room in old_plan.get("rooms", [])
                    if isinstance(room, Mapping)
                    and room.get("room_id") == active_room_id
                ),
                None,
            )
            new_room = next(
                (
                    room
                    for room in new_plan.get("rooms", [])
                    if isinstance(room, Mapping)
                    and room.get("room_id") == active_room_id
                ),
                None,
            )
            old_binding = (
                (old_room.get("cadence"), old_room.get("cadence_identity"))
                if isinstance(old_room, Mapping)
                else None
            )
            new_binding = (
                (new_room.get("cadence"), new_room.get("cadence_identity"))
                if isinstance(new_room, Mapping)
                else None
            )
            if old_binding != new_binding:
                raise ValueError("room cadence cannot change while its plan is running")
        if pending is not None and pending["plan_id"] == plan_id:
            room_id = pending["room_id"]
            old_plan = robot["plans"].get(plan_id, {})
            old_room = next(
                (
                    room
                    for room in old_plan.get("rooms", [])
                    if isinstance(room, Mapping) and room.get("room_id") == room_id
                ),
                None,
            )
            new_room = next(
                (
                    room
                    for room in new_plan.get("rooms", [])
                    if isinstance(room, Mapping) and room.get("room_id") == room_id
                ),
                None,
            )
            old_binding = (
                (old_room.get("cadence"), old_room.get("cadence_identity"))
                if isinstance(old_room, Mapping)
                else None
            )
            new_binding = (
                (new_room.get("cadence"), new_room.get("cadence_identity"))
                if isinstance(new_room, Mapping)
                else None
            )
            if old_binding != new_binding:
                raise ValueError(
                    "room cadence cannot change while completion is being verified"
                )
        if shared_updates and (
            (
                isinstance(active, Mapping)
                and active.get("room_id") in {room for room, _ in shared_updates}
            )
            or (
                pending is not None
                and pending["room_id"] in {room for room, _ in shared_updates}
            )
        ):
            raise ValueError("shared room cadence cannot change during a room run")

    def rotation_details(
        self,
        serial_number: str,
        plan_id: str,
        rooms: Sequence[CleaningRoom],
    ) -> list[dict[str, Any]]:
        """Explain the next intelligent order without changing rotation state."""
        ordered = sorted(
            self._rotation_candidates(serial_number, plan_id, rooms),
            key=_rotation_sort_key,
        )
        return _rotation_details(ordered, intelligent=True)

    def choose(
        self,
        serial_number: str,
        plan_id: str,
        rooms: list[CleaningRoom],
    ) -> list[CleaningRoom]:
        """Order rooms by their oldest trusted cleaning opportunity."""
        return [
            candidate.room
            for candidate in sorted(
                self._rotation_candidates(serial_number, plan_id, rooms),
                key=_rotation_sort_key,
            )
            if isinstance(candidate.room, CleaningRoom)
        ]

    def _rotation_candidates(
        self,
        serial_number: str,
        plan_id: str,
        rooms: Sequence[CleaningRoom | AreaLeg],
    ) -> list[_RotationCandidate]:
        """Build the shared trusted keys used by ordering and diagnostics."""
        robot = self._robot(serial_number)
        rotation = robot["rotations"].get(plan_id)
        now = dt_util.utcnow()
        reset_values = robot["rotation_resets"]
        reset_at = _latest_timestamp(
            reset_values.get(plan_id) if isinstance(reset_values, Mapping) else None,
            now=now,
        )
        candidates: list[_RotationCandidate] = []
        for index, room in enumerate(rooms):
            is_area = isinstance(room, AreaLeg)
            key = room.area_id if isinstance(room, AreaLeg) else room.room_id
            records = (
                rotation.get("areas" if is_area else "rooms", {})
                if isinstance(rotation, Mapping)
                else {}
            )
            record = records.get(key, {})
            global_record = robot["area_history" if is_area else "rooms"].get(key, {})
            if isinstance(room, AreaLeg):
                record = record if record.get("fingerprint") == room.fingerprint else {}
                global_record = (
                    global_record
                    if global_record.get("fingerprint") == room.fingerprint
                    else {}
                )
            local_opportunity = _latest_timestamp_value(
                record.get("last_opportunity"),
                record.get("last_completed"),
                now=now,
            )
            global_opportunity = _latest_timestamp_value(
                global_record.get("last_opportunity"),
                global_record.get("last_completed"),
                now=now,
            )
            if (
                reset_at is not None
                and global_opportunity is not None
                and global_opportunity[0] <= reset_at
            ):
                global_opportunity = None
            if local_opportunity is None and global_opportunity is None:
                effective = None
                source = None
            elif global_opportunity is None or (
                local_opportunity is not None
                and local_opportunity[0] >= global_opportunity[0]
            ):
                effective = local_opportunity
                source = "plan"
            else:
                effective = global_opportunity
                source = "global"
            result_record = global_record if is_area and source == "global" else record
            last_result = result_record.get("last_result")
            completion_values = _latest_timestamp_value(
                record.get("last_completed"),
                global_record.get("last_completed"),
                now=now,
            )
            if (
                reset_at is not None
                and completion_values is not None
                and completion_values[0] <= reset_at
            ):
                completion_values = None
            completion_basis = None
            if is_area and completion_values is not None:
                completion_record = (
                    record
                    if _latest_timestamp(record.get("last_completed"), now=now)
                    == completion_values[0]
                    else global_record
                )
                if completion_record.get("completion_basis") == "owned_session_ended":
                    completion_basis = "owned_session_ended"
            candidates.append(
                _RotationCandidate(
                    index=index,
                    room=room,
                    effective_timestamp=effective[0] if effective else None,
                    effective_value=effective[1] if effective else None,
                    source=source,
                    last_result=last_result if isinstance(last_result, str) else None,
                    last_completion=(
                        completion_values[1] if completion_values else None
                    ),
                    completion_basis=completion_basis,
                )
            )
        return candidates

    async def async_begin_run(
        self,
        serial_number: str,
        plan_id: str,
        run_id: str,
        room_count: int,
        *,
        trigger: str,
        service: str,
        room_roster: Sequence[tuple[str, str]] | None = None,
        provenance: str | None = None,
        finish_current_room: bool | None = None,
        finish_current_room_threshold: int | None = None,
    ) -> None:
        """Persist the bounded identity and provenance of a managed run."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._store_lock:
                robot = self._robot(serial_number)
                safe_provenance = normalize_run_provenance(provenance or trigger)
                stop_enabled, stop_threshold = _managed_stop_policy(
                    robot["plans"].get(plan_id, {})
                )
                if finish_current_room is not None:
                    stop_enabled = finish_current_room
                if finish_current_room_threshold is not None:
                    stop_threshold = _bounded_stop_threshold(
                        finish_current_room_threshold
                    )
                normalized_roster = [
                    {"id": room_id[:128], "name": room_name[:80]}
                    for room_id, room_name in (room_roster or [])
                    if isinstance(room_id, str)
                    and room_id
                    and isinstance(room_name, str)
                    and room_name
                ][:MAX_LAST_MANAGED_RUN_ROOMS]
                robot["last_run"] = {
                    "run_id": run_id,
                    "plan_id": plan_id,
                    "plan_name": self._plan_name(serial_number, plan_id),
                    "started_at": dt_util.utcnow().isoformat(),
                    "ended_at": None,
                    "outcome": "running",
                    "reason_code": "run_started",
                    "trigger": safe_provenance,
                    "provenance": safe_provenance,
                    "service": service[:128],
                    "room_count": max(0, room_count),
                    "room_roster": normalized_roster,
                    "room_roster_complete": (
                        room_roster is not None
                        and len(normalized_roster) == len(room_roster)
                        and len(room_roster) <= MAX_LAST_MANAGED_RUN_ROOMS
                    ),
                    "completed_room_count": 0,
                    "completed_room_ids": [],
                    "finish_current_room": stop_enabled,
                    "finish_current_room_threshold": stop_threshold,
                }
                await self._store.async_save(self._data)

        await self._async_run_owned_metadata(serial_number, commit, notify=True)

    async def async_claim_native_session(
        self, serial_number: str, session_id: str, *, run_id: str | None = None
    ) -> None:
        """Durably reserve our exact command UUID before sending it to the robot."""
        canonical_id = str(UUID(session_id))
        claim = hashlib.sha256(canonical_id.encode("ascii")).hexdigest()

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                robot = self._robot(serial_number)
                last_run = robot.get("last_run")
                if run_id is not None and (
                    not isinstance(last_run, dict)
                    or last_run.get("run_id") != run_id
                    or last_run.get("outcome") != "running"
                ):
                    raise ValueError("managed run no longer owns this dispatch")
                claims = robot.setdefault("managed_native_sessions", {})
                if claim in claims:
                    return False
                before = deepcopy(robot)
                claims[claim] = {"at": dt_util.utcnow().isoformat(), "run_id": run_id}
                await self._async_save_with_rollback(serial_number, before)
                return True

        await self._async_run_owned_metadata(
            serial_number, commit, reject_on_admission_close=True
        )

    async def async_set_recovery_checkpoint(
        self,
        serial_number: str,
        run_id: str,
        checkpoint: dict[str, Any],
    ) -> None:
        """Persist the resolved queue required for safe restart recovery."""
        changed = False

        async def commit(_lease: _MetadataLockLease) -> bool:
            nonlocal changed
            async with self._store_lock:
                robot = self._robot(serial_number)
                before = deepcopy(robot)
                last_run = robot.get("last_run")
                if not isinstance(last_run, dict) or last_run.get("run_id") != run_id:
                    return False
                existing = last_run.get("recovery_checkpoint", {})
                normalized_checkpoint = deepcopy(checkpoint)
                # Only the receipt writer may introduce evidence. Executor
                # snapshots can preserve it for the same accepted leg, but
                # cannot carry it into a new dispatch or a different floor.
                normalized_checkpoint.pop("coverage_evidence", None)
                evidence = coverage_evidence_from_storage(
                    existing.get("coverage_evidence")
                )
                if (
                    evidence is not None
                    and normalized_checkpoint.get("phase")
                    in {"starting", "accepted", "verifying"}
                    and all(
                        normalized_checkpoint.get(key) == existing.get(key)
                        for key in ("floor_token", "leg_index", "rooms")
                    )
                    and (
                        existing.get("phase") == "dispatching"
                        or all(
                            existing.get(key) is None
                            or normalized_checkpoint.get(key) == existing.get(key)
                            for key in (
                                "dispatched_at",
                                "native_identity_hash",
                                "history_baseline",
                            )
                        )
                    )
                ):
                    normalized_checkpoint["coverage_evidence"] = evidence.as_storage()
                cadence_by_room = _validated_cadence_snapshots(
                    normalized_checkpoint.get("cadence_by_room")
                )
                if cadence_by_room is None:
                    normalized_checkpoint.pop("cadence_by_room", None)
                else:
                    normalized_checkpoint["cadence_by_room"] = cadence_by_room
                last_run["recovery_checkpoint"] = {
                    **normalized_checkpoint,
                    **(
                        {"started_room_ids": existing["started_room_ids"]}
                        if "started_room_ids" in existing
                        else {}
                    ),
                    **(
                        {"stop_intent": existing["stop_intent"]}
                        if "stop_intent" in existing
                        else {}
                    ),
                }
                changed = True
                await self._async_save_with_rollback(serial_number, before)
                return True

        def notify_if_changed(committed: bool) -> None:
            if committed and changed:
                self._notify_listeners(serial_number)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            after_commit=notify_if_changed,
        )

    async def async_checkpoint_coverage_receipt(
        self,
        serial_number: str,
        run_id: str,
        receipt: CoverageReceipt,
        *,
        floor_plan: FloorPlan,
        room_ids: Sequence[str],
        session_id: UUID,
    ) -> bool:
        """Persist a verified dispatch only within its exact owned queue leg."""

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                robot = self._robot(serial_number)
                run = robot.get("last_run")
                checkpoint = (
                    run.get("recovery_checkpoint") if isinstance(run, dict) else None
                )
                if (
                    not isinstance(run, dict)
                    or run.get("run_id") != run_id
                    or run.get("outcome") != "running"
                    or not isinstance(checkpoint, dict)
                    or checkpoint.get("phase") != "dispatching"
                    or checkpoint.get("floor_token") != plan_floor_token(floor_plan)
                    or receipt.floor_hash != coverage_floor_hash(floor_plan)
                    or receipt.session_hash
                    != hashlib.sha256(str(session_id).encode("ascii")).hexdigest()
                ):
                    return False
                raw_rooms = checkpoint.get("rooms")
                index = checkpoint.get("leg_index")
                if (
                    not isinstance(raw_rooms, list)
                    or not raw_rooms
                    or len(raw_rooms) > MAX_ROOM_SEQUENCE_SIZE
                    or type(index) is not int
                    or index < 0
                ):
                    return False
                try:
                    legs = checkpoint_legs(checkpoint)
                except TypeError, ValueError:
                    return False
                leg = legs[index] if index < len(legs) else None
                if not isinstance(leg, list) or list(room_ids) != [
                    room.room_id for room in leg
                ]:
                    return False
                native_rooms = {room.id: room for room in floor_plan.rooms}
                bindings = []
                settings = {}
                for room in leg:
                    if room.cleaning_mode not in {"vacuum", "vacuum_and_mop"}:
                        continue
                    if room.room_id not in native_rooms:
                        return False
                    region = coverage_region_hash(
                        native_rooms[room.room_id].protocol_id
                    )
                    bindings.append((room.room_id, region))
                    settings[region] = room.coverage_setting
                if settings != {
                    room.region_hash: room.coverage_setting.value
                    for room in receipt.rooms
                }:
                    return False
                evidence = CoverageEvidence(receipt, tuple(sorted(bindings)))
                if coverage_evidence_from_storage(evidence.as_storage()) is None:
                    return False
                before = deepcopy(robot)
                checkpoint["coverage_evidence"] = evidence.as_storage()
                await self._async_save_with_rollback(serial_number, before)
                return True

        return bool(
            await self._async_run_owned_metadata(
                serial_number, commit, reject_on_admission_close=True
            )
        )

    def coverage_receipt(
        self, serial_number: str, run_id: str | None
    ) -> CoverageReceipt | None:
        """Read the current run's bounded receipt without exposing native IDs."""
        run = self._robot(serial_number).get("last_run")
        if (
            run_id is None
            or not isinstance(run, dict)
            or run.get("run_id") != run_id
            or run.get("outcome") != "running"
        ):
            return None
        checkpoint = run.get("recovery_checkpoint")
        evidence = coverage_evidence_from_storage(
            checkpoint.get("coverage_evidence")
            if isinstance(checkpoint, dict)
            else None
        )
        return evidence.receipt if evidence is not None else None

    async def async_checkpoint_mixed_session(
        self, serial_number: str, run_id: str, session_identity_hash: str
    ) -> None:
        """Persist the generated native identity before mixed START is sent."""

        async def commit(_lease: _MetadataLockLease) -> None:
            async with self._store_lock:
                if len(session_identity_hash) != 64 or any(
                    char not in "0123456789abcdef" for char in session_identity_hash
                ):
                    raise ValueError(
                        "mixed session identity must be a SHA-256 fingerprint"
                    )
                run = self._robot(serial_number).get("last_run")
                checkpoint = (
                    run.get("recovery_checkpoint") if isinstance(run, dict) else None
                )
                if (
                    not isinstance(run, dict)
                    or run.get("run_id") != run_id
                    or run.get("outcome") != "running"
                    or not isinstance(checkpoint, dict)
                    or checkpoint.get("phase") != "dispatching"
                    or checkpoint.get("mixed_settings") is not True
                    or not _dispatching_room_leg(checkpoint)
                ):
                    raise HomeAssistantError(
                        "Mixed mission checkpoint is not dispatchable"
                    )
                checkpoint["mixed_initial_session_hash"] = session_identity_hash
                await self._store.async_save(self._data)

        await self._async_run_owned_metadata(serial_number, commit, notify=True)

    async def async_prepare_mixed_dispatch_stop(
        self, serial_number: str, run_id: str, session_identity_hash: str
    ) -> None:
        """Persist an at-most-once STOP intent for an exact partial mission."""
        if serial_number in self._metadata_admission_closed:
            return
        run = self._robot(serial_number).get("last_run")
        checkpoint = run.get("recovery_checkpoint") if isinstance(run, dict) else None
        if (
            not isinstance(run, dict)
            or run.get("run_id") != run_id
            or run.get("outcome") != "running"
            or not isinstance(checkpoint, dict)
            or checkpoint.get("phase") != "dispatching"
            or checkpoint.get("mixed_initial_session_hash") != session_identity_hash
            or checkpoint.get("stop_intent") not in {None, "after_room"}
        ):
            raise HomeAssistantError("Mixed mission STOP no longer owns its checkpoint")
        checkpoint["stop_intent"] = "immediate"
        self.mark_stop_pending(serial_number, run_id=run_id)
        await self._async_save_and_notify(serial_number)

    async def async_rollback_mixed_dispatch_stop(
        self, serial_number: str, run_id: str, session_identity_hash: str
    ) -> None:
        """Roll back a STOP fence only when transport proves no bytes were sent."""
        if serial_number in self._metadata_admission_closed:
            return
        run = self._robot(serial_number).get("last_run")
        checkpoint = run.get("recovery_checkpoint") if isinstance(run, dict) else None
        if (
            not isinstance(run, dict)
            or run.get("run_id") != run_id
            or not isinstance(checkpoint, dict)
            or checkpoint.get("mixed_initial_session_hash") != session_identity_hash
            or checkpoint.get("stop_intent") != "immediate"
            or self._robot(serial_number).get(STOP_FENCE_RUN_ID) != run_id
        ):
            return
        checkpoint.pop("stop_intent", None)
        self.clear_stop_pending(serial_number)
        await self._async_save_and_notify(serial_number)

    async def async_checkpoint_stop_intent(
        self, serial_number: str, behavior: str, *, run_id: str | None
    ) -> None:
        """Do not lose a user's stop request if HA restarts before completion."""

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._user_metadata_store_transaction(serial_number):
                run = self._robot(serial_number).get("last_run")
                checkpoint = (
                    run.get("recovery_checkpoint") if isinstance(run, dict) else None
                )
                if (
                    run_id is None
                    or not isinstance(run, dict)
                    or run.get("run_id") != run_id
                    or not isinstance(checkpoint, dict)
                ):
                    return False
                checkpoint["stop_intent"] = behavior
                if behavior == "after_room":
                    self.finish_room_event(serial_number).set()
                elif behavior == "immediate":
                    self.finish_room_event(serial_number).clear()
                await self._store.async_save(self._data)
                return True

        def notify_if_changed(committed: bool) -> None:
            if committed:
                self._notify_listeners(serial_number)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            after_commit=notify_if_changed,
            reject_on_admission_close=True,
        )

    def recovery_run(self, serial_number: str) -> dict[str, Any] | None:
        """Return private local recovery state, never exposed by entity snapshots."""
        run = self._robot(serial_number).get("last_run")
        if isinstance(run, dict) and run.get("outcome") == "running":
            if isinstance(run.get("recovery_checkpoint"), dict):
                return deepcopy(run)
        return None

    async def async_retire_recovery(self, serial_number: str, reason: str) -> None:
        """Withdraw queue ownership when an entry is disabled or removed."""
        if (run := self.recovery_run(serial_number)) is not None:
            await self.async_finish_run(
                serial_number,
                run["run_id"],
                "unverified",
                reason,
                run.get("completed_room_count", 0),
                cause="home_assistant",
            )

    async def async_mark_recovery_status(
        self, serial_number: str, status: str, *, reason: str
    ) -> None:
        """Publish reconnection state without inventing a robot outcome."""

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                last_run = self._robot(serial_number).get("last_run")
                if (
                    not isinstance(last_run, dict)
                    or last_run.get("outcome") != "running"
                ):
                    return False
                last_run["recovery_status"] = status[:32]
                last_run["recovery_reason"] = reason[:64]
                active = self._robot(serial_number).get("active_plan")
                if isinstance(active, dict):
                    active["status"] = status
                await self._store.async_save(self._data)
                return True

        def notify_if_changed(committed: bool) -> None:
            if committed:
                self._notify_listeners(serial_number)

        await self._async_run_owned_metadata(
            serial_number, commit, after_commit=notify_if_changed
        )

    async def async_finish_run(
        self,
        serial_number: str,
        run_id: str,
        outcome: str,
        reason_code: str,
        completed_room_count: int,
        *,
        completed_room_ids: Sequence[str] | None = None,
        terminal_activity: str | None = None,
        cause: str = "unknown",
        entity_id: str | None = None,
        context: Context | None = None,
    ) -> bool:
        """Finish one matching run as an owned sticky metadata transaction."""

        async def commit(
            _lease: _MetadataLockLease,
        ) -> tuple[bool, list[dict[str, Any]]]:
            async with self._store_lock:
                return await self._async_finish_run_transaction(
                    serial_number,
                    run_id,
                    outcome,
                    reason_code,
                    completed_room_count,
                    completed_room_ids=completed_room_ids,
                    terminal_activity=terminal_activity,
                    cause=cause,
                )

        def after_commit(result: tuple[bool, list[dict[str, Any]]]) -> None:
            committed, unfinished = result
            if not committed:
                return
            self._notify_listeners(serial_number)
            for room in unfinished:
                self.hass.bus.async_fire(
                    f"{DOMAIN}_room_ended_unverified",
                    {
                        **({"entity_id": entity_id} if entity_id else {}),
                        **room,
                        "run_id": run_id,
                        "reason_code": "unverified_completion",
                        "cause": "unknown",
                    },
                    context=context,
                )

        result = await self._async_run_owned_metadata(
            serial_number, commit, after_commit=after_commit
        )
        return bool(result and result[0])

    async def _async_finish_run_transaction(
        self,
        serial_number: str,
        run_id: str,
        outcome: str,
        reason_code: str,
        completed_room_count: int,
        *,
        completed_room_ids: Sequence[str] | None,
        terminal_activity: str | None,
        cause: str,
    ) -> tuple[bool, list[dict[str, Any]]]:
        """Persist one terminal managed-run outcome when its ID still matches."""
        robot = self._robot(serial_number)
        last_run = robot.get("last_run")
        if not isinstance(last_run, dict) or last_run.get("run_id") != run_id:
            return False, []
        if completed_room_ids is not None:
            saved_completed_ids = last_run.setdefault("completed_room_ids", [])
            if isinstance(saved_completed_ids, list):
                for room_id in completed_room_ids:
                    if isinstance(room_id, str) and room_id not in saved_completed_ids:
                        saved_completed_ids.append(room_id)
        room_count = last_run.get("room_count")
        max_rooms = room_count if isinstance(room_count, int) and room_count >= 0 else 0
        recorded_at = dt_util.utcnow().isoformat()
        docked = last_run.get("outcome") == "stopped_docked"
        ended_at = last_run.get("ended_at") if docked else recorded_at
        unfinished = _close_unfinished_room_records(
            robot,
            plan_id=last_run["plan_id"],
            run_id=run_id,
            ended_at=recorded_at,
        )
        _close_unfinished_area_records(robot, run_id=run_id, ended_at=recorded_at)
        stored_completed_count = _stored_count(last_run, "completed_room_count")
        was_completed = last_run.get("outcome") == "completed"
        completed = was_completed or (
            last_run.get("native_reconciled_completion") is True
            and max_rooms > 0
            and stored_completed_count >= max_rooms
        )
        last_run.update(
            {
                "ended_at": ended_at,
                "outcome": (
                    "stopped_docked"
                    if docked
                    else "completed"
                    if completed
                    else normalize_run_outcome(outcome)
                ),
                "reason_code": (
                    "stopped_docked"
                    if docked
                    else last_run.get("reason_code", "all_rooms_verified")
                    if was_completed
                    else "all_rooms_verified"
                    if completed
                    else reason_code[:64]
                ),
                "cause": (
                    "managed_cancellation"
                    if docked
                    else last_run.get("cause", "verified_completion")
                    if was_completed
                    else "verified_completion"
                    if completed
                    else cause[:64]
                ),
                "completed_room_count": min(
                    max(0, max(completed_room_count, stored_completed_count)),
                    max_rooms,
                ),
            }
        )
        last_run.pop("recovery_checkpoint", None)
        last_run.pop("native_reconciled_completion", None)
        last_run.pop("recovery_status", None)
        last_run.pop("recovery_reason", None)
        active = robot.get("active_plan")
        if isinstance(active, dict) and active.get("run_id") == run_id:
            robot["active_plan"] = None
        if terminal_activity is not None and not docked:
            last_run["terminal_activity"] = terminal_activity[:64]
        _sync_last_managed_run(robot, last_run, create=True)
        try:
            await self._store.async_save(self._data)
        finally:
            # A failed save still leaves this in-memory run terminal. If HA
            # restarts before that write becomes durable, async_load rebuilds
            # ownership from the persisted checkpoint and run ID.
            self.release_prepared_run(serial_number, run_id)
        return True, unfinished

    @callback
    def active_run_id(self, serial_number: str) -> str | None:
        """Return the current managed run ID without exposing user context."""
        last_run = self._robot(serial_number).get("last_run")
        if isinstance(last_run, dict) and last_run.get("outcome") == "running":
            run_id = last_run.get("run_id")
            return run_id if isinstance(run_id, str) else None
        return None

    async def async_mark_run_docked(
        self,
        serial_number: str,
        run_id: str,
        *,
        entity_id: str | None = None,
        context: Context | None = None,
        stop_fence_token: int | None = None,
    ) -> bool:
        """Close a stopped run only after a correlated final DOCK settles."""

        def mutate() -> dict[str, Any] | None:
            robot = self._robot(serial_number)
            last_run = robot.get("last_run")
            if not isinstance(last_run, dict) or last_run.get("run_id") != run_id:
                return None
            if last_run.get("outcome") not in {"running", "cancelled", "unverified"}:
                return None
            if stop_fence_token is not None and (
                self.stop_fence_token(serial_number) != stop_fence_token
                or robot.get(STOP_FENCE_RUN_ID) != run_id
            ):
                return None
            now = dt_util.utcnow().isoformat()
            ended_at = (
                now
                if last_run.get("outcome") == "running"
                else last_run.get("ended_at")
            )
            provenance = normalize_run_provenance(
                last_run.get("provenance")
                if isinstance(last_run.get("provenance"), str)
                else None
            )
            last_run.update(
                {
                    "outcome": "stopped_docked",
                    "ended_at": ended_at,
                    "reason_code": "stopped_docked",
                    "terminal_activity": "docked",
                    "docked_at": now,
                    "provenance": provenance,
                }
            )
            _sync_last_managed_run(robot, last_run)
            if stop_fence_token is not None:
                self.clear_stop_pending(serial_number)
            return {
                **({"entity_id": entity_id} if entity_id else {}),
                "run_id": run_id,
                "plan_id": last_run.get("plan_id"),
                "outcome": "stopped_docked",
                "reason_code": "stopped_docked",
                "terminal_activity": "docked",
                "docked_at": now,
                "provenance": provenance,
            }

        def notify_docked(event_data: dict[str, Any] | None) -> None:
            if event_data is not None:
                self.hass.bus.async_fire(EVENT_PLAN_DOCKED, event_data, context=context)

        result = await self._async_mutate_and_save(
            serial_number, mutate, after_commit=notify_docked
        )
        return result is not None

    async def async_mark_started(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
    ) -> bool:
        """Record and publish the start of one room."""

        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            record = self._room(serial_number, plan_id, room)
            robot = self._robot(serial_number)
            last_run = robot.get("last_run")
            checkpoint = (
                last_run.get("recovery_checkpoint", {})
                if isinstance(last_run, dict) and last_run.get("run_id") == run_id
                else {}
            )
            started_ids = (
                checkpoint.get("started_room_ids", [])
                if isinstance(checkpoint, dict)
                else []
            )
            duplicate = run_id is not None and room.room_id in started_ids
            if not duplicate:
                record["last_started"] = now
            record["last_result"] = "running"
            if run_id is not None:
                record["run_id"] = run_id
            else:
                record.pop("run_id", None)
            robot.pop("pending_native_reconciliation", None)
            previous_active = robot.get("active_plan")
            previous_active = (
                previous_active if isinstance(previous_active, dict) else {}
            )
            recovering_same_room = (
                run_id is not None
                and (duplicate or previous_active.get("status") == "recovering")
                and previous_active.get("plan_id") == plan_id
                and previous_active.get("room_id") == room.room_id
                and previous_active.get("run_id") == run_id
            )
            robot["active_plan"] = {
                "plan_id": plan_id,
                "plan_name": self._plan_name(serial_number, plan_id),
                "room_id": room.room_id,
                "room": room.name,
                "started": (
                    previous_active.get("started", now) if recovering_same_room else now
                ),
                "status": "starting",
                "cleaning_started": (
                    previous_active.get("cleaning_started")
                    if recovering_same_room
                    else None
                ),
                "active_elapsed_seconds": (
                    previous_active.get("active_elapsed_seconds", 0)
                    if recovering_same_room
                    else 0
                ),
                "active_segment_started": (
                    previous_active.get("active_segment_started")
                    if recovering_same_room
                    else None
                ),
            }
            stop_policy = (
                last_run
                if isinstance(last_run, Mapping)
                and last_run.get("run_id") == run_id
                and _has_frozen_stop_policy(last_run)
                else checkpoint
            )
            if _has_frozen_stop_policy(stop_policy):
                robot["active_plan"].update(
                    {
                        "finish_current_room": stop_policy["finish_current_room"],
                        "finish_current_room_threshold": _bounded_stop_threshold(
                            stop_policy["finish_current_room_threshold"]
                        ),
                    }
                )
            if run_id is not None:
                robot["active_plan"]["run_id"] = run_id
                if isinstance(checkpoint, dict):
                    checkpoint["started_room_ids"] = list(
                        dict.fromkeys([*started_ids, room.room_id])
                    )
            return not duplicate

        result = await self._async_mutate_and_save(serial_number, mutate)
        return bool(result)

    async def async_mark_area_started(
        self,
        serial_number: str,
        plan_id: str,
        area: AreaLeg,
        *,
        run_id: str,
    ) -> None:
        """Publish the custom area a managed run is cleaning now.

        Dispatch alone is not a cleaning opportunity. History is recorded
        separately once the native session's owned start is confirmed.
        """

        def mutate() -> bool | None:
            robot = self._robot(serial_number)
            last_run = robot.get("last_run")
            if (
                not isinstance(last_run, dict)
                or last_run.get("run_id") != run_id
                or last_run.get("plan_id") != plan_id
                or last_run.get("outcome") != "running"
            ):
                return None
            previous = robot.get("active_plan")
            previous = previous if isinstance(previous, dict) else {}
            # A restart rejoining the same area keeps its original start.
            same_area = (
                previous.get("run_id") == run_id
                and previous.get("plan_id") == plan_id
                and previous.get("area_id") == area.area_id
            )
            robot["active_plan"] = {
                "plan_id": plan_id,
                "plan_name": self._plan_name(serial_number, plan_id),
                "area_id": area.area_id,
                "area": area.name,
                "started": previous.get("started")
                if same_area
                else dt_util.utcnow().isoformat(),
                "status": "running",
                "run_id": run_id,
            }
            if _has_frozen_stop_policy(last_run):
                robot["active_plan"].update(
                    {
                        "finish_current_room": last_run["finish_current_room"],
                        "finish_current_room_threshold": _bounded_stop_threshold(
                            last_run["finish_current_room_threshold"]
                        ),
                    }
                )
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def _async_mutate_area_history(
        self, serial_number: str, mutate: Callable[[], bool]
    ) -> bool:
        """Commit area evidence atomically; failed writes cannot publish credit."""

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                if serial_number in self._removed_robots:
                    return False
                before = deepcopy(self._robot(serial_number))
                if not mutate():
                    return False
                await self._async_save_with_rollback(serial_number, before)
                return True

        def notify(changed: bool) -> None:
            if changed:
                self._notify_listeners(serial_number)

        result = await self._async_run_owned_metadata(
            serial_number, commit, after_commit=notify
        )
        return bool(result)

    async def async_mark_area_accepted(
        self,
        serial_number: str,
        plan_id: str,
        area: AreaLeg,
        *,
        run_id: str,
        acceptance_is_current: Callable[[], bool],
    ) -> bool:
        """Record one owned cleaning opportunity, never a dispatch or a retry."""

        def mutate() -> bool:
            robot = self._robot(serial_number)
            run = robot.get("last_run")
            active = robot.get("active_plan")
            if (
                not acceptance_is_current()
                or not isinstance(run, dict)
                or run.get("run_id") != run_id
                or run.get("plan_id") != plan_id
                or run.get("outcome") != "running"
                or not isinstance(active, dict)
                or active.get("run_id") != run_id
                or active.get("area_id") != area.area_id
                or active.get("plan_id") != plan_id
            ):
                return False
            now = dt_util.utcnow().isoformat()
            rotation = self._rotation(serial_number, plan_id)
            for records in (rotation.setdefault("areas", {}), robot["area_history"]):
                record = records.get(area.area_id)
                if (
                    not isinstance(record, dict)
                    or record.get("fingerprint") != area.fingerprint
                ):
                    record = {"fingerprint": area.fingerprint}
                    records[area.area_id] = record
                if record.get("run_id") == run_id:
                    continue
                record.update(
                    {
                        "name": area.name,
                        "run_id": run_id,
                        "last_opportunity": now,
                        "last_result": "running",
                        "started_runs": _stored_count(record, "started_runs") + 1,
                    }
                )
            return True

        return await self._async_mutate_area_history(serial_number, mutate)

    async def async_mark_area_finished(
        self,
        serial_number: str,
        area: AreaLeg,
        *,
        run_id: str,
        completed: bool = False,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Record an owned session end separately from interrupted attempts.

        Firmware has no drawn-area coverage result. Completion here means an
        accepted, continuously owned session ended normally, not room coverage
        or cadence credit. Repeated recovery callbacks cannot increment twice.
        """

        def mutate() -> bool:
            robot = self._robot(serial_number)
            active = robot.get("active_plan")
            run = robot.get("last_run")
            if (
                not isinstance(active, dict)
                or active.get("run_id") != run_id
                or active.get("area_id") != area.area_id
                or not isinstance(run, dict)
                or run.get("run_id") != run_id
                or run.get("plan_id") != active.get("plan_id")
                or run.get("outcome") != "running"
                or (
                    completed
                    and (completion_is_current is None or not completion_is_current())
                )
            ):
                return False
            rotation = robot["rotations"].get(active["plan_id"], {})
            record = rotation.get("areas", {}).get(area.area_id, {})
            if completed and (
                record.get("run_id") != run_id
                or record.get("fingerprint") != area.fingerprint
            ):
                return False
            now = dt_util.utcnow().isoformat()
            for records in (rotation.get("areas", {}), robot["area_history"]):
                record = records.get(area.area_id, {})
                if (
                    record.get("run_id") != run_id
                    or record.get("fingerprint") != area.fingerprint
                ):
                    continue
                if record.get("last_completed_run_id") == run_id:
                    continue
                record["last_result"] = "completed" if completed else "interrupted"
                if completed:
                    record.update(
                        {
                            "last_completed": now,
                            "last_completed_run_id": run_id,
                            "completion_basis": "owned_session_ended",
                            "completed_runs": _stored_count(record, "completed_runs")
                            + 1,
                        }
                    )
                else:
                    record["last_interrupted"] = now
            robot["active_plan"] = None
            return True

        return await self._async_mutate_area_history(serial_number, mutate)

    async def async_mark_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Advance room history only after the room finishes.

        Native record evidence (``completed_at``/``duration_seconds``) takes
        precedence over wall-clock tracking so one multi-room leg mission can
        credit each verified room with the robot's own per-room timing.
        """

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                if completion_is_current is not None and not completion_is_current():
                    return False
                return await self._async_mark_completed(
                    serial_number,
                    plan_id,
                    room,
                    run_id=run_id,
                    completed_at=completed_at,
                    duration_seconds=duration_seconds,
                    verified_coverage_receipt=verified_coverage_receipt,
                )

        def notify_if_changed(changed: bool) -> None:
            if changed:
                self._notify_listeners(serial_number)

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            after_commit=notify_if_changed,
        )
        return bool(result)

    async def _async_mark_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
    ) -> bool:
        """Credit verified completion while owning the plan-write transaction."""
        now_value = dt_util.utcnow()
        robot = self._robot(serial_number)
        before = deepcopy(robot)
        run = robot.get("last_run")
        if run_id is not None and (
            not isinstance(run, dict)
            or run.get("run_id") != run_id
            or run.get("plan_id") != plan_id
            or run.get("outcome") != "running"
        ):
            return False
        checkpoint = run.get("recovery_checkpoint") if isinstance(run, dict) else None
        if (
            isinstance(run, dict)
            and isinstance(checkpoint, dict)
            and run.get("plan_id") == plan_id
        ):
            credited = checkpoint.setdefault("completed_room_ids", [])
            if room.room_id in credited:
                # A previous disk write may have failed after updating the
                # in-memory credit. Retry persistence, never increment twice.
                await self._store.async_save(self._data)
                return True
            credited.append(room.room_id)
        now = (
            completed_at
            if completed_at is not None
            and _latest_timestamp(completed_at, now=now_value) is not None
            else now_value.isoformat()
        )
        record = self._room(serial_number, plan_id, room)
        active = self._robot(serial_number).get("active_plan")
        duration: int | None
        if (
            isinstance(duration_seconds, int)
            and not isinstance(duration_seconds, bool)
            and duration_seconds > 0
        ):
            duration = duration_seconds
        else:
            duration = (
                _active_elapsed_seconds(active, now_value)
                if active is not None
                and active.get("plan_id") == plan_id
                and active.get("room_id") == room.room_id
                else None
            )
        if duration is not None and duration > 0:
            _record_duration_sample(record, room, duration, now)
        record["last_completed"] = now
        record["last_result"] = "completed"
        record["completed_runs"] = _stored_count(record, "completed_runs") + 1
        global_room = self._global_room(self._robot(serial_number), room)
        global_room["name"] = room.name
        global_room["last_completed"] = now
        if duration is not None and duration > 0:
            global_room["last_duration_seconds"] = duration
        global_room["completed_runs"] = _stored_count(global_room, "completed_runs") + 1
        last_run = robot.get("last_run")
        cadence_by_room = (
            checkpoint.get("cadence_by_room") if isinstance(checkpoint, dict) else None
        )
        cadence_state = (
            cadence_by_room.get(room.room_id)
            if isinstance(cadence_by_room, Mapping)
            else None
        )
        _apply_verified_cadence(
            robot,
            plan_id,
            room,
            cadence_state,
            completion_id=hashlib.sha256(
                f"{run_id or now}:{room.room_id}".encode()
            ).hexdigest(),
            completed_at=cast(datetime, dt_util.parse_datetime(now)).timestamp(),
            verified_coverage=verified_room_coverage(
                checkpoint.get("coverage_evidence")
                if isinstance(checkpoint, dict)
                else None,
                verified_coverage_receipt,
                room.room_id,
                room.cleaning_mode,
                room.coverage_setting,
                cadence_state,
            )
            if run_id is not None
            else None,
        )
        if (
            isinstance(last_run, dict)
            and last_run.get("outcome") == "running"
            and last_run.get("plan_id") == plan_id
            and (run_id is None or last_run.get("run_id") == run_id)
        ):
            # Checkpoint verified credit with room history, so a crash before
            # the plan finalizer cannot lose work already verified and saved.
            last_run["completed_room_count"] = min(
                _stored_count(last_run, "completed_room_count") + 1,
                _stored_count(last_run, "room_count"),
            )
            completed_room_ids = last_run.setdefault("completed_room_ids", [])
            if (
                isinstance(completed_room_ids, list)
                and room.room_id not in completed_room_ids
            ):
                completed_room_ids.append(room.room_id)
        active = robot.get("active_plan")
        if run_id is None or (
            isinstance(active, Mapping)
            and active.get("run_id") == run_id
            and active.get("plan_id") == plan_id
        ):
            robot["active_plan"] = None
        await self._async_save_with_rollback(serial_number, before)
        return True

    async def async_mark_ended_unverified(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> None:
        """Record an operational room handoff without claiming completion."""

        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "ended_unverified"
            record["last_ended_unverified"] = now_value.isoformat()
            record["unverified_runs"] = _stored_count(record, "unverified_runs") + 1
            active = self._robot(serial_number).get("active_plan")
            if active is not None:
                record["last_unverified_duration_seconds"] = _active_elapsed_seconds(
                    active, now_value
                )
            self._robot(serial_number)["active_plan"] = None
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_robot_ended(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        ended: RobotEnded,
        *,
        run_id: str | None,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Close a room the robot could not reach or finish, without credit.

        Work the robot started in a partly cleaned room still counts toward
        the room's schedule, like any clean, so a started mop counts as the
        due mop. A room the robot never entered counts for nothing. Like a
        completion, nothing is written once the run no longer owns the robot,
        and the credit counts once per run and room.
        """

        def mutate() -> bool | None:
            if completion_is_current is not None and not completion_is_current():
                return None
            now = dt_util.utcnow()
            robot = self._robot(serial_number)
            record = self._room(serial_number, plan_id, room)
            result = ended.result
            record["last_result"] = result
            record[f"last_{result}"] = now.isoformat()
            record[f"{result}_runs"] = _stored_count(record, f"{result}_runs") + 1
            active = robot.get("active_plan")
            if run_id is None or (
                isinstance(active, Mapping)
                and active.get("run_id") == run_id
                and active.get("plan_id") == plan_id
            ):
                robot["active_plan"] = None
            run = robot.get("last_run")
            checkpoint = (
                run.get("recovery_checkpoint") if isinstance(run, dict) else None
            )
            cadence_by_room = (
                checkpoint.get("cadence_by_room")
                if isinstance(checkpoint, dict)
                else None
            )
            # Its own id, so a later completion of the room is a second clean.
            credit_id = hashlib.sha256(
                f"{run_id}:{room.room_id}:partial".encode()
            ).hexdigest()
            if (
                ended.attempted_mode is not None
                and run_id is not None
                and isinstance(run, dict)
                and run.get("run_id") == run_id
                and run.get("plan_id") == plan_id
                and run.get("outcome") == "running"
                and isinstance(cadence_by_room, Mapping)
                and record.get("partial_credit_id") != credit_id
            ):
                # A started mop is the due mop even if the vacuum never ran.
                mode = (
                    room.cleaning_mode
                    if ended.attempted_mode in {"mop", "vacuum_and_mop"}
                    else ended.attempted_mode
                )
                _apply_verified_cadence(
                    robot,
                    plan_id,
                    replace(room, cleaning_mode=mode),
                    cadence_by_room.get(room.room_id),
                    completion_id=credit_id,
                    completed_at=now.timestamp(),
                )
                record["partial_credit_id"] = credit_id
            return True

        return bool(
            await self._async_mutate_and_save(
                serial_number,
                mutate,
                domain_locks=(self.plan_write_lock(serial_number),),
            )
        )

    async def async_mark_failed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        reason: str,
        *,
        native_reconciliation: Mapping[str, object] | None = None,
    ) -> None:
        """Persist failure separately so it never advances room history."""

        def mutate() -> bool:
            robot = self._robot(serial_number)
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "failed"
            record["last_failed"] = dt_util.utcnow().isoformat()
            record["last_error"] = reason
            record["failed_runs"] = _stored_count(record, "failed_runs") + 1
            if native_reconciliation is not None:
                pending = _validated_native_reconciliation(
                    native_reconciliation, create_expiry=True
                )
                if pending is not None:
                    _attach_cadence_state(robot, pending)
                    robot["pending_native_reconciliation"] = pending
            robot["active_plan"] = None
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_native_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        dispatched_at: datetime,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        room_identity: str | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
    ) -> bool:
        """Credit a native completion that arrived after managed cleanup.

        The native robot can finish its graceful STOP countdown after the
        managed runner has already recorded an error.  This method applies
        only to the exact pending dispatch captured by that runner and is
        therefore safe against later or superseding native sessions.
        """
        changed = False

        async def commit(_lease: _MetadataLockLease) -> bool:
            nonlocal changed
            async with self._store_lock:
                return await self._async_mark_native_completed(
                    serial_number,
                    plan_id,
                    room,
                    dispatched_at=dispatched_at,
                    completed_at=completed_at,
                    duration_seconds=duration_seconds,
                    room_identity=room_identity,
                    verified_coverage_receipt=verified_coverage_receipt,
                    changed=lambda: _set_true(),
                )

        def _set_true() -> None:
            nonlocal changed
            changed = True

        def notify_if_changed(_result: bool) -> None:
            if changed:
                self._notify_listeners(serial_number)

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.plan_write_lock(serial_number),),
            after_commit=notify_if_changed,
        )
        return bool(result)

    async def _async_mark_native_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        dispatched_at: datetime,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        room_identity: str | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        changed: Callable[[], None] | None = None,
    ) -> bool:
        """Reconcile late completion while owning the plan-write transaction."""
        robot = self._robot(serial_number)
        before = deepcopy(robot)
        pending = _validated_native_reconciliation(
            robot.get("pending_native_reconciliation")
        )
        if pending is None:
            return False
        if _native_reconciliation_expired(pending):
            robot.pop("pending_native_reconciliation", None)
            _sync_projection_after_native_reconciliation(robot, pending)
            if changed is not None:
                changed()
            await self._async_save_native_history(serial_number, before)
            return False
        if (
            pending["plan_id"] != plan_id
            or pending["room_id"] != room.room_id
            or dt_util.parse_datetime(pending["dispatched_at"]) != dispatched_at
        ):
            return False
        if _native_reconciliation_was_committed(robot, pending):
            robot.pop("pending_native_reconciliation", None)
            _sync_projection_after_native_reconciliation(robot, pending)
            if changed is not None:
                changed()
            await self._async_save_native_history(serial_number, before)
            return False
        completed_value = (
            completed_at
            if isinstance(completed_at, str)
            and _latest_timestamp(completed_at) is not None
            else dt_util.utcnow().isoformat()
        )
        room_settings = _native_completion_settings(pending, room)
        _record_native_completion(
            robot,
            plan_id,
            room,
            completed_at=completed_value,
            duration_seconds=duration_seconds,
            room_settings=room_settings,
        )
        _remember_native_reconciliation(robot, pending)
        if room_settings is not None:
            _apply_verified_cadence(
                robot,
                plan_id,
                room_settings,
                pending.get("cadence_state"),
                completion_id=hashlib.sha256(
                    (
                        f"{pending.get('run_id') or pending['dispatched_at']}:"
                        f"{room.room_id}"
                    ).encode()
                ).hexdigest(),
                completed_at=cast(
                    datetime, dt_util.parse_datetime(completed_value)
                ).timestamp(),
                current_identity=room_identity,
                validate_current_identity=True,
                verified_coverage=verified_room_coverage(
                    pending.get("coverage_evidence"),
                    verified_coverage_receipt,
                    room.room_id,
                    room_settings.cleaning_mode,
                    room_settings.coverage_setting,
                    pending.get("cadence_state"),
                ),
            )
        _repair_native_reconciled_run(robot, pending, plan_id)
        robot.pop("pending_native_reconciliation", None)
        _sync_projection_after_native_reconciliation(robot, pending)
        if changed is not None:
            changed()
        await self._async_save_native_history(serial_number, before)
        return True

    async def async_clear_native_reconciliation(
        self,
        serial_number: str,
        plan_id: str,
        room_id: str,
        dispatched_at: datetime,
    ) -> bool:
        """Durably clear one exact late-completion marker after its watcher ends."""

        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                robot = self._robot(serial_number)
                pending = _validated_native_reconciliation(
                    robot.get("pending_native_reconciliation")
                )
                if (
                    pending is None
                    or pending["plan_id"] != plan_id
                    or pending["room_id"] != room_id
                    or dt_util.parse_datetime(pending["dispatched_at"]) != dispatched_at
                ):
                    return False
                before = deepcopy(robot)
                robot.pop("pending_native_reconciliation", None)
                _sync_projection_after_native_reconciliation(robot, pending)
                applied = deepcopy(robot)
                try:
                    await self._store.async_save(self._data)
                except Exception, asyncio.CancelledError:
                    _restore_unsaved_changes(robot, before, applied)
                    raise
                return True

        def notify_if_cleared(cleared: bool) -> None:
            if cleared:
                self._notify_listeners(serial_number)

        result = await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.command_lock(serial_number),),
            after_commit=notify_if_cleared,
        )
        return bool(result)

    async def async_mark_suspended(
        self, serial_number: str, plan_id: str, room: CleaningRoom, reason: str
    ) -> None:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "suspended"
            record["last_suspended"] = now_value.isoformat()
            record["last_suspend_reason"] = reason
            record["suspended_runs"] = _stored_count(record, "suspended_runs") + 1
            active = self._robot(serial_number).get("active_plan")
            if active is not None:
                active["active_elapsed_seconds"] = _active_elapsed_seconds(
                    active, now_value
                )
                active["active_segment_started"] = None
                active["status"] = "suspended"
                active["suspend_reason"] = reason
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_verifying(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        verification_deadline: datetime | None = None,
    ) -> None:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "verifying"
            active = self._robot(serial_number).get("active_plan")
            if active is not None:
                active["active_elapsed_seconds"] = _active_elapsed_seconds(
                    active, now_value
                )
                active["active_segment_started"] = None
                active["status"] = "verifying"
                active.pop("suspend_reason", None)
            run = self._robot(serial_number).get("last_run")
            if run is not None and verification_deadline is not None:
                checkpoint = run.get("recovery_checkpoint")
                if checkpoint is not None:
                    checkpoint["phase"] = "verifying"
                    checkpoint["verification_deadline"] = (
                        verification_deadline.isoformat()
                    )
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_resumed(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> None:
        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "running"
            robot = self._robot(serial_number)
            active = robot.get("active_plan")
            if (
                active is not None
                and active.get("plan_id") == plan_id
                and active.get("room_id") == room.room_id
            ):
                active["status"] = "running"
                if not isinstance(active.get("cleaning_started"), str):
                    active["cleaning_started"] = now
                    record["last_opportunity"] = now
                    global_room = self._global_room(robot, room)
                    global_room["name"] = room.name
                    global_room["last_opportunity"] = now
                if active.get("active_segment_started") is None:
                    active["active_segment_started"] = now
                active.pop("suspend_reason", None)
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_interrupted(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        reason: str,
        *,
        native_reconciliation: Mapping[str, object] | None = None,
    ) -> None:
        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            robot = self._robot(serial_number)
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "interrupted"
            record["last_interrupted"] = now
            record["last_error"] = reason
            record["interrupted_runs"] = _stored_count(record, "interrupted_runs") + 1
            if native_reconciliation is not None:
                pending = _validated_native_reconciliation(
                    native_reconciliation, create_expiry=True
                )
                if pending is not None:
                    _attach_cadence_state(robot, pending)
                    robot["pending_native_reconciliation"] = pending
            active = robot.get("active_plan")
            if active is not None:
                robot["last_interrupted_plan"] = deepcopy(active)
            robot["active_plan"] = None
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    async def async_mark_cancelled(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> None:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self._room(serial_number, plan_id, room)
            record["last_result"] = "cancelled"
            record["last_cancelled"] = now_value.isoformat()
            record["cancelled_runs"] = _stored_count(record, "cancelled_runs") + 1
            active = self._robot(serial_number).get("active_plan")
            if active is not None:
                record["last_cancelled_duration_seconds"] = _active_elapsed_seconds(
                    active, now_value
                )
            self._robot(serial_number)["active_plan"] = None
            return True

        await self._async_mutate_and_save(serial_number, mutate)

    def current_room_timing(self, serial_number: str) -> dict[str, Any] | None:
        """Read the canonical active-time estimate for a confirmed managed room.

        This read never learns history, advances completion or writes storage.
        Stop uses the same calculation, including its unknown-baseline fallback.
        """
        robot = self._robot(serial_number)
        active = robot.get("active_plan")
        run = robot.get("last_run")
        if (
            not isinstance(active, Mapping)
            or not isinstance(run, Mapping)
            or not isinstance(active.get("room_id"), str)
            or not active["room_id"]
            or not isinstance(active.get("run_id"), str)
            or not active["run_id"]
            or run.get("run_id") != active["run_id"]
            or run.get("plan_id") != active.get("plan_id")
            or run.get("outcome") != "running"
            or self.cancellation_reason(serial_number) == "motion_replaced"
            or active.get("status") not in {"running", "suspended"}
            or not isinstance(active.get("cleaning_started"), str)
        ):
            return None
        return {
            "run_id": active["run_id"],
            "room_id": active["room_id"],
            "room": active.get("room"),
            "status": active["status"],
            **_room_timing(robot, active, dt_util.utcnow()),
        }

    def snapshot(self, serial_number: str) -> dict[str, Any]:
        """Return compact, automation-friendly plan and room history state."""
        robot = self._robot(serial_number)
        records = [
            record
            for rotation in robot["rotations"].values()
            for record in rotation["rooms"].values()
        ]
        completed_runs = sum(_stored_count(item, "completed_runs") for item in records)
        failed_runs = sum(_stored_count(item, "failed_runs") for item in records)
        cancelled_runs = sum(_stored_count(item, "cancelled_runs") for item in records)
        interrupted_runs = sum(
            _stored_count(item, "interrupted_runs") for item in records
        )
        suspended_runs = sum(_stored_count(item, "suspended_runs") for item in records)
        unverified_runs = sum(
            _stored_count(item, "unverified_runs") for item in records
        )
        last_completed = max(
            (
                str(item["last_completed"])
                for item in records
                if item.get("last_completed")
            ),
            default=None,
        )
        plans = {
            plan_id: {
                "name": plan.get("name", plan_id),
                "enabled": plan.get("enabled", True),
                "room_count": len(plan.get("rooms", [])),
            }
            for plan_id, plan in robot["plans"].items()
        }
        last_run = robot.get("last_run")
        checkpoint = (
            last_run.get("recovery_checkpoint")
            if isinstance(last_run, Mapping) and last_run.get("outcome") == "running"
            else None
        )
        pending_smart_stop = bool(
            isinstance(last_run, Mapping)
            and isinstance(last_run.get("run_id"), str)
            and isinstance(checkpoint, Mapping)
            and checkpoint.get("stop_intent") == "after_room"
            and self.finish_room_event(serial_number).is_set()
            and self.cancellation_reason(serial_number) != "motion_replaced"
        )
        active_plan = deepcopy(robot.get("active_plan"))
        if (
            pending_smart_stop
            and isinstance(last_run, Mapping)
            and isinstance(last_run.get("run_id"), str)
            and not isinstance(active_plan, dict)
        ):
            active_plan = {
                "run_id": last_run["run_id"],
                "plan_id": last_run.get("plan_id"),
                "plan_name": last_run.get("plan_name"),
                "status": "returning_to_dock",
            }
        if isinstance(active_plan, dict):
            active_plan["active_elapsed_seconds"] = _active_elapsed_seconds(
                active_plan, dt_util.utcnow()
            )
            active_plan["smart_stop_pending"] = bool(
                pending_smart_stop
                and isinstance(last_run, Mapping)
                and active_plan.get("run_id") == last_run.get("run_id")
            )
            if active_plan["smart_stop_pending"]:
                active_plan["smart_stop_phase"] = (
                    "verifying_completion"
                    if active_plan.get("status") == "verifying"
                    else "finishing_room"
                    if isinstance(active_plan.get("room_id"), str)
                    else "finishing_area"
                    if isinstance(active_plan.get("area_id"), str)
                    else "returning_to_dock"
                )
        public_last_run = deepcopy(robot.get("last_run"))
        if isinstance(public_last_run, dict):
            public_last_run.pop("recovery_checkpoint", None)
        return {
            "completed_runs": completed_runs,
            "failed_runs": failed_runs,
            "cancelled_runs": cancelled_runs,
            "interrupted_runs": interrupted_runs,
            "suspended_runs": suspended_runs,
            "unverified_runs": unverified_runs,
            "last_completed": last_completed,
            "last_completed_by_room": {
                room_id: {
                    "name": room.get("name"),
                    "at": room.get("last_completed"),
                    "duration_seconds": room.get("last_duration_seconds"),
                    "runs": _stored_count(room, "completed_runs"),
                }
                for room_id, room in robot["rooms"].items()
            },
            "robot_reported_completed_by_room": {
                room_id: {
                    "name": room.get("name"),
                    "at": room.get("robot_last_completed"),
                    "duration_seconds": room.get("robot_last_duration_seconds"),
                    "started_at": room.get("robot_last_session_started_at"),
                    "floor_mission_id": room.get(
                        "robot_last_floor_id", room.get("robot_last_invalid_floor_id")
                    ),
                    **(
                        {"floor_partition_hash": room["robot_last_partition_hash"]}
                        if isinstance(room.get("robot_last_partition_hash"), str)
                        else {}
                    ),
                    "source": (
                        "robot_native_mode_result_identity_match"
                        if isinstance(room.get("robot_last_completed"), str)
                        and isinstance(room.get("robot_last_partition_hash"), str)
                        else "robot_native_mode_result_room_name_match"
                        if isinstance(room.get("robot_last_completed"), str)
                        else "robot_native_mode_result_managed_session"
                        if room.get("robot_last_invalid_source") == "managed_session"
                        else "robot_native_mode_result_ambiguous"
                    ),
                    "excluded_modes": room.get("robot_last_conflicted_modes", []),
                }
                for room_id, room in robot["rooms"].items()
                if isinstance(room.get("robot_last_completed"), str)
                or isinstance(room.get("robot_last_invalidated_at"), str)
            },
            "native_reconciliation_pending": isinstance(
                robot.get("pending_native_reconciliation"), dict
            ),
            "plans": plans,
            "plan_history": deepcopy(robot["rotations"]),
            "selected_plan": robot.get("selected_plan"),
            "selected_plan_name": self._plan_name(
                serial_number, robot.get("selected_plan")
            ),
            "selected_area": robot.get("selected_area"),
            "selected_area_name": self._area_name(
                serial_number, robot.get("selected_area")
            ),
            "active_plan": active_plan,
            "last_interrupted_plan": deepcopy(robot.get("last_interrupted_plan")),
            "last_run": public_last_run,
        }

    def selected_area(self, serial_number: str) -> str | None:
        """Return the selected area id without copying the plan history."""
        selected: str | None = self._robot(serial_number).get("selected_area")
        return selected

    def next_run_estimate_seconds(
        self, serial_number: str, rooms: Sequence[tuple[str, str, str]]
    ) -> int | None:
        """Sum confident per-room medians at the settings the next run uses."""
        if not rooms:
            return None
        robot = self._robot(serial_number)
        total = 0
        for room_id, cleaning_mode, coverage_setting in rooms:
            expected = _expected_duration(
                {
                    "duration_history_seconds": _compatible_duration_history(
                        robot,
                        room_id,
                        {
                            "cleaning_mode": cleaning_mode,
                            "coverage_setting": coverage_setting,
                        },
                    )
                }
            )
            if expected is None:
                return None
            total += expected
        return total

    def _robot(self, serial_number: str) -> dict[str, Any]:
        robots = self._data.get("robots")
        if not isinstance(robots, dict):
            robots = {}
            self._data["robots"] = robots
        robot_value = robots.get(serial_number)
        if not isinstance(robot_value, dict):
            robot_value = {}
            if serial_number not in self._removed_robots:
                robots[serial_number] = robot_value
        robot = cast(dict[str, Any], robot_value)
        self._normalize_robot(robot)
        return robot

    @staticmethod
    def _normalize_robot(robot: dict[str, Any]) -> bool:
        """Repair malformed storage containers without inventing room history."""
        changed = False
        for key in (
            "rotations",
            "rooms",
            "plans",
            "areas",
            "area_history",
            "rotation_resets",
            "shared_room_cadence",
            "plan_room_cadence",
            "managed_native_sessions",
        ):
            if not isinstance(robot.get(key), dict):
                robot[key] = {}
                changed = True
        dedup = robot.get("native_completion_dedup")
        if not isinstance(dedup, list):
            robot["native_completion_dedup"] = []
            changed = True
        else:
            normalized_dedup = [
                key
                for key in dedup[-NATIVE_COMPLETION_DEDUP_MAX_KEYS:]
                if isinstance(key, str)
                and len(key) == 64
                and all(char in "0123456789abcdef" for char in key)
            ]
            if normalized_dedup != dedup:
                robot["native_completion_dedup"] = normalized_dedup
                changed = True
        for key in ("rooms", "plans", "areas", "area_history"):
            records = robot[key]
            for record_id, record in tuple(records.items()):
                if not isinstance(record, dict):
                    records.pop(record_id)
                    changed = True
        for plan_id, room_records in tuple(robot["plan_room_cadence"].items()):
            if not isinstance(room_records, dict):
                robot["plan_room_cadence"].pop(plan_id)
                changed = True
                continue
            for room_id, record in tuple(room_records.items()):
                if not isinstance(record, dict):
                    room_records.pop(room_id)
                    changed = True
                    continue
                progress = record.get("progress")
                normalized = {
                    "mop": _stored_count(progress, "mop"),
                    "coverage": _stored_count(progress, "coverage"),
                }
                if progress != normalized:
                    record["progress"] = normalized
                    changed = True
                raw_unverified = record.get("unverified_modes")
                normalized_unverified = (
                    [
                        mode
                        for mode in ("mop", "coverage")
                        if isinstance(raw_unverified, list) and mode in raw_unverified
                    ]
                    if isinstance(raw_unverified, list)
                    else []
                )
                if normalized_unverified:
                    if normalized_unverified != raw_unverified:
                        record["unverified_modes"] = normalized_unverified
                        changed = True
                elif "unverified_modes" in record:
                    record.pop("unverified_modes")
                    changed = True
                identity = record.get("identity")
                if identity is not None and (
                    not isinstance(identity, str) or len(identity) != 64
                ):
                    record.pop("identity", None)
                    changed = True
        for room_id, record in tuple(robot["shared_room_cadence"].items()):
            if not isinstance(record, dict) or not isinstance(
                record.get("policy"), dict
            ):
                robot["shared_room_cadence"].pop(room_id)
                changed = True
                continue
            progress = record.get("progress")
            normalized = {
                "mop": _stored_count(progress, "mop"),
                "coverage": _stored_count(progress, "coverage"),
            }
            if progress != normalized:
                record["progress"] = normalized
                changed = True
        rotations = robot["rotations"]
        for plan_id, rotation in tuple(rotations.items()):
            if not isinstance(rotation, dict):
                rotation = {"rooms": {}}
                rotations[plan_id] = rotation
                changed = True
            for kind in ("rooms", "areas"):
                if kind == "areas" and kind not in rotation:
                    continue
                records = rotation.get(kind)
                if not isinstance(records, dict):
                    records = {}
                    rotation[kind] = records
                    changed = True
                for record_id, record in tuple(records.items()):
                    if not isinstance(record, dict):
                        records.pop(record_id)
                        changed = True
                    elif kind == "rooms":
                        changed = _normalize_duration_profiles(record) or changed
        reset_values = robot["rotation_resets"]
        for plan_id, value in tuple(reset_values.items()):
            if not isinstance(value, str):
                reset_values.pop(plan_id)
                changed = True
        selected_plan = robot.get("selected_plan")
        if not isinstance(selected_plan, str) or selected_plan not in robot["plans"]:
            robot["selected_plan"] = next(iter(robot["plans"]), None)
            changed = True
        selected_area = robot.get("selected_area")
        if not isinstance(selected_area, str) or selected_area not in robot["areas"]:
            robot["selected_area"] = next(iter(robot["areas"]), None)
            changed = True
        active = robot.get("active_plan")
        if active is not None and (
            not isinstance(active, dict)
            or not isinstance(active.get("plan_id"), str)
            # A plan's custom area is active by its area ID, not a room.
            or not isinstance(active.get("room_id", active.get("area_id")), str)
        ):
            robot["active_plan"] = None
            changed = True
        elif "active_plan" not in robot:
            robot["active_plan"] = None
            changed = True
        last_run = robot.get("last_run")
        if last_run is not None and (
            not isinstance(last_run, dict)
            or not isinstance(last_run.get("run_id"), str)
            or not isinstance(last_run.get("plan_id"), str)
        ):
            robot["last_run"] = None
            changed = True
        elif "last_run" not in robot:
            robot["last_run"] = None
            changed = True
        elif isinstance(last_run, dict):
            last_run_value = cast(dict[str, Any], last_run)
            checkpoint = last_run_value.get("recovery_checkpoint")
            if isinstance(checkpoint, dict):
                if "cadence_by_room" in checkpoint:
                    normalized_cadence = _validated_cadence_snapshots(
                        checkpoint["cadence_by_room"]
                    )
                    if normalized_cadence is None:
                        checkpoint.pop("cadence_by_room", None)
                        changed = True
                    elif checkpoint["cadence_by_room"] != normalized_cadence:
                        checkpoint["cadence_by_room"] = normalized_cadence
                        changed = True
            outcome = last_run_value.get("outcome")
            if isinstance(outcome, str) and outcome != "running":
                normalized_outcome = normalize_run_outcome(outcome)
                if outcome != normalized_outcome:
                    last_run_value["outcome"] = normalized_outcome
                    changed = True
            raw_provenance = last_run_value.get("provenance") or last_run_value.get(
                "trigger"
            )
            safe_provenance = normalize_run_provenance(
                raw_provenance if isinstance(raw_provenance, str) else None
            )
            if (
                last_run_value.get("trigger") != safe_provenance
                or last_run_value.get("provenance") != safe_provenance
            ):
                last_run_value["trigger"] = safe_provenance
                last_run_value["provenance"] = safe_provenance
                changed = True
        pending = robot.get("pending_native_reconciliation")
        if pending is not None and _validated_native_reconciliation(pending) is None:
            robot.pop("pending_native_reconciliation", None)
            changed = True
        changed = _sync_verified_global_room_history(robot) or changed
        return changed

    def _plan_name(self, serial_number: str, plan_id: str | None) -> str | None:
        if plan_id is None:
            return None
        plan = self._robot(serial_number)["plans"].get(plan_id)
        if plan is None and _is_manual_room_sequence_plan_id(plan_id):
            return "Map Studio room clean"
        return str(plan.get("name", plan_id)) if plan else plan_id

    def _area_name(self, serial_number: str, area_id: str | None) -> str | None:
        if area_id is None:
            return None
        area = self._robot(serial_number)["areas"].get(area_id)
        return str(area.get("name", area_id)) if area else area_id

    def _rotation(self, serial_number: str, plan_id: str) -> dict[str, Any]:
        rotations = self._robot(serial_number)["rotations"]
        rotation = rotations.get(plan_id)
        if not isinstance(rotation, dict):
            rotation = {"rooms": {}}
            rotations[plan_id] = rotation
        return cast(dict[str, Any], rotation)

    @staticmethod
    def _global_room(
        robot: dict[str, Any], room: CleaningRoom | Room
    ) -> dict[str, Any]:
        records = robot["rooms"]
        room_id = room.room_id if isinstance(room, CleaningRoom) else room.id
        record = records.get(room_id)
        if not isinstance(record, dict):
            record = {"name": room.name, "completed_runs": 0}
            records[room_id] = record
        return cast(dict[str, Any], record)

    def _room(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> dict[str, Any]:
        records = self._rotation(serial_number, plan_id)["rooms"]
        record = records.get(room.room_id)
        if not isinstance(record, dict):
            record = {}
            records[room.room_id] = record
        _admit_room_settings(record, room)
        record.update(asdict(room))
        return cast(dict[str, Any], record)

    async def _async_save_and_notify(self, serial_number: str) -> None:
        async def commit(_lease: _MetadataLockLease) -> bool:
            async with self._store_lock:
                if serial_number in self._removed_robots:
                    return False
                await self._store.async_save(self._data)
            return True

        def notify_if_saved(saved: bool) -> None:
            if saved:
                self._notify_listeners(serial_number)

        await self._async_run_owned_metadata(
            serial_number,
            commit,
            after_commit=notify_if_saved,
            allow_closed=True,
            register_before_lock_wait=True,
        )

    async def _async_mutate_and_save(
        self,
        serial_number: str,
        mutate: Callable[[], _MetadataResult],
        *,
        domain_locks: Sequence[asyncio.Lock] = (),
        after_commit: Callable[[_MetadataResult | None], None] | None = None,
    ) -> _MetadataResult | None:
        """Serialize a sticky robot mutation before exposing it to Store."""

        async def commit(_lease: _MetadataLockLease) -> _MetadataResult | None:
            async with self._store_lock:
                if serial_number in self._removed_robots:
                    return None
                result = mutate()
                if result is None:
                    return None
                await self._store.async_save(self._data)
            return result

        def after_saved(result: _MetadataResult | None) -> None:
            if result is None:
                return
            self._notify_listeners(serial_number)
            if after_commit is not None:
                after_commit(result)

        return await self._async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=domain_locks,
            after_commit=after_saved,
        )

    async def _async_mutate_area_metadata(
        self,
        serial_number: str,
        mutate: Callable[[dict[str, Any]], None],
        *,
        precondition: Callable[[], None] | None = None,
    ) -> None:
        """Own an admitted Area metadata commit independently of its waiter."""

        async def persist(_lease: _MetadataLockLease) -> None:
            await self._async_persist_area_metadata(
                serial_number, mutate, precondition=precondition
            )

        await self._async_run_owned_metadata(
            serial_number,
            persist,
            notify=True,
            reject_on_admission_close=True,
        )

    def _register_metadata_task(
        self,
        serial_number: str,
        task: asyncio.Task[Any],
        on_done: Callable[[], None] | None = None,
    ) -> None:
        """Track an accepted metadata worker until its commit settles."""
        tasks = self._metadata_persistence_tasks.setdefault(serial_number, set())
        tasks.add(task)
        task.add_done_callback(
            lambda completed: self._metadata_task_done(
                serial_number, completed, on_done
            )
        )

    def _begin_metadata_admission(self, serial_number: str) -> None:
        """Count a caller after admission policy passes and before it queues."""
        idle = self._metadata_admission_idle.get(serial_number)
        if idle is None:
            idle = asyncio.Event()
            idle.set()
            self._metadata_admission_idle[serial_number] = idle
        self._metadata_admissions[serial_number] = (
            self._metadata_admissions.get(serial_number, 0) + 1
        )
        idle.clear()

    def _end_metadata_admission(self, serial_number: str) -> None:
        remaining = self._metadata_admissions.get(serial_number, 0) - 1
        if remaining <= 0:
            self._metadata_admissions.pop(serial_number, None)
            self._metadata_admission_idle[serial_number].set()
        else:
            self._metadata_admissions[serial_number] = remaining

    def _metadata_write_rejected(
        self,
        serial_number: str,
        *,
        allow_removed: bool,
        allow_closed: bool,
        reject_on_admission_close: bool,
    ) -> bool:
        """Apply the public-write rejection policy at every admission gate."""
        rejected = (serial_number in self._removed_robots and not allow_removed) or (
            serial_number in self._metadata_admission_closed and not allow_closed
        )
        if rejected and reject_on_admission_close:
            raise MetadataAdmissionClosedError(
                "Matic metadata is unavailable during unload"
            )
        return rejected

    @asynccontextmanager
    async def _user_metadata_store_transaction(
        self, serial_number: str
    ) -> AsyncIterator[None]:
        """Acquire the shared Store and recheck admission before a public edit."""
        async with self._store_lock:
            self._metadata_write_rejected(
                serial_number,
                allow_removed=False,
                allow_closed=False,
                reject_on_admission_close=True,
            )
            yield

    async def _async_run_owned_metadata(
        self,
        serial_number: str,
        operation: Callable[[_MetadataLockLease], Coroutine[Any, Any, _MetadataResult]],
        *,
        domain_locks: Sequence[asyncio.Lock] = (),
        notify: bool = False,
        after_commit: Callable[[_MetadataResult], None] | None = None,
        allow_removed: bool = False,
        allow_closed: bool = False,
        register_before_lock_wait: bool = False,
        reject_on_admission_close: bool = False,
    ) -> _MetadataResult | None:
        """Admit mutation after cancellable locks, then own it through settlement."""
        lease = _MetadataLockLease()
        effective_allow_closed = allow_closed and not register_before_lock_wait
        if self._metadata_write_rejected(
            serial_number,
            allow_removed=allow_removed,
            allow_closed=effective_allow_closed,
            reject_on_admission_close=reject_on_admission_close,
        ):
            return None
        self._begin_metadata_admission(serial_number)

        async def acquire_owned_locks() -> None:
            for lock in (*domain_locks, self.state_lock(serial_number)):
                await lock.acquire()
                lease.add(lock)

        async def run() -> _MetadataResult | None:
            try:
                if register_before_lock_wait:
                    await acquire_owned_locks()
                if self._metadata_write_rejected(
                    serial_number,
                    allow_removed=allow_removed,
                    allow_closed=allow_closed,
                    reject_on_admission_close=reject_on_admission_close,
                ):
                    return None
                result = await operation(lease)
                lease.release_all()
                if notify:
                    self._notify_listeners(serial_number)
                if after_commit is not None:
                    try:
                        after_commit(result)
                    except Exception:
                        _LOGGER.error("Metadata commit callback failed")
                return result
            finally:
                lease.release_all()

        if register_before_lock_wait:
            runner = run()
            try:
                task = asyncio.create_task(runner)
            except BaseException:
                runner.close()
                lease.release_all()
                self._end_metadata_admission(serial_number)
                raise
            self._register_metadata_task(serial_number, task, lease.release_all)
            self._end_metadata_admission(serial_number)
            return await asyncio.shield(task)

        lease_transferred = False
        try:
            await acquire_owned_locks()
            if self._metadata_write_rejected(
                serial_number,
                allow_removed=allow_removed,
                allow_closed=allow_closed,
                reject_on_admission_close=reject_on_admission_close,
            ):
                return None
            runner = run()
            try:
                task = asyncio.create_task(runner)
            except BaseException:
                runner.close()
                raise
            self._register_metadata_task(serial_number, task, lease.release_all)
            lease_transferred = True
        finally:
            if not lease_transferred:
                lease.release_all()
            self._end_metadata_admission(serial_number)
        return await asyncio.shield(task)

    async def _async_persist_area_metadata(
        self,
        serial_number: str,
        mutate: Callable[[dict[str, Any]], None],
        *,
        precondition: Callable[[], None] | None = None,
    ) -> None:
        """Persist current shared state while retaining its per-robot fence."""
        async with self._user_metadata_store_transaction(serial_number):
            # Do not expose an uncommitted Area change to another robot's
            # whole-root Store serialization while it is queued here.
            robots = self._data["robots"]
            robot_was_present = serial_number in robots
            robot = self._robot(serial_number)
            area_keys = ("areas", "selected_area")
            before = {key: deepcopy(robot[key]) for key in area_keys if key in robot}
            try:
                # The caller's synchronous guard and mutation share this locked
                # transaction. No await may separate them.
                if precondition is not None:
                    precondition()
                mutate(robot)
            except BaseException:
                current = {
                    key: deepcopy(robot[key]) for key in area_keys if key in robot
                }
                _restore_unsaved_changes(robot, before, current)
                if not robot_was_present:
                    robots.pop(serial_number, None)
                raise
            applied = {key: deepcopy(robot[key]) for key in area_keys if key in robot}
            try:
                await self._store.async_save(self._data)
            except Exception:
                _restore_unsaved_changes(robot, before, applied)
                if not robot_was_present:
                    empty_robot: dict[str, Any] = {}
                    self._normalize_robot(empty_robot)
                    if robot == empty_robot:
                        robots.pop(serial_number, None)
                raise

    def _metadata_task_done(
        self,
        serial_number: str,
        task: asyncio.Task[Any],
        on_done: Callable[[], None] | None = None,
    ) -> None:
        """Retrieve errors from commits whose request waiter was cancelled."""
        if on_done is not None:
            on_done()
        tasks = self._metadata_persistence_tasks.get(serial_number)
        if tasks is not None:
            tasks.discard(task)
            if not tasks:
                self._metadata_persistence_tasks.pop(serial_number, None)
        if task.cancelled():
            _LOGGER.error("Metadata persistence task was cancelled")
        elif task.exception() is not None and not isinstance(
            task.exception(), (AreaSavePreconditionError, AreaInUseError)
        ):
            _LOGGER.error("Metadata persistence task failed")

    async def _async_wait_metadata_persistence(self, serial_number: str) -> None:
        """Wait until all accepted metadata commits for a robot have settled.

        Mutation waiters receive their commit errors, while lifecycle cleanup
        only needs each worker to finish its rollback and release the state
        lock before unloading or removing the robot.
        """
        idle = self._metadata_admission_idle.get(serial_number)
        while True:
            if idle is not None:
                await idle.wait()
            tasks = tuple(self._metadata_persistence_tasks.get(serial_number, ()))
            if not tasks and not self._metadata_admissions.get(serial_number):
                return
            if tasks:
                await asyncio.gather(
                    *(asyncio.shield(task) for task in tasks), return_exceptions=True
                )

    async def _async_save_with_rollback(
        self,
        serial_number: str,
        before: dict[str, Any],
    ) -> None:
        """Restore this failed mutation without reverting later writers."""
        robot = self._robot(serial_number)
        applied = deepcopy(robot)
        try:
            await self._store.async_save(self._data)
        except Exception, asyncio.CancelledError:
            _restore_unsaved_changes(robot, before, applied)
            raise

    def _notify_listeners(self, serial_number: str) -> None:
        for listener in tuple(self._listeners.get(serial_number, ())):
            try:
                listener()
            except Exception:
                _LOGGER.error("Cleaning plan listener failed")

    async def _async_save_native_history(
        self,
        serial_number: str,
        before: dict[str, Any],
    ) -> None:
        """Retain retryable evidence and fence replacement behind this save."""
        robot = self._robot(serial_number)
        applied = deepcopy(robot)
        generation = self.motion_generation(serial_number)
        done = asyncio.Event()
        saves = self._native_history_saves.setdefault(serial_number, set())
        saves.add(done)
        try:
            await self._store.async_save(self._data)
        except Exception, asyncio.CancelledError:
            if self.motion_generation(serial_number) != generation:
                # Replacement must persist removal after this rollback finishes.
                if before.get("pending_native_reconciliation") is not None:
                    self._reconciliation_removal_pending.add(serial_number)
                before.pop("pending_native_reconciliation", None)
                applied.pop("pending_native_reconciliation", None)
            _restore_unsaved_changes(robot, before, applied)
            raise
        finally:
            saves.discard(done)
            if not saves:
                self._native_history_saves.pop(serial_number, None)
            done.set()

    async def _async_persist_reconciliation_removal(
        self, serial_number: str, removed: bool
    ) -> None:
        """Save a durable-marker removal before replacement motion dispatches."""
        pending_saves = tuple(self._native_history_saves.get(serial_number, ()))
        if removed or pending_saves:
            self._reconciliation_removal_pending.add(serial_number)
        if serial_number in self._reconciliation_removal_pending:
            for done in pending_saves:
                await done.wait()
            # A failed same-generation import can restore its marker while
            # this command waits. Remove it again before persisting ownership.
            self._robot(serial_number).pop("pending_native_reconciliation", None)
            await self._async_save_and_notify(serial_number)
            self._reconciliation_removal_pending.discard(serial_number)


def _close_unfinished_area_records(
    robot: dict[str, Any], *, ended_at: str, run_id: str | None = None
) -> bool:
    """Retain accepted opportunities without inventing success after a stop/restart."""
    changed = False
    containers = [
        robot["area_history"],
        *(rotation.get("areas", {}) for rotation in robot["rotations"].values()),
    ]
    for records in containers:
        for record in records.values():
            if record.get("last_result") == "running" and (
                run_id is None or record.get("run_id") == run_id
            ):
                record.update(
                    {
                        "last_result": "ended_unverified",
                        "last_ended_unverified": ended_at,
                    }
                )
                changed = True
    return changed


def _close_unfinished_room_records(
    robot: dict[str, Any],
    *,
    plan_id: str | None = None,
    run_id: str | None = None,
    ended_at: str | None = None,
    recovered_at: str | None = None,
) -> list[dict[str, str]]:
    """Close attempts lacking terminal evidence without inventing completion."""
    closed = []
    for record_plan_id, rotation in robot["rotations"].items():
        if plan_id is not None and record_plan_id != plan_id:
            continue
        for room_id, record in rotation["rooms"].items():
            previous = record.get("last_result")
            if (
                not isinstance(previous, str)
                or previous not in {"running", "suspended", "verifying"}
                or (run_id is not None and record.get("run_id") != run_id)
            ):
                continue
            record["last_result"] = "ended_unverified"
            record["unverified_runs"] = _stored_count(record, "unverified_runs") + 1
            if ended_at is not None:
                record["last_ended_unverified"] = ended_at
            if recovered_at is not None:
                record["recovered_at"] = recovered_at
                record["last_result_before_recovery"] = previous
            closed.append(
                {
                    "plan_id": record_plan_id,
                    "room_id": room_id,
                    "room": str(record.get("name", room_id)),
                    **{
                        key: record[key]
                        for key in ("cleaning_mode", "coverage_setting")
                        if isinstance(record.get(key), str)
                    },
                }
            )
    return closed


def _restore_unsaved_changes(
    current: dict[str, Any], before: dict[str, Any], applied: dict[str, Any]
) -> None:
    """Undo failed changes while preserving mutations after the snapshot."""
    missing = object()
    for key, value in applied.items():
        previous = before.get(key, missing)
        present = current.get(key, missing)
        if all(isinstance(item, dict) for item in (previous, value, present)):
            _restore_unsaved_changes(present, previous, value)
        elif present == value:
            if previous is missing:
                current.pop(key)
            else:
                current[key] = previous
    for key in before.keys() - applied.keys():
        if key not in current:
            current[key] = before[key]


def _elapsed_seconds(started: object, now: datetime) -> int | None:
    """Return positive elapsed wall-clock seconds from a stored ISO timestamp."""
    if not isinstance(started, str):
        return None
    parsed = dt_util.parse_datetime(started)
    if parsed is None or parsed.tzinfo is None:
        return None
    elapsed = (now - parsed).total_seconds()
    return max(1, round(elapsed))


def _stored_count(record: object, key: str) -> int:
    """Return a nonnegative persisted counter or zero."""
    value = record.get(key) if isinstance(record, Mapping) else None
    return (
        value
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0
        else 0
    )


def _migrate_room_opportunity(record: object) -> None:
    """Preserve the pre-v3 attempt ordering without claiming completion."""
    if not isinstance(record, dict):
        return
    started = record.get("last_started")
    if isinstance(started, str) and not isinstance(record.get("last_opportunity"), str):
        record["last_opportunity"] = started


def _sync_verified_global_room_history(robot: dict[str, Any]) -> bool:
    """Backfill global room statistics from verified per-plan completions."""
    changed = False
    candidates: dict[str, tuple[float, dict[str, Any]]] = {}
    for rotation in robot["rotations"].values():
        for room_key, record in rotation["rooms"].items():
            if record.get("last_result") != "completed":
                continue
            room_id = record.get("room_id", room_key)
            completed = record.get("last_completed")
            duration = record.get("last_duration_seconds")
            timestamp = _latest_timestamp(completed)
            if (
                not isinstance(room_id, str)
                or timestamp is None
                or not isinstance(duration, int | float)
                or isinstance(duration, bool)
                or not math.isfinite(duration)
                or duration <= 0
            ):
                continue
            current = candidates.get(room_id)
            if current is None or timestamp >= current[0]:
                candidates[room_id] = (timestamp, record)

    for room_id, (candidate_timestamp, candidate) in candidates.items():
        global_room = robot["rooms"].setdefault(room_id, {})
        global_timestamp = _latest_timestamp(global_room.get("last_completed"))
        if global_timestamp is not None and global_timestamp > candidate_timestamp:
            continue
        updates = {
            "last_completed": candidate["last_completed"],
            "last_duration_seconds": round(candidate["last_duration_seconds"]),
        }
        if isinstance(candidate.get("name"), str):
            updates["name"] = candidate["name"]
        if any(global_room.get(key) != value for key, value in updates.items()):
            global_room.update(updates)
            changed = True
    return changed


def _validated_native_reconciliation(
    value: object, *, create_expiry: bool = False
) -> dict[str, Any] | None:
    """Validate the small durable marker used to recover a late native stop."""
    if not isinstance(value, Mapping):
        return None
    plan_id = value.get("plan_id")
    room_id = value.get("room_id")
    room = value.get("room")
    dispatched_at = value.get("dispatched_at")
    if not isinstance(plan_id, str) or not plan_id.strip():
        return None
    if not isinstance(room_id, str) or not room_id.strip():
        return None
    if not isinstance(room, str) or not room.strip():
        return None
    if not isinstance(dispatched_at, str) or not dispatched_at.strip():
        return None
    parsed = dt_util.parse_datetime(dispatched_at)
    if parsed is None or parsed.tzinfo is None:
        return None
    expires_at: object
    if create_expiry:
        expires_at = (
            dt_util.utcnow() + timedelta(seconds=OEM_STOP_RECONCILIATION_SECONDS)
        ).isoformat()
    else:
        expires_at = value.get("expires_at")
    if not isinstance(expires_at, str) or not expires_at.strip():
        return None
    parsed_expiry = dt_util.parse_datetime(expires_at)
    if parsed_expiry is None or parsed_expiry.tzinfo is None:
        return None
    cleaning_mode = value.get("cleaning_mode")
    if "cleaning_mode" in value and (
        not isinstance(cleaning_mode, str)
        or cleaning_mode not in ("vacuum", "mop", "vacuum_and_mop")
    ):
        return None
    coverage_setting = value.get("coverage_setting")
    run_id = value.get("run_id")
    session_hash = value.get("session_hash")
    if "session_hash" in value and not is_session_hash(session_hash):
        return None
    result: dict[str, Any] = {
        "plan_id": plan_id,
        "room_id": room_id,
        "room": room,
        "dispatched_at": dispatched_at,
        "expires_at": expires_at,
        **(
            {"cleaning_mode": cleaning_mode}
            if isinstance(cleaning_mode, str)
            and cleaning_mode in ("vacuum", "mop", "vacuum_and_mop")
            else {}
        ),
        **(
            {"coverage_setting": coverage_setting}
            if isinstance(coverage_setting, str)
            and coverage_setting in ("quick", "standard", "heavy_duty")
            else {}
        ),
        **(
            {"run_id": run_id}
            if isinstance(run_id, str) and 0 < len(run_id) <= 64
            else {}
        ),
    }
    if session_hash is not None:
        result["session_hash"] = session_hash
    cadence_state = _validated_cadence_snapshot(value.get("cadence_state"))
    if cadence_state is not None:
        result["cadence_state"] = cadence_state
    evidence = coverage_evidence_from_storage(value.get("coverage_evidence"))
    if evidence is not None and room_id in dict(evidence.room_regions):
        result["coverage_evidence"] = evidence.as_storage()
    return result


def _native_completion_settings(
    pending: Mapping[str, Any], room: Room | CleaningRoom
) -> CleaningRoom | None:
    """Return only settings frozen by this marker or its exact run checkpoint."""
    mode = pending.get("cleaning_mode")
    coverage = pending.get("coverage_setting")
    cadence_state = pending.get("cadence_state")
    if isinstance(cadence_state, Mapping):
        cadence_mode = cadence_state.get("effective_cleaning_mode")
        cadence_coverage = cadence_state.get("effective_coverage_setting")
        if (mode is not None and cadence_mode != mode) or (
            coverage is not None and cadence_coverage != coverage
        ):
            return None
        mode = cadence_mode
        coverage = cadence_coverage
    if (
        isinstance(mode, str)
        and mode in ("vacuum", "mop", "vacuum_and_mop")
        and isinstance(coverage, str)
        and coverage in ("quick", "standard", "heavy_duty")
    ):
        room_id = room.room_id if isinstance(room, CleaningRoom) else room.id
        return CleaningRoom(room_id, room.name, mode, coverage)
    return None


def _attach_cadence_state(robot: dict[str, Any], pending: dict[str, Any]) -> None:
    """Freeze the dispatched schedule into its exact late-history marker."""
    run = robot.get("last_run")
    if (
        not isinstance(run, dict)
        or run.get("run_id") != pending.get("run_id")
        or run.get("plan_id") != pending.get("plan_id")
    ):
        return
    checkpoint = run.get("recovery_checkpoint")
    by_room = (
        checkpoint.get("cadence_by_room") if isinstance(checkpoint, dict) else None
    )
    state = (
        by_room.get(pending.get("room_id")) if isinstance(by_room, Mapping) else None
    )
    cadence_state = _validated_cadence_snapshot(state)
    if cadence_state is not None:
        pending["cadence_state"] = cadence_state
    evidence = coverage_evidence_from_storage(
        checkpoint.get("coverage_evidence") if isinstance(checkpoint, dict) else None
    )
    if evidence is not None and pending["room_id"] in dict(evidence.room_regions):
        pending["coverage_evidence"] = evidence.as_storage()


def _native_reconciliation_key(pending: Mapping[str, Any]) -> str:
    """Build a bounded opaque key for one room dispatch's native completion."""
    digest = hashlib.sha256(b"matic-native-reconciliation-v1\0")
    for value in (
        str(pending["plan_id"]),
        str(pending["room_id"]),
        str(pending.get("run_id", "")),
        str(pending["dispatched_at"]),
    ):
        raw = value.encode("utf-8", "surrogatepass")
        digest.update(struct.pack(">I", len(raw)))
        digest.update(raw)
    return digest.hexdigest()


def _native_reconciliation_was_committed(
    robot: Mapping[str, Any], pending: Mapping[str, Any]
) -> bool:
    """Check dispatch-scoped deduplication, never a room's unrelated history."""
    keys = robot.get("native_completion_dedup")
    return isinstance(keys, list) and _native_reconciliation_key(pending) in keys


def _remember_native_reconciliation(
    robot: dict[str, Any], pending: Mapping[str, Any]
) -> None:
    """Retain a bounded completion receipt alongside native plan history."""
    keys = robot.setdefault("native_completion_dedup", [])
    if not isinstance(keys, list):
        keys = []
        robot["native_completion_dedup"] = keys
    key = _native_reconciliation_key(pending)
    if key not in keys:
        keys.append(key)
        del keys[:-NATIVE_COMPLETION_DEDUP_MAX_KEYS]


def _native_reconciliation_expired(pending: Mapping[str, Any]) -> bool:
    """Return whether a durable late-completion marker passed its fixed window."""
    return _native_reconciliation_remaining_seconds(pending) <= 0


def _stop_fence_remaining_seconds(value: object) -> float | None:
    """Return remaining wall-clock fence time from one stored absolute expiry."""
    if not isinstance(value, str):
        return None
    expires_at = dt_util.parse_datetime(value)
    if expires_at is None or expires_at.tzinfo is None:
        return None
    return (expires_at - dt_util.utcnow()).total_seconds()


def _native_reconciliation_remaining_seconds(
    pending: Mapping[str, Any],
) -> float:
    """Return wall-clock seconds left for durable stop reconciliation."""
    expires_at = cast(datetime, dt_util.parse_datetime(pending["expires_at"]))
    return (expires_at - dt_util.utcnow()).total_seconds()


def _reconcile_pending_native_history(
    robot: dict[str, Any],
    floor_plan: FloorPlan,
    records: Iterable[CleaningSessionRecord],
    *,
    on_reconciled: Callable[[dict[str, Any]], None] | None = None,
    verified_coverage_receipt: CoverageReceipt | None = None,
) -> bool:
    """Apply exactly one retained native completion to a pending plan room."""
    pending = _validated_native_reconciliation(
        robot.get("pending_native_reconciliation")
    )
    if pending is None:
        return False
    if _native_reconciliation_expired(pending):
        robot.pop("pending_native_reconciliation", None)
        _sync_projection_after_native_reconciliation(robot, pending)
        return True
    dispatched_at = cast(datetime, dt_util.parse_datetime(pending["dispatched_at"]))
    room = next(
        (
            item
            for item in floor_plan.rooms
            if item.id == pending["room_id"]
            and _native_room_key(item.name) == _native_room_key(pending["room"])
        ),
        None,
    )
    if room is None:
        return False
    matches = match_single_room_completions(
        records,
        session_hash=pending.get("session_hash"),
        room_name=room.name,
        cleaning_mode=cast(str | None, pending.get("cleaning_mode")),
        dispatched_at=dispatched_at,
        now=dt_util.utcnow(),
        legacy_policy="room_list",
    )
    if len(matches) != 1:
        return False
    if _native_reconciliation_was_committed(robot, pending):
        # A prior write may have committed the room before the pending marker
        # was removed. Clear that stale marker without adding history or
        # cadence credit a second time.
        _repair_native_reconciled_run(robot, pending, pending["plan_id"])
        robot.pop("pending_native_reconciliation", None)
        _sync_projection_after_native_reconciliation(robot, pending)
        if on_reconciled is not None:
            on_reconciled(pending)
        return True
    room_settings = _native_completion_settings(pending, room)
    _record_native_completion(
        robot,
        pending["plan_id"],
        room,
        completed_at=matches[0].ended_at,
        duration_seconds=matches[0].duration_seconds,
        room_settings=room_settings,
    )
    _remember_native_reconciliation(robot, pending)
    cadence_state = pending.get("cadence_state")
    if isinstance(cadence_state, Mapping) and room_settings is not None:
        try:
            current_identity = room_cadence_identity(floor_plan, room.id)
        except ValueError:
            current_identity = None
        _apply_verified_cadence(
            robot,
            pending["plan_id"],
            room_settings,
            cadence_state,
            completion_id=hashlib.sha256(
                (
                    f"{pending.get('run_id') or pending['dispatched_at']}:{room.id}"
                ).encode()
            ).hexdigest(),
            completed_at=cast(
                datetime, dt_util.parse_datetime(matches[0].ended_at)
            ).timestamp(),
            current_identity=current_identity,
            validate_current_identity=True,
            verified_coverage=verified_room_coverage(
                pending.get("coverage_evidence"),
                verified_coverage_receipt
                if verified_coverage_receipt is not None
                and native_session_hash(matches[0].record.key)
                == verified_coverage_receipt.session_hash
                else None,
                room.id,
                room_settings.cleaning_mode,
                room_settings.coverage_setting,
                cadence_state,
            ),
        )
    _repair_native_reconciled_run(robot, pending, pending["plan_id"])
    robot.pop("pending_native_reconciliation", None)
    _sync_projection_after_native_reconciliation(robot, pending)
    if on_reconciled is not None:
        on_reconciled(pending)
    return True


def _sync_last_managed_run(
    robot: dict[str, Any], last_run: Mapping[str, Any], *, create: bool = False
) -> None:
    """Refresh the plan-scoped bounded projection for one terminal managed run."""
    run_id = last_run.get("run_id")
    plan_id = last_run.get("plan_id")
    if (
        not isinstance(run_id, str)
        or not isinstance(plan_id, str)
        or last_run.get("outcome") == "running"
    ):
        return
    rotations = robot.setdefault("rotations", {})
    if not isinstance(rotations, dict):
        return
    reset_at = _rotation_reset_time(robot, plan_id)
    started_at = last_run.get("started_at")
    started_at_value = (
        dt_util.parse_datetime(started_at) if isinstance(started_at, str) else None
    )
    if (
        reset_at is not None
        and started_at_value is not None
        and started_at_value.tzinfo is not None
        and started_at_value <= reset_at
    ):
        return
    rotation = rotations.get(plan_id)
    if not isinstance(rotation, dict):
        if not create:
            return
        rotation = {"rooms": {}}
        rotations[plan_id] = rotation
    existing = rotation.get("last_managed_run")
    if not create and (
        not isinstance(existing, Mapping) or existing.get("run_id") != run_id
    ):
        return

    raw_roster = last_run.get("room_roster")
    raw_roster = raw_roster if isinstance(raw_roster, list) else []
    room_roster = [
        {"id": room["id"], "name": room["name"]}
        for room in raw_roster[:MAX_LAST_MANAGED_RUN_ROOMS]
        if isinstance(room, Mapping)
        and isinstance(room.get("id"), str)
        and room["id"]
        and isinstance(room.get("name"), str)
        and room["name"]
    ]
    room_count = last_run.get("room_count")
    room_roster_complete = (
        last_run.get("room_roster_complete") is True
        and isinstance(room_count, int)
        and not isinstance(room_count, bool)
        and room_count == len(raw_roster)
        and len(raw_roster) <= MAX_LAST_MANAGED_RUN_ROOMS
        and len(room_roster) == len(raw_roster)
    )
    roster_ids = {room["id"] for room in room_roster}
    raw_completed_ids_value = last_run.get("completed_room_ids")
    completed_ids_available = isinstance(raw_completed_ids_value, list)
    raw_completed_ids: list[Any] = (
        cast(list[Any], raw_completed_ids_value) if completed_ids_available else []
    )
    valid_completed_ids = [
        room_id for room_id in raw_completed_ids if isinstance(room_id, str)
    ]
    completed_ids = list(
        dict.fromkeys(
            room_id for room_id in valid_completed_ids if room_id in roster_ids
        )
    )[:MAX_LAST_MANAGED_RUN_ROOMS]
    completed_room_ids_complete = (
        room_roster_complete
        and completed_ids_available
        and last_run.get("outcome") != "unverified"
        and not _pending_native_reconciliation_matches_run(robot, last_run)
        and len(valid_completed_ids) == len(raw_completed_ids)
        and all(room_id in roster_ids for room_id in valid_completed_ids)
        and len(completed_ids) == len(valid_completed_ids)
    )
    rotation["last_managed_run"] = {
        "run_id": run_id,
        "started_at": last_run.get("started_at"),
        "ended_at": last_run.get("ended_at"),
        "outcome": last_run.get("outcome"),
        "room_roster": room_roster,
        "room_roster_complete": room_roster_complete,
        "completed_room_ids": completed_ids,
        "completed_room_ids_complete": completed_room_ids_complete,
    }


def _rotation_reset_time(robot: Mapping[str, Any], plan_id: str) -> datetime | None:
    resets = robot.get("rotation_resets")
    raw_reset = resets.get(plan_id) if isinstance(resets, Mapping) else None
    reset_at = dt_util.parse_datetime(raw_reset) if isinstance(raw_reset, str) else None
    return reset_at if reset_at is not None and reset_at.tzinfo is not None else None


def _pending_native_reconciliation_matches_run(
    robot: Mapping[str, Any], run: Mapping[str, Any]
) -> bool:
    pending = _validated_native_reconciliation(
        robot.get("pending_native_reconciliation")
    )
    return pending is not None and (
        pending.get("run_id") == run.get("run_id")
        and pending.get("plan_id") == run.get("plan_id")
    )


def _sync_projection_after_native_reconciliation(
    robot: dict[str, Any], pending: Mapping[str, Any]
) -> None:
    """Refresh a run projection after its last pending completion marker clears."""
    last_run = robot.get("last_run")
    if (
        isinstance(last_run, dict)
        and last_run.get("run_id") == pending.get("run_id")
        and last_run.get("plan_id") == pending.get("plan_id")
    ):
        _sync_last_managed_run(robot, last_run)


def _repair_native_reconciled_run(
    robot: dict[str, Any], pending: Mapping[str, Any], plan_id: str
) -> None:
    """Repair the matching managed run after a late native completion."""
    last_run = robot.get("last_run")
    if (
        not isinstance(last_run, dict)
        or last_run.get("run_id") != pending.get("run_id")
        or last_run.get("plan_id") != plan_id
    ):
        return
    room_count = _stored_count(last_run, "room_count")
    completed_count = _stored_count(last_run, "completed_room_count")
    completed_room_ids = last_run.setdefault("completed_room_ids", [])
    already_credited = (
        isinstance(completed_room_ids, list)
        and pending["room_id"] in completed_room_ids
    )
    if completed_count < room_count and not already_credited:
        completed_count += 1
        last_run["completed_room_count"] = completed_count
        if (
            isinstance(completed_room_ids, list)
            and pending["room_id"] not in completed_room_ids
        ):
            completed_room_ids.append(pending["room_id"])
        if last_run.get("outcome") == "running":
            last_run["native_reconciled_completion"] = True
        checkpoint = last_run.get("recovery_checkpoint")
        if isinstance(checkpoint, dict):
            completed_ids = checkpoint.setdefault("completed_room_ids", [])
            if (
                isinstance(completed_ids, list)
                and pending["room_id"] not in completed_ids
            ):
                completed_ids.append(pending["room_id"])
    if completed_count >= room_count and last_run.get("outcome") in {
        "cancelled",
        "failed",
        "unverified",
    }:
        last_run.update(
            {
                "outcome": "completed",
                "reason_code": "all_rooms_verified",
                "cause": "verified_completion",
            }
        )
    _sync_last_managed_run(robot, last_run)


def _record_native_completion(
    robot: dict[str, Any],
    plan_id: str,
    room: CleaningRoom | Room,
    *,
    completed_at: str,
    duration_seconds: int | None,
    room_settings: CleaningRoom | None,
) -> None:
    """Commit one verified native completion into plan and global history."""
    rotation = robot["rotations"].setdefault(plan_id, {"rooms": {}})
    room_records = rotation.setdefault("rooms", {})
    room_id = room.room_id if isinstance(room, CleaningRoom) else room.id
    record = room_records.setdefault(room_id, {})
    record["room_id"] = room_id
    record["name"] = room.name
    record["duration_profiles"] = _duration_profiles(record)
    active = robot.get("active_plan")
    if not (
        isinstance(active, Mapping)
        and active.get("plan_id") == plan_id
        and active.get("room_id") == room_id
        and _duration_profile_key(record)
        != _duration_profile_key(asdict(room_settings) if room_settings else {})
    ):
        _admit_room_settings(record, room_settings)
    record["last_completed"] = completed_at
    record["last_result"] = "completed"
    record["completed_runs"] = _stored_count(record, "completed_runs") + 1
    record["last_native_reconciled"] = dt_util.utcnow().isoformat()
    duration = (
        duration_seconds
        if isinstance(duration_seconds, int)
        and not isinstance(duration_seconds, bool)
        and duration_seconds > 0
        else None
    )
    if duration is not None:
        _record_duration_sample(record, room_settings, duration, completed_at)
    global_room = CleaningPlanManager._global_room(robot, room)
    global_room["name"] = room.name
    global_room["last_completed"] = completed_at
    if duration is not None:
        global_room["last_duration_seconds"] = duration
    global_room["completed_runs"] = _stored_count(global_room, "completed_runs") + 1


def _admit_room_settings(record: dict[str, Any], room: CleaningRoom | None) -> None:
    """Select an exact settings tier without discarding other successful tiers."""
    record["duration_profiles"] = _duration_profiles(record)
    if room is None or any(
        record.get(key) != getattr(room, key)
        for key in ("cleaning_mode", "coverage_setting")
    ):
        for key in (
            "last_duration_seconds",
            "average_duration_seconds",
            "duration_samples",
            "duration_history_seconds",
            "last_cancelled_duration_seconds",
            "last_unverified_duration_seconds",
        ):
            record.pop(key, None)
    if room is None:
        record.pop("cleaning_mode", None)
        record.pop("coverage_setting", None)
    else:
        record["cleaning_mode"] = room.cleaning_mode
        record["coverage_setting"] = room.coverage_setting
    _project_duration_profile(record)


def _import_native_room_activity(
    robot: dict[str, Any],
    floor_plan: FloorPlan,
    records: Iterable[CleaningSessionRecord],
) -> bool:
    """Record where the robot worked, which is not proof that it finished.

    Native partial or completed modes establish activity, while unattempted or
    unknown modes do not. External runs have no matching managed dispatch, so
    this importer updates rotation opportunities without completion credit.
    Legacy summaries retain their conservative completed-room activity subset.
    """
    room_lookup: dict[str, tuple[str, str] | None] = {}
    for room in floor_plan.rooms:
        key = _native_room_key(room.name)
        room_lookup[key] = None if key in room_lookup else (room.id, room.name)

    candidates: dict[str, tuple[float, str, str]] = {}
    for record in records:
        session = record.session
        timestamp = _latest_timestamp(session.ended_at)
        if timestamp is None or not isinstance(session.ended_at, str):
            continue
        canonical = session.mission_id is not None or session.partition_id is not None
        if canonical:
            if (
                session.mission_id != floor_plan.mission_id
                or session.partition_id != floor_plan.partition_protocol_id
            ):
                continue
            active_rooms = {room.protocol_id: room for room in floor_plan.rooms}
            worked = {
                result.room_id
                for result in session.mode_results
                if result.status in {"partial", "completed"}
            }
            mapped_rooms: list[tuple[str, str] | None] = [
                (mapped.id, mapped.name)
                for room_id in worked
                if (mapped := active_rooms.get(room_id or "")) is not None
            ]
        else:
            if native_statistics_have_ambiguous_floor(floor_plan):
                continue
            worked_rooms = (
                session.visited_rooms
                if session.mode_results
                else session.completed_rooms
            )
            mapped_rooms = [
                room_lookup.get(_native_room_key(name)) for name in worked_rooms
            ]
        for mapped_room in mapped_rooms:
            if mapped_room is None:
                continue
            room_id, room_name = mapped_room
            current = candidates.get(room_id)
            if current is None or timestamp >= current[0]:
                candidates[room_id] = (timestamp, session.ended_at, room_name)

    changed = False
    for room_id, (timestamp, ended_at, name) in candidates.items():
        global_room = robot["rooms"].setdefault(room_id, {})
        known = _latest_timestamp(
            global_room.get("last_opportunity"),
            global_room.get("last_completed"),
        )
        if known is not None and known >= timestamp:
            continue
        updates = {"name": name, "last_opportunity": ended_at}
        if any(global_room.get(key) != value for key, value in updates.items()):
            global_room.update(updates)
            changed = True

    # Keep robot-reported statistics separate from verified managed outcomes.
    # The decoded history does not establish a managed dispatch or verify the
    # floor on which its room name was recorded.
    now = dt_util.utcnow()
    current_floor_id = floor_plan.mission_id
    previous_floor_id = robot.get("robot_room_statistics_floor_id")
    if (
        isinstance(previous_floor_id, int)
        and not isinstance(previous_floor_id, bool)
        and previous_floor_id != current_floor_id
    ):
        robot["robot_room_statistics_floor_changed_at"] = now.isoformat()
        # Retain the old source marker so room sensors can clear a restored
        # value whose floor no longer matches the active map.
        changed = True
    if previous_floor_id != current_floor_id:
        robot["robot_room_statistics_floor_id"] = current_floor_id
        changed = True
    changed_at = _latest_timestamp(robot.get("robot_room_statistics_floor_changed_at"))
    statistics = native_room_statistics_by_session(
        records,
        floor_plan.rooms,
        now=now,
        future_tolerance_seconds=ROTATION_FUTURE_TOLERANCE_SECONDS,
        multiple_floors_known=native_statistics_have_ambiguous_floor(floor_plan),
        floor_plan=floor_plan,
        minimum_timestamp=changed_at,
    )
    # A present but rejected revision is not history retention loss. Retract
    # the cached canonical session even if its floor is currently inactive.
    by_hash = {hashlib.sha256(record.key).hexdigest(): record for record in records}
    for room_id, stored in robot["rooms"].items():
        if not isinstance(stored, dict) or not isinstance(
            stored.get("robot_last_session_hash"), str
        ):
            continue
        prior = by_hash.get(stored["robot_last_session_hash"])
        partition_hash = stored.get("robot_last_partition_hash")
        ended = stored.get("robot_last_completed")
        timestamp = _latest_timestamp(ended)
        stored_floor = stored.get("robot_last_floor_id")
        if (
            prior is None
            or not isinstance(partition_hash, str)
            or not isinstance(ended, str)
            or timestamp is None
            or not isinstance(stored_floor, int)
        ):
            continue
        session = prior.session
        if (
            _latest_timestamp(session.ended_at) is not None
            and session.mission_id == stored_floor
            and isinstance(session.partition_id, str)
            and hashlib.sha256(session.partition_id.encode()).hexdigest()
            == partition_hash
        ):
            continue
        rejected = NativeRoomStatistic(
            room_id,
            stored.get("name", ""),
            ended,
            0,
            timestamp,
            stored.get("robot_last_session_started_at"),
            hashlib.sha256(prior.key).hexdigest(),
            {},
            frozenset(),
            frozenset({"vacuum", "mop"}),
            frozenset(),
            partition_hash,
        )
        changed = (
            _apply_native_room_statistics(robot, stored_floor, {room_id: (rejected,)})
            or changed
        )
    statistics_changed = _apply_native_room_statistics(
        robot, current_floor_id, statistics
    )
    return changed or statistics_changed


def _apply_native_room_statistics(
    robot: dict[str, Any],
    floor_id: int,
    histories: Mapping[str, tuple[NativeRoomStatistic, ...]],
) -> bool:
    """Apply per-session evidence, retaining bounded mode tombstones."""
    changed = False
    # Upgrade legacy negative evidence independently of this refresh's page.
    # Native history can omit an older session or even the entire room, but a
    # later page must not erase the rejection before that session reappears.
    for room in robot["rooms"].values():
        if not isinstance(room, dict):
            continue
        tombstones = _native_mode_tombstones(room.get("robot_native_mode_tombstones"))
        old_tombstones = room.get("robot_native_mode_tombstones", [])
        legacy_tombstones = (
            (
                room.get("robot_last_invalid_floor_id"),
                room.get("robot_last_invalid_session_hash"),
                room.get("robot_last_invalid_session_started_at"),
                room.get("robot_last_invalidated_at"),
                room.get("robot_last_invalid_modes"),
            ),
            (
                room.get("robot_last_floor_id"),
                room.get("robot_last_session_hash"),
                room.get("robot_last_session_started_at"),
                room.get("robot_last_completed"),
                room.get("robot_last_conflicted_modes"),
            ),
        )
        for (
            legacy_floor,
            legacy_hash,
            legacy_start,
            legacy_end,
            legacy_modes,
        ) in legacy_tombstones:
            if room.get(
                "robot_last_invalid_source"
            ) == "managed_session" and legacy_hash == room.get(
                "robot_last_invalid_session_hash"
            ):
                continue
            if (
                not isinstance(legacy_floor, int)
                or isinstance(legacy_floor, bool)
                or not isinstance(legacy_hash, str)
                or not isinstance(legacy_end, str)
                or not isinstance(legacy_modes, list)
            ):
                continue
            valid_modes = {mode for mode in legacy_modes if mode in {"vacuum", "mop"}}
            if valid_modes:
                changed = (
                    _remember_native_mode_tombstone_identity(
                        tombstones,
                        legacy_floor,
                        legacy_hash,
                        legacy_start,
                        legacy_end,
                        valid_modes,
                    )
                    or changed
                )
        if old_tombstones != tombstones:
            room["robot_native_mode_tombstones"] = tombstones
            changed = True

    for room_id, history in histories.items():
        room = robot["rooms"].setdefault(room_id, {})
        prior_modes = _positive_native_mode_durations(
            room.get("robot_last_completed_mode_durations")
        )
        stored_hash = room.get("robot_last_session_hash")
        stored_end = room.get("robot_last_completed")
        if room.get("robot_last_invalid_source") != "managed_session":
            stored_hash = stored_hash or room.get("robot_last_invalid_session_hash")
            stored_end = stored_end or room.get("robot_last_invalidated_at")
        same_stored = (
            isinstance(stored_hash, str)
            and isinstance(stored_end, str)
            and room.get("robot_last_floor_id", room.get("robot_last_invalid_floor_id"))
            == floor_id
        )
        tombstones = _native_mode_tombstones(room.get("robot_native_mode_tombstones"))

        candidates: list[tuple[NativeRoomStatistic, dict[str, int], set[str]]] = []
        retracted: NativeRoomStatistic | None = None
        touched_tombstones = False
        for statistic in history:
            same_session = same_stored and stored_hash == statistic.session_hash
            session_modes = prior_modes if same_session else {}
            conflicting = set(statistic.conflicting_modes)
            if same_session:
                stored_conflicts = room.get("robot_last_conflicted_modes", [])
                if isinstance(stored_conflicts, list):
                    conflicting.update(
                        mode for mode in stored_conflicts if mode in {"vacuum", "mop"}
                    )
                stored_invalid_modes = room.get("robot_last_invalid_modes", [])
                if isinstance(stored_invalid_modes, list):
                    conflicting.update(
                        mode
                        for mode in stored_invalid_modes
                        if mode in {"vacuum", "mop"}
                    )
                conflicting.update(
                    mode
                    for mode, duration in statistic.mode_durations.items()
                    if mode in session_modes and session_modes[mode] != duration
                )
            tombstoned = _native_tombstone_modes(tombstones, floor_id, statistic)
            explicit = set(statistic.invalidated_modes)
            persistent = set(conflicting)
            persistent.update(explicit & statistic.reported_completed_modes)
            if same_session:
                persistent.update(explicit & session_modes.keys())
            if persistent:
                touched_tombstones = (
                    _remember_native_mode_tombstone(
                        tombstones, floor_id, statistic, persistent
                    )
                    or touched_tombstones
                )
                tombstoned.update(persistent)

            modes = {
                mode: duration
                for mode, duration in statistic.mode_durations.items()
                if mode not in tombstoned
            }
            if same_session:
                modes = {
                    **{
                        mode: duration
                        for mode, duration in session_modes.items()
                        if mode not in tombstoned
                    },
                    **modes,
                }
            if modes:
                candidates.append((statistic, modes, conflicting | tombstoned))
            elif same_session and persistent & session_modes.keys():
                retracted = statistic

        old_tombstones = room.get("robot_native_mode_tombstones", [])
        if touched_tombstones or old_tombstones != tombstones:
            room["robot_native_mode_tombstones"] = tombstones[-64:]
            changed = True

        positive_timestamp = _latest_timestamp(room.get("robot_last_completed"))
        existing_timestamp = _latest_timestamp(
            room.get("robot_last_completed"), room.get("robot_last_invalidated_at")
        )
        managed = next(
            (
                statistic
                for statistic in history
                if (
                    room.get("robot_last_invalid_source") == "managed_session"
                    and room.get("robot_last_managed_session_hash")
                    == statistic.session_hash
                    and room.get("robot_last_invalid_floor_id") == floor_id
                )
            ),
            None,
        )
        if managed is None:
            managed = next(
                (
                    statistic
                    for statistic in history
                    if (
                        existing_timestamp is None
                        or statistic.timestamp >= existing_timestamp
                    )
                    and (
                        room.get("robot_last_managed_session_hash")
                        == statistic.session_hash
                        or _native_room_statistic_matches_managed_history(
                            robot, statistic
                        )
                    )
                ),
                None,
            )
        selected = max(candidates, key=lambda item: item[0].timestamp, default=None)
        if managed is not None and (
            selected is None or managed.timestamp >= selected[0].timestamp
        ):
            updates: dict[str, Any] = {
                "robot_last_invalidated_at": managed.ended_at,
                "robot_last_invalid_session_hash": managed.session_hash,
                "robot_last_invalid_session_started_at": managed.started_at,
                "robot_last_invalid_floor_id": floor_id,
                "robot_last_invalid_source": "managed_session",
                "robot_last_managed_session_hash": managed.session_hash,
                "robot_last_managed_session_started_at": managed.started_at,
            }
            for key in (
                "robot_last_completed",
                "robot_last_duration_seconds",
                "robot_last_completed_mode_durations",
                "robot_last_session_hash",
                "robot_last_session_started_at",
                "robot_last_floor_id",
                "robot_last_partition_hash",
            ):
                if key in room:
                    room.pop(key)
                    changed = True
            if any(room.get(key) != value for key, value in updates.items()):
                changed = True
                room.update(updates)
            continue

        if retracted is not None:
            invalidation = {
                "robot_last_invalidated_at": retracted.ended_at,
                "robot_last_invalid_session_hash": retracted.session_hash,
                "robot_last_invalid_session_started_at": retracted.started_at,
                "robot_last_invalid_floor_id": floor_id,
                "robot_last_invalid_source": "mode_retracted",
            }
            if any(room.get(key) != value for key, value in invalidation.items()):
                changed = True
                room.update(invalidation)

        if selected is None:
            if retracted is not None:
                for key in (
                    "robot_last_completed",
                    "robot_last_duration_seconds",
                    "robot_last_completed_mode_durations",
                    "robot_last_session_hash",
                    "robot_last_session_started_at",
                    "robot_last_floor_id",
                    "robot_last_partition_hash",
                    "robot_last_conflicted_modes",
                ):
                    if key in room:
                        room.pop(key)
                        changed = True
                room["robot_last_invalid_modes"] = sorted(
                    _native_tombstone_modes(tombstones, floor_id, retracted)
                )
            continue

        statistic, modes, excluded = selected
        if (
            positive_timestamp is not None
            and statistic.timestamp < positive_timestamp
            and retracted is None
        ):
            continue
        if (
            positive_timestamp is not None
            and statistic.timestamp == positive_timestamp
            and stored_hash != statistic.session_hash
            and retracted is None
        ):
            continue
        updates = {
            "name": statistic.room_name,
            "robot_last_completed": statistic.ended_at,
            "robot_last_duration_seconds": sum(modes.values()),
            "robot_last_completed_mode_durations": modes,
            "robot_last_session_hash": statistic.session_hash,
            "robot_last_session_started_at": statistic.started_at,
            "robot_last_floor_id": floor_id,
            "robot_last_partition_hash": statistic.partition_hash,
            "robot_last_conflicted_modes": sorted(excluded),
        }
        if any(room.get(key) != value for key, value in updates.items()):
            changed = True
            room.update(updates)
        invalid_at = _latest_timestamp(room.get("robot_last_invalidated_at"))
        if invalid_at is None or statistic.timestamp > invalid_at:
            for key in (
                "robot_last_invalidated_at",
                "robot_last_invalid_session_hash",
                "robot_last_invalid_session_started_at",
                "robot_last_invalid_floor_id",
                "robot_last_invalid_modes",
                "robot_last_invalid_source",
                "robot_last_managed_session_hash",
                "robot_last_managed_session_started_at",
            ):
                room.pop(key, None)
    return changed


def _positive_native_mode_durations(value: object) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    return {
        mode: duration
        for mode, duration in value.items()
        if mode in {"vacuum", "mop"}
        and isinstance(duration, int)
        and not isinstance(duration, bool)
        and duration > 0
    }


def _native_mode_tombstones(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    normalized: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        session_hash = item.get("session_hash")
        ended_at = item.get("ended_at")
        floor_id = item.get("floor_id")
        modes = item.get("modes")
        if (
            not isinstance(session_hash, str)
            or not isinstance(ended_at, str)
            or not isinstance(floor_id, int)
            or isinstance(floor_id, bool)
            or not isinstance(modes, list)
        ):
            continue
        normalized.append(
            {
                "session_hash": session_hash,
                "started_at": item.get("started_at"),
                "ended_at": ended_at,
                "floor_id": floor_id,
                "modes": sorted({mode for mode in modes if mode in {"vacuum", "mop"}}),
            }
        )
    return normalized[-64:]


def _native_tombstone_modes(
    tombstones: list[dict[str, Any]], floor_id: int, statistic: NativeRoomStatistic
) -> set[str]:
    return {
        mode
        for item in tombstones
        if item["floor_id"] == floor_id
        and item["session_hash"] == statistic.session_hash
        for mode in item["modes"]
    }


def _remember_native_mode_tombstone(
    tombstones: list[dict[str, Any]],
    floor_id: int,
    statistic: NativeRoomStatistic,
    modes: set[str],
) -> bool:
    return _remember_native_mode_tombstone_identity(
        tombstones,
        floor_id,
        statistic.session_hash,
        statistic.started_at,
        statistic.ended_at,
        modes,
    )


def _remember_native_mode_tombstone_identity(
    tombstones: list[dict[str, Any]],
    floor_id: int,
    session_hash: str,
    started_at: str | None,
    ended_at: str,
    modes: set[str],
) -> bool:
    existing = {
        mode
        for item in tombstones
        if item["floor_id"] == floor_id and item["session_hash"] == session_hash
        for mode in item["modes"]
    }
    merged = existing | modes
    if merged == existing:
        return False
    tombstones[:] = [
        item
        for item in tombstones
        if not (item["floor_id"] == floor_id and item["session_hash"] == session_hash)
    ]
    tombstones.append(
        {
            "session_hash": session_hash,
            "started_at": started_at,
            "ended_at": ended_at,
            "floor_id": floor_id,
            "modes": sorted(merged),
        }
    )
    del tombstones[:-64]
    return True


def _native_room_statistic_matches_managed_history(
    robot: Mapping[str, Any], statistic: NativeRoomStatistic
) -> bool:
    """Match a native session to any room start recorded for a managed run."""
    native_start = (
        dt_util.parse_datetime(statistic.started_at)
        if isinstance(statistic.started_at, str)
        else None
    )
    native_end = dt_util.parse_datetime(statistic.ended_at)
    if (
        native_start is None
        or native_start.tzinfo is None
        or native_end is None
        or native_end.tzinfo is None
    ):
        return False
    rotations = robot.get("rotations")
    if not isinstance(rotations, Mapping):
        return False
    for rotation in rotations.values():
        if not isinstance(rotation, Mapping):
            continue
        rooms = rotation.get("rooms")
        if not isinstance(rooms, Mapping):
            continue
        for record in rooms.values():
            if not isinstance(record, Mapping):
                continue
            raw_managed_start = record.get("last_started")
            managed_start = (
                dt_util.parse_datetime(raw_managed_start)
                if isinstance(raw_managed_start, str)
                else None
            )
            if managed_start is None or managed_start.tzinfo is None:
                continue
            if (
                native_start - timedelta(seconds=120)
                <= managed_start
                <= native_end + timedelta(seconds=120)
            ):
                return True
    return False


def _rotation_sort_key(candidate: _RotationCandidate) -> tuple[bool, float, int]:
    """Return the stable priority key used by intelligent rotation."""
    return (
        candidate.effective_timestamp is not None,
        candidate.effective_timestamp
        if candidate.effective_timestamp is not None
        else 0.0,
        candidate.index,
    )


def _rotation_details(
    candidates: Sequence[_RotationCandidate], *, intelligent: bool
) -> list[dict[str, Any]]:
    """Explain the same mixed order used by the execution preview."""
    details = []
    previous_timestamp = None
    for rank, candidate in enumerate(candidates, start=1):
        target = candidate.room
        reason = "saved_order"
        if intelligent:
            reason = (
                "no_prior_opportunity"
                if candidate.effective_timestamp is None
                else "saved_order_tiebreak"
                if candidate.effective_timestamp == previous_timestamp
                else "least_recent_opportunity"
            )
        details.append(
            {
                "rank": rank,
                **(
                    {
                        "area_id": target.area_id,
                        "area": target.name,
                        "last_completion_basis": candidate.completion_basis,
                    }
                    if isinstance(target, AreaLeg)
                    else {"room_id": target.room_id, "room": target.name}
                ),
                "last_result": candidate.last_result,
                "last_opportunity": candidate.effective_value,
                "last_opportunity_source": candidate.source,
                "last_completion": candidate.last_completion,
                "selection_reason": reason,
            }
        )
        previous_timestamp = candidate.effective_timestamp
    return details


def _latest_timestamp_value(
    *values: object, now: datetime | None = None
) -> tuple[float, str] | None:
    """Return the latest trusted timestamp and its original ISO value."""
    reference = now or dt_util.utcnow()
    future_limit = reference.timestamp() + ROTATION_FUTURE_TOLERANCE_SECONDS
    timestamps: list[tuple[float, str]] = []
    for value in values:
        if not isinstance(value, str):
            continue
        parsed = dt_util.parse_datetime(value)
        if parsed is None or parsed.tzinfo is None:
            continue
        try:
            timestamp = parsed.timestamp()
        except OverflowError, OSError, ValueError:
            continue
        if math.isfinite(timestamp) and timestamp <= future_limit:
            timestamps.append((timestamp, value))
    return max(timestamps, key=lambda item: item[0], default=None)


def _latest_timestamp(*values: object, now: datetime | None = None) -> float | None:
    """Return the latest trusted timezone-aware room-history timestamp."""
    latest = _latest_timestamp_value(*values, now=now)
    return latest[0] if latest is not None else None


def _active_elapsed_seconds(active: Mapping[str, Any], now: datetime) -> int:
    """Return elapsed cleaning time while excluding closed suspension segments."""
    stored = active.get("active_elapsed_seconds", 0)
    elapsed = float(stored) if isinstance(stored, int | float) else 0.0
    if not math.isfinite(elapsed) or elapsed < 0:
        elapsed = 0.0
    segment_started = active.get("active_segment_started")
    if isinstance(segment_started, str):
        parsed = dt_util.parse_datetime(segment_started)
        if parsed is not None and parsed.tzinfo is not None:
            segment_elapsed = (now - parsed).total_seconds()
            if math.isfinite(segment_elapsed):
                elapsed += max(0.0, segment_elapsed)
    return max(0, math.floor(elapsed))


def _duration_history(record: Mapping[str, Any]) -> list[int]:
    """Return bounded positive successful samples from compatible settings."""
    raw = record.get("duration_history_seconds")
    if isinstance(raw, list):
        history = [
            round(value)
            for value in raw[-DURATION_HISTORY_MAX_SAMPLES:]
            if isinstance(value, int | float)
            and not isinstance(value, bool)
            and math.isfinite(value)
            and value > 0
        ]
        if history:
            return history

    samples = _stored_count(record, "duration_samples")
    average = record.get("average_duration_seconds")
    if (
        samples < DURATION_CONFIDENCE_MIN_SAMPLES
        or not isinstance(average, int | float)
        or isinstance(average, bool)
        or not math.isfinite(average)
        or average <= 0
    ):
        return []
    sample_count = min(samples, DURATION_HISTORY_MAX_SAMPLES)
    return [round(average)] * sample_count


def _duration_profile_key(record: Mapping[str, Any]) -> str | None:
    """Accept only the finite supported mode/coverage combinations."""
    mode = record.get("cleaning_mode")
    coverage = record.get("coverage_setting")
    if not isinstance(mode, str) or not isinstance(coverage, str):
        return None
    key = f"{mode}:{coverage}"
    return key if key in DURATION_PROFILE_KEYS else None


def _duration_profiles(record: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """Read bounded tiers, admitting legacy history only before its migration."""
    if "duration_profiles" not in record:
        key = _duration_profile_key(record)
        raw: Mapping[str, Any] = {key: record} if key is not None else {}
        legacy = True
    else:
        value = record.get("duration_profiles")
        raw = value if isinstance(value, Mapping) else {}
        legacy = False
    profiles: dict[str, dict[str, Any]] = {}
    for key in DURATION_PROFILE_KEYS:
        profile = raw.get(key)
        if not isinstance(profile, Mapping):
            continue
        # A malformed authoritative profile must not recover samples from its
        # average or the room's obsolete compatibility fields.
        history = _duration_history(
            profile
            if legacy
            else {"duration_history_seconds": profile.get("duration_history_seconds")}
        )
        history = [sample for sample in history if sample > 0]
        if not history:
            continue
        normalized: dict[str, Any] = {
            "duration_history_seconds": history,
            "duration_samples": max(
                len(history), _stored_count(profile, "duration_samples")
            ),
        }
        completed = _latest_timestamp_value(profile.get("last_completed"))
        if completed is not None:
            normalized["last_completed"] = completed[1]
        profiles[key] = normalized
    return profiles


def _normalize_duration_profiles(record: dict[str, Any]) -> bool:
    """Sanitize persisted tiers without inventing history for empty records."""
    if not any(
        key in record
        for key in (
            "duration_profiles",
            "duration_history_seconds",
            "duration_samples",
            "average_duration_seconds",
        )
    ):
        return False
    profiles = _duration_profiles(record)
    if record.get("duration_profiles") == profiles:
        return False
    record["duration_profiles"] = profiles
    return True


def _project_duration_profile(record: dict[str, Any]) -> None:
    """Keep legacy estimate fields as a projection of the current exact tier."""
    for name in (
        "duration_history_seconds",
        "average_duration_seconds",
        "duration_samples",
    ):
        record.pop(name, None)
    key = _duration_profile_key(record)
    profile = _duration_profiles(record).get(key) if key is not None else None
    if profile is not None:
        history = profile["duration_history_seconds"]
        record["duration_history_seconds"] = list(history)
        record["average_duration_seconds"] = round(median(history))
        record["duration_samples"] = profile["duration_samples"]


def _record_duration_sample(
    record: dict[str, Any],
    room: CleaningRoom | None,
    duration: int,
    completed_at: str,
) -> None:
    """Add one admitted completion to its tier, never to an active other tier."""
    profiles = _duration_profiles(record)
    key = _duration_profile_key(asdict(room) if room is not None else {})
    if key is not None:
        previous = profiles.get(key, {})
        history = [*previous.get("duration_history_seconds", []), duration]
        profiles[key] = {
            "duration_history_seconds": history[-DURATION_HISTORY_MAX_SAMPLES:],
            "duration_samples": _stored_count(previous, "duration_samples") + 1,
            "last_completed": completed_at,
        }
    record["duration_profiles"] = profiles
    _project_duration_profile(record)
    # This remains the latest observed completed duration; switching back to an
    # older tier must not rewrite the global or per-plan last-clean result.
    record["last_duration_seconds"] = duration


def _compatible_duration_history(
    robot: Mapping[str, Any], room_id: str, active_record: Mapping[str, Any]
) -> list[int]:
    """Return recent samples for one room with exactly matching settings."""
    key = _duration_profile_key(active_record)
    if key is None:
        return []

    rotations = robot.get("rotations")
    if not isinstance(rotations, Mapping):
        return []
    now = dt_util.utcnow()
    candidates: list[tuple[float, str, list[int]]] = []
    for plan_id, rotation in rotations.items():
        if not isinstance(plan_id, str) or not isinstance(rotation, Mapping):
            continue
        records = rotation.get("rooms")
        if not isinstance(records, Mapping):
            continue
        record = records.get(room_id)
        if not isinstance(record, Mapping):
            continue
        profile = _duration_profiles(record).get(key)
        if profile is None:
            continue
        history = profile["duration_history_seconds"]
        completed = _latest_timestamp(profile.get("last_completed"), now=now)
        candidates.append((completed or 0.0, plan_id, history))

    history = [
        sample
        for _, _, samples in sorted(candidates, key=lambda candidate: candidate[:2])
        for sample in samples
    ]
    return history[-DURATION_HISTORY_MAX_SAMPLES:]


def _expected_duration(record: Mapping[str, Any]) -> int | None:
    """Return a robust estimate only after enough recent successful samples."""
    history = _duration_history(record)
    if len(history) < DURATION_CONFIDENCE_MIN_SAMPLES:
        return None
    return max(1, round(median(history)))


def _room_timing(
    robot: Mapping[str, Any], active: Mapping[str, Any], now: datetime
) -> dict[str, Any]:
    """Sample the existing room clock and matching successful-duration baseline."""
    room_id = active.get("room_id")
    record = (
        robot.get("rotations", {})
        .get(active.get("plan_id"), {})
        .get("rooms", {})
        .get(room_id, {})
    )
    history = (
        _compatible_duration_history(robot, room_id, record)
        if isinstance(room_id, str)
        else []
    )
    expected = _expected_duration({"duration_history_seconds": history})
    return {
        "active_elapsed_seconds": _active_elapsed_seconds(active, now),
        "expected_seconds": expected,
        "estimated_percent": _estimated_progress(active, expected, now=now),
        "baseline_samples": len(history),
    }


def _estimated_progress(
    active: object, expected: object, *, now: datetime | None = None
) -> int | None:
    """Estimate completion from active cleaning time and a confident baseline."""
    if not isinstance(expected, int | float) or expected <= 0:
        return None
    if not isinstance(active, Mapping):
        return None
    elapsed = _active_elapsed_seconds(active, now or dt_util.utcnow())
    return max(0, min(100, math.floor((elapsed / expected) * 100)))


def _bounded_stop_threshold(value: object) -> int:
    """Normalize a persisted room-finish threshold to its supported range."""
    try:
        return max(0, min(100, int(cast(Any, value))))
    except TypeError, ValueError:
        return 50


def _managed_stop_policy(value: object) -> tuple[bool, int]:
    """Read one saved or frozen managed-run stop policy."""
    if not isinstance(value, Mapping):
        return False, 50
    return (
        bool(value.get("finish_current_room", False)),
        _bounded_stop_threshold(value.get("finish_current_room_threshold", 50)),
    )


def _has_frozen_stop_policy(value: object) -> bool:
    """Distinguish new frozen run state from legacy checkpoints."""
    return (
        isinstance(value, Mapping)
        and isinstance(value.get("finish_current_room"), bool)
        and "finish_current_room_threshold" in value
    )


def resolve_room_reference(
    identifier: str, room_map: Mapping[str, str]
) -> tuple[str, str]:
    """Resolve one room reference with stable IDs taking precedence over names."""
    normalized = identifier.strip().casefold()
    id_matches = [
        (room_id, room_name)
        for room_id, room_name in room_map.items()
        if room_id.strip().casefold() == normalized
    ]
    if len(id_matches) == 1:
        return id_matches[0]
    if len(id_matches) > 1:
        raise ValueError(f"ambiguous room ID: {identifier}")

    name_matches = [
        (room_id, room_name)
        for room_id, room_name in room_map.items()
        if room_name.strip().casefold() == normalized
    ]
    if len(name_matches) == 1:
        return name_matches[0]
    if len(name_matches) > 1:
        raise ValueError(f"ambiguous room name: {identifier}")
    raise ValueError(identifier)


def resolve_rooms(
    raw_rooms: Iterable[Mapping[str, Any]], room_map: Mapping[str, str]
) -> list[CleaningRoom]:
    """Resolve saved room IDs or names into stable mapped rooms."""
    id_lookup: dict[str, list[tuple[str, str]]] = {}
    name_lookup: dict[str, list[tuple[str, str]]] = {}
    for room_id, room_name in room_map.items():
        resolved = (room_id, room_name)
        id_lookup.setdefault(room_id.casefold(), []).append(resolved)
        name_lookup.setdefault(room_name.casefold(), []).append(resolved)
    rooms: list[CleaningRoom] = []
    seen: set[str] = set()
    missing: list[str] = []
    for raw in raw_rooms:
        if len(rooms) >= MAX_ROOM_SEQUENCE_SIZE:
            raise RoomSequenceLimitError(
                f"A plan can include at most {MAX_ROOM_SEQUENCE_SIZE} rooms"
            )
        stable_id = str(raw.get("room_id") or "")
        identifier = stable_id or str(raw.get("room") or "")
        candidates = (
            id_lookup.get(identifier.casefold(), [])
            if stable_id
            else name_lookup.get(identifier.casefold(), [])
        )
        if not candidates and stable_id:
            # The robot retired this ID, usually after a map edit in the Matic
            # app. Keep going so the error names every such room at once.
            missing.append(stable_id)
            continue
        if not candidates:
            raise ValueError(identifier)
        if len(candidates) != 1:
            kind = "room ID" if stable_id else "room name"
            raise ValueError(f"ambiguous {kind}: {identifier}")
        resolved = candidates[0]
        room_id, room_name = resolved
        if room_id in seen:
            raise DuplicateRoomError(f"duplicate room: {room_name}")
        seen.add(room_id)
        rooms.append(
            CleaningRoom(
                room_id=room_id,
                name=room_name,
                cleaning_mode=str(raw["cleaning_mode"]),
                coverage_setting=str(raw["coverage_setting"]),
            )
        )
    if missing:
        raise PlanRoomMissingError(missing)
    return rooms


async def async_get_plan_manager(
    hass: HomeAssistant,
    *,
    manager_factory: Callable[[HomeAssistant], CleaningPlanManager] | None = None,
) -> CleaningPlanManager:
    """Return the shared plan manager, publishing it before storage load awaits."""
    domain_data = hass.data.setdefault(DOMAIN, {})
    lock = domain_data.setdefault("_plan_manager_init_lock", asyncio.Lock())
    async with lock:
        manager = domain_data.get(DATA_PLAN_MANAGER)
        if manager is not None:
            return cast(CleaningPlanManager, manager)
        manager = (manager_factory or CleaningPlanManager)(hass)
        domain_data[DATA_PLAN_MANAGER] = manager
        try:
            await manager.async_load()
        except BaseException:
            if domain_data.get(DATA_PLAN_MANAGER) is manager:
                domain_data.pop(DATA_PLAN_MANAGER, None)
            raise
        return manager
