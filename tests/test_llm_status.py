"""Matic LLM status and read-only tools."""

from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from zoneinfo import ZoneInfo

import pytest
from homeassistant.core import State
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import llm
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import FloorPlan, MapZone, Room
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.llm import MaticRobotStatusAPI
from custom_components.matic_robot.llm_common import _resolve_entry, entry_name
from custom_components.matic_robot.llm_firmware import MaticGetFirmwareTool
from custom_components.matic_robot.llm_history import MaticGetRunHistoryTool
from custom_components.matic_robot.llm_status import (
    MaticGetOperationsTool,
    MaticGetSchedulesTool,
    MaticGetZonesTool,
)
from custom_components.matic_robot.plan_model import CleaningRoom
from tests.llm_support import (
    _context,
    _entry,
    _hass,
    _schedule,
    _timing_hass,
    _with_telemetry,
)
from tests.plans.fakes import memory_manager


async def test_get_firmware_reads_cached_tracker_without_robot_io() -> None:
    entry = _entry()
    second_entry = _entry(name="Synthetic Robot", entry_id="entry-two")
    cached_report = {
        "id": "a" * 24,
        "revision": 3,
        "observation_contexts": ["cleaning"],
    }
    tracker = SimpleNamespace(
        report=MagicMock(return_value=cached_report),
        report_history=MagicMock(return_value=[cached_report]),
    )
    entry.runtime_data.firmware_tracker = tracker
    second_tracker = SimpleNamespace(
        report=MagicMock(return_value={"id": "b" * 24}),
        report_history=MagicMock(return_value=[]),
    )
    second_entry.runtime_data.firmware_tracker = second_tracker
    hass = _hass(entry, second_entry)
    tool = MaticGetFirmwareTool()

    result = (
        await tool.async_call(
            hass,
            llm.ToolInput(tool.name, {"robot": "entry-one", "include_history": True}),
            _context(),
        )
    ).data

    assert result == {
        "read_only": True,
        "robots": [
            {
                "robot": "Synthetic Robot",
                "entry_id": "entry-one",
                "report": cached_report,
                "history": [cached_report],
            }
        ],
    }
    tracker.report.assert_called_once_with("entry-one")
    tracker.report_history.assert_called_once_with("entry-one")
    entry.runtime_data.client.async_get_cleaning_session_records.assert_not_awaited()

    all_robots = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    assert [robot["robot"] for robot in all_robots["robots"]] == [
        "Synthetic Robot",
        "Synthetic Robot",
    ]
    assert [robot["entry_id"] for robot in all_robots["robots"]] == [
        "entry-one",
        "entry-two",
    ]
    assert all("history" not in robot for robot in all_robots["robots"])
    tracker.report_history.assert_called_once_with("entry-one")
    second_tracker.report_history.assert_not_called()


async def test_firmware_research_tool_requires_current_admin() -> None:
    hass = _hass(_entry(), user=SimpleNamespace(is_admin=False))
    tool = MaticGetFirmwareTool()
    with pytest.raises(HomeAssistantError, match="Only a Home Assistant administrator"):
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())

    no_user = _context(None)
    with pytest.raises(HomeAssistantError, match="Only a Home Assistant administrator"):
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), no_user)

    removed_user = _context("deleted-user")
    hass.auth.async_get_user.return_value = None
    with pytest.raises(HomeAssistantError, match="Only a Home Assistant administrator"):
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), removed_user)
    hass.auth.async_get_user.assert_awaited_with("deleted-user")


