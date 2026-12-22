"""Synthetic fixtures for local Matic maps and room names."""

from __future__ import annotations

import math
import struct
import time
from io import BytesIO
from itertools import combinations
from time import perf_counter
from uuid import UUID

import pytest
from google.protobuf.message import DecodeError
from PIL import Image, ImageChops, ImageDraw

from custom_components.matic_robot.client import floor_plan as floor_plan_module
from custom_components.matic_robot.client.floor_plan import (
    decode_floor_plans,
    decode_pose,
    pose_vector_paths,
    resolve_robot_map_position,
    robot_location_source,
)
from custom_components.matic_robot.client.models import FloorPlan, RobotPose, Room
from custom_components.matic_robot.floor_render import (
    _erode_room_mask,
    _layout_room_labels,
    _nearest_mask_point,
    _polygon_center,
    render_floor_plan,
)
from tests.wire_builders import _field, _fixed32, _fixed64, _varint_field

PARTITION_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
REGION_ID = UUID("11111111-1111-4111-8111-111111111111")
SECOND_REGION_ID = UUID("22222222-2222-4222-8222-222222222222")


def _decode_floor_plan(payload: bytes) -> FloorPlan:
    (floor_plan,) = decode_floor_plans(payload)
    return floor_plan


def _box_inside_mask(box: tuple[int, int, int, int], mask: Image.Image) -> bool:
    return mask.crop(box).getextrema() == (255, 255)


def _boxes_overlap(
    first: tuple[int, int, int, int], second: tuple[int, int, int, int], *, gap: int = 0
) -> bool:
    return not (
        first[2] + gap <= second[0]
        or second[2] + gap <= first[0]
        or first[3] + gap <= second[1]
        or second[3] + gap <= first[1]
    )


def _uuid(value: UUID) -> bytes:
    raw = _fixed64(1, value.int >> 64) + _fixed64(2, value.int & ((1 << 64) - 1))
    return _field(2, raw)


def _floor_plan_payload(mission_id: int = 42) -> bytes:
    partition_id = _field(1, _uuid(PARTITION_ID))
    region_id = _field(2, _uuid(REGION_ID))
    points = b"".join(
        _field(1, _fixed32(1, x) + _fixed32(2, y))
        for x, y in ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (0.0, 3.0))
    )
    region = _field(9, b"Test room") + _field(10, _field(1, _field(2, points)))
    region_wire = _field(1, region_id) + _field(2, region)
    partition = partition_id + _field(3, _field(1, region_wire))
    return _field(10, _varint_field(1, mission_id) + _field(2, partition))


def _region_wire(
    region_id: UUID, name: str, points: tuple[tuple[float, float], ...]
) -> bytes:
    encoded_points = b"".join(
        _field(1, _fixed32(1, x) + _fixed32(2, y)) for x, y in points
    )
    region = _field(9, name.encode()) + _field(10, _field(1, _field(2, encoded_points)))
    return _field(1, _field(2, _uuid(region_id))) + _field(2, region)


def _plan_payload(*regions: bytes) -> bytes:
    partition = _field(1, _uuid(PARTITION_ID)) + _field(
        3, b"".join(_field(1, region) for region in regions)
    )
    return _field(10, _varint_field(1, 42) + _field(2, partition))


def test_skipped_region_keeps_the_room_inventory_unconfirmed() -> None:
    plan = _decode_floor_plan(
        _plan_payload(_region_wire(REGION_ID, "Room A", ((0, 0), (1, 0))))
    )
    assert plan.rooms == ()
    assert not plan.room_inventory_complete
    assert _decode_floor_plan(_floor_plan_payload()).room_inventory_complete


def test_decode_named_rooms_and_protocol_ids() -> None:
    floor_plan = _decode_floor_plan(_floor_plan_payload())

    assert floor_plan.mission_id == 42
    assert floor_plan.partition_protocol_id == str(PARTITION_ID)
    assert len(floor_plan.rooms) == 1
    assert floor_plan.rooms[0].name == "Test room"
    assert floor_plan.rooms[0].protocol_id == str(REGION_ID)
    assert floor_plan.rooms[0].boundary[0] == (0.0, 0.0)
    assert floor_plan.rooms[0].named

    corners = ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0))
    unnamed = _decode_floor_plan(_plan_payload(_region_wire(REGION_ID, "", corners)))
    assert unnamed.rooms[0].name == "Room 1"
    assert not unnamed.rooms[0].named


