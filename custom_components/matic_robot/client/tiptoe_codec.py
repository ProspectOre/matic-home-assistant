"""Robot-local Tiptoe hours and the robot's independent activity flag."""

from dataclasses import dataclass
from typing import Literal

from google.protobuf.message import DecodeError

from .telemetry_fields import bounded_fields

TiptoeField = Literal["enabled", "start", "end"]


@dataclass(frozen=True, slots=True)
class Tiptoe:
    """Seconds since local midnight, with no date or UTC conversion."""

    enabled: bool
    start: int
    end: int
    active: bool


def _messages(data: bytes, count: int) -> dict[int, bytes]:
    result: dict[int, bytes] = {}
    for field in bounded_fields(data, max_bytes=128, max_fields=count):
        if (
            not 1 <= field.number <= count
            or field.number in result
            or not isinstance(field.value, bytes)
            or field.wire_type != 2
        ):
            raise DecodeError("Invalid Tiptoe message")
        result[field.number] = field.value
    if len(result) != count:
        raise DecodeError("Missing Tiptoe field")
    return result


def _scalar(data: bytes, maximum: int) -> int:
    # An empty wrapper represents false or midnight. Missing wrappers are unknown.
    if not data:
        return 0
    fields = bounded_fields(data, max_bytes=8, max_fields=1)
    if len(fields) != 1:
        raise DecodeError("Invalid Tiptoe scalar")
    field = fields[0]
    if (
        field.number != 1
        or field.wire_type != 0
        or not isinstance(field.value, int)
        or not 0 <= field.value <= maximum
    ):
        raise DecodeError("Invalid Tiptoe value")
    return field.value


def decode_tiptoe(data: object) -> Tiptoe | None:
    """Withhold controls for unsupported, partial or ambiguous reports."""
    if not isinstance(data, bytes):
        return None
    try:
        status = _messages(data, 2)
        settings = _messages(status[1], 3)
        return Tiptoe(
            bool(_scalar(settings[1], 1)),
            _scalar(settings[2], 86399),
            _scalar(settings[3], 86399),
            bool(_scalar(status[2], 1)),
        )
    except DecodeError:
        return None