@pytest.mark.parametrize(
    "tool_name",
    [
        "MaticGetOperations",
        "MaticGetPlan",
        "MaticGetNativeHistory",
        "MaticGetRecentEvents",
        "MaticGetActivity",
    ],
)
async def test_retained_operations_tools_recheck_admin_after_demotion(
    tool_name: str,
) -> None:
    hass = _hass(_entry())
    hass.auth.async_get_user.side_effect = [
        SimpleNamespace(is_admin=True),
        SimpleNamespace(is_admin=False),
    ]
    instance = await MaticRobotStatusAPI(hass).async_get_api_instance(_context())
    tool = next(tool for tool in instance.tools if tool.name == tool_name)

    with pytest.raises(HomeAssistantError, match="Only a Home Assistant administrator"):
        await tool.async_call(hass, llm.ToolInput(tool_name, {}), _context())

    assert hass.auth.async_get_user.await_count == 2


async def test_firmware_claim_and_complete_tools_bind_args_and_errors() -> None:
    from custom_components.matic_robot.llm_firmware import (
        MaticClaimFirmwareInvestigationTool,
        MaticCompleteFirmwareInvestigationTool,
    )

    entry = _entry()
    tracker = SimpleNamespace(
        async_claim_investigation=AsyncMock(return_value={"token": "synthetic-token"}),
        async_complete_investigation=AsyncMock(),
    )
    entry.runtime_data.firmware_tracker = tracker
    hass = _hass(entry)
    claim = MaticClaimFirmwareInvestigationTool()
    claim_args = {
        "robot": "entry-one",
        "report_id": "a" * 24,
        "evidence_revision": 4,
        "routing_revision": 2,
        "provider": "researcher",
    }
    assert (
        await claim.async_call(hass, llm.ToolInput(claim.name, claim_args), _context())
    ).data == {"token": "synthetic-token"}
    tracker.async_claim_investigation.assert_awaited_once_with(
        "entry-one",
        report_id="a" * 24,
        evidence_revision=4,
        routing_revision=2,
        provider="researcher",
    )

    complete = MaticCompleteFirmwareInvestigationTool()
    complete_args = {
        **claim_args,
        "token": "synthetic-token-1234",
        "disposition": "needs_evidence",
        "summary": "Synthetic bounded assessment",
        "sources": ["https://example.invalid/source"],
    }
    assert (
        await complete.async_call(
            hass, llm.ToolInput(complete.name, complete_args), _context()
        )
    ).data == {"recorded": True, "robot_control_changed": False}
    tracker.async_complete_investigation.assert_awaited_once_with(
        "entry-one",
        report_id="a" * 24,
        evidence_revision=4,
        routing_revision=2,
        provider="researcher",
        token="synthetic-token-1234",
        disposition="needs_evidence",
        summary="Synthetic bounded assessment",
        sources=["https://example.invalid/source"],
    )

    tracker.async_claim_investigation.side_effect = ValueError("stale claim")
    with pytest.raises(HomeAssistantError, match="stale claim"):
        await claim.async_call(hass, llm.ToolInput(claim.name, claim_args), _context())

    tracker.async_complete_investigation.side_effect = ValueError("expired claim")
    with pytest.raises(HomeAssistantError, match="expired claim"):
        await complete.async_call(
            hass, llm.ToolInput(complete.name, complete_args), _context()
        )


async def test_operations_and_robot_resolution() -> None:
    named = _entry()
    fallback = _entry(name="", title="Fallback", entry_id="entry-two")
    hass = _hass(named, fallback)
    result = (
        await MaticGetOperationsTool().async_call(
            hass, llm.ToolInput("MaticGetOperations", {}), _context()
        )
    ).data
    assert result["read_only"] is True
    assert result["robot_count"] == 2
    robot = result["robots"][0]
    assert robot["name"] == "Synthetic Robot"
    assert robot["robot_reachable"] is True
    assert robot["robot"] == {
        "activity": "cleaning",
        "battery_percentage": 72,
        "current_room": "Study",
        "previous_room": "Kitchen",
        "error_codes": [207],
        "bag_full": None,
        "bag_missing": None,
        "native_session_active": True,
        "software_version": "172.13",
        "bag_observation": {},
    }
    assert robot["managed_runner"]["lock_held"] is True
    assert robot["native_reconciliation"]["room"] == "Study"
    assert entry_name(fallback) == "Fallback"


