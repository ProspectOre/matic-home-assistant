"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

import asyncio
import hashlib
from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from custom_components.matic_robot.client.commands import (
    _wrapped_uuid,
)
from custom_components.matic_robot.client.exceptions import (
    CoverageGuardError,
    CoverageGuardReason,
    MaticError,
)
from custom_components.matic_robot.client.wire import (
    first_bytes as b,
)
from custom_components.matic_robot.client.wire import (
    uuid_string,
)
from tests import mixed_coverage_fakes
from tests.mixed_coverage_fakes import (
    _active_operational_state,
    _settled_operational_state,
    coverage,
    coverage_plan_from_command,
)

mixed_client = mixed_coverage_fakes.mixed_client


async def test_owned_update_sent_once(mixed_client):
    client, _, args = mixed_client
    order = []

    async def checkpoint(identity_hash):
        order.append("checkpoint")

    async def send(_payload, *, command_name):
        order.append(command_name)

    args["checkpoint_initial_session"] = AsyncMock(side_effect=checkpoint)
    client._connection._async_send_user_payload.side_effect = send
    await client.async_start_mixed_coverage(**args)
    assert order == ["checkpoint", "START_COVERAGE", "UPDATE_COVERAGE"]
    assert [
        c.kwargs["command_name"]
        for c in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE", "UPDATE_COVERAGE"]
    args["checkpoint_initial_session"].assert_awaited_once_with(
        hashlib.sha256(
            "33333333-3333-4333-8333-333333333333".encode("ascii")
        ).hexdigest()
    )
    client.async_send_user_command.assert_not_awaited()


async def test_mixed_dispatch_accepts_retained_identity_when_native_task_is_idle(
    mixed_client,
):
    client, identity, args = mixed_client
    baseline = b"completed-session"
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[
            baseline,
            baseline,
            baseline,
            baseline,
            identity,
            identity,
            identity,
            identity,
        ]
    )
    client._async_wait_for_mixed_coverage_readback = AsyncMock()

    await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE", "UPDATE_COVERAGE"]
    assert client.async_get_active_cleaning_session_state.await_count == 2
    client._async_wait_for_mixed_coverage_readback.assert_awaited_once()


@pytest.mark.parametrize("error_codes", [(326,), (900,), (326, 900)])
async def test_mixed_dispatch_preserves_faulted_task_ownership(
    mixed_client, error_codes
):
    client, _, args = mixed_client
    del client.async_get_active_cleaning_session_state
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"retained-native-session"
    )
    client.async_get_state = AsyncMock(
        return_value=replace(_settled_operational_state(), error_codes=error_codes)
    )

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_mixed_coverage(**args)

    assert caught.value.reason is CoverageGuardReason.ACTIVITY_UNAVAILABLE
    client._connection._async_send_user_payload.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
    args["checkpoint_initial_session"].assert_not_awaited()
    args["prepare_stop"].assert_not_awaited()
    args["rollback_stop"].assert_not_awaited()


async def test_mixed_dispatch_allows_warning_after_native_identity_clears(mixed_client):
    client, identity, args = mixed_client
    del client.async_get_active_cleaning_session_state
    # The native identity appears after START, independent of preflight reads.
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=lambda: (
            identity if client._connection._async_send_user_payload.await_count else b""
        )
    )
    settled = replace(_settled_operational_state(), error_codes=(326,))
    active = replace(
        _active_operational_state(error_codes=(326,)), current_area="First"
    )
    client.async_get_state = AsyncMock(
        side_effect=[settled, settled, settled, settled, active, active]
    )
    client._async_wait_for_mixed_coverage_readback = AsyncMock()

    await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE", "UPDATE_COVERAGE"]
    client._async_wait_for_mixed_coverage_readback.assert_awaited_once()
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize(
    "failure", ["unknown_identity", "unknown_activity", "changed_identity"]
)
async def test_mixed_dispatch_rejects_unverified_preflight(mixed_client, failure):
    client, _, args = mixed_client
    if failure == "unknown_identity":
        client.async_get_cleaning_session_identity = AsyncMock(return_value=None)
        reason = CoverageGuardReason.IDENTITY_UNAVAILABLE
    elif failure == "unknown_activity":
        client.async_get_active_cleaning_session_state = AsyncMock(return_value=None)
        reason = CoverageGuardReason.ACTIVITY_UNAVAILABLE
    else:
        client.async_get_cleaning_session_identity = AsyncMock(
            side_effect=[b"", b"replacement-session"]
        )
        reason = CoverageGuardReason.IDENTITY_CHANGED

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_mixed_coverage(**args)

    assert caught.value.reason is reason
    client._connection._async_send_user_payload.assert_not_awaited()


async def test_mixed_dispatch_rejects_cleaning_under_retained_completed_identity(
    mixed_client,
):
    client, _, args = mixed_client
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"completed-session"
    )
    client.async_get_state = AsyncMock(
        return_value=replace(_active_operational_state(), current_area="the First")
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await client.async_start_mixed_coverage(**args)

    assert [
        call.kwargs["command_name"]
        for call in client._connection._async_send_user_payload.await_args_list
    ] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_explicit_session_id_reaches_both_mixed_writes(mixed_client):
    client, _, args = mixed_client
    # Keep this distinct from _deterministic_mixed_commands' fallback UUID so
    # the test fails if async_start_mixed_coverage drops the explicit value.
    session_id = UUID("77777777-7777-4777-8777-777777777777")
    identity = _wrapped_uuid(str(session_id))
    identity_reads = 0

    async def read_explicit_session_identity():
        nonlocal identity_reads
        identity_reads += 1
        return b"" if identity_reads <= 4 else identity

    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=read_explicit_session_identity
    )
    args["session_id"] = session_id

    await client.async_start_mixed_coverage(**args)

    payloads = [
        call.args[0]
        for call in client._connection._async_send_user_payload.await_args_list
    ]
    assert [uuid_string(b(coverage(payload), 6)) for payload in payloads] == [
        str(session_id),
        str(session_id),
    ]
    args["checkpoint_initial_session"].assert_awaited_once_with(
        hashlib.sha256(str(session_id).encode("ascii")).hexdigest()
    )


