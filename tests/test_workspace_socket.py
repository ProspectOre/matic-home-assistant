"""Workspace socket tests grouped by snapshot, event, replay, and lifecycle behavior."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.client.exceptions import (
    AuthenticationRequiredError,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.frontend import DATA_SLAM_SCENE_VIEW
from custom_components.matic_robot.workspace_socket import (
    WorkspaceSocket,
    websocket_snapshot,
)
from tests import runtime_fakes
from tests.workspace_socket_fixtures import (
    _connection,
    _entry,
    _Hass,
)


def test_snapshot_is_versioned_minimized_and_admin_only() -> None:
    hass = _Hass([_entry("entry-a")])
    manager = WorkspaceSocket(hass)
    hass.data[DOMAIN] = {"workspace_socket": manager}
    connection = _connection()

    websocket_snapshot(
        hass,
        connection,
        {"id": 1, "entry_id": "entry-a", "version": 1},
    )

    snapshot = connection.send_result.call_args.args[1]
    projection = snapshot["payload"]["entry"]
    assert projection["entry_id"] == "entry-a"
    assert projection["map_floor_coherent"] is False
    assert snapshot == {
        "schema": 1,
        "capabilities": {
            "snapshot": 1,
            "subscription": 1,
            "rest_catalog": 1,
            "catalog_projection": 1,
        },
        "epoch": manager._epoch,
        "sequence": 0,
        "coherence_generation": 1,
        "entry_id": "entry-a",
        "identity": {
            "entry_id": "entry-a",
            "floor_mission_id": None,
            "floor_verified": False,
        },
        "status": {"state": "ready", "reason": None, "retryable": False},
        "revisions": {
            "workspace": 0,
            "status": 0,
            "robot_state": 0,
            "activity": 0,
            "plans": 0,
            "areas": 0,
            "plan_state": 0,
            "scene": 1,
            "history": 0,
        },
        "payload": {"available": True, "entry": projection},
    }
    assert "private-serial" not in repr(snapshot)
    assert "123.0" not in repr(snapshot)
    assert snapshot["coherence_generation"] > 0
    assert snapshot["coherence_generation"] != snapshot["sequence"]

    with pytest.raises(Unauthorized):
        websocket_snapshot(
            hass,
            _connection(admin=False),
            {"id": 2, "entry_id": "entry-a", "version": 1},
        )


def test_snapshot_exposes_only_verified_floor_and_existing_resource_revisions() -> None:
    entry = _entry("entry-a")
    entry.runtime_data.session.floor.value = SimpleNamespace(
        mission_id=47, mapped_floors=()
    )
    entry.runtime_data.slam_map.revision = 12
    entry.runtime_data.slam_history.snapshots = (
        runtime_fakes.history_snapshot("snapshot-a", 3),
        runtime_fakes.history_snapshot("snapshot-b", 8),
    )
    manager = WorkspaceSocket(_Hass([entry]))

    snapshot = manager.snapshot("entry-a")

    assert snapshot["identity"] == {
        "entry_id": "entry-a",
        "floor_mission_id": 47,
        "floor_verified": True,
    }
    assert snapshot["revisions"] == {
        "workspace": 0,
        "scene": 12,
        "history": 8,
        "status": 0,
        "robot_state": 0,
        "activity": 0,
        "plans": 0,
        "areas": 0,
        "plan_state": 0,
    }
    assert "pose" not in repr(snapshot)
    assert "private-serial" not in repr(snapshot)


def test_snapshot_scene_fence_uses_current_revision_while_payload_is_cached() -> None:
    entry = _entry("entry-a")
    entry.runtime_data.session.floor.value = SimpleNamespace(mission_id=47)
    entry.runtime_data.slam_map.revision = 8
    hass = _Hass([entry])
    scene_view = SimpleNamespace(current_revision=MagicMock(return_value=8))
    hass.data[DATA_SLAM_SCENE_VIEW] = scene_view
    projection = {
        "map_floor_coherent": True,
        "map_session_verified": True,
        "map_revision": 4,
    }
    manager = WorkspaceSocket(hass)

    with patch(
        "custom_components.matic_robot.workspace_socket.catalog_entry_projection",
        return_value=projection,
    ):
        first = manager.snapshot("entry-a")
        scene_view.current_revision.return_value = 9
        second = manager.snapshot("entry-a")

    assert first["payload"]["entry"]["map_revision"] == 4
    assert first["revisions"]["scene"] == 8
    assert second["payload"]["entry"]["map_revision"] == 4
    assert second["revisions"]["scene"] == 9


def test_snapshot_marks_unreachable_robot_stale_without_reusing_floor_identity() -> (
    None
):
    entry = _entry("entry-a")
    entry.runtime_data.session.error.value = RuntimeError("private detail")
    entry.runtime_data.session.floor.value = SimpleNamespace(mission_id=47)
    is_current = MagicMock(return_value=True)
    entry.runtime_data.slam_map.revision = 12
    entry.runtime_data.slam_map.floor_plan_is_current = is_current
    manager = WorkspaceSocket(_Hass([entry]))

    snapshot = manager.snapshot("entry-a")

    assert snapshot["payload"] == {"available": False, "entry": None}
    assert snapshot["status"] == {
        "state": "stale",
        "reason": "snapshot_required",
        "retryable": True,
    }
    assert snapshot["identity"]["floor_mission_id"] is None
    assert snapshot["identity"]["floor_verified"] is False
    assert snapshot["revisions"] == {
        "workspace": 0,
        "status": 0,
        "robot_state": 0,
        "activity": 0,
        "plans": 0,
        "areas": 0,
        "plan_state": 0,
        "history": 0,
    }
    is_current.assert_not_called()
    assert "private detail" not in repr(snapshot)


def test_snapshot_authorization_status_is_typed() -> None:
    entry = _entry("entry-a")
    entry.runtime_data.session.error.value = AuthenticationRequiredError(
        "auth required"
    )
    manager = WorkspaceSocket(_Hass([entry]))

    refused = manager.snapshot("entry-a")

    assert refused["payload"] == {"available": False, "entry": None}
    assert refused["status"] == {
        "state": "stale",
        "reason": "authorization",
        "retryable": False,
    }
    assert "auth required" not in repr(refused)
    assert refused["identity"]["floor_mission_id"] is None
