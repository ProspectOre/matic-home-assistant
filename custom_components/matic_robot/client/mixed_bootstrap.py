"""Observe the first-room mission before sending mixed coverage goals."""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from .coverage_receipts import native_session_hash
from .exceptions import MaticError, MixedCoverageBootstrapEnded
from .wire import uuid_string

if TYPE_CHECKING:
    from .hermes_reads import HermesReads
    from .models import RobotOperationalState

_HISTORY_PROBE_SECONDS = 3.0


@dataclass(slots=True)
class MixedCoverageBootstrap:
    """Recognize the exact first-room mission, including a retained terminal key."""

    client: HermesReads
    session_id: str
    baseline_identity: bytes
    require_current: Callable[[], None]
    session_hash: str = field(init=False)
    _owned_identity: bytes | None = field(default=None, init=False)
    _polled: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        self.session_hash = hashlib.sha256(self.session_id.encode("ascii")).hexdigest()

    async def async_observe(
        self, identity: bytes | None, state: RobotOperationalState
    ) -> None:
        """Raise when this initial mission has ended or ownership changed."""
        seen_state = self._polled
        self._polled = True
        if identity and identity != self.baseline_identity:
            if uuid_string(identity) != self.session_id:
                raise MaticError("Native mission changed before coverage update")
            self._owned_identity = identity
        elif identity and state.cleaning:
            # A retained completed identity cannot establish ownership.
            raise MaticError("Native mission changed before coverage update")
        if identity == b"" and self._owned_identity is not None:
            self.require_current()
            raise MixedCoverageBootstrapEnded(self._owned_identity, self.session_hash)
        if identity is None or identity not in (b"", self._owned_identity):
            return
        if not state.returning and not (
            seen_state and state.native_session_activity() is False
        ):
            return
        # A retained identity can also be a refill or recharge stop.
        # Require this session's terminal history before calling it ended.
        try:
            async with asyncio.timeout(_HISTORY_PROBE_SECONDS):
                records = await self.client.async_get_cleaning_session_records(
                    strict=True, session_hash=self.session_hash
                )
        except MaticError, TimeoutError:
            return
        if (
            len(records) == 1
            and native_session_hash(records[0].key) == self.session_hash
            and records[0].session.ended_at
        ):
            current = await self.client.async_get_cleaning_session_identity()
            self.require_current()
            if current in (identity, b""):
                raise MixedCoverageBootstrapEnded(identity, self.session_hash)
            if current is not None:
                raise MaticError("Native mission changed before coverage update")
