"""Prepare and validate saved plans for Home Assistant actions."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from .area_binding import AreaBindingStatus, area_binding_status
from .cadence import normalize_cadence_policy
from .client import CleaningMode, CoverageSetting, FloorPlan
from .const import MAX_ROOM_SEQUENCE_SIZE
from .managed_run import validation_error
from .occupancy import occupancy_holds
from .plan_catalog import PlanNotNamedError
from .plan_model import (
    AmbiguousRoomError,
    CadenceBindingError,
    CleaningRoom,
    DuplicatePlanAreaError,
    DuplicateRoomError,
    EmptyPlanError,
    PlanAreaLimitError,
    PlanAreaMapChangedError,
    PlanAreaMissingError,
    PlanDisabledError,
    PlanRoomMissingError,
    PlanRoomsHeldError,
    RoomSequenceLimitError,
    plan_floor_token,
    resolve_room_reference,
    resolve_rooms,
    room_cadence_identity,
)
from .plans import CleaningPlanManager
from .room_coherence import current_floor_plan as _current_floor_plan
from .room_sequence import saved_plan_preview_token

if TYPE_CHECKING:
    from . import MaticConfigEntry


def validated_area_command(
    area: dict[str, Any],
    floor_plan: FloorPlan | None,
    cleaning_mode: object,
    coverage_setting: object,
) -> tuple[
    FloorPlan,
    list[tuple[float, float, float]],
    CleaningMode,
    CoverageSetting,
]:
    """Validate saved private geometry without changing robot ownership."""
    if floor_plan is None or not floor_plan.rooms:
        raise validation_error(
            "The robot's room map is unavailable", "room_plan_unavailable"
        )
    if area_binding_status(area, floor_plan) is not AreaBindingStatus.CURRENT:
        raise validation_error(
            "The saved custom area belongs to a different room map",
            "area_map_changed",
        )
    try:
        circles = [
            (float(item["x"]), float(item["y"]), float(item["radius"]))
            for item in area["circles"]
        ]
        stored_mode = area["cleaning_mode"]
        stored_coverage = area["coverage_setting"]
        if not isinstance(stored_mode, str) or not isinstance(stored_coverage, str):
            raise TypeError("cleaning settings must be strings")
        if cleaning_mode is not None and not isinstance(
            cleaning_mode, str | CleaningMode
        ):
            raise TypeError("cleaning mode must be a string or CleaningMode")
        if coverage_setting is not None and not isinstance(
            coverage_setting, str | CoverageSetting
        ):
            raise TypeError("coverage must be a string or CoverageSetting")
        saved_mode = CleaningMode(stored_mode)
        saved_coverage = CoverageSetting(stored_coverage)
        mode = saved_mode if cleaning_mode is None else CleaningMode(cleaning_mode)
        coverage = (
            saved_coverage
            if coverage_setting is None
            else CoverageSetting(coverage_setting)
        )
    except (KeyError, TypeError, ValueError) as err:
        raise validation_error(
            "The saved custom area is invalid", "invalid_area"
        ) from err
    return floor_plan, circles, mode, coverage


def _room_cadence_identities(floor_plan: FloorPlan) -> dict[str, str]:
    """Return room identity tokens that survive labels and geometry edits."""
    return {
        room.id: room_cadence_identity(floor_plan, room.id) for room in floor_plan.rooms
    }


def plan_cadence_bindings(
    entry: MaticConfigEntry,
) -> tuple[str | None, dict[str, str]]:
    """Read current map bindings when the typed config entry is available."""
    try:
        floor_plan = _current_floor_plan(entry)
    except AttributeError:
        # Service unit tests and pre-runtime adapters can still save fixed
        # plans; cadence identity is attached on the next verified map edit.
        return None, {}
    return plan_floor_token(floor_plan), _room_cadence_identities(floor_plan)


def saved_plan_preview(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    room_map: Mapping[str, str],
    plan_reference: str | None,
    *,
    intelligent: bool | None = None,
    held_rooms: Mapping[str, Mapping[str, str]] | None = None,
) -> tuple[FloorPlan, dict[str, Any], str]:
    """Resolve one saved plan and its stable execution fingerprint."""
    floor_plan = _current_floor_plan(entry)
    floor_token = plan_floor_token(floor_plan)
    room_identities = _room_cadence_identities(floor_plan)
    preview_kwargs: dict[str, Any] = {
        "floor_token": floor_token,
        "room_identities": room_identities,
        "floor_plan": floor_plan,
    }
    if intelligent is not None:
        preview_kwargs["intelligent"] = intelligent
    if held_rooms:
        preview_kwargs["held_rooms"] = held_rooms
    preview = manager.planning.preview(
        serial_number, room_map, plan_reference, **preview_kwargs
    )
    token = saved_plan_preview_token(
        preview,
        entry_id=entry.entry_id,
        floor_token=floor_token,
        room_identities=room_identities,
    )
    return floor_plan, preview, token


def plan_occupancy_holds(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
    plan_reference: str | None,
    room_map: Mapping[str, str],
) -> dict[str, dict[str, str]]:
    """Read which rooms an occupancy-aware plan holds right now."""
    try:
        plan = manager.catalog.plan(serial_number, plan_reference)
    except KeyError:
        # The preview reports the unknown plan in its own words.
        return {}
    return occupancy_holds(hass, entity_id, plan, room_map)


def saved_plan_execution(
    manager: CleaningPlanManager,
    serial_number: str,
    floor_plan: FloorPlan,
    preview: Mapping[str, Any],
) -> tuple[dict[str, Any], list[CleaningRoom], dict[str, dict[str, Any]]]:
    """Materialize the authoritative preview for executor dispatch."""
    room_identities = _room_cadence_identities(floor_plan)
    plan = manager.catalog.plan(serial_number, str(preview["plan_id"]))
    raw_rooms = preview.get("rooms")
    # A plan of custom areas alone runs with no rooms.
    if not isinstance(raw_rooms, list) or not (raw_rooms or preview_has_area(preview)):
        raise ValueError("plan has no rooms")
    if any(not isinstance(room, Mapping) for room in raw_rooms):
        raise ValueError("plan contains an invalid room")
    rooms = [
        CleaningRoom(
            str(room["room_id"]),
            str(room["name"]),
            str(room["cleaning_mode"]),
            str(room["coverage_setting"]),
        )
        for room in raw_rooms
    ]
    cadence_by_room = {
        str(room["room_id"]): dict(room["cadence"]) for room in raw_rooms
    }
    for room_id, snapshot in cadence_by_room.items():
        snapshot["identity"] = room_identities.get(room_id)
    return plan, rooms, cadence_by_room


def preview_has_area(preview: Mapping[str, Any]) -> bool:
    """Report whether an authoritative preview includes a custom area."""
    entries = preview.get("entries")
    return isinstance(entries, list) and any(
        isinstance(entry, Mapping) and entry.get("kind") == "area" for entry in entries
    )


def only_daily_limit_holds(preview: Mapping[str, Any]) -> bool:
    """Return whether the daily limit left a plan nothing to clean."""
    return bool(
        preview.get("daily_limit_held_rooms")
        and not preview.get("rooms")
        and not preview_has_area(preview)
    )


def unknown_plan_error(err: KeyError) -> ServiceValidationError:
    """Name the plan a catalog lookup did not find, or the plans to pick from."""
    if isinstance(err, PlanNotNamedError):
        plans = ", ".join(err.names)
        return validation_error(
            f"Name the plan to use: {plans}", "plan_not_named", {"plans": plans}
        )
    return validation_error(
        f"Unknown cleaning plan: {err.args[0]}",
        "unknown_plan",
        {"plan": str(err.args[0])},
    )


def plan_request_error(err: ValueError) -> ServiceValidationError:
    """Translate a rejected plan or room sequence without exposing its text."""
    if isinstance(err, PlanAreaLimitError):
        return validation_error(
            "The custom area limit is exceeded",
            "plan_area_limit",
            {"limit": str(MAX_ROOM_SEQUENCE_SIZE)},
        )
    if isinstance(err, PlanAreaMissingError):
        return validation_error(
            "A custom area in the plan no longer exists", "plan_area_missing"
        )
    if isinstance(err, PlanRoomMissingError):
        rooms = ", ".join(err.room_ids)
        return validation_error(
            f"Plan rooms are no longer on the robot's map: {rooms}",
            "plan_room_missing",
            {"rooms": rooms},
        )
    if isinstance(err, PlanAreaMapChangedError):
        return validation_error(
            "The saved custom area belongs to a different room map",
            "area_map_changed",
        )
    if isinstance(err, DuplicatePlanAreaError):
        return validation_error(
            "A custom area appears more than once", "duplicate_area"
        )
    if isinstance(err, RoomSequenceLimitError):
        return validation_error(
            "The room limit is exceeded",
            "room_sequence_limit",
            {"limit": str(MAX_ROOM_SEQUENCE_SIZE)},
        )
    if isinstance(err, PlanDisabledError):
        return validation_error("The plan is turned off", "plan_disabled")
    if isinstance(err, EmptyPlanError):
        return validation_error("The plan has no rooms", "plan_empty")
    if isinstance(err, PlanRoomsHeldError):
        return validation_error("Every room in the plan is occupied", "plan_rooms_held")
    if isinstance(err, DuplicateRoomError):
        return validation_error("A room appears more than once", "duplicate_room")
    if isinstance(err, CadenceBindingError):
        return validation_error(
            "A shared room schedule has no confirmed map room",
            "room_schedule_map_unconfirmed",
        )
    return validation_error("The plan request cannot run", "invalid_plan")


def resolve_saved_plan(
    manager: CleaningPlanManager, serial_number: str, reference: str
) -> dict[str, Any]:
    """Resolve a plan reference and produce a localized action error."""
    try:
        return manager.catalog.plan(serial_number, reference)
    except KeyError as err:
        raise validation_error(
            f"Unknown cleaning plan: {reference}",
            "unknown_plan",
            {"plan": reference},
        ) from err


def normalize_saved_room(
    room: dict[str, Any],
    room_map: dict[str, str],
    kept: Mapping[str, Mapping[str, Any]] | None = None,
    *,
    default_cleaning_mode: str = CleaningMode.BOTH.value,
    default_coverage_setting: str = CoverageSetting.OPTIMAL.value,
) -> dict[str, Any]:
    """Resolve one mapped room and preserve its individual preferences.

    ``kept`` holds the saved rows of the off-map rooms the plan already has: a
    map edit removed them and runs skip them. A save may keep one by ID, but
    its settings stay as saved until it is moved to a room on the map.
    """
    raw = dict(room)
    stored = (kept or {}).get(identifier := str(raw["room"]))
    if stored is not None:
        room_map = {**room_map, identifier: identifier}
    raw.setdefault(
        "cleaning_mode",
        stored.get("cleaning_mode", default_cleaning_mode)
        if stored is not None
        else default_cleaning_mode,
    )
    raw.setdefault(
        "coverage_setting",
        stored.get("coverage_setting", default_coverage_setting)
        if stored is not None
        else default_coverage_setting,
    )
    raw["room_id"] = resolve_room_id(identifier, room_map)
    resolved = resolve_rooms([raw], room_map)[0]
    normalized = {
        "room_id": resolved.room_id,
        "cleaning_mode": resolved.cleaning_mode,
        "coverage_setting": resolved.coverage_setting,
        **(
            {"cadence": dict(raw["cadence"])}
            if isinstance(raw.get("cadence"), dict)
            else {}
        ),
    }
    for field in ("smart_stop", "smart_stop_threshold", "tiptoe"):
        if field in raw:
            normalized[field] = raw[field]
        elif stored is not None and field in stored:
            normalized[field] = stored[field]
    if stored is not None and not _same_room_settings(normalized, stored):
        raise validation_error(
            f"Room {identifier} is not on the map, so its settings can't change",
            "plan_room_off_map_settings",
        )
    return normalized


def _same_room_settings(room: Mapping[str, Any], stored: Mapping[str, Any]) -> bool:
    """Return whether a submitted room repeats a saved row's settings."""
    mode = str(stored.get("cleaning_mode", CleaningMode.VACUUM.value))
    coverage = str(stored.get("coverage_setting", CoverageSetting.OPTIMAL.value))
    if (room["cleaning_mode"], room["coverage_setting"]) != (mode, coverage):
        return False
    for field, default in (
        ("smart_stop", False),
        ("smart_stop_threshold", 50),
        ("tiptoe", False),
    ):
        if field in room and room[field] != stored.get(field, default):
            return False
    if "cadence" not in room:
        return True
    try:
        return normalize_cadence_policy(
            room["cadence"], cleaning_mode=mode, coverage_setting=coverage
        ) == normalize_cadence_policy(
            stored.get("cadence"), cleaning_mode=mode, coverage_setting=coverage
        )
    except ValueError:
        return False


