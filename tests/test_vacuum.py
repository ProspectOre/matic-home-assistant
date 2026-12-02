"""Vacuum entity room cleaning and motion admission."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.commands import (
    UserCommand,
)
from custom_components.matic_robot.client.mission import decode_mission_client_state
from custom_components.matic_robot.const import MAX_ROOM_SEQUENCE_SIZE
from custom_components.matic_robot.plan_model import (
    plan_floor_token,
)
from custom_components.matic_robot.robot_commands import RobotCommands
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.client.test_mission import _labeled as _labeled_floor
from tests.client.test_mission import _state as _mission_client_state
from tests.entity_test_support import _entry
from tests.plans.fakes import memory_manager
from tests.session_fakes import managed_clean_rooms


async def test_queued_return_cannot_dock_newer_motion(hass) -> None:
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    serial = "synthetic-serial"
    entity = vacuum.MaticVacuum(entry)
    lock = manager.control.command_lock(serial)
    await lock.acquire()
    task = asyncio.create_task(entity.async_return_to_base())
    try:
        for _ in range(30):
            waiters = getattr(lock, "_waiters", None)
            if waiters and any(not waiter.done() for waiter in waiters):
                break
            await asyncio.sleep(0)
        else:
            pytest.fail("Return-to-base did not queue")
        # A previously admitted clean changes ownership while Return waits.
        manager.control.begin_managed_motion(serial)
        lock.release()
        with pytest.raises(ServiceValidationError, match="superseded"):
            await task
        entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()
        await entity.async_return_to_base()
        entry.runtime_data.session.client.async_send_user_command.assert_awaited_once_with(
            UserCommand.DOCK
        )
    finally:
        if lock.locked():
            lock.release()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("command", ["start", "clean_rooms"])
@pytest.mark.parametrize("coherent", [True, False])
async def test_numeric_floor_label_preserves_map_command_guard(command, coherent):
    """A display fallback neither blocks a verified floor nor authorizes a stale map."""
    entry = _entry()
    floor_plan = entry.runtime_data.session.floor.value
    labeled = _labeled_floor(floor_plan.mission_id, 5)
    decoded = decode_mission_client_state(
        _mission_client_state(active=labeled, canonical=(labeled,))
    )
    entry.runtime_data.session.floor.set(
        replace(
            floor_plan,
            floor_label=decoded.active_floor.label,
            mapped_floors=decoded.mapped_floors,
        )
    )
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = coherent
    entity = vacuum.MaticVacuum(entry)
    operation = (
        entity.async_start()
        if command == "start"
        else entity._commands.async_clean(["Study"])
    )

    if coherent:
        await operation
        entry.runtime_data.session.client.async_start_coverage.assert_awaited_once()
        assert (
            entry.runtime_data.session.client.async_start_coverage.await_args.args[
                0
            ].mission_id
            == floor_plan.mission_id
        )
    else:
        with pytest.raises(ServiceValidationError) as error:
            await operation
        assert error.value.translation_key == "room_plan_unavailable"
        entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()
    entry.runtime_data.session.client.async_send_user_command.assert_not_awaited()


async def test_managed_clean_token_is_required_until_external_replacement(hass) -> None:
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    token = manager.control.begin_managed_motion("synthetic-serial")
    session_id = "11111111-1111-4111-8111-111111111111"

    await managed_clean_rooms(entry, ["Study"], token=token, session_id=session_id)
    assert manager.control.managed_motion_is_current("synthetic-serial", token) is True
    assert (
        entry.runtime_data.session.client.async_start_coverage.await_args.kwargs[
            "require_settings_readback"
        ]
        is True
    )
    assert entry.runtime_data.session.client.async_start_coverage.await_args.kwargs[
        "session_id"
    ].hex == session_id.replace("-", "")

    await entity._commands.async_clean()
    assert manager.control.managed_motion_is_current("synthetic-serial", token) is False
    with pytest.raises(ManagedMotionReplacedError):
        await managed_clean_rooms(entry, ["Study"], token=token, session_id=session_id)


async def test_explicit_vacuum_room_lists_share_the_sequence_limit(hass) -> None:
    entry = _entry()
    floor_plan = entry.runtime_data.session.floor.value
    template = floor_plan.rooms[0]
    rooms = tuple(
        replace(
            template,
            id=f"room-{index}",
            name=f"Room {index}",
            protocol_id=f"protocol-{index}",
            id_wire=f"room-{index}".encode(),
        )
        for index in range(1, MAX_ROOM_SEQUENCE_SIZE + 2)
    )
    entry.runtime_data.session.floor.set(replace(floor_plan, rooms=rooms))
    entity = vacuum.MaticVacuum(entry)
    run = AsyncMock()

    with patch.object(RobotCommands, "async_clean_rooms", run):
        await entity._commands.async_clean(
            [room.id for room in rooms[:MAX_ROOM_SEQUENCE_SIZE]]
        )
        assert len(run.await_args.args[0]) == MAX_ROOM_SEQUENCE_SIZE
        run.reset_mock()
        with pytest.raises(ServiceValidationError) as raised:
            await entity._commands.async_clean([room.id for room in rooms])

    assert raised.value.translation_key == "room_sequence_limit"
    run.assert_not_awaited()


@pytest.mark.parametrize(
    "change",
    [
        "coherence",
        "identity",
        "partition",
        "partition_wire",
        "room_id",
        "room_protocol",
        "room_wire",
        "removed_room",
    ],
)
async def test_managed_clean_rechecks_floor_inside_command_lock(
    hass, change: str
) -> None:
    """A queued native command cannot outlive its exact coherent map."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor_plan = entry.runtime_data.session.floor.value
    assert floor_plan is not None
    motion_token = manager.control.begin_managed_motion("synthetic-serial")
    session_id = "22222222-2222-4222-8222-222222222222"
    command_lock = manager.control.command_lock("synthetic-serial")
    await command_lock.acquire()

    task = asyncio.create_task(
        managed_clean_rooms(
            entry,
            ["Study"],
            token=motion_token,
            session_id=session_id,
            floor_token=plan_floor_token(floor_plan),
        )
    )
    await asyncio.sleep(0)
    if change == "coherence":
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    else:
        if change == "identity":
            updated = replace(floor_plan, mission_id=floor_plan.mission_id + 1)
        elif change == "partition":
            updated = replace(floor_plan, partition_protocol_id="replacement-partition")
        elif change == "partition_wire":
            updated = replace(floor_plan, partition_id_wire=b"replacement-partition")
        elif change == "removed_room":
            updated = replace(floor_plan, rooms=floor_plan.rooms[:1])
        else:
            field, value = {
                "room_id": ("id", "replacement-room"),
                "room_protocol": ("protocol_id", "replacement-room"),
                "room_wire": ("id_wire", b"replacement-room"),
            }[change]
            updated = replace(
                floor_plan,
                rooms=(
                    floor_plan.rooms[0],
                    replace(floor_plan.rooms[1], **{field: value}),
                ),
            )
        entry.runtime_data.session.floor.set(updated)
    command_lock.release()

    with pytest.raises(ServiceValidationError) as excinfo:
        await task
    assert excinfo.value.translation_key == "room_plan_unavailable"
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()


