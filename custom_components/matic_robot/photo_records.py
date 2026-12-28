"""What Home Assistant remembers about each saved photo."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from .client import RobotPose


class PhotoSource(StrEnum):
    """Who asked for a photo."""

    HOME_ASSISTANT = "home_assistant"
    MATIC_APP = "matic_app"


@dataclass(frozen=True, slots=True)
class PhotoPlace:
    """Where the robot was when a photo was saved."""

    area: str | None
    x: float | None = None
    y: float | None = None
    heading: float | None = None
    mission_id: int | None = None

    @classmethod
    def at(cls, area: str | None, pose: RobotPose | None) -> PhotoPlace:
        if pose is None:
            return cls(area)
        return cls(area, pose.x, pose.y, pose.heading, pose.mission_id)


@dataclass(frozen=True, slots=True)
class CheckShot:
    """Which photo of a photo check this is, by the names it had then."""

    stop: str
    # The stop's place in the check, and the photo's place in its look-around.
    index: int
    turn: int = 0
    route: str | None = None
    route_id: str | None = None


@dataclass(frozen=True, slots=True)
class CleanPhoto:
    """Which clean a photo was taken for, and of which of its rooms."""

    run_id: str
    moment: Literal["before", "after"]
    room_id: str


@dataclass(frozen=True, slots=True)
class PhotoRecord:
    """One saved photo. ``size`` counts the full image and its preview."""

    photo_id: str
    captured_at: datetime
    album: str
    source: PhotoSource
    size: int
    sha256: str
    has_preview: bool
    place: PhotoPlace
    starred: bool = False
    check: CheckShot | None = None
    pending_delete: bool = False
    # False once the robot confirmed that its own copy is gone.
    robot_copy: bool = True
    clean: CleanPhoto | None = None


def encode_record(record: PhotoRecord) -> dict[str, Any]:
    data = asdict(record)
    data["captured_at"] = record.captured_at.isoformat()
    return data


def decode_record(data: Any) -> PhotoRecord | None:
    try:
        return PhotoRecord(
            str(UUID(data["photo_id"])),
            datetime.fromisoformat(data["captured_at"]),
            str(data["album"]),
            PhotoSource(data["source"]),
            int(data["size"]),
            str(data["sha256"]),
            bool(data["has_preview"]),
            PhotoPlace(**data["place"]),
            bool(data.get("starred", False)),
            CheckShot(**check) if (check := data.get("check")) else None,
            bool(data.get("pending_delete", False)),
            bool(data.get("robot_copy", True)),
            CleanPhoto(**clean) if (clean := data.get("clean")) else None,
        )
    except KeyError, TypeError, ValueError:
        return None
