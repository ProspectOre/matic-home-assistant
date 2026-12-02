"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

from collections import Counter
from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.commands import (
    CleaningMode as Mode,
)
from custom_components.matic_robot.client.commands import (
    CoverageSetting as Setting,
)
from custom_components.matic_robot.client.coverage_goals import (
    coverage_command_goal_signatures,
    coverage_plan_goal_signatures,
    coverage_readback_matches,
)
from custom_components.matic_robot.client.exceptions import (
    MaticError,
)
from custom_components.matic_robot.client.models import FloorPlan
from custom_components.matic_robot.client.wire import (
    first_bytes as b,
)
from custom_components.matic_robot.client.wire import (
    uuid_string,
)
from tests.mixed_coverage_fakes import (
    OFFICIAL_MOP,
    PARTITION,
    ROOMS,
    _active_operational_state,
    _normal_coverage_fixture,
    _plan_for_signatures,
    _session_identity,
    _settled_operational_state,
    coverage,
    coverage_plan_from_command,
)
from tests.wire_builders import _varint_field


@pytest.mark.parametrize("error_codes", [(), (900,)])
async def test_normal_coverage_readback_requires_exact_retained_goals(error_codes):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID("33333333-3333-4333-8333-333333333333")
    identity = _session_identity(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[identity, identity, identity]
    )
    client.async_get_state = AsyncMock(
        return_value=_active_operational_state(error_codes=error_codes)
    )
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )
    client.async_get_floor_plan = AsyncMock(return_value=floor)

    await client._async_wait_for_coverage_readback(
        Counter(coverage_command_goal_signatures(payload)),
        floor,
        pre_dispatch_identity=b"prior-session",
        expected_session_id=str(session_id),
    )

    assert client.async_get_cleaning_session_identity.await_count == 3
    assert client.async_get_state.await_count == 3
    client.async_get_floor_plan.assert_awaited_once()


@pytest.mark.parametrize("mode", (Mode.MOP, Mode.BOTH))
async def test_normal_start_accepts_only_the_observed_mop_goal_omission(
    mode, monkeypatch
):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture(mode)
    session_id = UUID("33333333-3333-4333-8333-333333333333")
    identity = _session_identity(session_id)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.uuid4", lambda: session_id
    )
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"", b"", identity, identity, identity]
    )
    client.async_get_state = AsyncMock(
        side_effect=[
            _settled_operational_state(),
            _active_operational_state(),
            _active_operational_state(),
            _active_operational_state(),
        ]
    )
    client._connection._async_send_user_payload = AsyncMock()
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload, drop_goal_index=-1)
    )
    client.async_get_floor_plan = AsyncMock(return_value=floor)

    await client.async_start_coverage(
        floor,
        ROOMS[:1],
        cleaning_mode=mode,
        coverage_setting=Setting.QUICK,
        require_settings_readback=True,
    )

    client._connection._async_send_user_payload.assert_awaited_once()
    assert uuid_string(
        b(coverage(client._connection._async_send_user_payload.await_args.args[0]), 6)
    ) == str(session_id)
    client.async_get_floor_plan.assert_awaited_once()


@pytest.mark.parametrize(
    "mode,corruption",
    (
        (Mode.MOP, "missing_mop_sibling"),
        (Mode.BOTH, "missing_vacuum_goal"),
        (Mode.MOP, "changed_setting"),
        (Mode.MOP, "extra_goal"),
    ),
)
async def test_normal_start_fails_closed_on_other_readback_changes(
    mode, corruption, monkeypatch
):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture(mode)
    expected = list(coverage_command_goal_signatures(payload))
    actual = expected.copy()
    if corruption == "missing_mop_sibling":
        actual.remove(next(goal for goal in actual if goal[2:] == (0, 1, 0)))
    elif corruption == "missing_vacuum_goal":
        actual.remove(next(goal for goal in actual if goal[2:4] == (0, 0)))
    elif corruption == "changed_setting":
        index = next(i for i, goal in enumerate(actual) if goal[3:] == (1, 2))
        goal = actual[index]
        actual[index] = (goal[0], goal[1] + 1, *goal[2:])
    else:
        actual.append(actual[0])

    session_id = UUID("33333333-3333-4333-8333-333333333333")
    identity = _session_identity(session_id)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.uuid4", lambda: session_id
    )
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"", b"", identity, identity]
    )
    client.async_get_state = AsyncMock(
        side_effect=[_settled_operational_state(), _active_operational_state()]
    )
    client._connection._async_send_user_payload = AsyncMock()
    client.async_get_property = AsyncMock(return_value=_plan_for_signatures(actual))
    client.async_get_floor_plan = AsyncMock()
    clock = iter((0.0, 100.0))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.monotonic",
        lambda: next(clock),
    )

    with pytest.raises(MaticError, match="did not report requested settings"):
        await client.async_start_coverage(
            floor,
            ROOMS[:1],
            cleaning_mode=mode,
            coverage_setting=Setting.QUICK,
            require_settings_readback=True,
        )

    client._connection._async_send_user_payload.assert_awaited_once()
    client.async_get_floor_plan.assert_not_awaited()


async def test_normal_coverage_readback_rejects_unavailable_task_identity():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    client.async_get_cleaning_session_identity = AsyncMock(return_value=None)

    with pytest.raises(MaticError, match="identity became unavailable"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(UUID(int=100)),
        )