@pytest.mark.parametrize(
    "change", ["refinement", "target_refinement", "vertex_order", "room_order"]
)
async def test_queued_room_clean_uses_fresh_map_after_geometry_update(hass, change):
    """Native room targets survive geometry-only updates while awaiting dispatch."""
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    assert floor is not None
    token = manager.control.begin_managed_motion("synthetic-serial")
    lock = manager.control.command_lock("synthetic-serial")
    await lock.acquire()
    task = asyncio.create_task(
        managed_clean_rooms(
            entry,
            ["Study"],
            token=token,
            session_id="33333333-3333-4333-8333-333333333333",
            floor_token=plan_floor_token(floor),
        )
    )
    await asyncio.sleep(0)
    if change == "room_order":
        updated = replace(floor, rooms=tuple(reversed(floor.rooms)))
    else:
        room_index = 1 if change == "target_refinement" else 0
        room = floor.rooms[room_index]
        boundary = (
            tuple((x + 0.025, y) for x, y in room.boundary)
            if change in {"refinement", "target_refinement"}
            else tuple(reversed(room.boundary))
        )
        updated = replace(
            floor,
            rooms=tuple(
                replace(item, boundary=boundary) if index == room_index else item
                for index, item in enumerate(floor.rooms)
            ),
        )
    entry.runtime_data.session.floor.set(updated)
    lock.release()
    await task
    dispatched = entry.runtime_data.session.client.async_start_coverage.await_args
    assert dispatched.args[0] is updated
    assert dispatched.args[1] == ["protocol-2"]
    assert manager.control.managed_motion_is_current("synthetic-serial", token)


