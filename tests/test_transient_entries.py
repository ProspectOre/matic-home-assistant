"""Transient one-time entries use the saved-plan admission and stop policy."""

from __future__ import annotations

import time
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.const import MAX_ROOM_SEQUENCE_SIZE
from custom_components.matic_robot.plan_model import (
    RoomSequenceLimitError,
    plan_area_fingerprint,
    plan_floor_token,
)
from custom_components.matic_robot.plan_transient import TransientDefinitions
from custom_components.matic_robot.robot_commands import CleanPlanArea, RobotCommands
from custom_components.matic_robot.run_stop_policy import ManagedStopPolicy
from custom_components.matic_robot.service_option_sequence import (
    option_sequence_request,
    resolve_option_sequence,
    sequence_preview_entries,
    sequence_preview_rooms,
)
from tests.plans.fakes import memory_manager
from tests.test_entities import _entry as entity_entry
from tests.test_services import _area_binding as area_binding
from tests.test_services import _area_floor_plan as area_floor_plan


def _entry(floor_plan) -> SimpleNamespace:
    return SimpleNamespace(
        entry_id="transient-entry",
        runtime_data=SimpleNamespace(
            slam_map=SimpleNamespace(mission_identity="mission-current")
        ),
    )


def _review_transient_area(manager, entry, floor_plan, area_ref: str) -> None:
    manager.transient_area_reviews[area_ref] = {
        "entry_id": entry.entry_id,
        "serial_number": "serial",
        "user_id": "alice",
        "floor_token": plan_floor_token(floor_plan),
        "map_identity": "mission-current",
        "map_binding": area_binding(floor_plan),
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Desk",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "outline": None,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "expires_at": time.monotonic() + 300,
        "consumed": False,
    }


def test_transient_definitions_are_copied_and_released() -> None:
    definitions = TransientDefinitions()
    definitions.register(
        "serial", "one-time", {"name": "Once"}, {"area": {"id": "area"}}
    )

    area = definitions.area("serial", "area")
    assert area == {"id": "area"}
    assert definitions.area("serial", "missing") is None
    area["id"] = "changed"
    assert definitions.area("serial", "area") == {"id": "area"}
    assert definitions.plan("serial", "one-time") == {"name": "Once"}
    definitions.release("serial", "one-time")
    assert definitions.area("serial", "area") is None
    assert definitions.plan("serial", "one-time") is None


def test_transient_definitions_release_is_scoped_to_one_plan() -> None:
    definitions = TransientDefinitions()
    definitions.release("missing-serial", "one-time")
    definitions.register("serial", "first", {"name": "First"}, {})
    definitions.register(
        "serial", "second", {"name": "Second"}, {"area": {"id": "area"}}
    )

    definitions.release("serial", "first")

    assert definitions.plan("serial", "first") is None
    assert definitions.plan("serial", "second") == {"name": "Second"}
    assert definitions.area("serial", "area") == {"id": "area"}
    definitions.release("serial", "second")
    assert definitions.area("serial", "area") is None


def test_option_preview_projections_handle_missing_and_mixed_data() -> None:
    assert sequence_preview_entries({}) == []
    assert sequence_preview_rooms({}) == []
    assert sequence_preview_entries(
        {
            "entries": [
                {"kind": "room", "cadence": {"mop_due": True}},
                {"kind": "room"},
                {"kind": "area"},
                "invalid",
            ]
        }
    ) == [
        {"kind": "room", "cadence": {"mop_due": True}, "cadence_reasons": ["mop_due"]},
        {"kind": "room", "cadence_reasons": []},
        {"kind": "area"},
    ]
    assert sequence_preview_rooms({"rooms": None}) == []
    assert sequence_preview_rooms(
        {
            "rooms": [
                {"cadence": {"coverage_due": True}},
                "invalid",
            ]
        }
    ) == [
        {
            "cadence": {"coverage_due": True},
            "cadence_progress": {"coverage_due": True},
            "cadence_reasons": ["coverage_due"],
        }
    ]


