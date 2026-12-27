"""Certificate-pinned Hermes transport with bounded gRPC message decoding."""

from __future__ import annotations

import asyncio
import socket
import ssl
import struct
from time import get_clock_info, monotonic
from types import TracebackType
from typing import Any, cast

import grpclib
from grpclib.client import Channel, Handler, Stream
from grpclib.config import Configuration
from grpclib.exceptions import ProtocolError as GrpcProtocolError
from grpclib.exceptions import StreamTerminatedError
from grpclib.protocol import Connection, H2Protocol
from grpclib.utils import DeadlineWrapper, Wrapper
from h2 import connection as h2_connection
from h2.errors import ErrorCodes
from h2.events import ConnectionTerminated, Event
from h2.exceptions import H2Error
from h2.exceptions import ProtocolError as H2ProtocolError

from .exceptions import InvalidRobotCertificateError, ProtocolError
from .proto.hermes_pb2 import CollectionResponse
from .tls import validate_certificate

MAX_HERMES_MESSAGE_BYTES = 16 * 1024 * 1024
# A ping the robot has not answered after this long means the link is dead.
KEEPALIVE_TIMEOUT_SECONDS = 10.0
LOOKUP_TIMEOUT_SECONDS = 5.0
# The robot ends a connection at its 1,000th request and fails what is in
# flight. The gap leaves room for what is sent while a replacement is dialed.
REQUEST_BUDGET = 900

# asyncio runs a timer up to one clock tick before its time.
_TIMER_SLACK = get_clock_info("monotonic").resolution

TRANSPORT_ERRORS = (OSError, StreamTerminatedError, GrpcProtocolError, H2Error)
# grpclib has no public hook for a message-size limit, a stream or connection
# class, or a GOAWAY's error code. This module reaches into the internals of
# exactly this version, so it refuses to load with another.
_GRPCLIB_VERSION = "0.4.9"


def _require_grpclib(version: str) -> None:
    """Fail unless ``version`` is the grpclib whose internals this module uses."""
    if version != _GRPCLIB_VERSION:
        raise ImportError(
            f"the Matic client needs grpclib {_GRPCLIB_VERSION}, found {version}"
        )


_require_grpclib(grpclib.__version__)


async def async_cancel_stream(stream: object) -> None:
    """Cancel a bounded read without failing on an already-closed stream.

    Live robots reset collection streams on their side once the reader stops
    consuming; cancellation is cleanup, and the collected data stays valid.
    """
    try:
        await stream.cancel()  # type: ignore[attr-defined]
    except TRANSPORT_ERRORS:
        pass


def response_value_bytes(response: CollectionResponse) -> bytes:
    """Return bytes from every Hermes value transport supported by the robot."""
    value = response.value
    payload = value.value_bytes
    if not payload:
        payload = value.value_bytes_deprecated
    if not payload and value.HasField("fast_bytes"):
        payload = value.fast_bytes.bytes
    return bytes(payload)


async def _async_recv_bounded_message(
    stream: Any,
    codec: Any,
    message_type: type[Any],
    *,
    max_bytes: int | None = None,
) -> Any | None:
    """Decode one gRPC frame after validating its declared byte length."""
    metadata = await stream.recv_data(5)
    if not metadata:
        return None
    if len(metadata) != 5:
        raise GrpcProtocolError("truncated gRPC message header")
    if struct.unpack("?", metadata[:1])[0]:
        raise NotImplementedError("Compression not implemented")
    message_length = struct.unpack(">I", metadata[1:])[0]
    message_limit = (
        MAX_HERMES_MESSAGE_BYTES
        if max_bytes is None
        else min(max_bytes, MAX_HERMES_MESSAGE_BYTES)
    )
    if message_length > message_limit:
        raise ProtocolError("Hermes response exceeds the message byte limit")
    message_bytes = await stream.recv_data(message_length)
    if len(message_bytes) != message_length:
        raise GrpcProtocolError("truncated gRPC message body")
    return codec.decode(message_bytes, message_type)


