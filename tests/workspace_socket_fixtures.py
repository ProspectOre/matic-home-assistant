"""Synthetic collaborators shared by workspace socket tests."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

from homeassistant.config_entries import ConfigEntryState

from custom_components.matic_robot.stores import LiveState
from custom_components.matic_robot.workspace_socket import WorkspaceSocket
from tests import runtime_fakes


class _Hass:
    def __init__(self, entries: list[object]) -> None:
        self.config_entries = SimpleNamespace(async_entries=lambda _domain: entries)
        self.data: dict[str, object] = {}
        self.bus = SimpleNamespace(
            async_listen=MagicMock(return_value=MagicMock()),
            async_listen_once=MagicMock(return_value=MagicMock()),
        )


_session = runtime_fakes.session
_Publisher = runtime_fakes.Publisher
_PlanPublisher = runtime_fakes.PlanPublisher
_ScenePublisher = runtime_fakes.ScenePublisher
_HistoryPublisher = runtime_fakes.HistoryPublisher


def _set_cleaning(session: SimpleNamespace, cleaning: bool) -> None:
    session.state.set(LiveState(SimpleNamespace(cleaning=cleaning), False))


def _session_listeners(session: SimpleNamespace) -> list[Any]:
    stores = (session.error, session.state, session.floor, session.telemetry)
    return [listener for store in stores for listener in store._listeners]


def _notify_unchanged(session: SimpleNamespace) -> None:
    """Call the session listeners as a store would, without a new value."""
    for listener in _session_listeners(session):
        listener()


def _entry(entry_id: str, *, loaded: bool = True) -> SimpleNamespace:
    return SimpleNamespace(
        entry_id=entry_id,
        state=ConfigEntryState.LOADED if loaded else ConfigEntryState.SETUP_RETRY,
        runtime_data=runtime_fakes.runtime(),
    )


class _LifecycleEntry(SimpleNamespace):
    def __init__(self, entry_id: str) -> None:
        super().__init__(
            entry_id=entry_id,
            state=ConfigEntryState.LOADED,
            runtime_data=runtime_fakes.runtime(),
        )
        self.state_callbacks = []
        self.unload_callbacks = []

    def async_on_state_change(self, callback: Any) -> Any:
        self.state_callbacks.append(callback)
        return lambda: self.state_callbacks.remove(callback)

    def async_on_unload(self, callback: Any) -> None:
        self.unload_callbacks.append(callback)

    def set_state(self, state: ConfigEntryState) -> None:
        self.state = state
        for callback in tuple(self.state_callbacks):
            callback()

    def run_unload_callbacks(self) -> None:
        for callback in tuple(self.unload_callbacks):
            callback()
        self.unload_callbacks.clear()


def _connection(*, admin: bool = True) -> Any:
    class Connection:
        def __init__(self) -> None:
            self.subscriptions = {}
            self.send_event = MagicMock()
            self.send_result = MagicMock()
            self.send_error = MagicMock()

    connection = Connection()
    connection.user = SimpleNamespace(is_admin=admin)
    return connection


def _snapshot(
    manager: WorkspaceSocket, entry_id: str, connection: Any
) -> dict[str, Any]:
    request_id = getattr(connection, "next_request_id", 0) + 1
    connection.next_request_id = request_id
    return manager.snapshot(entry_id, (connection, request_id))


def _emit(manager: WorkspaceSocket, entry_id: str, *, kind: str | None = None) -> None:
    manager._async_event(SimpleNamespace(data={"entry_id": entry_id, "kind": kind}))
