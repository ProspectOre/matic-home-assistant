"""Decode and render Matic's local photorealistic SLAM voxel tiles."""

from __future__ import annotations

import hashlib
import json
import math
import struct
from collections.abc import Iterator
from contextlib import closing
from dataclasses import dataclass
from io import BytesIO

import numpy as np
from google.protobuf.message import DecodeError
from PIL import Image, ImageDraw, ImageFont, ImageOps

from .models import FloorPlan, HermesCollectionEntry
from .wire import decode_fields, first_bytes, first_varint

TILE_SIDE = 32
TILE_HEIGHT = 24
SURFACE_BYTES = TILE_SIDE * TILE_SIDE * TILE_HEIGHT // 8
FLOOR_RGBA_BYTES = TILE_SIDE * TILE_SIDE * 4 * 2
SEMANTIC_BYTES = TILE_SIDE * TILE_SIDE
# Each page covers 32 x 32 cells at the robot's verified 1.5 cm map resolution.
VOXEL_SCALE_METERS = 0.015
# Storage and both renderers must admit the same number of pages. Raster,
# point-count and output-pixel bounds below remain independent hard ceilings.
MAX_SLAM_TILES = 4096
_MAX_TILE_PAGE_COORDINATE = 4096
MAX_TILE_ENTRY_BYTES = 128 * 1024
_MAX_MISSION_ID_BYTES = 64
_MAX_SEMANTIC_PAYLOAD_BYTES = 2048
SCENE_MAGIC = b"MATIC3D\x00"
SCENE_VERSION = 1
SCENE_POINT_STRIDE = 8
MAX_SCENE_POINTS = 1_500_000
MAX_SCENE_SPAN = 65_536
# Bound intermediate rasters independently of the compact point-cloud output.
# A sparse set of pages can otherwise describe a huge Cartesian extent while
# remaining well below the tile and wire-byte limits.
MAX_SCENE_RASTER_CELLS = 4 * 1024 * 1024
MAX_RENDER_PIXELS = 16 * 1024 * 1024
MAX_SCENE_METADATA_BYTES = 1024 * 1024
_SCENE_HEADER = struct.Struct("<8sHHIII")


@dataclass(frozen=True, slots=True)
class SlamSceneHeader:
    """Validated bounds and offsets for a binary SLAM scene."""

    metadata_bytes: int
    floor_points: int
    surface_points: int

    @property
    def point_count(self) -> int:
        """Return the total number of encoded points."""
        return self.floor_points + self.surface_points


@dataclass(frozen=True, slots=True)
class SlamVoxel:
    """One colored surface voxel in map-global integer coordinates."""

    x: int
    y: int
    z: int
    color: tuple[int, int, int]


@dataclass(frozen=True, slots=True)
class SlamTile:
    """One decoded 32 by 32 photorealistic map page."""

    page_x: int
    page_y: int
    mission_token: str
    floor_rgba: bytes
    surface_bits: bytes
    rgb_data: bytes
    mission_id: int | None = None

    @property
    def voxels(self) -> tuple[SlamVoxel, ...]:
        """Decode visible voxels on demand for diagnostics and focused tests."""
        return tuple(_iter_voxels(self))


@dataclass(frozen=True, slots=True)
class SlamStructureTile:
    """One decoded structural page from the robot's integrated map."""

    page_x: int
    page_y: int
    mission_token: str
    occupancy: bytes
    semantics: bytes
    mission_id: int | None = None


@dataclass(frozen=True, slots=True)
class SlamSemanticTile:
    """One mission-correlated 32 by 32 native semantic page."""

    page_x: int
    page_y: int
    mission_token: str
    cells: bytes


def _mask_contours(mask: np.ndarray) -> tuple[tuple[tuple[int, int], ...], ...]:
    """Trace closed pixel-edge contours with occupied cells on the right."""
    height, width = mask.shape
    edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    for y, x in np.argwhere(mask):
        x = int(x)
        y = int(y)
        if y == 0 or not mask[y - 1, x]:
            edges.add(((x, y), (x + 1, y)))
        if x == width - 1 or not mask[y, x + 1]:
            edges.add(((x + 1, y), (x + 1, y + 1)))
        if y == height - 1 or not mask[y + 1, x]:
            edges.add(((x + 1, y + 1), (x, y + 1)))
        if x == 0 or not mask[y, x - 1]:
            edges.add(((x, y + 1), (x, y)))

    outgoing: dict[tuple[int, int], set[tuple[int, int]]] = {}
    for start, end in edges:
        outgoing.setdefault(start, set()).add(end)
    directions = {(1, 0): 0, (0, 1): 1, (-1, 0): 2, (0, -1): 3}
    contours: list[tuple[tuple[int, int], ...]] = []
    while edges:
        first = min(edges)
        edges.remove(first)
        points = [first[0], first[1]]
        while points[-1] != points[0]:
            current = points[-1]
            candidates = [
                (current, end)
                for end in outgoing.get(current, ())
                if (current, end) in edges
            ]
            incoming = directions[
                (
                    current[0] - points[-2][0],
                    current[1] - points[-2][1],
                )
            ]
            candidate = min(
                candidates,
                key=lambda edge: (
                    (
                        directions[
                            (
                                edge[1][0] - edge[0][0],
                                edge[1][1] - edge[0][1],
                            )
                        ]
                        - incoming
                    )
                    % 4
                ),
            )
            edges.remove(candidate)
            points.append(candidate[1])
        contour = points[:-1]
        simplified = tuple(
            point
            for index, point in enumerate(contour)
            if (
                contour[index - 1][0] - point[0],
                contour[index - 1][1] - point[1],
            )
            != (
                point[0] - contour[(index + 1) % len(contour)][0],
                point[1] - contour[(index + 1) % len(contour)][1],
            )
        )
        contours.append(simplified)
    return tuple(contours)