@pytest.mark.parametrize("reordered", [False, True])
def test_duplicate_room_protocol_identity_is_rejected(reordered: bool) -> None:
    points = ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0))
    first = _region_wire(REGION_ID, "First room", points)
    second = _region_wire(REGION_ID, "Different room", points)
    if reordered:
        raw = _fixed64(2, REGION_ID.int & ((1 << 64) - 1)) + _fixed64(
            1, REGION_ID.int >> 64
        )
        second = second.replace(_uuid(REGION_ID), _field(2, raw))
        assert first != second
    with pytest.raises(DecodeError, match="repeats a room identity"):
        _decode_floor_plan(_plan_payload(first, second))


def test_decode_all_mapped_floors_without_guessing_the_active_one() -> None:
    payload = _floor_plan_payload(42) + _floor_plan_payload(84)

    assert [plan.mission_id for plan in decode_floor_plans(payload)] == [42, 84]


def test_decode_mapped_floors_rejects_duplicate_or_excessive_identities(
    monkeypatch,
) -> None:
    duplicate = _floor_plan_payload(42) + _floor_plan_payload(42)
    with pytest.raises(DecodeError, match="repeats a mapped floor"):
        decode_floor_plans(duplicate)

    monkeypatch.setattr(floor_plan_module, "MAX_FLOOR_PLANS", 1)
    with pytest.raises(DecodeError, match="too many mapped floors"):
        decode_floor_plans(_floor_plan_payload(42) + _floor_plan_payload(84))


def test_decode_pose_and_render_local_png() -> None:
    pose_payload = _field(2, _field(1, _field(1, struct.pack("<3f", 2, 1, 0))))
    pose = decode_pose(pose_payload)
    current_pose = decode_pose(pose_payload, mission_id=42, observed_at=time.time())
    image_bytes = render_floor_plan(
        _decode_floor_plan(_floor_plan_payload()), current_pose, width=512, height=384
    )

    assert (pose.x, pose.y, pose.z) == (2.0, 1.0, 0.0)
    assert pose_vector_paths(pose_payload) == ((2, 1, 1),)
    with Image.open(BytesIO(image_bytes)) as image:
        assert image.format == "PNG"
        assert image.size == (512, 384)

    current_payload = _field(5, _field(1, struct.pack("<3f", 3, 2, 1)))
    assert decode_pose(current_payload) == RobotPose(3, 2, 1)

    repeated_components = _field(
        2,
        _field(
            1,
            _field(1, struct.pack("<f", -4.5))
            + _field(1, struct.pack("<f", 2.25))
            + _field(1, struct.pack("<f", 0.0)),
        ),
    )
    assert decode_pose(repeated_components) == RobotPose(-4.5, 2.25, 0.0)


def test_decode_pose_rejects_incomplete_repeated_translation() -> None:
    payload = _field(
        2,
        _field(
            1,
            _field(1, struct.pack("<f", 1.0)) + _field(1, struct.pack("<f", 2.0)),
        ),
    )

    with pytest.raises(DecodeError):
        decode_pose(payload)

    timestamp_shaped = _field(
        5, _field(1, _varint_field(1, 1_800_000_000) + _varint_field(2, 0))
    )
    with pytest.raises(DecodeError):
        decode_pose(timestamp_shaped)
    timestamp_body = _varint_field(1, 1 << 56) + _varint_field(2, 0)
    assert len(timestamp_body) == 12
    exact_twelve_byte_timestamp = _field(5, _field(1, timestamp_body))
    with pytest.raises(DecodeError):
        decode_pose(exact_twelve_byte_timestamp)
    with pytest.raises(DecodeError):
        decode_pose(_field(2, b"bad") + exact_twelve_byte_timestamp)
    with pytest.raises(DecodeError):
        decode_pose(_field(2, b"bad") + _field(2, b"also-bad"))
    with pytest.raises(DecodeError):
        decode_pose(_field(2, b""))
    with pytest.raises(DecodeError):
        decode_pose(_field(5, _varint_field(1, 1) + _varint_field(2, 2)))


