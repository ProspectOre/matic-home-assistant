"""Recheck commands and photo access after waiting for a command or response."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tour_schedule, service_photos
from custom_components.matic_robot.client import (
    MaticHermesClient,
    WeeklyTime,
    encode_zone,
)
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.client.schedule_edits import (
    ScheduleUnconfirmedError,
    StoredSchedule,
)
from custom_components.matic_robot.client.schedule_messages import (
    ScheduleKind,
    decode_refill_schedule,
    encode_refill_event,
)
from custom_components.matic_robot.photo_check_result import (
    PhotoCheck,
    PhotoCheckFailed,
)
from custom_components.matic_robot.robot_controls import RobotControls
from tests.client.test_schedule_edits import MONDAY_AT_8, PACIFIC, REFILL_KEY
from tests.test_entities import _entry as entity_entry
from tests.test_photo_tours import _entry, _Photos


async def test_snap_rechecks_room_after_waiting_for_command() -> None:
    entry = _entry([], _Photos())
    entry.runtime_data.session.state.value.operational.current_area = "Kitchen"
    entry.options["photo_no_photo_rooms"] = ["dining"]
    robot = RobotControls(None, entry, None)
    send = AsyncMock()
    withdraw = MagicMock()
    entry.runtime_data.client.async_send_user_command = send
    entry.runtime_data.session.client = entry.runtime_data.client
    entry.runtime_data.session.info = SimpleNamespace(serial_number="test")
    entry.runtime_data.session.heartbeat.async_request_refresh = AsyncMock()
    entry.runtime_data.photos.async_expect_photo = lambda _album: withdraw

    @asynccontextmanager
    async def lease(fence, **_kwargs):
        entry.runtime_data.session.state.value.operational.current_area = "Dining"
        yield fence

    with (
        patch.object(robot, "async_admit_motion", AsyncMock(return_value=object())),
        patch.object(robot, "motion_lease", lease),
        pytest.raises(HomeAssistantError) as err,
    ):
        await robot.async_take_photo("tour", verified_area="Kitchen")
    assert err.value.translation_key == "photo_tour_room_blocked"
    send.assert_not_awaited()
    withdraw.assert_called_once()


async def test_snap_rechecks_room_before_transport_write() -> None:
    entry = _entry([], _Photos())
    entry.runtime_data.session.state.value.operational.current_area = "Kitchen"
    entry.options["photo_no_photo_rooms"] = ["dining"]
    robot = RobotControls(None, entry, None)
    client = MaticHermesClient("robot.invalid", 16320)
    entry.runtime_data.session.client = client
    entry.runtime_data.session.info = SimpleNamespace(serial_number="test")
    withdraw = MagicMock()
    entry.runtime_data.photos.async_expect_photo = lambda _album: withdraw

    async def transmit(*_args, before_send=None, **_kwargs):
        entry.runtime_data.session.state.value.operational.current_area = "Dining"
        assert before_send is not None
        await before_send()
        pytest.fail("blocked photo reached the transport")

    @asynccontextmanager
    async def lease(fence, **_kwargs):
        yield fence

    with (
        patch.object(robot, "async_admit_motion", AsyncMock(return_value=object())),
        patch.object(robot, "motion_lease", lease),
        patch.object(client._connection, "_async_send_user_payload", transmit),
        pytest.raises(HomeAssistantError) as err,
    ):
        await robot.async_take_photo("tour", verified_area="Kitchen")
    assert err.value.translation_key == "photo_tour_room_blocked"
    withdraw.assert_called_once()


@pytest.mark.parametrize("changed", ["zone", "outline"])
async def test_spot_rechecks_destination_after_waiting(changed: str) -> None:
    entry = entity_entry(idle=True)
    robot = RobotControls(None, entry, None)
    floor = robot.current_floor_plan()
    room = floor.rooms[0]
    send = entry.runtime_data.session.client.async_go_to_posture
    checks = []

    def require_spot(*_args):
        checks.append(changed)
        if len(checks) > 1 and changed == "outline":
            raise HomeAssistantError(translation_key="spot_outside_room")
        return room, len(checks) > 1 and changed == "zone"

    @asynccontextmanager
    async def lease(fence, **_kwargs):
        yield fence

    with (
        patch.object(robot, "async_admit_motion", AsyncMock(return_value=object())),
        patch.object(robot, "motion_lease", lease),
        patch.object(robot, "_require_spot", require_spot),
        pytest.raises(HomeAssistantError),
    ):
        await robot.async_go_to_spot(room.name, (1.0, 1.0), "map")
    send.assert_not_awaited()


async def test_spot_sends_when_destination_remains_clear() -> None:
    entry = entity_entry(idle=True)
    robot = RobotControls(None, entry, None)
    floor = robot.current_floor_plan()

    @asynccontextmanager
    async def lease(fence, **_kwargs):
        yield fence

    with (
        patch.object(robot, "async_admit_motion", AsyncMock(return_value=object())),
        patch.object(robot, "motion_lease", lease),
        patch.object(robot, "_require_spot", return_value=(floor.rooms[0], False)),
    ):
        await robot.async_go_to_spot(floor.rooms[0].name, (1.0, 1.0), "map")
    entry.runtime_data.session.client.async_go_to_posture.assert_awaited_once()


@pytest.mark.parametrize("blocked", [True, False])
async def test_spot_rechecks_zone_before_transport_write(blocked: bool) -> None:
    entry = entity_entry(idle=True)
    robot = RobotControls(None, entry, None)
    floor = robot.current_floor_plan()
    client = MaticHermesClient("robot.invalid", 16320)
    entry.runtime_data.session.client = client
    checks = 0

    def require_spot(*_args):
        nonlocal checks
        checks += 1
        return floor.rooms[0], blocked and checks >= 3

    sent = False

    async def transmit(*_args, before_send, **_kwargs):
        nonlocal sent
        await before_send()
        sent = True

    @asynccontextmanager
    async def lease(fence, **_kwargs):
        yield fence

    with (
        patch.object(robot, "async_admit_motion", AsyncMock(return_value=object())),
        patch.object(robot, "motion_lease", lease),
        patch.object(robot, "_require_spot", require_spot),
        patch.object(client._connection, "_async_send_user_payload", transmit),
    ):
        if blocked:
            with pytest.raises(HomeAssistantError) as err:
                await robot.async_go_to_spot(floor.rooms[0].name, (1.0, 1.0), "map")
            assert err.value.translation_key == "viewpoint_in_no_go_zone"
        else:
            await robot.async_go_to_spot(floor.rooms[0].name, (1.0, 1.0), "map")
    assert sent is not blocked


@pytest.mark.parametrize("partial", [False, True])
async def test_photo_results_recheck_access_after_tour(partial: bool) -> None:
    from tests.test_services import _registered_handler, _registered_services

    hass = SimpleNamespace(
        data={}, auth=SimpleNamespace(async_get_user=AsyncMock(return_value=object()))
    )
    services = await _registered_services(hass)
    call = ServiceCall(
        hass,
        "matic_robot",
        "run_photo_tour",
        {
            "entity_id": ["vacuum.test"],
            "stops": [{"room": "Kitchen"}],
            "full_resolution": True,
            "skip_cooldown": False,
            "report_failures": True,
            "question": "Is there a problem?",
            "ai_task_entity_id": "ai_task.test",
        },
        context=Context(user_id="person"),
    )
    check = PhotoCheck(
        [
            {
                "url": "/photo",
                "preview_url": "/preview",
                "map_url": "/map",
                "analysis": {"summary": "private"},
            }
        ],
        [],
    )
    tour = (
        AsyncMock(side_effect=PhotoCheckFailed(HomeAssistantError("failed"), check))
        if partial
        else AsyncMock(return_value=check)
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=SimpleNamespace(runtime_data="vacuum.test"),
        ),
        patch.object(service_photos, "check_photo_tour"),
        patch.object(service_photos, "async_run_photo_tour", tour),
        patch.object(service_photos, "user_may_read_photos", side_effect=[True, False]),
        patch.object(service_photos, "async_sign_path") as sign,
    ):
        response = await _registered_handler(services, "run_photo_tour")(call)
    sign.assert_not_called()
    photo = response["robots"][0]["photos"][0]
    assert not {"url", "preview_url", "map_url", "analysis"}.intersection(photo)


@pytest.mark.parametrize("responds", [False, True])
async def test_removing_only_schedule_requires_a_responsive_robot(
    monkeypatch, responds: bool
) -> None:
    from custom_components.matic_robot.client import schedule_edits

    client = MaticHermesClient("robot.invalid", 16320)
    event = encode_refill_event(MONDAY_AT_8, PACIFIC)
    entry = HermesCollectionEntry(REFILL_KEY, event)
    sent = False

    async def entries(_kind):
        return () if sent else (entry,)

    async def send(*_args, before_send, **_kwargs):
        nonlocal sent
        await before_send()
        sent = True

    client.async_get_tracked_collection_entries = entries
    client._connection._async_send_channel_payload = send
    client.async_get_state = (
        AsyncMock(side_effect=CannotConnectError("offline"))
        if not responds
        else AsyncMock(return_value=object())
    )
    monkeypatch.setattr(schedule_edits, "_READBACK_TIMEOUT_SECONDS", 0.02)
    monkeypatch.setattr(schedule_edits, "_READBACK_INTERVAL_SECONDS", 0)
    (stored,) = await client.schedules.async_read(ScheduleKind.REFILL)
    if responds:
        await client.schedules.async_remove(REFILL_KEY, stored.revision)
    else:
        with pytest.raises(ScheduleUnconfirmedError):
            await client.schedules.async_remove(REFILL_KEY, stored.revision)
    client.async_get_state.assert_awaited()


async def test_photo_tour_checks_refill_schedules() -> None:
    entry = _entry([], _Photos())
    event = encode_refill_event(
        WeeklyTime(frozenset({"monday"}), 480), encode_zone("UTC", 0)
    )
    refill = StoredSchedule(REFILL_KEY, "revision", decode_refill_schedule(event))
    with (
        patch.object(
            photo_tour_schedule,
            "async_refill_schedules",
            AsyncMock(return_value=(refill,)),
        ),
        patch.object(
            photo_tour_schedule.dt_util,
            "now",
            return_value=datetime(2026, 11, 2, 7, 59, tzinfo=UTC),
        ),
        pytest.raises(HomeAssistantError) as err,
    ):
        await photo_tour_schedule.async_check_schedule(entry)
    assert err.value.translation_key == "photo_tour_schedule_conflict"


async def test_removing_schedule_with_others_uses_collection_read(monkeypatch) -> None:
    from custom_components.matic_robot.client import schedule_edits

    client = MaticHermesClient("robot.invalid", 16320)
    event = encode_refill_event(MONDAY_AT_8, PACIFIC)
    target = HermesCollectionEntry(REFILL_KEY, event)
    other = HermesCollectionEntry(b"other", event)
    sent = False

    async def entries(_kind):
        return (other,) if sent else (target, other)

    async def send(*_args, before_send, **_kwargs):
        nonlocal sent
        await before_send()
        sent = True

    client.async_get_tracked_collection_entries = entries
    client._connection._async_send_channel_payload = send
    client.async_get_state = AsyncMock()
    monkeypatch.setattr(schedule_edits, "_READBACK_INTERVAL_SECONDS", 0)
    (stored,) = (await client.schedules.async_read(ScheduleKind.REFILL))[:1]
    await client.schedules.async_remove(REFILL_KEY, stored.revision)
    client.async_get_state.assert_not_awaited()


async def test_photo_results_recheck_first_robot_after_later_tour() -> None:
    from tests.test_services import _registered_handler, _registered_services

    hass = SimpleNamespace(
        data={}, auth=SimpleNamespace(async_get_user=AsyncMock(return_value=object()))
    )
    services = await _registered_services(hass)
    call = ServiceCall(
        hass,
        "matic_robot",
        "run_photo_tour",
        {
            "entity_id": ["vacuum.one", "vacuum.two"],
            "stops": [{"room": "Kitchen"}],
            "full_resolution": True,
            "skip_cooldown": False,
            "report_failures": True,
        },
        context=Context(user_id="person"),
    )
    revoked = False

    async def tour(_hass, _entry, entity_id, *_args, **_kwargs):
        nonlocal revoked
        if entity_id == "vacuum.two":
            revoked = True
        return PhotoCheck(
            [{"url": f"/{entity_id}", "analysis": {"summary": "private"}}], []
        )

    def may_share(_hass, _user, entry):
        return not (revoked and entry == "vacuum.one")

    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one", "vacuum.two"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            side_effect=lambda _hass, entity_id: SimpleNamespace(
                runtime_data=entity_id
            ),
        ),
        patch.object(service_photos, "check_photo_tour"),
        patch.object(service_photos, "async_run_photo_tour", side_effect=tour),
        patch.object(service_photos, "user_may_read_photos", side_effect=may_share),
        patch.object(
            service_photos,
            "async_sign_path",
            side_effect=lambda _h, path, *_a, **_kw: path + "?signed",
        ),
    ):
        response = await _registered_handler(services, "run_photo_tour")(call)
    first = response["robots"][0]["photos"][0]
    assert not {"url", "preview_url", "analysis"}.intersection(first)


@pytest.mark.parametrize("unknown", [True, False])
async def test_photo_tour_requires_a_known_refill_window(unknown: bool) -> None:
    from custom_components.matic_robot.client import RefillSchedule

    entry = _entry([], _Photos())
    refill = None if unknown else RefillSchedule(("monday",), None, "UTC", True)
    stored = StoredSchedule(REFILL_KEY, "revision", refill)
    with (
        patch.object(
            photo_tour_schedule,
            "async_refill_schedules",
            AsyncMock(return_value=(stored,)),
        ),
        pytest.raises(HomeAssistantError) as err,
    ):
        await photo_tour_schedule.async_check_schedule(entry)
    assert err.value.translation_key == "photo_tour_schedule_conflict"
