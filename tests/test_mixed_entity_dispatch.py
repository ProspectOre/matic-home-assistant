"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

import hashlib
from itertools import product
from unittest.mock import ANY, AsyncMock, Mock
from uuid import UUID

import pytest

from custom_components.matic_robot import robot_commands
from custom_components.matic_robot.client.commands import (
    CleaningMode as Mode,
)
from custom_components.matic_robot.client.commands import (
    CoverageSetting as Setting,
)
from custom_components.matic_robot.client.commands import (
    _wrapped_uuid,
)
from custom_components.matic_robot.client.exceptions import (
    MaticError,
)
from custom_components.matic_robot.client.models import FloorPlan
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
)
from tests import mixed_coverage_fakes
from tests.mixed_coverage_fakes import (
    PARTITION,
)
from tests.plans.fakes import memory_manager, recovery_record
from tests.session_fakes import FakeRobot, managed_clean_rooms

mixed_client = mixed_coverage_fakes.mixed_client


@pytest.mark.parametrize(
    "failure",
    [
        None,
        "transport",
        "stop",
        "replacement",
        "cancelled",
        "prepare_error",
        "rollback",
        "transmitted_stop",
    ],
)
async def test_entity_mixed_dispatch_guards(hass, failure, monkeypatch):
    from homeassistant.exceptions import HomeAssistantError

    from tests.entity_test_support import _entry

    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    token = manager.control.begin_managed_motion("synthetic-serial")

    async def send(*args, **kwargs):
        kwargs["require_owned"]()
        if failure == "transport":
            await kwargs["prepare_stop"]()
            raise MaticError("unavailable")
        if failure == "stop":
            assert (
                manager.control.request_stop("synthetic-serial").behavior
                == "after_room"
            )
        if failure == "replacement":
            manager.control.replace_managed_motion("synthetic-serial")
        if failure == "cancelled":
            manager.control.cancellation_event("synthetic-serial").set()
        if failure == "prepare_error":
            await kwargs["prepare_stop"]()
        if failure == "rollback":
            await kwargs["prepare_stop"]()
            await kwargs["rollback_stop"]()
        if failure == "transmitted_stop":
            await kwargs["prepare_stop"]()
            kwargs["on_recovery_stop_transmitted"]()
            raise MaticError("update failed after recovery STOP")
        kwargs["require_current"]()

    client = entry.runtime_data.session.client
    client.async_start_mixed_coverage = AsyncMock(side_effect=send)
    dock = Mock()
    monkeypatch.setattr(robot_commands, "schedule_dock_after_stop", dock)

    def clean():
        return managed_clean_rooms(
            entry,
            ["Kitchen", "Study"],
            {
                "ordered": True,
                "room_coverage": ["quick", "standard"],
                "room_modes": ["vacuum", "mop"],
            },
            token=token,
            session_id="33333333-3333-4333-8333-333333333333",
        )

    if failure in {"prepare_error", "rollback"}:
        manager.control.async_mark_stop_pending = AsyncMock(
            side_effect=OSError("synthetic stop-fence persistence failure")
            if failure == "prepare_error"
            else None
        )
        manager.control.async_clear_stop_pending = AsyncMock()
    if failure in {
        "transport",
        "replacement",
        "cancelled",
        "prepare_error",
        "transmitted_stop",
    }:
        with pytest.raises((HomeAssistantError, MaticError, OSError)):
            await clean()
    else:
        if failure == "stop":
            manager.repository.robot("synthetic-serial")["plans"]["test"] = {
                "finish_current_room": True,
                "finish_current_room_threshold": 50,
            }
            manager.repository.robot("synthetic-serial")["active_plan"] = {
                "plan_id": "test",
                "room_id": "Kitchen",
            }
            await manager.control.lock("synthetic-serial").acquire()
        try:
            await clean()
        finally:
            if failure == "stop":
                manager.control.lock("synthetic-serial").release()
    client.async_start_coverage.assert_not_awaited()
    client.async_start_mixed_coverage.assert_awaited_once()
    if failure == "prepare_error":
        manager.control.async_clear_stop_pending.assert_awaited_once_with(
            "synthetic-serial", run_id=None
        )
    if failure == "rollback":
        manager.control.async_mark_stop_pending.assert_awaited_once_with(
            "synthetic-serial", run_id=None
        )
        manager.control.async_clear_stop_pending.assert_awaited_once_with(
            "synthetic-serial", run_id=None
        )
    if failure == "transmitted_stop":
        dock.assert_called_once_with(*[ANY] * 3, "synthetic-serial", ANY, run_id=None)


