"""``clean_room_sequence`` with ``all_rooms``, as the household view calls it."""

from __future__ import annotations

import pytest
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.room_identity import room_cadence_identity

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished

CLEAN_EVERYTHING = {"all_rooms": True, "use_room_schedule": True}


async def _limit(plan: PlanRun, name: str, *, reached: bool) -> None:
    """Let the named room be cleaned once a day, and count that clean if reached."""
    runtime = plan.entry.runtime_data
    floor = runtime.session.floor.value
    room = next(room for room in floor.rooms if room.name == name)
    identity = room_cadence_identity(floor, room.id)
    serial = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    await plans.cadence.async_set_daily_limit(
        serial, room.id, room_identity=identity, limit=1, require_current=lambda: True
    )
    if reached:
        now = dt_util.utcnow()
        daily_room_limit.record_completion(
            plans.repository.robot(serial), room.id, identity, now.isoformat(), now=now
        )


def _visited(robot: SimulatedRobot) -> list[str]:
    assert robot.session is not None and robot.floor is not None
    return [robot.floor.room(room_id).name for room_id in robot.session.rooms]


async def test_every_room_is_cleaned_when_one_has_a_daily_limit(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    await _limit(plan, "Kitchen", reached=False)
    # The vacuum's own Start keeps no count, so it refuses a limited room.
    with pytest.raises(ServiceValidationError) as refused:
        await hass.services.async_call(
            "vacuum", "start", {ATTR_ENTITY_ID: VACUUM}, blocking=True
        )
    assert refused.value.translation_key == "daily_room_limit_requires_managed"

    await plan.start_service("clean_room_sequence", **CLEAN_EVERYTHING)
    assert _visited(robot) == ["Kitchen", "Study"]
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )


async def test_a_room_at_its_daily_limit_is_left_out(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _limit(plan, "Kitchen", reached=True)
    await plan.start_service("clean_room_sequence", **CLEAN_EVERYTHING)
    assert _visited(robot) == ["Study"]
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    finished = await plan.outcome()
    expect_finished(finished, "completed", "all_rooms_verified", 1, "docked", rooms=1)


async def test_a_household_user_is_told_when_every_room_reached_its_limit(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    for name in ("Kitchen", "Study"):
        await _limit(plan, name, reached=True)
    # The first user owns the installation, and an owner is an administrator.
    await hass.auth.async_create_user("Owner")
    user = await hass.auth.async_create_user("Household", group_ids=["system-users"])
    assert not user.is_admin
    with pytest.raises(ServiceValidationError) as refused:
        await hass.services.async_call(
            DOMAIN,
            "clean_room_sequence",
            {ATTR_ENTITY_ID: VACUUM, **CLEAN_EVERYTHING},
            blocking=True,
            context=Context(user_id=user.id),
        )
    assert refused.value.translation_key == "daily_room_limit_reached"
    assert robot.session is None
