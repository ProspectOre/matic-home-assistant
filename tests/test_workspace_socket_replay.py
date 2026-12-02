"""Workspace socket tests grouped by snapshot, event, replay, and lifecycle behavior."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.websocket_api.commands import handle_unsubscribe_events
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.workspace_socket import (
    QUEUE_LIMIT,
    SNAPSHOT_CURSOR_LIMIT,
    WorkspaceError,
    WorkspaceSocket,
    websocket_snapshot,
    websocket_subscribe,
)
from tests.workspace_socket_fixtures import (
    _connection,
    _emit,
    _entry,
    _Hass,
    _snapshot,
)


def test_bounded_replay_returns_typed_overflow_resync() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    for _ in range(QUEUE_LIMIT + 1):
        _emit(manager, "entry-a")

    assert manager.subscribe(connection, "entry-a", 6) == [
        {"type": "resync", "reason": "overflow"}
    ]
    assert len(manager._history["entry-a"]) == QUEUE_LIMIT


def test_entry_removal_resyncs_and_keeps_epoch_sequence_monotonic() -> None:
    entry = _entry("entry-a")
    hass = _Hass([entry])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    manager.subscribe(connection, "entry-a", 8)
    _emit(manager, "entry-a")
    assert manager._sequence["entry-a"] == 1
    assert manager._coherence_generation["entry-a"] == 1

    hass.config_entries.async_entries = lambda _domain: []
    _emit(manager, "entry-a")
    assert connection.send_event.call_args.args == (
        8,
        {"type": "resync", "reason": "entry_removed"},
    )
    assert "entry-a" not in manager._history
    assert manager._sequence["entry-a"] == 1
    assert manager._coherence_generation["entry-a"] == 2

    hass.config_entries.async_entries = lambda _domain: [entry]
    _emit(manager, "entry-a")
    assert manager._sequence["entry-a"] == 2
    assert manager._coherence_generation["entry-a"] == 2


def test_unloaded_entry_and_subscribe_request_authorization() -> None:
    hass = _Hass([_entry("entry-a", loaded=False)])
    manager = WorkspaceSocket(hass)
    hass.data[DOMAIN] = {"workspace_socket": manager}
    connection = _connection()
    with pytest.raises(WorkspaceError):
        manager.snapshot("entry-a")
    with pytest.raises(WorkspaceError):
        manager.subscribe(connection, "entry-a", 9)

    hass.config_entries.async_entries = lambda _domain: [_entry("entry-a")]
    with pytest.raises(Unauthorized):
        websocket_subscribe(
            hass,
            _connection(admin=False),
            {"id": 9, "entry_id": "entry-a", "version": 1, "poses": False},
        )

    connection = _connection()
    connection.user = None
    with pytest.raises(Unauthorized):
        websocket_subscribe(
            hass,
            connection,
            {"id": 10, "entry_id": "entry-a", "version": 1, "poses": False},
        )


@pytest.mark.asyncio
async def test_admin_demotion_removes_workspace_subscription_before_delivery(
    hass,
) -> None:
    """A live connection stops receiving workspace events after admin demotion."""
    user = await hass.auth.async_create_system_user(
        "synthetic-workspace-user", group_ids=[GROUP_ID_ADMIN]
    )
    assert user.is_admin

    hass.data.setdefault("websocket_api", {})
    send_message = MagicMock()
    connection = ActiveConnection(
        MagicMock(), hass, send_message, user, refresh_token=None, remote=None
    )
    manager = WorkspaceSocket(_Hass([_entry("entry-a")]))
    manager.subscribe(connection, "entry-a", 11)

    await hass.auth.async_update_user(user, group_ids=[GROUP_ID_USER])

    assert connection.user is user
    assert not connection.user.is_admin
    manager._invalidate("entry-a", ["robot_state"])

    send_message.assert_not_called()
    assert not manager._subscriptions
    assert 11 not in connection.subscriptions


def test_websocket_subscribe_returns_handshake_and_replays_snapshot_gap() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    hass.data[DOMAIN] = {"workspace_socket": manager}
    connection = _connection()

    _snapshot(manager, "entry-a", connection)
    _emit(manager, "entry-a")
    websocket_subscribe(
        hass,
        connection,
        {"id": 12, "entry_id": "entry-a", "version": 1, "poses": False},
    )

    connection.send_result.assert_called_once_with(
        12,
        {
            "version": 1,
            "epoch": manager._epoch,
            "sequence": 1,
            "queue_limit": QUEUE_LIMIT,
        },
    )
    connection.send_event.assert_called_once_with(
        12,
        {
            "type": "invalidate",
            "invalidation": {
                "epoch": manager._epoch,
                "sequence": 1,
                "coherence_generation": 1,
                "revisions": {
                    "workspace": 1,
                    "status": 0,
                    "robot_state": 0,
                    "activity": 1,
                    "plans": 0,
                    "areas": 0,
                    "plan_state": 0,
                    "scene": 1,
                    "history": 0,
                },
                "resources": ["activity"],
            },
        },
    )


def test_workspace_callbacks_use_home_assistant_numeric_unsubscribe_ids() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    hass.data[DOMAIN] = {"workspace_socket": manager}
    connection = _connection()

    websocket_snapshot(
        hass,
        connection,
        {"id": 21, "entry_id": "entry-a", "version": 1},
    )
    assert set(connection.subscriptions) == {21}
    connection.send_result.reset_mock()
    handle_unsubscribe_events(hass, connection, {"id": 22, "subscription": 21})
    connection.send_result.assert_called_once_with(22)
    assert not manager._snapshots

    websocket_snapshot(
        hass,
        connection,
        {"id": 23, "entry_id": "entry-a", "version": 1},
    )
    websocket_subscribe(
        hass,
        connection,
        {"id": 24, "entry_id": "entry-a", "version": 1, "poses": False},
    )
    assert set(connection.subscriptions) == {24}

    websocket_subscribe(
        hass,
        connection,
        {"id": 26, "entry_id": "entry-a", "version": 1, "poses": False},
    )
    assert set(connection.subscriptions) == {26}
    assert manager._subscriptions == {"entry-a": {connection: 26}}
    handle_unsubscribe_events(hass, connection, {"id": 27, "subscription": 24})
    connection.send_error.assert_called_once()
    assert set(connection.subscriptions) == {26}
    assert manager._subscriptions == {"entry-a": {connection: 26}}
    connection.send_error.reset_mock()

    connection.send_result.reset_mock()

    handle_unsubscribe_events(hass, connection, {"id": 28, "subscription": 26})

    connection.send_result.assert_called_once_with(28)
    connection.send_error.assert_not_called()
    assert not manager._subscriptions
    assert not manager._snapshots
    assert not connection.subscriptions


def test_stale_workspace_callbacks_cannot_remove_replacement_registration() -> None:
    manager = WorkspaceSocket(_Hass([_entry("entry-a")]))
    connection = _connection()

    manager.snapshot("entry-a", (connection, 31))
    stale_cursor_cleanup = connection.subscriptions[31]
    manager.snapshot("entry-a", (connection, 32))
    stale_cursor_cleanup()
    assert set(connection.subscriptions) == {32}
    assert manager._snapshots[connection]["entry-a"].request_id == 32

    manager.subscribe(connection, "entry-a", 41)
    stale_subscription_cleanup = connection.subscriptions[41]
    manager.subscribe(connection, "entry-a", 42)
    stale_subscription_cleanup()

    assert manager._subscriptions == {"entry-a": {connection: 42}}
    assert set(connection.subscriptions) == {42}


def test_entry_removal_drops_connection_snapshot_cursors() -> None:
    entry = _entry("entry-a")
    hass = _Hass([entry])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    idle_connection = _connection()
    _snapshot(manager, "entry-a", connection)
    _snapshot(manager, "entry-a", idle_connection)
    manager.subscribe(connection, "entry-a", 13)
    # An already-active stream buffers updates during reads, so only idle
    # snapshots need retained replay cursors.
    _snapshot(manager, "entry-a", connection)
    assert connection not in manager._snapshots
    assert idle_connection in manager._snapshots

    hass.config_entries.async_entries = lambda _domain: []
    _emit(manager, "entry-a")

    assert connection not in manager._snapshots
    assert connection.subscriptions == {}
    assert manager._subscriptions == {}
    assert idle_connection not in manager._snapshots


def test_connection_close_clears_abandoned_snapshot_cursor() -> None:
    manager = WorkspaceSocket(
        _Hass([_entry("entry-a"), _entry("entry-b"), _entry("entry-c")])
    )
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    _snapshot(manager, "entry-b", connection)
    manager.subscribe(connection, "entry-c", 50)

    # HA iterates its live values view during connection close; callbacks must
    # not mutate the registrations map while that loop is running.
    for unsubscribe in connection.subscriptions.values():
        unsubscribe()
    connection.subscriptions.clear()

    assert connection not in manager._snapshots
    assert not manager._subscriptions
    assert connection.subscriptions == {}


def test_pending_snapshot_cursors_are_bounded_per_connection() -> None:
    entries = [_entry(f"entry-{index}") for index in range(SNAPSHOT_CURSOR_LIMIT + 1)]
    manager = WorkspaceSocket(_Hass(entries))
    connection = _connection()

    for entry in entries[:SNAPSHOT_CURSOR_LIMIT]:
        _snapshot(manager, entry.entry_id, connection)
    _snapshot(manager, entries[0].entry_id, connection)
    with pytest.raises(WorkspaceError, match="Too many pending workspace snapshots"):
        _snapshot(manager, entries[-1].entry_id, connection)

    assert len(manager._snapshots[connection]) == SNAPSHOT_CURSOR_LIMIT
    assert len(connection.subscriptions) == SNAPSHOT_CURSOR_LIMIT
