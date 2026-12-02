"""Ownership, takeover and settlement of mixed custom-area legs."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.managed_area import (
    _async_wait_for_area_end,
)
from custom_components.matic_robot.managed_executor import async_execute_rooms
from custom_components.matic_robot.managed_run import (
    RoomTakenOverError,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.robot_commands import (
    CleanPlanArea,
    PlanStart,
)
from tests.plans.fakes import credit_rooms, memory_manager
from tests.session_fakes import REPLACEMENT, ROOM, FakeRobot
from tests.wire_builders import _session_identity

AREA_FINGERPRINT = "f" * 64


def _area_preview_entry(area_id: str, name: str, mode: str = "vacuum") -> dict:
    """One custom area as the authoritative plan preview lists it."""
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        "cleaning_mode": mode,
        "coverage_setting": "quick",
        "binding_status": "current",
        "binding_fingerprint": AREA_FINGERPRINT,
    }


class _AreaRobot:
    """A synthetic robot whose native session follows each managed start."""

    def __init__(self, hass) -> None:
        self.hass = hass
        self.identity: bytes | None = b""
        self.records: list[SimpleNamespace] = []
        self.dispatched: list[PlanStart] = []
        self.history_reads = 0
        self.refuse: Exception | None = None
        self.starts = True
        # What happens while each area runs, in order; the default ends it.
        self.during_area: list = []
        self.fake = FakeRobot()
        self.fake.on_start = self.send_command
        self.fake.show("docked")

    async def send_command(self, command: PlanStart) -> None:
        self.dispatched.append(command)
        if self.refuse is not None:
            raise self.refuse
        self.identity = _session_identity(command.session_id)
        if self.starts:
            self.fake.show("cleaning")

    async def read_identity(self) -> bytes | None:
        return self.identity

    async def history(self, **_: object) -> tuple[SimpleNamespace, ...]:
        self.history_reads += 1
        return tuple(self.records)

    def end_session(self, *, record: bool = True) -> None:
        self.identity = b""
        if record:
            self.records.append(
                SimpleNamespace(key=f"synthetic-record-{len(self.records)}".encode())
            )
        self.fake.show("docked")

    async def area_runs(self, *args) -> None:
        action = self.during_area.pop(0) if self.during_area else self.end_session
        action()
        await _async_wait_for_area_end(*args)


def _area_manager(hass, *, smart_stop: bool = False) -> CleaningPlanManager:
    manager = memory_manager(hass)
    manager.repository.robot("serial")["plans"]["test-plan"] = {
        "name": "Areas",
        "rooms": [],
        "entries": [{"kind": "area", "area_id": "rug", "smart_stop": smart_stop}],
    }
    return manager


async def _run_area_plan(
    hass,
    manager: CleaningPlanManager,
    robot: _AreaRobot,
    rooms: list[CleaningRoom],
    entries: list[dict],
    *,
    sender: AsyncMock,
    start_timeout: int = 10,
    completion_timeout: int = 10,
    events: list | None = None,
) -> tuple[list, list[dict]]:
    """Run a plan with areas; room legs verify instantly, areas run for real."""
    events = [] if events is None else events
    for name in ("area_started", "area_finished", "area_failed", "plan_finished"):
        hass.bus.async_listen(
            f"matic_robot_{name}", callback(lambda event: events.append(event))
        )
    checkpoints: list[dict] = []
    save_checkpoint = manager.recovery.async_set_recovery_checkpoint

    async def keep_checkpoint(serial, run_id, checkpoint):
        checkpoints.append(deepcopy(checkpoint))
        await save_checkpoint(serial, run_id, checkpoint)

    manager.recovery.async_set_recovery_checkpoint = keep_checkpoint

    async def verify_rooms(*args, **kwargs) -> bool:
        credit_rooms(args, kwargs, args[5])
        return True

    call = ServiceCall(
        hass,
        "matic_robot",
        "run_selected_plan",
        {
            "plan_id": "test-plan",
            "start_timeout": start_timeout,
            "completion_timeout": completion_timeout,
            "return_to_base": True,
        },
    )
    try:
        with (
            patch(
                "custom_components.matic_robot.managed_leg.async_run_room_leg",
                AsyncMock(side_effect=verify_rooms),
            ),
            patch(
                "custom_components.matic_robot.managed_observation.async_wait_for_settled_leg_handoff",
                AsyncMock(return_value=True),
            ),
            patch(
                "custom_components.matic_robot.managed_area._async_wait_for_area_end",
                side_effect=robot.area_runs,
            ),
            patch(
                "custom_components.matic_robot.managed_dispatch.schedule_dock_confirmation",
                MagicMock(return_value=False),
            ),
        ):
            await async_execute_rooms(
                hass,
                call,
                manager,
                "vacuum.matic",
                "serial",
                rooms,
                robot=robot.fake.port(
                    session_identity=robot.read_identity,
                    active_session=AsyncMock(return_value=False),
                    session_history=robot.history,
                ),
                managed_user_command=sender,
                floor_is_current=lambda: True,
                floor_token="a" * 64,
                entries=entries,
            )
    finally:
        await hass.async_block_till_done()
    return events, checkpoints


def _event_names(events: list) -> list[tuple[str, str | None]]:
    return [
        (event.event_type.removeprefix("matic_robot_"), event.data.get("area_id"))
        for event in events
    ]


@pytest.fixture
def fast_area_polls(monkeypatch):
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.ROOM_STATUS_REFRESH_SECONDS",
        0.001,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.SESSION_HISTORY_RETRY_SECONDS",
        0.001,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.SESSION_HISTORY_ATTEMPTS", 3
    )


STUDY = CleaningRoom("room-study", "Study", "mop", "standard")


MIXED_ENTRIES = [
    _area_preview_entry("rug", "Rug"),
    {"kind": "room", "room_id": ROOM.room_id, "name": ROOM.name},
    {"kind": "room", "room_id": STUDY.room_id, "name": STUDY.name},
    _area_preview_entry("mat", "Mat", "vacuum_and_mop"),
]


async def test_mixed_plan_runs_each_area_as_its_own_owned_mission(
    hass, fast_area_polls
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    sender = AsyncMock()

    events, checkpoints = await _run_area_plan(
        hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
    )

    assert _event_names(events) == [
        ("area_started", "rug"),
        ("area_finished", "rug"),
        ("area_started", "mat"),
        ("area_finished", "mat"),
        ("plan_finished", None),
    ]
    assert events[0].data["area"] == "Rug"
    assert events[0].data["coverage_setting"] == "quick"
    assert events[-1].data["outcome"] == "completed"
    assert events[-1].data["room_count"] == 2
    assert [type(command) for command in robot.dispatched] == [
        CleanPlanArea,
        CleanPlanArea,
    ]
    first = robot.dispatched[0]
    assert first.area_id == "rug"
    assert first.fingerprint == AREA_FINGERPRINT
    assert first.cleaning_mode == "vacuum"
    assert first.coverage == "quick"
    assert first.floor_token == "a" * 64
    assert isinstance(first.motion_token, int)
    assert robot.dispatched[1].cleaning_mode == "vacuum_and_mop"
    for area_id in ("rug", "mat"):
        local = manager.repository.robot("serial")["rotations"]["test-plan"]["areas"][
            area_id
        ]
        global_record = manager.repository.robot("serial")["area_history"][area_id]
        for record in (local, global_record):
            assert record["started_runs"] == record["completed_runs"] == 1
            assert record["completion_basis"] == "owned_session_ended"
    # Each area minted its own session.
    assert first.session_id != robot.dispatched[1].session_id
    # The checkpoint keeps the run order and the areas already finished.
    assert checkpoints[0]["entries"] == [
        {
            "kind": "area",
            "area_id": "rug",
            "name": "Rug",
            "cleaning_mode": "vacuum",
            "coverage_setting": "quick",
            "fingerprint": AREA_FINGERPRINT,
        },
        {"kind": "room", "room_id": ROOM.room_id},
        {"kind": "room", "room_id": STUDY.room_id},
        {
            **checkpoints[0]["entries"][0],
            "area_id": "mat",
            "name": "Mat",
            "cleaning_mode": "vacuum_and_mop",
        },
    ]
    handoffs = [item for item in checkpoints if item["phase"] == "handoff"]
    assert handoffs[0]["leg_index"] == 1
    assert handoffs[0]["finished_area_legs"] == [0]
    # The next leg's history fence includes the area's own record.
    assert len(handoffs[0]["handoff_history"]) == 1
    # No handoff follows the last area, so its finish is saved on its own.
    assert checkpoints[-1]["leg_index"] == 2
    assert checkpoints[-1]["finished_area_legs"] == [0, 2]
    snapshot = manager.history.snapshot("serial")
    assert snapshot["last_run"]["outcome"] == "completed"
    assert snapshot["last_run"]["completed_room_count"] == 2
    assert snapshot["active_plan"] is None
    sender.assert_not_awaited()


async def test_plan_of_areas_alone_completes_without_rooms(hass, fast_area_polls):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    # The first area's record arrives late; the second leg still starts.
    robot.during_area = [lambda: robot.end_session(record=False)]
    sender = AsyncMock()

    events, _checkpoints = await _run_area_plan(
        hass,
        manager,
        robot,
        [],
        [_area_preview_entry("rug", "Rug"), _area_preview_entry("mat", "Mat")],
        sender=sender,
    )

    assert _event_names(events)[-1] == ("plan_finished", None)
    assert events[-1].data["outcome"] == "completed"
    assert events[-1].data["room_count"] == 0
    assert [command.area_id for command in robot.dispatched] == ["rug", "mat"]
    # Dispatch baselines plus the bounded wait for the first area's record.
    assert robot.history_reads >= 3
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "completed"
    sender.assert_not_awaited()


async def test_replaced_area_session_is_unverified_without_stop(hass, fast_area_polls):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    robot.during_area = [lambda: setattr(robot, "identity", REPLACEMENT)]
    sender = AsyncMock()
    failed = []
    hass.bus.async_listen(
        "matic_robot_area_failed", callback(lambda event: failed.append(event.data))
    )

    with pytest.raises(ServiceValidationError) as error:
        await _run_area_plan(
            hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
        )

    # It reads like a room takeover, naming the area, and stops nothing.
    assert error.value.translation_key == "room_taken_over"
    assert error.value.translation_placeholders == {"room": "Rug"}
    assert isinstance(error.value.__cause__, RoomTakenOverError)
    await hass.async_block_till_done()
    assert [event["reason_code"] for event in failed] == ["native_task_taken_over"]
    sender.assert_not_awaited()
    assert len(robot.dispatched) == 1
    last_run = manager.history.snapshot("serial")["last_run"]
    assert last_run["outcome"] == "unverified"
    assert last_run["reason_code"] == "native_task_taken_over"
    assert manager.history.snapshot("serial")["active_plan"] is None
    assert REPLACEMENT.decode() not in str(manager.history.snapshot("serial"))
    history = manager.repository.robot("serial")["area_history"]["rug"]
    assert history["started_runs"] == 1
    assert history["last_result"] == "interrupted"
    assert "last_completed" not in history


async def test_area_takeover_during_shutdown_leaves_the_run_suspended(
    hass, fast_area_polls
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    robot.during_area = [lambda: setattr(robot, "identity", REPLACEMENT)]

    with (
        patch(
            "custom_components.matic_robot.managed_dispatch.shutdown_suspends_run",
            return_value=True,
        ),
        pytest.raises(RoomTakenOverError),
    ):
        await _run_area_plan(
            hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=AsyncMock()
        )

    # Shutdown is not a robot outcome: the area stays active for recovery.
    assert manager.history.snapshot("serial")["active_plan"]["area_id"] == "rug"


@pytest.mark.parametrize(
    ("failure", "translation_key", "reason_code"),
    [
        ("start_timeout", "plan_start_timeout", "start_timeout"),
        ("completion_timeout", "plan_timeout", "completion_timeout"),
        ("robot_error", "robot_error", "robot_error"),
        ("command_failed", "robot_command_failed", "robot_error"),
    ],
)
async def test_failed_area_stops_its_own_mission_and_fails_the_run(
    hass, fast_area_polls, failure, translation_key, reason_code
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    options = {}
    if failure == "start_timeout":
        robot.starts = False
        options["start_timeout"] = 0
    elif failure == "completion_timeout":
        options["completion_timeout"] = 0
    elif failure == "robot_error":
        robot.during_area = [lambda: robot.fake.show("error")]
    else:
        robot.refuse = MaticError("synthetic transport failure")
    sender = AsyncMock()
    events: list = []

    with pytest.raises(ServiceValidationError) as raised:
        await _run_area_plan(
            hass,
            manager,
            robot,
            [ROOM, STUDY],
            MIXED_ENTRIES,
            sender=sender,
            events=events,
            **options,
        )

    assert raised.value.translation_key == translation_key
    sender.assert_awaited_once()
    assert sender.await_args.args[1] is UserCommand.STOP
    expected = [("area_failed", "rug"), ("plan_finished", None)]
    if failure != "command_failed":
        expected.insert(0, ("area_started", "rug"))
    assert _event_names(events) == expected
    assert events[-2].data["reason_code"] == reason_code
    assert events[-2].data["area"] == "Rug"
    snapshot = manager.history.snapshot("serial")
    assert snapshot["active_plan"] is None
    assert snapshot["last_run"]["outcome"] == "failed"
    assert snapshot["last_run"]["reason_code"] == reason_code
    assert len(robot.dispatched) == 1
    history = manager.repository.robot("serial")["area_history"]
    if failure in {"start_timeout", "command_failed"}:
        assert history == {}
    else:
        assert history["rug"]["started_runs"] == 1
        assert "last_completed" not in history["rug"]


@pytest.mark.parametrize(
    "translation_key",
    [
        "area_map_changed",
        "plan_area_missing",
        "room_plan_unavailable",
    ],
)
async def test_area_refused_before_start_sends_no_stop(
    hass, fast_area_polls, translation_key
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    robot.refuse = ServiceValidationError(
        translation_domain="matic_robot", translation_key=translation_key
    )
    sender = AsyncMock()
    failed = []
    hass.bus.async_listen(
        "matic_robot_area_failed", callback(lambda event: failed.append(event))
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _run_area_plan(
            hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
        )

    assert raised.value.translation_key == translation_key
    sender.assert_not_awaited()
    assert [event.data["reason_code"] for event in failed] == ["managed_failure"]
    assert manager.history.snapshot("serial")["active_plan"] is None


async def test_unrecognised_area_refusal_still_stops_its_task(hass, fast_area_polls):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    robot.refuse = ServiceValidationError(
        translation_domain="matic_robot", translation_key="robot_command_failed"
    )
    sender = AsyncMock()

    with pytest.raises(ServiceValidationError) as raised:
        await _run_area_plan(
            hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
        )

    # A refusal not known to precede the start may follow it: stop the task.
    assert raised.value.translation_key == "robot_command_failed"
    sender.assert_awaited_once()
    assert sender.await_args.args[1] is UserCommand.STOP


async def test_unexpected_area_failure_stops_and_propagates(hass, fast_area_polls):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    robot.refuse = HomeAssistantError("synthetic service failure")
    sender = AsyncMock()
    failed = []
    hass.bus.async_listen(
        "matic_robot_area_failed", callback(lambda event: failed.append(event))
    )

    with pytest.raises(HomeAssistantError, match="synthetic service failure"):
        await _run_area_plan(hass, manager, robot, [], MIXED_ENTRIES[:1], sender=sender)

    sender.assert_awaited_once()
    assert [event.data["reason_code"] for event in failed] == ["managed_failure"]
    last_run = manager.history.snapshot("serial")["last_run"]
    assert (last_run["outcome"], last_run["reason_code"]) == (
        "failed",
        "managed_failure",
    )


async def test_immediate_stop_during_an_area_cancels_without_area_stop(
    hass, fast_area_polls
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    decisions = []
    robot.during_area = [
        lambda: decisions.append(manager.control.request_stop("serial"))
    ]
    sender = AsyncMock()

    events, _ = await _run_area_plan(
        hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
    )

    assert [decision.behavior for decision in decisions] == ["immediate"]
    assert _event_names(events) == [("area_started", "rug"), ("plan_finished", None)]
    assert events[-1].data["outcome"] == "cancelled"
    assert events[-1].data["reason_code"] == "managed_stop"
    history = manager.repository.robot("serial")["area_history"]["rug"]
    assert history["started_runs"] == 1
    assert history["last_result"] == "ended_unverified"
    assert "last_completed" not in history
    # The Stop request owns its own STOP; the area leg sends none.
    sender.assert_not_awaited()
    assert len(robot.dispatched) == 1
    assert manager.history.snapshot("serial")["active_plan"] is None


@pytest.mark.parametrize("phase", ["accepted", "finished"])
async def test_stop_before_area_history_commit_cancels_without_completion(
    hass, fast_area_polls, monkeypatch, phase
):
    manager = _area_manager(hass)
    robot = _AreaRobot(hass)
    sender = AsyncMock()
    method = f"async_mark_{phase}"
    commit = getattr(manager.ledger.areas, method)
    decisions = []

    async def stop_before_commit(*args, **kwargs):
        decisions.append(manager.control.request_stop("serial"))
        return await commit(*args, **kwargs)

    monkeypatch.setattr(manager.ledger.areas, method, stop_before_commit)
    events, _ = await _run_area_plan(
        hass, manager, robot, [ROOM, STUDY], MIXED_ENTRIES, sender=sender
    )

    assert [decision.behavior for decision in decisions] == ["immediate"]
    assert _event_names(events) == [("area_started", "rug"), ("plan_finished", None)]
    assert events[-1].data["outcome"] == "cancelled"
    assert events[-1].data["reason_code"] == "managed_stop"
    history = manager.repository.robot("serial")["area_history"].get("rug", {})
    assert "last_completed" not in history
    assert history.get("started_runs", 0) == (1 if phase == "finished" else 0)
    sender.assert_not_awaited()
    assert len(robot.dispatched) == 1
    assert manager.history.snapshot("serial")["active_plan"] is None


@pytest.mark.parametrize("last_leg", [False, True])
async def test_after_room_stop_during_an_area_finishes_the_area(
    hass, fast_area_polls, last_leg
):
    manager = _area_manager(hass, smart_stop=True)
    robot = _AreaRobot(hass)
    decisions = []

    def stop_after_area() -> None:
        decisions.append(manager.control.request_stop("serial"))
        robot.end_session()

    robot.during_area = [stop_after_area]
    sender = AsyncMock()
    rooms = [] if last_leg else [ROOM, STUDY]
    entries = [_area_preview_entry("rug", "Rug")] if last_leg else MIXED_ENTRIES

    events, _ = await _run_area_plan(
        hass, manager, robot, rooms, entries, sender=sender
    )

    assert [decision.behavior for decision in decisions] == ["after_room"]
    assert _event_names(events) == [
        ("area_started", "rug"),
        ("area_finished", "rug"),
        ("plan_finished", None),
    ]
    # Finishing the last entry is a complete run; otherwise the run stops.
    assert events[-1].data["outcome"] == ("completed" if last_leg else "cancelled")
    if not last_leg:
        assert events[-1].data["reason_code"] == "managed_stop"
    assert len(robot.dispatched) == 1
    sender.assert_not_awaited()