async def test_owned_update_accepts_observed_mop_goal_normalization(mixed_client):
    client, _, args = mixed_client

    async def normalized_readback(_name):
        update = next(
            call.args[0]
            for call in reversed(
                client._connection._async_send_user_payload.await_args_list
            )
            if call.kwargs["command_name"] == "UPDATE_COVERAGE"
        )
        return coverage_plan_from_command(update, drop_goal_index=-1)

    client.async_get_property.side_effect = normalized_readback
    await client.async_start_mixed_coverage(**args)

    client.async_get_property.assert_awaited_once_with("coverage_plan")
    client.async_send_user_command.assert_not_awaited()


async def test_mixed_update_readback_mismatch_stops_only_owned_session(
    mixed_client, monkeypatch
):
    client, identity, args = mixed_client
    reads = 0

    async def current_identity():
        nonlocal reads
        reads += 1
        return b"" if reads <= 4 else identity

    async def incomplete_readback(_name):
        update = next(
            call.args[0]
            for call in reversed(
                client._connection._async_send_user_payload.await_args_list
            )
            if call.kwargs["command_name"] == "UPDATE_COVERAGE"
        )
        return coverage_plan_from_command(update, drop_goal_index=-2)

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands._MIXED_COVERAGE_READBACK_TIMEOUT",
        0.01,
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_property.side_effect = incomplete_readback

    with pytest.raises(
        MaticError, match="Mixed coverage readback verification timed out"
    ):
        await client.async_start_mixed_coverage(**args)

    args["prepare_stop"].assert_awaited_once()
    client.async_send_user_command.assert_awaited_once()


async def test_mixed_update_waits_for_matching_readback(mixed_client, monkeypatch):
    client, identity, args = mixed_client
    reads = 0
    readback_count = 0

    async def current_identity():
        nonlocal reads
        reads += 1
        return b"" if reads <= 4 else identity

    async def changing_readback(_name):
        nonlocal readback_count
        readback_count += 1
        update = next(
            call.args[0]
            for call in reversed(
                client._connection._async_send_user_payload.await_args_list
            )
            if call.kwargs["command_name"] == "UPDATE_COVERAGE"
        )
        return coverage_plan_from_command(
            update, drop_goal_index=-2 if readback_count == 1 else None
        )

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.asyncio.sleep",
        AsyncMock(),
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_property.side_effect = changing_readback
    await client.async_start_mixed_coverage(**args)

    assert client.async_get_property.await_count == 2
    client.async_send_user_command.assert_not_awaited()


async def test_mixed_update_malformed_readback_fails_closed(mixed_client, monkeypatch):
    client, identity, args = mixed_client
    reads = 0

    async def current_identity():
        nonlocal reads
        reads += 1
        return b"" if reads <= 4 else identity

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands._MIXED_COVERAGE_READBACK_TIMEOUT",
        0.01,
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_property.side_effect = None
    client.async_get_property.return_value = b""

    with pytest.raises(
        MaticError, match="Mixed coverage readback verification timed out"
    ):
        await client.async_start_mixed_coverage(**args)

    client.async_send_user_command.assert_awaited_once()


async def test_mixed_update_readback_request_is_bounded(mixed_client, monkeypatch):
    client, identity, args = mixed_client
    reads = 0
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands._MIXED_COVERAGE_READBACK_TIMEOUT",
        0.001,
    )

    async def current_identity():
        nonlocal reads
        reads += 1
        return b"" if reads <= 4 else identity

    async def stalled_readback(_name):
        await asyncio.Event().wait()

    client.async_get_cleaning_session_identity = AsyncMock(side_effect=current_identity)
    client.async_get_property.side_effect = stalled_readback
    with pytest.raises(
        MaticError, match="Mixed coverage readback verification timed out"
    ):
        await client.async_start_mixed_coverage(**args)

    args["prepare_stop"].assert_awaited_once()
    client.async_send_user_command.assert_awaited_once()


async def test_mixed_update_does_not_stop_replacement_after_stale_readback(
    mixed_client, monkeypatch
):
    client, identity, args = mixed_client
    replacement = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    identities = iter(
        [
            b"",
            b"",
            b"",
            b"",
            identity,
            identity,
            identity,
            identity,
            replacement,
            replacement,
        ]
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=identities)
    client.async_get_property.side_effect = lambda _name: coverage_plan_from_command(
        next(
            call.args[0]
            for call in reversed(
                client._connection._async_send_user_payload.await_args_list
            )
            if call.kwargs["command_name"] == "UPDATE_COVERAGE"
        ),
        drop_goal_index=-2,
    )

    with pytest.raises(MaticError, match="changed during coverage readback"):
        await client.async_start_mixed_coverage(**args)

    args["prepare_stop"].assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()


async def test_mixed_update_does_not_stop_replacement_during_readback(
    mixed_client,
):
    client, identity, args = mixed_client
    replacement = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    reads = iter(
        [
            b"",
            b"",
            b"",
            b"",
            identity,
            identity,
            identity,
            identity,
            replacement,
            replacement,
        ]
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=reads)

    with pytest.raises(MaticError, match="changed during coverage readback"):
        await client.async_start_mixed_coverage(**args)

    args["prepare_stop"].assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
