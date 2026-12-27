"""The active queue read stays tied to one synthetic floor and session."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client import MaticHermesClient, hermes_reads
from custom_components.matic_robot.client.commands import QueueChangeError
from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.client.queue_snapshot import QueueRoom, QueueSnapshot
from tests.queue_reports import room_reached

KITCHEN = Room("stable-kitchen-id", "Kitchen", "synthetic-kitchen", b"", ())
FLOOR = FloorPlan(42, "synthetic-floor", b"synthetic-partition", (KITCHEN,))
SNAPSHOT = QueueSnapshot(
    "synthetic-kitchen",
    (QueueRoom("synthetic-kitchen", None, None),),
    frozenset({"synthetic-kitchen"}),
)


def _client(*, identity=b"session", area="The Kitchen", active=True, cleaning=True):
    client = MaticHermesClient("robot.invalid", 16320)
    state = SimpleNamespace(
        cleaning=cleaning,
        current_area=area,
        native_session_activity=lambda: active,
    )
    client.async_get_cleaning_session_identity = AsyncMock(return_value=identity)
    client.async_get_state = AsyncMock(return_value=state)
    client.async_get_property = AsyncMock(return_value=b"synthetic-plan")
    client.async_send_user_command = AsyncMock()
    room_reached(client.queue_progress, identity, area)
    return client


def _decoders(monkeypatch, plans=(FLOOR,), snapshot=SNAPSHOT):
    monkeypatch.setattr(hermes_reads, "decode_floor_plans", lambda _payload: plans)
    monkeypatch.setattr(
        hermes_reads,
        "coverage_plan_goals",
        lambda _payload: (SimpleNamespace(region_id=KITCHEN.protocol_id),),
    )
    monkeypatch.setattr(
        hermes_reads,
        "decode_queue_snapshot",
        lambda _payload, *, current_region_id: snapshot,
    )


async def test_active_queue_requires_a_session_identity(monkeypatch):
    client = _client(identity=b"")
    _decoders(monkeypatch)

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_get_state.assert_not_awaited()
    client.async_get_property.assert_not_awaited()


@pytest.mark.parametrize(
    ("active", "cleaning"),
    [(True, False), (None, True)],
)
async def test_active_queue_requires_active_cleaning(monkeypatch, active, cleaning):
    client = _client(active=active, cleaning=cleaning)
    _decoders(monkeypatch)

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_get_property.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("area", [None, "Kitchenette"])
async def test_active_queue_requires_a_known_room(monkeypatch, area):
    client = _client(area=area)
    _decoders(monkeypatch)

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_send_user_command.assert_not_awaited()


async def test_active_queue_rejects_ambiguous_room_names(monkeypatch):
    duplicate = Room("second", "The Kitchen", "other-region", b"", ())
    client = _client()
    _decoders(monkeypatch)
    ambiguous_floor = FloorPlan(42, "floor", b"p", (KITCHEN, duplicate))

    assert await client.async_get_active_queue(ambiguous_floor) is None


@pytest.mark.parametrize(
    "plans",
    [(), (FLOOR, FLOOR), (FloorPlan(42, "floor", b"other-partition", (KITCHEN,)),)],
)
async def test_active_queue_requires_one_matching_mission_and_partition(
    monkeypatch, plans
):
    client = _client()
    _decoders(monkeypatch, plans=plans)

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_get_cleaning_session_identity.assert_awaited_once()
    client.async_get_property.assert_awaited_once_with("coverage_plan")


@pytest.mark.parametrize("decoder", ["floor", "snapshot", "advanced_room"])
async def test_active_queue_fails_closed_on_malformed_plan(monkeypatch, decoder):
    client = _client()
    _decoders(monkeypatch)
    if decoder == "floor":
        monkeypatch.setattr(
            hermes_reads,
            "decode_floor_plans",
            lambda _payload: (_ for _ in ()).throw(DecodeError("bad floor")),
        )
    else:
        error = (
            QueueChangeError("active room is absent")
            if decoder == "advanced_room"
            else DecodeError("bad queue")
        )
        monkeypatch.setattr(
            hermes_reads,
            "decode_queue_snapshot",
            lambda *_args, **_kwargs: (_ for _ in ()).throw(error),
        )

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_get_cleaning_session_identity.assert_awaited_once()


async def test_active_queue_rejects_a_session_replaced_during_the_read(monkeypatch):
    client = _client()
    client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"first-session", b"replacement-session"]
    )
    _decoders(monkeypatch)

    assert await client.async_get_active_queue(FLOOR) is None
    client.async_get_cleaning_session_identity.assert_awaited()


@pytest.mark.parametrize("area", ["The Kitchen", KITCHEN.id])
async def test_active_queue_returns_only_the_stable_matching_snapshot(
    monkeypatch, area
):
    client = _client(area=area)
    _decoders(monkeypatch)

    assert await client.async_get_active_queue(FLOOR) == SNAPSHOT
    client.async_get_cleaning_session_identity.assert_awaited()
    client.async_send_user_command.assert_not_awaited()