def test_pose_vector_path_inspection_is_bounded_and_ignores_invalid_data() -> None:
    too_deep = struct.pack("<3f", 1, 2, 3)
    for _ in range(10):
        too_deep = _field(1, too_deep)
    payload = (
        _varint_field(4, 1)
        + _field(1, b"bad")
        + _field(2, struct.pack("<3f", float("nan"), 2, 3))
        + _field(3, too_deep)
    )

    assert pose_vector_paths(payload) == ()


def test_robot_position_requires_exact_coordinates_and_tracks_room_presence() -> None:
    floor_plan = _decode_floor_plan(_floor_plan_payload())

    pose = RobotPose(2, 1, 0, floor_plan.mission_id, time.time())
    assert resolve_robot_map_position(floor_plan, pose, "Test room") == (
        2,
        1,
        "exact_pose",
    )
    invalid_pose = RobotPose(float("nan"), 999, 0, floor_plan.mission_id, time.time())
    assert (
        resolve_robot_map_position(floor_plan, invalid_pose, "the  Test room") is None
    )
    assert robot_location_source(floor_plan, invalid_pose, "the  Test room") == (
        "current_area"
    )
    assert robot_location_source(floor_plan, pose, None) == ("exact_pose")
    assert robot_location_source(floor_plan, None, "Garage") == "unavailable"
    assert robot_location_source(floor_plan, None, None) == "unavailable"
    assert robot_location_source(None, None, "Test room") == "unavailable"
    assert resolve_robot_map_position(floor_plan, None, "Garage") is None
    assert resolve_robot_map_position(floor_plan, None, "   ") is None
    assert resolve_robot_map_position(None, None, "Test room") is None
    assert (
        resolve_robot_map_position(FloorPlan(1, "partition", b"", ()), None, None)
        is None
    )


def test_robot_position_rejects_wrong_mission_unknown_or_stale_observation() -> None:
    floor_plan = _decode_floor_plan(_floor_plan_payload())
    now = 1_800_000_000.0
    assert (
        resolve_robot_map_position(
            floor_plan,
            RobotPose(2, 1, 0, floor_plan.mission_id + 1, now),
            None,
            now=now,
        )
        is None
    )
    assert (
        resolve_robot_map_position(floor_plan, RobotPose(2, 1, 0), None, now=now)
        is None
    )
    assert (
        resolve_robot_map_position(
            floor_plan, RobotPose(2, 1, 0, floor_plan.mission_id, 0), None, now=0
        )
        is None
    )
    assert (
        resolve_robot_map_position(
            floor_plan,
            RobotPose(2, 1, 0, floor_plan.mission_id, now - 5.01),
            None,
            now=now,
        )
        is None
    )
    assert (
        resolve_robot_map_position(
            floor_plan,
            RobotPose(2, 1, 0, floor_plan.mission_id, now + 2.01),
            None,
            now=now,
        )
        is None
    )
    assert resolve_robot_map_position(
        floor_plan,
        RobotPose(2, 1, 0, floor_plan.mission_id, now - 5),
        None,
        now=now,
    ) == (2, 1, "exact_pose")

    without_marker = render_floor_plan(floor_plan, None, width=256, height=256)
    fallback_marker = render_floor_plan(
        floor_plan, None, "the Test room", width=256, height=256
    )
    assert fallback_marker == without_marker


