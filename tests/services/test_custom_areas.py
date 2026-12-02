"""Custom-area geometry, map changes and motion admission."""

import asyncio
from copy import deepcopy
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
)
from custom_components.matic_robot.client.exceptions import (
    MaticError,
)
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
)
from custom_components.matic_robot.service_plans import (
    plan_cadence_bindings,
)
from custom_components.matic_robot.service_schemas import (
    CLEAN_AREA_SERVICE_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_binding,
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)
from tests.session_fakes import robot_client


async def test_clean_area_uses_only_private_saved_geometry(hass) -> None:
    manager = memory_manager(hass)
    managed_token = manager.control.begin_managed_motion("serial")
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "litter_box",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Litter box",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor_plan),
        },
    )
    services = await registered_services(hass, manager)
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            cleaning_mode=CleaningMode.MOP,
            coverage_setting=CoverageSetting.OPTIMAL,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    context = ("vacuum.test", entry, "serial", {"office": "Office"})
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "area": "Litter box",
                "coverage_setting": "heavy_duty",
            }
        ),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        result = await registered_handler(services, "clean_area")(call)

    assert result is None
    assert call.data["area"] == "Litter box"
    assert "circles" not in call.data
    assert manager.control.managed_motion_is_current("serial", managed_token) is False
    client.async_start_custom_coverage.assert_awaited_once_with(
        floor_plan,
        [(1.0, 2.0, 0.35)],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.HEAVY_DUTY,
    )
    session.heartbeat.async_request_refresh.assert_awaited_once()


async def test_custom_area_native_completion_does_not_advance_shared_cadence(
    hass,
) -> None:
    """A room-like native record cannot credit cadence for an area command."""
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            cleaning_mode=CleaningMode.MOP,
            coverage_setting=CoverageSetting.HEAVY_DUTY,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    _, identities = plan_cadence_bindings(entry)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {
                        "scope": "shared",
                        "mop_every_n": 2,
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "quick",
                    },
                }
            ],
        },
        floor_token=plan_floor_token(floor_plan),
        room_identities=identities,
    )
    shared_progress = manager.repository.robot("serial")["shared_room_cadence"][
        room.id
    ]["progress"]
    shared_progress.update(mop=1, coverage=1)
    progress_before = deepcopy(shared_progress)

    await manager.catalog.async_save_area(
        "serial",
        "office-area",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Office area",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor_plan),
        },
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA(
            {"entity_id": ["vacuum.test"], "area": "Office area"}
        ),
    )
    context = ("vacuum.test", entry, "serial", {room.id: room.name})
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        await registered_handler(services, "clean_area")(call)

    client.async_start_custom_coverage.assert_awaited_once_with(
        floor_plan,
        [(1.0, 2.0, 0.35)],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.OPTIMAL,
    )
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is False

    # A synthetic native session can report the mapped room as completed. The
    # importer records the opportunity, but without a managed dispatch marker
    # it must not treat that evidence as shared-schedule completion.
    ended_at = dt_util.utcnow().isoformat()
    native_record = CleaningSessionRecord(
        b"synthetic-area-completion",
        CleaningSession(
            (dt_util.utcnow() - timedelta(seconds=30)).isoformat(),
            ended_at,
            30,
            (room.name,),
            ((room.name, 30),),
            True,
            completed_rooms=(room.name,),
        ),
    )
    assert await manager.ledger.native.async_import_history(
        "serial", floor_plan, (native_record,)
    )
    assert (
        manager.repository.robot("serial")["rooms"][room.id]["last_opportunity"]
        == ended_at
    )
    assert (
        manager.repository.robot("serial")["shared_room_cadence"][room.id]["progress"]
        == progress_before
    )