async def test_operations_includes_read_only_bag_observation_when_available() -> None:
    entry = _entry()
    entry.runtime_data.session.health = SimpleNamespace(
        bag_observation=MagicMock(
            return_value={
                "full": False,
                "missing": False,
                "full_events_observed": 1,
                "replacement_events_observed": 1,
                "last_full_at": "2026-09-02T10:00:00+00:00",
                "last_replaced_at": "2026-09-02T10:02:00+00:00",
            }
        )
    )
    hass = _hass(entry)

    result = (
        await MaticGetOperationsTool().async_call(
            hass, llm.ToolInput("MaticGetOperations", {}), _context()
        )
    ).data

    assert result["robots"][0]["robot"]["bag_observation"] == {
        "full": False,
        "missing": False,
        "full_events_observed": 1,
        "replacement_events_observed": 1,
        "last_full_at": "2026-09-02T10:00:00+00:00",
        "last_replaced_at": "2026-09-02T10:02:00+00:00",
    }


async def test_operations_reads_shared_timing_without_sampling_or_motion() -> None:
    hass, entry, sample = _timing_hass()
    tool = MaticGetOperationsTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    timing = result["robots"][0]["managed_runner"]["current_room_timing"]
    assert timing == {
        key: value for key, value in sample.items() if not key.startswith("matic_")
    }
    hass.data[er.DATA_REGISTRY].async_get_entity_id.assert_called_once_with(
        "sensor", DOMAIN, "synthetic-serial_current_room_active_time"
    )
    hass.states.get.assert_called_once_with("sensor.renamed_clock")
    entry.runtime_data.cleaning_plans.history.current_room_timing.assert_not_called()
    assert (
        result["robots"][0]["managed_runner"]["last_run"]["completed_room_count"] == 0
    )

    # The API forwards the published sample; it never calculates a newer clock.
    for value in (0, 100):
        newer = {**sample, "active_elapsed_seconds": value, "estimated_percent": value}
        hass.states.get.return_value = State("sensor.renamed_clock", str(value), newer)
        result = (
            await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
        ).data
        assert (
            result["robots"][0]["managed_runner"]["current_room_timing"][
                "estimated_percent"
            ]
            == value
        )
        assert result["robots"][0]["managed_runner"]["last_run"]["outcome"] == "running"
    # User-selected display units do not change the API's canonical seconds.
    hass.states.get.return_value = State(
        "sensor.renamed_clock", "0.58", {**sample, "unit_of_measurement": "min"}
    )
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    assert (
        result["robots"][0]["managed_runner"]["current_room_timing"][
            "active_elapsed_seconds"
        ]
        == 35
    )
    entry.runtime_data.cleaning_plans.history.current_room_timing.assert_not_called()


@pytest.mark.parametrize("paused", [False, True])
async def test_operations_preserves_unknown_estimates_and_paused_samples(
    paused,
) -> None:
    hass, entry, sample = _timing_hass()
    sample = {
        **sample,
        "expected_seconds": None,
        "estimated_percent": None,
        "baseline_samples": 2,
        "status": "suspended" if paused else "running",
    }
    entry.runtime_data.cleaning_plans.history.current_room.return_value["status"] = (
        sample["status"]
    )
    hass.states.get.return_value = State("sensor.renamed_clock", "35", sample)
    tool = MaticGetOperationsTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    timing = result["robots"][0]["managed_runner"]["current_room_timing"]
    assert timing["active_elapsed_seconds"] == 35
    assert timing["expected_seconds"] is timing["estimated_percent"] is None
    assert timing["status"] == sample["status"]


