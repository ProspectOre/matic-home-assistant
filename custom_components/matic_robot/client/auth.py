"""Encode and validate Hermes credentials."""

from __future__ import annotations

import re
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from dataclasses import dataclass
from typing import cast
from uuid import UUID, uuid4

from google.protobuf.message import DecodeError

from .proto.hermes_auth_pb2 import BotToken, TokenRequest

AUTHORIZATION_KEY = "authorization"
BEARER_PREFIX = "Bearer: "


@dataclass(frozen=True, slots=True)
class HermesCredential:
    """A robot-issued credential scoped to one Hermes user."""

    hashed_token: bytes
    user: bytes

    def __post_init__(self) -> None:
        if not self.hashed_token or not self.user:
            raise ValueError("Hermes credential is incomplete")
        if hermes_app_id(self.issued_user_id) is None:
            raise ValueError("Hermes credential has an invalid user identity")

    @classmethod
    def from_message(cls, token: BotToken) -> HermesCredential:
        """Create a validated credential from a protocol response."""
        return cls(hashed_token=bytes(token.hashed_token), user=bytes(token.user))

    @classmethod
    def from_storage(cls, value: str) -> HermesCredential:
        """Decode the config-entry representation."""
        try:
            payload = b64decode(value, validate=True)
            token = BotToken.FromString(payload)
            return cls.from_message(token)
        except (Base64Error, DecodeError, TypeError, ValueError) as err:
            raise ValueError("Stored Hermes credential is invalid") from err

    def _message(self) -> BotToken:
        return BotToken(hashed_token=self.hashed_token, user=self.user)

    def to_storage(self) -> str:
        """Encode the complete protobuf for config-entry storage."""
        return b64encode(self._message().SerializeToString()).decode("ascii")

    def bearer_header(self) -> str:
        """Build the authorization value used by the official Hermes client."""
        return f"{BEARER_PREFIX}{self.to_storage()}"

    def metadata(self) -> dict[str, str]:
        """Return grpclib call metadata."""
        return {AUTHORIZATION_KEY: self.bearer_header()}

    @property
    def app_id(self) -> str:
        """Return the app UUID nested in the robot-issued user wire value."""
        # __post_init__ already rejected identities without one.
        return cast(str, hermes_app_id(self.issued_user_id))

    @property
    def issued_user_id(self) -> str:
        """Return the user ID exactly as the robot issued it."""
        try:
            request = TokenRequest.FromString(self.user)
        except DecodeError as err:
            raise ValueError("Hermes credential has malformed user data") from err
        return cast(str, request.user_id)


def new_hermes_user_id() -> str:
    """Return the UUID-v4 user identifier expected by Hermes pairing."""
    return str(uuid4())


_ISSUED_SUFFIX = re.compile(r"[0-9A-Za-z]+")


def hermes_app_id(issued_user_id: str) -> str | None:
    """Return the app UUID inside a robot-issued user ID, or None.

    Robots return the requested UUIDv4, or (firmware seen in November 2026)
    that UUID followed by "-" and a short per-token suffix, for example
    "40dd38c5-0492-49de-b333-41f16f67471e-1a2b3c4d".
    """
    if is_valid_hermes_user_id(issued_user_id):
        return issued_user_id
    app_id, separator, suffix = issued_user_id.rpartition("-")
    if (
        separator
        and _ISSUED_SUFFIX.fullmatch(suffix)
        and is_valid_hermes_user_id(app_id)
    ):
        return app_id
    return None


def is_valid_hermes_user_id(value: str) -> bool:
    """Validate a UUID-v4 Hermes user identifier."""
    try:
        parsed = UUID(value)
    except ValueError:
        return False
    return parsed.version == 4 and str(parsed) == value.lower()