@pytest.mark.parametrize(
    "mismatch", ["legacy", "invalid", "mission", "partition", "geometry"]
)
async def test_clean_area_blocks_every_stale_map_binding_before_robot_command(
    hass, mismatch
) -> None:
    manager = memory_manager(hass)
    saved_floor_plan = area_floor_plan()
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Litter box",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": area_binding(saved_floor_plan),
    }
    if mismatch == "legacy":
        area.pop("schema_version")
        area.pop("map_binding")
        live_floor_plan = saved_floor_plan
    elif mismatch == "invalid":
        area["schema_version"] = AREA_SCHEMA_VERSION + 1
        live_floor_plan = saved_floor_plan
    elif mismatch == "mission":
        live_floor_plan = area_floor_plan(mission_id=43)
    elif mismatch == "partition":
        live_floor_plan = area_floor_plan(partition_id="new-partition")
        # A changed partition with identical geometry preserves coordinates.
        # Keep this blocked-command case spatially different as well.
        room = live_floor_plan.rooms[0]
        live_floor_plan = replace(
            live_floor_plan,
            rooms=(replace(room, boundary=((0.05, 0), *room.boundary[1:])),),
        )
    else:
        # The wall moves into the area's neighbourhood.
        boundary = ((0.5, 0), (4, 0), (4, 4), (0.5, 4))
        live_floor_plan = replace(
            saved_floor_plan,
            rooms=(replace(saved_floor_plan.rooms[0], boundary=boundary),),
        )
    await manager.catalog.async_save_area("serial", "litter_box", area)
    managed_token = manager.control.begin_managed_motion("serial")
    services = await registered_services(hass, manager)
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=live_floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "area": "Litter box"}),
    )

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
        ),
        pytest.raises(ServiceValidationError) as stale,
    ):
        await registered_handler(services, "clean_area")(call)

    assert stale.value.translation_key == "area_map_changed"
    assert manager.control.managed_motion_is_current("serial", managed_token) is True
    client.async_start_custom_coverage.assert_not_awaited()

    session.heartbeat.async_request_refresh.assert_not_awaited()


async def test_clean_area_rechecks_floor_plan_after_motion_lock_wait(hass) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "litter_box",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Litter box",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor_plan),
        },
    )
    managed_token = manager.control.begin_managed_motion("serial")
    services = await registered_services(hass, manager)
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "area": "Litter box"}),
    )
    lock = manager.control.command_lock("serial")
    await lock.acquire()
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        await asyncio.sleep(0)
        session.floor.value = area_floor_plan(mission_id=43)
        lock.release()
        with pytest.raises(ServiceValidationError) as stale:
            await task

    assert stale.value.translation_key == "area_map_changed"
    assert manager.control.managed_motion_is_current("serial", managed_token) is True
    client.async_start_custom_coverage.assert_not_awaited()

    session.floor.value = floor_plan
    lock = manager.control.command_lock("serial")
    await lock.acquire()
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        await asyncio.sleep(0)
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
        lock.release()
        with pytest.raises(ServiceValidationError) as transitioning:
            await task

    assert transitioning.value.translation_key == "room_plan_unavailable"
    assert manager.control.managed_motion_is_current("serial", managed_token) is True
    client.async_start_custom_coverage.assert_not_awaited()

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
    replace_started = asyncio.Event()
    release_replace = asyncio.Event()
    original_persist = manager.control.async_persist_reconciliation_removal

    async def delayed_persist(serial_number: str, removed: bool) -> None:
        replace_started.set()
        await release_replace.wait()
        await original_persist(serial_number, removed)

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
        ),
        patch.object(
            manager.control,
            "async_persist_reconciliation_removal",
            side_effect=delayed_persist,
        ),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        await replace_started.wait()
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
        release_replace.set()
        with pytest.raises(ServiceValidationError) as changed_during_replace:
            await task

    assert changed_during_replace.value.translation_key == "room_plan_unavailable"
    assert manager.control.managed_motion_is_current("serial", managed_token) is False
    client.async_start_custom_coverage.assert_not_awaited()

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
    managed_token = manager.control.begin_managed_motion("serial")
    lock = manager.control.command_lock("serial")
    await lock.acquire()
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        await asyncio.sleep(0)
        await manager.catalog.async_delete_area("serial", "litter_box")
        lock.release()
        with pytest.raises(ServiceValidationError) as deleted:
            await task

    assert deleted.value.translation_key == "unknown_area"
    assert manager.control.managed_motion_is_current("serial", managed_token) is True


