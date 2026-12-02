"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

import asyncio
import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from grpclib.const import Status
from grpclib.exceptions import GRPCError

from custom_components.matic_robot.client.api import (
    MaticHermesClient,
)
from custom_components.matic_robot.client.commands import (
    encode_go_to_room_command,
    encode_redo_coverage_command,
)
from custom_components.matic_robot.client.exceptions import (
    AuthenticationRequiredError,
    CannotConnectError,
    EndpointUnsupportedError,
    ProtocolError,
    RequestTimeoutError,
    SinkLocationUnavailableError,
    TransportError,
)
from custom_components.matic_robot.client.models import (
    FloorPlan,
    HermesCollectionEntry,
    Room,
)
from tests.client.api_path_fakes import (
    _SYNTHETIC_SINK_POSTURE,
    _collection_response,
    _credential,
    _FailedSendStream,
    _OpenMethod,
    _Stream,
    _TimeoutStream,
)
from tests.hermes_fakes import FakeChannel


async def test_send_channel_payload_translates_stream_errors(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())
    for error, error_type in (
        (TimeoutError(), RequestTimeoutError),
        (GRPCError(Status.UNAUTHENTICATED, "auth"), AuthenticationRequiredError),
        (GRPCError(Status.INTERNAL, "failed"), ProtocolError),
    ):
        callback = MagicMock()
        method = _OpenMethod(_Stream(error=error))
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_connection.HermesStub",
            lambda channel, method=method: SimpleNamespace(SendToChannel=method),
        )
        with pytest.raises(error_type):
            await client._connection._async_send_channel_payload(
                "user_command", b"payload", on_transmitted=callback
            )
        callback.assert_not_called()
        assert client.command_health["user_command"] == error_type.__name__

    assert MaticHermesClient("robot.invalid", 16320)._connection._metadata is None


async def test_send_channel_payload_records_acknowledgment_health(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    acknowledged = _Stream(response=SimpleNamespace(ByteSize=lambda: 4))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda channel: SimpleNamespace(SendToChannel=_OpenMethod(acknowledged)),
    )
    await client._connection._async_send_channel_payload("user_command", b"payload")
    assert client.command_health == {"user_command": "acknowledged"}

    silent = _Stream(response=None)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda channel: SimpleNamespace(SendToChannel=_OpenMethod(silent)),
    )
    await client._connection._async_send_channel_payload(
        "voice_enabled_command", b"payload"
    )
    assert client.command_health == {
        "user_command": "acknowledged",
        "voice_enabled_command": "unacknowledged",
    }


async def test_send_callback_marks_possible_delivery_before_response(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())
    stream = _TimeoutStream()
    callback = MagicMock()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(stream)),
    )

    with pytest.raises(CannotConnectError):
        await client._connection._async_send_channel_payload(
            "user_command", b"payload", on_transmitted=callback
        )

    callback.assert_called_once_with()
    assert stream.request.value == b"payload"


async def test_send_callback_does_not_mark_locally_rejected_write(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())
    stream = _FailedSendStream()
    callback = MagicMock()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub",
        lambda _: SimpleNamespace(SendToChannel=_OpenMethod(stream)),
    )

    with pytest.raises(CannotConnectError):
        await client._connection._async_send_channel_payload(
            "user_command", b"payload", on_transmitted=callback
        )

    callback.assert_not_called()
    assert stream.request is None


@pytest.mark.parametrize(
    "method,args,old_state",
    (
        ("async_set_binary_setting", ("child_lock", True), b"\x08\x00"),
        ("async_set_binary_setting", ("pet_waste", True), b"\x08\x00"),
        ("async_set_binary_setting", ("voice", True), b"\x08\x00"),
        ("async_set_deep_mop", (True,), b"\x0a\x00"),
        ("async_set_water_flow", (1.4,), b"\x0a\x05\x0d" + struct.pack("<f", 0.8)),
    ),
)
async def test_shutdown_ends_a_setting_readback_without_resending_or_redialing(
    monkeypatch, method, args, old_state
) -> None:
    """An acknowledged setting cannot reopen its connection after unload."""
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_commands._SETTING_READBACK_INTERVAL_SECONDS",
        0,
    )
    started = asyncio.Event()
    release = asyncio.Event()

    class HeldRead(_Stream):
        async def recv_message(self):
            started.set()
            await release.wait()
            return _collection_response(direct=old_state)

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(HeldRead())),
    )
    client = MaticHermesClient("192.0.2.1", 16320)
    dial = client._connection.supervisor._open = AsyncMock(return_value=FakeChannel())
    client._connection._async_send_channel_payload = AsyncMock()

    task = asyncio.create_task(getattr(client, method)(*args))
    await started.wait()
    await client.async_shutdown()
    release.set()

    with pytest.raises(TransportError, match="closed"):
        await task
    client._connection._async_send_channel_payload.assert_awaited_once()
    dial.assert_awaited_once()