class _StreamWakeup(Wrapper):
    """Balance only the cancellation requests used to wake broken streams."""

    def __init__(self) -> None:
        super().__init__()
        self._entered: dict[asyncio.Task[Any], tuple[int, int]] = {}
        self._wakes: dict[asyncio.Task[Any], int] = {}

    def __enter__(self) -> None:
        super().__enter__()
        task = asyncio.current_task()
        assert task is not None
        depth, baseline = self._entered.get(task, (0, task.cancelling()))
        self._entered[task] = (depth + 1, baseline)

    def cancel(self, error: Exception) -> None:
        self._error = error
        for task in self._tasks:
            # Registered tasks are still inside their synchronous wrapper.
            task.cancel()
            self._wakes[task] = self._wakes.get(task, 0) + 1
        self.cancelled = True

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        task = asyncio.current_task()
        assert task is not None
        depth, baseline = self._entered[task]
        if depth == 1:
            del self._entered[task]
            self._tasks.discard(task)
        else:
            self._entered[task] = (depth - 1, baseline)
        for _ in range(self._wakes.pop(task, 0)):
            task.uncancel()
        if self._error is None:
            return
        # A close can share an event-loop tick with a caller cancellation or
        # its enclosing asyncio.timeout(). Never replace that cancellation.
        if task.cancelling() > baseline:
            if not isinstance(exc_value, asyncio.CancelledError):
                raise asyncio.CancelledError
            return
        self.cancel_failed = exc_type is not asyncio.CancelledError
        raise self._error


class _DeadlineStreamWakeup(_StreamWakeup, DeadlineWrapper):
    """Retain grpclib's deadline timer with the same wakeup ownership."""


class BoundedStream(Stream[Any, Any]):
    """grpclib client stream with a preallocation message-size guard.

    It reads grpclib 0.4.9's private stream state; ``_patch_grpclib`` applies it.
    """

    message_byte_limit: int | None = None

    async def __aenter__(self) -> BoundedStream:
        # grpclib pins its deadline callback to the wrapper at stream entry.
        if self._deadline is None:
            self._wrapper = _StreamWakeup()
        else:
            wrapper = _DeadlineStreamWakeup()
            self._wrapper = wrapper
            scope = wrapper.start(self._deadline)
            cast(Any, self)._wrapper_ctx = scope
            scope.__enter__()
        self._channel._calls_started += 1
        self._channel._last_call_started = monotonic()
        cast(PinnedChannel, self._channel).stream_opened()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: TracebackType | None,
    ) -> None:
        try:
            await super().__aexit__(exc_type, exc_val, exc_tb)
        finally:
            cast(PinnedChannel, self._channel).stream_closed()

    async def recv_message(self) -> Any | None:
        if not self._recv_initial_metadata_done:
            await self.recv_initial_metadata()

        with self._wrapper:
            message = await _async_recv_bounded_message(
                self._stream,
                self._codec,
                self._recv_type,
                max_bytes=self.message_byte_limit,
            )
            if message is None:
                return None
            (message,) = await self._dispatch.recv_message(message)
            self._messages_received += 1
            self._stream.connection.messages_received += 1
            self._stream.connection.last_message_received = monotonic()
            return message


async def async_connection_candidates(
    host: str, hostname: str | None, port: int
) -> list[str]:
    """Return resolved robot addresses with IPv4 preferred over IPv6."""
    candidates: list[tuple[int, str]] = []
    if hostname:
        try:
            # A resolver without an answer can keep its caller waiting a long time.
            # Its TimeoutError is an OSError, so the saved address comes next.
            async with asyncio.timeout(LOOKUP_TIMEOUT_SECONDS):
                addresses = await asyncio.get_running_loop().getaddrinfo(
                    hostname.rstrip("."),
                    port,
                    type=socket.SOCK_STREAM,
                )
        except OSError:
            addresses = []
        for family, _type, _protocol, _canonical_name, sockaddr in addresses:
            if family in (socket.AF_INET, socket.AF_INET6):
                candidates.append(
                    (0 if family == socket.AF_INET else 1, str(sockaddr[0]))
                )

    candidates.append((2, host))
    return list(dict.fromkeys(address for _rank, address in sorted(candidates)))


class _Link(Handler):
    """Record when the connection ends and whether the robot refused its pings."""

    def __init__(self) -> None:
        self.lost = asyncio.Event()
        self.too_many_pings = False
        self.end_reason: str | None = None

    def note_end(self, reason: str) -> None:
        """Keep the initiating cause, not the resulting socket close."""
        if self.end_reason is None:
            self.end_reason = reason

    def close(self) -> None:
        super().close()
        self.lost.set()


_H2_RECEIVE_CODES = {
    ErrorCodes.FLOW_CONTROL_ERROR: "h2_flow_control_error",
    ErrorCodes.FRAME_SIZE_ERROR: "h2_frame_size_error",
    ErrorCodes.STREAM_CLOSED: "h2_stream_closed",
}


