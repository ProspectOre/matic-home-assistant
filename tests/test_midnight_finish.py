"""A delayed settlement must preserve the native leg's end in history."""

from dataclasses import replace

from custom_components.matic_robot.native_completion import (
    UnknownFinish,
    leg_room_results,
)
from tests.test_smart_stop_mission import KITCHEN, STUDY, _record


def test_cross_midnight_unobserved_finish_retains_native_end() -> None:
    session = replace(
        _record(b"midnight", {"Kitchen": "completed", "Study": "completed"}).session,
        started_at="2026-10-29T23:30:00+00:00",
        ended_at="2026-10-30T00:01:00+00:00",
    )
    evidence, _ = leg_room_results(
        session,
        [KITCHEN, STUDY],
        {KITCHEN.room_id, STUDY.room_id},
        {KITCHEN.room_id: "2026-10-29T23:45:00+00:00"},
    )
    finish, duration = evidence[STUDY.room_id]
    assert finish == UnknownFinish(session.ended_at)
    assert duration == 300
    assert evidence[KITCHEN.room_id] == ("2026-10-29T23:45:00+00:00", 300)


async def test_delayed_settlement_dates_history_but_holds_daily_allowance(
    hass, freezer
):
    from datetime import UTC, datetime
    from unittest.mock import AsyncMock, MagicMock

    from homeassistant.core import ServiceCall

    from custom_components.matic_robot.const import DOMAIN
    from custom_components.matic_robot.leg_settlement import LegSettlement
    from tests.test_verified_completion import (
        GROUND,
        KITCHEN,
        SERIAL,
        _begin,
        _manager,
        _setup,
    )

    freezer.move_to(datetime(2026, 10, 31, 12, tzinfo=UTC))
    manager = _manager(hass)
    await _setup(manager)
    await _begin(manager, "home", "run-midnight", (KITCHEN,), GROUND)
    await manager.ledger.async_mark_started(
        SERIAL, "home", KITCHEN, run_id="run-midnight"
    )
    from homeassistant.util import dt as dt_util

    zone = dt_util.get_default_time_zone()
    session = replace(
        _record(b"midnight", {"Kitchen": "completed"}).session,
        started_at=datetime(2026, 10, 29, 23, 30, tzinfo=zone).isoformat(),
        ended_at=datetime(2026, 10, 30, 0, 1, tzinfo=zone).isoformat(),
    )
    evidence, ended = leg_room_results(session, [KITCHEN], {KITCHEN.room_id})
    robot = MagicMock()
    robot.coverage_verifier = None
    settlement = LegSettlement(
        hass=hass,
        call=ServiceCall(hass, DOMAIN, "run_selected_plan", {"plan_id": "home"}),
        manager=manager,
        entity_id="vacuum.test",
        serial_number=SERIAL,
        run_id="run-midnight",
        provenance="user",
        leg=(KITCHEN,),
        robot=robot,
        advance=AsyncMock(),
        record_room_completed=None,
        evidence_is_current=lambda: True,
        credited=evidence,
        robot_ended=ended,
        completion_sessions=["a" * 64],
        ending_early=lambda: False,
        entered_room_ids={KITCHEN.room_id},
        record_unverified=AsyncMock(return_value=False),
    )
    assert await settlement.async_settle()
    stored = manager.repository.robot(SERIAL)
    assert stored["rooms"][KITCHEN.room_id]["last_completed"] == session.ended_at
    assert (
        manager.ledger.room(SERIAL, "home", KITCHEN)["last_completed"]
        == session.ended_at
    )
    daily = stored["daily_room_completions"][KITCHEN.room_id]
    assert daily["unknown_time_holds"][0]["session_hash"] == "a" * 64
    assert not daily.get("receipts")
    cadence = stored["shared_room_cadence"][KITCHEN.room_id]
    assert (
        cadence["accounting"]["events"][-1]["at"]
        == datetime.fromisoformat(session.ended_at).timestamp()
    )