async def test_normal_coverage_readback_rejects_a_replaced_task(monkeypatch):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[
            _session_identity(session_id),
            _session_identity(UUID(int=101)),
        ]
    )
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_property = AsyncMock(return_value=b"malformed")
    clock = iter((0.0, 0.0))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.monotonic",
        lambda: next(clock),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.asyncio.sleep",
        AsyncMock(),
    )

    with pytest.raises(MaticError, match="does not match dispatched coverage"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_unparseable_identity():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    client.async_get_cleaning_session_identity = AsyncMock(return_value=b"\xff")
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="cannot be correlated to coverage"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(UUID(int=100)),
        )

    client.async_get_property.assert_not_awaited()


async def test_normal_coverage_readback_rejects_identity_wrapper_replacement(
    monkeypatch,
):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    identity = _session_identity(session_id)
    changed_encoding = identity + _varint_field(99, 1)
    assert uuid_string(identity) == uuid_string(changed_encoding) == str(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[identity, changed_encoding]
    )
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_property = AsyncMock(return_value=b"malformed")
    clock = iter((0.0, 0.0))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.monotonic",
        lambda: next(clock),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.asyncio.sleep",
        AsyncMock(),
    )

    with pytest.raises(MaticError, match="mission changed during coverage readback"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_changed_identity_after_match():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[_session_identity(session_id), _session_identity(UUID(int=101))]
    )
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="mission changed during coverage readback"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_inactive_new_session_after_match():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    identity = _session_identity(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[identity, identity]
    )
    client.async_get_active_cleaning_session_state = AsyncMock(
        side_effect=[True, False]
    )
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="became inactive during coverage readback"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_changed_floor():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    identity = _session_identity(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[identity, identity]
    )
    client.async_get_active_cleaning_session_state = AsyncMock(side_effect=[True, True])
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )
    client.async_get_floor_plan = AsyncMock(
        return_value=FloorPlan(43, PARTITION, b"partition", ())
    )

    with pytest.raises(MaticError, match="Room map changed"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_identity_change_during_floor_read():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    identity = _session_identity(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(return_value=identity)
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)

    async def replace_identity_during_floor_read():
        client.async_get_cleaning_session_identity.return_value = _session_identity(
            UUID(int=101)
        )
        return floor

    client.async_get_floor_plan = AsyncMock(
        side_effect=replace_identity_during_floor_read
    )
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="mission changed during coverage readback"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_coverage_readback_rejects_inactive_task_after_floor_read():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    identity = _session_identity(session_id)
    client.async_get_cleaning_session_identity = AsyncMock(return_value=identity)
    active_reader = AsyncMock(return_value=True)
    client.async_get_active_cleaning_session_state = active_reader

    async def finish_floor_read_after_task_ends():
        active_reader.return_value = False
        return floor

    client.async_get_floor_plan = AsyncMock(
        side_effect=finish_floor_read_after_task_ends
    )
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="became inactive during coverage readback"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )

    assert client.async_get_cleaning_session_identity.await_count == 2


async def test_normal_coverage_readback_mismatch_times_out(monkeypatch):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    session_id = UUID(int=100)
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"prior-session"
    )
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_property = AsyncMock(return_value=b"malformed")
    clock = iter((0.0, 31.0))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.monotonic",
        lambda: next(clock),
    )

    with pytest.raises(MaticError, match="did not report requested settings"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(session_id),
        )


async def test_normal_readback_cannot_accept_retained_plan_for_prior_identity(
    monkeypatch,
):
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    prior_identity = b"completed-native-session"
    client.async_get_cleaning_session_identity = AsyncMock(return_value=prior_identity)
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=False)
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )
    clock = iter((0.0, 31.0))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.monotonic",
        lambda: next(clock),
    )

    with pytest.raises(MaticError, match="did not report requested settings"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=prior_identity,
            expected_session_id=str(UUID(int=100)),
        )

    client.async_get_property.assert_not_awaited()
    client.async_get_active_cleaning_session_state.assert_not_awaited()


async def test_normal_readback_rejects_foreign_identity_before_stale_plan_match():
    client = MaticHermesClient("robot.invalid", 16320)
    floor, payload = _normal_coverage_fixture()
    expected_session_id = UUID(int=100)
    foreign_identity = _session_identity(UUID(int=101))
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=foreign_identity
    )
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=True)
    client.async_get_property = AsyncMock(
        return_value=coverage_plan_from_command(payload)
    )

    with pytest.raises(MaticError, match="does not match dispatched coverage"):
        await client._async_wait_for_coverage_readback(
            Counter(coverage_command_goal_signatures(payload)),
            floor,
            pre_dispatch_identity=b"prior-session",
            expected_session_id=str(expected_session_id),
        )

    client.async_get_property.assert_not_awaited()
    client.async_get_active_cleaning_session_state.assert_not_awaited()


def test_coverage_plan_readback_preserves_missing_goal_as_mismatch():
    expected = coverage_command_goal_signatures(OFFICIAL_MOP)
    readback = coverage_plan_goal_signatures(
        coverage_plan_from_command(OFFICIAL_MOP, drop_goal_index=-1)
    )

    assert len(readback) == 11
    assert Counter(readback) != Counter(expected)
    assert coverage_readback_matches(Counter(expected), Counter(readback))
