"""Map verification can arrive after the last pose of a native clean."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import MagicMock

from custom_components.matic_robot import _subscribe_trail
from custom_components.matic_robot.stores import Store
from tests.test_slam_scene import _browser_session_key, _runtime


def test_verified_floor_records_cached_pose_without_another_pose_event():
    runtime = _runtime()
    floor = runtime.session.floor.value
    runtime.session.history = Store(None)
    runtime.session.state.value.session_active = True
    runtime.cleaning_plans.ledger.active_run_id = MagicMock(return_value=None)
    runtime.run_trails = MagicMock()
    store = runtime.slam_map
    entry = SimpleNamespace(runtime_data=runtime, async_on_unload=MagicMock())
    store.floor_plan_is_current.side_effect = lambda candidate: (
        store.live_session_verified
        and store.mission_identity.matches_floor_plan(candidate)
    )
    store.live_session_verified = False
    _subscribe_trail(entry, "synthetic-serial")
    changed = store.async_add_listener.call_args.args[0]
    observed = runtime.run_trails.observe
    observed.assert_not_called()

    # A retained mission identity is not sufficient to switch a live trail.
    runtime.session.state.set(SimpleNamespace(session_active=True))
    assert observed.call_args.kwargs["map_key"] is None
    assert observed.call_args.kwargs["point"] is None
    observed.reset_mock()
    store.live_session_verified = True
    changed()
    assert observed.call_args.kwargs["map_key"] == _browser_session_key(runtime)
    assert observed.call_args.kwargs["point"] == (0.1, 0.2)
    assert (
        observed.call_args.kwargs["observed_at"]
        == runtime.session.pose_on(floor).observed_at
    )
    changed()
    observed.assert_called_once()

    runtime.session.floor.set(replace(floor, mission_id=2))
    observed.assert_called_once()
    runtime.session.floor.set(floor)
    assert observed.call_count == 2
    changed()
    assert observed.call_count == 2
