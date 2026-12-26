"""Add and remove no-go and pass-through areas on the simulated robot."""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, PropertyMock, patch

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot import zone_edits
from custom_components.matic_robot.client import (
    CannotConnectError,
    MapZone,
    zone_overlaps_circle,
)
from custom_components.matic_robot.client import zone_edits as client_zone_edits
from custom_components.matic_robot.http import areas_api_url
from custom_components.matic_robot.photo_tours import PhotoTours
from custom_components.matic_robot.slam_view_data import map_session_key
from custom_components.matic_robot.zone_edits import region_token

from .hermes_sim import Phase
from .plan_run import PlanRun
from .sim_map_edits import EditableRobot, square, zone_key
from .sim_mission import SimFloor

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")

STUDY = (3.0, 0.75)
GONE = CannotConnectError("gone")
type Answer = tuple[int, str | None]


@pytest.fixture
def robot(floor: SimFloor) -> EditableRobot:
    robot = EditableRobot()
    robot.set_floor(floor)
    return robot


@pytest.fixture(autouse=True)
def quick_readback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(zone_edits, "READBACK_TIMEOUT_SECONDS", 1.5)
    monkeypatch.setattr(zone_edits, "READBACK_INTERVAL_SECONDS", 0.01)


@pytest.fixture
async def ask(
    plan: PlanRun, hass_client: ClientSessionGenerator
) -> Callable[..., Awaitable[Answer]]:
    """Send one edit as Matic Map does; return the status and any reason."""
    http = await hass_client()
    url = f"/api/matic_robot/zones/{plan.entry.entry_id}"

    async def send(remove: str | None = None, **changes: Any) -> Answer:
        if remove is not None:
            response = await http.delete(f"{url}/{remove}")
        else:
            circle = {
                name: changes.pop(name, value)
                for name, value in (("x", STUDY[0]), ("y", STUDY[1]), ("radius", 0.25))
            }
            body = {
                "kind": "no_go",
                "circles": [circle],
                "map_session_key": map_session_key(plan.entry.runtime_data),
            } | changes
            response = await http.post(url, json=body)
        assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
        if response.status == 204:
            return 204, None
        answer = await response.json()
        if response.status == 200:
            return (200, None) if answer["as_drawn"] else (200, "another shape")
        return response.status, answer["error"]

    return send


def _zones(entry: MockConfigEntry) -> tuple[MapZone, ...]:
    return entry.runtime_data.session.telemetry.value.zones


async def _read_zones(plan: PlanRun, count: int) -> tuple[MapZone, ...]:
    """Read until the robot answers with ``count`` zones; one read can end early."""
    async with asyncio.timeout(10):
        while (
            len(zones := await plan.entry.runtime_data.client.async_get_zones())
            != count
        ):
            pass
    return zones


async def test_an_added_area_is_shown_and_can_be_removed_again(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    hass_client: ClientSessionGenerator,
) -> None:
    stairs = robot.add_zone(square(0.3, 0.3, 0.1), 0, class_value=2)
    kept = robot.add_zone(square(0.3, 1.2, 0.1), 0)
    assert await ask() == (200, None)

    (command,) = robot.received("nogo_command")
    assert (
        command.hex() == "0a051507000000221512130a110a0a0d00004040150000403f150000803e"
    )
    # Shown at once, without waiting for the next slow read.
    added = _zones(plan.entry)[-1]
    assert (added.kind, added.region_id) == ("no_go", 1)

    # Matic Map gets the token that removes it; stairs have none.
    http = await hass_client()
    areas = await (await http.get(areas_api_url(plan.entry.entry_id))).json()
    assert [(zone["kind"], zone["region"] is not None) for zone in areas["zones"]] == [
        ("stairs", False),
        ("no_go", True),
        ("no_go", True),
    ]
    assert areas["zones"][2]["region"] == region_token(added)

    assert await ask(remove=region_token(added)) == (204, None)
    assert robot.received("nogo_command")[1].hex() == "0a0515070000001a0101"
    entries = robot.entries("zones")
    assert entries is not None
    assert [key for key, _ in entries] == [stairs, kept]
    assert [zone.kind for zone in _zones(plan.entry)] == ["stairs", "no_go"]
    # Neither edit moved the robot.
    assert robot.received() == []


