"""Encode and validate Hermes credentials."""

from __future__ import annotations

import re
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from dataclasses import dataclass, field
from typing import cast
from uuid import UUID, uuid4

from google.protobuf.message import DecodeError

from .proto.hermes_auth_pb2 import BotToken, TokenRequest

AUTHORIZATION_KEY = "authorization"
BEARER_PREFIX = "Bearer: "


@dataclass(frozen=True, slots=True)
class HermesCredential:
    """A robot-issued credential scoped to one Hermes user."""

    # Left out of the repr, so no log line or traceback can print the login.
    hashed_token: bytes = field(repr=False)
    user: bytes = field(repr=False)
    # The requested UUID inside the issued user ID, sent on ``user_data``.
    app_id: str = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        if not self.hashed_token or not self.user:
            raise ValueError("Hermes credential is incomplete")
        app_id = hermes_app_id(self.issued_user_id)
        if app_id is None:
            raise ValueError("Hermes credential has an invalid user identity")
        object.__setattr__(self, "app_id", app_id)

    @classmethod
    def from_message(cls, token: BotToken) -> HermesCredential:
        """Create a validated credential from a protocol response."""
        return cls(hashed_token=bytes(token.hashed_token), user=bytes(token.user))

    @classmethod
    def from_bytes(cls, payload: bytes) -> HermesCredential:
        """Create a validated credential from a serialized protocol response."""
        return cls.from_message(BotToken.FromString(payload))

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


def token_request(user_id: str) -> bytes:
    """Serialize the pairing request that asks the robot for a credential."""
    return cast(bytes, TokenRequest(user_id=user_id).SerializeToString())


_ISSUED_SUFFIX = re.compile(r"-[0-9a-fA-F]{8}")


def hermes_app_id(issued_user_id: str) -> str | None:
    """Return the app UUID inside a robot-issued user ID, or None.

    Robots return the requested UUIDv4, or (firmware seen in November 2026)
    that UUID followed by "-" and eight hexadecimal characters, for example
    "40dd38c5-0492-49de-b333-41f16f67471e-1a2b3c4d".
    """
    app_id = issued_user_id[:36]
    suffix = issued_user_id[36:]
    if suffix and not _ISSUED_SUFFIX.fullmatch(suffix):
        return None
    return app_id if is_valid_hermes_user_id(app_id) else None


def is_valid_hermes_user_id(value: str) -> bool:
    """Validate a UUID-v4 Hermes user identifier."""
    try:
        parsed = UUID(value)
    except ValueError:
        return False
    return parsed.version == 4 and str(parsed) == value.lower()
