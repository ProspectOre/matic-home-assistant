"""Transport success and failure-path tests for the local Hermes client."""

from __future__ import annotations

import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client.api import (
    MaticHermesClient,
)
from custom_components.matic_robot.client.endpoints import (
    HERMES_ENDPOINT_MAP,
    HermesEndpointKind,
)
from custom_components.matic_robot.client.exceptions import (
    CannotConnectError,
)
from custom_components.matic_robot.client.mission import MissionClientState
from custom_components.matic_robot.client.models import (
    FloorPlan,
    HermesCollectionEntry,
    MappedFloor,
)
from custom_components.matic_robot.client.operational_state import (
    decode_pose_observation_time,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import (
    SequenceId,
)
from tests.client.api_path_fakes import (
    _BidirectionalSequenceStream,
    _collection_response,
    _credential,
    _OpenMethod,
    _pose_key,
    _pose_payload,
)
from tests.client.test_mission import _labeled as _labeled_floor
from tests.client.test_mission import _state as _mission_client_state
from tests.hermes_fakes import keep_subscribed
from tests.wire_builders import _bfield


def test_latest_pose_endpoint_is_a_keyed_collection() -> None:
    endpoint = HERMES_ENDPOINT_MAP["latest_pose"]
    assert endpoint.kind is HermesEndpointKind.COLLECTION
    assert endpoint.tracked


@pytest.mark.parametrize("payload", [_bfield(2, b""), _bfield(5, b"")])
def test_pose_timestamp_requires_both_native_layers(payload: bytes) -> None:
    with pytest.raises(DecodeError):
        decode_pose_observation_time(payload)


async def test_pose_watch_delivers_every_mission_and_update() -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection.async_keep_subscribed = keep_subscribed()

    async def entries(name: str):
        assert name == "latest_pose"
        yield HermesCollectionEntry(_pose_key(84), _pose_payload())
        yield HermesCollectionEntry(_pose_key(42), _pose_payload(1_800_000_000, 10))
        yield HermesCollectionEntry(_pose_key(42), _pose_payload(1_800_000_001))

    client.async_subscribe_collection_entries = entries
    poses = []

    async def on_pose(pose) -> None:
        poses.append(pose)

    await client.async_watch_poses(on_pose)

    assert [(pose.mission_id, pose.observed_at) for pose in poses] == [
        (84, 1_800_000_000),
        (42, 1_800_000_000.00000001),
        (42, 1_800_000_001),
    ]
    assert (poses[0].x, poses[0].y, poses[0].z) == (1.0, 2.0, 0.0)


async def test_pose_subscription_acknowledges_each_entry(monkeypatch) -> None:
    checkpoint = SequenceId(start_ts_nanos=7, sequence_no=1)
    foreign = SequenceId(start_ts_nanos=7, sequence_no=2)
    active = SequenceId(start_ts_nanos=7, sequence_no=3)
    stream = _BidirectionalSequenceStream(
        [
            SimpleNamespace(
                HasField=lambda field: field == "sequence_id",
                sequence_id=checkpoint,
            ),
            _collection_response(
                direct=_pose_payload(), key=_pose_key(84), sequence_id=foreign
            ),
            _collection_response(
                direct=_pose_payload(1_800_000_001),
                key=_pose_key(42),
                sequence_id=active,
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

    poses = [pose async for pose in client.async_subscribe_poses()]

    assert [pose.mission_id for pose in poses] == [84, 42]
    assert [request.sequence_id for request in stream.requests[1:]] == [
        checkpoint,
        foreign,
        active,
    ]
    assert stream.requests[0].initial_request.collection_name == "latest_pose"


@pytest.mark.parametrize(
    "entry",
    [
        HermesCollectionEntry(b"bad", _pose_payload()),
        HermesCollectionEntry(b"\x0d\x01\x00\x00\x00", _pose_payload()),
        HermesCollectionEntry(_pose_key(42), _pose_payload(1, 1_000_000_000)),
        HermesCollectionEntry(_pose_key(42), _pose_payload()[:-15]),
        HermesCollectionEntry(
            _pose_key(42),
            _bfield(2, _bfield(1, _bfield(1, struct.pack("<3f", 1, 2, 0))))
            + _bfield(5, b""),
        ),
        HermesCollectionEntry(_pose_key(42) + b"x", _pose_payload()),
        HermesCollectionEntry(_pose_key(42), b"x" * 16_385),
    ],
    ids=(
        "malformed-key",
        "noncanonical-key",
        "malformed-time",
        "missing-timestamp",
        "missing-timestamp-value",
        "oversized-key",
        "oversized-value",
    ),
)
async def test_pose_subscription_skips_a_malformed_entry(entry) -> None:
    client = MaticHermesClient("robot.invalid", 16320)

    async def entries(_name: str):
        yield entry
        yield HermesCollectionEntry(_pose_key(42), _pose_payload())

    client.async_subscribe_collection_entries = entries

    poses = [pose async for pose in client.async_subscribe_poses()]

    assert [(pose.mission_id, pose.observed_at) for pose in poses] == [
        (42, 1_800_000_000)
    ]


@pytest.mark.parametrize("expected_mission_id", [None, 42])
async def test_multi_floor_read_keeps_numeric_labels_and_current_mission(
    monkeypatch, expected_mission_id: int | None
) -> None:
    """The new label must not discard the current state in favor of an old one."""
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _: plans,
    )
    old_floors = (_labeled_floor(42, b"Main"), _labeled_floor(84, b"Study"))
    floors = (_labeled_floor(42, 5), _labeled_floor(84, 5))
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(
                b"old",
                _mission_client_state(active=old_floors[0], canonical=old_floors),
            ),
            HermesCollectionEntry(
                b"current", _mission_client_state(active=floors[1], canonical=floors)
            ),
        )
    )

    selected = await client.async_get_floor_plan(
        expected_mission_id=expected_mission_id
    )

    assert selected.mission_id == (84 if expected_mission_id is None else 42)
    assert selected.floor_label == "Floor"
    assert [floor.label for floor in selected.mapped_floors] == ["Floor", "Floor"]
    assert len({floor.mission_token for floor in selected.mapped_floors}) == 2


@pytest.mark.parametrize("mismatch", ["coverage", "verified_map", "label_variant"])
async def test_numeric_floor_labels_preserve_identity_rejections(monkeypatch, mismatch):
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _: plans,
    )
    active = _labeled_floor(
        126 if mismatch == "coverage" else 84,
        6 if mismatch == "label_variant" else 5,
    )
    canonical = (
        _labeled_floor(126 if mismatch == "coverage" else 42, 5),
        _labeled_floor(84, 5),
    )
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(
                b"current", _mission_client_state(active=active, canonical=canonical)
            ),
        )
    )

    with pytest.raises(CannotConnectError, match="malformed floor plan"):
        await client.async_get_floor_plan(
            expected_mission_id=126 if mismatch == "verified_map" else None
        )


