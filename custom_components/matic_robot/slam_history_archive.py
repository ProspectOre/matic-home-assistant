"""Encode bounded map archives outside the event loop."""

from __future__ import annotations

import base64
import hashlib
import json
from collections.abc import Sequence

from . import slam_history_format as _history_format
from .map_schema import HistoryArchive, HistoryArchiveRecord
from .slam_history_format import HistoryRequestError


def _archive_bytes(archive: HistoryArchive) -> bytes:
    return json.dumps(archive, separators=(",", ":")).encode()


def encode_archive(
    selected: Sequence[_history_format.SlamHistorySnapshot],
) -> tuple[HistoryArchive, bytes]:
    archive_records: list[HistoryArchiveRecord] = []
    encoded_size = 0
    for item in selected:
        encoded_photo = base64.b64encode(item.compressed).decode("ascii")
        encoded_size += len(encoded_photo)
        if encoded_size > _history_format.MAX_ARCHIVE_BYTES:
            raise HistoryRequestError("history-archive-too-large")
        archive_records.append(
            {
                "source_id": item.record_id,
                "created_at": item.created_at.isoformat(),
                "name": item.name,
                "sha256": hashlib.sha256(item.compressed).hexdigest(),
                "scene_zlib_base64": encoded_photo,
                "frame": item.frame,
            }
        )
    result: HistoryArchive = {
        "format": "matic-map-archive",
        "version": 1,
        "records": archive_records,
    }
    encoded = _archive_bytes(result)
    if len(encoded) > _history_format.MAX_ARCHIVE_BYTES:
        raise HistoryRequestError("history-archive-too-large")
    return result, encoded
