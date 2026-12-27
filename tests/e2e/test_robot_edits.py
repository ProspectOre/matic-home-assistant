"""Rename the robot, a floor and a room, and delete a photo, on the simulator."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from http import HTTPStatus
from typing import Any
from uuid import UUID

import pytest
from grpclib.const import Status
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.matic_robot import photo_clearing
from custom_components.matic_robot.client import hermes_edits
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import EMOTE_SNAP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished, poll
from .sim_mission import SimFloor, read_uuid, two_room_floor
from .test_camera_flows import _webp

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")

GROUND = two_room_floor()
UPPER = SimFloor(8, UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), GROUND.rooms)


@pytest.fixture
def robot(hass: HomeAssistant) -> SimulatedRobot:
    """A two-floor home whose Areas exist before setup maps the rooms."""
    for name in ("Kitchen", "Study"):
        ar.async_get(hass).async_create(name)
    robot = SimulatedRobot()
    robot.set_mapped_floors((GROUND, UPPER), GROUND)
    return robot


@pytest.fixture
async def admin(hass_client: Any, loaded_entry: MockConfigEntry) -> Any:
    return await hass_client()


def _names(entry: MockConfigEntry) -> str:
    return f"/api/{DOMAIN}/names/{entry.entry_id}"


async def test_the_robots_name_changes_everywhere_it_is_shown(
    hass: HomeAssistant,
    admin: Any,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
) -> None:
    old = robot.name
    response = await admin.put(_names(loaded_entry), json={"name": "Dusty"})
    assert response.status == HTTPStatus.OK
    assert (await response.json())["robot"] == robot.name == "Dusty"
    (device,) = dr.async_entries_for_config_entry(
        dr.async_get(hass), loaded_entry.entry_id
    )
    assert loaded_entry.title == device.name == "Dusty"
    # Entity IDs stay, so automations keep working.
    assert hass.states.get(VACUUM) is not None

    # A title someone chose and a device name set in Home Assistant stay.
    hass.config_entries.async_update_entry(loaded_entry, title="Downstairs")
    dr.async_get(hass).async_update_device(device.id, name_by_user="My robot")
    response = await admin.put(_names(loaded_entry), json={"name": old})
    body = await response.json()
    assert (body["robot"], body["home_assistant"]) == (old, "My robot")
    assert loaded_entry.title == "Downstairs"


async def test_a_robot_that_refuses_its_identity_is_renamed_from_its_status(
    hass: HomeAssistant,
    admin: Any,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
) -> None:
    robot.faults.refuse("bot_info", Status.UNAVAILABLE)
    response = await admin.put(_names(loaded_entry), json={"name": "Dusty"})
    assert response.status == HTTPStatus.OK
    assert (await response.json())["robot"] == robot.name == "Dusty"

    # A name given in the Matic app shows after a restart.
    robot.name = "Rusty"
    robot.set_property("kabuki_state", robot.kabuki_state())
    assert await hass.config_entries.async_reload(loaded_entry.entry_id)
    await hass.async_block_till_done()
    (device,) = dr.async_entries_for_config_entry(
        dr.async_get(hass), loaded_entry.entry_id
    )
    assert device.name == "Rusty"


async def test_a_floors_name_changes_on_the_robot(
    admin: Any, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    response = await admin.put(
        _names(loaded_entry), json={"floor": UPPER.mission_id, "name": "Attic"}
    )
    assert response.status == HTTPStatus.OK
    assert (await response.json())["floors"] == [
        {"id": 7, "name": "Floor 7", "active": True},
        {"id": 8, "name": "Attic", "active": False},
    ]


async def test_a_renamed_room_keeps_its_plans_area_and_history(
    hass: HomeAssistant,
    admin: Any,
    plan: PlanRun,
    robot: SimulatedRobot,
) -> None:
    entry = plan.entry
    runtime = entry.runtime_data
    serial = runtime.session.info.serial_number
    await poll(hass, entry, robot)
    study = next(
        room for room in runtime.session.floor.value.rooms if room.name == "Study"
    )
    unique_id = f"{serial}_room_{study.id}_last_cleaned"
    last_cleaned = er.async_get(hass).async_get_entity_id("sensor", DOMAIN, unique_id)
    assert last_cleaned is not None
    er.async_get(hass).async_update_entity(last_cleaned, disabled_by=None)
    assert await hass.config_entries.async_reload(entry.entry_id)
    runtime = entry.runtime_data
    await poll(hass, entry, robot)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="desk",
        name="Desk",
        rooms=[{"room": "Study"}],
    )

    await _run(plan, robot)
    cleaned = hass.states.get(last_cleaned)
    assert cleaned is not None and cleaned.state != "unknown"

    response = await admin.put(_names(entry), json={"room": study.id, "name": "Den"})
    assert response.status == HTTPStatus.OK, await response.text()
    assert (await response.json())["rooms"][1] == {"id": study.id, "name": "Den"}
    async with asyncio.timeout(20):
        while runtime.session.floor.value.rooms[1].name != "Den":
            await poll(hass, entry, robot)
    await poll(hass, entry, robot)

    # The history, the Area and the plan still belong to the room.
    renamed = hass.states.get(last_cleaned)
    assert renamed is not None and renamed.state == cleaned.state
    vacuum = er.async_get(hass).async_get(VACUUM)
    assert vacuum is not None
    area = ar.async_get(hass).async_get_area_by_name("Study")
    assert area is not None
    assert vacuum.options["vacuum"]["area_mapping"][area.id] == [study.id]
    assert not [
        issue
        for issue in ir.async_get(hass).issues.values()
        if issue.active
        and issue.translation_key
        in {"segments_changed", "plan_room_relink", "plan_room_missing"}
    ]
    saved = runtime.cleaning_plans.catalog.plan(serial, "desk")
    assert [room["room_id"] for room in saved["rooms"]] == [study.id]

    # The plan cleans the same room again and records it under the new name.
    await _run(plan, robot)
    again = hass.states.get(last_cleaned)
    assert again is not None and again.state >= cleaned.state

    # An action can name the room by its new name, but no longer by the old one.
    await plan.call(
        DOMAIN, "save_plan", plan_id="den", name="Den", rooms=[{"room": "Den"}]
    )
    with pytest.raises(Exception, match="Study"):
        await plan.call(
            DOMAIN, "save_plan", plan_id="old", name="Old", rooms=[{"room": "Study"}]
        )


async def _run(plan: PlanRun, robot: SimulatedRobot) -> None:
    """Run the saved one-room plan to its verified end."""
    run = PlanRun(plan.hass, plan.entry, robot)
    await run.start_service("run_selected_plan", plan="desk")
    robot.finish_room()
    robot.finish_session()
    await run.poll()
    robot.arrive_at_dock()
    finished = await run.outcome()
    expect_finished(finished, "completed", "all_rooms_verified", 1, "docked", rooms=1)
    await poll(plan.hass, plan.entry, robot)


async def test_a_room_is_not_renamed_during_a_clean(
    hass: HomeAssistant,
    admin: Any,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
) -> None:
    room = loaded_entry.runtime_data.session.floor.value.rooms[1]
    robot.start_cleaning("Kitchen")
    await poll(hass, loaded_entry, robot)
    response = await admin.put(
        _names(loaded_entry), json={"room": room.id, "name": "Den"}
    )
    assert response.status == HTTPStatus.CONFLICT
    assert await response.json() == {"error": "robot_busy"}
    assert robot.floor == GROUND


async def test_only_the_chosen_photo_is_deleted(
    admin: Any,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hermes_edits, "_PHOTO_QUIET_SECONDS", 0.2)
    monkeypatch.setattr(hermes_edits, "_PHOTO_MISSING_SECONDS", 0.5)
    library = loaded_entry.runtime_data.photos
    # A zero half of the ID is left out of the message.
    image = _webp((18, 120, 210))
    keep, drop = UUID(int=5 << 64 | 1), UUID(int=2)
    for photo_id in (keep, drop):
        robot.queue_photo(image, preview=image, photo_id=photo_id)
        robot.apply_command("user_command", EMOTE_SNAP_PAYLOAD)
    await library.async_read()
    assert library.photo_count == 2

    path = f"/api/{DOMAIN}/photo_gallery/{loaded_entry.entry_id}/photos/{drop}"
    assert (await admin.delete(path)).status == HTTPStatus.NO_CONTENT
    assert len(robot.entries("instamatic_snaps") or []) == 1
    assert [photo.photo_id for photo in library.records] == [str(keep)]
    # Asking again is harmless: the photo is already gone.
    assert (await admin.delete(path)).status == HTTPStatus.NO_CONTENT
    assert len(robot.entries("instamatic_snaps") or []) == 1

    # The robot's last photo can go too.
    path = path.replace(str(drop), str(keep))
    assert (await admin.delete(path)).status == HTTPStatus.NO_CONTENT
    assert not robot.entries("instamatic_snaps")
    assert library.photo_count == 0


async def test_old_trip_photos_leave_the_robot_and_stay_in_home_assistant(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hermes_edits, "_PHOTO_QUIET_SECONDS", 0.2)
    monkeypatch.setattr(hermes_edits, "_PHOTO_MISSING_SECONDS", 0.5)
    monkeypatch.setattr(photo_clearing, "MAX_ROBOT_TRIP_PHOTOS", 1)
    hass.config_entries.async_update_entry(
        loaded_entry, options={"photo_clear_robot": True}
    )
    await hass.async_block_till_done()
    library = loaded_entry.runtime_data.photos
    image = _webp((18, 120, 210))
    app, first, second, newest = (UUID(int=number) for number in (1, 2, 3, 4))
    for photo_id in (app, first, second, newest):
        if photo_id != app:
            library.async_expect_photo("trip")
        robot.queue_photo(image, preview=image, photo_id=photo_id)
        robot.apply_command("user_command", EMOTE_SNAP_PAYLOAD)
        await library.async_read()
    assert library.photo_count == 4

    cleared = asyncio.Event()
    library.async_add_listener(cleared.set)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(hours=1, minutes=1))
    async with asyncio.timeout(10):
        await cleared.wait()
    assert sum(not photo.robot_copy for photo in library.records) == 2

    entries = robot.entries("instamatic_snaps") or []
    held = {read_uuid(key) for key, _value in entries}
    assert held == {app, newest}
    assert library.photo_count == 4
    assert await library.async_image(str(first)) == image


async def test_a_change_the_robot_ignores_is_not_reported_as_done(
    admin: Any,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hermes_edits, "_EDIT_READBACK_TIMEOUT_SECONDS", 0.5)
    monkeypatch.setattr(robot, "apply_command", lambda channel, payload: None)
    old = robot.name
    response = await admin.put(_names(loaded_entry), json={"name": "Dusty"})
    assert response.status == HTTPStatus.CONFLICT
    assert await response.json() == {"error": "unconfirmed"}
    assert loaded_entry.title == old
