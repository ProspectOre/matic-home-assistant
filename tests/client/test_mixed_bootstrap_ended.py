"""Mixed-coverage bootstrap ends must preserve native ownership."""

import hashlib
from dataclasses import replace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    _wrapped_uuid,
)
from custom_components.matic_robot.client.exceptions import (
    MaticError,
    MixedCoverageBootstrapEnded,
)
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
    FloorPlan,
    RobotOperationalState,
)
from tests.client.test_coverage_receipts import history_key

PARTITION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
ROOMS = (
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
)
SESSION = UUID("33333333-3333-4333-8333-333333333333")
SESSION_IDENTITY = _wrapped_uuid(str(SESSION))
SESSION_HASH = hashlib.sha256(str(SESSION).encode("ascii")).hexdigest()
REPLACEMENT_IDENTITY = _wrapped_uuid("44444444-4444-4444-8444-444444444444")
FLOOR = FloorPlan(42, PARTITION, b"partition", ())


def _state(*, cleaning: bool = False, returning: bool = False, room=None):
    return RobotOperationalState(
        battery_percentage=80,
        state_codes=(),
        error_codes=(),
        charging_idle=False,
        charging=False,
        low_charge=False,
        paused=False,
        cleaning=cleaning,
        returning=returning,
        current_area=room,
    )


def _ended_record():
    session = CleaningSession(
        started_at="2026-11-29T06:51:00+00:00",
        ended_at="2026-11-29T06:51:10+00:00",
        duration_seconds=10,
        rooms=("Laundry Room",),
        room_durations=(),
        completed=False,
        stop_reason="finished",
    )
    return CleaningSessionRecord(history_key(SESSION), session)


def _configure_client(monkeypatch, identities, states, records=()):
    client = MaticHermesClient("robot.invalid", 16320)
    writes: list[tuple[bytes, str]] = []
    client._async_require_idle_native_session = AsyncMock(return_value=b"baseline")
    client._async_check_idle_session_revision = AsyncMock()
    client._connection._async_send_user_payload = AsyncMock(
        side_effect=lambda payload, *, command_name, before_send=None: writes.append(
            (payload, command_name)
        )
    )
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=identities)
    client.async_get_state = AsyncMock(side_effect=states)
    client.async_get_cleaning_session_records = AsyncMock(return_value=records)
    client.async_get_floor_plan = AsyncMock(return_value=FLOOR)
    client.async_send_user_command = AsyncMock()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands.asyncio.sleep",
        AsyncMock(),
    )
    return client, writes


async def _start(client):
    return await client.async_start_mixed_coverage(
        FLOOR,
        list(ROOMS),
        [CoverageSetting.STANDARD, CoverageSetting.QUICK],
        [CleaningMode.VACUUM, CleaningMode.VACUUM],
        first_room_name="Laundry Room",
        require_current=Mock(),
        require_owned=Mock(),
        prepare_stop=AsyncMock(),
        rollback_stop=AsyncMock(),
        session_id=SESSION,
    )


async def test_cleared_owned_session_reports_ended_bootstrap_without_update(
    monkeypatch,
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, b""],
        [_state(cleaning=True, room="Hallway"), _state(returning=True)],
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_an_open_lid_in_the_first_room_does_not_stop_the_start(monkeypatch):
    held = replace(_state(cleaning=True, room="Laundry Room"), lid_open=True)
    client, writes = _configure_client(
        monkeypatch, [SESSION_IDENTITY] * 4, [held, held]
    )
    client._async_wait_for_mixed_coverage_readback = AsyncMock()

    await _start(client)

    assert held.held_by_lid
    assert [name for _, name in writes] == ["START_COVERAGE", "UPDATE_COVERAGE"]


