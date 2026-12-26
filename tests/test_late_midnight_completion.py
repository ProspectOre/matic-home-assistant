"""Late grouped history keeps room-day uncertainty and observed finish times."""

from copy import deepcopy
from datetime import datetime, timedelta

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.native_history import (
    import_daily_native_uncertainty,
    reconcile_pending_native_history,
)
from tests.test_grouped_native_reconciliation import (
    _floor_plan,
    _marker,
    _record,
    _robot,
    _session_key,
)


@pytest.mark.parametrize("observation", ["unknown", "current", "stale"])
def test_late_grouped_finish_across_midnight(freezer, observation: str) -> None:
    zone = dt_util.get_default_time_zone()
    freezer.move_to(datetime(2026, 10, 30, 0, 2, tzinfo=zone))
    floor, key = _floor_plan(), _session_key()
    marker = _marker(floor, session_key=key)
    robot = _robot(marker)
    finish = (dt_util.utcnow() - timedelta(minutes=3)).isoformat()
    observed = observation == "current"
    if observation == "stale":
        robot["last_run"]["run_id"] = "another-run"
    if observation != "unknown":
        robot["last_run"]["cleaned_rooms"] = {"room-kitchen": finish}
    record = _record(key)
    assert reconcile_pending_native_history(robot, floor, [record])
    assert "pending_native_reconciliation" not in robot
    assert robot["rooms"]["room-kitchen"]["last_completed"] == (
        finish if observed else record.session.ended_at
    )
    assert robot["rooms"]["room-study"]["last_completed"] == record.session.ended_at

    def check_daily():
        daily = robot["daily_room_completions"]
        for room_id in ("room-kitchen", "room-study"):
            if observed and room_id == "room-kitchen":
                assert daily[room_id].get("receipts")
                assert daily[room_id]["receipts"][0]["at"] == finish
                assert not daily[room_id].get("unknown_time_holds")
            else:
                assert daily[room_id].get("unknown_time_holds")
                assert not daily[room_id].get("receipts")

    if observation == "stale":
        assert robot["last_run"]["run_id"] == "another-run"
        assert robot["last_run"]["cleaned_rooms"] == {"room-kitchen": finish}
    check_daily()
    import_daily_native_uncertainty(robot, floor, [record])
    check_daily()
    before = deepcopy(robot["daily_room_completions"])
    import_daily_native_uncertainty(robot, floor, [record])
    check_daily()
    assert robot["daily_room_completions"] == before
