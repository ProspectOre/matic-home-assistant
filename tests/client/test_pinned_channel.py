"""The pinned channel: one dial, the pin, keepalive pings and why it ended."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from grpclib.client import Channel
from grpclib.const import Cardinality
from h2.config import H2Configuration
from h2.connection import (
    ConnectionInputs,
    H2Connection,
    H2ConnectionStateMachine,
    _decode_headers,
)
from h2.errors import ErrorCodes
from h2.events import PingReceived
from h2.exceptions import FlowControlError, FrameTooLargeError, StreamClosedError
from h2.exceptions import ProtocolError as H2ProtocolError
from h2.stream import H2StreamStateMachine, StreamInputs
from h2.utilities import HeaderValidationFlags, validate_headers
from hpack import Decoder
from hpack.exceptions import HPACKDecodingError
from hyperframe.frame import DataFrame, GoAwayFrame, PingFrame

from custom_components.matic_robot.client import transport as transport_module
from custom_components.matic_robot.client.exceptions import (
    CertificateMismatchError,
    InvalidRobotCertificateError,
)
from custom_components.matic_robot.client.transport import BoundedStream, PinnedChannel

REQUEST_HEADERS = [
    (":method", "POST"),
    (":scheme", "https"),
    (":path", "/hermes.Test/Watch"),
    (":authority", "robot.invalid"),
]


def _channel(keepalive_seconds: float = 60.0, **pins: str | None) -> PinnedChannel:
    return PinnedChannel(
        "192.0.2.1",
        16320,
        ssl=object(),  # type: ignore[arg-type]
        expected_hostname=pins.get("hostname"),
        expected_serial=pins.get("serial"),
        expected_fingerprint=None,
        keepalive_seconds=keepalive_seconds,
    )


class _Robot:
    """The far end of one connection: an h2 server that answers until silenced."""

    def __init__(self, channel: PinnedChannel) -> None:
        self.silent = False
        self.pings = 0
        self.aborted = asyncio.Event()
        self.h2 = H2Connection(H2Configuration(client_side=False))
        self.h2.initiate_connection()
        self.transport = MagicMock(spec=asyncio.Transport)
        self.transport.get_extra_info.return_value = None
        self.transport.is_closing.return_value = False
        self.transport.write.side_effect = self._received
        self.transport.abort.side_effect = self.aborted.set
        self.protocol = channel._protocol_factory()
        self.protocol.connection_made(self.transport)

    def _received(self, data: bytes) -> None:
        events = self.h2.receive_data(data)
        self.pings += sum(isinstance(event, PingReceived) for event in events)
        if not self.silent:
            self.send()

    def send(self) -> None:
        """Deliver what the server has queued, as the event loop would."""
        asyncio.get_running_loop().call_soon(
            self.protocol.data_received, self.h2.data_to_send()
        )

    def open_stream(self) -> None:
        connection = self.protocol.connection
        connection._connection.send_headers(1, REQUEST_HEADERS)
        connection.flush()


@pytest.fixture
def quick_ping_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    """Give up on a ping after 20 ms, not 10 s; the logic is unchanged."""
    monkeypatch.setattr(transport_module, "KEEPALIVE_TIMEOUT_SECONDS", 0.02)


@pytest.mark.usefixtures("quick_ping_timeout")
async def test_unanswered_ping_aborts_the_connection() -> None:
    channel = _channel(keepalive_seconds=0.02)
    robot = _Robot(channel)

    # No stream is open, so nothing is pinged.
    await asyncio.sleep(0.06)
    assert robot.pings == 0

    robot.open_stream()
    robot.silent = True
    async with asyncio.timeout(1):
        await robot.aborted.wait()
    assert robot.pings == 1
    assert not channel.lost.is_set()

    robot.protocol.connection_lost(None)
    assert channel.lost.is_set()
    assert not channel.too_many_pings
    assert channel.end_reason == "ping_timeout"


@pytest.mark.usefixtures("quick_ping_timeout")
async def test_answered_pings_keep_the_connection_open() -> None:
    channel = _channel(keepalive_seconds=0.02)
    robot = _Robot(channel)
    robot.open_stream()

    await asyncio.sleep(0.15)

    assert robot.pings >= 2
    assert not robot.aborted.is_set()
    assert not channel.lost.is_set()
    channel._protocol = robot.protocol
    channel.close()
    robot.transport.close.assert_called_once_with()
    robot.transport.abort.assert_not_called()


async def test_closing_with_a_ping_in_flight_closes_without_aborting() -> None:
    channel = _channel()
    robot = _Robot(channel)
    robot.open_stream()
    # Deliver the robot's reply to the open stream before it goes quiet.
    await asyncio.sleep(0)
    robot.silent = True
    connection = robot.protocol.connection
    connection._ping_handle.cancel()
    connection._ping()
    assert robot.pings == 1

    channel._protocol = robot.protocol
    channel.close()

    robot.transport.close.assert_called_once_with()
    robot.transport.abort.assert_not_called()


@pytest.mark.parametrize(
    ("code", "too_many_pings", "reason"),
    [
        (ErrorCodes.ENHANCE_YOUR_CALM, True, "peer_goaway_calm"),
        (ErrorCodes.NO_ERROR, False, "peer_goaway_clean"),
        (ErrorCodes.INTERNAL_ERROR, False, "peer_goaway_error"),
    ],
)
async def test_goaway_ends_the_connection_and_tells_refused_pings_apart(
    code: ErrorCodes, too_many_pings: bool, reason: str
) -> None:
    channel = _channel()
    robot = _Robot(channel)

    robot.h2.close_connection(code, b"too_many_pings")
    robot.protocol.data_received(robot.h2.data_to_send())

    assert channel.lost.is_set()
    assert channel.too_many_pings is too_many_pings
    robot.protocol.connection_lost(OSError("private socket detail"))
    assert channel.end_reason == reason


def _late_ping() -> bytes:
    frame = PingFrame(0)
    frame.opaque_data = b"late0000"
    return frame.serialize()


def _late_data() -> bytes:
    return DataFrame(1, b"late").serialize()


def _second_goaway() -> bytes:
    frame = GoAwayFrame(0)
    frame.error_code = ErrorCodes.INTERNAL_ERROR
    return frame.serialize() + _late_ping()


@pytest.mark.parametrize("late", [_late_ping, _late_data, _second_goaway])
@pytest.mark.parametrize(
    ("code", "too_many_pings", "reason"),
    [
        (ErrorCodes.ENHANCE_YOUR_CALM, True, "peer_goaway_calm"),
        (ErrorCodes.NO_ERROR, False, "peer_goaway_clean"),
    ],
)
async def test_frames_behind_a_goaway_do_not_hide_it(
    late: Callable[[], bytes], code: ErrorCodes, too_many_pings: bool, reason: str
) -> None:
    channel = _channel()
    robot = _Robot(channel)
    robot.open_stream()
    await asyncio.sleep(0)
    robot.transport.write.reset_mock()

    # One read holds the GOAWAY and what the robot sent after it.
    robot.h2.close_connection(code)
    robot.protocol.data_received(robot.h2.data_to_send() + late())

    assert channel.lost.is_set()
    assert channel.too_many_pings is too_many_pings
    assert channel.end_reason == reason
    # The robot did nothing wrong, so it is not sent a protocol error.
    robot.transport.write.assert_not_called()


async def test_an_h2_without_the_goaway_hook_still_connects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(transport_module, "h2_connection", SimpleNamespace())
    channel = _channel()
    robot = _Robot(channel)
    robot.h2.close_connection()

    robot.protocol.data_received(robot.h2.data_to_send() + _late_ping())

    assert channel.lost.is_set()
    assert channel.end_reason == "h2_connection_state_error"


@pytest.mark.parametrize(
    ("error", "reason"),
    [(None, "socket_closed"), (OSError("private socket detail"), "socket_error")],
)
async def test_socket_loss_without_goaway_is_distinct(error, reason) -> None:
    channel = _channel()
    assert channel.end_reason == "unknown"
    robot = _Robot(channel)
    robot.protocol.connection_lost(error)
    assert channel.lost.is_set()
    assert channel.end_reason == reason


def _reject_connection_state() -> None:
    H2ConnectionStateMachine().process_input(ConnectionInputs.RECV_DATA)


def _reject_stream_state() -> None:
    H2StreamStateMachine(1).process_input(StreamInputs.RECV_END_STREAM)


def _reject_headers() -> None:
    tuple(validate_headers([], HeaderValidationFlags(True, False, True, False)))


def _reject_header_decode() -> None:
    decoder = MagicMock(spec=Decoder)
    decoder.decode.side_effect = HPACKDecodingError("private header decode detail")
    _decode_headers(decoder, b"")


@pytest.mark.parametrize(
    ("rejection", "reason"),
    [
        (H2ProtocolError("private protocol detail"), "h2_protocol_error"),
        (FlowControlError("private flow detail"), "h2_flow_control_error"),
        (FrameTooLargeError("private frame detail"), "h2_frame_size_error"),
        (StreamClosedError(7), "h2_stream_closed"),
        (_reject_connection_state, "h2_connection_state_error"),
        (_reject_stream_state, "h2_stream_protocol_error"),
        (_reject_headers, "h2_header_error"),
        (_reject_header_decode, "h2_header_error"),
    ],
)
async def test_h2_reader_rejection_is_recorded_before_streams_wake(
    monkeypatch: pytest.MonkeyPatch, rejection, reason: str
) -> None:
    channel = _channel()
    robot = _Robot(channel)
    await asyncio.sleep(0)

    def reject(_data: bytes) -> None:
        if isinstance(rejection, H2ProtocolError):
            raise rejection
        rejection()

    # Simulate the parser rejecting input, not a peer GOAWAY or socket
    # callback. grpclib closes the connection and wakes every stream at once.
    monkeypatch.setattr(robot.protocol.connection._connection, "receive_data", reject)
    robot.protocol.data_received(b"")
    assert channel.lost.is_set()
    assert channel.end_reason == reason
    assert not channel.too_many_pings

    robot.protocol.connection_lost(OSError("private socket detail"))
    assert channel.end_reason == reason
    robot.transport.close.assert_called_once_with()
    robot.transport.abort.assert_not_called()


async def test_closed_channel_never_dials_again() -> None:
    """grpclib would redial on the next request, past the supervisor."""
    channel = _channel()
    channel.close()

    assert channel.lost.is_set()
    with pytest.raises(ConnectionResetError, match="lost"):
        await channel.__connect__()


class _Protocol:
    def __init__(self, certificate: bytes | None) -> None:
        ssl_object = SimpleNamespace(getpeercert=lambda binary_form: certificate)
        transport = SimpleNamespace(
            get_extra_info=lambda name: ssl_object if name == "ssl_object" else None
        )
        self.connection = SimpleNamespace(_transport=transport)
        self.processor = SimpleNamespace(close=MagicMock())


@pytest.mark.parametrize("certificate", [b"pinned-cert", b"other-cert"])
async def test_dial_checks_the_pin_and_closes_a_connection_that_fails_it(
    monkeypatch: pytest.MonkeyPatch, certificate: bytes
) -> None:
    protocol = _Protocol(certificate)

    async def dial(self: Channel) -> _Protocol:
        return protocol

    def validate(certificate: bytes, **expected: str | None) -> None:
        assert expected == {
            "expected_hostname": "matic-example",
            "expected_serial": "serial",
            "expected_fingerprint": None,
        }
        if certificate != b"pinned-cert":
            raise CertificateMismatchError("robot certificate changed")

    monkeypatch.setattr(Channel, "_create_connection", dial)
    monkeypatch.setattr(transport_module, "validate_certificate", validate)
    channel = _channel(hostname="matic-example", serial="serial")

    if certificate == b"pinned-cert":
        assert await channel._create_connection() is protocol
        protocol.processor.close.assert_not_called()
    else:
        with pytest.raises(CertificateMismatchError):
            await channel._create_connection()
        protocol.processor.close.assert_called_once_with()


async def test_peer_without_a_certificate_is_rejected() -> None:
    channel = _channel()

    with pytest.raises(InvalidRobotCertificateError, match="did not present"):
        channel._validate_peer(None)
    with pytest.raises(InvalidRobotCertificateError, match="did not present"):
        channel._validate_peer(SimpleNamespace(getpeercert=lambda binary_form: None))  # type: ignore[arg-type]


async def test_every_rpc_reads_through_the_bounded_stream() -> None:
    channel = _channel()

    stream = channel.request("/hermes.Test/Read", Cardinality.UNARY_UNARY, bytes, bytes)

    assert isinstance(stream, BoundedStream)
    channel.close()


def test_another_grpclib_version_fails_to_load() -> None:
    transport_module._require_grpclib("0.4.9")

    with pytest.raises(ImportError, match=r"needs grpclib 0\.4\.9, found 0\.5\.0"):
        transport_module._require_grpclib("0.5.0")