@pytest.mark.parametrize(
    "fields",
    [
        {"matic_entry_id": "other"},
        {"matic_metric": "other"},
        {"run_id": "old"},
        {"room_id": "other"},
        {"status": "suspended"},
        {"status": []},
        {"room": ""},
        {"active_elapsed_seconds": True},
        {"active_elapsed_seconds": -1},
        {"expected_seconds": 0},
        {"expected_seconds": True},
        {"estimated_percent": 101},
        {"estimated_percent": True},
        {"estimated_percent": 1.5},
        {"baseline_samples": -1},
    ],
)
async def test_operations_withholds_invalid_or_other_room_timing(fields) -> None:
    hass, _entry, sample = _timing_hass()
    hass.states.get.return_value = State(
        "sensor.renamed_clock", "35", {**sample, **fields}
    )
    tool = MaticGetOperationsTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    assert result["robots"][0]["managed_runner"]["current_room_timing"] is None


@pytest.mark.parametrize(
    "condition",
    [
        "unregistered",
        "absent",
        "unknown",
        "unavailable",
        "offline",
    ],
)
async def test_operations_withholds_unavailable_or_stale_timing(condition) -> None:
    hass, entry, sample = _timing_hass()
    if condition == "unregistered":
        hass.data[er.DATA_REGISTRY].async_get_entity_id.return_value = None
    elif condition == "absent":
        hass.states.get.return_value = None
    elif condition in {"unknown", "unavailable"}:
        hass.states.get.return_value = State("sensor.renamed_clock", condition, sample)
    elif condition == "offline":
        entry.runtime_data.session.error.set(RuntimeError("offline"))
    tool = MaticGetOperationsTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    assert result["robots"][0]["managed_runner"]["current_room_timing"] is None


@pytest.mark.parametrize("change", [None, "replaced", "cleaning_started", "room"])
async def test_operations_timing_follows_the_canonical_current_room(
    hass, change
) -> None:
    """A published sample counts only while plan history confirms its room."""
    hass_stub, entry, sample = _timing_hass()
    manager = entry.runtime_data.cleaning_plans = memory_manager(hass)
    serial, run_id = "synthetic-serial", sample["run_id"]
    room = CleaningRoom(sample["room_id"], sample["room"], "vacuum", "standard")
    async with manager.control.lock(serial):
        manager.control.prepare_run(serial)
        await manager.ledger.async_begin_run(
            serial, "home", run_id, 1, trigger="user", service="run_selected_plan"
        )
        await manager.ledger.async_mark_started(serial, "home", room, run_id=run_id)
        await manager.ledger.async_mark_resumed(serial, "home", room)
        if change == "replaced":
            manager.control.mark_managed_stop(serial)
            await manager.control.async_replace_managed_motion(serial)
        elif change is not None:
            manager.repository.robot(serial)["active_plan"][change] = None
        tool = MaticGetOperationsTool()
        operations = await tool.async_call(
            hass_stub, llm.ToolInput(tool.name, {}), _context()
        )
    timing = operations.data["robots"][0]["managed_runner"]["current_room_timing"]
    assert (timing is None) is (change is not None)


async def test_robot_resolution_variants() -> None:
    named = _entry()
    fallback = _entry(name="", title="Fallback", entry_id="entry-two")
    hass = _hass(named, fallback)

    tool = MaticGetOperationsTool()
    assert tool.resolve_entry(_hass(named), _context(), None) is named
    with pytest.raises(HomeAssistantError, match="More than one robot is set up"):
        tool.resolve_entry(hass, _context(), None)
    assert tool.resolve_entry(hass, _context(), "ENTRY-ONE") is named
    assert tool.resolve_entry(hass, _context(), "matic FALLBACK") is named
    assert tool.resolve_entry(hass, _context(), "fallback") is fallback
    duplicate_name = _entry(entry_id="entry-three")
    duplicates = [named, duplicate_name]
    assert _resolve_entry(duplicates, "ENTRY-ONE") is named
    with pytest.raises(HomeAssistantError, match="More than one robot has that name"):
        _resolve_entry(duplicates, "Synthetic Robot")
    with pytest.raises(HomeAssistantError, match="No robot is named missing"):
        tool.resolve_entry(hass, _context(), "missing")
    with pytest.raises(HomeAssistantError, match="No robot is set up"):
        tool.entries(_hass(), _context())


