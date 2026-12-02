"""Workspace socket tests grouped by snapshot, event, replay, and lifecycle behavior."""

from __future__ import annotations

from types import SimpleNamespace

from homeassistant.config_entries import ConfigEntryState

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.frontend import DATA_SLAM_SCENE_VIEW
from custom_components.matic_robot.slam_scene import MaticSlamSceneView
from custom_components.matic_robot.workspace_socket import (
    QUEUE_LIMIT,
    WorkspaceSocket,
    websocket_snapshot,
    websocket_subscribe,
)
from tests import runtime_fakes
from tests.workspace_socket_fixtures import (
    _connection,
    _emit,
    _entry,
    _Hass,
    _HistoryPublisher,
    _LifecycleEntry,
    _notify_unchanged,
    _ScenePublisher,
    _session,
    _session_listeners,
    _set_cleaning,
    _snapshot,
)


def test_snapshot_and_subscribe_replay_intervening_events_per_entry() -> None:
    hass = _Hass([_entry("entry-a"), _entry("entry-b")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    snapshot = _snapshot(manager, "entry-a", connection)
    assert snapshot["sequence"] == 0

    _emit(manager, "entry-a")
    _emit(manager, "entry-b")
    replay = manager.subscribe(connection, "entry-a", 7)

    assert len(replay) == 1
    assert replay[0] == {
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
    }
    assert set(manager._history) == {"entry-a", "entry-b"}
    assert manager._subscriptions == {"entry-a": {connection: 7}}


def test_live_invalidation_and_unsubscribe() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 5)

    _emit(manager, "entry-a")

    connection.send_event.assert_called_once_with(
        5,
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
    connection.subscriptions[5]()
    connection.send_event.reset_mock()
    _emit(manager, "entry-a")
    connection.send_event.assert_not_called()


def test_status_and_activity_events_do_not_advance_spatial_generation() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    connection = _connection()
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 5)

    _emit(manager, "entry-a", kind="state")
    status = connection.send_event.call_args.args[1]["invalidation"]
    assert status["resources"] == ["status"]
    assert status["coherence_generation"] == 1

    _emit(manager, "entry-a", kind="completed")
    activity = connection.send_event.call_args.args[1]["invalidation"]
    assert activity["resources"] == ["activity"]
    assert activity["coherence_generation"] == 1
    assert activity["sequence"] == 2


def test_plan_and_area_changes_publish_only_observed_resource_revisions() -> None:
    entry = _LifecycleEntry("entry-a")
    plans = entry.runtime_data.cleaning_plans
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 21)

    plans.plan_data["plan-a"]["name"] = "Evening"
    plans.publish()

    first_event = connection.send_event.call_args.args[1]["invalidation"]
    assert first_event["resources"] == ["plan_state", "plans"]
    assert first_event["coherence_generation"] == 1
    assert first_event["revisions"] == {
        "workspace": 1,
        "status": 0,
        "robot_state": 0,
        "plans": 1,
        "areas": 0,
        "plan_state": 1,
        "scene": 1,
        "history": 0,
    }

    plans.area_data["area-a"] = {"name": "Kitchen"}
    plans.publish()

    second_event = connection.send_event.call_args.args[1]["invalidation"]
    assert second_event["resources"] == ["areas", "plan_state"]
    assert second_event["sequence"] == 2
    assert second_event["coherence_generation"] == 1
    assert second_event["revisions"]["plans"] == 1
    assert second_event["revisions"]["areas"] == 1
    assert second_event["revisions"]["plan_state"] == 2

    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    assert not plans.listeners


def test_scene_and_history_publish_from_their_authoritative_stores() -> None:
    entry = _LifecycleEntry("entry-a")
    entry.runtime_data.session = _session(
        floor_plan=SimpleNamespace(mission_id=47, mapped_floors=())
    )
    scene = _ScenePublisher()
    history = _HistoryPublisher()
    entry.runtime_data.slam_map = scene
    entry.runtime_data.slam_history = history
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    _snapshot(manager, "entry-a", connection)
    manager.subscribe(connection, "entry-a", 22)

    scene.revision = 2
    scene.publish()
    scene_event = connection.send_event.call_args.args[1]["invalidation"]
    assert scene_event["resources"] == ["scene"]
    assert scene_event["coherence_generation"] == 1
    assert scene_event["revisions"]["scene"] == 2

    scene.publish()
    assert connection.send_event.call_count == 1

    history.snapshots = (runtime_fakes.history_snapshot("snapshot-a", 5),)
    history.publish()
    history_event = connection.send_event.call_args.args[1]["invalidation"]
    assert history_event["resources"] == ["history"]
    assert history_event["revisions"]["history"] == 1
    assert history_event["sequence"] == 2
    assert history_event["coherence_generation"] == 1
    history.publish()
    assert connection.send_event.call_count == 2

    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    assert not scene.listeners
    assert not history.listeners
    assert not _session_listeners(entry.runtime_data.session)
    assert not entry.runtime_data.session.poses._listeners


