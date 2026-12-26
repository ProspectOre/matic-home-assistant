"""Pinned Hermes session and authenticated writes."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import (
    AsyncIterator,
    Awaitable,
    Callable,
)
from contextlib import ExitStack, asynccontextmanager, nullcontext

from google.protobuf.message import DecodeError
from grpclib.const import Status
from grpclib.exceptions import GRPCError

from .auth import HermesCredential
from .commands import (
    HermesConnectionKind,
    encode_user_data,
)
from .exceptions import (
    AuthenticationRequiredError,
    ConfirmationInterrupted,
    EndpointUnsupportedError,
    MaticError,
    ProtocolError,
    RequestTimeoutError,
    TransportError,
)
from .models import RobotInfo
from .observations import ActivityJournal, ObservationCallback
from .proto.hermes_grpc import HermesStub
from .proto.hermes_pb2 import (
    ChannelRequest,
    Unit,
)
from .readback import async_stop_interruptible_read
from .start_confirmation import StartChecksChanged, StartConfirmation
from .supervisor import ConnectionSupervisor, LinkEnd
from .tls import async_robot_client_context
from .transport import (
    TRANSPORT_ERRORS,
    PinnedChannel,
    async_connection_candidates,
)

_LOGGER = logging.getLogger(__name__)
HERMES_TARGET_KEY = "hermes-target"
RPC_TIMEOUT = 10.0


class HermesConnection:
    """Own connection behavior for one robot session."""

    def __init__(
        self,
        host: str,
        port: int,
        *,
        hostname: str | None = None,
        serial_number: str | None = None,
        certificate_fingerprint: str | None = None,
        credential: HermesCredential | None = None,
        timezone_identifier: str = "UTC",
        seconds_from_gmt: int = 0,
        observation_callback: ObservationCallback | None = None,
    ) -> None:
        self._host = host
        self._port = port
        self._hostname = hostname
        self._serial_number = serial_number
        self._certificate_fingerprint = certificate_fingerprint
        self._credential = credential
        self._timezone_identifier = timezone_identifier
        self._seconds_from_gmt = seconds_from_gmt
        self._command_health: dict[str, str] = {}
        self.activity_journal = ActivityJournal(observation_callback)
        self.supervisor = ConnectionSupervisor(self._async_open, self._observe_link_end)

    @property
    def pinned_info(self) -> RobotInfo | None:
        """Return what a signed-in connection proves without asking the robot."""
        if (
            self._credential is None
            or self._certificate_fingerprint is None
            or self._serial_number is None
            or self._hostname is None
        ):
            return None
        return RobotInfo(
            serial_number=self._serial_number,
            name="",
            hostname=self._hostname,
            port=self._port,
            ip4_address="",
            ip6_address="",
            encrypted=True,
            requires_auth=True,
            network_auth=False,
            hardware_revision="",
            answered=False,
        )

    def _observe_link_end(
        self, kind: LinkEnd, reason: str, elapsed_ms: int, requests: int
    ) -> None:
        self.activity_journal.record_transport(
            f"hermes_link_{kind}",
            reason=reason,
            elapsed_ms=elapsed_ms,
            requests=requests,
        )

    async def async_channel(self) -> PinnedChannel:
        """Return the supervised channel, or raise why there is none."""
        return await self.supervisor.async_channel()

    async def async_keep_subscribed(
        self, consume: Callable[[], Awaitable[object]]
    ) -> None:
        """Run ``consume``, which reads one subscription, on every connection."""
        await self.supervisor.async_keep_subscribed(consume)

    async def async_shutdown(self) -> None:
        """Close the connection for good and wait for the supervisor to end."""
        await self.supervisor.async_close()

    async def _async_open(self, keepalive_seconds: float) -> PinnedChannel:
        """Dial the robot, pin its certificate and bind this app session."""
        context = await async_robot_client_context()
        error = TransportError("No reachable robot address")
        for host in await async_connection_candidates(
            self._host, self._hostname, self._port
        ):
            channel = PinnedChannel(
                host,
                self._port,
                ssl=context,
                expected_hostname=self._hostname,
                expected_serial=self._serial_number,
                expected_fingerprint=self._certificate_fingerprint,
                keepalive_seconds=keepalive_seconds,
            )
            # Whatever ends this attempt early closes the channel.
            with ExitStack() as unopened:
                unopened.callback(channel.close)
                # The TLS handshake runs here, so the pin is enforced before
                # any request and an unreachable address falls back to the
                # next one. A pinning failure is a security error: it ends
                # the dial.
                try:
                    async with asyncio.timeout(RPC_TIMEOUT):
                        await channel.__connect__()
                except TimeoutError:
                    error = TransportError("Hermes connection timed out")
                    continue
                except TRANSPORT_ERRORS as err:
                    error = TransportError(str(err) or "connection failed")
                    continue
                await self._async_handshake(channel)
                await self._async_send_user_data(channel)
                unopened.pop_all()
                self._host = host
                return channel
        raise error

    @asynccontextmanager
    async def _map_stream_errors(self, description: str) -> AsyncIterator[None]:
        """Raise every failure of one RPC as the Matic error that names its kind.

        Transport covers ``OSError``, grpclib ``StreamTerminatedError`` and
        ``ProtocolError`` and raw ``h2`` errors: robots reset streams
        mid-conversation, seen as ``StreamClosedError``. Messages stay
        non-sensitive.
        """
        try:
            yield
        except TimeoutError as err:
            raise RequestTimeoutError(f"Hermes {description} timed out") from err
        except TRANSPORT_ERRORS as err:
            raise TransportError(f"Hermes {description} connection failed") from err
        except DecodeError as err:
            raise ProtocolError(
                f"Hermes {description} returned an undecodable message"
            ) from err
        except GRPCError as err:
            if err.status is Status.UNAUTHENTICATED:
                raise AuthenticationRequiredError(err.message) from err
            if err.status in (Status.UNIMPLEMENTED, Status.NOT_FOUND):
                raise EndpointUnsupportedError(
                    f"Hermes {description} is not implemented by this firmware"
                ) from err
            raise ProtocolError(err.message or err.status.name) from err

    async def _async_handshake(self, channel: PinnedChannel) -> None:
        """Bind authenticated Hermes context to ``channel``."""
        if self._credential is None:
            return
        async with self._map_stream_errors("handshake"), asyncio.timeout(RPC_TIMEOUT):
            await HermesStub(channel).Handshake(Unit(), metadata=self._metadata)

    async def _async_send_user_data(self, channel: PinnedChannel) -> None:
        """Identify this local app session on ``channel``."""
        if self._credential is None:
            return
        await self._async_send_channel_payload(
            "user_data",
            encode_user_data(
                # user_data carries the app UUID; authentication uses the issued user.
                app_id=self._credential.app_id,
                timezone_identifier=self._timezone_identifier,
                seconds_from_gmt=self._seconds_from_gmt,
                connection_kind=HermesConnectionKind.IP,
            ),
            channel=channel,
        )

    async def _async_send_user_payload(
        self,
        payload: bytes,
        *,
        command_name: str,
        on_transmitted: Callable[[], None] | None = None,
        on_attempted: Callable[[], None] | None = None,
        before_send: Callable[[], Awaitable[None]] | None = None,
        confirmation_cancel: asyncio.Event | None = None,
    ) -> None:
        """Send an encoded command through the authenticated user channel."""
        await self._async_send_channel_payload(
            "user_command",
            payload,
            command_name=command_name,
            on_transmitted=on_transmitted,
            on_attempted=on_attempted,
            before_send=before_send,
            confirmation_cancel=confirmation_cancel,
        )

    async def _async_send_channel_payload(
        self,
        channel_name: str,
        payload: bytes,
        *,
        command_name: str | None = None,
        on_transmitted: Callable[[], None] | None = None,
        on_attempted: Callable[[], None] | None = None,
        channel: PinnedChannel | None = None,
        before_send: Callable[[], Awaitable[None]] | None = None,
        confirmation_cancel: asyncio.Event | None = None,
    ) -> None:
        """Observe every outgoing channel write, including internal cleanup.

        The dial and the credential request pass the ``channel`` they are
        setting up; every other write goes out on the supervised one.
        """
        fields = {"channel": channel_name, "command": command_name or channel_name}
        command_id = self.activity_journal.record("command_requested", **fields)
        try:
            outcome = await self._async_transmit_channel_payload(
                channel or await self.async_channel(),
                channel_name,
                payload,
                command_id,
                command_name=command_name,
                on_transmitted=on_transmitted,
                on_attempted=on_attempted,
                before_send=before_send,
                confirmation_cancel=confirmation_cancel,
            )
        except asyncio.CancelledError:
            self.activity_journal.record(
                "command_result", command_id=command_id, outcome="cancelled", **fields
            )
            raise
        except Exception as err:
            self.activity_journal.record(
                "command_result",
                command_id=command_id,
                outcome="failed",
                error_type=type(err).__name__,
                **fields,
            )
            raise
        self.activity_journal.record(
            "command_result", command_id=command_id, outcome=outcome, **fields
        )

    async def _async_transmit_channel_payload(
        self,
        channel: PinnedChannel,
        channel_name: str,
        payload: bytes,
        command_id: int,
        *,
        command_name: str | None = None,
        on_transmitted: Callable[[], None] | None = None,
        on_attempted: Callable[[], None] | None = None,
        before_send: Callable[[], Awaitable[None]] | None = None,
        confirmation_cancel: asyncio.Event | None = None,
    ) -> str:
        """Send unchanged bytes; record when transport transmission begins."""
        request = ChannelRequest(
            channel_name=channel_name,
            value=payload,
        )
        metadata = dict(self._metadata or {})
        metadata[HERMES_TARGET_KEY] = channel_name
        try:
            async with (
                self._map_stream_errors("command"),
                asyncio.timeout(RPC_TIMEOUT),
            ):
                async with HermesStub(channel).SendToChannel.open(
                    metadata=metadata
                ) as stream:
                    confirmation = (
                        confirmation_cancel
                        if isinstance(confirmation_cancel, StartConfirmation)
                        else None
                    )
                    revision = confirmation.revision if confirmation else None
                    if before_send is not None:
                        await before_send()
                    async with confirmation.wire if confirmation else nullcontext():
                        if confirmation:
                            if confirmation.is_set():
                                raise ConfirmationInterrupted(
                                    "Robot confirmation was interrupted"
                                )
                            if confirmation.paused or confirmation.revision != revision:
                                if command_name == "UPDATE_COVERAGE":
                                    raise StartChecksChanged
                                raise ConfirmationInterrupted(
                                    "Robot start was paused before transmission"
                                )
                        self.activity_journal.record(
                            "command_sending",
                            command_id=command_id,
                            channel=channel_name,
                        )
                        # A failed DATA write can still have reached the peer.
                        if on_attempted is not None:
                            on_attempted()
                        await stream.send_message(request, end=True)
                        # Record only successful DATA writes, before waiting for ACK.
                        if confirmation and command_name in (
                            "START_COVERAGE",
                            "START_CUSTOM_COVERAGE",
                            "UPDATE_QUEUE",
                        ):
                            confirmation.transmitted = True
                        if on_transmitted is not None:
                            on_transmitted()
                    response = await async_stop_interruptible_read(
                        stream.recv_message, confirmation_cancel
                    )
        except MaticError as err:
            self._command_health[channel_name] = type(err).__name__
            raise
        # The response schema is private, so its fields stay unread until
        # fixture evidence exists; whether the robot acknowledged at all is
        # transport-level and safe to observe.
        if response is None:
            self._command_health[channel_name] = "unacknowledged"
            _LOGGER.debug(
                "Hermes %s command stream closed without a response", channel_name
            )
        else:
            self._command_health[channel_name] = "acknowledged"
            _LOGGER.debug(
                "Hermes %s command acknowledged with a %d-byte response",
                channel_name,
                response.ByteSize(),
            )

        return self._command_health[channel_name]

    @property
    def command_health(self) -> dict[str, str]:
        """Return non-sensitive acknowledgment health for sent commands."""
        return dict(self._command_health)

    @property
    def _metadata(self) -> dict[str, str] | None:
        """Return authentication metadata only after pairing."""
        if self._credential is None:
            return None
        return self._credential.metadata()
