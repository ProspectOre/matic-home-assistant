"""Single-room managed verification preserves the room's actual finish day."""

from dataclasses import replace
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.coverage_receipts import native_session_hash
from custom_components.matic_robot.managed_leg import _OneRoomRecord
from custom_components.matic_robot.managed_run import PreparedRoomDispatch
from custom_components.matic_robot.native_completion import UnknownFinish
from tests.session_fakes import FakeRobot
from tests.test_grouped_native_reconciliation import _session_key
from tests.test_smart_stop_mission import KITCHEN, _record


@pytest.mark.parametrize("observed", [False, True])
async def test_single_room_verification_across_midnight(freezer, observed):
    freezer.move_to(
        datetime(2026, 10, 30, 0, 2, tzinfo=dt_util.get_default_time_zone())
    )
    now = dt_util.utcnow()
    finish = (now - timedelta(minutes=3)).isoformat()
    record = _record(_session_key(), {"Kitchen": "completed"})
    record = replace(
        record,
        session=replace(
            record.session,
            started_at=(now - timedelta(minutes=4)).isoformat(),
            ended_at=(now - timedelta(minutes=1)).isoformat(),
        ),
    )
    repository = SimpleNamespace(
        run_record=lambda _serial, _run_id: SimpleNamespace(
            cleaned_rooms={KITCHEN.room_id: finish} if observed else {}
        )
    )
    run = SimpleNamespace(
        dispatch=PreparedRoomDispatch(
            rooms=(KITCHEN,),
            history_baseline=frozenset(),
            dispatched_at=now - timedelta(minutes=5),
        ),
        leg=[KITCHEN],
        robot=FakeRobot().port(),
        cancel_event=None,
        completion_sessions=[],
        credited={},
        robot_ended={},
        manager=SimpleNamespace(repository=repository),
        serial_number="serial",
        run_id="run-midnight",
    )

    async def history(*, session_hash=None):
        return (record,)

    assert await _OneRoomRecord().async_verify(run, history, mission_ended=True)
    expected = finish if observed else UnknownFinish(record.session.ended_at)
    assert run.credited == {KITCHEN.room_id: (expected, 300)}
    assert run.completion_sessions == [native_session_hash(record.key)]
    assert run.completion_sessions[0] is not None