def test_robot_position_prefers_verified_geometry_over_reported_room() -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room("room-1", "Office", "one", b"one", ((0, 0), (2, 0), (2, 2), (0, 2))),
            Room(
                "room-2",
                "Living room",
                "two",
                b"two",
                ((3, 0), (5, 0), (5, 2), (3, 2)),
            ),
        ),
    )
    conflicting_pose = RobotPose(4, 1, 0, floor_plan.mission_id, time.time())

    assert resolve_robot_map_position(floor_plan, conflicting_pose, "Office") == (
        4,
        1,
        "exact_pose",
    )
    assert robot_location_source(floor_plan, conflicting_pose, "Office") == (
        "exact_pose"
    )
    assert resolve_robot_map_position(
        floor_plan, conflicting_pose, "the Living room"
    ) == (4, 1, "exact_pose")
    assert resolve_robot_map_position(
        floor_plan, RobotPose(2, 1, 0, 1, time.time()), "Office"
    ) == (
        2,
        1,
        "exact_pose",
    )
    assert resolve_robot_map_position(
        floor_plan, RobotPose(2.5, 1, 0, 1, time.time()), None
    ) == (
        2.5,
        1,
        "exact_pose",
    )
    assert resolve_robot_map_position(
        floor_plan, RobotPose(6, 1, 0, 1, time.time()), None
    ) == (
        6,
        1,
        "exact_pose",
    )
    assert (
        resolve_robot_map_position(
            floor_plan,
            RobotPose(10_001, 1, 0, floor_plan.mission_id, time.time()),
            None,
        )
        is None
    )

    duplicate_vertex_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room(
                "room-1",
                "Office",
                "one",
                b"one",
                ((0, 0), (0, 0), (2, 0), (2, 2), (0, 2)),
            ),
        ),
    )
    assert resolve_robot_map_position(
        duplicate_vertex_plan, RobotPose(1, 1, 0, 1, time.time()), "Office"
    ) == (1, 1, "exact_pose")

    incomplete_boundary_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (Room("room-1", "Office", "one", b"one", ((0, 0), (2, 2))),),
    )
    assert (
        resolve_robot_map_position(
            incomplete_boundary_plan, RobotPose(1, 1, 0), "Office"
        )
        is None
    )


def test_decode_rejects_plan_without_standard_partition() -> None:
    with pytest.raises(DecodeError, match="no standard partition"):
        _decode_floor_plan(b"")


@pytest.mark.parametrize(
    ("limit_name", "limit", "message"),
    [
        ("MAX_FLOOR_PLAN_PAYLOAD_BYTES", 1, "byte limit"),
        ("MAX_FLOOR_PLAN_ROOMS", 0, "too many rooms"),
        ("MAX_ROOM_BOUNDARY_POINTS", 3, "room has too many"),
        ("MAX_FLOOR_PLAN_BOUNDARY_POINTS", 3, "too many boundary"),
        ("MAX_ROOM_NAME_BYTES", 1, "room name"),
        ("MAX_MAP_COORDINATE", 3.0, "boundary coordinate"),
    ],
)
def test_decode_floor_plan_enforces_geometry_budgets(
    monkeypatch, limit_name, limit, message
) -> None:
    monkeypatch.setattr(floor_plan_module, limit_name, limit)

    with pytest.raises(DecodeError, match=message):
        _decode_floor_plan(_floor_plan_payload())


@pytest.mark.parametrize("coordinate", [float("nan"), float("inf")])
def test_decode_floor_plan_rejects_non_finite_coordinates(coordinate) -> None:
    payload = _plan_payload(
        _region_wire(
            REGION_ID,
            "Unsafe",
            ((0.0, 0.0), (coordinate, 0.0), (1.0, 1.0)),
        )
    )

    with pytest.raises(DecodeError, match="boundary coordinate"):
        _decode_floor_plan(payload)


def test_decode_skips_rooms_with_degenerate_outlines() -> None:
    payload = _plan_payload(
        _region_wire(REGION_ID, "Sliver", ((0.0, 0.0), (1.0, 0.0))),
        _region_wire(
            SECOND_REGION_ID,
            "Kitchen",
            ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (0.0, 3.0)),
        ),
    )

    floor_plan = _decode_floor_plan(payload)

    assert [room.name for room in floor_plan.rooms] == ["Kitchen"]
    assert floor_plan.rooms[0].protocol_id == str(SECOND_REGION_ID)


