"""Decode current-floor combined cleaning passes from bounded collection pages."""

from .models import HermesCollectionEntry
from .slam_tiles import decode_slam_mission_id
from .wire import decode_fields

type Tiles = dict[tuple[int, int], bytes]


def _fields(data: bytes, numbers: set[int]) -> dict[int, bytes]:
    fields = decode_fields(data, max_fields=len(numbers))
    result = {f.number: f.value for f in fields if isinstance(f.value, bytes)}
    if result.keys() != numbers:
        raise ValueError
    return result


def _position(data: bytes, start: int) -> tuple[int, int]:
    coords = [0, 0]
    seen = set()
    for field in decode_fields(data, max_fields=2):
        index = field.number - start
        raw = field.value
        if index not in (0, 1) or index in seen or field.wire_type != 0:
            raise ValueError
        if not isinstance(raw, int) or raw > 262144:
            raise ValueError
        seen.add(index)
        coords[index] = (raw >> 1) ^ -(raw & 1)
    return coords[0], coords[1]


def apply_coverage_tile(
    pages: Tiles, entry: HermesCollectionEntry, mission: int
) -> None:
    """Apply one verified mission event; malformed values never change the pages."""
    key = _fields(entry.key, {1, 2})
    if decode_slam_mission_id(key[2]) != mission:
        return
    x, y = _position(key[1], 3)
    if not entry.value:
        pages.pop((x, y), None)
        return
    value = _fields(entry.value, {1, 4, 8})
    if value[8] != key[2] or _position(value[4], 4) != (32 * x, 32 * y):
        raise ValueError
    image = _fields(value[1], {4, 5})
    cells = _fields(image[5], {1})[1]
    if image[4] != b"\x08\x01\x10\x01\x18\x20\x20\x20" or len(cells) != 1024:
        raise ValueError
    pages[x, y] = cells


def decode_coverage_tiles(
    entries: tuple[HermesCollectionEntry, ...], mission: int
) -> Tiles:
    """Keep the last page received for each position on the requested mission."""
    pages: Tiles = {}
    for entry in entries:
        apply_coverage_tile(pages, entry, mission)
    if not pages or len(entries) >= 4096:
        raise ValueError
    return pages
