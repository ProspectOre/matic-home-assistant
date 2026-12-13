"""Tests for the cleaning history endpoint and the trail recorder hooks."""

from __future__ import annotations

import json
from dataclasses import replace
from http import HTTPStatus
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from aiohttp.test_utils import make_mocked_request
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.managed_executor import async_finish_plan_run
from custom_components.matic_robot.plan_model import MANUAL_ROOM_SEQUENCE_PLAN_ID
from custom_components.matic_robot.run_history import native_run_id, repeat_target
from custom_components.matic_robot.run_trails import LIVE_TRAIL_ID, RunTrails
from custom_components.matic_robot.slam_run_history_view import MaticRunHistoryView
from custom_components.matic_robot.slam_view_data import observe_trail
from tests.plans.fakes import memory_manager
from tests.test_slam_scene import (
    _browser_session_key,
    _entry,
    _hass,
    _request,
    _runtime,
)


def _query(hass, query: str):
    request = make_mocked_request("GET", f"/{query}", app={KEY_HASS: hass})
    request["hass_user"] = SimpleNamespace(is_admin=True)
    return request


def _session(started_at: str, ended_at: str | None) -> CleaningSession:
    return CleaningSession(
        started_at=started_at,
        ended_at=ended_at,
        duration_seconds=None,
        rooms=("Den",),
        room_durations=(),
        completed=True,
    )


async def test_history_view_requires_a_loaded_robot() -> None:
    view = MaticRunHistoryView()
    missing = await view.get(_request(_hass(None)), "entry")
    assert missing.status == HTTPStatus.NOT_FOUND


async def test_history_view_lists_runs_with_trails_on_this_map(
    hass: HomeAssistant,
) -> None:
    runtime = _runtime()
    key = _browser_session_key(runtime)
    trails = RunTrails(hass, "entry")
    for point in ((0, 0), (1, 0), (2, 0)):
        trails.observe(
            run_id=None, native_active=True, map_key=key, point=point, heading=0.5
        )
    trails.observe(run_id=None, native_active=False, map_key=key, point=None)
    for point in ((0, 1), (1, 1)):
        trails.observe(
            run_id="run-2", native_active=True, map_key=key, point=point, heading=0.5
        )
    runtime.run_trails = trails
    robot_run = CleaningSessionRecord(
        b"robot", _session("2020-01-01T00:00:00+00:00", None)
    )
    runtime.client.async_get_cleaning_session_records = AsyncMock(
        return_value=(robot_run,)
    )
    stored = trails._data()["trails"][0]
    runtime.cleaning_plans.history.run_history = MagicMock(
        return_value=[
            {"id": "run-2", "source": "home_assistant"},
            {
                "id": "robot-1",
                "source": "robot",
                "started_at": stored["started_at"],
                "ended_at": None,
            },
            {
                "id": "robot-2",
                "source": "robot",
                "started_at": "2020-01-01T00:00:00+00:00",
                "ended_at": "2020-01-01T00:10:00+00:00",
            },
            {"id": "robot-3", "source": "robot", "started_at": None, "ended_at": None},
        ]
    )
    hass_stub = _hass(_entry(runtime))

    response = await MaticRunHistoryView().get(_request(hass_stub), "entry")
    payload = json.loads(response.body)
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert payload["entry_id"] == "entry"
    assert payload["map_session_key"] == key
    assert payload["robot_history"] is True
    assert payload["repeat_target"] is None
    assert [run["trail"] for run in payload["runs"]] == [
        LIVE_TRAIL_ID,
        stored["id"],
        None,
        None,
    ]
    runtime.cleaning_plans.history.run_history.assert_called_once_with(
        "synthetic-serial", (robot_run,)
    )

    trail = await MaticRunHistoryView().get(
        _query(hass_stub, f"?trail={stored['id']}"), "entry"
    )
    assert json.loads(trail.body) == {
        "trail": stored["id"],
        "map_session_key": key,
        "segments": [[[0, 0], [1, 0], [2, 0]]],
        "headings": [[0.5, 0.5, 0.5]],
    }
    live = await MaticRunHistoryView().get(_query(hass_stub, "?trail=live"), "entry")
    assert json.loads(live.body)["segments"] == [[[0, 1], [1, 1]]]
    assert json.loads(live.body)["headings"] == [[0.5, 0.5]]
    missing = await MaticRunHistoryView().get(_query(hass_stub, "?trail=gone"), "entry")
    assert missing.status == HTTPStatus.NOT_FOUND


