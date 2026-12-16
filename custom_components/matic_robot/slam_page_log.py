"""Append-only binary log of map pages, read back by offset.

The log keeps raw page bytes out of JSON: a save appends only the pages that
changed, and a load reads one record at a time. A small JSON index, written
atomically after the log is synced, holds each live record's offset and length
and is the commit point; bytes past its committed length are discarded.

Record, little endian: magic u16 | layer u8 | key_len u16 | value_len u32 |
key | value | crc32 u32. The CRC covers the header and the payload.
"""

from __future__ import annotations

import os
import struct
import zlib
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import NamedTuple

from .client import HermesCollectionEntry

FILE_HEADER = b"MATICPG\x01"
MAGIC = 0x4750
_RECORD_HEAD = struct.Struct("<HBHI")
_CRC = struct.Struct("<I")
RECORD_OVERHEAD = _RECORD_HEAD.size + _CRC.size
# The 16-bit key length field bounds a key.
MAX_KEY_BYTES = 0xFFFF


class PageRef(NamedTuple):
    """Where one committed record sits in its log."""

    offset: int
    length: int


def log_path(directory: Path, stem: str, generation: int) -> Path:
    """Return the log file of one generation."""
    return directory / f"{stem}.{generation}.bin"


def _record_frame(
    structural: bool, entry: HermesCollectionEntry
) -> tuple[bytes, bytes]:
    """Return a page record's header and CRC; the page bytes go between them."""
    if len(entry.key) > MAX_KEY_BYTES:
        raise ValueError("page key exceeds the record's key length field")
    head = _RECORD_HEAD.pack(MAGIC, int(structural), len(entry.key), len(entry.value))
    crc = zlib.crc32(entry.value, zlib.crc32(entry.key, zlib.crc32(head)))
    return head, _CRC.pack(crc)


_PRIVATE_MODE = 0o600


def append_pages(
    path: Path,
    committed_length: int,
    pages: Sequence[tuple[bool, HermesCollectionEntry]],
) -> tuple[list[PageRef], int]:
    """Append pages after the committed bytes, sync, and return where they went.

    A length of zero starts a new log. Bytes past the committed length belong
    to a write no index committed and are dropped first.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    refs: list[PageRef] = []
    flags = os.O_RDWR | os.O_CREAT | (0 if committed_length else os.O_TRUNC)
    descriptor = os.open(path, flags, _PRIVATE_MODE)
    with open(descriptor, "r+b", buffering=0) as log:
        # Map pages are as private as the index: owner-only whatever the
        # umask, and a log an older build left open is tightened.
        os.fchmod(descriptor, _PRIVATE_MODE)
        if committed_length:
            log.truncate(committed_length)
            log.seek(committed_length)
            position = committed_length
        else:
            log.write(FILE_HEADER)
            position = len(FILE_HEADER)
        for structural, entry in pages:
            # Written in parts, so a save never copies a page.
            head, crc = _record_frame(structural, entry)
            for part in (head, entry.key, entry.value, crc):
                log.write(part)
            length = RECORD_OVERHEAD + len(entry.key) + len(entry.value)
            refs.append(PageRef(position, length))
            position += length
        log.flush()
        os.fsync(log.fileno())
    return refs, position


def read_pages(
    path: Path,
    structural: bool,
    refs: Sequence[PageRef],
    committed_length: int,
    max_entry_bytes: int,
) -> Iterator[HermesCollectionEntry | None]:
    """Yield each referenced page of one layer, or ``None`` for a bad record.

    A record is bad when it lies outside the committed bytes, is longer than
    the page limit allows, or fails its magic, layer, length or CRC check. A
    missing or foreign log makes every record bad.
    """
    try:
        # All reads use pread on the descriptor, bypassing the Python read buffer.
        log = open(path, "rb", buffering=0)
    except OSError:
        yield from (None for _ in refs)
        return
    with log:
        descriptor = log.fileno()
        if os.pread(descriptor, len(FILE_HEADER), 0) != FILE_HEADER:
            yield from (None for _ in refs)
            return
        for ref in refs:
            yield _read_record(
                descriptor, ref, structural, committed_length, max_entry_bytes
            )


def _read_record(
    descriptor: int,
    ref: PageRef,
    structural: bool,
    committed_length: int,
    max_entry_bytes: int,
) -> HermesCollectionEntry | None:
    offset, length = ref
    if (
        offset < len(FILE_HEADER)
        or length < RECORD_OVERHEAD
        or length > RECORD_OVERHEAD + max_entry_bytes
        or offset + length > committed_length
    ):
        return None
    record = os.pread(descriptor, length, offset)
    if len(record) != length:
        return None
    magic, layer, key_length, value_length = _RECORD_HEAD.unpack_from(record)
    if (
        magic != MAGIC
        or layer != int(structural)
        or RECORD_OVERHEAD + key_length + value_length != length
    ):
        return None
    (crc,) = _CRC.unpack_from(record, length - _CRC.size)
    if zlib.crc32(memoryview(record)[: length - _CRC.size]) != crc:
        return None
    start = _RECORD_HEAD.size
    return HermesCollectionEntry(
        record[start : start + key_length],
        record[start + key_length : start + key_length + value_length],
    )