async def test_a_pass_through_area_is_never_a_no_go_area(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    # A no-go area over the same spot is another kind, so it doesn't count.
    no_go = robot.add_zone(square(*STUDY, 0.5), 0)
    assert await ask(kind="pass_through") == (200, None)
    assert robot.received("nogo_command") == []
    assert len(robot.received("no_clean_command")) == 1
    added = _zones(plan.entry)[-1]
    assert (added.kind, added.class_value) == ("pass_through", 3)
    assert await ask(kind="pass_through") == (409, "zone_already_there")

    # Both have ID 0, and only the one asked for goes.
    assert added.region_id == 0
    assert await ask(remove=region_token(added)) == (204, None)
    assert robot.received("nogo_command") == []
    assert [command.hex() for command in robot.received("no_clean_command")[1:]] == [
        "0a0515070000001a0100"
    ]
    assert [key for key, _ in robot.entries("zones") or []] == [no_go]


def _stroke(
    *points: tuple[float, float], radius: float = 0.1
) -> list[dict[str, float]]:
    return [{"x": x, "y": y, "radius": radius} for x, y in points]


@pytest.mark.parametrize("kind", ["no_go", "pass_through", "carpet", "hard_floor"])
async def test_a_drawn_shape_is_one_zone_with_the_same_shape(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    kind: str,
) -> None:
    # An L, painted in one stroke.
    steps = [step * 0.08 for step in range(8)]
    circles = _stroke(
        *((2.5, 0.3 + step) for step in steps), *((2.5 + step, 0.3) for step in steps)
    )
    assert await ask(kind=kind, circles=circles) == (200, None)
    # One command, however many circles it takes.
    sent = [
        command
        for channel in ("nogo_command", "no_clean_command", "semantics_override")
        for command in robot.received(channel)
    ]
    assert len(sent) == 1
    telemetry = plan.entry.runtime_data.session.telemetry.value
    (zone,) = (*telemetry.zones, *telemetry.floor_zones)
    assert (zone.kind, zone.holes) == (kind, ())
    assert not zone_overlaps_circle(zone, (3.0, 0.8), 0.2)

    # Removing it removes all of it.
    assert await ask(remove=region_token(zone)) == (204, None)
    telemetry = plan.entry.runtime_data.session.telemetry.value
    assert (*telemetry.zones, *telemetry.floor_zones) == ()


async def test_a_ring_keeps_its_hole_and_separate_parts_are_refused(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    turns = [step * math.tau / 24 for step in range(24)]
    ring = _stroke(*((3 + 0.4 * math.cos(t), 0.75 + 0.4 * math.sin(t)) for t in turns))
    assert await ask(circles=ring) == (200, None)
    (zone,) = _zones(plan.entry)
    assert len(zone.holes) == 1

    apart = _stroke((2.3, 0.3), (3.7, 1.2))
    refused = await ask(kind="pass_through", circles=apart)
    assert refused == (409, "zone_in_pieces")
    assert robot.received("no_clean_command") == []


async def test_a_zone_saved_in_another_shape_says_so(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.draws_wider = 0.2
    assert await ask() == (200, "another shape")
    # Drawn smaller, the floor the person meant is still open.
    robot.draws_wider = -0.1
    assert await ask(kind="pass_through") == (409, "zone_unconfirmed")


async def test_every_part_of_a_drawing_keeps_off_the_dock(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    (pose,) = plan.entry.runtime_data.session.poses.value.values()
    x, y = STUDY
    circles = _stroke(
        *(
            (x + (pose.x - x) * step / 40, y + (pose.y - y) * step / 40)
            for step in range(41)
        )
    )
    assert await ask(circles=circles) == (409, "zone_near_dock")
    assert robot.received("nogo_command") == []


async def test_an_area_that_reads_back_as_the_other_kind_is_not_confirmed(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(client_zone_edits._CHANNELS, "pass_through", "nogo_command")
    assert await ask(kind="pass_through") == (409, "zone_unconfirmed")
    # The map shows what the robot really has.
    assert [zone.kind for zone in _zones(plan.entry)] == ["no_go"]


async def test_the_only_area_can_be_removed(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    # A robot leaves out an ID of 0, and the removal names it all the same.
    robot.add_zone(square(*STUDY, 0.2), 0)
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    (zone,) = _zones(plan.entry)
    assert await ask(remove=region_token(zone)) == (204, None)
    assert robot.received("nogo_command")[0].hex() == "0a0515070000001a0100"
    assert _zones(plan.entry) == ()


async def test_an_edit_that_would_not_fit_the_map_sends_nothing(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert await ask(radius=2.6) == (400, "invalid_request")
    assert await ask(radius=0.04) == (400, "invalid_request")
    circles = [{"x": STUDY[0], "y": STUDY[1], "radius": 0.1}] * 513
    assert await ask(circles=circles) == (400, "invalid_request")
    assert await ask(circles=[]) == (400, "invalid_request")
    assert await ask(x=10**400) == (400, "invalid_request")
    assert await ask(y=float("nan")) == (400, "invalid_request")
    assert await ask(map_session_key="b" * 64) == (409, "map_changed")
    assert await ask(x=90.0) == (409, "zone_outside_rooms")

    poses = plan.entry.runtime_data.session.poses
    (pose,) = poses.value.values()
    # What Home Assistant last heard can be old, so the robot is asked again.
    poses.set({})
    assert await ask(x=pose.x, y=pose.y) == (409, "zone_near_dock")
    client = type(plan.entry.runtime_data.client)
    for answer in (AsyncMock(return_value=None), AsyncMock(side_effect=GONE)):
        with patch.object(client, "async_get_latest_pose", answer):
            assert await ask() == (409, "zone_dock_unknown")

    robot.add_zone(square(*STUDY, 0.5), 0)
    assert await ask() == (409, "zone_already_there")
    monkeypatch.setattr(zone_edits, "MAX_ZONES", 1)
    assert await ask() == (409, "zone_limit")
    assert robot.received("nogo_command") == []


async def test_a_map_replaced_before_the_command_sends_nothing(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime = plan.entry.runtime_data
    key = map_session_key(runtime)
    robot.add_zone(square(*STUDY, 0.2), 0)
    (zone,) = await _read_zones(plan, 1)
    floor = runtime.session.floor.value
    assert floor is not None
    client = type(runtime.client)
    read_pose, read_zones = client.async_get_latest_pose, client.async_get_zones

    def replace_the_map() -> None:
        runtime.session.floor.set(replace(floor, mission_id=floor.mission_id + 1))

    async def replaced_at_the_pose(client: Any, mission_id: int) -> Any:
        replace_the_map()
        return await read_pose(client, mission_id)

    async def replaced_at_the_zones(client: Any) -> Any:
        replace_the_map()
        return await read_zones(client)

    monkeypatch.setattr(zone_edits, "map_session_key", lambda _: key)
    monkeypatch.setattr(runtime.slam_map, "floor_plan_is_current", lambda _: True)
    with patch.object(client, "async_get_latest_pose", replaced_at_the_pose):
        assert await ask(x=2.4, radius=0.2, map_session_key=key) == (
            409,
            "map_changed",
        )
    runtime.session.floor.set(floor)
    monkeypatch.setattr(client, "async_get_zones", replaced_at_the_zones)
    assert await ask(remove=region_token(zone)) == (409, "zone_changed")
    monkeypatch.setattr(client, "async_get_zones", read_zones)
    monkeypatch.setattr(runtime.slam_map, "floor_plan_is_current", lambda _: False)
    assert await ask(remove=region_token(zone)) == (409, "map_changed")
    assert robot.received("nogo_command") == []


async def test_a_busy_robot_is_left_alone(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.add_zone(square(*STUDY, 0.2), 0)
    (zone,) = await _read_zones(plan, 1)
    # Standing away from its dock, it can lose an area but not gain one.
    robot._set_phase(Phase.PARKED)
    assert await ask(x=2.4, radius=0.2) == (409, "zone_not_docked")
    robot._set_phase(Phase.CLEANING)
    assert await ask(x=2.4, radius=0.2) == (409, "zone_busy")
    assert await ask(remove=region_token(zone)) == (409, "zone_busy")
    assert robot.received("nogo_command") == []
    robot._set_phase(Phase.PARKED)
    # A photo check stands still at each of its stops.
    with patch.object(PhotoTours, "running", PropertyMock(return_value=True)):
        assert await ask(remove=region_token(zone)) == (409, "zone_busy")
    assert await ask(remove=region_token(zone)) == (204, None)


@pytest.mark.parametrize("code", [205, 206, 220])
async def test_a_docked_robot_that_only_needs_care_can_take_an_edit(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    code: int,
) -> None:
    # A missing or full bag, or no mopping water, holds no clean on the dock.
    robot.set_errors(code)
    assert await ask() == (200, None)
    assert await ask(remove=region_token(_zones(plan.entry)[-1])) == (204, None)
    # The same code during a clean still refuses it.
    robot._set_phase(Phase.CLEANING)
    assert await ask() == (409, "zone_busy")
    assert len(robot.received("nogo_command")) == 2


async def test_stop_does_not_wait_for_an_edit_that_is_still_reading(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    client = type(plan.entry.runtime_data.client)
    read_zones = client.async_get_zones
    reading, stopped = asyncio.Event(), asyncio.Event()

    async def slow_read(self: Any) -> tuple[MapZone, ...]:
        reading.set()
        await stopped.wait()
        zones: tuple[MapZone, ...] = await read_zones(self)
        return zones

    with patch.object(client, "async_get_zones", slow_read):
        edit = asyncio.create_task(ask())
        await reading.wait()
        await asyncio.wait_for(plan.call("vacuum", "stop"), 2)
        assert len(robot.received("user_command")) == 1
        assert robot.received("nogo_command") == []
        stopped.set()
        # Stopped on its dock, the robot is at rest and can take the edit.
        assert await edit == (200, None)


async def test_a_zone_that_took_the_id_of_the_one_shown_is_kept(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.add_zone(square(*STUDY, 0.2), 1)
    runtime = plan.entry.runtime_data
    client = type(runtime.client)
    (shown,) = await _read_zones(plan, 1)
    read_zones = client.async_get_zones
    others: list[bytes] = []

    async def then_changed(self: Any) -> tuple[MapZone, ...]:
        zones: tuple[MapZone, ...] = await read_zones(self)
        if not others:
            robot.set_collection("zones", [])
            others.append(robot.add_zone(square(0.3, 1.2, 0.1), 1))
        return zones

    # The first read still has the zone shown.
    with patch.object(client, "async_get_zones", then_changed):
        assert await ask(remove=region_token(shown)) == (409, "zone_changed")
    assert robot.received("nogo_command") == []
    assert [key for key, _ in robot.entries("zones") or []] == others


async def test_an_edit_does_not_outwait_another_command(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(zone_edits, "LOCK_WAIT_SECONDS", 0.1)
    runtime = plan.entry.runtime_data
    serial_number = runtime.session.info.serial_number
    async with runtime.cleaning_plans.control.command_lock(serial_number):
        assert await asyncio.wait_for(ask(), 5) == (409, "zone_busy")
    assert robot.received("nogo_command") == []


@pytest.mark.parametrize("held_again", [False, True])
async def test_an_edit_waits_while_the_clean_history_is_saved(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    held_again: bool,
) -> None:
    kept = robot.add_zone(square(0.3, 1.2, 0.1), 0)
    runtime = plan.entry.runtime_data
    lock = runtime.cleaning_plans.control.command_lock(
        runtime.session.info.serial_number
    )
    read_twice = zone_edits._async_read_twice
    others: list[bytes] = []
    reads = 0

    async def held_at_the_end(*args: Any) -> tuple[MapZone, ...]:
        nonlocal reads
        zones = await read_twice(*args)
        reads += 1
        if reads == 1 or held_again:
            await lock.acquire()
        if reads == 1:
            # The zones change while the edit waits.
            others.append(robot.add_zone(square(0.9, 1.2, 0.1), 1))
            asyncio.get_running_loop().call_later(0.05, lock.release)
        return zones

    with patch.object(zone_edits, "_async_read_twice", held_at_the_end):
        answer = await ask()
    assert reads == 2
    if held_again:
        lock.release()
        assert answer == (409, "zone_busy")
        assert robot.received("nogo_command") == []
        return
    assert answer == (200, None)
    entries = [key for key, _ in robot.entries("zones") or []]
    assert entries[:2] == [kept, *others]
    assert len(entries) == 3


async def test_an_area_changed_in_the_matic_app_is_not_removed(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.add_zone(square(*STUDY, 0.2), 1)
    (shown,) = await _read_zones(plan, 1)
    robot.set_collection("zones", [])
    # The same ID, now naming another shape.
    robot.add_zone(square(*STUDY, 0.4), 1)
    assert await ask(remove=region_token(shown)) == (409, "zone_changed")
    assert robot.received("nogo_command") == []
    # Matic Map shows the new shape at once.
    assert _zones(plan.entry) == await _read_zones(plan, 1)


async def test_one_of_two_alike_is_gone_only_once_one_is_left(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.add_zone(square(*STUDY, 0.2), 0)
    kept = robot.add_zone(square(*STUDY, 0.2), 1)
    (first, _) = await _read_zones(plan, 2)
    robot.ignore_edits = True
    assert await ask(remove=region_token(first)) == (409, "zone_unconfirmed")
    robot.ignore_edits = False
    assert await ask(remove=region_token(first)) == (204, None)
    assert [key for key, _ in robot.entries("zones") or []] == [kept]


async def test_a_read_that_misses_a_zone_is_not_built_on(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for region_id, x in enumerate((0.3, 0.9)):
        robot.add_zone(square(x, 1.2, 0.1), region_id)
    client = type(plan.entry.runtime_data.client)
    first, second = zones = await _read_zones(plan, 2)
    reads = AsyncMock(side_effect=[(first,), zones, (second,), ()])
    with patch.object(client, "async_get_zones", reads):
        assert await ask() == (409, "zone_unreadable")
    assert robot.received("nogo_command") == []


async def test_an_edit_the_map_does_not_show_is_not_called_done(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.add_zone(square(0.3, 1.2, 0.1), 0)
    (zone,) = await _read_zones(plan, 1)
    robot.ignore_edits = True
    assert await ask() == (409, "zone_unconfirmed")
    assert await ask(remove=region_token(zone)) == (409, "zone_unconfirmed")
    # Each was sent once: only a person can decide to send it again.
    assert len(robot.received("nogo_command")) == 2


async def test_an_edit_that_loses_another_area_says_so(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    robot.lose_on_edit = robot.add_zone(square(0.3, 1.2, 0.1), 0, class_value=2)
    assert await ask() == (409, "zone_other_areas_changed")
    assert [zone.kind for zone in _zones(plan.entry)] == ["no_go"]


async def test_a_zone_the_new_one_touches_keeps_all_it_held(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    x, y = STUDY
    robot.add_zone(square(x - 0.3, y, 0.2), 0)
    # The robot leaves both, side by side.
    assert await ask() == (200, None)

    # It puts the new circle in the place of the one it touches.
    robot.set_collection("zones", [])
    robot.lose_on_edit = robot.add_zone(square(x - 0.3, y, 0.2), 0)
    assert await ask() == (409, "zone_other_areas_changed")


@pytest.mark.parametrize(("kind", "raw"), [("carpet", 2), ("hard_floor", 1)])
async def test_a_floor_zone_is_added_and_removed_by_its_own_id(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    hass_client: ClientSessionGenerator,
    kind: str,
    raw: int,
) -> None:
    # One drawn in the Matic app, with the type that expects no wires there.
    kept = robot.add_floor_zone(
        square(0.3, 1.2, 0.1), b"\x11" + (9).to_bytes(8, "little"), 4
    )
    robot.add_zone(square(*STUDY, 0.5), 0)
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    # It can't shut the robot in, so it may go where the robot stands.
    robot._set_phase(Phase.PARKED)
    pose = next(iter(plan.entry.runtime_data.session.poses.value.values()))
    assert await ask(kind=kind, x=pose.x, y=pose.y, radius=0.15) == (200, None)
    assert robot.received("nogo_command") == robot.received("no_clean_command") == []

    telemetry = plan.entry.runtime_data.session.telemetry.value
    assert [zone.class_value for zone in telemetry.floor_zones] == [4, raw]
    # The other zones, and what reads them, are as they were.
    assert [zone.kind for zone in telemetry.zones] == ["no_go"]
    added = telemetry.floor_zones[-1]
    http = await hass_client()
    areas = await (await http.get(areas_api_url(plan.entry.entry_id))).json()
    assert [(zone["kind"], zone["region"]) for zone in areas["zones"][1:]] == [
        ("carpet", region_token(telemetry.floor_zones[0])),
        (kind, region_token(added)),
    ]

    assert await ask(kind=kind, x=pose.x, y=pose.y, radius=0.15) == (
        409,
        "zone_already_there",
    )
    assert await ask(remove=region_token(added)) == (204, None)
    assert [key for key, _ in robot.entries("semantics_override") or []] == [kept]
    assert len(robot.received("semantics_override")) == 2
    # Once gone, its token names nothing.
    assert await ask(remove=region_token(added)) == (409, "zone_changed")
    robot.ignore_edits = True
    assert await ask(kind=kind) == (409, "zone_unconfirmed")


async def test_the_reply_can_be_lost_but_not_the_command(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    # The robot acts on the command, and the connection ends before its reply.
    robot.faults.reset("nogo_command", after=1)
    assert await ask() == (200, None)
    assert len(robot.received("nogo_command")) == 1


async def test_a_refused_command_or_unread_map_changes_nothing(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    robot.unsupported.add("zones")
    assert await ask() == (409, "zone_unreadable")
    robot.unsupported.discard("zones")
    # A region that can't be read could be the one an edit would lose.
    robot.set_collection("zones", [(zone_key(7, 0), b"\xff")])
    assert await ask() == (409, "zone_unreadable")
    robot.set_collection("zones", [])
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.MAX_ZONES", 1
    )
    robot.add_zone(square(*STUDY, 0.2), 0)
    robot.add_zone(square(0.3, 1.2, 0.1), 1)
    assert await ask() == (409, "zone_unreadable")
    assert robot.received("nogo_command") == []


async def test_a_command_that_never_left_is_said_to_be_unsent(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = plan.entry.runtime_data.client
    unreachable = AsyncMock(side_effect=CannotConnectError("down"))
    with monkeypatch.context() as patch:
        patch.setattr(type(client), "async_add_drawn_zone", unreachable)
        assert await ask() == (409, "zone_not_sent")
        patch.setattr(type(client), "async_get_state", unreachable)
        assert await ask() == (409, "zone_unreadable")
    # Home Assistant is unloading the robot.
    runtime = plan.entry.runtime_data
    runtime.cleaning_plans.control.begin_command_teardown(
        runtime.session.info.serial_number
    )
    assert await ask() == (409, "zone_not_sent")
    assert robot.received("nogo_command") == []


async def test_an_edit_whose_map_can_not_be_read_is_unconfirmed(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = type(plan.entry.runtime_data.client)
    add = client.async_add_drawn_zone

    async def then_lose_the_map(*args: Any, **kwargs: Any) -> None:
        await add(*args, **kwargs)
        robot.unsupported.add("zones")

    monkeypatch.setattr(client, "async_add_drawn_zone", then_lose_the_map)
    shown = _zones(plan.entry)
    assert await ask() == (409, "zone_unconfirmed")
    assert _zones(plan.entry) == shown


async def test_two_edits_wait_for_each_other(
    plan: PlanRun, robot: EditableRobot, ask: Callable[..., Awaitable[Answer]]
) -> None:
    answers = await asyncio.gather(ask(x=2.4, radius=0.2), ask(x=3.5, radius=0.2))
    assert answers == [(200, None)] * 2
    assert [zone.region_id for zone in _zones(plan.entry)] == [0, 1]