async def test_history_view_omits_an_empty_heading_sidecar(hass: HomeAssistant) -> None:
    runtime = _runtime()
    key = _browser_session_key(runtime)
    trails = RunTrails(hass, "entry")
    trails.observe(run_id="run-1", native_active=True, map_key=key, point=(0, 0))
    trails.observe(run_id="run-1", native_active=True, map_key=key, point=(0.1, 0))
    runtime.run_trails = trails

    response = await MaticRunHistoryView().get(
        _query(_hass(_entry(runtime)), "?trail=live"), "entry"
    )

    payload = json.loads(response.body)
    assert payload["segments"] == [[[0, 0], [0.1, 0]]]
    assert "headings" not in payload


async def test_archived_trails_are_readable_when_a_different_frame_is_live(
    hass: HomeAssistant,
) -> None:
    runtime = _runtime()
    key = _browser_session_key(runtime)
    earlier_key = "a" * 64
    trails = RunTrails(hass, "entry")
    for frame, point in ((earlier_key, (1, 1)), (key, (5, 5))):
        trails.observe(run_id="run-1", native_active=True, map_key=frame, point=point)
    trails.observe(run_id=None, native_active=False, map_key=key, point=None)
    await trails.async_shutdown()

    runtime.run_trails = RunTrails(hass, "entry")
    await runtime.run_trails.async_load()
    runtime.client.async_get_cleaning_session_records = AsyncMock(return_value=())
    runtime.cleaning_plans.history.run_history = MagicMock(
        return_value=[{"id": "run-1", "source": "home_assistant"}]
    )
    stub = _hass(_entry(runtime))
    view = MaticRunHistoryView()
    response = await view.get(_request(stub), "entry")
    run = json.loads(response.body)["runs"][0]
    prior, current = run["trails"]
    assert [prior["map_session_key"], current["map_session_key"]] == [earlier_key, key]
    assert current["id"] == run["trail"]

    request = _query(stub, f"?trail={prior['id']}")
    archived = await view.get(request, "entry")
    assert archived.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert json.loads(archived.body)["map_session_key"] == earlier_key
    assert json.loads(archived.body)["segments"] == [[[1, 1]]]
    request["hass_user"] = SimpleNamespace(is_admin=False)
    with pytest.raises(Unauthorized):
        await view.get(request, "entry")


@pytest.mark.parametrize("second_id", ["a", "b"])
def test_repeat_distinguishes_modes_from_same_named_rooms(second_id) -> None:
    session = replace(
        _session("2026-10-28T10:00:00Z", "2026-10-28T10:12:00Z"),
        rooms=("Kitchen",),
        mode_results=(
            CleaningModeResult("Kitchen", "vacuum", "completed", 10, "a"),
            CleaningModeResult("Kitchen", "mop", "completed", 10, second_id),
        ),
    )
    target = repeat_target(CleaningSessionRecord(b"key", session))
    assert (target is None) == (second_id != "a")


@pytest.mark.parametrize("status", [None, "completed"])
def test_repeat_requires_unambiguous_legacy_rooms(status) -> None:
    session = replace(
        _session("2026-10-28T10:00:00Z", "2026-10-28T10:12:00Z"),
        rooms=("Kitchen",),
        mode_results=(CleaningModeResult("Kitchen", "vacuum", status, None),),
    )
    target = repeat_target(CleaningSessionRecord(b"key", session))
    assert (target is None) == (status is None)