async def test_run_history_explains_endings_and_survives_robot_history_failures() -> (
    None
):
    entry = _entry()
    rooms = [{"name": f"Room {index}", "result": "cleaned"} for index in range(70)]
    runs = [
        {
            "id": "run-new",
            "source": "home_assistant",
            "started_at": "2026-10-30T10:00:00+00:00",
            "ended_at": "2026-10-30T10:30:00+00:00",
            "plan_name": "Whole home",
            "outcome": "partial",
            "ending": "low_battery",
            "rooms": rooms,
            "areas": [],
            "trail": "private",
        },
        {
            "id": "robot-old",
            "source": "robot",
            "started_at": "2026-10-29T10:00:00+00:00",
            "ended_at": None,
            "plan_name": None,
            "outcome": "unknown",
            "ending": "unknown",
            "rooms": [],
            "areas": [],
        },
    ]
    entry.runtime_data.cleaning_plans.history.run_history.return_value = runs
    records = (MagicMock(),)
    entry.runtime_data.client.async_get_cleaning_session_records.return_value = records
    hass = _hass(entry)
    tool = MaticGetRunHistoryTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {"limit": 1}), _context())
    ).data
    entry.runtime_data.cleaning_plans.history.run_history.assert_called_with(
        "synthetic-serial", records
    )
    assert result["robot_history"] is True
    assert "low_battery" in result["ending_meaning"]
    assert "another task took over; its source is unknown" in result["ending_meaning"]
    assert (
        "finished, stopped or unknown without actor attribution"
        in result["ending_meaning"]
    )
    assert result["runs"] == [
        {
            "source": "home_assistant",
            "started_at": "2026-10-30T10:00:00+00:00",
            "ended_at": "2026-10-30T10:30:00+00:00",
            "plan_name": "Whole home",
            "outcome": "partial",
            "ending": "low_battery",
            "rooms": rooms[:64],
            "areas": [],
        }
    ]

    entry.runtime_data.client.async_get_cleaning_session_records.side_effect = (
        CannotConnectError("offline")
    )
    failed = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    entry.runtime_data.cleaning_plans.history.run_history.assert_called_with(
        "synthetic-serial", ()
    )
    assert failed["robot_history"] is False
    assert len(failed["runs"]) == 2