def _room_floor_geometry(
    boundary: list[list[float]],
    floor_occupancy: np.ndarray,
) -> tuple[list[list[float]], list[float]] | None:
    """Clip one planning region to photographed floor and return its outer edge."""
    height, width = floor_occupancy.shape
    left = max(0, math.floor(min(point[0] for point in boundary)))
    top = max(0, math.floor(min(point[1] for point in boundary)))
    right = min(width, math.ceil(max(point[0] for point in boundary)) + 1)
    bottom = min(height, math.ceil(max(point[1] for point in boundary)) + 1)
    if left >= right or top >= bottom:
        return None
    region_image = Image.new("L", (right - left, bottom - top), 0)
    ImageDraw.Draw(region_image).polygon(
        [(x - left, y - top) for x, y in boundary],
        fill=255,
    )
    region = (
        np.asarray(region_image, dtype=bool) & floor_occupancy[top:bottom, left:right]
    )
    if not np.any(region):
        return None
    contours = _mask_contours(region)

    def area(contour: tuple[tuple[int, int], ...]) -> int:
        return abs(
            sum(
                x1 * y2 - x2 * y1
                for (x1, y1), (x2, y2) in zip(
                    contour,
                    contour[1:] + contour[:1],
                    strict=True,
                )
            )
        )

    contour = max(contours, key=area)
    rows, columns = np.nonzero(region)
    return (
        [[float(x + left), float(y + top)] for x, y in contour],
        [
            float(columns.mean() + left + 0.5),
            float(rows.mean() + top + 0.5),
        ],
    )


