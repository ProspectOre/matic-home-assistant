"""Payload-free evidence for production map watcher interruptions."""

from __future__ import annotations

from unittest.mock import AsyncMock, Mock

import pytest
from grpclib.exceptions import StreamTerminatedError

from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.exceptions import (
    AuthenticationRequiredError,
    EndpointUnsupportedError,
    MaticError,
    ProtocolError,
    RequestTimeoutError,
    TransportError,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry
from tests.hermes_fakes import FakeChannel, keep_subscribed


def _terminated() -> TransportError:
    error = TransportError("sensitive message")
    error.__cause__ = StreamTerminatedError("sensitive inner message")
    return error


@pytest.mark.parametrize(
    ("collection", "failure", "reason", "closed", "delivered"),
    [
        ("map_compressed_rgb", _terminated(), "grpc_terminated", False, True),
        ("map_integrated", _terminated(), "grpc_terminated", True, True),
        (
            "map_compressed_rgb",
            TransportError("sensitive"),
            "transport_error",
            False,
            False,
        ),
        ("map_integrated", RequestTimeoutError("sensitive"), "timeout", False, True),
        (
            "map_integrated",
            AuthenticationRequiredError("sensitive"),
            "authentication_required",
            False,
            False,
        ),
        (
            "map_integrated",
            EndpointUnsupportedError("sensitive"),
            "unsupported",
            False,
            False,
        ),
        ("map_integrated", ProtocolError("sensitive"), "protocol_error", False, True),
        ("map_integrated", RuntimeError("sensitive"), "unexpected_error", False, False),
        ("map_integrated", None, "eof", True, False),
        ("unrelated_snapshot", None, None, False, False),
    ],
)
async def test_watch_records_only_the_terminal_fact(
    monkeypatch, collection, failure, reason, closed, delivered
):
    observer = Mock()
    client = MaticHermesClient("robot.test", 16600, observation_callback=observer)
    supervisor = client._connection.supervisor
    assert not supervisor.link_live
    channel = FakeChannel()
    supervisor._publish(channel, None)
    page = HermesCollectionEntry(b"private key", b"private value")
    on_entry = AsyncMock()
    statuses = []

    async def subscribe(name):
        assert name == collection
        if delivered:
            yield page
        if closed:
            channel.lost.set()
            assert supervisor.connected
            assert not supervisor.link_live
        if failure is not None:
            raise failure

    monkeypatch.setattr(client, "async_subscribe_collection_entries", subscribe)
    monkeypatch.setattr(client._connection, "async_keep_subscribed", keep_subscribed())

    def status_listener(status, error):
        statuses.append((status, error))

    if failure is not None and not isinstance(failure, MaticError):
        with pytest.raises(type(failure)):
            await client.async_watch(collection, on_entry, status_listener)
    else:
        await client.async_watch(collection, on_entry, status_listener)

    assert on_entry.await_count == int(delivered)
    assert statuses == [
        ("connecting", None),
        *([("connected", None)] if delivered else []),
        ("retrying", failure),
    ]
    assert observer.call_count == 1  # The diagnostic is not a public HA event.
    records = client.activity_journal.transport_snapshot
    if reason is None:
        assert not records
        return
    (event,) = records
    assert event["kind"] == "map_collection_interrupted"
    assert event["layer"] == (
        "photo" if collection == "map_compressed_rgb" else "structure"
    )
    assert event["reason"] == reason
    assert event["link_open"] is not closed
    assert event["delivered_value"] is delivered
    assert event["elapsed_ms"] >= 0
    assert "sensitive" not in repr(event)
    assert "private" not in repr(event)


async def test_watch_without_status_consumer_keeps_original_delivery(monkeypatch):
    client = MaticHermesClient("robot.test", 16600)
    monkeypatch.setattr(client._connection, "async_keep_subscribed", keep_subscribed())
    page = HermesCollectionEntry(b"key", b"value")

    async def subscribe(_name):
        yield page

    on_entry = AsyncMock()
    monkeypatch.setattr(client, "async_subscribe_collection_entries", subscribe)
    await client.async_watch("map_integrated", on_entry)
    on_entry.assert_awaited_once_with(page)
    assert client.activity_journal.transport_snapshot[-1]["reason"] == "eof"


async def test_client_records_the_shared_link_loss_once_and_not_on_shutdown(
    monkeypatch,
):
    observer = Mock()
    client = MaticHermesClient("robot.test", 16600, observation_callback=observer)
    channel = FakeChannel()
    channel.end_reason = "peer_goaway_clean"
    supervisor = client._connection.supervisor
    monkeypatch.setattr(supervisor, "_open", AsyncMock(return_value=channel))
    await client.async_connect()
    channel.lost.set()
    await supervisor._changed.wait()
    await client.async_shutdown()
    (started,) = client.activity_journal.snapshot
    (ended,) = client.activity_journal.transport_snapshot
    assert started["kind"] == "started"
    assert ended["kind"] == "hermes_link_lost"
    assert ended["reason"] == "peer_goaway_clean"
    assert ended["elapsed_ms"] >= 0
    assert observer.call_count == 1


def test_transport_observations_have_their_own_bound_and_leave_activity_alone():
    client = MaticHermesClient("robot.test", 16600)
    journal = client.activity_journal
    original = journal.snapshot
    for index in range(80):
        journal.record_transport("hermes_link_lost", elapsed_ms=index)
    snapshot = journal.transport_snapshot
    assert len(snapshot) == 64
    assert snapshot[0]["elapsed_ms"] == 16
    assert journal.snapshot == original
    snapshot[-1]["elapsed_ms"] = -1
    assert journal.transport_snapshot[-1]["elapsed_ms"] == 79