async def test_schedules_list_rooms_by_name_and_the_runs_coming_up() -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (Room("study", "Study", "room-study", b"study", ()),),
    )
    entry = _entry(floor_plan=floor_plan)
    _with_telemetry(
        entry,
        timezone="America/Los_Angeles",
        scheduled_cleanings=2,
        schedules=(
            _schedule(),
            _schedule(
                name=None,
                weekdays=("sunday",),
                timezone="UTC",
                ordered=False,
                enabled=False,
                room_ids=(),
                cleaning_mode=None,
            ),
        ),
    )
    hass = _hass(entry)
    tool = MaticGetSchedulesTool()
    now = datetime(2026, 11, 2, 8, 0, tzinfo=ZoneInfo("America/Los_Angeles"))
    with patch.object(dt_util, "now", return_value=now):
        result = (
            await tool.async_call(
                hass, llm.ToolInput(tool.name, {"days": "3"}), _context()
            )
        ).data
    assert result["schedules"] == [
        {
            "name": "Weekday mornings",
            "enabled": True,
            "weekdays": ["monday", "wednesday"],
            "time": "09:30",
            "timezone": "America/Los_Angeles",
            "cleaning_mode": "vacuum_and_mop",
            "rooms": ["Study", "Unknown room"],
            "rooms_in_order": True,
        },
        {
            "name": None,
            "enabled": False,
            "weekdays": ["sunday"],
            "time": "09:30",
            "timezone": "UTC",
            "cleaning_mode": None,
            "rooms": [],
            "rooms_in_order": False,
        },
    ]
    assert result["upcoming"] == [
        {"name": "Weekday mornings", "starts_at": "2026-11-02T09:30:00-08:00"},
        {"name": "Weekday mornings", "starts_at": "2026-11-04T09:30:00-08:00"},
    ]
    assert result["upcoming_truncated"] is False
    assert result["schedules_readable"] is True

    # Half an hour into Monday's run, only later starts are listed.
    with patch.object(dt_util, "now", return_value=now.replace(hour=10)):
        later = (
            await tool.async_call(
                hass, llm.ToolInput(tool.name, {"days": "3"}), _context()
            )
        ).data
    assert later["upcoming"] == [
        {"name": "Weekday mornings", "starts_at": "2026-11-04T09:30:00-08:00"}
    ]

    every_day = tuple(
        _schedule(
            weekdays=(
                "monday",
                "tuesday",
                "wednesday",
                "thursday",
                "friday",
                "saturday",
                "sunday",
            ),
            minute_of_day=minute,
        )
        for minute in range(65)
    )
    _with_telemetry(entry, schedules=every_day)
    with patch.object(dt_util, "now", return_value=now):
        full = (
            await tool.async_call(
                hass, llm.ToolInput(tool.name, {"days": 14}), _context()
            )
        ).data
    assert len(full["schedules"]) == len(full["upcoming"]) == 64
    assert full["upcoming_truncated"] is True

    no_map = _entry()
    _with_telemetry(no_map, schedules=(_schedule(),))
    with patch.object(dt_util, "now", return_value=now):
        bare = (
            await tool.async_call(
                _hass(no_map), llm.ToolInput(tool.name, {}), _context()
            )
        ).data
    assert bare["schedules"][0]["rooms"] == ["Unknown room", "Unknown room"]
    assert bare["schedules"][0]["timezone"] is None
    assert bare["schedules_readable"] is False


async def test_zones_name_the_rooms_they_cover_on_the_current_map() -> None:
    square = ((0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0))
    floor_plan = FloorPlan(
        7,
        "partition",
        b"partition",
        (
            Room("study", "Study", "room-study", b"study", square),
            Room(
                "hall",
                "Hall",
                "room-hall",
                b"hall",
                ((10.0, 0.0), (14.0, 0.0), (14.0, 4.0), (10.0, 4.0)),
            ),
        ),
    )
    zone = MapZone(7, "no_go", 1, ((1.0, 1.0), (2.0, 1.0), (2.0, 2.0), (1.0, 2.0)))
    other_floor = MapZone(8, "no_go", 1, square)
    entry = _entry(floor_plan=floor_plan)
    _with_telemetry(entry, zones=(zone, other_floor))
    entry.runtime_data.client.endpoint_health = {"zones": "ok"}
    tool = MaticGetZonesTool()
    result = (
        await tool.async_call(_hass(entry), llm.ToolInput(tool.name, {}), _context())
    ).data
    assert result["map_available"] is True
    assert result["zones_readable"] is True
    assert result["zones"] == [{"kind": "no_go", "rooms": ["Study"]}]
    assert result["zones_on_other_maps"] == 1

    no_map = _entry()
    _with_telemetry(no_map, zones=(zone,))
    no_map.runtime_data.client.endpoint_health = {"zones": "CannotConnectError"}
    bare = (
        await tool.async_call(_hass(no_map), llm.ToolInput(tool.name, {}), _context())
    ).data
    assert bare["map_available"] is False
    assert bare["zones_readable"] is False
    assert bare["zones"] == []

    _with_telemetry(entry, zones=(zone,) * 65)
    many = (
        await tool.async_call(_hass(entry), llm.ToolInput(tool.name, {}), _context())
    ).data
    assert len(many["zones"]) == 64
    assert bare["zones_on_other_maps"] is None
