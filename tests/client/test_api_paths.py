"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

import struct
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from unittest.mock import call as mock_call

import pytest
from google.protobuf.message import DecodeError
from grpclib.const import Status
from grpclib.exceptions import GRPCError, StreamTerminatedError
from grpclib.exceptions import ProtocolError as GrpcProtocolError
from h2.exceptions import H2Error

from custom_components.matic_robot.client.api import (
    MaticHermesClient,
)
from custom_components.matic_robot.client.exceptions import (
    AuthenticationRequiredError,
    CannotConnectError,
    EndpointUnsupportedError,
    ProtocolError,
    RequestTimeoutError,
    TransportError,
)
from custom_components.matic_robot.client.models import (
    HermesCollectionEntry,
    RobotActivity,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import (
    KabukiOutputWire,
)
from custom_components.matic_robot.client.transport import (
    BoundedStream,
    _async_recv_bounded_message,
    async_connection_candidates,
)
from tests.client.api_path_fakes import (
    _collection_response,
    _credential,
    _OpenMethod,
    _RawFrameStream,
    _Stream,
)


async def test_connection_candidates_survive_dns_failure(monkeypatch) -> None:
    async def fail_dns(*args, **kwargs):
        raise OSError("dns unavailable")

    monkeypatch.setattr("asyncio.BaseEventLoop.getaddrinfo", fail_dns)
    assert await async_connection_candidates("192.0.2.5", "robot.invalid", 16320) == [
        "192.0.2.5"
    ]


async def test_async_context_manager_connects_and_shuts_down() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock()
    client._connection.async_shutdown = AsyncMock()

    async with client as entered:
        assert entered is client

    client._connection.async_channel.assert_awaited_once_with()
    client._connection.async_shutdown.assert_awaited_once_with()


async def test_async_context_manager_shuts_down_after_a_failed_connect() -> None:
    """Nothing calls ``__aexit__`` then, and the supervisor would keep dialing."""
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(side_effect=TransportError("offline"))
    client._connection.async_shutdown = AsyncMock()

    with pytest.raises(TransportError, match="offline"):
        async with client:
            pass

    client._connection.async_shutdown.assert_awaited_once_with()


@pytest.mark.parametrize(
    ("raised", "kind", "message"),
    [
        (TimeoutError(), RequestTimeoutError, "test timed out"),
        (OSError("reset"), TransportError, "test connection failed"),
        (StreamTerminatedError("dropped"), TransportError, "test connection failed"),
        (GrpcProtocolError("bad frame"), TransportError, "test connection failed"),
        (H2Error("synthetic"), TransportError, "test connection failed"),
        (DecodeError("truncated"), ProtocolError, "test returned an undecodable"),
        (
            GRPCError(Status.UNAUTHENTICATED, "denied"),
            AuthenticationRequiredError,
            "denied",
        ),
        (GRPCError(Status.UNIMPLEMENTED), EndpointUnsupportedError, "not implemented"),
        (GRPCError(Status.NOT_FOUND), EndpointUnsupportedError, "not implemented"),
        (GRPCError(Status.INTERNAL, "boom"), ProtocolError, "boom"),
        (GRPCError(Status.UNAVAILABLE), ProtocolError, "UNAVAILABLE"),
    ],
)
async def test_stream_failure_is_raised_as_its_own_kind(raised, kind, message) -> None:
    client = MaticHermesClient("192.0.2.1", 16320)
    with pytest.raises(kind, match=message) as caught:
        async with client._connection._map_stream_errors("test"):
            raise raised
    assert type(caught.value) is kind


async def test_bounded_grpc_frame_rejects_length_before_reading_body(
    monkeypatch,
) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.client.transport.MAX_HERMES_MESSAGE_BYTES", 4
    )
    raw = _RawFrameStream(b"\x00" + struct.pack(">I", 5))

    with pytest.raises(CannotConnectError, match="message byte limit"):
        await _async_recv_bounded_message(raw, MagicMock(), bytes)

    assert raw.requested == [5]


async def test_bounded_grpc_frame_decodes_legitimate_message() -> None:
    raw = _RawFrameStream(b"\x00" + struct.pack(">I", 3), b"abc")
    codec = SimpleNamespace(decode=MagicMock(return_value="decoded"))

    assert await _async_recv_bounded_message(raw, codec, bytes) == "decoded"
    assert raw.requested == [5, 3]
    codec.decode.assert_called_once_with(b"abc", bytes)


