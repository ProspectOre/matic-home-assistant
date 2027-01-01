"""A plan photographs its rooms before its clean and again once the robot docks."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from datetime import timedelta
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send

from custom_components.matic_robot import before_after_photos
from custom_components.matic_robot.client import CannotConnectError
from custom_components.matic_robot.const import DOMAIN, EVENT_PLAN_FINISHED
from custom_components.matic_robot.managed_run import SIGNAL_RUN_ENDED
from custom_components.matic_robot.photo_check_result import (
    PhotoCheck,
    PhotoCheckFailed,
)
from custom_components.matic_robot.photo_library import PhotoLibrary
from custom_components.matic_robot.photo_records import PhotoRecord
from custom_components.matic_robot.photo_tours import tour_wait_seconds
from custom_components.matic_robot.robot_controls import RobotControls
from custom_components.matic_robot.viewpoints import (
    async_save_viewpoint,
    current_floor_plan,
)

from .hermes_sim import DOCK_PAYLOAD, Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun, poll
from .test_camera_flows import _configure_tour, _webp

pytestmark = pytest.mark.usefixtures("fast_tour_polls")


@pytest.fixture(autouse=True)
def quick_checks(robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch) -> None:
    """Look for the docked robot often, and let the robot answer trips."""
    monkeypatch.setattr(before_after_photos, "CHECK_SECONDS", 0.01)
    monkeypatch.setattr(before_after_photos, "RETRY_SECONDS", 0.01)
    robot.set_collection("zones", [])
    robot.set_collection("instamatic_snaps", [])
    robot.set_native_schedules([])


async def _allow_trips(plan: PlanRun, blocked_rooms: list[str] | None = None) -> None:
    await _configure_tour(plan.hass, plan.entry, blocked_rooms=blocked_rooms)
    await poll(plan.hass, plan.entry, plan.robot)


async def _save_plan(plan: PlanRun, *rooms: str, **settings: Any) -> None:
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="photographed",
        name="Photographed",
        run_behavior="ordered",
        rooms=[{"room": room, "cleaning_mode": "vacuum"} for room in rooms],
        before_after_photos=True,
        **settings,
    )


async def _save_viewpoint(plan: PlanRun, name: str, *, x: float) -> None:
    floor_plan = current_floor_plan(plan.entry)
    await async_save_viewpoint(plan.entry, floor_plan, name, x=x, y=0.5, heading=0)


def _room_id(plan: PlanRun, name: str) -> str:
    return next(
        room.id for room in current_floor_plan(plan.entry).rooms if room.name == name
    )


def _queue_photos(robot: SimulatedRobot, count: int) -> None:
    for shade in range(count):
        robot.queue_photo(_webp((shade * 20, 60, 90)), photo_id=uuid4())


async def _until(plan: PlanRun, condition: Callable[[], object]) -> None:
    async with asyncio.timeout(15):
        while not condition():
            await plan.poll()


def _photos(plan: PlanRun, moment: str) -> list[PhotoRecord]:
    """Return the photos taken for a clean, oldest first."""
    return sorted(
        (
            photo
            for photo in plan.entry.runtime_data.photos.records
            if photo.clean is not None and photo.clean.moment == moment
        ),
        key=lambda photo: photo.captured_at,
    )


async def _finish(plan: PlanRun, rooms: int = 1) -> dict[str, Any]:
    """Finish every room and let the run end while the robot drives home."""
    for _ in range(rooms):
        await plan.poll()
        plan.robot.finish_room()
    plan.robot.finish_session()
    return await plan.outcome()


async def _settled(plan: PlanRun) -> None:
    """Wait until nothing is left to follow the last clean."""
    plan.robot.arrive_at_dock()
    waiting = plan.entry.runtime_data.before_after_photos._waiting
    if waiting is not None:
        async with asyncio.timeout(15):
            while not waiting.done():
                await plan.poll()


@asynccontextmanager
async def _parked_for_a_photo(
    plan: PlanRun, **data: Any
) -> AsyncIterator[asyncio.Task[Any]]:
    """Start the plan and hold it where its first photo is being taken."""
    snapped = asyncio.Event()
    take_photo = RobotControls.async_take_photo

    async def take_and_tell(
        controls: RobotControls, album: str, *, verified_area: str | None = None
    ) -> None:
        await take_photo(controls, album, verified_area=verified_area)
        snapped.set()

    with patch.object(RobotControls, "async_take_photo", take_and_tell):
        start = plan.hass.async_create_task(
            plan.hass.services.async_call(
                DOMAIN,
                "run_selected_plan",
                {ATTR_ENTITY_ID: VACUUM, "plan": "photographed", **data},
                blocking=True,
            )
        )
        async with asyncio.timeout(10):
            await snapped.wait()
        yield start


async def _refused(start: asyncio.Task[Any]) -> str | None:
    with pytest.raises(HomeAssistantError) as raised:
        async with asyncio.timeout(10):
            await start
    return raised.value.translation_key


async def test_each_room_is_photographed_from_one_spot_before_and_after(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_viewpoint(plan, "Stove", x=1)
    await _save_plan(plan, "Kitchen", "Study")
    _queue_photos(robot, 4)
    checks: list[dict[str, Any]] = []
    plan.hass.bus.async_listen(
        f"{DOMAIN}_photo_check_finished",
        callback(lambda event: checks.append(dict(event.data))),
    )

    await plan.start_service("run_selected_plan", plan="photographed")

    kitchen, study = _room_id(plan, "Kitchen"), _room_id(plan, "Study")
    before = _photos(plan, "before")
    assert [photo.clean.room_id for photo in before] == [kitchen, study]
    assert [photo.check.stop for photo in before] == ["Stove", "Study"]
    assert {photo.clean.run_id for photo in before} == {plan.run_id}
    # The clean starts from the last photo, without a drive home in between.
    assert DOCK_PAYLOAD not in robot.received()
    assert _photos(plan, "after") == []

    finished = await _finish(plan, 2)
    assert (finished["outcome"], finished["run_id"]) == ("completed", plan.run_id)
    await _settled(plan)

    after = _photos(plan, "after")
    assert [photo.clean.room_id for photo in after] == [kitchen, study]
    assert {photo.clean.run_id for photo in after} == {plan.run_id}
    for first, second in zip(before, after, strict=True):
        assert (second.place.x, second.place.y) == pytest.approx(
            (first.place.x, first.place.y)
        )
        assert second.place.heading == pytest.approx(first.place.heading)
    assert robot.phase is Phase.RETURNING
    assert [check["error"] for check in checks] == [None, None]
    # A photo trip someone asks for now need not wait for these to be long past.
    assert tour_wait_seconds(plan.entry) == 0

    # The library keeps what each photo was taken for.
    stored = PhotoLibrary(plan.hass, plan.entry.entry_id, None, None)
    await stored.async_load()
    assert {photo.clean for photo in stored.records} == {
        photo.clean for photo in (*before, *after)
    }
    await stored.async_shutdown()


async def test_the_clean_starts_when_photo_trips_are_not_allowed(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _save_plan(plan, "Study")
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)
    assert plan.entry.runtime_data.before_after_photos._waiting is None
    assert plan.entry.runtime_data.photos.records == ()


async def test_no_photo_rooms_are_left_out(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    kitchen, study = _room_id(plan, "Kitchen"), _room_id(plan, "Study")
    await _allow_trips(plan, blocked_rooms=[kitchen])
    await _save_plan(plan, "Kitchen", "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    assert [photo.clean.room_id for photo in _photos(plan, "before")] == [study]


async def test_no_trip_is_made_when_every_room_is_a_no_photo_room(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan, blocked_rooms=[_room_id(plan, "Study")])
    await _save_plan(plan, "Study")
    await plan.start_service("run_selected_plan", plan="photographed")
    assert plan.entry.runtime_data.photos.records == ()


async def test_a_missing_photo_does_not_hold_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    # The robot saves no photo, so the trip ends without one.
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)
    assert plan.entry.runtime_data.before_after_photos._waiting is None


async def test_stop_during_the_photos_cancels_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    async with _parked_for_a_photo(plan) as start:
        # Another start waits its turn like it does during a clean.
        for service, data in (
            ("run_selected_plan", {"plan": "photographed"}),
            ("clean_room_sequence", {"rooms": [{"room": "Kitchen"}]}),
        ):
            with pytest.raises(HomeAssistantError) as raised:
                await plan.hass.services.async_call(
                    DOMAIN, service, {ATTR_ENTITY_ID: VACUUM, **data}, blocking=True
                )
            assert raised.value.translation_key == "plan_already_running"
        stopped = await plan.hass.services.async_call(
            DOMAIN,
            "stop_intelligent_cleaning",
            {ATTR_ENTITY_ID: VACUUM},
            blocking=True,
            return_response=True,
        )
        assert await _refused(start) == "photos_before_clean_ended"
    assert stopped == {"stop_result": "sent"}
    assert robot.phase is Phase.RETURNING
    assert robot.session is None
    assert plan.coverage_commands() == []


async def test_docking_after_a_photo_wins_even_if_the_last_room_still_matches(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    async with _parked_for_a_photo(plan) as start:
        robot.state_codes = (107, 109, 212)
        robot._set_phase(Phase.CHARGING)
        assert await _refused(start) == "photos_before_clean_ended"
    assert plan.coverage_commands() == []


async def test_a_reload_during_the_photos_cancels_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    async with _parked_for_a_photo(plan) as start:
        assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
        assert await _refused(start) == "photos_before_clean_ended"
    assert plan.coverage_commands() == []


async def test_a_clean_from_the_matic_app_keeps_the_robot(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    # The robot takes on a clean instead of driving to the room.
    with patch.object(
        RobotControls,
        "async_go_to_room",
        lambda *_args: asyncio.sleep(0, robot.start_cleaning("Kitchen")),
    ):
        start = plan.hass.async_create_task(
            plan.hass.services.async_call(
                DOMAIN,
                "run_selected_plan",
                {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
                blocking=True,
            )
        )
        assert await _refused(start) == "photos_before_clean_ended"
    assert robot.phase is Phase.CLEANING
    assert plan.coverage_commands() == []


@pytest.mark.parametrize(
    "sent",
    ["home", "home and docked", "to another room", "parked before the first poll"],
)
async def test_a_robot_sent_elsewhere_during_the_photos_is_left_alone(
    plan: PlanRun, robot: SimulatedRobot, sent: str
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")

    def end() -> None:
        if sent == "home and docked":
            robot.arrive_at_dock()
        elif sent in {"to another room", "parked before the first poll"}:
            robot.current_area = "Kitchen"
            robot._set_phase(Phase.PARKED)

    async def set_out(*_args: object) -> None:
        # Someone sends the robot elsewhere while it drives to the room.
        robot._set_phase(Phase.RETURNING)
        if sent == "parked before the first poll":
            end()
        else:
            plan.hass.loop.call_later(0.1, end)

    with patch.object(RobotControls, "async_go_to_room", set_out):
        start = plan.hass.async_create_task(
            plan.hass.services.async_call(
                DOMAIN,
                "run_selected_plan",
                {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
                blocking=True,
            )
        )
        assert await _refused(start) == "photos_before_clean_ended"
    assert plan.coverage_commands() == []


@pytest.mark.parametrize(
    ("start", "end", "failure"),
    [
        (Phase.PARKED, None, "schedule"),
        (Phase.PARKED, None, "battery"),
        (Phase.PARKED, Phase.PARKED, "schedule"),
        (Phase.PARKED, Phase.STOPPED, "schedule"),
        (Phase.PARKED, Phase.PARKED, None),
        (Phase.STOPPED, Phase.PARKED, None),
        (Phase.DOCKED, Phase.PARKED, None),
        (Phase.DOCKED, Phase.STOPPED, None),
        (Phase.STOPPED, Phase.STOPPED, None),
    ],
)
async def test_a_skipped_photo_check_respects_the_original_parking_place(
    plan: PlanRun,
    robot: SimulatedRobot,
    start: Phase,
    end: Phase | None,
    failure: str | None,
) -> None:
    robot.current_area = "Kitchen"
    robot._set_phase(start)
    await _allow_trips(plan)
    await _save_plan(plan, "Study")

    async def preflight(*_args: object) -> None:
        if failure == "battery":
            robot.set_battery(0.18)
            return
        if end is not None:
            robot.current_area = "Study"
            robot._set_phase(end)
        if failure == "schedule":
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="photo_tour_schedule_unavailable",
            )

    with (
        patch(
            "custom_components.matic_robot.photo_tours.async_check_schedule", preflight
        ),
        patch.object(RobotControls, "async_go_to_room", AsyncMock()) as drive,
    ):
        if end is not None:
            with pytest.raises(HomeAssistantError) as caught:
                await plan.hass.services.async_call(
                    DOMAIN,
                    "run_selected_plan",
                    {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
                    blocking=True,
                )
            assert caught.value.translation_key == "photos_before_clean_ended"
            assert plan.coverage_commands() == []
        else:
            await plan.start_service("run_selected_plan", plan="photographed")
            await _finish(plan)
        drive.assert_not_awaited()


@pytest.mark.parametrize("area", [None, "unknown", "unavailable"])
async def test_an_idle_robot_without_a_room_can_start_its_first_photo_trip(
    plan: PlanRun, robot: SimulatedRobot, area: str | None
) -> None:
    robot.current_area = area
    robot._set_phase(Phase.STOPPED)
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 1)
    await plan.start_service("run_selected_plan", plan="photographed")
    assert len(_photos(plan, "before")) == 1
    assert plan.coverage_commands()


@pytest.mark.parametrize("area", [None, "unknown", "unavailable"])
async def test_a_parked_robot_without_a_known_room_is_left_alone(
    plan: PlanRun, robot: SimulatedRobot, area: str | None
) -> None:
    # A completed Go to room command can park it elsewhere between polls.
    robot.current_area = area
    robot._set_phase(Phase.PARKED)
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    with (
        patch.object(RobotControls, "async_go_to_room", AsyncMock()) as drive,
        pytest.raises(HomeAssistantError) as refused,
    ):
        await plan.hass.services.async_call(
            DOMAIN,
            "run_selected_plan",
            {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
            blocking=True,
        )
    assert refused.value.translation_key == "photos_before_clean_ended"
    drive.assert_not_awaited()
    assert plan.coverage_commands() == []
    assert robot.phase is Phase.PARKED


async def test_an_unreachable_first_photo_stop_does_not_cancel_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")

    async def miss(*_args: object) -> None:
        robot.current_area = None
        robot._set_phase(Phase.STOPPED)

    with patch.object(RobotControls, "async_go_to_room", miss):
        await plan.start_service("run_selected_plan", plan="photographed")
    assert not _photos(plan, "before")
    await _finish(plan)


@pytest.mark.parametrize(
    "end", [Phase.STOPPED, Phase.DOCKED, Phase.PARKED, Phase.RETURNING, Phase.CLEANING]
)
async def test_a_missed_second_photo_stop_yields_only_to_another_task(
    plan: PlanRun, robot: SimulatedRobot, end: Phase
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Kitchen", "Study")
    _queue_photos(robot, 1)
    drive = RobotControls.async_go_to_room
    stops: list[str] = []

    async def miss_second(controls: RobotControls, room: str) -> None:
        stops.append(room)
        if len(stops) == 1:
            await drive(controls, room)
        else:
            robot.current_area = "Hall" if end is Phase.PARKED else None
            robot._set_phase(end)

    with patch.object(RobotControls, "async_go_to_room", miss_second):
        if end is Phase.STOPPED:
            await plan.start_service("run_selected_plan", plan="photographed")
            assert plan.coverage_commands()
        else:
            with pytest.raises(HomeAssistantError) as caught:
                await plan.hass.services.async_call(
                    DOMAIN,
                    "run_selected_plan",
                    {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
                    blocking=True,
                )
            assert caught.value.translation_key == "photos_before_clean_ended"
            assert plan.coverage_commands() == []
    assert len(stops) == 2
    assert len(_photos(plan, "before")) == 1
    if end is Phase.STOPPED:
        await _finish(plan, 2)


async def test_a_robot_that_never_left_its_dock_still_cleans(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    with patch.object(RobotControls, "async_go_to_room", AsyncMock()):
        await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)


async def test_the_run_reports_a_robot_that_stops_answering(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    client = plan.entry.runtime_data.client
    read, lost = client.async_get_state, False

    async def answer() -> Any:
        if lost:
            raise CannotConnectError("gone")
        return await read()

    async def lose(*_args: object, **_kwargs: object) -> None:
        nonlocal lost
        lost = True

    with (
        patch.object(client, "async_get_state", answer),
        patch.object(RobotControls, "async_take_photo", lose),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            side_effect=HomeAssistantError("the run said so"),
        ),
        pytest.raises(HomeAssistantError, match="the run said so"),
    ):
        await plan.hass.services.async_call(
            DOMAIN,
            "run_selected_plan",
            {ATTR_ENTITY_ID: VACUUM, "plan": "photographed"},
            blocking=True,
        )


async def test_a_stopped_clean_is_not_photographed_again(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    await plan.call("vacuum", "return_to_base")
    finished = await plan.outcome()
    assert finished["outcome"] == "cancelled"
    assert plan.entry.runtime_data.before_after_photos._waiting is None
    assert len(_photos(plan, "before")) == 1


async def test_photos_after_a_clean_survive_a_restart(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)

    # Home Assistant restarts while the robot is still on its way home.
    assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
    robot.arrive_at_dock()
    await _until(plan, lambda: _photos(plan, "after"))
    await _settled(plan)

    # Another restart finds them taken.
    assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
    assert plan.entry.runtime_data.before_after_photos._waiting is None


async def test_after_photos_follow_the_robot_when_its_entity_is_renamed(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    assert len(_photos(plan, "before")) == 1
    er.async_get(plan.hass).async_update_entity(VACUUM, new_entity_id="vacuum.renamed")
    await plan.poll()
    assert plan.hass.states.get("vacuum.renamed") is not None
    assert (await _finish(plan))["outcome"] == "completed"
    await _settled(plan)
    assert len(_photos(plan, "after")) == 1


async def test_only_the_robots_own_run_can_trigger_after_photos(
    plan: PlanRun, robot: SimulatedRobot, caplog: pytest.LogCaptureFixture
) -> None:
    photos = plan.entry.runtime_data.before_after_photos
    caplog.clear()
    with patch.object(photos, "_follow") as follow:
        # Even a well-formed public event is not an instruction to move.
        plan.hass.bus.async_fire(EVENT_PLAN_FINISHED, {ATTR_ENTITY_ID: VACUUM})
        plan.hass.bus.async_fire(
            EVENT_PLAN_FINISHED, {ATTR_ENTITY_ID: VACUUM, "run_id": "clean"}
        )
        async_dispatcher_send(plan.hass, SIGNAL_RUN_ENDED, "another-robot", "clean")
        await plan.hass.async_block_till_done()
        assert not [record for record in caplog.records if record.exc_info]
        follow.assert_not_called()
        async_dispatcher_send(plan.hass, SIGNAL_RUN_ENDED, robot.serial_number, "clean")
        await plan.hass.async_block_till_done()
        follow.assert_called_once_with("clean")


async def test_a_newer_clean_ends_the_wait(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 3)
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)
    photos = plan.entry.runtime_data.before_after_photos
    first = photos._waiting
    assert first is not None and not first.done()

    # The same run is only followed once, however often its end is announced.
    async_dispatcher_send(plan.hass, SIGNAL_RUN_ENDED, robot.serial_number, plan.run_id)
    await plan.poll()
    assert first.cancelled() and photos._waiting is not first

    # Someone starts another clean on the dock before the photos begin.
    monkeypatch.setattr(photos, "_rested", lambda: False)
    robot.arrive_at_dock()
    await plan.wait_for_docked()
    await plan.start("Kitchen")
    await _until(plan, photos._waiting.done)
    assert _photos(plan, "after") == []


async def test_a_robot_that_stays_away_is_not_waited_for_longer_than_an_hour(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)
    monkeypatch.setattr(before_after_photos, "AFTER_WINDOW", timedelta(0))
    await _settled(plan)
    assert _photos(plan, "after") == []


async def test_a_spot_that_is_no_longer_usable_falls_back_to_the_room(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_viewpoint(plan, "Desk", x=3)
    photos = plan.entry.runtime_data.before_after_photos
    study = _room_id(plan, "Study")
    assert [stop.viewpoint is None for stop in photos._before_stops([study])] == [False]
    # Without the robot's zones no exact spot is known to be clear.
    robot.unsupported.add("zones")
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    (stop,) = photos._before_stops([study, study])
    assert (stop.room, stop.viewpoint) == (study, None)

    robot.unsupported.discard("zones")
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    await _save_plan(plan, "Study")
    _queue_photos(robot, 1)
    await plan.start_service("run_selected_plan", plan="photographed")
    (photo,) = _photos(plan, "before")
    assert photos._same_view(study, photo).pose is not None
    plan.entry.runtime_data.session.floor.set(None)
    assert photos._same_view(study, photo).pose is None
    assert photos._photo_rooms() == {}


async def test_a_trip_after_a_clean_that_fails_leaves_the_clean_finished(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 1)
    await plan.start_service("run_selected_plan", plan="photographed")
    # The second snap brings back no photo.
    finished = await _finish(plan)
    await _settled(plan)
    assert finished["outcome"] == "completed"
    assert _photos(plan, "after") == []


async def test_a_room_nobody_saw_start_is_photographed_again(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Kitchen", "Study")
    _queue_photos(robot, 4)
    await plan.start_service("run_selected_plan", plan="photographed")
    robot.finish_room()
    robot.finish_room()
    robot.finish_session()
    finished = await plan.outcome()
    assert finished["completed_room_count"] == 2
    await _settled(plan)
    assert len(_photos(plan, "after")) == 2


async def test_a_room_skipped_during_the_clean_is_not_photographed_again(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Kitchen", "Study")
    _queue_photos(robot, 4)
    await plan.start_service("run_selected_plan", plan="photographed")
    await plan.call(DOMAIN, "skip_room", room="Study")
    finished = await _finish(plan)
    assert finished["reason_code"] == "all_rooms_settled"
    await _settled(plan)
    kitchen = _room_id(plan, "Kitchen")
    assert [photo.clean.room_id for photo in _photos(plan, "after")] == [kitchen]


async def test_a_blocked_room_is_not_photographed_again(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    hass.config_entries.async_update_entry(
        plan.entry,
        options={
            **plan.entry.options,
            "photo_no_photo_rooms": [_room_id(plan, "Study")],
        },
    )
    await _finish(plan)
    await _settled(plan)
    assert _photos(plan, "after") == []


@pytest.mark.parametrize(
    ("then", "phase"),
    [
        ("refused", Phase.RETURNING),
        ("refused after the start", Phase.PARKED),
        ("sent elsewhere", Phase.CLEANING),
        ("lost", Phase.PARKED),
    ],
)
async def test_a_clean_refused_after_its_photos_sends_the_robot_home(
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
    then: str,
    phase: Phase,
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 1)

    async def refuse(*_args: object, **options: Any) -> str:
        if then == "refused after the start":
            options["on_started"](options["run_id"])
        elif then == "sent elsewhere":
            robot.start_cleaning("Kitchen")
        elif then == "lost":
            monkeypatch.setattr(
                plan.entry.runtime_data.client,
                "async_get_state",
                AsyncMock(side_effect=CannotConnectError("gone")),
            )
        raise ServiceValidationError("the plan changed")

    with (
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            refuse,
        ),
        suppress(ServiceValidationError),
    ):
        await plan.hass.services.async_call(
            DOMAIN,
            "run_selected_plan",
            {ATTR_ENTITY_ID: VACUUM, "plan": "photographed", "wait": True},
            blocking=True,
        )
    assert len(_photos(plan, "before")) == 1
    assert robot.phase is phase


@pytest.mark.parametrize(
    ("reason", "set_off", "photos"),
    [
        ("photo_tour_schedule_unavailable", False, 1),
        ("photo_tour_schedule_unavailable", True, 0),
        ("photo_tour_stopped", False, 0),
        ("too late", False, 0),
    ],
)
async def test_a_trip_after_a_clean_refused_before_it_set_off_is_tried_again(
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
    reason: str,
    set_off: bool,
    photos: int,
) -> None:
    await _allow_trips(plan)
    await _save_plan(plan, "Study")
    _queue_photos(robot, 2)
    await plan.start_service("run_selected_plan", plan="photographed")
    await _finish(plan)
    take_trip = before_after_photos.async_run_photo_tour

    async def refuse_once(*_args: object, **_options: object) -> None:
        monkeypatch.setattr(before_after_photos, "async_run_photo_tour", take_trip)
        if reason == "too late":
            monkeypatch.setattr(before_after_photos, "AFTER_WINDOW", timedelta(0))
        raise PhotoCheckFailed(
            HomeAssistantError(translation_domain=DOMAIN, translation_key=reason),
            PhotoCheck([], []),
            set_off=set_off,
        )

    monkeypatch.setattr(before_after_photos, "async_run_photo_tour", refuse_once)
    await _settled(plan)
    assert len(_photos(plan, "after")) == photos