async def test_repeat_names_a_single_mission_inside_a_managed_run(
    hass: HomeAssistant,
) -> None:
    runtime = _runtime()
    runtime.run_trails = RunTrails(hass, "entry")
    native = CleaningSessionRecord(
        b"den", _session("2026-10-28T10:00:00Z", "2026-10-28T10:12:00Z")
    )
    runtime.client.async_get_cleaning_session_records = AsyncMock(
        return_value=(
            native,
            CleaningSessionRecord(b"open", _session("2026-10-29T10:00:00Z", None)),
        )
    )
    runtime.cleaning_plans.history.run_history = MagicMock(
        return_value=[
            {
                "id": "managed",
                "source": "home_assistant",
                "rooms": [{"name": "Kitchen"}, {"name": "Hall"}, {"name": "Den"}],
                "thumbnail": native_run_id(b"another-mission"),
            }
        ]
    )
    response = await MaticRunHistoryView().get(
        _request(_hass(_entry(runtime))), "entry"
    )
    payload = json.loads(response.body)
    assert payload["coverage_maps"] == [
        {"id": native_run_id(b"den"), "started_at": "2026-10-28T10:00:00+00:00"}
    ]
    assert len(payload["runs"][0]["rooms"]) == 3
    reviewed = repeat_target(native)
    assert reviewed
    assert payload["repeat_target"] == {
        "id": reviewed["id"],
        "ended_at": "2026-10-28T10:12:00+00:00",
        "rooms": ["Den"],
    }


async def test_history_view_still_lists_runs_when_robot_history_fails(
    hass: HomeAssistant,
) -> None:
    runtime = _runtime()
    runtime.run_trails = RunTrails(hass, "entry")
    runtime.cleaning_plans.history.run_history = MagicMock(return_value=[])
    for failure in (CannotConnectError("offline"), TimeoutError()):
        runtime.client.async_get_cleaning_session_records = AsyncMock(
            side_effect=failure
        )
        response = await MaticRunHistoryView().get(
            _request(_hass(_entry(runtime))), "entry"
        )
        payload = json.loads(response.body)
        assert payload["robot_history"] is False
        assert payload["repeat_target"] is None
        assert payload["runs"] == []
        runtime.cleaning_plans.history.run_history.assert_called_with(
            "synthetic-serial", ()
        )


async def test_open_native_run_lists_earlier_frames_before_it_finishes(
    hass: HomeAssistant,
) -> None:
    runtime = _runtime()
    current_key = _browser_session_key(runtime)
    prior_key = "a" * 64
    trails = RunTrails(hass, "entry")
    for frame in (prior_key, current_key):
        trails.observe(run_id=None, native_active=True, map_key=frame, point=(1, 1))
    runtime.run_trails = trails
    runtime.session.state.value = SimpleNamespace(session_active=True)
    runtime.client.async_get_cleaning_session_records = AsyncMock(return_value=())
    runtime.cleaning_plans.history.run_history = MagicMock(
        return_value=[
            {
                "id": "robot-running",
                "source": "robot",
                "started_at": "2020-01-01T00:00:00+00:00",
                "ended_at": None,
            },
            {
                "id": "robot-earlier",
                "source": "robot",
                "started_at": "2019-01-01T00:00:00+00:00",
                "ended_at": None,
            },
        ]
    )
    response = await MaticRunHistoryView().get(
        _request(_hass(_entry(runtime))), "entry"
    )
    active, older = json.loads(response.body)["runs"]
    assert active["trail"] == LIVE_TRAIL_ID
    assert [item["map_session_key"] for item in active["trails"]] == [
        prior_key,
        current_key,
    ]
    assert older["trails"] == []