async def test_clean_area_rechecks_stop_fence_after_motion_lock_wait(hass) -> None:
    """A STOP queued first fences a custom-area clean waiting on its lock."""
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "litter_box",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Litter box",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor_plan),
        },
    )
    managed_token = manager.control.begin_managed_motion("serial")
    services = await registered_services(hass, manager)
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    session.client = client
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "area": "Litter box"}),
    )
    lock = manager.control.command_lock("serial")
    await lock.acquire()
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        await asyncio.sleep(0)
        manager.control.mark_stop_pending("serial")
        lock.release()
        with pytest.raises(ServiceValidationError) as blocked:
            await task

    assert blocked.value.translation_key == "robot_stop_pending"
    assert manager.control.managed_motion_is_current("serial", managed_token) is True
    client.async_start_custom_coverage.assert_not_awaited()
    session.heartbeat.async_request_refresh.assert_not_awaited()


async def test_after_room_stop_supersedes_custom_area_queued_for_command_lock(
    hass,
) -> None:
    """A custom-area request queued before graceful Stop cannot replace its run."""
    manager = memory_manager(hass)
    floor = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "litter_box",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Litter box",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor),
        },
    )
    room = CleaningRoom("room-2", "Study", "vacuum", "quick")
    managed_token = manager.control.begin_managed_motion("serial")
    await manager.ledger.async_begin_run(
        "serial",
        "plan",
        "run-id",
        1,
        trigger="user",
        service="run_selected_plan",
        finish_current_room=True,
        finish_current_room_threshold=0,
    )
    await manager.ledger.async_mark_started("serial", "plan", room, run_id="run-id")
    plan_lock = manager.control.lock("serial")
    await plan_lock.acquire()
    command_lock = manager.control.command_lock("serial")
    await command_lock.acquire()
    services = await registered_services(hass, manager)
    client = robot_client(
        async_start_custom_coverage=AsyncMock(),
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
    )
    session = service_session(floor_plan=floor, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "area": "Litter box"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
    ):
        task = asyncio.create_task(registered_handler(services, "clean_area")(call))
        try:
            for _ in range(30):
                waiters = getattr(command_lock, "_waiters", None)
                if waiters is not None and any(not waiter.done() for waiter in waiters):
                    break
                await asyncio.sleep(0)
            else:
                pytest.fail("Custom-area clean never queued for the command lock")

            decision = manager.control.request_stop("serial")
            assert decision.behavior == "after_room"
            assert manager.control.finish_room_event("serial").is_set()
            assert not manager.control.cancellation_event("serial").is_set()

            command_lock.release()
            with pytest.raises(ServiceValidationError, match="superseded"):
                await task

            assert manager.control.managed_motion_is_current("serial", managed_token)
            client.async_start_custom_coverage.assert_not_awaited()
            session.heartbeat.async_request_refresh.assert_not_awaited()
        finally:
            if command_lock.locked():
                command_lock.release()
            if plan_lock.locked():
                plan_lock.release()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)


async def test_clean_area_translates_client_failure_without_protocol_details(
    hass,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "litter_box",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Litter box",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": area_binding(floor_plan),
        },
    )
    client = robot_client(
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
        async_start_custom_coverage=AsyncMock(
            side_effect=MaticError("synthetic protocol detail")
        ),
    )
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=client,
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_area",
        CLEAN_AREA_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "area": "Litter box"}),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {"office": "Office"}),
        ),
        pytest.raises(ServiceValidationError) as failure,
    ):
        await registered_handler(services, "clean_area")(call)

    assert failure.value.translation_key == "robot_command_failed"
    assert "protocol detail" not in str(failure.value)
    session.heartbeat.async_request_refresh.assert_not_awaited()