def normalize_saved_area(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    item: Mapping[str, Any],
) -> dict[str, Any]:
    """Resolve one saved custom area that is bound to the current map."""
    try:
        area = manager.catalog.area(serial_number, item["area"])
    except KeyError as err:
        raise validation_error(
            f"Unknown custom area: {item['area']}",
            "unknown_area",
            {"area": str(item["area"])},
        ) from err
    _floor_plan, _circles, mode, coverage = validated_area_command(
        area,
        _current_floor_plan(entry),
        item.get("cleaning_mode"),
        item.get("coverage_setting"),
    )
    normalized = {
        "kind": "area",
        "area_id": area["id"],
        "cleaning_mode": mode.value,
        "coverage_setting": coverage.value,
    }
    if "smart_stop" in item:
        normalized["smart_stop"] = item["smart_stop"]
    return normalized


def resolve_room_id(identifier: str, room_map: Mapping[str, str]) -> str:
    """Resolve one live room ID or unambiguous display name."""
    try:
        room_id, _room_name = resolve_room_reference(identifier, room_map)
    except AmbiguousRoomError as err:
        raise validation_error(
            f"Ambiguous room: {identifier}",
            "ambiguous_room",
            {"room": identifier},
        ) from err
    except ValueError as err:
        raise validation_error(
            f"Unknown room: {identifier}",
            "unknown_rooms",
            {"rooms": identifier},
        ) from err
    return room_id