def test_each_pose_on_the_current_map_feeds_the_trail_recorder() -> None:
    runtime = _runtime()
    runtime.run_trails = MagicMock()
    runtime.cleaning_plans.ledger.active_run_id = MagicMock(return_value="run-1")
    observe_trail(runtime)
    runtime.run_trails.observe.assert_called_once_with(
        run_id="run-1",
        native_active=False,
        map_key=_browser_session_key(runtime),
        point=(0.1, 0.2),
        observed_at=runtime.session.pose_on(runtime.session.floor.value).observed_at,
        heading=runtime.session.pose_on(runtime.session.floor.value).heading,
    )

    runtime.slam_map.mission_identity = None
    observe_trail(runtime)
    assert runtime.run_trails.observe.call_args.kwargs == {
        "run_id": "run-1",
        "native_active": False,
        "map_key": None,
        "point": None,
        "observed_at": None,
        "heading": None,
    }

    without_pose = _runtime(pose=False)
    without_pose.run_trails = MagicMock()
    without_pose.cleaning_plans.ledger.active_run_id = MagicMock(return_value=None)
    observe_trail(without_pose)
    assert without_pose.run_trails.observe.call_args.kwargs["point"] is None
    assert without_pose.run_trails.observe.call_args.kwargs["observed_at"] is None


