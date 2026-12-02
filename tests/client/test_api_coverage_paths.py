"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

import hashlib
from contextlib import nullcontext
from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from custom_components.matic_robot.client.api import (
    MaticHermesClient,
)
from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    UserCommand,
)
from custom_components.matic_robot.client.coverage_receipts import native_session_hash
from custom_components.matic_robot.client.exceptions import (
    CoverageGuardError,
    CoverageGuardReason,
)
from custom_components.matic_robot.client.models import (
    FloorPlan,
)
from custom_components.matic_robot.client.wire import (
    first_bytes,
    uuid_string,
)
from tests.client.api_path_fakes import _operational_state_for_codes


async def test_command_wrappers_encode_and_route(monkeypatch, caplog) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_channel_payload = AsyncMock()
    client.async_get_cleaning_session_identity = AsyncMock(return_value=b"")
    client.async_get_state = AsyncMock(return_value=_operational_state_for_codes(107))
    client._async_wait_for_coverage_readback = AsyncMock()
    with caplog.at_level("DEBUG"):
        await client.async_send_user_command(UserCommand.STOP)
    assert "Requesting Matic user command STOP" in caplog.text
    assert "robot.invalid" not in caplog.text
    await client.async_start_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.BOTH,
        coverage_setting=CoverageSetting.STANDARD,
        require_settings_readback=True,
    )
    await client.async_start_custom_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        [(0.0, 0.0, 0.35)],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.HEAVY_DUTY,
    )
    assert client._connection._async_send_channel_payload.await_count == 3
    assert all(
        call.args[0] == "user_command"
        for call in client._connection._async_send_channel_payload.await_args_list
    )


async def test_start_coverage_rechecks_owner_after_native_preflight() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"identity")
    client._connection._async_send_user_payload = AsyncMock()
    order: list[str] = []

    async def preflight() -> bytes:
        order.append("preflight")
        return b"identity"

    client._async_require_idle_native_session.side_effect = preflight

    def require_current() -> None:
        order.append("admission")
        raise RuntimeError("command admission closed")

    with pytest.raises(RuntimeError, match="command admission closed"):
        await client.async_start_coverage(
            FloorPlan(
                1,
                "00000000-0000-0000-0000-000000000001",
                b"partition",
                (),
            ),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.BOTH,
            coverage_setting=CoverageSetting.STANDARD,
            require_settings_readback=True,
            require_current=require_current,
        )

    assert order == ["preflight", "admission"]
    client._connection._async_send_user_payload.assert_not_awaited()


@pytest.mark.parametrize("managed", [False, True])
async def test_custom_coverage_preflights_a_managed_session_before_sending(
    managed,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    order: list[str] = []

    async def preflight() -> bytes:
        order.append("preflight")
        return b""

    async def send(payload, *, command_name) -> None:
        order.append(command_name)

    client._async_require_idle_native_session = AsyncMock(side_effect=preflight)
    client._connection._async_send_user_payload = AsyncMock(side_effect=send)
    session = UUID("44444444-4444-4444-8444-444444444444")

    await client.async_start_custom_coverage(
        FloorPlan(1, "00000000-0000-0000-0000-000000000001", b"partition", ()),
        [(0.0, 0.0, 0.35)],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        session_id=session if managed else None,
        require_current=(lambda: order.append("admission")) if managed else None,
    )

    assert order == (
        ["preflight", "admission", "START_CUSTOM_COVERAGE"]
        if managed
        else ["START_CUSTOM_COVERAGE"]
    )
    payload = client._connection._async_send_user_payload.await_args.args[0]
    coverage = first_bytes(first_bytes(first_bytes(payload, 15), 1), 3)
    assert (uuid_string(first_bytes(coverage, 6)) == str(session)) is managed


async def test_custom_coverage_rechecks_owner_after_native_preflight() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._async_require_idle_native_session = AsyncMock(return_value=b"")
    client._connection._async_send_user_payload = AsyncMock()

    def require_current() -> None:
        assert client._async_require_idle_native_session.await_count == 1
        raise RuntimeError("command admission closed")

    with pytest.raises(RuntimeError, match="command admission closed"):
        await client.async_start_custom_coverage(
            FloorPlan(1, "00000000-0000-0000-0000-000000000001", b"partition", ()),
            [(0.0, 0.0, 0.35)],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            session_id=UUID("44444444-4444-4444-8444-444444444444"),
            require_current=require_current,
        )

    client._connection._async_send_user_payload.assert_not_awaited()


@pytest.mark.parametrize(
    ("codes", "error_codes"),
    [
        ((), ()),
        ((106,), ()),
        ((107,), ()),
    ],
)
async def test_tracked_coverage_allows_retained_identity_when_settled(
    codes, error_codes
):
    client = MaticHermesClient("robot.invalid", 16320)
    session_id = UUID("11111111-1111-4111-8111-111111111111")
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"retained-native-session"
    )
    client.async_get_state = AsyncMock(
        return_value=_operational_state_for_codes(*codes, error_codes=error_codes)
    )
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    await client.async_start_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        require_settings_readback=True,
        session_id=session_id,
    )

    client._connection._async_send_user_payload.assert_awaited_once()
    client._async_wait_for_coverage_readback.assert_awaited_once()
    assert (
        client._async_wait_for_coverage_readback.await_args.kwargs[
            "pre_dispatch_identity"
        ]
        == b"retained-native-session"
    )
    assert client._async_wait_for_coverage_readback.await_args.kwargs[
        "expected_session_id"
    ] == str(session_id)