def test_render_blends_semi_transparent_room_fill() -> None:
    from custom_components.matic_robot.floor_render import (
        _BACKGROUND,
        _COLORS,
        _ROOM_FILL_ALPHA,
        _rgba,
    )

    payload = _plan_payload(
        _region_wire(
            REGION_ID,
            "Kitchen",
            ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (0.0, 3.0)),
        )
    )
    image_bytes = render_floor_plan(_decode_floor_plan(payload), None)

    expected = (
        Image.alpha_composite(
            Image.new("RGBA", (1, 1), _BACKGROUND),
            Image.new("RGBA", (1, 1), _rgba(_COLORS[0], _ROOM_FILL_ALPHA)),
        )
        .convert("RGB")
        .getpixel((0, 0))
    )

    # A translucent fill must land between the background and the opaque color.
    assert expected != _BACKGROUND[:3]
    assert expected != _rgba(_COLORS[0], 0xFF)[:3]

    with Image.open(BytesIO(image_bytes)) as image:
        colors = {
            color for _count, color in image.convert("RGB").getcolors(maxcolors=1 << 24)
        }
    assert expected in colors


def test_render_centers_a_narrow_floor_plan_in_a_wide_viewport() -> None:
    from custom_components.matic_robot.floor_render import (
        _BACKGROUND,
    )

    payload = _plan_payload(
        _region_wire(
            REGION_ID,
            "Hallway",
            ((0.0, 0.0), (1.0, 0.0), (1.0, 6.0), (0.0, 6.0)),
        )
    )
    image_bytes = render_floor_plan(
        _decode_floor_plan(payload),
        None,
        width=640,
        height=320,
    )

    with Image.open(BytesIO(image_bytes)).convert("RGB") as image:
        background = Image.new("RGB", image.size, _BACKGROUND[:3])
        bounds = ImageChops.difference(image, background).getbbox()

    assert bounds is not None
    assert abs(bounds[0] - (640 - bounds[2])) <= 2


def test_render_placeholder_when_map_is_unavailable() -> None:
    image_bytes = render_floor_plan(None, None, width=256, height=128)

    with Image.open(BytesIO(image_bytes)) as image:
        assert image.format == "PNG"
        assert image.size == (256, 128)
        # The placeholder message is drawn over the flat background color.
        assert len(image.getcolors(maxcolors=4096)) > 1


def test_collinear_room_center_falls_back_to_vertex_average() -> None:
    assert _polygon_center(((0.0, 0.0), (2.0, 2.0), (4.0, 4.0))) == (2.0, 2.0)


def test_render_survives_collinear_room_boundary() -> None:
    payload = _plan_payload(
        _region_wire(REGION_ID, "Hallway", ((0.0, 0.0), (2.0, 2.0), (4.0, 4.0)))
    )

    image_bytes = render_floor_plan(_decode_floor_plan(payload), None)

    with Image.open(BytesIO(image_bytes)) as image:
        assert image.format == "PNG"
        assert image.size == (1024, 1024)


def test_room_labels_wrap_and_scale_to_stay_inside_tight_rooms() -> None:
    rooms = (
        ("Bathroom", ((20.0, 20.0), (92.0, 20.0), (92.0, 145.0), (20.0, 145.0))),
        (
            "Guest Room",
            ((92.0, 20.0), (260.0, 20.0), (260.0, 180.0), (92.0, 180.0)),
        ),
        (
            "Master Bathroom",
            ((270.0, 20.0), (360.0, 20.0), (360.0, 220.0), (270.0, 220.0)),
        ),
        (
            "Laundry Room",
            ((20.0, 170.0), (145.0, 170.0), (145.0, 280.0), (20.0, 280.0)),
        ),
        (
            "Open Plan Dining Room",
            (
                (155.0, 200.0),
                (365.0, 200.0),
                (365.0, 370.0),
                (155.0, 370.0),
            ),
        ),
    )

    layouts = _layout_room_labels(rooms, width=400, height=400, font_size=24)

    assert len(layouts) == len(rooms)
    assert layouts[0].font_size < 24
    assert layouts[2].lines == ("Master", "Bathroom")
    for layout in layouts:
        mask = Image.new("L", (400, 400), 0)
        ImageDraw.Draw(mask).polygon(rooms[layout.room_index][1], fill=255)
        assert _box_inside_mask(layout.box, mask)
    assert all(
        not _boxes_overlap(first.box, second.box)
        for first, second in combinations(layouts, 2)
    )


