"""Read-only Home Assistant LLM and MCP operations surface."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

from homeassistant.core import Context, Event
from homeassistant.helpers import llm

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.llm import (
    LLM_API_ID,
    MaticFirmwareResearchAPI,
    MaticRobotControlAPI,
    MaticRobotStatusAPI,
    async_register_matic_llm_api,
)
from custom_components.matic_robot.llm_common import NON_ADMIN_PROMPT
from tests.llm_support import (
    _INTERNAL_TERMS,
    _context,
    _control_hass,
    _entry,
    _hass,
    _run,
)

__all__ = [
    "_context",
    "_control_hass",
    "_entry",
    "_hass",
    "_run",
]


async def test_api_registration_event_capture_and_admin_gate() -> None:
    hass = _hass(_entry())
    api = MaticRobotStatusAPI(hass)
    api.async_start()
    assert hass.bus.async_listen.call_count == 25

    event_callback = hass.bus.async_listen.call_args_list[0].args[1]
    event_callback(
        Event(
            "matic_robot_room_failed",
            {
                "entry_id": "x" * 300,
                "native_stop_reconciled": True,
                "reason_code": "robot_error",
                "cause": "unknown",
                "error": 7,
                "coverage_setting": 1.5,
                "device_id": None,
                "ignored": ["private"],
            },
            time_fired_timestamp=0,
        )
    )
    event = api.recent_events[-1]
    assert event["event_type"] == "matic_robot_room_failed"
    assert len(event["data"]["entry_id"]) == 256
    assert event["data"]["native_stop_reconciled"] is True
    assert event["data"]["reason_code"] == "robot_error"
    assert event["data"]["cause"] == "unknown"
    assert event["data"]["error"] == 7
    assert event["data"]["coverage_setting"] == 1.5
    assert event["data"]["device_id"] is None
    assert "ignored" not in event["data"]
    assert "software_version" not in event["data"]

    event_callback(
        Event(
            "matic_robot_room_held",
            {
                "room_id": "7",
                "reason_code": "occupied",
                "sensor": "binary_sensor.nursery",
            },
            time_fired_timestamp=0,
        )
    )
    assert api.recent_events[-1]["data"] == {
        "room_id": "7",
        "reason_code": "occupied",
        "sensor": "binary_sensor.nursery",
    }

    event_callback(
        Event(
            "matic_robot_firmware_changed",
            {
                "firmware_version": "172.13",
                "previous_version": "172.12",
                "protocol_version": "3",
                "previous_protocol": "2",
            },
            time_fired_timestamp=1,
        )
    )
    firmware_event = api.recent_events[-1]
    assert firmware_event["data"] == {
        "firmware_version": "172.13",
        "previous_version": "172.12",
        "protocol_version": "3",
        "previous_protocol": "2",
    }

    event_callback(
        Event(
            "matic_robot_firmware_analyzed",
            {
                "firmware_version": "172.13",
                "protocol_version": "3",
                "compatibility_status": "compatible",
                "analysis_version": 2,
                "wire_shape_count": 7,
                "availability_changed_endpoints": 1,
                "content_changed_endpoints": 2,
                "new_wire_shape_count": 3,
                "structural_endpoints": ["synthetic endpoint"],
                "wire_shape_changed_endpoints": ["synthetic endpoint"],
                "new_wire_shapes": {"synthetic endpoint": ["opaque shape"]},
                "opaque_secret": "must not be retained",
            },
            time_fired_timestamp=2,
        )
    )
    analysis_event = api.recent_events[-1]
    assert analysis_event["data"] == {
        "firmware_version": "172.13",
        "protocol_version": "3",
        "compatibility_status": "compatible",
        "analysis_version": 2,
        "wire_shape_count": 7,
        "availability_changed_endpoints": 1,
        "content_changed_endpoints": 2,
        "new_wire_shape_count": 3,
    }

    event_callback(
        Event(
            "matic_robot_cues",
            {"event_type": "intent_classified", "intent": "clean_all"},
            time_fired_timestamp=3,
        )
    )
    cues_event = api.recent_events[-1]
    assert cues_event["data"] == {
        "event_type": "intent_classified",
        "intent": "clean_all",
    }

    event_callback(
        Event(
            "matic_robot_cleaning_finished",
            {
                "started_at": "2026-08-25T20:00:00+00:00",
                "ended_at": "2026-08-25T20:10:00+00:00",
                "duration_seconds": 600,
                "completed": True,
                "rooms": ["Private room", "Other private room"],
                "completed_rooms": ["Private room"],
                "room_durations": {"Private room": 540},
            },
            time_fired_timestamp=4,
        )
    )
    cleaning_event = api.recent_events[-1]
    assert cleaning_event["data"] == {
        "started_at": "2026-08-25T20:00:00+00:00",
        "ended_at": "2026-08-25T20:10:00+00:00",
        "duration_seconds": 600,
        "completed": True,
        "room_count": 2,
        "completed_room_count": 1,
        "room_duration_count": 1,
    }

    event_callback(
        Event(
            "matic_robot_plan_finished",
            {
                "run_id": "run-1",
                "room_outcomes": [
                    {"room_id": "room-1", "room": "Kitchen", "outcome": "partial"},
                    {"room_id": "room-2", "room": "Study", "outcome": "unattempted"},
                    {"room": "ignored", "outcome": 7},
                ],
            },
            time_fired_timestamp=5,
        )
    )
    assert api.recent_events[-1]["data"]["room_outcomes"] == [
        {"room_id": "room-1", "room": "Kitchen", "outcome": "partial"},
        {"room_id": "room-2", "room": "Study", "outcome": "unattempted"},
        {"room": "ignored"},
    ]

    no_user_context = _context()
    no_user_context.context = Context()
    hass.auth.async_get_user.side_effect = {
        "member": SimpleNamespace(is_admin=False)
    }.get
    for context in (
        _context(None),
        no_user_context,
        _context("deleted-user"),
        _context("member"),
    ):
        for refused_api in (
            api,
            MaticRobotControlAPI(api),
            MaticFirmwareResearchAPI(hass),
        ):
            refused = await refused_api.async_get_api_instance(context)
            assert refused.tools == []
            assert refused.api_prompt == NON_ADMIN_PROMPT
    assert NON_ADMIN_PROMPT == (
        "These tools are only for Home Assistant administrators. Ask an administrator."
    )

    hass.auth.async_get_user.side_effect = None
    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=True)
    instance = await MaticRobotControlAPI(api).async_get_api_instance(_context())
    assert instance.api.id == LLM_API_ID == "matic_robot_operations"
    assert instance.api.name == "Matic: Robot status and control (administrators only)"
    assert instance.api_prompt.startswith(
        "Answer in plain words (robot, room, plan, cleaning run) and do not "
        "repeat internal terms."
    )
    assert [tool.name for tool in instance.tools] == [
        "MaticGetOperations",
        "MaticGetPlan",
        "MaticGetPlanReadiness",
        "MaticGetNativeHistory",
        "MaticGetRecentEvents",
        "MaticGetActivity",
        "MaticGetRunHistory",
        "MaticGetSchedules",
        "MaticGetZones",
        "MaticGetFirmware",
        "MaticRunPlan",
        "MaticCleanRooms",
        "MaticStopCleaning",
        "MaticResetSchedule",
        "MaticGoToRoom",
        "MaticSendToSink",
        "MaticTakePhoto",
        "MaticInvestigate",
    ]
    research = await MaticFirmwareResearchAPI(hass).async_get_api_instance(_context())
    assert research.api.id == "matic_robot_firmware_research"
    assert research.api.name == "Matic: Firmware research (administrators only)"
    assert research.api_prompt.startswith("Answer in plain words")
    assert [tool.name for tool in research.tools] == [
        "MaticGetFirmware",
        "MaticClaimFirmwareInvestigation",
        "MaticCompleteFirmwareInvestigation",
    ]
    for tool in (*instance.tools, *research.tools):
        assert tool.integration == DOMAIN
        assert tool.title
        assert isinstance(tool.parameters, type(llm.Tool.parameters))
        assert not _INTERNAL_TERMS.search(tool.description)
        assert tool.annotations.open_world is False
        assert tool.annotations.read_only is tool.name.startswith("MaticGet")
    assert not _INTERNAL_TERMS.search(instance.api_prompt)
    assert not _INTERNAL_TERMS.search(research.api_prompt)

    with patch("custom_components.matic_robot.llm.llm.async_register_api") as register:
        registered = async_register_matic_llm_api(hass)
    assert [call.args[1].id for call in register.call_args_list] == [
        "matic_robot_operations",
        "matic_robot_status",
        "matic_robot_firmware_research",
    ]
    assert register.call_args_list[0].args == (hass, registered)
    assert hass.bus.async_listen.call_count == 50
