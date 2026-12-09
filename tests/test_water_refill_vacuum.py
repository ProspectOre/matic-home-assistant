"""How the vacuum entity shows a trip to the sink for water."""

from __future__ import annotations

import pytest
from homeassistant.components.vacuum.const import VacuumActivity

from custom_components.matic_robot import vacuum
from tests.session_fakes import set_operational
from tests.test_entities import _entry


@pytest.mark.parametrize(
    ("changes", "activity", "water_refill"),
    [
        (
            {"cleaning": True, "heading_to_sink": True},
            VacuumActivity.PAUSED,
            "heading_to_sink",
        ),
        (
            {"cleaning": True, "waiting_for_refill": True},
            VacuumActivity.PAUSED,
            "waiting_for_refill",
        ),
        # Sent to the sink without a clean, it waits there with nothing to resume.
        ({"cleaning": False, "waiting_for_refill": True}, VacuumActivity.IDLE, None),
    ],
)
def test_a_refill_trip_holds_the_clean(
    changes: dict[str, bool], activity: VacuumActivity, water_refill: str | None
) -> None:
    entry = _entry()
    set_operational(entry.runtime_data.session, **changes)
    entity = vacuum.MaticVacuum(entry)

    assert entity.activity is activity
    assert entity.extra_state_attributes["water_refill"] == water_refill