def test_scene_boundary_tracks_session_loss_and_restore_at_fixed_revision() -> None:
    entry = _LifecycleEntry("entry-a")
    entry.runtime_data.session = _session(
        floor_plan=SimpleNamespace(mission_id=47, mapped_floors=())
    )
    scene = _ScenePublisher()
    entry.runtime_data.slam_map = scene
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 26)

    scene.live_session_verified = False
    scene.publish()
    lost = connection.send_event.call_args.args[1]["invalidation"]
    assert lost["resources"] == ["scene"]
    assert lost["sequence"] == 1
    assert lost["coherence_generation"] == 2
    assert lost["revisions"]["scene"] == 1

    scene.publish()
    assert connection.send_event.call_count == 1

    scene.live_session_verified = True
    scene.publish()
    restored = connection.send_event.call_args.args[1]["invalidation"]
    assert connection.send_event.call_count == 2
    assert restored["sequence"] == 2
    assert restored["coherence_generation"] == 3
    assert restored["revisions"]["scene"] == 1


def test_scene_content_burst_does_not_advance_coherence_generation() -> None:
    entry = _LifecycleEntry("entry-a")
    entry.runtime_data.session = _session(
        floor_plan=SimpleNamespace(mission_id=47, mapped_floors=())
    )
    scene = _ScenePublisher()
    entry.runtime_data.slam_map = scene
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 27)

    for revision in range(2, 202):
        scene.revision = revision
        scene.publish()

    assert connection.send_event.call_count == 200
    invalidation = connection.send_event.call_args.args[1]["invalidation"]
    assert invalidation["sequence"] == 200
    assert invalidation["coherence_generation"] == 1
    assert invalidation["revisions"]["scene"] == 201


def test_scene_boundary_tracks_identity_and_floor_geometry_changes() -> None:
    entry = _LifecycleEntry("entry-a")
    entry.runtime_data.session = _session(
        floor_plan=SimpleNamespace(
            mission_id=47,
            partition_protocol_id="partition-a",
            rooms=(SimpleNamespace(name="Kitchen", boundary=((0, 0),)),),
        )
    )
    scene = _ScenePublisher()
    entry.runtime_data.slam_map = scene
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 28)

    scene.mission_identity = SimpleNamespace(mission_token="mission-a", mission_id=47)
    scene.publish()
    identity_change = connection.send_event.call_args.args[1]["invalidation"]
    assert identity_change["coherence_generation"] == 2

    entry.runtime_data.session.floor.set(
        SimpleNamespace(
            mission_id=47,
            partition_protocol_id="partition-b",
            rooms=(SimpleNamespace(name="Kitchen", boundary=((0, 0), (1, 0))),),
        )
    )
    scene.publish()
    geometry_change = connection.send_event.call_args.args[1]["invalidation"]
    assert connection.send_event.call_count == 2
    assert geometry_change["coherence_generation"] == 3

    entry.runtime_data.session.info.serial_number = "another-private-serial"
    scene.publish()
    robot_change = connection.send_event.call_args.args[1]["invalidation"]
    assert connection.send_event.call_count == 3
    assert robot_change["coherence_generation"] == 4


def test_scene_invalidation_tracks_floor_geometry_at_fixed_mission_and_revision() -> (
    None
):
    """A floor-plan-only update invalidates the scene resource for clients."""
    entry = _LifecycleEntry("entry-a")
    entry.runtime_data.session = _session(
        floor_plan=SimpleNamespace(
            mission_id=47,
            partition_protocol_id="partition-a",
            rooms=(SimpleNamespace(name="Kitchen", boundary=((0, 0),)),),
        )
    )
    scene = _ScenePublisher()
    entry.runtime_data.slam_map = scene
    manager = WorkspaceSocket(_Hass([entry]))
    manager.hass.data[DATA_SLAM_SCENE_VIEW] = MaticSlamSceneView()
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 25)

    entry.runtime_data.session.floor.set(
        SimpleNamespace(
            mission_id=47,
            partition_protocol_id="partition-b",
            rooms=(SimpleNamespace(name="Kitchen", boundary=((0, 0), (1, 0))),),
        )
    )

    invalidation = connection.send_event.call_args.args[1]["invalidation"]
    assert invalidation["resources"] == ["scene"]
    assert invalidation["coherence_generation"] == 2
    assert invalidation["revisions"]["scene"] == 2


