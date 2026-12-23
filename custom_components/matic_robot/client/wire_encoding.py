"""Write protobuf fields the way the Matic app's encoder does."""

from __future__ import annotations

import struct
from uuid import UUID

from .wire import WireField


def wrapped_uuid(value: str) -> bytes:
    uuid_int = UUID(value).int
    return bytes_field(
        2,
        fixed64_field(1, uuid_int >> 64) + fixed64_field(2, uuid_int & ((1 << 64) - 1)),
    )


def bytes_field(number: int, value: bytes) -> bytes:
    return varint((number << 3) | 2) + varint(len(value)) + value


def varint_field(number: int, value: int) -> bytes:
    return varint(number << 3) + varint(value)


def fixed32_field(number: int, value: int) -> bytes:
    return varint((number << 3) | 5) + value.to_bytes(4, "little")


def float_field(number: int, value: float) -> bytes:
    """Encode protobuf float while matching official omission of zero."""
    if value == 0:
        return b""
    return fixed32_field(number, struct.unpack("<I", struct.pack("<f", value))[0])


def fixed64_field(number: int, value: int) -> bytes:
    return varint((number << 3) | 1) + value.to_bytes(8, "little")


def varint(value: int) -> bytes:
    output = bytearray()
    while value > 0x7F:
        output.append((value & 0x7F) | 0x80)
        value >>= 7
    output.append(value)
    return bytes(output)


def wire_field(field: WireField) -> bytes:
    """Write one decoded field back."""
    tag = varint((field.number << 3) | field.wire_type)
    if isinstance(field.value, int):
        return tag + varint(field.value)
    length = varint(len(field.value)) if field.wire_type == 2 else b""
    return tag + length + field.value