def test_option_sequence_rejects_missing_stale_and_duplicate_area_reviews(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    area_ref = "v" * 43
    item = {
        "area_ref": area_ref,
        "name": "Desk",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": False,
    }

    with pytest.raises(ServiceValidationError) as missing:
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {},
            {"entries": [item]},
            plan_id="missing-review",
            user_id="alice",
        )
    assert missing.value.translation_key == "area_review_expired"

    _review_transient_area(manager, entry, floor_plan, area_ref)
    changed = {**item, "cleaning_mode": "mop"}
    with pytest.raises(ServiceValidationError) as changed_settings:
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {},
            {"entries": [changed]},
            plan_id="changed-settings",
            user_id="alice",
        )
    assert changed_settings.value.translation_key == "area_review_stale"

    with pytest.raises(ServiceValidationError, match="more than once") as duplicate:
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {},
            {"entries": [item, item]},
            plan_id="duplicate-area",
            user_id="alice",
        )
    assert duplicate.value.translation_key == "duplicate_area"


@pytest.mark.parametrize("drift", ("floor", "map_identity", "geometry"))
def test_option_sequence_rejects_review_after_floor_or_map_changes(
    hass: HomeAssistant, drift: str
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    area_ref = "f" * 43
    _review_transient_area(manager, entry, floor_plan, area_ref)
    reviewed_entry = {
        "area_ref": area_ref,
        "name": "Desk",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }
    current_floor = floor_plan
    if drift == "floor":
        current_floor = replace(
            floor_plan,
            partition_protocol_id="replacement-partition",
            partition_id_wire=b"replacement-partition",
        )
    elif drift == "geometry":
        room = floor_plan.rooms[0]
        current_floor = replace(
            floor_plan,
            rooms=(
                replace(
                    room,
                    boundary=tuple((x + 0.1, y) for x, y in room.boundary),
                ),
                *floor_plan.rooms[1:],
            ),
        )
    else:
        entry.runtime_data.slam_map.mission_identity = "replacement-mission"

    with pytest.raises(ServiceValidationError) as stale:
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            current_floor,
            {},
            {"entries": [reviewed_entry]},
            plan_id="stale-area-review",
            user_id="alice",
        )

    expected = "area_map_changed" if drift == "geometry" else "area_review_stale"
    assert stale.value.translation_key == expected


@pytest.mark.parametrize(
    ("overrides", "mode", "coverage"),
    [
        ({}, "vacuum", "heavy_duty"),
        ({"cleaning_mode": "mop"}, "mop", "heavy_duty"),
        ({"coverage_setting": "quick"}, "vacuum", "quick"),
    ],
)
async def test_option_sequence_resolves_saved_area_through_the_shared_planner(
    hass: HomeAssistant, overrides: dict[str, str], mode: str, coverage: str
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "desk",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Desk",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "heavy_duty",
            "map_binding": area_binding(floor_plan),
        },
    )
    entry = _entry(floor_plan)
    request = option_sequence_request(
        {"entries": [{"area": "desk", **overrides}]}, entry, ()
    )
    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {},
        request,
        plan_id="saved-area",
        user_id="alice",
    )
    assert result["preview"]["entries"][0]["kind"] == "area"
    assert result["preview"]["entries"][0]["name"] == "Desk"
    assert result["preview"]["entries"][0]["cleaning_mode"] == mode
    assert result["preview"]["entries"][0]["coverage_setting"] == coverage


def test_option_sequence_maps_stale_planner_input_to_validation_error(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = _entry(floor_plan)
    with (
        patch.object(manager.planning, "preview", side_effect=KeyError("stale")),
        pytest.raises(ServiceValidationError) as raised,
    ):
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name},
            {
                "entries": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ]
            },
            plan_id="stale-plan",
            user_id=None,
        )
    assert raised.value.translation_key == "invalid_plan"


def test_option_sequence_maps_planner_value_error_to_validation_error(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    with (
        patch.object(manager.planning, "preview", side_effect=ValueError("invalid")),
        pytest.raises(ServiceValidationError) as raised,
    ):
        resolve_option_sequence(
            manager,
            "serial",
            _entry(floor_plan),
            floor_plan,
            {room.id: room.name},
            {
                "entries": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ]
            },
            plan_id="invalid-plan",
            user_id=None,
        )
    assert raised.value.translation_key == "invalid_plan"


