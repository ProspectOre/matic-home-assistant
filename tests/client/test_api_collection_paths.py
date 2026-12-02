"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from google.protobuf.message import DecodeError
from grpclib.const import Status
from grpclib.exceptions import GRPCError, StreamTerminatedError

from custom_components.matic_robot.client.api import (
    MaticHermesClient,
)
from custom_components.matic_robot.client.exceptions import (
    AuthenticationRequiredError,
    CannotConnectError,
    EndpointUnsupportedError,
    TransportError,
)
from custom_components.matic_robot.client.models import (
    HermesCollectionEntry,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import (
    SequenceId,
)
from tests.client.api_path_fakes import (
    _BidirectionalSequenceStream,
    _BlockingBidirectionalStream,
    _collection_response,
    _credential,
    _HangingCancelBidirectionalStream,
    _OpenMethod,
    _SequenceStream,
    _Stream,
    _TimeoutStream,
)


async def test_get_collection_count_counts_values_and_stops_at_end(monkeypatch) -> None:
    stream = _SequenceStream(
        [
            _collection_response(direct=b"first"),
            SimpleNamespace(HasField=lambda field: False),
            _collection_response(direct=b"second"),
            None,
        ]
    )
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    assert await client.async_get_collection_count("history") == 2
    assert stream.request.initial_request.collection_name == "history"


async def test_get_collection_count_cancels_streams_at_the_hard_cap(
    monkeypatch,
) -> None:
    stream = _SequenceStream(_collection_response(direct=b"entry") for _ in range(4096))
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    assert await client.async_get_collection_count("history") == 4096
    assert stream.cancelled is True


async def test_get_collection_count_translates_stream_errors(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())

    for error, error_type in (
        (GRPCError(Status.UNAUTHENTICATED, "auth"), AuthenticationRequiredError),
        (GRPCError(Status.INTERNAL, "failed"), CannotConnectError),
    ):
        method = _OpenMethod(_Stream(error=error))
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_collections.HermesStub",
            lambda channel, method=method: SimpleNamespace(FetchCollection=method),
        )
        with pytest.raises(error_type):
            await client.async_get_collection_count("history")


async def test_bounded_collection_reads_cancel_idle_streams(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    for read in (
        client.async_get_collection_count("history"),
        client.async_get_collection_entries("history"),
    ):
        stream = _TimeoutStream()
        method = _OpenMethod(stream)
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_collections.HermesStub",
            lambda channel, method=method: SimpleNamespace(FetchCollection=method),
        )
        assert await read in {0, ()}
        assert stream.cancelled is True


async def test_get_collection_entries_returns_bounded_values(monkeypatch) -> None:
    stream = _SequenceStream(
        [
            SimpleNamespace(HasField=lambda field: False),
            _collection_response(
                direct=b"first",
                key=b"one",
                sequence_id=SequenceId(start_ts_nanos=10, sequence_no=1),
            ),
            _collection_response(fast=b"second", key=b"two"),
        ]
    )
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    entries = await client.async_get_collection_entries("history", limit=2)
    assert [(entry.key, entry.value) for entry in entries] == [
        (b"one", b"first"),
        (b"two", b"second"),
    ]
    assert [(entry.sequence_start_ns, entry.sequence_no) for entry in entries] == [
        (10, 1),
        (None, None),
    ]
    assert stream.cancelled is True


def test_collection_entry_sequence_is_not_content_identity() -> None:
    assert HermesCollectionEntry(b"key", b"value", 10, 1) == HermesCollectionEntry(
        b"key", b"value", 20, 8
    )