def test_room_label_layout_avoids_collisions_between_overlapping_regions() -> None:
    polygon = ((20.0, 20.0), (240.0, 20.0), (240.0, 160.0), (20.0, 160.0))

    layouts = _layout_room_labels(
        (("Bathroom", polygon), ("Guest Room", polygon)),
        width=260,
        height=180,
        font_size=24,
    )

    assert len(layouts) == 2
    assert not _boxes_overlap(layouts[0].box, layouts[1].box, gap=3)


def test_room_label_layout_moves_out_of_a_concave_room_cutout() -> None:
    polygon = (
        (20.0, 20.0),
        (240.0, 20.0),
        (240.0, 70.0),
        (70.0, 70.0),
        (70.0, 240.0),
        (20.0, 240.0),
    )

    layouts = _layout_room_labels(
        (("Kitchen", polygon),), width=260, height=260, font_size=24
    )

    assert len(layouts) == 1
    mask = Image.new("L", (260, 260), 0)
    ImageDraw.Draw(mask).polygon(polygon, fill=255)
    assert _box_inside_mask(layouts[0].box, mask)


def test_room_label_layout_omits_a_physically_impossible_label() -> None:
    rooms = (("Bathroom", ((20.0, 20.0), (25.0, 20.0), (25.0, 370.0), (20.0, 370.0))),)

    assert _layout_room_labels(rooms, width=400, height=400, font_size=24) == ()


def test_room_label_mask_helpers_handle_empty_and_sparse_masks() -> None:
    mask = Image.new("L", (20, 20), 255)

    assert _erode_room_mask(mask, 21, 1).getbbox() is None

    sparse_mask = Image.new("L", (5, 5), 0)
    sparse_mask.putpixel((0, 0), 255)
    sparse_mask.putpixel((4, 4), 255)
    assert _nearest_mask_point(sparse_mask, (2.0, 2.0)) == (0, 0)


def test_large_sparse_room_label_layout_has_bounded_runtime() -> None:
    diagonal_corridor = (
        (20.0, 80.0),
        (50.0, 50.0),
        (1000.0, 950.0),
        (970.0, 980.0),
    )
    l_shaped_hallway = (
        (10.0, 10.0),
        (1014.0, 10.0),
        (1014.0, 40.0),
        (40.0, 40.0),
        (40.0, 1014.0),
        (10.0, 1014.0),
    )

    started = perf_counter()
    layouts = _layout_room_labels(
        (
            ("Diagonal Corridor", diagonal_corridor),
            ("Long Hallway", l_shaped_hallway),
        ),
        width=1024,
        height=1024,
        font_size=24,
    )
    elapsed = perf_counter() - started

    assert elapsed < 2.0
    assert [layout.room_index for layout in layouts] == [1]
    mask = Image.new("L", (1024, 1024), 0)
    ImageDraw.Draw(mask).polygon(l_shaped_hallway, fill=255)
    assert _box_inside_mask(layouts[0].box, mask)