async def test_managed_vacuum_supplies_mixed_session_checkpoint(hass):
    from tests.entity_test_support import _entry

    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    await manager.ledger.async_begin_run(
        "synthetic-serial",
        "plan",
        "run",
        2,
        trigger="user",
        service="run_selected_plan",
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "synthetic-serial",
        "run",
        {
            "version": 1,
            "phase": "dispatching",
            "mixed_settings": True,
            "leg_index": 0,
        },
    )
    token = manager.control.begin_managed_motion("synthetic-serial")
    session_id = UUID("33333333-3333-4333-8333-333333333333")
    session_hash = hashlib.sha256(str(session_id).encode("ascii")).hexdigest()

    async def checkpoint(_floor, _rooms, _settings, _modes, **kwargs):
        await kwargs["checkpoint_initial_session"](session_hash)

    client = entry.runtime_data.session.client
    client.async_start_mixed_coverage = AsyncMock(side_effect=checkpoint)
    await managed_clean_rooms(
        entry,
        ["Kitchen", "Study"],
        {
            "ordered": True,
            "room_coverage": ["quick", "standard"],
            "room_modes": ["vacuum", "mop"],
        },
        token=token,
        session_id=str(session_id),
    )

    client.async_start_mixed_coverage.assert_awaited_once()
    assert (
        client.async_start_mixed_coverage.await_args.kwargs["session_id"] == session_id
    )

    assert (
        recovery_record(manager, "synthetic-serial")["recovery_checkpoint"][
            "mixed_initial_session_hash"
        ]
        == session_hash
    )


@pytest.mark.parametrize(
    "extra",
    [
        {"room_coverage": "quick"},
        {"room_modes": ["bad"]},
        {"room_coverage": ["quick", "standard"], "room_modes": ["vacuum", "mop"]},
    ],
)
async def test_entity_rejects_unowned_or_invalid_mixed_parameters(hass, extra):
    from homeassistant.exceptions import ServiceValidationError

    from custom_components.matic_robot.plans import CleaningPlanManager
    from tests.entity_test_support import _entry

    entry = _entry()
    entry.runtime_data.cleaning_plans = CleaningPlanManager(hass)
    with pytest.raises(ServiceValidationError):
        await managed_clean_rooms(
            entry, ["Kitchen", "Study"], extra, token=None, session_id=None
        )


@pytest.mark.parametrize(
    "mode1,mode2,setting1,setting2", list(product(Mode, Mode, Setting, Setting))
)
async def test_runner_passes_each_rooms_mode_and_setting(
    hass, mode1, mode2, setting1, setting2
):
    robot = FakeRobot()

    from custom_components.matic_robot.managed_dispatch import (
        async_dispatch_leg_command,
    )

    rooms = [
        CleaningRoom("one", "One", mode1.value, setting1.value),
        CleaningRoom("two", "Two", mode2.value, setting2.value),
    ]
    await async_dispatch_leg_command(
        robot.port(session_identity=robot.accepting), rooms, 1, floor_token="floor"
    )
    [command] = robot.started
    assert command.rooms == ("one", "two")
    assert command.ordered is True
    assert command.cleaning_mode == mode1.value
    assert command.coverage == setting1.value
    effective_settings = {
        (mode, Setting.STANDARD if mode is Mode.MOP else setting)
        for mode, setting in ((mode1, setting1), (mode2, setting2))
    }
    if len(effective_settings) == 1:
        assert command.room_modes is None
        assert command.room_coverage is None
    else:
        assert command.room_modes == (mode1.value, mode2.value)
        assert command.room_coverage == (setting1.value, setting2.value)


@pytest.mark.parametrize(
    "failure", ["replacement", "map", "update", "stop", "recovery_unknown"]
)
async def test_failed_update_cannot_replay_or_stop_replacement(mixed_client, failure):
    client, identity, args = mixed_client
    other = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    if failure == "replacement":
        client.async_get_cleaning_session_identity = AsyncMock(
            side_effect=[b"", b"", b"", b"", other, other]
        )
    elif failure == "map":
        client.async_get_floor_plan = AsyncMock(
            return_value=FloorPlan(99, PARTITION, b"partition", ())
        )
        client.async_get_cleaning_session_identity = AsyncMock(
            side_effect=[b"", b"", b"", b"", identity, identity, identity]
        )
    elif failure in ("update", "recovery_unknown"):
        client._connection._async_send_user_payload.side_effect = [
            None,
            MaticError("update failed"),
        ]
        client.async_get_cleaning_session_identity = AsyncMock(
            side_effect=[
                b"",
                b"",
                b"",
                b"",
                identity,
                identity,
                identity,
                identity if failure == "update" else None,
                identity,
            ]
        )
    else:
        args["require_current"].side_effect = [
            None,
            None,
            None,
            MaticError("stop"),
        ]
        client.async_get_cleaning_session_identity = AsyncMock(
            side_effect=[b"", b"", b"", b"", identity, identity]
        )
    with pytest.raises(MaticError):
        await client.async_start_mixed_coverage(**args)
    assert client._connection._async_send_user_payload.await_count <= 2
    assert client.async_send_user_command.await_count == (
        0 if failure in ("replacement", "recovery_unknown") else 1
    )
