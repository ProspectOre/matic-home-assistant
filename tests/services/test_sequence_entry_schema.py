"""Both preview and dispatch require exactly one target for every step."""

import probatio
import pytest

from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    PREVIEW_ROOM_SEQUENCE_SCHEMA,
)


@pytest.mark.parametrize(
    "schema",
    [PREVIEW_ROOM_SEQUENCE_SCHEMA, CLEAN_ROOM_SEQUENCE_SCHEMA],
    ids=["preview", "dispatch"],
)
def test_one_time_clean_schema_preserves_mixed_steps_and_rejects_ambiguous_targets(
    schema,
):
    area_ref = "r" * 43
    steps = [
        {"room": "Room", "smart_stop": True, "smart_stop_threshold": 63},
        {"area": "Area", "smart_stop": False},
        {"area_ref": area_ref, "name": "Outline"},
    ]
    target = {"entity_id": ["vacuum.test"]}
    validated = schema({**target, "entries": steps})["entries"]
    assert validated[:2] == steps[:2]
    assert validated[2] == {
        **steps[2],
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "standard",
        "smart_stop": False,
    }
    for entry in [
        None,
        {},
        {"room": "Room", "area": "Area"},
        {"area": "Area", "area_ref": area_ref},
        {"room": "Room", "area_ref": area_ref},
        {"area": "Area", "smart_stop_threshold": 63},
    ]:
        with pytest.raises(probatio.Invalid):
            schema({**target, "entries": [entry]})