def _h2_receive_reason(error: H2ProtocolError) -> str:
    """Classify a local parser failure without retaining exception text."""
    coded = _H2_RECEIVE_CODES.get(error.error_code)
    if coded is not None:
        return coded

    # h2 uses the same PROTOCOL_ERROR code for header validation and state
    # errors. The originating parser stage is useful even when the message
    # contains a peer header or stream identifier. Unfamiliar stages stay
    # generic, including if a future h2 version moves a parser.
    # Called only for a raised exception caught by _Connection.feed.
    trace = cast(TracebackType, error.__traceback__)
    while trace.tb_next is not None:
        trace = trace.tb_next
    frame = trace.tb_frame
    module = frame.f_globals.get("__name__")
    name = frame.f_code.co_name
    if module == "h2.utilities" or (
        module == "h2.connection" and name == "_decode_headers"
    ):
        return "h2_header_error"
    if module == "h2.stream":
        return "h2_stream_protocol_error"
    if module == "h2.connection" and name == "process_input":
        return "h2_connection_state_error"
    return "h2_protocol_error"


class _Connection(Connection):
    """Record receive failures; abort if the peer stops answering pings."""

    link: _Link
    # The robot's GOAWAY, kept as h2 decodes it.
    goaway: ConnectionTerminated | None = None

    def feed(self, data: bytes) -> list[Event]:
        try:
            return super().feed(data)
        except H2ProtocolError as error:
            if self.goaway is not None:
                # A robot may finish sending after it announces the close, but
                # h2 rejects every frame behind a GOAWAY and drops the events
                # of the whole read, the GOAWAY among them. Hand it on, without
                # the error h2 queued for the robot: the close is the robot's,
                # and a refused ping must still slow the next connection's.
                self._connection.clear_outbound_data_buffer()
                return [self.goaway]
            # grpclib closes all streams inside data_received. The supervisor
            # can observe that close before asyncio reports connection_lost.
            self.link.note_end(_h2_receive_reason(error))
            raise

    def keep_goaway(self) -> None:
        """Note the first GOAWAY before h2 reads the frames behind it."""
        # Neither name is public. An h2 without them only loses the reason of
        # a close with frames behind it; the robot stays reachable.
        goaway_frame = getattr(h2_connection, "GoAwayFrame", None)
        frames = getattr(self._connection, "_frame_dispatch_table", {})
        receive = frames.get(goaway_frame)
        if receive is None:
            return

        def received(frame: object) -> tuple[list[Any], list[Event]]:
            replies, events = receive(frame)
            if self.goaway is None:
                self.goaway = next(
                    event for event in events if isinstance(event, ConnectionTerminated)
                )
            return replies, events

        frames[goaway_frame] = received

    def close(self) -> None:
        # A TLS close waits for the peer's reply, and a silent peer sends none.
        if self._ping_timed_out() and not self.is_closing():
            self.link.note_end("ping_timeout")
            self._transport.abort()
        super().close()

    def _ping_timed_out(self) -> bool:
        """Whether this close is the ping timeout, not a close with a ping in flight."""
        timeout = self._close_by_ping_handler
        return (
            timeout is not None
            and timeout.when() <= asyncio.get_running_loop().time() + _TIMER_SLACK
        )


class _Protocol(H2Protocol):
    """Note a GOAWAY that asks for calm before grpclib closes on it."""

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        super().connection_made(transport)
        _patch_grpclib(self)

    def connection_lost(self, exc: BaseException | None) -> None:
        cast(_Link, self.handler).note_end(
            "socket_closed" if exc is None else "socket_error"
        )
        super().connection_lost(exc)


def _patch_grpclib(target: Stream[Any, Any] | _Protocol) -> None:
    """Give a grpclib object the behaviour grpclib has no public hook for.

    A stream becomes a ``BoundedStream``. A protocol's connection becomes a
    ``_Connection``, which keeps the robot's GOAWAY, and its GOAWAY handler
    records ENHANCE_YOUR_CALM first.
    grpclib 0.4.9's Stream and Connection have no slots, so switching an
    instance to a behaviour-only subclass keeps its state.
    """
    if isinstance(target, Stream):
        cast(Any, target).__class__ = BoundedStream
        return
    cast(Any, target.connection).__class__ = _Connection
    link = cast(_Link, target.handler)
    connection = cast(_Connection, target.connection)
    connection.link = link
    connection.keep_goaway()
    processors = cast(dict[type, Any], target.processor.processors)
    close = processors[ConnectionTerminated]

    def terminated(event: ConnectionTerminated) -> None:
        link.too_many_pings = event.error_code == ErrorCodes.ENHANCE_YOUR_CALM
        link.note_end(
            "peer_goaway_calm"
            if link.too_many_pings
            else "peer_goaway_clean"
            if event.error_code == ErrorCodes.NO_ERROR
            else "peer_goaway_error"
        )
        close(event)

    processors[ConnectionTerminated] = terminated


