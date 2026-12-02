"""Matic LLM history and event tools."""

from __future__ import annotations

import probatio
import pytest
from homeassistant.core import Event
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import llm

from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.client.observations import (
    MAX_OBSERVATIONS,
    ActivityJournal,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.llm import (
    MAX_RECENT_EVENTS,
    MaticGetRecentEventsTool,
    MaticRobotStatusAPI,
)
from custom_components.matic_robot.llm_common import _ERRORS
from custom_components.matic_robot.llm_history import (
    MAX_NATIVE_HISTORY_ROOM_EVIDENCE,
    MAX_NATIVE_HISTORY_ROOM_EVIDENCE_BYTES,
    MaticGetActivityTool,
    MaticGetNativeHistoryTool,
)
from tests.llm_support import (
    _context,
    _entry,
    _hass,
    _strings,
)


async def test_native_history_is_bounded_sanitized_and_failure_safe() -> None:
    entry = _entry()
    records = (
        CleaningSessionRecord(
            b"new-secret-key",
            CleaningSession(
                "2026-08-25T20:00:00+00:00",
                "2026-08-25T20:10:00+00:00",
                600,
                ("Study",),
                (("Study", 540),),
                True,
                ("Study",),
            ),
        ),
        CleaningSessionRecord(
            b"old-secret-key",
            CleaningSession(
                "2026-08-24T20:00:00+00:00",
                None,
                None,
                ("Kitchen",),
                (),
                False,
                (),
            ),
        ),
    )
    entry.runtime_data.client.async_get_cleaning_session_records.return_value = records
    hass = _hass(entry)
    tool = MaticGetNativeHistoryTool()
    result = (
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"limit": "1"}), _context()
        )
    ).data
    assert len(result["sessions"]) == 1
    assert result["sessions"][0]["room_evidence"] == [
        {
            "room": "Study",
            "visited": True,
            "completed": True,
            "duration_seconds": 540,
        }
    ]
    assert "key" not in result["sessions"][0]

    bounded_names = tuple(
        f"Synthetic room {index:03d} " + ("x" * 490) for index in range(80)
    )
    bounded_records = tuple(
        CleaningSessionRecord(
            f"opaque-secret-{record_index}".encode(),
            CleaningSession(
                f"2026-08-{25 - record_index:02d}T20:00:00+00:00",
                f"2026-08-{25 - record_index:02d}T20:10:00+00:00",
                600,
                bounded_names,
                tuple((room, 540) for room in bounded_names),
                True,
                bounded_names,
            ),
        )
        for record_index in range(2)
    )
    entry.runtime_data.client.async_get_cleaning_session_records.return_value = (
        bounded_records
    )
    bounded = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {"limit": 2}), _context())
    ).data
    evidence = [
        item for session in bounded["sessions"] for item in session["room_evidence"]
    ]
    assert len(evidence) <= MAX_NATIVE_HISTORY_ROOM_EVIDENCE
    assert (
        sum(len(item["room"].encode("utf-8")) for item in evidence)
        <= MAX_NATIVE_HISTORY_ROOM_EVIDENCE_BYTES
    )
    assert any(session["room_evidence_truncated"] for session in bounded["sessions"])
    assert bounded["room_evidence_limits"] == {
        "max_items_across_response": MAX_NATIVE_HISTORY_ROOM_EVIDENCE,
        "max_utf8_bytes_across_response": MAX_NATIVE_HISTORY_ROOM_EVIDENCE_BYTES,
    }
    assert "opaque-secret" not in str(bounded)

    entry.runtime_data.client.async_get_cleaning_session_records.side_effect = (
        CannotConnectError("synthetic outage")
    )
    with pytest.raises(HomeAssistantError, match="cleaning history is unavailable"):
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    with pytest.raises(probatio.Invalid):
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"limit": MAX_RECENT_EVENTS}), _context()
        )


async def test_recent_events_returns_newest_first_and_honors_limit() -> None:
    api = MaticRobotStatusAPI(_hass(_entry()))
    for index in range(MAX_RECENT_EVENTS + 1):
        api._async_capture_event(
            Event(
                "matic_robot_room_started",
                {"entry_id": "entry-one", "room": f"Room {index}"},
                time_fired_timestamp=index,
            )
        )
    tool = MaticGetRecentEventsTool(api)
    result = (
        await tool.async_call(
            api.hass, llm.ToolInput(tool.name, {"limit": 2}), _context()
        )
    ).data
    assert len(api.recent_events) == MAX_RECENT_EVENTS
    assert [item["data"]["room"] for item in result["events"]] == [
        f"Room {MAX_RECENT_EVENTS}",
        f"Room {MAX_RECENT_EVENTS - 1}",
    ]
    assert "current Home Assistant process" in result["retention"]