async def test_room_commands_prefer_stable_ids_and_reject_ambiguous_names() -> None:
    entry = _entry()
    floor_plan = entry.runtime_data.session.floor.value
    assert floor_plan is not None
    entry.runtime_data.session.floor.set(
        replace(
            floor_plan,
            rooms=(
                replace(
                    floor_plan.rooms[0],
                    id="stable-bedroom",
                    name="Primary Bedroom",
                ),
                replace(floor_plan.rooms[1], name="stable-bedroom"),
            ),
        )
    )
    entity = vacuum.MaticVacuum(entry)

    await entity._commands.async_clean(["stable-bedroom"])
    call = entry.runtime_data.session.client.async_start_coverage.await_args
    assert call.args[1] == ["protocol-1"]

    entry.runtime_data.session.floor.set(
        replace(
            entry.runtime_data.session.floor.value,
            rooms=(
                replace(floor_plan.rooms[0], name="Bedroom"),
                replace(floor_plan.rooms[1], name="BEDROOM"),
            ),
        )
    )
    with pytest.raises(ServiceValidationError, match="ambiguous room name"):
        await entity._commands.async_clean(["Bedroom"])


async def test_direct_ha_start_claims_exact_session_before_transmission():
    entry = _entry()
    entity = vacuum.MaticVacuum(entry)
    plans = entry.runtime_data.cleaning_plans
    client = entry.runtime_data.session.client
    order = []

    async def claim(_serial, session_id):
        order.append(("claim", session_id))

    async def send(*_args, **kwargs):
        order.append(("send", str(kwargs["session_id"])))

    plans.ledger.native.async_claim_session = AsyncMock(side_effect=claim)
    client.async_start_coverage = AsyncMock(side_effect=send)
    await entity.async_start()
    assert order[0][0] == "claim" and order[1] == ("send", order[0][1])
    plans.ledger.native.async_claim_session = AsyncMock(side_effect=OSError("disk"))
    client.async_start_coverage.reset_mock()
    with pytest.raises(OSError):
        await entity.async_start()
    client.async_start_coverage.assert_not_awaited()


async def test_direct_start_reaches_real_client_with_the_reserved_wire_identity():
    import hashlib

    from custom_components.matic_robot.client import MaticHermesClient
    from custom_components.matic_robot.client.coverage_receipts import (
        native_session_hash,
    )
    from custom_components.matic_robot.client.wire import first_bytes
    from tests.client.test_coverage_receipt_api import FLOOR

    entry = _entry()
    entry.runtime_data.session.floor.set(FLOOR)
    client = MaticHermesClient("192.0.2.1", 16320)
    client._connection._async_send_user_payload = AsyncMock()
    entry.runtime_data.session.client = client
    entity = vacuum.MaticVacuum(entry)
    await entity.async_start()
    claims = entry.runtime_data.cleaning_plans.ledger.native.async_claim_session
    claimed = claims.await_args.args[1]
    payload = client._connection._async_send_user_payload.await_args.args[0]
    coverage = first_bytes(first_bytes(first_bytes(payload, 15), 1), 3)
    assert (
        native_session_hash(first_bytes(coverage, 6))
        == hashlib.sha256(claimed.encode("ascii")).hexdigest()
    )