def test_session_publishes_status_and_operational_changes_only() -> None:
    entry = _LifecycleEntry("entry-a")
    session = entry.runtime_data.session
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 23)

    session.error.set(RuntimeError("offline"))
    status_event = connection.send_event.call_args.args[1]["invalidation"]
    assert status_event["resources"] == ["status"]
    assert status_event["coherence_generation"] == 1
    assert status_event["revisions"]["status"] == 1
    assert status_event["revisions"]["robot_state"] == 0

    _set_cleaning(session, True)
    state_event = connection.send_event.call_args.args[1]["invalidation"]
    assert state_event["resources"] == ["robot_state"]
    assert state_event["coherence_generation"] == 1
    assert state_event["revisions"]["robot_state"] == 1
    assert state_event["sequence"] == 2

    _notify_unchanged(session)
    assert connection.send_event.call_count == 2

    callback = session.state._listeners[0]
    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    callback()
    assert connection.send_event.call_count == 3
    assert connection.send_event.call_args.args[1] == {
        "type": "resync",
        "reason": "entry_removed",
    }


def test_session_push_reconnect_replays_gap_and_recovers_after_overflow() -> None:
    """A reconnect gets missed robot changes or a fresh snapshot after overflow."""
    entry = _LifecycleEntry("entry-a")
    session = entry.runtime_data.session
    manager = WorkspaceSocket(_Hass([entry]))
    manager.track_entry(entry)

    def publish_cleaning(cleaning: bool) -> None:
        _set_cleaning(session, cleaning)

    first = _connection()
    websocket_snapshot(
        SimpleNamespace(data={DOMAIN: {"workspace_socket": manager}}),
        first,
        {"id": 1, "entry_id": "entry-a", "version": 1},
    )
    websocket_subscribe(
        SimpleNamespace(data={DOMAIN: {"workspace_socket": manager}}),
        first,
        {"id": 2, "entry_id": "entry-a", "version": 1, "poses": False},
    )

    publish_cleaning(True)
    live_event = first.send_event.call_args.args[1]["invalidation"]
    assert live_event["resources"] == ["robot_state"]
    assert live_event["sequence"] == 1

    # The old socket is gone. Changes during the gap are recorded for replay.
    first.subscriptions[2]()
    publish_cleaning(False)

    reconnected = _connection()
    hass = SimpleNamespace(data={DOMAIN: {"workspace_socket": manager}})
    snapshot = manager.snapshot("entry-a", (reconnected, 3))
    assert snapshot["sequence"] == 2
    publish_cleaning(True)
    websocket_subscribe(
        hass,
        reconnected,
        {"id": 4, "entry_id": "entry-a", "version": 1, "poses": False},
    )
    replayed = reconnected.send_event.call_args.args[1]
    assert replayed["type"] == "invalidate"
    assert replayed["invalidation"]["sequence"] == 3
    assert replayed["invalidation"]["resources"] == ["robot_state"]

    # A longer disconnect than the bounded history yields a typed resync.
    reconnected.subscriptions[4]()
    overflow_connection = _connection()
    fresh_before_gap = manager.snapshot("entry-a", (overflow_connection, 5))
    assert fresh_before_gap["sequence"] == 3
    for index in range(QUEUE_LIMIT + 1):
        publish_cleaning(bool(index % 2))
    websocket_subscribe(
        hass,
        overflow_connection,
        {"id": 6, "entry_id": "entry-a", "version": 1, "poses": False},
    )
    assert overflow_connection.send_event.call_args.args == (
        6,
        {"type": "resync", "reason": "overflow"},
    )

    overflow_connection.send_event.reset_mock()
    fresh_snapshot = manager.snapshot("entry-a", (overflow_connection, 7))
    assert fresh_snapshot["sequence"] == 3 + QUEUE_LIMIT + 1
    assert fresh_snapshot["revisions"]["robot_state"] == 3 + QUEUE_LIMIT + 1
    websocket_subscribe(
        hass,
        overflow_connection,
        {"id": 8, "entry_id": "entry-a", "version": 1, "poses": False},
    )
    assert overflow_connection.send_event.call_count == 0

    publish_cleaning(not session.state.value.operational.cleaning)
    continuation = overflow_connection.send_event.call_args.args[1]["invalidation"]
    assert continuation["sequence"] == fresh_snapshot["sequence"] + 1
    assert continuation["resources"] == ["robot_state"]


def test_session_invalidates_areas_when_zones_change() -> None:
    entry = _LifecycleEntry("entry-a")
    session = _session(zones=("kitchen-no-go",))
    entry.runtime_data.session = session
    manager = WorkspaceSocket(_Hass([entry]))
    connection = _connection()
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 23)

    _notify_unchanged(session)
    assert connection.send_event.call_count == 0

    session.telemetry.set(SimpleNamespace(zones=("kitchen-no-go", "stairs")))
    event = connection.send_event.call_args.args[1]["invalidation"]
    assert event["resources"] == ["areas"]
    assert event["revisions"]["areas"] == 1

    _notify_unchanged(session)
    assert connection.send_event.call_count == 1
