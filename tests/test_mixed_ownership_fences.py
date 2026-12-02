"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.matic_robot.client.commands import (
    _wrapped_uuid,
)
from custom_components.matic_robot.client.exceptions import (
    CoverageGuardError,
    MaticError,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests import mixed_coverage_fakes
from tests.mixed_coverage_fakes import (
    PARTITION,
    ROOMS,
    _active_operational_state,
)

mixed_client = mixed_coverage_fakes.mixed_client


async def test_mixed_start_checkpoint_failure_prevents_initial_write(mixed_client):
    client, _, args = mixed_client
    args["checkpoint_initial_session"].side_effect = OSError("storage unavailable")
    with pytest.raises(OSError, match="storage unavailable"):
        await client.async_start_mixed_coverage(**args)
    client._connection._async_send_user_payload.assert_not_awaited()


@pytest.mark.parametrize("change", ["active", "identity", "unavailable", "cancel"])
async def test_checkpoint_overlap_revokes_mixed_start_before_any_command(
    mixed_client, change
):
    client, _, args = mixed_client
    started = asyncio.Event()
    release = asyncio.Event()
    identity = b"original-idle-session"
    active = False

    async def checkpoint(_identity_hash):
        started.set()
        await release.wait()

    args["checkpoint_initial_session"] = checkpoint
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=lambda: identity)
    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=lambda: active
    )
    pending = asyncio.create_task(client.async_start_mixed_coverage(**args))
    await started.wait()
    if change == "active":
        active = True
    elif change == "identity":
        identity = b"external-replacement-session"
    elif change == "unavailable":
        active = None
    else:
        pending.cancel()
    release.set()
    with pytest.raises(
        asyncio.CancelledError if change == "cancel" else CoverageGuardError
    ):
        await pending
    client._connection._async_send_user_payload.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
    args["prepare_stop"].assert_not_awaited()
    args["rollback_stop"].assert_not_awaited()


async def test_mixed_wait_normalizes_room_spacing(mixed_client):
    client, _, args = mixed_client
    args["first_room_name"] = " Living   Room "
    client.async_get_state.return_value = replace(
        _active_operational_state(), current_area="The Living Room"
    )

    await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE", "UPDATE_COVERAGE"]


async def test_room_transition_before_update_stops_without_updating(mixed_client):
    client, identity, args = mixed_client
    reads = 0

    async def current_identity():
        nonlocal reads
        reads += 1
        return b"" if reads <= 4 else identity

    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_state = AsyncMock(
        side_effect=[
            replace(_active_operational_state(), current_area="First"),
            replace(_active_operational_state(), current_area="Second"),
        ]
    )

    with pytest.raises(MaticError, match="First room changed"):
        await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE"]
    args["prepare_stop"].assert_awaited_once()
    client.async_send_user_command.assert_awaited_once()


async def test_replaced_mission_during_state_read_is_not_updated_or_stopped(
    mixed_client,
):
    client, identity, args = mixed_client
    replacement = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    current = {"identity": b""}
    identity_reads = 0

    async def current_identity():
        nonlocal identity_reads
        identity_reads += 1
        return current["identity"]

    async def read_state():
        # The first read is the wait for the generated mission. Replace it on
        # the later pre-update read, after the preceding identity check passed.
        if identity_reads >= 6:
            current["identity"] = replacement
        return replace(_active_operational_state(), current_area="First")

    async def send(payload, *, command_name):
        if command_name == "START_COVERAGE":
            current["identity"] = identity

    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_state = AsyncMock(side_effect=read_state)
    client._connection._async_send_user_payload.side_effect = send

    with pytest.raises(
        MaticError, match="Native mission changed before coverage update"
    ):
        await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE"]
    args["prepare_stop"].assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()


async def test_replacement_during_stop_fence_persistence_is_not_stopped(mixed_client):
    client, identity, args = mixed_client
    other = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    client.async_get_floor_plan = AsyncMock(
        return_value=FloorPlan(99, PARTITION, b"changed", ())
    )
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"", b"", b"", b"", identity, identity, other]
    )
    with pytest.raises(MaticError, match="Room map changed"):
        await client.async_start_mixed_coverage(**args)
    args["prepare_stop"].assert_awaited_once()
    args["rollback_stop"].assert_awaited_once()
    client.async_send_user_command.assert_not_awaited()


