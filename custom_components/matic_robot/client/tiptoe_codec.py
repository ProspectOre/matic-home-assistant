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


def _messages(
    data: bytes, count: int, *, allow_schedule_extension: bool = False
) -> dict[int, bytes]:
    result: dict[int, bytes] = {}
    extension_seen = False
    for field in bounded_fields(
        data, max_bytes=128, max_fields=count + int(allow_schedule_extension)
    ):
        # An extended schedule report has one additional Boolean. Its
        # meaning is unverified and it is not part of our write contract.
        if allow_schedule_extension and field.number == 4:
            if extension_seen or field.wire_type != 0 or field.value not in (0, 1):
                raise DecodeError("Invalid Tiptoe schedule extension")
            extension_seen = True
            continue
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
    # Nonempty input yields one field or a decode error under this budget.
    (field,) = bounded_fields(data, max_bytes=8, max_fields=1)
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
        settings = _messages(status[1], 3, allow_schedule_extension=True)
        return Tiptoe(
            bool(_scalar(settings[1], 1)),
            _scalar(settings[2], 86399),
            _scalar(settings[3], 86399),
            bool(_scalar(status[2], 1)),
        )
    except DecodeError:
        return None