async def test_multi_floor_read_selects_the_verified_active_mission(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    first = FloorPlan(42, "first", b"first", ())
    second = FloorPlan(84, "second", b"second", ())
    first_floor = MappedFloor(42, "Main", "1" * 64)
    second_floor = MappedFloor(84, "Workshop", "2" * 64)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(b"unrelated", b"unrelated-record"),
            HermesCollectionEntry(b"historical", b"first-state"),
            HermesCollectionEntry(b"current", b"second-state"),
        )
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: (first, second),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
        lambda payload: (
            MissionClientState(
                first_floor if payload == b"first-state" else second_floor,
                (first_floor, second_floor),
            )
            if payload in {b"first-state", b"second-state"}
            else (_ for _ in ()).throw(DecodeError("unrelated record"))
        ),
    )

    selected = await client.async_get_floor_plan()

    assert selected.mission_id == 84
    assert selected.floor_label == "Workshop"
    assert selected.mapped_floors == (first_floor, second_floor)
    client.async_get_tracked_collection_entries.assert_awaited_once_with(
        "displayed_mission", limit=256
    )


async def test_multi_floor_read_ignores_unreferenced_coverage_partitions(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    stale = FloorPlan(21, "stale", b"stale", ())
    active = FloorPlan(42, "active", b"active", ())
    active_floor = MappedFloor(42, "Main", "1" * 64)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(HermesCollectionEntry(b"state", b"state"),)
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: (stale, active),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
        lambda _payload: MissionClientState(active_floor, (active_floor,)),
    )

    selected = await client.async_get_floor_plan()

    assert selected.mission_id == 42
    assert selected.floor_label == "Main"
    assert selected.mapped_floors == (active_floor,)


@pytest.mark.parametrize("expected_mission_id", [None, 42, 126])
async def test_multi_floor_read_scopes_missing_coverage_to_selected_floor(
    monkeypatch, expected_mission_id
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    floors = tuple(_labeled_floor(mission, 5) for mission in (42, 84, 126))
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(
                b"current", _mission_client_state(active=floors[0], canonical=floors)
            ),
        )
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _: plans,
    )

    if expected_mission_id == 126:
        with pytest.raises(CannotConnectError, match="malformed floor plan"):
            await client.async_get_floor_plan(expected_mission_id=expected_mission_id)
    else:
        selected = await client.async_get_floor_plan(
            expected_mission_id=expected_mission_id
        )
        assert selected.mission_id == 42
        assert selected.partition_id_wire == plans[0].partition_id_wire
        assert tuple(floor.mission_id for floor in selected.mapped_floors) == (
            42,
            84,
            126,
        )


