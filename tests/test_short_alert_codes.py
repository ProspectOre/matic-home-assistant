"""Alert codes a robot reports for two seconds while it cleans on."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.matic_robot.client import RobotActivity, RobotOperationalState
from custom_components.matic_robot.session import HEALTH_SAMPLE_SECONDS
from tests.session_fakes import idle_client, push_state, start_session

# What a robot on firmware v189.8 reported around codes 304 and 305.
CLEANING = RobotOperationalState(
    80, (101, 119, 131, 212), (), False, False, False, False, True, False
)


@pytest.mark.parametrize("code", [304, 305])
@pytest.mark.parametrize("starts_at", [1, 28, 29, 30, 59])
async def test_a_two_second_code_during_a_clean_is_no_alert(
    hass, code: int, starts_at: int
) -> None:
    client = idle_client()
    client.async_get_state.return_value = CLEANING
    session = await start_session(hass, client)
    alerts: list[str] = []
    session.state.subscribe(
        lambda: alerts.append(session.state.value.operational.alert)
    )

    for second in range(1, 3 * HEALTH_SAMPLE_SECONDS):
        if second == starts_at:
            await push_state(session, replace(CLEANING, error_codes=(code,)))
        elif second == starts_at + 2:
            await push_state(session, CLEANING)
        if second % HEALTH_SAMPLE_SECONDS == 0:
            session._async_sample_health(None)
        shown = session.state.value.operational
        assert shown.error_codes == ()
        assert shown.activity is RobotActivity.CLEANING

    assert set(alerts) <= {"none"}


async def test_an_unnamed_code_that_stays_is_an_alert(hass) -> None:
    client = idle_client()
    session = await start_session(hass, client)
    await push_state(session, replace(CLEANING, error_codes=(304,)))

    session._async_sample_health(None)
    assert session.state.value.operational.alert == "none"
    session._async_sample_health(None)

    shown = session.state.value.operational
    assert shown.alert == "unknown"
    assert shown.error_codes == (304,)
    assert "304" in session.health.unknown_alert_codes