def test_option_sequence_marks_only_fully_held_previews_as_blocked(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    held = {"entries": [], "rooms": [], "daily_limit_held_rooms": ["room"]}
    with patch.object(manager.planning, "preview", return_value=held):
        result = resolve_option_sequence(
            manager,
            "serial",
            _entry(floor_plan),
            floor_plan,
            {},
            {"entries": []},
            plan_id="held-plan",
            user_id=None,
        )
    assert result["preview"]["blocker"] == "daily_limit_reached"

    for remaining in (
        {"rooms": [{"room_id": "room"}], "entries": []},
        {
            "rooms": [],
            "entries": [
                {
                    "kind": "area",
                    "area_id": "rug",
                    "name": "Rug",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "binding_fingerprint": "a" * 64,
                }
            ],
        },
    ):
        partial = {**remaining, "daily_limit_held_rooms": ["other-room"]}
        with patch.object(manager.planning, "preview", return_value=partial):
            result = resolve_option_sequence(
                manager,
                "serial",
                _entry(floor_plan),
                floor_plan,
                {},
                {"entries": []},
                plan_id="partially-held-plan",
                user_id=None,
            )
        assert "blocker" not in result["preview"]


def test_option_sequence_rejects_oversized_and_duplicate_room_requests(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = _entry(floor_plan)
    with pytest.raises(RoomSequenceLimitError):
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name},
            {"entries": [{}] * (MAX_ROOM_SEQUENCE_SIZE + 1)},
            plan_id="oversized-plan",
            user_id=None,
        )

    item = {
        "room": room.id,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }
    with pytest.raises(ServiceValidationError) as raised:
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name},
            {"entries": [item, item]},
            plan_id="duplicate-room-plan",
            user_id=None,
        )
    assert raised.value.translation_key == "duplicate_room"


def test_option_sequence_request_leaves_saved_area_overrides_optional() -> None:
    entry = _entry(area_floor_plan())

    request = option_sequence_request({"entries": [{"area": "saved-area"}]}, entry, ())

    assert request["entries"] == [{"area": "saved-area", "smart_stop": False}]


def test_option_sequence_reports_missing_saved_area(hass: HomeAssistant) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()

    with pytest.raises(ServiceValidationError) as raised:
        resolve_option_sequence(
            manager,
            "serial",
            _entry(floor_plan),
            floor_plan,
            {},
            {
                "entries": [
                    {
                        "area": "missing-area",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ]
            },
            plan_id="missing-area-plan",
            user_id=None,
        )
    assert raised.value.translation_key == "plan_area_missing"


def test_transient_room_uses_managed_preview_and_keeps_smart_stop(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    room = floor_plan.rooms[0]
    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {room.id: room.name},
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "smart_stop": True,
                    "smart_stop_threshold": 72,
                }
            ],
            "return_to_base": True,
        },
        plan_id="__matic_manual_room_sequence_1__",
        user_id="alice",
    )

    assert result["preview"]["rooms"][0]["room_id"] == room.id
    policy = ManagedStopPolicy.from_plan(result["plan"])
    assert policy.for_target({"kind": "room", "id": room.id, "name": room.name}) == (
        True,
        72,
    )
    assert "__matic_manual_room_sequence_1__" not in manager.catalog.plans("serial")


def test_transient_area_review_is_not_catalog_data_and_disappears_after_restart(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    area_ref = "r" * 43
    manager.transient_area_reviews[area_ref] = {
        "entry_id": entry.entry_id,
        "serial_number": "serial",
        "user_id": "alice",
        "floor_token": plan_floor_token(floor_plan),
        "map_identity": "mission-current",
        "map_binding": area_binding(floor_plan),
        "name": "Desk",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "outline": None,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "expires_at": time.monotonic() + 300,
        "consumed": False,
    }
    request = {
        "entries": [
            {
                "area_ref": area_ref,
                "name": "Desk",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "smart_stop": True,
            }
        ],
        "return_to_base": True,
    }
    with pytest.raises(ServiceValidationError, match="Review the custom area again"):
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name for room in floor_plan.rooms},
            request,
            plan_id="__matic_manual_room_sequence_wrong_user__",
            user_id="mallory",
        )

    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {room.id: room.name for room in floor_plan.rooms},
        request,
        plan_id="__matic_manual_room_sequence_2__",
        user_id="alice",
    )
    area_id = result["preview"]["entries"][0]["area_id"]
    assert result["preview"]["entries"][0]["name"] == "Desk"
    assert ManagedStopPolicy.from_plan(result["plan"]).for_target(
        {"kind": "area", "id": area_id, "name": "Desk"}
    ) == (True, None)
    assert area_id not in manager.catalog.areas("serial")

    restarted = memory_manager(hass)
    assert restarted.catalog.transient_definitions.area("serial", area_id) is None
    assert area_id not in restarted.catalog.areas("serial")


