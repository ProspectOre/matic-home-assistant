"""Shared fakes and builders for Hermes API path tests."""

from __future__ import annotations

import asyncio
import struct
from types import SimpleNamespace

from grpclib.exceptions import StreamTerminatedError

from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.client.models import (
    RobotOperationalState,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import TokenRequest
from custom_components.matic_robot.client.proto.hermes_pb2 import (
    SequenceId,
)
from tests.wire_builders import _bfield, _fixed64, _vfield


def _credential() -> HermesCredential:
    user = TokenRequest(user_id="40dd38c5-0492-49de-b333-41f16f67471e")
    return HermesCredential(b"synthetic-token", user.SerializeToString())


def _pose_key(mission_id: int) -> bytes:
    return bytes((0x15,)) + struct.pack("<I", mission_id)


def _pose_payload(seconds: int = 1_800_000_000, nanos: int = 0) -> bytes:
    translation = _bfield(1, _bfield(1, struct.pack("<3f", 1.0, 2.0, 0.0)))
    timestamp = _bfield(1, _vfield(1, seconds) + _vfield(2, nanos))
    return _bfield(2, translation) + _bfield(5, timestamp)


class _Stream:
    def __init__(self, response=None, error: Exception | None = None) -> None:
        self.response = response
        self.error = error
        self.request = None

    async def __aenter__(self):
        if self.error:
            raise self.error
        return self

    async def __aexit__(self, *args):
        return None

    async def send_message(self, request, *, end):
        assert end is True
        self.request = request

    async def recv_message(self):
        return self.response

    async def cancel(self):
        self.cancelled = True


class _SequenceStream(_Stream):
    def __init__(self, responses) -> None:
        super().__init__()
        self.responses = iter(responses)

    async def recv_message(self):
        return next(self.responses)


class _BidirectionalSequenceStream(_SequenceStream):
    def __init__(self, responses) -> None:
        super().__init__(responses)
        self.requests = []

    async def send_message(self, request, *, end):
        assert end is False
        self.requests.append(request)


class _BlockingBidirectionalStream(_Stream):
    def __init__(self) -> None:
        super().__init__()
        self.receiving = asyncio.Event()
        self.cancelled = asyncio.Event()

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if exc_val is None:
            await self.cancelled.wait()
        else:
            # grpclib resets the local HTTP/2 stream synchronously when the
            # context exits with an exception such as task cancellation.
            self.cancelled.set()

    async def send_message(self, request, *, end):
        assert end is False
        self.request = request

    async def recv_message(self):
        self.receiving.set()
        await asyncio.Event().wait()

    async def cancel(self):
        self.cancelled.set()


class _HangingCancelBidirectionalStream(_BlockingBidirectionalStream):
    def __init__(self) -> None:
        super().__init__()
        self.exited = asyncio.Event()
        self.cancel_started = asyncio.Event()

    async def __aexit__(self, *args):
        self.exited.set()

    async def cancel(self):
        self.cancel_started.set()
        await asyncio.Event().wait()


class _TimeoutStream(_Stream):
    async def recv_message(self):
        raise TimeoutError


class _FailedSendStream(_Stream):
    async def send_message(self, request, *, end):
        raise StreamTerminatedError("closed before write")


class _OpenMethod:
    def __init__(self, stream: _Stream) -> None:
        self.stream = stream
        self.metadata = None

    def open(self, *, metadata):
        self.metadata = metadata
        return self.stream


def _collection_response(
    *,
    direct: bytes = b"",
    deprecated: bytes = b"",
    fast: bytes | None = None,
    key: bytes = b"key",
    sequence_id: SequenceId | None = None,
):
    value = SimpleNamespace(
        value_bytes=direct,
        value_bytes_deprecated=deprecated,
        fast_bytes=SimpleNamespace(bytes=fast or b""),
        HasField=lambda field: field == "fast_bytes" and fast is not None,
    )
    return SimpleNamespace(
        HasField=lambda field: (
            field == "value" or (field == "sequence_id" and sequence_id is not None)
        ),
        value=value,
        key_bytes=key,
        sequence_id=sequence_id,
    )


class _RawFrameStream:
    def __init__(self, *chunks: bytes) -> None:
        self.chunks = iter(chunks)
        self.requested: list[int] = []
        self.connection = SimpleNamespace(
            messages_received=0, last_message_received=None
        )

    async def recv_data(self, size: int) -> bytes:
        self.requested.append(size)
        return next(self.chunks)


def _schedule_block(room: int, other: int) -> bytes:
    """Build one per-room schedule block shaped like a robot's."""

    def nested_uuid(high: int, low: int) -> bytes:
        return _bfield(2, _bfield(2, _fixed64(1, high) + _fixed64(2, low)))

    target = (
        _bfield(1, _bfield(1, nested_uuid(9, other)))
        + _bfield(2, _bfield(1, b""))
        + _bfield(3, _bfield(3, nested_uuid(0, room)))
    )
    return _bfield(6, _bfield(1, nested_uuid(7, other))) + _bfield(7, target)


def _operational_state_for_codes(*codes, error_codes=()):
    return RobotOperationalState(
        battery_percentage=None,
        state_codes=tuple(codes),
        error_codes=tuple(error_codes),
        charging_idle=106 in codes,
        charging=107 in codes,
        low_charge=206 in codes,
        paused=any(code in codes for code in (120, 200, 302)),
        cleaning=119 in codes,
        returning=104 in codes,
    )


_SYNTHETIC_SINK_POSTURE = bytes.fromhex("0d0000c03f15000000c0220515000080bf")
