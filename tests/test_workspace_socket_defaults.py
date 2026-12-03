"""Workspace socket invalidation for plan cleaning defaults."""

from types import SimpleNamespace

from tests import test_workspace_socket as socket_tests


def test_malformed_and_closed_events_are_ignored() -> None:
    hass = socket_tests._Hass([socket_tests._entry("entry-a")])
    manager = socket_tests.WorkspaceSocket(hass)
    for data in ({}, {"entry_id": 7}):
        manager._async_event(SimpleNamespace(data=data))
    assert manager._sequence == {}
    assert manager._history == {}
    manager._closed = True
    socket_tests._emit(manager, "entry-a")
    assert manager._sequence == {}
    assert manager._history == {}


def test_robot_cleaning_default_changes_invalidate_the_plans_resource() -> None:
    entry = socket_tests._LifecycleEntry("entry-a")
    manager = socket_tests.WorkspaceSocket(socket_tests._Hass([entry]))
    connection = socket_tests._connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 22)

    entry.runtime_data.cleaning_mode = SimpleNamespace(value="vacuum")
    manager.cleaning_defaults_changed("entry-a")

    event = connection.send_event.call_args.args[1]["invalidation"]
    assert event["resources"] == ["plans"]
    assert event["revisions"]["plans"] == 1

    manager.cleaning_defaults_changed("entry-a")

    assert connection.send_event.call_count == 1
