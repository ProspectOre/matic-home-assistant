"""Shared fixtures for test_entities.py tests."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, contextmanager
from dataclasses import replace
from pathlib import Path
from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from custom_components.matic_robot import update
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import (
    CleaningSchedule,
    CleaningSession,
    CleaningSessionRecord,
    FloorPlan,
    RobotInfo,
    RobotOperationalState,
    RobotPose,
    RobotTelemetry,
    Room,
    WifiNetwork,
)
from custom_components.matic_robot.client.slam_tiles import (
    decode_slam_structure_tile,
    decode_slam_tile,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_tours import PhotoTours
from custom_components.matic_robot.plan_model import PlanStopDecision
from custom_components.matic_robot.stores import CleaningHistory
from tests import runtime_fakes
from tests.session_fakes import fake_session, set_operational
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry

_TILES = (decode_slam_tile(synthetic_slam_entry()),)
_STRUCTURES = (decode_slam_structure_tile(synthetic_structure_entry()),)
INTEGRATION = Path(__file__).parents[1] / "custom_components" / DOMAIN


def _state(
    *,
    paused: bool = False,
    idle: bool = False,
    floor_plan: FloorPlan | None = None,
    client: object = None,
) -> SimpleNamespace:
    latest_session = CleaningSession(
        "2026-01-01T08:00:01+00:00",
        "2026-01-01T08:10:00+00:00",
        600,
        ("Kitchen",),
        (("Kitchen", 600),),
        True,
        completed_rooms=("Kitchen",),
    )
    return fake_session(
        client=client,
        session_active=not idle,
        history=CleaningHistory(latest_session, latest_session),
        info=RobotInfo(
            serial_number="synthetic-serial",
            name="Test Robot",
            hostname="robot.invalid",
            port=16320,
            ip4_address="192.0.2.1",
            ip6_address="2001:db8::1",
            encrypted=True,
            requires_auth=True,
            network_auth=True,
            hardware_revision="test-hardware",
        ),
        operational=RobotOperationalState(
            battery_percentage=82,
            state_codes=(1, 2),
            error_codes=(),
            charging_idle=False,
            charging=False,
            low_charge=False,
            paused=paused,
            cleaning=not paused and not idle,
            returning=False,
        ),
        floor_plan=floor_plan,
        pose=RobotPose(1, 2, 0, mission_id=7, observed_at=time()),
        telemetry=RobotTelemetry(
            software_version="v-test",
            software_profile="test-profile",
            protocol_version=25,
            supports_easter_event=True,
            update_channel="stable",
            update_state="idle",
            wifi_state="connected",
            timezone="Etc/UTC",
            scheduled_cleanings=3,
            local_cleaning_sessions=7,
            child_lock_enabled=False,
            pet_waste_enabled=True,
            voice_enabled=False,
            matter_pairing_enabled=False,
            deep_mop_enabled=False,
            water_flow_factor=1.0,
            dock_detections=4,
            sink_summon_locations=1,
            coverage_time_seconds=600,
            wifi_ssid="Test LAN",
            wifi_signal_dbm=-45,
            wifi_networks=(
                WifiNetwork("Test LAN", -45, True, True),
                WifiNetwork("Guest", -70, False, False),
            ),
            schedules=(
                CleaningSchedule(
                    "Morning",
                    ("monday",),
                    510,
                    "Etc/UTC",
                    True,
                    True,
                    ("protocol-1",),
                ),
            ),
            latest_session=latest_session,
        ),
    )


def _floor_plan() -> FloorPlan:
    return FloorPlan(
        mission_id=7,
        partition_protocol_id="partition",
        partition_id_wire=b"partition",
        rooms=(
            Room(
                "room-1",
                "Kitchen",
                "protocol-1",
                b"one",
                ((0, 0), (2, 0), (2, 3), (0, 3)),
            ),
            Room(
                "room-2",
                "Study",
                "protocol-2",
                b"two",
                ((2, 0), (4, 0), (4, 3), (2, 3)),
            ),
        ),
    )


@asynccontextmanager
async def _motion_context(_serial: str, **_kwargs: object):
    yield 0


@contextmanager
def _managed_stop_dispatch_context(_serial: str):
    yield


@asynccontextmanager
async def _managed_motion_context(_serial: str, _token: int):
    yield


def _entry(*, paused: bool = False, idle: bool = False, with_floor_plan: bool = True):
    floor_plan = _floor_plan() if with_floor_plan else None
    session = _state(
        paused=paused,
        idle=idle,
        floor_plan=floor_plan,
        client=SimpleNamespace(
            async_send_user_command=AsyncMock(),
            async_start_coverage=AsyncMock(),
            async_get_sink_posture=AsyncMock(return_value=b"synthetic-posture"),
            async_go_to_posture=AsyncMock(),
            async_go_to_room=AsyncMock(),
            async_get_cleaning_session_records=AsyncMock(return_value=()),
            async_redo_clean=AsyncMock(),
            async_set_binary_setting=AsyncMock(),
            async_set_deep_mop=AsyncMock(),
            async_set_water_flow=AsyncMock(),
            activity_journal=runtime_fakes.activity_journal(),
        ),
    )
    history = SimpleNamespace(
        repository=SimpleNamespace(
            async_add_listener=MagicMock(return_value=MagicMock())
        ),
        cadence=SimpleNamespace(
            has_daily_limit=MagicMock(return_value=False),
            has_any_daily_limit=MagicMock(return_value=False),
        ),
        ledger=SimpleNamespace(
            active_run_id=MagicMock(return_value=None),
            native=SimpleNamespace(async_claim_session=AsyncMock()),
        ),
        catalog=SimpleNamespace(
            plans=MagicMock(
                return_value={
                    "whole_home": {
                        "name": "Whole home",
                        "enabled": True,
                    }
                }
            ),
            plan=MagicMock(return_value={"id": "whole_home", "name": "Whole home"}),
            areas=MagicMock(return_value={"litter_box": {"name": "Litter box"}}),
            area=MagicMock(return_value={"id": "litter_box", "name": "Litter box"}),
            async_select_plan=AsyncMock(),
            async_select_area=AsyncMock(),
        ),
        control=SimpleNamespace(
            cancel=MagicMock(return_value=True),
            request_stop=MagicMock(return_value=PlanStopDecision("not_running")),
            async_replace_managed_motion=AsyncMock(return_value=0),
            has_managed_task=MagicMock(return_value=False),
            motion_generation=MagicMock(return_value=0),
            stop_request_generation=MagicMock(return_value=0),
            stop_pending=MagicMock(return_value=False),
            async_mark_stop_pending=AsyncMock(),
            async_clear_stop_pending=AsyncMock(),
            command_admission_epoch=MagicMock(return_value=0),
            require_command_admission=MagicMock(),
            cancellation_event=MagicMock(return_value=asyncio.Event()),
            command_lock=MagicMock(side_effect=lambda _serial: asyncio.Lock()),
            external_command=MagicMock(side_effect=_motion_context),
            external_motion=MagicMock(side_effect=_motion_context),
            managed_stop_dispatch=MagicMock(side_effect=_managed_stop_dispatch_context),
            managed_command=MagicMock(side_effect=_managed_motion_context),
            managed_stop_dispatch_generations=MagicMock(return_value=None),
            stop_dispatch_pending=MagicMock(return_value=False),
        ),
        history=SimpleNamespace(
            run_summary=MagicMock(return_value=None),
            running_run=MagicMock(return_value=None),
            snapshot=MagicMock(
                return_value={
                    "completed_runs": 0,
                    "failed_runs": 0,
                    "last_completed": None,
                    "last_completed_by_room": {},
                    "plan_history": {},
                    "plans": {
                        "whole_home": {
                            "name": "Whole home",
                            "enabled": True,
                            "room_count": 2,
                        }
                    },
                    "selected_plan": "whole_home",
                    "selected_plan_name": "Whole home",
                    "selected_area": "litter_box",
                    "selected_area_name": "Litter box",
                    "active_plan": None,
                    "last_interrupted_plan": None,
                }
            ),
            current_room_timing=MagicMock(return_value=None),
        ),
        recovery=SimpleNamespace(
            async_checkpoint_stop_intent=AsyncMock(),
            recovery_run=MagicMock(return_value=None),
        ),
        planning=SimpleNamespace(
            preview=MagicMock(
                return_value={
                    "valid": True,
                    "plan_name": "Whole home",
                    "rooms": [{"name": "Kitchen", "room_id": "room-1"}],
                }
            )
        ),
    )
    firmware = SimpleNamespace(
        summary=MagicMock(
            return_value={
                "compatibility_status": "baseline",
                "observed_version": "v-test",
                "endpoint_count": 40,
                "failed_endpoints": 0,
            }
        ),
        async_add_listener=MagicMock(return_value=MagicMock()),
    )
    slam_map = runtime_fakes.entity_slam_map()
    return SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=session,
            cleaning_mode=CleaningMode.BOTH,
            coverage_setting=CoverageSetting.STANDARD,
            cleaning_plans=history,
            firmware_tracker=firmware,
            slam_map=slam_map,
            wifi_survey=SimpleNamespace(
                enabled=False, set_enabled=MagicMock(), clear=MagicMock()
            ),
            photos=SimpleNamespace(
                latest=None,
                photo_count=0,
                async_add_listener=MagicMock(return_value=MagicMock()),
                async_refresh_after_snap=AsyncMock(),
                async_expect_photo=MagicMock(return_value=MagicMock()),
            ),
            photo_tours=PhotoTours(),
        ),
        options={},
        entry_id="entry",
        async_on_unload=MagicMock(),
    )


def _assert_current_coverage_call(call, expected_kwargs: dict[str, object]) -> None:
    """Keep exact option assertions and exercise the post-preflight guard."""
    assert set(call.kwargs) == {*expected_kwargs, "require_current", "session_id"}
    assert call.kwargs["session_id"] is not None
    assert {
        name: value
        for name, value in call.kwargs.items()
        if name != "require_current"
        and (name != "session_id" or name in expected_kwargs)
    } == expected_kwargs
    require_current = call.kwargs["require_current"]
    assert callable(require_current)
    require_current()


def _update_entity(hass, version: str | None = "v178.8"):
    entry = _entry()
    session = entry.runtime_data.session
    set_operational(session, software_version=version)
    session.telemetry.set(replace(session.telemetry.value, software_version=version))
    entity = update.MaticFirmwareUpdate(entry)
    entity.hass = hass
    return entity, session


def _set_update_state(session, update_state: str) -> None:
    session.telemetry.set(replace(session.telemetry.value, update_state=update_state))


_SESSION_KEY = bytes.fromhex("1214121209" + "aa" * 8 + "11" + "bb" * 8)


def _session_record(key: bytes, started_at: str, ended_at: str | None):
    return CleaningSessionRecord(
        key,
        CleaningSession(started_at, ended_at, None, ("Kitchen",), (), True),
    )