async def test_recent_events_keep_operational_evidence_out_of_activity_churn() -> None:
    api = MaticRobotStatusAPI(_hass(_entry()))
    api._async_capture_event(
        Event(
            "matic_robot_room_started",
            {"entry_id": "entry-one", "room": "Hallway"},
            time_fired_timestamp=0,
        )
    )
    for index in range(MAX_RECENT_EVENTS + 10):
        api._async_capture_event(
            Event(
                "matic_robot_activity_observed",
                {"entry_id": "entry-one", "sequence": index, "kind": "state"},
                time_fired_timestamp=index + 1,
            )
        )

    operational = (
        await MaticGetRecentEventsTool(api).async_call(
            api.hass, llm.ToolInput("MaticGetRecentEvents", {"limit": 1}), _context()
        )
    ).data
    combined = (
        await MaticGetRecentEventsTool(api).async_call(
            api.hass,
            llm.ToolInput(
                "MaticGetRecentEvents", {"limit": 1, "include_activity": True}
            ),
            _context(),
        )
    ).data
    assert len(api.operational_events) == 1
    assert operational["activity_included"] is False
    assert operational["events"][0]["event_type"] == "matic_robot_room_started"
    assert combined["activity_included"] is True
    assert combined["events"][0]["event_type"] == "matic_robot_activity_observed"


async def test_native_history_scopes_completion_to_the_requested_mode() -> None:
    entry = _entry()
    entry.runtime_data.client.async_get_cleaning_session_records.return_value = (
        CleaningSessionRecord(
            b"synthetic-key",
            CleaningSession(
                "2026-08-25T20:00:00+00:00",
                "2026-08-25T20:10:00+00:00",
                600,
                ("Study", "Gallery"),
                (("Study", 120), ("Gallery", 200)),
                None,
                vacuum_completed_rooms=("Study", "Gallery"),
                mode_results=(
                    CleaningModeResult("Study", "vacuum", "completed", 120),
                    CleaningModeResult("Gallery", "vacuum", "completed", 200),
                    CleaningModeResult("Gallery", "mop", "partial", 40),
                ),
            ),
        ),
    )
    hass = _hass(entry)
    tool = MaticGetNativeHistoryTool()
    for mode, expected, durations in (
        (None, [None, None], [120, 200]),
        ("vacuum", [True, True], [120, 200]),
        ("mop", [False, False], [None, 40]),
        ("vacuum_and_mop", [False, False], [120, 240]),
    ):
        result = (
            await tool.async_call(
                hass,
                llm.ToolInput(
                    tool.name, {} if mode is None else {"cleaning_mode": mode}
                ),
                _context(),
            )
        ).data
        session = result["sessions"][0]
        assert session["completion_scope"] == (mode or "unspecified")
        assert [room["completed"] for room in session["room_evidence"]] == expected
        assert [
            room["duration_seconds"] for room in session["room_evidence"]
        ] == durations
        assert "Do not infer the requested mode" in result["completion_authority"]
        assert "not why cleaning ended" in result["completion_authority"]
    with pytest.raises(probatio.Invalid):
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"cleaning_mode": "unknown"}), _context()
        )


def test_native_history_room_evidence_keeps_last_mode_result_and_limits() -> None:
    from custom_components.matic_robot.llm_history import (
        _bounded_native_room_evidence,
    )

    session = CleaningSession(
        None,
        None,
        None,
        ("Kitchen", "Hall"),
        (),
        None,
        mode_results=(
            CleaningModeResult("Kitchen", "vacuum", "partial", 5),
            CleaningModeResult("Hall", "mop", "completed", 20),
            CleaningModeResult("Kitchen", "vacuum", "completed", 10),
        ),
    )
    evidence, remaining_items, remaining_bytes, total = _bounded_native_room_evidence(
        session, 1, 100
    )
    assert total == 2
    assert remaining_items == 0
    assert remaining_bytes == 100 - len(b"Kitchen")
    assert evidence == [
        {
            "room": "Kitchen",
            "visited": True,
            "completed": None,
            "duration_seconds": None,
            "modes": {"vacuum": {"status": "completed", "duration_seconds": 10}},
        }
    ]


