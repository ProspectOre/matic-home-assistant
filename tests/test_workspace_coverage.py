"""Coverage revisions over the workspace socket."""

from homeassistant.config_entries import ConfigEntryState

from custom_components.matic_robot.workspace_socket import WorkspaceSocket
from tests.test_workspace_socket import _connection, _Hass, _LifecycleEntry, _snapshot


def test_coverage_invalidation_is_revision_only_and_retires_on_unload() -> None:
    entry = _LifecycleEntry("entry-a")
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 22)
    coverage = entry.runtime_data.live_coverage

    coverage.set("new-synthetic-data")
    event = connection.send_event.call_args.args[1]["invalidation"]
    assert event["resources"] == ["coverage"]
    assert event["revisions"]["coverage"] == 1
    assert event["coherence_generation"] == 1
    assert "new-synthetic-data" not in repr(event)
    coverage.set("new-synthetic-data")
    assert connection.send_event.call_count == 1

    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    assert not coverage._listeners
