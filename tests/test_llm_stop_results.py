"""Assist reports the actual stop outcome."""

import pytest

from custom_components.matic_robot.llm_control import MaticStopCleaningTool
from tests.test_llm import _control_hass, _run


@pytest.mark.parametrize("outcome", ["after_room", "not_sent"])
async def test_stop_reports_deferred_or_unsent(outcome: str) -> None:
    hass, _registry, patches = _control_hass(state="cleaning")
    hass.services.async_call.return_value = {"stop_result": outcome}
    result = await _run(hass, patches, MaticStopCleaningTool(), {})
    assert result.data == {"stop_result": outcome}