@pytest.mark.parametrize("charging_code", [106, 107])
@pytest.mark.parametrize("error_codes", [(326,), (900,), (326, 900)])
@pytest.mark.parametrize("identity", [b"", b"retained-native-session"])
async def test_managed_warning_requires_cleared_native_task(
    charging_code, error_codes, identity
):
    """Opaque codes never decide safety; explicit task identity does."""
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(return_value=identity)
    client.async_get_state = AsyncMock(
        return_value=_operational_state_for_codes(
            charging_code, error_codes=error_codes
        )
    )
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()
    context = pytest.raises(CoverageGuardError) if identity else nullcontext()
    with context as caught:
        await client.async_start_coverage(
            FloorPlan(1, "00000000-0000-0000-0000-000000000001", b"partition", ()),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.STANDARD,
            require_settings_readback=True,
        )
    if identity:
        assert caught.value.reason is CoverageGuardReason.ACTIVITY_UNAVAILABLE
        client._connection._async_send_user_payload.assert_not_awaited()
        client._async_wait_for_coverage_readback.assert_not_awaited()
    else:
        client._connection._async_send_user_payload.assert_awaited_once()
        client._async_wait_for_coverage_readback.assert_awaited_once()
        assert client.async_get_state.await_count == 2
        # Unknown charging warnings need a bounded identity recheck around
        # the refreshed operational snapshot before clearance is accepted.
        assert client.async_get_cleaning_session_identity.await_count == 4


@pytest.mark.parametrize(
    ("latest_codes", "latest_identity", "reason"),
    [
        ((107,), b"replacement-native-session", CoverageGuardReason.IDENTITY_CHANGED),
        ((107, 119), b"", CoverageGuardReason.NATIVE_SESSION_ACTIVE),
        ((107, 120), b"", CoverageGuardReason.NATIVE_SESSION_ACTIVE),
        ((107, 104), b"", CoverageGuardReason.ACTIVITY_UNAVAILABLE),
        ((999,), b"", CoverageGuardReason.ACTIVITY_UNAVAILABLE),
    ],
)
async def test_managed_warning_rechecks_state_and_identity_after_clearance(
    latest_codes, latest_identity, reason
):
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(
        # Baseline, first in-method identity, final in-method identity, then
        # the outer managed-dispatch identity comparison.
        side_effect=[b"", b"", b"", latest_identity]
    )
    client.async_get_state = AsyncMock(
        side_effect=[
            _operational_state_for_codes(107, error_codes=(326,)),
            _operational_state_for_codes(*latest_codes, error_codes=(326,)),
        ]
    )
    client._connection._async_send_user_payload = AsyncMock()
    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_coverage(
            FloorPlan(1, "00000000-0000-0000-0000-000000000001", b"partition", ()),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.STANDARD,
            require_settings_readback=True,
        )
    assert caught.value.reason is reason
    client._connection._async_send_user_payload.assert_not_awaited()


@pytest.mark.parametrize("codes", [(108, 109, 110), (999,)])
async def test_unknown_kabuki_codes_need_stable_cleared_identity(codes):
    """Opaque status codes do not acquire meaning from an empty task key."""
    client = MaticHermesClient("robot.invalid", 16320)
    state = _operational_state_for_codes(*codes)
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=[b"", b""])
    client.async_get_state = AsyncMock(side_effect=[state, state])

    assert await client.async_get_active_cleaning_session_state() is False

    assert client.async_get_state.await_count == 2
    assert client.async_get_cleaning_session_identity.await_count == 2