async def test_activity_journal_pagination_filtering_and_restart_guards() -> None:
    entry = _entry()
    journal = entry.runtime_data.client.activity_journal = ActivityJournal()
    journal.record("command_requested", command="STOP", channel="user_command")
    journal.record("command_sending", command_id=2, channel="user_command")
    journal.record(
        "command_result", command_id=2, command="STOP", outcome="acknowledged"
    )
    journal.record("state_stream_started", source="push")
    journal.record(
        "state", source="push", activity="ready", state_codes=[109], error_codes=[]
    )
    journal.record("state_stream_ended", source="push")
    journal.record("command_requested", command="DOCK", channel="user_command")
    journal.record("command_result", command_id=8, command="DOCK", outcome="failed")
    hass = _hass(entry)
    tool = MaticGetActivityTool()

    async def read(**args):
        return (
            await tool.async_call(hass, llm.ToolInput(tool.name, args), _context())
        ).data

    result = await read(limit=2)
    assert [item["sequence"] for item in result["observations"]] == [9, 8]
    assert result["has_more"] is True
    assert result["next_before_sequence"] == 8
    assert result["first_available_sequence"] == 1
    assert result["last_available_sequence"] == 9
    assert result["older_observations_evicted"] is False
    assert result["retained_observations"] == 9
    older = await read(
        before_sequence=8, observation_session=result["observation_session"]
    )
    assert [item["sequence"] for item in older["observations"]] == [4, 3, 2]
    assert older["has_more"] is False
    assert older["next_before_sequence"] is None
    assert [
        item["sequence"] for item in (await read(kind="states"))["observations"]
    ] == [6]
    assert [
        item["sequence"] for item in (await read(kind="stream"))["observations"]
    ] == [7, 5]
    assert len((await read(kind="all"))["observations"]) == 9
    assert not (
        await read(before_sequence=1, observation_session=result["observation_session"])
    )["observations"]
    with pytest.raises(HomeAssistantError, match="also pass the observation ID"):
        await read(before_sequence=8)
    entry.runtime_data.client.activity_journal = ActivityJournal()
    with pytest.raises(HomeAssistantError, match="restarted"):
        await read(before_sequence=8, observation_session=result["observation_session"])
    for invalid in (
        {"limit": 129},
        {"kind": "payload"},
        {"observation_session": "bad"},
        {"before_sequence": 0},
    ):
        with pytest.raises(probatio.Invalid):
            await read(**invalid)
    entry.runtime_data.client.async_get_cleaning_session_records.assert_not_called()


def test_activity_journal_run_id_is_bounded_and_clearable() -> None:
    journal = ActivityJournal()
    journal.set_run_id("a" * 32)
    journal.record("command_requested", command="DOCK")
    assert journal.snapshot[-1]["run_id"] == "a" * 32
    journal.set_run_id(None)
    journal.record("state", activity="ready")
    assert "run_id" not in journal.snapshot[-1]


async def test_activity_journal_eviction_and_output_privacy() -> None:
    entry = _entry()
    journal = entry.runtime_data.client.activity_journal = ActivityJournal()
    for _ in range(MAX_OBSERVATIONS):
        journal.record("state", activity="ready", state_codes=[109], error_codes=[])
    journal.record(
        "command_result",
        command="DOCK",
        outcome="failed",
        error_type="x" * 400,
        channel={"private": "must-not-appear"},
        payload="must-not-appear",
        state_codes=[True],
        error_codes="must-not-appear",
    )
    hass = _hass(entry)
    result = (
        await MaticGetActivityTool().async_call(
            hass,
            llm.ToolInput("MaticGetActivity", {"kind": "all", "limit": 2}),
            _context(),
        )
    ).data
    assert result["older_observations_evicted"] is True
    assert result["first_available_sequence"] == 3
    assert result["retained_observations"] == MAX_OBSERVATIONS
    assert result["buffer_limit"] == MAX_OBSERVATIONS
    assert "must-not-appear" not in str(result)
    assert len(result["observations"][0]["error_type"]) == 256
    assert "state_codes" not in result["observations"][0]
    assert result["observations"][1]["state_codes"] == [109]
    result["observations"][1]["state_codes"].append(1)
    assert journal.snapshot[-2]["state_codes"] == [109]


def test_llm_errors_match_strings() -> None:
    strings = _strings("exceptions")
    for key, message in _ERRORS.items():
        assert strings[f"component.{DOMAIN}.exceptions.{key}.message"] == message