async def test_property_frame_budget_rejects_before_body_allocation() -> None:
    raw = _RawFrameStream(b"\x00" + struct.pack(">I", 9))
    codec = MagicMock()
    with pytest.raises(CannotConnectError, match="message byte limit"):
        await _async_recv_bounded_message(raw, codec, bytes, max_bytes=8)
    assert raw.requested == [5]
    codec.decode.assert_not_called()


@pytest.mark.parametrize(
    ("name", "expected_limit"),
    [("current_version", 64 * 1024 + 4096), ("wifi_status", 256 * 1024 + 4096)],
)
async def test_known_property_assigns_semantic_frame_budget(
    monkeypatch, name, expected_limit
) -> None:
    stream = _Stream(_collection_response(direct=b"value"))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    assert await client.async_get_property(name) == b"value"
    assert stream.message_byte_limit == expected_limit


async def test_property_rejects_oversized_value_within_envelope_allowance(
    monkeypatch,
) -> None:
    stream = _Stream(_collection_response(direct=b"x" * 9))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    with pytest.raises(CannotConnectError, match="value byte limit"):
        await client.async_get_property("optional", max_bytes=8)


async def test_optional_property_drops_oversized_value_before_retention() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"x" * (64 * 1024 + 1))
    assert await client._async_optional_property("current_version") is None
    assert client.endpoint_health["current_version"] == "ProtocolError"


async def test_bounded_grpc_frame_rejects_malformed_framing() -> None:
    assert (
        await _async_recv_bounded_message(_RawFrameStream(b""), MagicMock(), bytes)
        is None
    )
    with pytest.raises(GrpcProtocolError, match="header"):
        await _async_recv_bounded_message(
            _RawFrameStream(b"\x00\x00"), MagicMock(), bytes
        )
    with pytest.raises(NotImplementedError, match="Compression"):
        await _async_recv_bounded_message(
            _RawFrameStream(b"\x01" + struct.pack(">I", 0)), MagicMock(), bytes
        )
    with pytest.raises(GrpcProtocolError, match="body"):
        await _async_recv_bounded_message(
            _RawFrameStream(b"\x00" + struct.pack(">I", 2), b"x"),
            MagicMock(),
            bytes,
        )


async def test_bounded_stream_dispatches_and_records_received_message() -> None:
    stream = object.__new__(BoundedStream)
    raw = _RawFrameStream(b"\x00" + struct.pack(">I", 3), b"abc")
    stream._recv_initial_metadata_done = False
    stream._wrapper = nullcontext()
    stream._stream = raw
    stream._codec = SimpleNamespace(decode=MagicMock(return_value="decoded"))
    stream._recv_type = bytes
    stream._dispatch = SimpleNamespace(
        recv_message=AsyncMock(return_value=("dispatched",))
    )
    stream._messages_received = 0

    async def receive_metadata() -> None:
        stream._recv_initial_metadata_done = True

    stream.recv_initial_metadata = AsyncMock(side_effect=receive_metadata)

    assert await stream.recv_message() == "dispatched"
    stream.recv_initial_metadata.assert_awaited_once_with()
    assert stream._messages_received == 1
    assert raw.connection.messages_received == 1
    assert raw.connection.last_message_received is not None

    raw.chunks = iter([b""])
    stream._recv_initial_metadata_done = True
    assert await stream.recv_message() is None


async def test_every_rpc_entry_point_raises_the_failed_dial() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(side_effect=TransportError("offline"))

    calls = (
        client.async_get_info(),
        client.async_get_state(),
        client.async_get_property("state"),
        client.async_get_collection_count("history"),
        client.async_get_collection_entries("history"),
        client.async_get_tracked_collection_entries("history"),
        anext(client.async_subscribe_collection_entries("live_map")),
        client._connection._async_send_channel_payload("user_command", b"payload"),
    )
    for call in calls:
        with pytest.raises(TransportError, match="offline"):
            await call
    assert client._connection.async_channel.await_count == len(calls)


async def test_get_info_maps_response_and_grpc_errors(monkeypatch) -> None:
    response = SimpleNamespace(
        serial_number="serial",
        name="Robot",
        hostname="robot.invalid",
        port=16320,
        ip4_address="192.0.2.1",
        ip6_address="2001:db8::1",
        encrypted=True,
        requires_auth=True,
        network_auth=True,
        hardware_revision="test",
    )

    class Stub:
        def __init__(self, channel):
            self.GetBotInfo = AsyncMock(return_value=response)

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.HermesDiscoveryRPCStub", Stub
    )
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    assert (await client.async_get_info()).serial_number == "serial"

    for status, error_type in (
        (Status.UNAUTHENTICATED, AuthenticationRequiredError),
        (Status.UNAVAILABLE, CannotConnectError),
    ):
        Stub.__init__ = lambda self, channel, status=status: setattr(
            self, "GetBotInfo", AsyncMock(side_effect=GRPCError(status, "failed"))
        )
        with pytest.raises(error_type):
            await client.async_get_info()


