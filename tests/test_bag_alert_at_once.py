"""A robot that stopped for its bag says so at once, and only then."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.matic_robot.client.models import RobotOperationalState
from tests.session_fakes import idle_client, push_state, start_session

PAUSED = {"cleaning": True, "paused": True, "state_codes": (109, 200, 119, 212)}
PARKED = {"state_codes": (109, 212)}
CLEANING = {"cleaning": True, "state_codes": (101, 119)}
RETURNING = {"returning": True, "state_codes": (109, 104)}


async def _session(hass):
    client = idle_client()
    off_dock = replace(
        client.async_get_state.return_value, charging=False, charging_idle=False
    )
    client.async_get_state.return_value = off_dock
    session = await start_session(hass, client)

    async def push(*errors: int, **changes) -> RobotOperationalState:
        state = replace(
            off_dock,
            error_codes=errors,
            bag_full=206 in errors if errors else None,
            bag_missing=205 in errors if errors else None,
            **changes,
        )
        await push_state(session, state)
        return session.state.value.operational

    return session, push


@pytest.mark.parametrize("still", [PAUSED, PARKED])
async def test_a_robot_that_stopped_for_its_bag_says_so_at_once(hass, still) -> None:
    session, push = await _session(hass)

    shown = await push(206, **still)
    assert (shown.error_codes, shown.bag_full, shown.bag_missing) == (
        (206,),
        True,
        False,
    )
    # The next sample is the first of its count, and doesn't take it back.
    session._async_sample_health(None)
    assert session.state.value.operational.error_codes == (206,)


async def test_the_alert_goes_as_soon_as_the_robot_drops_it(hass) -> None:
    session, push = await _session(hass)
    await push(206, **PAUSED)
    session._async_sample_health(None)

    shown = await push(**CLEANING)

    assert shown.error_codes == ()
    assert shown.bag_full is False


@pytest.mark.parametrize("moving", [CLEANING, RETURNING, {"state_codes": (106,)}])
async def test_a_pulse_from_a_robot_that_did_not_stop_waits_for_a_second_look(
    hass, moving
) -> None:
    _, push = await _session(hass)

    shown = await push(206, **moving)

    assert shown.error_codes == ()
    assert shown.bag_full is None


async def test_another_error_beside_the_bag_still_waits(hass) -> None:
    _, push = await _session(hass)

    assert (await push(206, 327, **PAUSED)).error_codes == (206,)
    # The missing bag takes the place of the full one while it is changed.
    changed = await push(205, 327, **PAUSED)
    assert (changed.error_codes, changed.bag_full) == ((205,), False)
