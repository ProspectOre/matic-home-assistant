"""Bounded, payload-free command and raw-state evidence for local diagnosis."""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Callable
from copy import deepcopy
from datetime import UTC, datetime
from time import monotonic
from typing import Any, Literal
from uuid import uuid4

from grpclib.exceptions import StreamTerminatedError

from .exceptions import (
    AuthenticationRequiredError,
    EndpointUnsupportedError,
    ProtocolError,
    RequestTimeoutError,
    TransportError,
)
from .models import RobotOperationalState
from .supervisor import OnWatchStatus, WatchStatus

_LOGGER = logging.getLogger(__name__)
MAX_OBSERVATIONS = 512
_MAX_TRANSPORT_OBSERVATIONS = 64
ObservationCallback = Callable[[dict[str, Any]], None]


class ActivityJournal:
    """Order observations within one client lifetime, without retaining payloads.

    Timestamps are local receipt times, not robot event times. Separate poll and
    push cursors avoid mistaking a slower poll for a reversal in the push stream.
    Transport acknowledgement is not proof that a command was executed.
    """

    def __init__(self, callback: ObservationCallback | None = None) -> None:
        self._callback = callback
        self._session = uuid4().hex
        self._sequence = 0
        self._run_id: str | None = None
        self._events: deque[dict[str, Any]] = deque(maxlen=MAX_OBSERVATIONS)
        self._transport: deque[dict[str, Any]] = deque(
            maxlen=_MAX_TRANSPORT_OBSERVATIONS
        )
        self._states: dict[str, tuple[tuple[int, ...], tuple[int, ...]]] = {}
        self.record("started")

    @property
    def snapshot(self) -> list[dict[str, Any]]:
        """Return detached records, oldest first; older evidence is evicted."""
        return deepcopy(list(self._events))

    @property
    def transport_snapshot(self) -> list[dict[str, Any]]:
        """Return passive link and map-watch evidence, newest observations last."""
        return deepcopy(list(self._transport))

    def record_transport(self, kind: str, **fields: Any) -> None:
        """Keep bounded diagnostic evidence out of the HA event bus."""
        self._transport.append(
            {
                "kind": kind,
                "observed_at": datetime.now(UTC).isoformat(),
                **fields,
            }
        )

    def set_run_id(self, run_id: str | None) -> None:
        """Associate subsequent integration observations with one managed run."""
        self._run_id = run_id if isinstance(run_id, str) and run_id else None

    def current_run_id(self) -> str | None:
        """Return the run scope for race-safe cleanup of a watcher."""
        return self._run_id

    def record(self, kind: str, **fields: Any) -> int:
        """Record only fields constructed by the client's observation sites."""
        self._sequence += 1
        event = {
            "observation_session": self._session,
            "sequence": self._sequence,
            "observed_at": datetime.now(UTC).isoformat(),
            "kind": kind,
            **fields,
        }
        if self._run_id is not None:
            event["run_id"] = self._run_id
        self._events.append(event)
        if self._callback is not None:
            try:
                self._callback(deepcopy(event))
            except Exception:
                # Observer failures must not alter robot commands or disclose
                # an exception message that might contain private material.
                _LOGGER.warning("Matic activity observer failed")
        return self._sequence

    def observe_state(
        self, state: RobotOperationalState, source: Literal["poll", "push"]
    ) -> None:
        """Record raw code changes before HA error confirmation or filtering."""
        signature = (state.state_codes, state.error_codes)
        if self._states.get(source) == signature:
            return
        self._states[source] = signature
        self.record(
            "state",
            source=source,
            state_codes=list(state.state_codes),
            error_codes=list(state.error_codes),
            activity=state.activity,
        )


def _map_watch_end_reason(error: Exception | None) -> str:
    """Name only an allow-listed termination class, never the remote message."""
    if error is None:
        return "eof"
    if isinstance(error, TransportError):
        return (
            "grpc_terminated"
            if isinstance(error.__cause__, StreamTerminatedError)
            else "transport_error"
        )
    if isinstance(error, RequestTimeoutError):
        return "timeout"
    if isinstance(error, AuthenticationRequiredError):
        return "authentication_required"
    if isinstance(error, EndpointUnsupportedError):
        return "unsupported"
    if isinstance(error, ProtocolError):
        return "protocol_error"
    return "unexpected_error"


def map_watch_observer(
    journal: ActivityJournal,
    collection: str,
    link_live: Callable[[], bool],
    delegate: OnWatchStatus | None,
) -> OnWatchStatus | None:
    """Record one event per interruption of a persistent map-layer watch."""
    layer = {"map_compressed_rgb": "photo", "map_integrated": "structure"}.get(
        collection
    )
    if layer is None:
        return delegate
    started = 0.0
    received = False

    def observe(status: WatchStatus, error: Exception | None) -> None:
        nonlocal started, received
        if status == "connecting":
            started = monotonic()
            received = False
        elif status == "connected":
            received = True
        else:
            journal.record_transport(
                "map_collection_interrupted",
                layer=layer,
                reason=_map_watch_end_reason(error),
                delivered_value=received,
                link_open=link_live(),
                elapsed_ms=round((monotonic() - started) * 1000),
            )
        if delegate is not None:
            delegate(status, error)

    return observe
