"""The binary page log: records, committed length, hostile input and memory."""

from __future__ import annotations

import json
import os
import stat
import struct
import tracemalloc
import zlib
from pathlib import Path

import pytest

from custom_components.matic_robot.client import HermesCollectionEntry
from custom_components.matic_robot.slam_page_log import (
    FILE_HEADER,
    MAX_KEY_BYTES,
    RECORD_OVERHEAD,
    PageRef,
    append_pages,
    log_path,
    read_pages,
)
from tests.slam_store_probes import encode_entry

LIMIT = 128 * 1024


def _entry(index: int, size: int = 64) -> HermesCollectionEntry:
    return HermesCollectionEntry(f"key-{index}".encode(), bytes([index % 256]) * size)


def _read(path: Path, structural: bool, refs, length: int) -> list:
    return list(read_pages(path, structural, refs, length, LIMIT))


def test_pages_round_trip_and_append_after_the_committed_length(tmp_path) -> None:
    path = log_path(tmp_path, "stem", 3)
    assert path == tmp_path / "stem.3.bin"
    first = [(False, _entry(1)), (True, _entry(2))]
    refs, length = append_pages(path, 0, first)
    assert path.read_bytes().startswith(FILE_HEADER)
    assert refs[0] == PageRef(len(FILE_HEADER), RECORD_OVERHEAD + 5 + 64)
    assert length == path.stat().st_size

    # An uncommitted write left bytes behind: the next append drops them.
    with path.open("ab") as log:
        log.write(b"torn record")
    more, longer = append_pages(path, length, [(False, _entry(3))])
    assert more == [PageRef(length, refs[0].length)]
    assert longer == path.stat().st_size

    assert _read(path, False, [refs[0], more[0]], longer) == [_entry(1), _entry(3)]
    assert _read(path, True, [refs[1]], longer) == [_entry(2)]


@pytest.mark.parametrize("committed", [False, True])
def test_a_log_is_readable_only_by_its_owner(tmp_path, committed) -> None:
    path = tmp_path / "log.bin"
    length = 0
    if committed:
        # A log left readable by others is tightened by the next append.
        _, length = append_pages(path, 0, [(False, _entry(1))])
        path.chmod(0o644)
    previous = os.umask(0o022)
    try:
        append_pages(path, length, [(False, _entry(2))])
    finally:
        os.umask(previous)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_bad_records_read_as_none_and_the_rest_survive(tmp_path) -> None:
    path = tmp_path / "log.bin"
    refs, length = append_pages(path, 0, [(False, _entry(n)) for n in range(4)])
    data = bytearray(path.read_bytes())
    data[refs[1].offset + 20] ^= 0xFF  # crc mismatch
    data[refs[2].offset] ^= 0xFF  # bad magic
    path.write_bytes(bytes(data))
    good = refs[0]
    hostile = [
        good,
        refs[1],
        refs[2],
        PageRef(refs[3].offset, refs[3].length + 1),  # length disagrees
        PageRef(length, refs[3].length),  # past the committed length
        PageRef(0, good.length),  # inside the file header
        PageRef(good.offset, RECORD_OVERHEAD - 1),  # shorter than any record
        PageRef(good.offset, RECORD_OVERHEAD + LIMIT + 1),  # over the page limit
        refs[3],
    ]
    pages = _read(path, False, hostile, length)
    assert pages == [_entry(0), *[None] * 7, _entry(3)]
    # A record read as the other layer is bad too.
    assert _read(path, True, [good], length) == [None]
    # A log cut short reads what it still holds.
    assert _read(path, False, [refs[3]], length + 100) == [_entry(3)]
    path.write_bytes(bytes(data[: refs[3].offset + 5]))
    assert _read(path, False, [refs[3]], length) == [None]


def test_a_missing_or_foreign_log_reads_every_record_as_bad(tmp_path) -> None:
    refs = [PageRef(len(FILE_HEADER), 100)] * 2
    assert _read(tmp_path / "missing.bin", False, refs, 1000) == [None, None]
    foreign = tmp_path / "foreign.bin"
    foreign.write_bytes(b"NOTMATIC" + bytes(200))
    assert _read(foreign, False, refs, 1000) == [None, None]


def test_a_record_carries_its_layer_lengths_and_crc(tmp_path) -> None:
    entry = _entry(7, size=3)
    path = tmp_path / "log.bin"
    append_pages(path, 0, [(True, entry)])
    record = path.read_bytes()[len(FILE_HEADER) :]
    assert record[:9] == struct.pack("<HBHI", 0x4750, 1, len(entry.key), 3)
    assert record[9:-4] == entry.key + entry.value
    assert struct.unpack("<I", record[-4:])[0] == zlib.crc32(record[:-4])
    with pytest.raises(ValueError, match="key length"):
        append_pages(
            path, 0, [(False, HermesCollectionEntry(bytes(MAX_KEY_BYTES + 1), b""))]
        )


def test_saving_and_loading_hold_one_record_beyond_the_pages(tmp_path) -> None:
    """The old JSON form held about three copies; the log holds one record."""
    pages = [(False, _entry(n, size=96 * 1024)) for n in range(64)]
    raw = sum(len(entry.key) + len(entry.value) for _, entry in pages)
    record = RECORD_OVERHEAD + 96 * 1024 + 16
    path = tmp_path / "log.bin"

    tracemalloc.start()
    try:
        refs, length = append_pages(path, 0, pages)
        _, save_peak = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        before, _ = tracemalloc.get_traced_memory()
        loaded = _read(path, False, refs, length)
        _, load_peak = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        json.dumps([encode_entry(entry) for _, entry in pages])
        _, json_peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert len(loaded) == len(pages)
    assert save_peak < record
    assert load_peak - before < raw + 2 * record + 64 * 1024
    assert json_peak > 2 * raw