@pytest.mark.parametrize(
    ("latest_codes", "expected"),
    [
        ((119,), True),
        ((120,), True),
        ((104,), None),
        ((998,), None),
    ],
)
async def test_unknown_kabuki_clearance_rechecks_fresh_state(latest_codes, expected):
    """A changed fresh snapshot keeps the known activity or unknown result."""
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=[b"", b""])
    client.async_get_state = AsyncMock(
        side_effect=[
            _operational_state_for_codes(999),
            _operational_state_for_codes(*latest_codes),
        ]
    )

    assert await client.async_get_active_cleaning_session_state() is expected


@pytest.mark.parametrize(
    "identities",
    [
        [b"replacement-session"],
        [b"", b"replacement-session"],
        [None],
    ],
)
async def test_unknown_kabuki_clearance_rejects_unstable_identity(identities):
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=identities)
    client.async_get_state = AsyncMock(return_value=_operational_state_for_codes(999))

    assert await client.async_get_active_cleaning_session_state() is None


async def test_unknown_noncharging_fault_keeps_activity_unavailable():
    """An empty identity does not erase ownership uncertainty from faults."""
    client = MaticHermesClient("robot.invalid", 16320)
    state = _operational_state_for_codes(999, error_codes=(900,))
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=[b"", b""])
    client.async_get_state = AsyncMock(side_effect=[state, state])

    assert await client.async_get_active_cleaning_session_state() is None


async def test_native_vacuum_keeps_robot_warning_checks():
    """The explicit native route does not acquire managed task ownership."""
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_state = AsyncMock(
        return_value=_operational_state_for_codes(106, error_codes=(326,))
    )
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"retained-native-session"
    )
    client._connection._async_send_user_payload = AsyncMock()
    await client.async_start_coverage(
        FloorPlan(1, "00000000-0000-0000-0000-000000000001", b"partition", ()),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.STANDARD,
    )
    client._connection._async_send_user_payload.assert_awaited_once()
    client.async_get_state.assert_not_awaited()
    client.async_get_cleaning_session_identity.assert_not_awaited()


async def test_direct_coverage_preserves_reserved_id_without_setting_proof():
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()
    client.async_get_state = AsyncMock()
    client.async_get_cleaning_session_identity = AsyncMock()
    session_id = UUID("11111111-1111-4111-8111-111111111111")
    await client.async_start_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        session_id=session_id,
    )

    client._connection._async_send_user_payload.assert_awaited_once()
    payload = client._connection._async_send_user_payload.await_args.args[0]
    coverage = first_bytes(first_bytes(first_bytes(payload, 15), 1), 3)
    assert (
        native_session_hash(first_bytes(coverage, 6))
        == hashlib.sha256(str(session_id).encode("ascii")).hexdigest()
    )
    client.async_get_state.assert_not_awaited()
    client.async_get_cleaning_session_identity.assert_not_awaited()


@pytest.mark.parametrize(
    ("state", "reason"),
    [
        (_operational_state_for_codes(119), CoverageGuardReason.NATIVE_SESSION_ACTIVE),
        (_operational_state_for_codes(120), CoverageGuardReason.NATIVE_SESSION_ACTIVE),
        (_operational_state_for_codes(104), CoverageGuardReason.ACTIVITY_UNAVAILABLE),
        (_operational_state_for_codes(999), CoverageGuardReason.ACTIVITY_UNAVAILABLE),
        (
            _operational_state_for_codes(104, 119),
            CoverageGuardReason.ACTIVITY_UNAVAILABLE,
        ),
        (
            _operational_state_for_codes(104, error_codes=(900,)),
            CoverageGuardReason.ACTIVITY_UNAVAILABLE,
        ),
        (
            _operational_state_for_codes(104, 107, error_codes=(900,)),
            CoverageGuardReason.ACTIVITY_UNAVAILABLE,
        ),
        (
            _operational_state_for_codes(error_codes=(900,)),
            CoverageGuardReason.ACTIVITY_UNAVAILABLE,
        ),
        (
            _operational_state_for_codes(999, error_codes=(900,)),
            CoverageGuardReason.ACTIVITY_UNAVAILABLE,
        ),
        (
            _operational_state_for_codes(119, error_codes=(900,)),
            CoverageGuardReason.NATIVE_SESSION_ACTIVE,
        ),
        (
            _operational_state_for_codes(120, error_codes=(900,)),
            CoverageGuardReason.NATIVE_SESSION_ACTIVE,
        ),
        (
            _operational_state_for_codes(107, 119, error_codes=(326,)),
            CoverageGuardReason.NATIVE_SESSION_ACTIVE,
        ),
        (
            _operational_state_for_codes(106, 120, error_codes=(900,)),
            CoverageGuardReason.NATIVE_SESSION_ACTIVE,
        ),
    ],
)
async def test_tracked_coverage_rejects_active_or_unknown_kabuki_state(state, reason):
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(
        return_value=b"retained-native-session"
    )
    client.async_get_state = AsyncMock(return_value=state)
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_coverage(
            FloorPlan(
                1,
                "00000000-0000-0000-0000-000000000001",
                b"partition",
                (),
            ),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
        )

    client._connection._async_send_user_payload.assert_not_awaited()
    client._async_wait_for_coverage_readback.assert_not_awaited()
    assert caught.value.reason is reason