async def test_active_native_mission_rejects_initial_write(mixed_client):
    client, identity, args = mixed_client
    client.async_get_cleaning_session_identity = AsyncMock(return_value=identity)
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    with pytest.raises(MaticError):
        await client.async_start_mixed_coverage(**args)
    client._connection._async_send_user_payload.assert_not_awaited()


@pytest.mark.parametrize("after_write", [False, True])
async def test_identity_rechecked_around_update(mixed_client, after_write):
    client, identity, args = mixed_client
    other = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    reads = (
        [b"", b"", b"", b"", identity, identity, identity, other, other]
        if after_write
        else [b"", b"", b"", b"", identity, other, other]
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=reads)
    with pytest.raises(MaticError, match="Native mission changed"):
        await client.async_start_mixed_coverage(**args)
    assert client._connection._async_send_user_payload.await_count == (
        2 if after_write else 1
    )
    client.async_send_user_command.assert_not_awaited()


async def test_start_timeout_and_failed_recovery_never_update(
    mixed_client, monkeypatch
):
    client, _, args = mixed_client
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"", b"", b"", b"", b"", MaticError("offline")]
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.asyncio.sleep",
        AsyncMock(side_effect=TimeoutError),
    )
    with pytest.raises(TimeoutError):
        await client.async_start_mixed_coverage(**args)
    assert client._connection._async_send_user_payload.await_count == 1
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("rollback_fails", [False, True])
async def test_pre_send_recovery_stop_failure_rolls_back_its_fence(
    mixed_client, rollback_fails
):
    client, identity, args = mixed_client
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
            identity,
            identity,
        ]
    )
    client.async_send_user_command.side_effect = MaticError("STOP rejected")
    if rollback_fails:
        args["rollback_stop"].side_effect = MaticError("storage unavailable")

    with pytest.raises(MaticError, match="update failed"):
        await client.async_start_mixed_coverage(**args)

    client.async_send_user_command.assert_awaited_once()
    args["prepare_stop"].assert_awaited_once()
    args["rollback_stop"].assert_awaited_once()


@pytest.mark.parametrize(
    ("stop_error", "expected_error"),
    [
        (MaticError("STOP response lost"), MaticError),
        (asyncio.CancelledError(), asyncio.CancelledError),
    ],
)
async def test_ambiguous_recovery_stop_keeps_its_fence(
    mixed_client, stop_error, expected_error
):
    client, identity, args = mixed_client
    args["on_recovery_stop_transmitted"] = Mock()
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
            identity,
            identity,
        ]
    )

    async def fail_after_transmission_starts(command, *, on_transmitted=None):
        assert command.name == "STOP"
        assert on_transmitted is not None
        on_transmitted()
        on_transmitted()
        raise stop_error

    client.async_send_user_command.side_effect = fail_after_transmission_starts
    with pytest.raises(expected_error):
        await client.async_start_mixed_coverage(**args)

    args["prepare_stop"].assert_awaited_once()
    args["rollback_stop"].assert_not_awaited()
    args["on_recovery_stop_transmitted"].assert_called_once_with()


async def test_recovery_stop_ack_schedules_settlement_before_dispatch_error(
    mixed_client,
):
    client, identity, args = mixed_client
    args["on_recovery_stop_transmitted"] = Mock()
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
            identity,
            identity,
        ]
    )

    async def stop_acknowledged(command, *, on_transmitted=None):
        assert command.name == "STOP"
        assert on_transmitted is not None
        on_transmitted()

    client.async_send_user_command.side_effect = stop_acknowledged
    with pytest.raises(MaticError, match="update failed"):
        await client.async_start_mixed_coverage(**args)

    args["on_recovery_stop_transmitted"].assert_called_once_with()
    args["rollback_stop"].assert_not_awaited()


@pytest.mark.parametrize("key", ["_region_settings", "_region_modes"])
def test_mismatched_per_room_encoder_options(key):
    from custom_components.matic_robot.client.commands import encode_coverage_command

    with pytest.raises(ValueError, match="per region"):
        encode_coverage_command(
            mission_id=42, partition_id=PARTITION, region_ids=ROOMS, **{key: []}
        )