async def test_multi_floor_read_prefers_verified_live_map_mission(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    floors = (
        MappedFloor(42, "Main", "1" * 64),
        MappedFloor(84, "Workshop", "2" * 64),
    )
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(HermesCollectionEntry(b"state", b"stale-state"),)
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: plans,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
        lambda _payload: MissionClientState(floors[0], floors),
    )

    selected = await client.async_get_floor_plan(expected_mission_id=84)

    assert selected.mission_id == 84
    assert selected.floor_label == "Workshop"


async def test_multi_floor_read_rejects_unknown_verified_map_mission(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    floors = (
        MappedFloor(42, "Main", "1" * 64),
        MappedFloor(84, "Workshop", "2" * 64),
    )
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(HermesCollectionEntry(b"state", b"state"),)
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: (
            FloorPlan(42, "first", b"first", ()),
            FloorPlan(84, "second", b"second", ()),
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
        lambda _payload: MissionClientState(floors[0], floors),
    )

    with pytest.raises(CannotConnectError, match="malformed floor plan") as error:
        await client.async_get_floor_plan(expected_mission_id=126)

    assert "verified map mission" in str(error.value.__cause__)


async def test_single_floor_read_needs_no_mission_catalog(monkeypatch) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    floor_plan = FloorPlan(42, "only", b"only", ())
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock()
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: (floor_plan,),
    )

    assert await client.async_get_floor_plan() is floor_plan
    client.async_get_tracked_collection_entries.assert_not_awaited()


@pytest.mark.parametrize(
    ("entries", "state", "message"),
    [
        ((), None, "no mission client state"),
        (
            (HermesCollectionEntry(b"", b"state"),),
            MissionClientState(
                None,
                (
                    MappedFloor(42, "Main", "1" * 64),
                    MappedFloor(84, "Workshop", "2" * 64),
                ),
            ),
            "no verified active floor",
        ),
        (
            (HermesCollectionEntry(b"", b"state"),),
            MissionClientState(
                MappedFloor(126, "Other", "3" * 64),
                (
                    MappedFloor(42, "Main", "1" * 64),
                    MappedFloor(126, "Other", "3" * 64),
                ),
            ),
            "does not identify one coverage floor",
        ),
        (
            (HermesCollectionEntry(b"", b"state"),),
            MissionClientState(
                MappedFloor(126, "Other", "3" * 64),
                (
                    MappedFloor(42, "Main", "1" * 64),
                    MappedFloor(84, "Workshop", "2" * 64),
                ),
            ),
            "does not identify one coverage floor",
        ),
    ],
)
async def test_multi_floor_read_fails_closed_on_ambiguous_mission_state(
    monkeypatch, entries, state, message
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(return_value=entries)
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: plans,
    )
    if state is not None:
        monkeypatch.setattr(
            "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
            lambda _payload: state,
        )

    with pytest.raises(CannotConnectError, match="malformed floor plan") as error:
        await client.async_get_floor_plan()

    assert message in str(error.value.__cause__)


async def test_multi_floor_read_rejects_unknown_newest_mission_state(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(b"old", b"old-state"),
            HermesCollectionEntry(b"new", b"new-state"),
        )
    )
    plans = (
        FloorPlan(42, "first", b"first", ()),
        FloorPlan(84, "second", b"second", ()),
    )
    floors = (
        MappedFloor(42, "Main", "1" * 64),
        MappedFloor(84, "Workshop", "2" * 64),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: plans,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_mission_client_state",
        lambda payload: MissionClientState(
            floors[0] if payload == b"old-state" else None, floors
        ),
    )

    with pytest.raises(CannotConnectError, match="malformed floor plan") as error:
        await client.async_get_floor_plan()

    assert "no verified active floor" in str(error.value.__cause__)


async def test_multi_floor_read_rejects_truncated_mission_snapshot(
    monkeypatch,
) -> None:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_property = AsyncMock(return_value=b"coverage")
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=tuple(
            HermesCollectionEntry(str(index).encode(), b"state") for index in range(256)
        )
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.client.hermes_reads.decode_floor_plans",
        lambda _payload: (
            FloorPlan(42, "first", b"first", ()),
            FloorPlan(84, "second", b"second", ()),
        ),
    )

    with pytest.raises(CannotConnectError, match="malformed floor plan") as error:
        await client.async_get_floor_plan()

    assert "snapshot bound" in str(error.value.__cause__)