def test_maximum_camera_render_handles_many_synthetic_rooms() -> None:
    from custom_components.matic_robot import floor_render
    from custom_components.matic_robot.client.models import FloorPlan, Room

    largest_mask = (0, 0)
    original_new = floor_render.Image.new

    def track_mask(mode, size, *args, **kwargs):
        nonlocal largest_mask
        if mode == "L":
            largest_mask = max(
                largest_mask, size, key=lambda value: value[0] * value[1]
            )
        return original_new(mode, size, *args, **kwargs)

    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setattr(floor_render.Image, "new", track_mask)

        rooms = tuple(
            Room(
                id=f"room-{index}",
                name=f"Room {index}",
                protocol_id=str(index),
                id_wire=b"synthetic",
                boundary=(
                    (float((index % 8) * 500), float((index // 8) * 500)),
                    (float((index % 8) * 500 + 480), float((index // 8) * 500)),
                    (
                        float((index % 8) * 500 + 480),
                        float((index // 8) * 500 + 480),
                    ),
                    (float((index % 8) * 500), float((index // 8) * 500 + 480)),
                ),
            )
            for index in range(64)
        )
        floor_plan = FloorPlan(42, "synthetic", b"synthetic", rooms)

        image_bytes = render_floor_plan(floor_plan, None, width=4096, height=4096)

    with Image.open(BytesIO(image_bytes)) as image:
        assert image.format == "PNG"
        assert image.size == (4096, 4096)
    assert largest_mask[0] < 600
    assert largest_mask[1] < 600


@pytest.mark.parametrize(
    ("polygon", "expected"),
    [
        (((-20.0, 10.0), (20.0, 10.0), (20.0, 40.0), (-20.0, 40.0)), (0, 10, 21, 41)),
        (((120.0, 10.0), (140.0, 10.0), (140.0, 30.0), (120.0, 30.0)), None),
    ],
)
def test_polygon_bounds_clip_to_camera_and_skip_offscreen(polygon, expected) -> None:
    from custom_components.matic_robot.floor_render import _polygon_bounds

    assert _polygon_bounds(polygon, 100, 100) == expected


def test_offscreen_room_is_skipped_by_label_layout() -> None:
    polygon = ((120.0, 10.0), (140.0, 10.0), (140.0, 30.0), (120.0, 30.0))

    assert (
        _layout_room_labels(
            (("Offscreen", polygon),), width=100, height=100, font_size=24
        )
        == ()
    )


def test_label_avoids_nearby_room_label_with_collision_gap() -> None:
    rooms = (
        ("Room One", ((10.0, 10.0), (90.0, 10.0), (90.0, 90.0), (10.0, 90.0))),
        ("Room Two", ((92.0, 10.0), (172.0, 10.0), (172.0, 90.0), (92.0, 90.0))),
    )

    layouts = _layout_room_labels(rooms, width=200, height=100, font_size=24)

    assert len(layouts) == 2
    assert not _boxes_overlap(layouts[0].box, layouts[1].box, gap=3)


@pytest.mark.parametrize(
    "stage",
    ["root", "entry", "partition", "rooms", "region", "border", "walk", "point"],
)
def test_floor_plan_dense_messages_stop_before_unbounded_field_allocation(
    monkeypatch, stage
) -> None:
    from custom_components.matic_robot.client import wire as wire_module

    count = 0
    original = wire_module.WireField

    def capture(*args, **kwargs):
        nonlocal count
        count += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(wire_module, "WireField", capture)
    dense = b"\x08\x00" * 5000
    point = _fixed32(1, 0.0) + _fixed32(2, 0.0)
    if stage == "point":
        point = _fixed32(1, 0.0) * 5000
    walk = _field(1, point) * 3
    if stage == "walk":
        walk = _field(1, point) * (floor_plan_module.MAX_ROOM_BOUNDARY_POINTS * 2)
    border = _field(1, _field(2, walk)) + (dense if stage == "border" else b"")
    region = (
        _field(9, b"Test room")
        + _field(10, border)
        + (dense if stage == "region" else b"")
    )
    region_wire = _field(1, _field(2, _uuid(REGION_ID))) + _field(2, region)
    rooms = _field(1, region_wire) * (5000 if stage == "rooms" else 1)
    partition = (
        _field(1, _uuid(PARTITION_ID))
        + _field(3, rooms)
        + (dense if stage == "partition" else b"")
    )
    entry = (
        _varint_field(1, 42)
        + _field(2, partition)
        + (dense if stage == "entry" else b"")
    )
    payload = _field(10, entry) if stage != "root" else b"\x52\x00" * 5000
    with pytest.raises(DecodeError):
        decode_floor_plans(payload)
    bound = floor_plan_module.MAX_ROOM_BOUNDARY_POINTS + 256 if stage == "walk" else 500
    assert count <= bound


def test_floor_plan_shared_budget_bounds_total_nested_allocations(monkeypatch) -> None:
    from custom_components.matic_robot.client import wire as wire_module

    count = 0
    original = wire_module.WireField

    def capture(*args, **kwargs):
        nonlocal count
        count += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(wire_module, "WireField", capture)
    monkeypatch.setattr(floor_plan_module, "MAX_FLOOR_PLAN_FIELDS", 32)
    with pytest.raises(DecodeError, match="aggregate field budget"):
        decode_floor_plans(_floor_plan_payload())
    assert count == 32


def _quaternion_message(
    x: float, y: float, z: float, w: float, *, named: bool = True
) -> bytes:
    """Build the v181 rotation: repeated x, y, z, w, then vector plus scalar."""
    repeated = b"".join(_fixed32(1, value) for value in (x, y, z, w))
    if not named:
        return repeated
    vector = _fixed32(1, x) + _fixed32(2, y) + _fixed32(3, z)
    return repeated + _field(2, vector) + _fixed32(3, w)


def _v181_pose(rotation: bytes | None) -> bytes:
    translation = b"".join(_fixed32(1, value) for value in (-4.5, 2.25, 0.0))
    info = translation
    if rotation is not None:
        info += _field(3, _field(2, rotation))
    info += _field(4, _fixed32(1, -4.5) + _fixed32(2, 2.25) + _fixed32(3, 0.0))
    return _field(2, _field(1, info))


def _yaw_quaternion(yaw: float) -> tuple[float, float, float, float]:
    return (0.0, 0.0, math.sin(yaw / 2), math.cos(yaw / 2))


def test_decode_pose_reads_heading_from_the_v181_rotation() -> None:
    # Recorded docked sample from firmware v181.10: yaw is about -1.08 degrees.
    recorded = decode_pose(
        _v181_pose(_quaternion_message(-0.00353629, 0.00431537, -0.00944875, 0.999936))
    )
    assert (recorded.x, recorded.y) == (-4.5, 2.25)
    assert recorded.heading is not None
    assert math.degrees(recorded.heading) == pytest.approx(-1.08, abs=0.01)

    for yaw in (0.0, math.pi / 2, -2.5, math.pi - 0.01):
        pose = decode_pose(_v181_pose(_quaternion_message(*_yaw_quaternion(yaw))))
        assert pose.heading == pytest.approx(yaw, abs=1e-5)

    # The repeated form alone is enough, and a slightly unnormalized
    # quaternion is normalized rather than rejected.
    unnamed = _quaternion_message(*_yaw_quaternion(1.0), named=False)
    assert decode_pose(_v181_pose(unnamed)).heading == pytest.approx(1.0, abs=1e-5)
    scaled = _quaternion_message(*(value * 1.05 for value in _yaw_quaternion(1.0)))
    assert decode_pose(_v181_pose(scaled)).heading == pytest.approx(1.0, abs=1e-5)


@pytest.mark.parametrize(
    "rotation",
    [
        None,
        b"",
        _fixed32(1, 0.0) * 3,
        _quaternion_message(0.0, 0.0, 0.0, 0.0),
        _quaternion_message(0.0, 0.0, 0.0, 2.0),
        _quaternion_message(float("nan"), 0.0, 0.0, 1.0),
        _field(2, _fixed32(1, 0.0) + _fixed32(2, 0.0)) + _fixed32(3, 1.0),
        b"\xff",
    ],
)
def test_decode_pose_hides_an_ambiguous_heading(rotation: bytes | None) -> None:
    pose = decode_pose(_v181_pose(rotation))

    assert (pose.x, pose.y, pose.heading) == (-4.5, 2.25, None)


def test_decode_pose_hides_heading_when_rotation_containers_repeat() -> None:
    rotation = _quaternion_message(*_yaw_quaternion(0.3))
    translation = b"".join(_fixed32(1, value) for value in (1.0, 2.0, 0.0))
    twice_outer = translation + _field(3, _field(2, rotation)) * 2
    twice_inner = translation + _field(3, _field(2, rotation) * 2)

    assert decode_pose(_field(2, _field(1, twice_outer))).heading is None
    assert decode_pose(_field(2, _field(1, twice_inner))).heading is None
    # Legacy layouts never carried a rotation.
    legacy = _field(5, _field(1, struct.pack("<3f", 3, 2, 1)))
    assert decode_pose(legacy).heading is None