async def test_manager_history_freezes_runs_and_follows_a_late_dock(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    await manager.ledger.async_begin_run(
        "serial",
        f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_x",
        "run-1",
        1,
        trigger="user",
        service="clean_room_sequence",
        provenance="user",
    )
    (running,) = manager.history.run_history("serial")
    assert (running["id"], running["outcome"]) == ("run-1", "running")
    assert running["plan_name"] is None

    await manager.ledger.async_finish_run(
        "serial", "run-1", "cancelled", "managed_stop", 0, terminal_activity="idle"
    )
    (stopped,) = manager.history.run_history("serial")
    assert (stopped["outcome"], stopped["ending"]) == ("not_finished", "stopped")
    assert await manager.ledger.async_mark_run_docked("serial", "run-1")
    (docked,) = manager.history.run_history("serial")
    assert docked["ending"] == "stopped"
    assert (
        manager.repository.robot("serial")["run_history"][0]["outcome"]
        == "stopped_docked"
    )


@pytest.mark.parametrize(
    ("kind", "target_id", "target_name", "last_result", "expected_ending"),
    [
        ("room", "kitchen", "Kitchen", "completed", "smart_stop"),
        ("room", "kitchen", "Kitchen", "ended_unverified", "stopped"),
        ("area", "entryway", "Entryway", "completed", "smart_stop"),
        ("area", "entryway", "Entryway", "ended_unverified", "stopped"),
    ],
)
async def test_smart_stop_target_flows_from_admission_through_history_and_dock(
    hass: HomeAssistant,
    kind: str,
    target_id: str,
    target_name: str,
    last_result: str,
    expected_ending: str,
) -> None:
    manager = memory_manager(hass)
    serial_number = "serial"
    plan_id = MANUAL_ROOM_SEQUENCE_PLAN_ID
    run_id = "run-smart-stop"
    await manager.ledger.async_begin_run(
        serial_number,
        plan_id,
        run_id,
        1,
        trigger="user",
        service="run_selected_plan",
        provenance="user",
    )
    robot = manager.repository.robot(serial_number)
    robot["last_run"]["recovery_checkpoint"] = {"stop_intent": None}
    rotation = robot["rotations"].setdefault(plan_id, {"rooms": {}, "areas": {}})
    target_record = {"name": target_name, "run_id": run_id, "last_result": last_result}
    if kind == "room":
        rotation["rooms"][target_id] = target_record
    else:
        rotation["areas"][target_id] = target_record
        robot["area_history"][target_id] = dict(target_record)
    target = {"kind": kind, "id": target_id, "name": target_name}
    await manager.recovery.async_checkpoint_stop_intent(
        serial_number, "after_room", run_id=run_id, target=target
    )

    run = manager.repository.run_record(serial_number, run_id)
    assert run is not None
    started = run.started()
    finished_events = []
    docked_events = []
    hass.bus.async_listen(f"{DOMAIN}_plan_finished", finished_events.append)
    hass.bus.async_listen(f"{DOMAIN}_plan_docked", docked_events.append)
    await async_finish_plan_run(
        hass,
        manager,
        serial_number,
        "vacuum.matic",
        started,
        "cancelled",
        "managed_stop",
        "managed_cancellation",
        0,
    )
    await hass.async_block_till_done()

    (finished,) = finished_events
    assert finished.data["smart_stop_target"] == target
    assert finished.data["stop_intent"] == "after_room"
    assert finished.data["cause"] == "managed_cancellation"
    assert "ending" not in finished.data
    (pending,) = manager.history.run_history(serial_number)
    assert pending["ending"] == "stopped"
    assert pending["smart_stop_target"] == target
    assert (
        manager.repository.last_run(serial_number).published()["smart_stop_target"]
        == target
    )

    assert await manager.ledger.async_mark_run_docked(serial_number, run_id)
    await hass.async_block_till_done()
    (docked,) = manager.history.run_history(serial_number)
    assert docked["ending"] == expected_ending
    assert docked["smart_stop_target"] == target
    (docked_event,) = docked_events
    if expected_ending == "smart_stop":
        assert docked_event.data["ending"] == "smart_stop"
        assert docked_event.data["cause"] == "smart_stop"
    else:
        assert "ending" not in docked_event.data


async def test_native_result_closes_the_finished_path_with_unknown_activity(
    hass, freezer
):
    freezer.move_to("2025-04-01T00:01:00Z")
    runtime = _runtime()
    key = _browser_session_key(runtime)
    runtime.run_trails = trails = RunTrails(hass, "native-completion")
    runtime.cleaning_plans.ledger.active_run_id = MagicMock(return_value=None)
    start, end = "2025-04-01T00:00:59+00:00", "2025-04-01T00:01:45+00:00"
    for index in range(3):
        trails.observe(
            run_id=None,
            native_active=True,
            map_key=key,
            point=(index, 0),
            observed_at=1743465660 + index,
        )
    points = trails.live(key)
    assert points
    runtime.session.state.value.session_active = None
    runtime.session.history = SimpleNamespace(
        value=SimpleNamespace(native_session=None)
    )
    observe_trail(runtime)
    assert trails.live(key) == points
    runtime.session.history.value.native_session = _session(start, end)
    observe_trail(runtime)
    observe_trail(runtime)
    assert trails.live(key) is None
    (ref,) = trails.references(key, window=(start, end))
    assert ref["id"] != LIVE_TRAIL_ID and trails.segments(ref["id"], key) == points
    assert not trails.references(key, window=("2025-04-01T00:02:00+00:00", None))
    await trails.async_shutdown()


@pytest.mark.parametrize(
    ("run", "start", "end", "seen"),
    [
        ("managed", "2025-04-01T00:00:59+00:00", "2025-04-01T00:01:45+00:00", None),
        (None, None, "2025-04-01T00:01:45+00:00", None),
        (None, "2025-04-01T00:00:59+00:00", None, None),
        (None, "2025-04-02T00:00:00+00:00", "2025-04-02T00:01:00+00:00", None),
        (None, "2025-04-01T00:00:59+00:00", "2025-04-01T00:01:45+00:00", 1743465760),
    ],
)
async def test_unrelated_history_preserves_the_live_path(
    hass, freezer, run, start, end, seen
):
    freezer.move_to("2025-04-01T00:01:00Z")
    trails = RunTrails(hass, "unrelated-native-result")
    trails.observe(
        run_id=run, native_active=True, map_key="frame", point=(0, 0), observed_at=seen
    )
    trails.finish_native(start, end)
    assert trails.live("frame")
    await trails.async_shutdown()