def test_one_time_sequence_previews_a_room_and_transient_area_together(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    room = floor_plan.rooms[0]
    area_ref = "m" * 43
    manager.transient_area_reviews[area_ref] = {
        "entry_id": entry.entry_id,
        "serial_number": "serial",
        "user_id": "alice",
        "floor_token": plan_floor_token(floor_plan),
        "map_identity": "mission-current",
        "map_binding": area_binding(floor_plan),
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Desk",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "outline": None,
        "cleaning_mode": "mop",
        "coverage_setting": "heavy_duty",
        "expires_at": time.monotonic() + 300,
        "consumed": False,
    }

    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {item.id: item.name for item in floor_plan.rooms},
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
                {
                    "area_ref": area_ref,
                    "name": "Desk",
                    "cleaning_mode": "mop",
                    "coverage_setting": "heavy_duty",
                },
            ],
            "return_to_base": True,
        },
        plan_id="__matic_manual_room_sequence_mixed__",
        user_id="alice",
    )

    preview = result["preview"]
    area_id = preview["entries"][1]["area_id"]
    assert [item["kind"] for item in preview["entries"]] == ["room", "area"]
    assert preview["entries"][0]["room_id"] == room.id
    assert preview["entries"][1]["name"] == "Desk"
    assert preview["mission_boundaries"] == [1]
    assert result["plan"]["entries"][1]["area_id"] == area_id
    assert area_id not in manager.catalog.areas("serial")


def test_legacy_rooms_and_option_entries_share_one_preview_fingerprint(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    entry.runtime_data.cleaning_mode = "mop"
    entry.runtime_data.coverage_setting = "heavy_duty"
    room = floor_plan.rooms[0]
    legacy = option_sequence_request(
        {"rooms": [{"room": room.id}], "use_room_schedule": True}, entry, ()
    )
    option = option_sequence_request(
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "mop",
                    "coverage_setting": "heavy_duty",
                    "smart_stop": False,
                    "smart_stop_threshold": 50,
                }
            ],
            "use_room_schedule": True,
        },
        entry,
        (),
    )
    assert legacy == option

    previews = [
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name},
            request,
            plan_id=f"__matic_manual_room_sequence_{index}__",
            user_id="alice",
        )["preview"]
        for index, request in enumerate((legacy, option), start=1)
    ]
    assert previews[0]["preview_token"] == previews[1]["preview_token"]
    assert previews[0]["rooms"] == previews[1]["rooms"]
    assert previews[0]["entries"] == previews[1]["entries"]


async def test_restart_lost_transient_outline_refuses_motion_without_completion_credit(
    hass: HomeAssistant,
) -> None:
    entry = entity_entry()
    previous = memory_manager(hass)
    entry.runtime_data.cleaning_plans = previous
    floor_plan = entry.runtime_data.session.floor.value
    circles = [{"x": 1.0, "y": 2.0, "radius": 0.35}]
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Unsent draft",
        "circles": circles,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": binding_for_area(floor_plan, circles),
    }
    area_id = "__transient_area_lost_after_restart"
    previous.catalog.transient_definitions.register(
        "synthetic-serial",
        "__matic_manual_room_sequence_9__",
        {"rooms": [], "entries": []},
        {area_id: {"id": area_id, **area}},
    )
    fingerprint = plan_area_fingerprint(area)

    # A new manager represents the post-restart process: no outline cache or
    # durable custom area exists, so the interrupted leg cannot be resumed.
    restarted = memory_manager(hass)
    entry.runtime_data.cleaning_plans = restarted
    command = CleanPlanArea(
        area_id=area_id,
        fingerprint=fingerprint,
        cleaning_mode="vacuum",
        coverage="standard",
        motion_token=restarted.control.begin_managed_motion("synthetic-serial"),
        session_id=UUID("33333333-3333-4333-8333-333333333333"),
        floor_token=plan_floor_token(floor_plan),
    )
    client = entry.runtime_data.session.client
    client.async_start_custom_coverage = AsyncMock()

    with pytest.raises(ServiceValidationError) as error:
        await RobotCommands(hass, entry, None).async_start_plan_leg(command)

    assert error.value.translation_key == "plan_area_missing"
    client.async_start_custom_coverage.assert_not_awaited()
    assert restarted.repository.last_run("synthetic-serial") is None