async def test_unsupported_optional_endpoints_preserve_other_telemetry() -> None:
    client = MaticHermesClient("robot.invalid", 16320)

    async def property_value(name):
        if name == "wifi_status":
            raise EndpointUnsupportedError("synthetic unsupported")
        return b""

    client.async_get_property = AsyncMock(side_effect=property_value)
    client.async_get_collection_count = AsyncMock(return_value=7)
    client.async_get_collection_entries = AsyncMock(return_value=())
    client.async_get_tracked_collection_entries = AsyncMock(return_value=())
    telemetry = await client.async_get_telemetry()
    assert telemetry.wifi_state is None
    assert telemetry.dock_detections == 7
    assert telemetry.sink_summon_locations == 7
    assert client.endpoint_health["wifi_status"] == "EndpointUnsupportedError"


async def test_optional_unsupported_collection_readers_are_isolated() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_collection_count = AsyncMock(
        side_effect=EndpointUnsupportedError("synthetic unsupported")
    )
    client.async_get_collection_entries = AsyncMock(
        side_effect=EndpointUnsupportedError("synthetic unsupported")
    )
    assert await client._async_optional_collection_count("optional") is None
    assert await client._async_optional_collection("optional", limit=1) is None
    assert client.endpoint_health["optional"] == "EndpointUnsupportedError"


async def test_sink_posture_is_the_last_saved_for_the_floor() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    floor_key = bytes.fromhex("1504030201")
    client.async_get_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(floor_key, bytes.fromhex("0d0000803f")),
            HermesCollectionEntry(bytes.fromhex("1508070605"), bytes.fromhex("0d00")),
            HermesCollectionEntry(floor_key, _SYNTHETIC_SINK_POSTURE),
            HermesCollectionEntry(floor_key, b""),
        )
    )

    posture = await client.async_get_sink_posture(
        FloorPlan(0x01020304, "partition", b"partition", ())
    )

    assert posture == _SYNTHETIC_SINK_POSTURE
    client.async_get_collection_entries.assert_awaited_once_with(
        "sink_summon_locations"
    )


async def test_sink_summon_sends_the_posture_and_refill_wait() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()

    await client.async_go_to_posture(
        FloorPlan(0x01020304, "partition", b"partition", ()),
        _SYNTHETIC_SINK_POSTURE,
        await_refill=True,
    )

    client._connection._async_send_user_payload.assert_awaited_once_with(
        bytes.fromhex(
            "122722250a110d0000c03f15000000c0220515000080bf"
            "1205150403020122090a070a030884071000"
        ),
        command_name="SINK_SUMMON",
    )


async def test_sink_posture_requires_a_location_for_the_current_floor() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(bytes.fromhex("1508070605"), _SYNTHETIC_SINK_POSTURE),
        )
    )

    with pytest.raises(SinkLocationUnavailableError):
        await client.async_get_sink_posture(
            FloorPlan(0x01020304, "partition", b"partition", ())
        )


async def test_telemetry_reads_zones_through_the_tracked_stream() -> None:
    # Snapshot reads missed a freshly drawn zone on v181.10; only the tracked
    # stream returned it.
    client = MaticHermesClient("robot.invalid", 16320)
    mission = b"\x15" + struct.pack("<I", 42)
    point = b"".join(
        b"\x0a\x0a\x0d" + struct.pack("<f", x) + b"\x15" + struct.pack("<f", y)
        for x, y in ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0))
    )
    border = b"\x12" + bytes([len(point)]) + point
    zone = HermesCollectionEntry(
        b"\x0a" + bytes([len(mission)]) + mission + b"\x10\x01",
        b"\x0a" + bytes([len(border)]) + border,
    )

    async def tracked(name, *, limit):
        return (zone,) if name == "zones" else ()

    client.async_get_property = AsyncMock(return_value=b"")
    client.async_get_collection_count = AsyncMock(return_value=0)
    client.async_get_collection_entries = AsyncMock(return_value=())
    client.async_get_tracked_collection_entries = AsyncMock(side_effect=tracked)
    telemetry = await client.async_get_telemetry()
    assert [(item.mission_id, item.kind) for item in telemetry.zones] == [(42, "no_go")]

    client.async_get_tracked_collection_entries = AsyncMock(
        side_effect=CannotConnectError("synthetic")
    )
    assert (await client.async_get_telemetry()).zones == ()
    assert client.endpoint_health["zones"] == "CannotConnectError"


async def test_go_to_room_sends_the_room_goal_on_its_floor() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()
    room = Room(
        "room-1",
        "Kitchen",
        "11111111-1111-4111-8111-111111111111",
        b"one",
        ((0, 0), (1, 0), (1, 1)),
    )

    await client.async_go_to_room(
        FloorPlan(
            0x01020304, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", b"partition", (room,)
        ),
        room,
    )

    client._connection._async_send_user_payload.assert_awaited_once_with(
        encode_go_to_room_command(
            mission_id=0x01020304,
            partition_id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            region_id="11111111-1111-4111-8111-111111111111",
        ),
        command_name="GO_TO_ROOM",
    )


async def test_redo_clean_sends_the_session_key() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_user_payload = AsyncMock()
    key = bytes.fromhex("1214121209" + "aa" * 8 + "11" + "bb" * 8)

    await client.async_redo_clean(key)

    client._connection._async_send_user_payload.assert_awaited_once_with(
        encode_redo_coverage_command(key), command_name="REDO_COVERAGE"
    )