async def test_handshake_needs_a_credential_and_maps_errors(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    channel = object()
    await client._connection._async_handshake(channel)
    client._connection._credential = _credential()

    class Stub:
        def __init__(self, channel):
            self.Handshake = AsyncMock(side_effect=TimeoutError())

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_connection.HermesStub", Stub
    )
    with pytest.raises(RequestTimeoutError, match="timed out"):
        await client._connection._async_handshake(channel)

    for status, error_type in (
        (Status.UNAUTHENTICATED, AuthenticationRequiredError),
        (Status.INTERNAL, ProtocolError),
    ):
        Stub.__init__ = lambda self, channel, status=status: setattr(
            self, "Handshake", AsyncMock(side_effect=GRPCError(status, "failed"))
        )
        with pytest.raises(error_type):
            await client._connection._async_handshake(channel)


async def test_state_read_is_repeated_once_after_a_transport_failure() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    payload = KabukiOutputWire(states=[106]).SerializeToString()
    client.async_get_property = AsyncMock(
        side_effect=[TransportError("stale stream"), payload]
    )

    state = await client.async_get_state()

    assert state.activity is RobotActivity.DOCKED
    assert client.async_get_property.await_args_list == [
        mock_call("kabuki_state"),
        mock_call("kabuki_state"),
    ]


@pytest.mark.parametrize(
    "failures",
    [
        [TransportError("stale stream"), TransportError("still down")],
        [RequestTimeoutError("silent")],
        [ProtocolError("no value")],
    ],
    ids=["second transport failure", "timeout", "unusable answer"],
)
async def test_state_read_raises_what_one_repeat_does_not_cure(failures) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    client.async_get_property = AsyncMock(side_effect=failures)

    with pytest.raises(type(failures[-1]), match=str(failures[-1])):
        await client.async_get_state()

    assert client.async_get_property.await_count == len(failures)


async def test_state_read_does_not_repeat_a_failed_dial() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(side_effect=TransportError("offline"))

    with pytest.raises(TransportError, match="offline"):
        await client.async_get_state()

    client._connection.async_channel.assert_awaited_once_with()


async def test_state_subscription_decodes_updates_and_rejects_malformed() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    valid = KabukiOutputWire(states=[106]).SerializeToString()

    async def entries(_name):
        yield HermesCollectionEntry(b"", valid)
        yield HermesCollectionEntry(b"", b"\x0a\xff")

    client.async_subscribe_collection_entries = entries
    updates = client.async_subscribe_state()

    assert (await anext(updates)).activity is RobotActivity.DOCKED
    with pytest.raises(CannotConnectError, match="malformed subscribed"):
        await anext(updates)


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (_collection_response(direct=b"direct"), b"direct"),
        (_collection_response(deprecated=b"legacy"), b"legacy"),
        (_collection_response(fast=b"fast"), b"fast"),
    ],
)
async def test_get_property_accepts_all_verified_value_encodings(
    monkeypatch, response, expected
) -> None:
    stream = _Stream(response)
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    assert await client.async_get_property("state") == expected
    assert stream.request.initial_request.collection_name == "state"


async def test_get_property_rejects_missing_empty_and_grpc_failures(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())

    for response, message in (
        (None, "no value"),
        (SimpleNamespace(HasField=lambda field: False), "no value"),
        (_collection_response(), "empty value"),
    ):
        method = _OpenMethod(_Stream(response))
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_collections.HermesStub",
            lambda channel, method=method: SimpleNamespace(FetchCollection=method),
        )
        with pytest.raises(CannotConnectError, match=message):
            await client.async_get_property("state")

    for error, error_type in (
        (TimeoutError(), CannotConnectError),
        (OSError("reset"), CannotConnectError),
        (StreamTerminatedError("dropped"), CannotConnectError),
        (GrpcProtocolError("bad frame"), CannotConnectError),
        (GRPCError(Status.UNAUTHENTICATED, "auth"), AuthenticationRequiredError),
        (GRPCError(Status.INTERNAL, "failed"), CannotConnectError),
    ):
        method = _OpenMethod(_Stream(error=error))
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_collections.HermesStub",
            lambda channel, method=method: SimpleNamespace(FetchCollection=method),
        )
        with pytest.raises(error_type):
            await client.async_get_property("state")