async def test_get_collection_entries_enforces_cumulative_byte_budget(
    monkeypatch,
) -> None:
    stream = _SequenceStream(
        [
            _collection_response(direct=b"first", key=b"one"),
            _collection_response(direct=b"second", key=b"two"),
        ]
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections._COLLECTION_MAX_BYTES",
        10,
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    with pytest.raises(CannotConnectError, match="byte limit"):
        await client.async_get_collection_entries("history", limit=2)

    assert stream.cancelled is True


async def test_subscribe_collection_entries_yields_snapshot_and_updates(
    monkeypatch,
) -> None:
    first_sequence = SequenceId(start_ts_nanos=10, sequence_no=1)
    second_sequence = SequenceId(start_ts_nanos=10, sequence_no=2)
    checkpoint_sequence = SequenceId(start_ts_nanos=10, sequence_no=3)
    stream = _BidirectionalSequenceStream(
        [
            SimpleNamespace(
                HasField=lambda field: field == "sequence_id",
                sequence_id=checkpoint_sequence,
            ),
            _collection_response(
                direct=b"first", key=b"one", sequence_id=first_sequence
            ),
            _collection_response(
                fast=b"second", key=b"two", sequence_id=second_sequence
            ),
            None,
        ]
    )
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    entries = [
        entry async for entry in client.async_subscribe_collection_entries("live_map")
    ]

    assert [(entry.key, entry.value) for entry in entries] == [
        (b"one", b"first"),
        (b"two", b"second"),
    ]
    assert stream.requests[0].initial_request.collection_name == "live_map"
    assert stream.requests[1].sequence_id == checkpoint_sequence
    assert stream.requests[2].sequence_id == first_sequence
    assert stream.requests[3].sequence_id == second_sequence


async def test_subscribe_collection_entries_cancels_blocked_stream_on_teardown(
    monkeypatch,
) -> None:
    stream = _BlockingBidirectionalStream()
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    receive = asyncio.create_task(
        anext(client.async_subscribe_collection_entries("live_map"))
    )
    await stream.receiving.wait()
    receive.cancel()

    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(receive, 0.5)
    assert stream.cancelled.is_set()


async def test_subscribe_collection_entries_does_not_await_cancel_during_task_cancel(
    monkeypatch,
) -> None:
    stream = _HangingCancelBidirectionalStream()
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    receive = asyncio.create_task(
        anext(client.async_subscribe_collection_entries("kabuki_state"))
    )
    await stream.receiving.wait()
    receive.cancel()

    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(receive, 0.5)
    assert stream.exited.is_set()
    assert not stream.cancel_started.is_set()


async def test_subscribe_collection_entries_raises_a_dropped_stream(
    monkeypatch,
) -> None:
    stream = _BidirectionalSequenceStream([])
    stream.recv_message = AsyncMock(side_effect=StreamTerminatedError("dropped"))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    with pytest.raises(TransportError, match="connection failed"):
        await anext(client.async_subscribe_collection_entries("live_map"))

    assert stream.cancelled is True


async def test_collection_entry_limit_is_bounded() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    with pytest.raises(ValueError, match="between"):
        await client.async_get_collection_entries("history", limit=0)


async def test_get_tracked_collection_entries_acknowledges_complete_snapshot(
    monkeypatch,
) -> None:
    first_sequence = SequenceId(start_ts_nanos=10, sequence_no=1)
    second_sequence = SequenceId(start_ts_nanos=10, sequence_no=2)
    stream = _BidirectionalSequenceStream(
        [
            _collection_response(
                direct=b"first", key=b"one", sequence_id=first_sequence
            ),
            _collection_response(
                direct=b"second", key=b"two", sequence_id=second_sequence
            ),
            None,
        ]
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    entries = await client.async_get_tracked_collection_entries("history", limit=8)

    assert [(entry.key, entry.value) for entry in entries] == [
        (b"one", b"first"),
        (b"two", b"second"),
    ]
    assert stream.requests[1].sequence_id == first_sequence
    assert stream.requests[2].sequence_id == second_sequence
    assert stream.cancelled is True


async def test_get_tracked_collection_entries_enforces_bounds(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)

    async def entries(name):
        assert name == "history"
        yield HermesCollectionEntry(b"key", b"oversized")

    monkeypatch.setattr(client, "async_subscribe_collection_entries", entries)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections._COLLECTION_MAX_BYTES",
        1,
    )

    with pytest.raises(CannotConnectError, match="byte limit"):
        await client.async_get_tracked_collection_entries("history")
    with pytest.raises(ValueError, match="between"):
        await client.async_get_tracked_collection_entries("history", limit=0)


async def test_get_tracked_collection_entries_honors_overall_deadline(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)

    async def entries(name):
        assert name == "history"
        yield HermesCollectionEntry(b"key", b"value")

    monkeypatch.setattr(client, "async_subscribe_collection_entries", entries)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.monotonic",
        MagicMock(side_effect=(0.0, 31.0)),
    )

    assert await client.async_get_tracked_collection_entries("history") == ()


async def test_get_private_history_media_skips_malformed_records(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    entries = (
        HermesCollectionEntry(b"valid", b"valid"),
        HermesCollectionEntry(b"invalid", b"invalid"),
    )
    client.async_get_tracked_collection_entries = AsyncMock(return_value=entries)
    image = object()

    def decode_image(entry):
        if entry.value == b"invalid":
            raise DecodeError()
        return image

    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_cleaning_session_image",
        decode_image,
    )

    assert await client.async_get_cleaning_session_images() == (image,)
    client.async_get_tracked_collection_entries.assert_awaited_with(
        "coverage_session_thumbnails", limit=64
    )


async def test_get_collection_entries_stop_at_stream_end_without_cancel(
    monkeypatch,
) -> None:
    stream = _SequenceStream([_collection_response(direct=b"only", key=b"one"), None])
    method = _OpenMethod(stream)
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    client = MaticHermesClient("robot.invalid", 16320, credential=_credential())
    client._connection.async_channel = AsyncMock(return_value=object())

    entries = await client.async_get_collection_entries("history", limit=8)
    assert [(entry.key, entry.value) for entry in entries] == [(b"one", b"only")]
    assert not hasattr(stream, "cancelled")