def encode_slam_scene(
    tiles: tuple[SlamTile, ...],
    *,
    floor_plan: FloorPlan | None = None,
    max_points: int = MAX_SCENE_POINTS,
) -> bytes:
    """Encode the private color point cloud for the local WebGL studio.

    Positions use two unsigned 16-bit map-local coordinates, one unsigned
    8-bit height, and RGB bytes. The compact fixed stride avoids transferring
    JSON for more than a million points and is decoded without copies by
    WebGL. Deterministic sampling keeps pathological maps bounded.
    """
    if not tiles:
        raise DecodeError("no photorealistic SLAM tiles are cached")
    if len(tiles) > MAX_SLAM_TILES or max_points < 1:
        raise DecodeError("invalid photorealistic SLAM scene bounds")
    min_cell_x = min(tile.page_x * TILE_SIDE for tile in tiles)
    min_cell_y = min(tile.page_y * TILE_SIDE for tile in tiles)
    max_cell_x = max(tile.page_x * TILE_SIDE + TILE_SIDE - 1 for tile in tiles)
    max_cell_y = max(tile.page_y * TILE_SIDE + TILE_SIDE - 1 for tile in tiles)
    span_x = max_cell_x - min_cell_x + 1
    span_y = max_cell_y - min_cell_y + 1
    if (
        span_x > MAX_SCENE_SPAN
        or span_y > MAX_SCENE_SPAN
        or span_x * span_y > MAX_SCENE_RASTER_CELLS
    ):
        raise DecodeError(
            "photorealistic SLAM scene is too wide or raster is too large"
        )

    floor_counts: list[int] = []
    surface_counts: list[int] = []
    for tile in tiles:
        floor = np.frombuffer(tile.floor_rgba, dtype=np.uint8).reshape(
            TILE_SIDE, TILE_SIDE, 4
        )
        floor_counts.append(int(np.count_nonzero(floor[:, :, 3])))
        surfaces = np.unpackbits(
            np.frombuffer(tile.surface_bits, dtype=np.uint8), bitorder="big"
        ).reshape(TILE_SIDE, TILE_SIDE, TILE_HEIGHT)
        surface_counts.append(int(np.count_nonzero(surfaces[:, :, 7:])))
    total_points = sum(floor_counts) + sum(surface_counts)
    if total_points == 0:
        raise DecodeError("photorealistic SLAM scene has no visible content")
    sample_step = max(1, math.ceil(total_points / max_points))

    point_dtype = np.dtype(
        [
            ("x", "<u2"),
            ("y", "<u2"),
            ("z", "u1"),
            ("red", "u1"),
            ("green", "u1"),
            ("blue", "u1"),
        ]
    )
    floor_chunks: list[bytes] = []
    surface_chunks: list[bytes] = []
    floor_occupancy = np.zeros((span_y, span_x), dtype=bool)
    floor_point_count = 0
    surface_point_count = 0
    global_ordinal = 0

    for tile, count in zip(tiles, floor_counts, strict=True):
        floor = np.frombuffer(tile.floor_rgba, dtype=np.uint8).reshape(
            TILE_SIDE, TILE_SIDE, 4
        )
        offset_x = tile.page_x * TILE_SIDE - min_cell_x
        offset_y = tile.page_y * TILE_SIDE - min_cell_y
        floor_occupancy[
            offset_y : offset_y + TILE_SIDE,
            offset_x : offset_x + TILE_SIDE,
        ] |= floor[:, :, 3] != 0
        local_y, local_x = np.nonzero(floor[:, :, 3])
        keep = (global_ordinal + np.arange(count)) % sample_step == 0
        global_ordinal += count
        local_x = local_x[keep]
        local_y = local_y[keep]
        colors = floor[:, :, :3][floor[:, :, 3] != 0][keep]
        points = np.empty(len(local_x), dtype=point_dtype)
        points["x"] = tile.page_x * TILE_SIDE + local_x - min_cell_x
        points["y"] = tile.page_y * TILE_SIDE + local_y - min_cell_y
        points["z"] = 0
        points["red"] = colors[:, 0]
        points["green"] = colors[:, 1]
        points["blue"] = colors[:, 2]
        floor_chunks.append(points.tobytes())
        floor_point_count += len(points)

    for tile, count in zip(tiles, surface_counts, strict=True):
        surfaces = np.unpackbits(
            np.frombuffer(tile.surface_bits, dtype=np.uint8), bitorder="big"
        ).reshape(TILE_SIDE, TILE_SIDE, TILE_HEIGHT)
        local_x, local_y, levels = np.nonzero(surfaces)
        if tile.rgb_data:
            colors = np.frombuffer(tile.rgb_data, dtype=np.uint8).reshape(-1, 3)
        else:
            colors = np.full((len(levels), 3), (96, 112, 128), dtype=np.uint8)
        visible = levels >= 7
        local_x = local_x[visible]
        local_y = local_y[visible]
        colors = colors[visible]
        levels = levels[visible] - 7
        keep = (global_ordinal + np.arange(count)) % sample_step == 0
        global_ordinal += count
        local_x = local_x[keep]
        local_y = local_y[keep]
        colors = colors[keep]
        levels = levels[keep]
        points = np.empty(len(local_x), dtype=point_dtype)
        points["x"] = tile.page_x * TILE_SIDE + local_x - min_cell_x
        points["y"] = tile.page_y * TILE_SIDE + local_y - min_cell_y
        points["z"] = levels
        points["red"] = colors[:, 0]
        points["green"] = colors[:, 1]
        points["blue"] = colors[:, 2]
        surface_chunks.append(points.tobytes())
        surface_point_count += len(points)

    rooms: list[dict[str, object]] = []
    if floor_plan is not None:
        for room in floor_plan.rooms:
            if not room.boundary:
                continue
            boundary = [
                [
                    x / VOXEL_SCALE_METERS - min_cell_x,
                    y / VOXEL_SCALE_METERS - min_cell_y,
                ]
                for x, y in room.boundary
            ]
            geometry = _room_floor_geometry(boundary, floor_occupancy)
            if geometry is None:
                continue
            boundary, center = geometry
            # Clipped geometry lies on integer cell edges (centers may end in
            # .5). Emit integral coordinates as JSON integers to avoid wasting
            # two bytes per coordinate on a decimal suffix at the metadata cap.
            boundary = [
                [int(value) if value.is_integer() else value for value in point]
                for point in boundary
            ]
            center = [int(value) if value.is_integer() else value for value in center]
            rooms.append(
                {
                    "room_id": room.id,
                    "name": room.name,
                    "boundary": boundary,
                    "boundary_closed": True,
                    "center": center,
                }
            )
    metadata = json.dumps(
        {
            "meters_per_cell": VOXEL_SCALE_METERS,
            "origin_cells": [min_cell_x, min_cell_y],
            "span_cells": [span_x, span_y],
            "sample_step": sample_step,
            "rooms": rooms,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()
    # Keep the encoder and both scene consumers on the same protocol limit.
    # Geometry and stable room identities are required for correct selection;
    # reject an unrepresentable scene rather than silently omitting rooms or
    # identities and producing a payload that the renderer will discard.
    if len(metadata) > MAX_SCENE_METADATA_BYTES:
        raise DecodeError("photorealistic SLAM scene metadata exceeds its byte limit")
    header = _SCENE_HEADER.pack(
        SCENE_MAGIC,
        SCENE_VERSION,
        SCENE_POINT_STRIDE,
        len(metadata),
        floor_point_count,
        surface_point_count,
    )
    return b"".join((header, metadata, *floor_chunks, *surface_chunks))


def parse_slam_scene_header(payload: bytes) -> SlamSceneHeader:
    """Validate a complete binary scene and return its bounded header."""
    if len(payload) < _SCENE_HEADER.size:
        raise DecodeError("SLAM scene header is incomplete")
    magic, version, stride, metadata_bytes, floor_points, surface_points = (
        _SCENE_HEADER.unpack_from(payload)
    )
    point_count = floor_points + surface_points
    point_offset = _SCENE_HEADER.size + metadata_bytes
    if (
        magic != SCENE_MAGIC
        or version != SCENE_VERSION
        or stride != SCENE_POINT_STRIDE
        or metadata_bytes > MAX_SCENE_METADATA_BYTES
        or point_count < 1
        or point_count > MAX_SCENE_POINTS
        or point_offset + point_count * stride != len(payload)
    ):
        raise DecodeError("invalid SLAM scene payload")
    return SlamSceneHeader(metadata_bytes, floor_points, surface_points)


def decode_slam_tile(entry: HermesCollectionEntry) -> SlamTile:
    """Decode one verified ``map_compressed_rgb`` collection entry.

    The layout and dimensions match the local app decoder. Strict sizes keep
    malformed private protobuf data bounded and prevent accidental decoding of
    unrelated collections.
    """
    if not entry.key or not entry.value:
        raise DecodeError("photorealistic SLAM tile is empty")
    if len(entry.key) + len(entry.value) > MAX_TILE_ENTRY_BYTES:
        raise DecodeError("photorealistic SLAM tile exceeds its byte limit")

    page = first_bytes(entry.key, 1)
    # Current firmware's Page message uses zig-zag signed fields 3 and 4.
    # Treating these as unsigned separates adjacent negative and positive pages
    # into alternating bands, making a complete map look like scattered tiles.
    page_x = _optional_sint32(page, 3)
    page_y = _optional_sint32(page, 4)
    if max(abs(page_x), abs(page_y)) > _MAX_TILE_PAGE_COORDINATE:
        raise DecodeError("photorealistic SLAM page is outside safe bounds")

    surface_envelope = first_bytes(entry.value, 4)
    dimensions = first_bytes(surface_envelope, 2)
    if tuple(_optional_varint(dimensions, number) for number in range(1, 5)) != (
        1,
        TILE_SIDE,
        TILE_SIDE,
        TILE_HEIGHT,
    ):
        raise DecodeError("unsupported SLAM voxel dimensions")
    surface_bits = first_bytes(first_bytes(surface_envelope, 3), 1)
    if len(surface_bits) != SURFACE_BYTES:
        raise DecodeError("invalid SLAM surface bit length")

    rgb_data = first_bytes(first_bytes(entry.value, 6), 1)
    surface_count = sum(byte.bit_count() for byte in surface_bits)
    if len(rgb_data) not in (0, surface_count * 3):
        raise DecodeError("invalid SLAM RGB sample length")

    floor_envelope = first_bytes(first_bytes(first_bytes(entry.value, 7), 1), 1)
    floor_dimensions = first_bytes(floor_envelope, 4)
    if tuple(_optional_varint(floor_dimensions, number) for number in range(1, 5)) != (
        1,
        4,
        TILE_SIDE,
        TILE_SIDE,
    ):
        raise DecodeError("unsupported SLAM floor texture dimensions")
    floor_data = first_bytes(first_bytes(floor_envelope, 5), 1)
    if len(floor_data) != FLOOR_RGBA_BYTES:
        raise DecodeError("invalid SLAM floor texture length")

    mission = first_bytes(entry.value, 5)
    mission_token = hashlib.sha256(mission).hexdigest()
    mission_id = decode_slam_mission_id(mission)
    floor_rgba = _decode_floor_rgba(floor_data)
    return SlamTile(
        page_x,
        page_y,
        mission_token,
        floor_rgba,
        surface_bits,
        rgb_data,
        mission_id,
    )


def decode_slam_structure_tile(entry: HermesCollectionEntry) -> SlamStructureTile:
    """Decode one verified ``map_integrated`` structural page."""
    if not entry.key or not entry.value:
        raise DecodeError("integrated SLAM tile is empty")
    if len(entry.key) + len(entry.value) > MAX_TILE_ENTRY_BYTES:
        raise DecodeError("integrated SLAM tile exceeds its byte limit")
    page = first_bytes(entry.key, 1)
    page_x = _optional_sint32(page, 3)
    page_y = _optional_sint32(page, 4)
    if max(abs(page_x), abs(page_y)) > _MAX_TILE_PAGE_COORDINATE:
        raise DecodeError("integrated SLAM page is outside safe bounds")

    surface_envelope = first_bytes(entry.value, 5)
    dimensions = first_bytes(surface_envelope, 2)
    if tuple(_optional_varint(dimensions, number) for number in range(1, 5)) != (
        1,
        TILE_SIDE,
        TILE_SIDE,
        TILE_HEIGHT,
    ):
        raise DecodeError("unsupported integrated SLAM dimensions")
    surface_bits = first_bytes(first_bytes(surface_envelope, 3), 1)
    if len(surface_bits) != SURFACE_BYTES:
        raise DecodeError("invalid integrated SLAM surface bit length")

    occupancy = _decode_nibbles(first_bytes(first_bytes(entry.value, 7), 1))
    semantics = _decode_nibbles(first_bytes(first_bytes(entry.value, 8), 1))
    mission = first_bytes(entry.value, 6)
    return SlamStructureTile(
        page_x,
        page_y,
        hashlib.sha256(mission).hexdigest(),
        occupancy,
        semantics,
        decode_slam_mission_id(mission),
    )


def decode_slam_mission_id(mission: bytes) -> int | None:
    """Return the verified fixed-width mission identifier when available.

    Older retained synthetic/private-map data treated the mission envelope as
    deliberately opaque.  Keep those scenes renderable, but return ``None``
    unless the value has the exact mission shape independently verified by the
    trajectory and semantic-map decoders.  Callers can therefore fail closed
    whenever floor identity matters without guessing at unknown payloads.
    """
    if len(mission) > _MAX_MISSION_ID_BYTES:
        return None
    try:
        fields = decode_fields(mission, max_fields=1)
    except DecodeError:
        return None
    if (
        len(fields) != 1
        or fields[0].number != 2
        or fields[0].wire_type != 5
        or not isinstance(fields[0].value, bytes)
    ):
        return None
    return int(struct.unpack("<I", fields[0].value)[0])


def decode_slam_semantic_tile(entry: HermesCollectionEntry) -> SlamSemanticTile:
    """Decode one bounded native semantic or semantic-override map page."""
    if (
        not entry.key
        or not entry.value
        or len(entry.key) > 64
        or len(entry.value) > _MAX_SEMANTIC_PAYLOAD_BYTES
    ):
        raise DecodeError("semantic SLAM tile is empty or oversized")

    key_fields = decode_fields(entry.key)
    if tuple((field.number, field.wire_type) for field in key_fields) != (
        (1, 2),
        (2, 2),
    ):
        raise DecodeError("semantic SLAM key has an invalid shape")
    page = first_bytes(entry.key, 1)
    mission = first_bytes(entry.key, 2)
    page_fields = decode_fields(page)
    if any(
        field.number not in (3, 4)
        or field.wire_type != 0
        or not isinstance(field.value, int)
        for field in page_fields
    ) or len({field.number for field in page_fields}) != len(page_fields):
        raise DecodeError("semantic SLAM page has an invalid shape")
    mission_fields = decode_fields(mission)
    if (
        len(mission_fields) != 1
        or mission_fields[0].number != 2
        or mission_fields[0].wire_type != 5
        or not isinstance(mission_fields[0].value, bytes)
    ):
        raise DecodeError("semantic SLAM mission has an invalid shape")
    page_x = _optional_sint32(page, 3)
    page_y = _optional_sint32(page, 4)
    if max(abs(page_x), abs(page_y)) > _MAX_TILE_PAGE_COORDINATE:
        raise DecodeError("semantic SLAM page is outside safe bounds")

    fields = decode_fields(entry.value)
    if tuple((field.number, field.wire_type) for field in fields) != (
        (1, 2),
        (4, 2),
        (8, 2),
    ):
        raise DecodeError("semantic SLAM envelope has an invalid shape")
    metadata = decode_fields(first_bytes(entry.value, 4))
    if tuple(field.number for field in metadata) != tuple(
        sorted({field.number for field in metadata})
    ) or any(
        field.number not in (4, 5, 6)
        or field.wire_type != 0
        or not isinstance(field.value, int)
        or field.value > _MAX_TILE_PAGE_COORDINATE
        for field in metadata
    ):
        raise DecodeError("semantic SLAM metadata has an invalid shape")
    if first_bytes(entry.value, 8) != mission:
        raise DecodeError("semantic SLAM mission does not match its page key")

    layer = first_bytes(entry.value, 1)
    layer_fields = decode_fields(layer)
    if tuple((field.number, field.wire_type) for field in layer_fields) != (
        (4, 2),
        (5, 2),
    ):
        raise DecodeError("semantic SLAM layer has an invalid shape")
    dimensions = first_bytes(layer, 4)
    if (
        tuple(_optional_varint(dimensions, number) for number in range(1, 5))
        != (
            1,
            1,
            TILE_SIDE,
            TILE_SIDE,
        )
        or len(decode_fields(dimensions)) != 4
    ):
        raise DecodeError("unsupported semantic SLAM dimensions")
    cells_wrapper = first_bytes(layer, 5)
    cell_fields = decode_fields(cells_wrapper)
    if tuple((field.number, field.wire_type) for field in cell_fields) != ((1, 2),):
        raise DecodeError("semantic SLAM cells have an invalid shape")
    cells = first_bytes(cells_wrapper, 1)
    if len(cells) != SEMANTIC_BYTES:
        raise DecodeError("invalid semantic SLAM cell length")
    return SlamSemanticTile(
        page_x=page_x,
        page_y=page_y,
        mission_token=hashlib.sha256(mission).hexdigest(),
        cells=cells,
    )


def _composite_floor_tile(
    floor: Image.Image, origin: tuple[int, int], pixels: bytes
) -> None:
    """Blend one tile and release all native cores before opening the next."""
    x, y = origin
    box = (x, y, x + TILE_SIDE, y + TILE_SIDE)
    with (
        closing(Image.frombytes("RGBA", (TILE_SIDE, TILE_SIDE), pixels)) as overlay,
        closing(floor.crop(box)) as background,
        closing(Image.alpha_composite(background, overlay)) as composite,
    ):
        floor.paste(composite, box)


def render_slam_map(
    tiles: tuple[SlamTile, ...],
    *,
    structure_tiles: tuple[SlamStructureTile, ...] = (),
    floor_plan: FloorPlan | None = None,
    robot_position: tuple[float, float, str] | None = None,
    width: int = 1024,
    height: int = 1024,
) -> bytes:
    """Render a complete local isometric map without retaining a huge point cloud."""
    if not tiles:
        raise DecodeError("no photorealistic SLAM tiles are cached")
    if len(tiles) > MAX_SLAM_TILES or len(structure_tiles) > MAX_SLAM_TILES:
        raise DecodeError("too many photorealistic SLAM tiles")
    page_coordinates = {(tile.page_x, tile.page_y) for tile in tiles}
    page_coordinates.update((tile.page_x, tile.page_y) for tile in structure_tiles)
    cell_points = [
        (page_x * TILE_SIDE, page_y * TILE_SIDE) for page_x, page_y in page_coordinates
    ]
    if floor_plan is not None:
        cell_points.extend(
            (round(x / VOXEL_SCALE_METERS), round(y / VOXEL_SCALE_METERS))
            for room in floor_plan.rooms
            for x, y in room.boundary
        )
    min_cell_x = min(point[0] for point in cell_points)
    min_cell_y = min(point[1] for point in cell_points)
    max_cell_x = max(point[0] for point in cell_points) + TILE_SIDE - 1
    max_cell_y = max(point[1] for point in cell_points) + TILE_SIDE - 1
    grid_width = max_cell_x - min_cell_x + 1
    grid_height = max_cell_y - min_cell_y + 1
    if (
        grid_width > MAX_SCENE_SPAN
        or grid_height > MAX_SCENE_SPAN
        or grid_width * grid_height > MAX_SCENE_RASTER_CELLS
    ):
        raise DecodeError("photorealistic SLAM map raster is too large")

    top_down = Image.new("RGBA", (grid_width, grid_height), (0, 0, 0, 0))
    top_draw = ImageDraw.Draw(top_down, "RGBA")
    room_colors = (
        (91, 143, 249, 74),
        (97, 221, 170, 74),
        (120, 211, 248, 74),
        (114, 98, 253, 74),
        (246, 144, 61, 74),
        (240, 139, 180, 74),
    )
    if floor_plan is not None:
        for index, room in enumerate(floor_plan.rooms):
            polygon = [
                (
                    x / VOXEL_SCALE_METERS - min_cell_x,
                    y / VOXEL_SCALE_METERS - min_cell_y,
                )
                for x, y in room.boundary
            ]
            top_draw.polygon(polygon, fill=room_colors[index % len(room_colors)])

    for structure_tile in structure_tiles:
        origin = (
            structure_tile.page_x * TILE_SIDE - min_cell_x,
            structure_tile.page_y * TILE_SIDE - min_cell_y,
        )
        pixels = bytearray(TILE_SIDE * TILE_SIDE * 4)
        for index, occupancy in enumerate(structure_tile.occupancy):
            if occupancy == 1:
                continue
            shade = 46 if occupancy == 0 else 65
            pixels[index * 4 : index * 4 + 4] = bytes(
                (shade, shade + 7, shade + 12, 105)
            )
        _composite_floor_tile(top_down, origin, bytes(pixels))

    for photo_tile in tiles:
        origin = (
            photo_tile.page_x * TILE_SIDE - min_cell_x,
            photo_tile.page_y * TILE_SIDE - min_cell_y,
        )
        _composite_floor_tile(top_down, origin, photo_tile.floor_rgba)

    margin_x = 6
    vertical_headroom = round((TILE_HEIGHT - 7) * 2.5) + 8
    projected_width = 2 * (grid_width + grid_height - 2) + margin_x * 2 + 1
    projected_height = grid_width + grid_height - 1 + vertical_headroom + 8
    # Fit the entire floor into a bounded intermediate image. Rejecting a
    # large projection here defeats the larger tile store; clipping pages
    # would recreate holes. Apply one scale to every geometry layer instead.
    # Two intermediate pixels per final output pixel on each axis retain
    # antialiasing without allocating a native-resolution image for a camera
    # thumbnail. Keep the independent hard ceiling for larger requested sizes.
    projection_budget = min(MAX_RENDER_PIXELS, max(1, width * height * 4))
    projection_scale = min(
        1.0, math.sqrt(projection_budget / (projected_width * projected_height))
    )
    projected_width = max(1, math.floor(projected_width * projection_scale))
    projected_height = max(1, math.floor(projected_height * projection_scale))
    del top_draw
    scene = top_down.transform(
        (projected_width, projected_height),
        Image.Transform.AFFINE,
        (
            0.25 / projection_scale,
            0.5 / projection_scale,
            -0.25 * margin_x - 0.5 * vertical_headroom - 0.5 * (grid_height - 1),
            -0.25 / projection_scale,
            0.5 / projection_scale,
            0.25 * margin_x - 0.5 * vertical_headroom + 0.5 * (grid_height - 1),
        ),
        resample=Image.Resampling.BILINEAR,
    )
    # Release each raster after its last use. At the pixel ceiling a single
    # RGBA image is 64 MiB; retained draw contexts also keep its core alive.
    top_down.close()

    def project_cell(x: float, y: float, z: float = 0) -> tuple[float, float]:
        local_x = x - min_cell_x
        local_y = y - min_cell_y
        return (
            (margin_x + 2 * (local_x - local_y) + 2 * (grid_height - 1))
            * projection_scale,
            (vertical_headroom + local_x + local_y - z * 2.5) * projection_scale,
        )

    with closing(scene):
        scene = _paint_voxels(
            scene,
            tiles,
            min_cell_x=min_cell_x,
            min_cell_y=min_cell_y,
            grid_height=grid_height,
            margin_x=margin_x,
            vertical_headroom=vertical_headroom,
            projection_scale=projection_scale,
        )
    draw = ImageDraw.Draw(scene, "RGBA")

    labels: list[tuple[str, float, float]] = []
    if floor_plan is not None:
        for room in floor_plan.rooms:
            polygon = [
                project_cell(x / VOXEL_SCALE_METERS, y / VOXEL_SCALE_METERS)
                for x, y in room.boundary
            ]
            draw.line((*polygon, polygon[0]), fill=(225, 237, 250, 155), width=2)
            center_x = sum(point[0] for point in polygon) / len(polygon)
            center_y = sum(point[1] for point in polygon) / len(polygon)
            labels.append((room.name, center_x, center_y))

    robot_marker: tuple[float, float] | None = None
    if robot_position is not None:
        robot_marker = project_cell(
            robot_position[0] / VOXEL_SCALE_METERS,
            robot_position[1] / VOXEL_SCALE_METERS,
            2,
        )

    # Matic's app presents the isometric scene from the opposite side of the
    # house from the raw x-y projection above. Mirror the finished geometry,
    # then mirror only the pending overlay coordinates so labels themselves
    # remain readable and the robot marker stays exact.
    del draw
    with closing(scene):
        scene = ImageOps.mirror(scene)
    mirror_x = scene.width - 1
    labels = [(name, mirror_x - x, y) for name, x, y in labels]
    if robot_marker is not None:
        robot_marker = (mirror_x - robot_marker[0], robot_marker[1])

    bounds = scene.getbbox()
    if bounds is None:
        raise DecodeError("photorealistic SLAM map has no visible content")
    with closing(scene):
        cropped = scene.crop(bounds)
    scale = min((width - 32) / cropped.width, (height - 32) / cropped.height)
    target = (
        max(1, round(cropped.width * scale)),
        max(1, round(cropped.height * scale)),
    )
    if cropped.size != target:
        # Pillow resamples RGBA via premultiplied RGBa. Perform those same steps
        # explicitly so the old full-size core can be closed between phases.
        with closing(cropped):
            cropped = cropped.convert("RGBa")
        with closing(cropped):
            cropped = cropped.resize(target, Image.Resampling.LANCZOS)
        with closing(cropped):
            cropped = cropped.convert("RGBA")
    image = Image.new("RGB", (width, height), "#0b1118")
    image.paste(
        cropped,
        ((width - target[0]) // 2, (height - target[1]) // 2),
        cropped,
    )
    cropped.close()
    output_draw = ImageDraw.Draw(image, "RGBA")
    offset_x = (width - target[0]) // 2
    offset_y = (height - target[1]) // 2

    def output_point(x: float, y: float) -> tuple[float, float]:
        return (
            offset_x + (x - bounds[0]) * scale,
            offset_y + (y - bounds[1]) * scale,
        )

    font_size = max(13, min(width, height) // 48)
    font = ImageFont.load_default(size=font_size)
    for name, center_x, center_y in labels:
        label_x, label_y = output_point(center_x, center_y)
        box = output_draw.textbbox((0, 0), name, font=font)
        label_width = box[2] - box[0] + 14
        label_height = box[3] - box[1] + 8
        output_draw.rounded_rectangle(
            (
                label_x - label_width / 2,
                label_y - label_height / 2,
                label_x + label_width / 2,
                label_y + label_height / 2,
            ),
            radius=6,
            fill=(11, 17, 24, 220),
            outline=(226, 236, 248, 135),
        )
        output_draw.text(
            (label_x, label_y),
            name,
            font=font,
            fill=(255, 255, 255, 255),
            anchor="mm",
        )
    if robot_marker is not None:
        robot_x, robot_y = output_point(*robot_marker)
        radius = max(9, min(width, height) // 60)
        output_draw.ellipse(
            (
                robot_x - radius * 1.7,
                robot_y - radius * 1.7,
                robot_x + radius * 1.7,
                robot_y + radius * 1.7,
            ),
            fill=(255, 255, 255, 48),
        )
        output_draw.ellipse(
            (
                robot_x - radius,
                robot_y - radius,
                robot_x + radius,
                robot_y + radius,
            ),
            fill=(12, 17, 24, 255),
            outline=(255, 255, 255, 255),
            width=3,
        )
    output = BytesIO()
    # Pillow's exhaustive PNG optimizer can monopolize Home Assistant's Python
    # process for seconds on a detailed map. Moderate compression keeps camera
    # refreshes responsive while preserving the exact image.
    image.save(output, "PNG", compress_level=4)
    del output_draw
    image.close()
    return output.getvalue()


def _decode_floor_rgba(payload: bytes) -> bytes:
    # The tensor is channel-major and its two spatial axes are stored in the
    # opposite order from PIL's row/column convention. A flat reversal happens
    # to put each page near the right place, but rotates the texture within the
    # page and leaves a visible 32 px checkerboard. Transposing the spatial axes
    # is the only dihedral orientation whose live neighboring edges are
    # continuous in both directions.
    channels = np.frombuffer(payload, dtype="<f2").reshape(4, TILE_SIDE, TILE_SIDE)
    pixels = channels.transpose(2, 1, 0)
    return bytes(np.clip(np.rint(pixels), 0, 255).astype(np.uint8).tobytes())


def _iter_voxels(tile: SlamTile) -> Iterator[SlamVoxel]:
    """Yield visible voxels directly from compact tile bytes."""
    ordinal = 0
    for outer in range(TILE_SIDE):
        for inner in range(TILE_SIDE):
            for height in range(TILE_HEIGHT):
                index = outer * TILE_SIDE * TILE_HEIGHT + inner * TILE_HEIGHT + height
                if not tile.surface_bits[index >> 3] & (1 << (7 ^ (index & 7))):
                    continue
                if tile.rgb_data:
                    red, green, blue = tile.rgb_data[ordinal * 3 : ordinal * 3 + 3]
                    color = (red, green, blue)
                else:
                    color = (96, 112, 128)
                ordinal += 1
                if height < 7:
                    continue
                yield SlamVoxel(
                    tile.page_x * TILE_SIDE + outer,
                    tile.page_y * TILE_SIDE + inner,
                    height - 7,
                    color,
                )


def _paint_voxels(
    scene: Image.Image,
    tiles: tuple[SlamTile, ...],
    *,
    min_cell_x: int,
    min_cell_y: int,
    grid_height: int,
    margin_x: int,
    vertical_headroom: int,
    projection_scale: float = 1.0,
) -> Image.Image:
    """Rasterize the point cloud in bounded vector batches."""
    width, height = scene.size
    pixels = np.array(scene, dtype=np.uint8, copy=True)
    sorted_tiles = sorted(
        tiles, key=lambda item: (item.page_x + item.page_y, item.page_x)
    )
    for batch_start in range(0, len(sorted_tiles), 64):
        batch = sorted_tiles[batch_start : batch_start + 64]
        surface_bytes = b"".join(tile.surface_bits for tile in batch)
        surfaces = np.unpackbits(
            np.frombuffer(surface_bytes, dtype=np.uint8),
            bitorder="big",
        ).reshape(len(batch), TILE_SIDE, TILE_SIDE, TILE_HEIGHT)
        tile_indexes, outers, inners, levels = np.nonzero(surfaces)
        if not len(levels):
            continue
        surface_counts = np.count_nonzero(surfaces, axis=(1, 2, 3))
        color_data = b"".join(
            tile.rgb_data
            if tile.rgb_data
            else bytes((96, 112, 128)) * int(surface_counts[index])
            for index, tile in enumerate(batch)
        )
        colors = np.frombuffer(color_data, dtype=np.uint8).reshape(-1, 3)
        visible = levels >= 7
        if not np.any(visible):
            continue
        tile_indexes = tile_indexes[visible]
        outers = outers[visible]
        inners = inners[visible]
        levels = levels[visible]
        colors = colors[visible]
        page_x = np.asarray([tile.page_x for tile in batch], dtype=np.int32)
        page_y = np.asarray([tile.page_y for tile in batch], dtype=np.int32)
        # The surface tensor uses the same first-axis-x, second-axis-y layout
        # as the floor tensor. Keeping its former reversed/swapped transform
        # made each 32-cell point-cloud page internally face a different way
        # from the stitched floor beneath it.
        local_x = page_x[tile_indexes] * TILE_SIDE + outers - min_cell_x
        local_y = page_y[tile_indexes] * TILE_SIDE + inners - min_cell_y
        projected_x = (
            (margin_x + 2 * (local_x - local_y) + 2 * (grid_height - 1))
            * projection_scale
        ).astype(np.int32)
        projected_y = np.rint(
            (vertical_headroom + local_x + local_y - (levels - 7) * 2.5)
            * projection_scale
        ).astype(np.int32)
        for offset_y in (-1, 0):
            for offset_x in (-1, 0, 1):
                target_x = projected_x + offset_x
                target_y = projected_y + offset_y
                valid = (
                    (target_x >= 0)
                    & (target_x < width)
                    & (target_y >= 0)
                    & (target_y < height)
                )
                pixels[target_y[valid], target_x[valid], :3] = colors[valid]
                pixels[target_y[valid], target_x[valid], 3] = 245
    return Image.fromarray(pixels, "RGBA")


def _decode_nibbles(payload: bytes) -> bytes:
    if len(payload) != TILE_SIDE * TILE_SIDE // 2:
        raise DecodeError("invalid integrated SLAM plane length")
    # Values are packed low nibble first. As with the photographic tensor, the
    # first spatial axis is map x and the second is map y, so transpose into
    # PIL's row-major y/x convention before compositing adjacent pages.
    packed = np.frombuffer(payload, dtype=np.uint8)
    values = np.empty(TILE_SIDE * TILE_SIDE, dtype=np.uint8)
    values[0::2] = packed & 0x0F
    values[1::2] = packed >> 4
    return bytes(values.reshape(TILE_SIDE, TILE_SIDE).T.tobytes())


def _optional_varint(payload: bytes, number: int) -> int:
    try:
        return first_varint(payload, number)
    except DecodeError:
        return 0


def _optional_sint32(payload: bytes, number: int) -> int:
    value = _optional_varint(payload, number) & 0xFFFFFFFF
    return (value >> 1) ^ -(value & 1)