class PinnedChannel(Channel):
    """gRPC channel for one pinned connection to the robot.

    It dials once. ``lost`` is set when that connection ends, and the
    supervisor replaces the channel, so every connection gets the pin and the
    Hermes handshake. grpclib sends a keepalive ping every
    ``keepalive_seconds`` while a stream is open, and the connection is
    aborted when one goes unanswered.
    """

    def __init__(
        self,
        host: str,
        port: int,
        *,
        ssl: ssl.SSLContext,
        expected_hostname: str | None,
        expected_serial: str | None,
        expected_fingerprint: str | None,
        keepalive_seconds: float,
    ) -> None:
        super().__init__(
            host,
            port,
            ssl=ssl,
            config=Configuration(
                _keepalive_time=keepalive_seconds,
                _keepalive_timeout=KEEPALIVE_TIMEOUT_SECONDS,
                # A watched stream can stay quiet for hours: never stop pinging.
                _http2_max_pings_without_data=0,
                # grpclib skips a ping sent sooner than this after the last one.
                _http2_min_sent_ping_interval_without_data=keepalive_seconds / 2,
            ),
        )
        self._expected_hostname = expected_hostname
        self._expected_serial = expected_serial
        self._expected_fingerprint = expected_fingerprint
        self._link = _Link()
        self.lost = self._link.lost
        self.requests = 0
        # Set once ``REQUEST_BUDGET`` is spent.
        self.worn = asyncio.Event()
        self._streams = 0
        # Set while no request or subscription is open.
        self.idle = asyncio.Event()
        self.idle.set()

    @property
    def too_many_pings(self) -> bool:
        """Whether the robot ended the connection with ENHANCE_YOUR_CALM."""
        return self._link.too_many_pings

    @property
    def end_reason(self) -> str:
        """Return the initiating close category, never a peer debug string."""
        return self._link.end_reason or "unknown"

    def request(self, *args: Any, **kwargs: Any) -> Stream[Any, Any]:
        """Create the bounded stream used by every generated Hermes stub."""
        self.requests += 1
        if self.requests >= REQUEST_BUDGET:
            self.worn.set()
        stream = super().request(*args, **kwargs)
        _patch_grpclib(stream)
        return stream

    def stream_opened(self) -> None:
        """Count a stream that must end before this channel may close."""
        self._streams += 1
        self.idle.clear()

    def stream_closed(self) -> None:
        """Mark the channel idle when its last stream ends."""
        self._streams -= 1
        if not self._streams:
            self.idle.set()

    def close(self) -> None:
        """Close the connection; a closed channel never dials again."""
        super().close()
        self.lost.set()

    def _protocol_factory(self) -> H2Protocol:
        return _Protocol(self._link, self._config, self._h2_config)

    async def _create_connection(self) -> H2Protocol:
        # grpclib redials a lost connection on the next request. Refuse, so
        # the supervisor is the only one that dials.
        if self.lost.is_set():
            raise ConnectionResetError("Hermes connection was lost")
        protocol = await super()._create_connection()
        try:
            ssl_object = cast(
                "ssl.SSLObject | None",
                protocol.connection._transport.get_extra_info("ssl_object"),
            )
            self._validate_peer(ssl_object)
        except BaseException:
            protocol.processor.close()
            raise
        return protocol

    def _validate_peer(self, ssl_object: ssl.SSLObject | None) -> None:
        """Enforce the pinned identity against the live TLS session."""
        certificate = (
            ssl_object.getpeercert(binary_form=True) if ssl_object is not None else None
        )
        if not certificate:
            raise InvalidRobotCertificateError("peer did not present a certificate")
        validate_certificate(
            certificate,
            expected_hostname=self._expected_hostname,
            expected_serial=self._expected_serial,
            expected_fingerprint=self._expected_fingerprint,
        )