async def test_endpoint_inspection_routes_properties_collections_and_health() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"version")
    client.async_get_collection_entries = AsyncMock(
        return_value=(SimpleNamespace(key=b"key", value=b"path"),)
    )
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(SimpleNamespace(key=b"history", value=b"session"),)
    )

    current = await client.async_inspect_endpoint("current_version")
    paths = await client.async_inspect_endpoint("planned_path", limit=2)
    history = await client.async_inspect_endpoint("coverage_session_history", limit=3)

    assert current[0].key == b""
    assert current[0].value == b"version"
    assert paths[0].value == b"path"
    assert history[0].value == b"session"
    client.async_get_property.assert_awaited_once_with("current_version")
    client.async_get_collection_entries.assert_awaited_once_with(
        "planned_path", limit=2
    )
    client.async_get_tracked_collection_entries.assert_awaited_once_with(
        "coverage_session_history", limit=3
    )
    assert client.endpoint_health == {
        "current_version": "ok",
        "planned_path": "ok",
        "coverage_session_history": "ok",
    }

    client.async_get_property.side_effect = CannotConnectError("offline")
    with pytest.raises(CannotConnectError):
        await client.async_inspect_endpoint("current_version")
    assert client.endpoint_health["current_version"] == "CannotConnectError"

    health = client.endpoint_health
    health.clear()
    assert client.endpoint_health
    with pytest.raises(ValueError, match="Unknown Hermes endpoint"):
        await client.async_inspect_endpoint("unknown")


async def test_get_collection_entries_translates_stream_errors(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    for error, error_type in (
        (GRPCError(Status.UNAUTHENTICATED, "auth"), AuthenticationRequiredError),
        (GRPCError(Status.INTERNAL, "failed"), CannotConnectError),
        (GRPCError(Status.UNIMPLEMENTED, "gone"), EndpointUnsupportedError),
        (GRPCError(Status.NOT_FOUND, "missing"), EndpointUnsupportedError),
    ):
        method = _OpenMethod(_Stream(error=error))
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_collections.HermesStub",
            lambda channel, method=method: SimpleNamespace(FetchCollection=method),
        )
        with pytest.raises(error_type):
            await client.async_get_collection_entries("history")


async def test_raw_h2_stream_errors_map_to_cannot_connect(monkeypatch) -> None:
    from h2.exceptions import StreamClosedError

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    method = _OpenMethod(_Stream(error=StreamClosedError(63)))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=method),
    )
    with pytest.raises(CannotConnectError, match="connection failed"):
        await client.async_get_collection_entries("history")


async def test_cancel_of_robot_closed_stream_keeps_collected_data(
    monkeypatch,
) -> None:
    """Live robots reset streams once the reader stops; data must survive."""
    from h2.exceptions import StreamClosedError

    class _RobotClosedStream(_Stream):
        async def cancel(self):
            self.cancelled = True
            raise StreamClosedError(63)

    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    stream = _RobotClosedStream(response=_collection_response(direct=b"payload"))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )

    entries = await client.async_get_collection_entries("history", limit=1)

    assert [entry.value for entry in entries] == [b"payload"]
    assert stream.cancelled


async def test_collection_reads_are_wall_clock_bounded(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    clock = iter([0.0, 100.0, 0.0, 100.0])
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.monotonic",
        lambda: next(clock),
    )

    stream = _Stream(response=_collection_response(direct=b"payload"))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    assert await client.async_get_collection_entries("history") == ()
    assert stream.cancelled

    stream = _Stream(response=_collection_response(direct=b"payload"))
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_collections.HermesStub",
        lambda channel: SimpleNamespace(FetchCollection=_OpenMethod(stream)),
    )
    assert await client.async_get_collection_count("history") == 0
    assert stream.cancelled


async def test_optional_telemetry_reads_fail_closed() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(side_effect=CannotConnectError("offline"))
    client.async_get_collection_count = AsyncMock(
        side_effect=AuthenticationRequiredError("expired")
    )
    client.async_get_collection_entries = AsyncMock(
        side_effect=CannotConnectError("offline")
    )

    assert await client._async_optional_property("optional") is None
    assert await client._async_optional_collection_count("optional") is None
    assert await client._async_optional_collection("optional", limit=1) is None


async def test_decode_wrappers_translate_malformed_payloads(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_channel = AsyncMock(return_value=object())
    client.async_get_property = AsyncMock(return_value=b"bad")
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_operational_state",
        lambda payload: (_ for _ in ()).throw(DecodeError()),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda payload: (_ for _ in ()).throw(DecodeError()),
    )

    with pytest.raises(CannotConnectError, match="malformed robot state"):
        await client.async_get_state()
    with pytest.raises(CannotConnectError, match="malformed floor plan"):
        await client.async_get_floor_plan()