async def test_retained_owned_session_requires_its_terminal_history(monkeypatch):
    record = _ended_record()
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, SESSION_IDENTITY],
        [_state(returning=True), _state(returning=True)],
        (record,),
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    client.async_get_cleaning_session_records.assert_awaited_once_with(
        strict=True, session_hash=SESSION_HASH
    )
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_terminal_history_can_arrive_before_the_first_identity_read(monkeypatch):
    record = _ended_record()
    client, writes = _configure_client(
        monkeypatch, [b"", b""], [_state(returning=True)], (record,)
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == b""
    assert raised.value.session_hash == SESSION_HASH
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_missing_identity_read_does_not_discard_a_later_owned_start(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [None, SESSION_IDENTITY, b""],
        [
            _state(returning=True),
            _state(cleaning=True, room="Hallway"),
            _state(returning=True),
        ],
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]


async def test_old_baseline_identity_does_not_claim_the_new_dispatch(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [b"baseline", REPLACEMENT_IDENTITY, REPLACEMENT_IDENTITY],
        [
            _state(),
            _state(cleaning=True, room="Laundry Room"),
        ],
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_cleaning_baseline_identity_fails_closed_before_ownership(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [b"baseline", b"baseline"],
        [_state(cleaning=True, room="Laundry Room")],
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize(
    "state",
    [
        _state(returning=True),
        _state(cleaning=True),
    ],
    ids=["no-terminal-history", "still-cleaning"],
)
async def test_retained_identity_without_terminal_history_does_not_claim_end(
    monkeypatch, state
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, SESSION_IDENTITY, REPLACEMENT_IDENTITY],
        [state, state, _state(cleaning=True, room="Kitchen")],
        (),
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize(
    "history_error", [MaticError("history unavailable"), TimeoutError()]
)
async def test_retained_identity_without_readable_terminal_history_fails_closed(
    monkeypatch, history_error
):
    client, writes = _configure_client(
        monkeypatch,
        [
            SESSION_IDENTITY,
            SESSION_IDENTITY,
            REPLACEMENT_IDENTITY,
            REPLACEMENT_IDENTITY,
        ],
        [
            _state(returning=True),
            _state(returning=True),
            _state(cleaning=True, room="Kitchen"),
        ],
    )
    client.async_get_cleaning_session_records.side_effect = history_error

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert client.async_get_cleaning_session_records.await_count >= 1
    client.async_get_cleaning_session_records.assert_awaited_with(
        strict=True, session_hash=SESSION_HASH
    )
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_cleared_identity_after_terminal_history_still_proves_owned_end(
    monkeypatch,
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, SESSION_IDENTITY, b""],
        [_state(returning=True), _state(returning=True)],
        (_ended_record(),),
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_identity_change_during_terminal_history_fails_closed(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, REPLACEMENT_IDENTITY, REPLACEMENT_IDENTITY],
        [_state(returning=True)],
        (_ended_record(),),
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    client.async_get_cleaning_session_records.assert_awaited_once_with(
        strict=True, session_hash=SESSION_HASH
    )
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_unknown_identity_during_history_probe_then_clear_proves_end(
    monkeypatch,
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, None, b""],
        [_state(returning=True), _state(returning=True)],
        (_ended_record(),),
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_unknown_identity_after_pre_update_state_fails_closed(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, SESSION_IDENTITY, None, b""],
        [
            _state(cleaning=True, room="Laundry Room"),
            _state(cleaning=True, room="Laundry Room"),
        ],
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_owned_identity_unchanged_at_pre_update_gate_allows_update(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY] * 4,
        [
            _state(cleaning=True, room="Laundry Room"),
            _state(cleaning=True, room="Laundry Room"),
        ],
    )
    client._async_wait_for_mixed_coverage_readback = AsyncMock(return_value=None)

    await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE", "UPDATE_COVERAGE"]


async def test_replacement_during_bootstrap_is_not_reported_as_owned_end(monkeypatch):
    client, writes = _configure_client(
        monkeypatch,
        [REPLACEMENT_IDENTITY, REPLACEMENT_IDENTITY],
        [_state(cleaning=True, room="Laundry Room")],
    )

    with pytest.raises(MaticError, match="mission changed before coverage update"):
        await _start(client)

    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_owned_session_cleared_between_arrival_and_update_is_terminal(
    monkeypatch,
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, b""],
        [_state(cleaning=True, room="Laundry Room")],
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()


async def test_owned_session_ending_between_pre_update_reads_never_sends_update(
    monkeypatch,
):
    client, writes = _configure_client(
        monkeypatch,
        [SESSION_IDENTITY, SESSION_IDENTITY, b""],
        [
            _state(cleaning=True, room="Laundry Room"),
            _state(returning=True),
        ],
    )

    with pytest.raises(MixedCoverageBootstrapEnded) as raised:
        await _start(client)

    assert raised.value.identity == SESSION_IDENTITY
    assert [name for _, name in writes] == ["START_COVERAGE"]
    client.async_send_user_command.assert_not_awaited()
