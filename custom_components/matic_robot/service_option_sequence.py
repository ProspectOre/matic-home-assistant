"""Resolve mixed one-time room and custom-area requests."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Iterable, Mapping
from typing import TYPE_CHECKING, Any

from .area_binding_formats import AREA_SCHEMA_VERSION
from .client import CleaningMode, CoverageSetting, FloorPlan
from .const import MAX_ROOM_SEQUENCE_SIZE
from .managed_run import validation_error
from .plan_model import (
    PLAN_SETTING_DEFAULTS,
    RoomSequenceLimitError,
    leg_boundaries,
    normalize_plan_smart_stop,
    plan_floor_token,
    preview_legs,
)
from .plans import CleaningPlanManager
from .room_identity import room_cadence_identity
from .service_plans import plan_request_error, resolve_room_id, validated_area_command

if TYPE_CHECKING:
    from . import MaticConfigEntry


def option_sequence_request(
    data: Mapping[str, Any], entry: MaticConfigEntry, room_ids: Iterable[str]
) -> dict[str, Any]:
    """Normalize room lists, option entries and a whole floor to one request shape."""
    runtime = entry.runtime_data
    default_mode = getattr(runtime, "cleaning_mode", CleaningMode.BOTH)
    default_coverage = getattr(runtime, "coverage_setting", CoverageSetting.OPTIMAL)
    default_mode = str(getattr(default_mode, "value", default_mode))
    default_coverage = str(getattr(default_coverage, "value", default_coverage))
    source: Iterable[Mapping[str, Any]] = (
        [{"room": room_id} for room_id in room_ids]
        if data.get("all_rooms")
        else data.get("entries", data.get("rooms", ()))
    )
    entries: list[dict[str, Any]] = []
    for raw in source:
        item = dict(raw)
        if "area" not in item:
            item["cleaning_mode"] = str(item.get("cleaning_mode", default_mode))
            item["coverage_setting"] = str(
                item.get("coverage_setting", default_coverage)
            )
        item["smart_stop"] = bool(item.get("smart_stop", False))
        if "room" in item:
            item["smart_stop_threshold"] = int(item.get("smart_stop_threshold", 50))
        entries.append(item)
    return {
        "entries": entries,
        "return_to_base": bool(data.get("return_to_base", True)),
        "use_room_schedule": bool(data.get("use_room_schedule", False)),
        "override_room_schedule": bool(data.get("override_room_schedule", False)),
    }


def _cadence_reasons(room: Mapping[str, Any]) -> list[str]:
    cadence = room.get("cadence")
    if not isinstance(cadence, Mapping):
        return []
    return [
        reason
        for reason, due in (
            ("mop_due", cadence.get("mop_due")),
            ("coverage_due", cadence.get("coverage_due")),
        )
        if due is True
    ]


def sequence_preview_entries(preview: Mapping[str, Any]) -> list[dict[str, Any]]:
    entries = preview.get("entries")
    if not isinstance(entries, list):
        return []
    return [
        {**entry, "cadence_reasons": _cadence_reasons(entry)}
        if isinstance(entry, Mapping) and entry.get("kind") == "room"
        else dict(entry)
        for entry in entries
        if isinstance(entry, Mapping)
    ]


def sequence_preview_rooms(preview: Mapping[str, Any]) -> list[dict[str, Any]]:
    rooms = preview.get("rooms")
    if not isinstance(rooms, list):
        return []
    return [
        {
            **room,
            "cadence_progress": room.get("cadence"),
            "cadence_reasons": _cadence_reasons(room),
        }
        for room in rooms
        if isinstance(room, Mapping)
    ]


def _preview_option_sequence(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    floor_plan: FloorPlan,
    room_map: Mapping[str, str],
    data: Mapping[str, Any],
    plan_id: str,
    room_identities: Mapping[str, str | None],
    rooms: list[dict[str, Any]],
    entries: list[dict[str, Any]],
    request_entries: list[dict[str, Any]],
    transient_areas: dict[str, dict[str, Any]],
    refs: list[str],
) -> dict[str, Any]:
    """Run the shared planner and fingerprint resolved one-time entries."""
    plan = normalize_plan_smart_stop(
        {
            "name": "One-time clean",
            "enabled": True,
            "run_behavior": "ordered",
            "return_to_base": bool(data.get("return_to_base", True)),
            "occupancy_aware": False,
            "start_timeout": PLAN_SETTING_DEFAULTS["start_timeout"],
            "completion_timeout": PLAN_SETTING_DEFAULTS["completion_timeout"],
            "rooms": rooms,
            "entries": entries,
        }
    )
    manager.catalog.transient_definitions.register(
        serial_number, plan_id, plan, transient_areas
    )
    try:
        preview = manager.planning.preview(
            serial_number,
            room_map,
            plan_id,
            floor_token=plan_floor_token(floor_plan),
            room_identities={
                room_id: identity
                for room_id, identity in room_identities.items()
                if identity is not None
            },
            intelligent=False,
            floor_plan=floor_plan,
            use_shared_schedule=bool(data.get("use_room_schedule", False)),
            apply_due_settings=(
                bool(data.get("use_room_schedule", False))
                and not bool(data.get("override_room_schedule", False))
            ),
        )
    except KeyError as err:
        raise validation_error(
            "This one-time clean is no longer available to preview",
            "invalid_plan",
        ) from err
    except ValueError as err:
        raise plan_request_error(err) from err
    preview["mission_boundaries"] = leg_boundaries(
        preview_legs(preview.get("entries", []))
    )
    payload = {
        "kind": "transient_sequence_v1",
        "entry_id": entry.entry_id,
        "floor_token": plan_floor_token(floor_plan),
        "room_identities": dict(sorted(room_identities.items())),
        "requested_entries": request_entries,
        "resolved_entries": preview.get("entries", []),
        "rooms": preview.get("rooms", []),
        "return_to_base": bool(data.get("return_to_base", True)),
        "use_room_schedule": bool(data.get("use_room_schedule", False)),
        "override_room_schedule": bool(data.get("override_room_schedule", False)),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    preview["preview_token"] = hashlib.sha256(encoded).hexdigest()
    preview["floor_token"] = plan_floor_token(floor_plan)
    preview["entry_id"] = entry.entry_id
    preview["transient_refs"] = refs
    if preview.get("daily_limit_held_rooms") and not (
        preview.get("rooms") or preview.get("entries")
    ):
        preview["blocker"] = "daily_limit_reached"
    return {"plan": plan, "preview": preview, "areas": transient_areas, "refs": refs}


def resolve_option_sequence(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    floor_plan: FloorPlan,
    room_map: Mapping[str, str],
    data: Mapping[str, Any],
    *,
    plan_id: str,
    user_id: str | None,
    allow_consumed_refs: bool = False,
) -> dict[str, Any]:
    """Resolve transient entries through the same planner as saved plans."""
    if len(data["entries"]) > MAX_ROOM_SEQUENCE_SIZE:
        raise RoomSequenceLimitError(
            f"A clean can include at most {MAX_ROOM_SEQUENCE_SIZE} entries"
        )
    rooms: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []
    transient_areas: dict[str, dict[str, Any]] = {}
    refs: list[str] = []
    room_ids: set[str] = set()
    area_ids: set[str] = set()
    room_identities = {
        room.id: room_cadence_identity(floor_plan, room.id) for room in floor_plan.rooms
    }
    request_entries: list[dict[str, Any]] = []
    for item in data["entries"]:
        _append_option_sequence_entry(
            manager,
            serial_number,
            entry,
            floor_plan,
            room_map,
            item,
            user_id,
            allow_consumed_refs,
            room_identities,
            rooms,
            entries,
            request_entries,
            transient_areas,
            refs,
            room_ids,
            area_ids,
        )

    return _preview_option_sequence(
        manager,
        serial_number,
        entry,
        floor_plan,
        room_map,
        data,
        plan_id,
        room_identities,
        rooms,
        entries,
        request_entries,
        transient_areas,
        refs,
    )


def _append_option_sequence_entry(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    floor_plan: FloorPlan,
    room_map: Mapping[str, str],
    item: Mapping[str, Any],
    user_id: str | None,
    allow_consumed_refs: bool,
    room_identities: Mapping[str, str | None],
    rooms: list[dict[str, Any]],
    entries: list[dict[str, Any]],
    request_entries: list[dict[str, Any]],
    transient_areas: dict[str, dict[str, Any]],
    refs: list[str],
    room_ids: set[str],
    area_ids: set[str],
) -> None:
    """Resolve one entry and append its shared-planner representation."""
    smart_stop = bool(item.get("smart_stop", False))
    if "room" in item:
        mode = str(item["cleaning_mode"])
        coverage = str(item["coverage_setting"])
        room_id = resolve_room_id(str(item["room"]), room_map)
        if room_id in room_ids:
            raise validation_error("A room appears more than once", "duplicate_room")
        room_ids.add(room_id)
        rooms.append(
            {
                "room_id": room_id,
                "cleaning_mode": mode,
                "coverage_setting": coverage,
                "smart_stop": smart_stop,
                "smart_stop_threshold": int(item.get("smart_stop_threshold", 50)),
                "cadence_identity": room_identities.get(room_id),
            }
        )
        entries.append({"kind": "room", "room_id": room_id})
        request_entries.append(
            {
                "kind": "room",
                "room_id": room_id,
                "cleaning_mode": mode,
                "coverage_setting": coverage,
                "smart_stop": smart_stop,
                "smart_stop_threshold": int(item.get("smart_stop_threshold", 50)),
            }
        )
        return

    area_ref = str(item["area_ref"]) if "area_ref" in item else None
    if area_ref is not None:
        mode = str(item["cleaning_mode"])
        coverage = str(item["coverage_setting"])
        area_id, area_name = _resolve_transient_area(
            manager,
            serial_number,
            entry,
            floor_plan,
            area_ref,
            item,
            mode,
            coverage,
            user_id,
            allow_consumed_refs,
        )
        review = manager.transient_area_reviews[area_ref]
        transient_areas[area_id] = {
            "id": area_id,
            "name": area_name,
            "schema_version": review.get("schema_version", AREA_SCHEMA_VERSION),
            "circles": list(review["circles"]),
            "outline": review.get("outline"),
            "map_binding": review["map_binding"],
            "cleaning_mode": mode,
            "coverage_setting": coverage,
        }
        refs.append(area_ref)
    else:
        area_id, mode, coverage = _resolve_saved_area(
            manager, serial_number, floor_plan, item
        )
    if area_id in area_ids:
        raise validation_error("A custom area appears more than once", "duplicate_area")
    area_ids.add(area_id)
    entries.append(
        {
            "kind": "area",
            "area_id": area_id,
            "cleaning_mode": mode,
            "coverage_setting": coverage,
            "smart_stop": smart_stop,
        }
    )
    request_entries.append(
        {
            "kind": "area",
            "area_id": area_id,
            "cleaning_mode": mode,
            "coverage_setting": coverage,
            "smart_stop": smart_stop,
            **(
                {"area_ref_sha256": hashlib.sha256(area_ref.encode()).hexdigest()}
                if area_ref is not None
                else {}
            ),
        }
    )


def _resolve_transient_area(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    floor_plan: FloorPlan,
    area_ref: str,
    item: Mapping[str, Any],
    mode: str,
    coverage: str,
    user_id: str | None,
    allow_consumed_refs: bool,
) -> tuple[str, str]:
    """Verify one user-bound review ref and return its ephemeral identity."""
    review = manager.transient_area_reviews.get(area_ref)
    if not isinstance(review, dict):
        raise validation_error(
            "Review the custom area again before cleaning", "area_review_expired"
        )
    if (
        review.get("entry_id") != entry.entry_id
        or review.get("serial_number") != serial_number
        or review.get("user_id") != user_id
        or review.get("floor_token") != plan_floor_token(floor_plan)
        or review.get("map_identity") != entry.runtime_data.slam_map.mission_identity
        or float(review.get("expires_at", 0)) <= time.monotonic()
        or (review.get("consumed") is True and not allow_consumed_refs)
    ):
        raise validation_error(
            "Review the custom area again before cleaning", "area_review_stale"
        )
    if (
        item.get("name") != review.get("name")
        or mode != review.get("cleaning_mode")
        or coverage != review.get("coverage_setting")
    ):
        raise validation_error(
            "The reviewed custom area settings changed", "area_review_stale"
        )
    area_id = "__transient_area_" + hashlib.sha256(area_ref.encode()).hexdigest()[:32]
    return area_id, str(review["name"])


def _resolve_saved_area(
    manager: CleaningPlanManager,
    serial_number: str,
    floor_plan: FloorPlan,
    item: Mapping[str, Any],
) -> tuple[str, str, str]:
    """Validate a saved area reference against the current map."""
    try:
        area = manager.catalog.area(serial_number, str(item["area"]))
    except KeyError as err:
        raise validation_error(
            "A custom area in this one-time clean no longer exists",
            "plan_area_missing",
        ) from err
    _floor, _circles, resolved_mode, resolved_coverage = validated_area_command(
        area, floor_plan, item.get("cleaning_mode"), item.get("coverage_setting")
    )
    return area["id"], resolved_mode.value, resolved_coverage.value