@pytest.mark.parametrize(
    "codes",
    [
        (106, 999),
        (107, 999),
        (106, 209, 212),
    ],
)
async def test_tracked_coverage_accepts_settled_state_with_supplemental_codes(codes):
    client = MaticHermesClient("robot.invalid", 16320)
    session_id = UUID("11111111-1111-4111-8111-111111111111")
    client.async_get_cleaning_session_identity = AsyncMock(side_effect=[b"", b""])
    client.async_get_state = AsyncMock(
        return_value=_operational_state_for_codes(*codes)
    )
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    await client.async_start_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        require_settings_readback=True,
        session_id=session_id,
    )

    client._connection._async_send_user_payload.assert_awaited_once()
    client._async_wait_for_coverage_readback.assert_awaited_once()


@pytest.mark.parametrize("charging_code", [106, 107])
@pytest.mark.parametrize("error_codes", [(), (900,)])
async def test_tracked_coverage_rejects_recharge_and_resume_state(
    charging_code, error_codes
):
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"retained-native-session", b"retained-native-session"]
    )
    client.async_get_state = AsyncMock(
        return_value=_operational_state_for_codes(
            charging_code, 119, 206, error_codes=error_codes
        )
    )
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_coverage(
            FloorPlan(
                1,
                "00000000-0000-0000-0000-000000000001",
                b"partition",
                (),
            ),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
        )

    assert caught.value.reason is CoverageGuardReason.NATIVE_SESSION_ACTIVE
    client._connection._async_send_user_payload.assert_not_awaited()


async def test_tracked_coverage_rejects_unavailable_identity_before_state_read():
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(return_value=None)
    client.async_get_state = AsyncMock()
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_coverage(
            FloorPlan(
                1,
                "00000000-0000-0000-0000-000000000001",
                b"partition",
                (),
            ),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
        )

    client.async_get_state.assert_not_awaited()
    client._connection._async_send_user_payload.assert_not_awaited()
    client._async_wait_for_coverage_readback.assert_not_awaited()
    assert caught.value.reason is CoverageGuardReason.IDENTITY_UNAVAILABLE


async def test_tracked_coverage_rejects_identity_change_before_dispatch():
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"prior-session", b"external-session"]
    )
    client.async_get_state = AsyncMock(return_value=_operational_state_for_codes(107))
    client._connection._async_send_user_payload = AsyncMock()
    client._async_wait_for_coverage_readback = AsyncMock()

    with pytest.raises(CoverageGuardError) as caught:
        await client.async_start_coverage(
            FloorPlan(
                1,
                "00000000-0000-0000-0000-000000000001",
                b"partition",
                (),
            ),
            ["00000000-0000-0000-0000-000000000002"],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
        )

    client._connection._async_send_user_payload.assert_not_awaited()
    client._async_wait_for_coverage_readback.assert_not_awaited()
    assert caught.value.reason is CoverageGuardReason.IDENTITY_CHANGED


async def test_untracked_coverage_skips_managed_identity_and_readback_guards():
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()

    await client.async_start_coverage(
        FloorPlan(
            1,
            "00000000-0000-0000-0000-000000000001",
            b"partition",
            (),
        ),
        ["00000000-0000-0000-0000-000000000002"],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
    )

    client._connection._async_send_user_payload.assert_awaited_once()
