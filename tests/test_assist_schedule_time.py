"""The schedule tool compares instants in the repeated hour."""

from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

from homeassistant.helpers import llm
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.llm_status import MaticGetSchedulesTool
from tests.test_llm import _context, _entry, _hass, _schedule, _with_telemetry


async def test_past_first_fold_is_not_upcoming_in_second_fold() -> None:
    entry = _entry()
    _with_telemetry(
        entry,
        schedules=(
            _schedule(
                weekdays=("sunday",), minute_of_day=90, timezone="America/New_York"
            ),
        ),
    )
    now = datetime(2026, 11, 1, 1, 15, tzinfo=ZoneInfo("America/New_York"), fold=1)
    tool = MaticGetSchedulesTool()
    with patch.object(dt_util, "now", return_value=now):
        result = (
            await tool.async_call(
                _hass(entry), llm.ToolInput(tool.name, {"days": 1}), _context()
            )
        ).data
    assert result["upcoming"] == []
