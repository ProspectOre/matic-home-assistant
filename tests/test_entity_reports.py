"""What the entities report about the robot to Matic Map and its device page."""

from custom_components.matic_robot import binary_sensor, sensor, vacuum
from custom_components.matic_robot.photo_tours import PhotoTours
from tests.session_fakes import set_operational
from tests.test_entities import _entry


def test_battery_names_its_entry_for_matic_map() -> None:
    entry = _entry()

    assert sensor.MaticBatterySensor(entry).extra_state_attributes == {
        "matic_entry_id": entry.entry_id,
        "matic_metric": "battery",
    }


def test_a_code_the_robot_carries_on_its_dock_is_no_problem() -> None:
    """Matic Map calls that robot Docked, so its device page must not disagree."""
    entry = _entry()
    session = entry.runtime_data.session
    set_operational(session, error_codes=(323,), standing_error_codes=frozenset({323}))
    problem = next(
        description
        for description in binary_sensor.DESCRIPTIONS
        if description.key == "problem"
    )
    alert = sensor.MaticRobotAlertSensor(entry)

    assert binary_sensor.MaticBinarySensor(entry, problem).is_on is False
    assert alert.native_value == "none"
    assert alert.extra_state_attributes["codes"] == [323]


def test_a_photo_check_says_where_the_robot_is_going() -> None:
    entry = _entry()
    entry.runtime_data.photo_tours = PhotoTours()
    robot = vacuum.MaticVacuum(entry)
    session = entry.runtime_data.session
    set_operational(session, cleaning=True)
    session.visit.async_state_changed()
    set_operational(session, cleaning=False, returning=True, state_codes=(104, 105))
    assert robot.extra_state_attributes["returning_from"] == "clean"

    entry.runtime_data.photo_tours.active.set(True)

    assert robot.extra_state_attributes["going_to"] == "photo"
    assert robot.extra_state_attributes["returning_from"] is None
    # The end of the check writes the state itself; the robot may report nothing.
    assert entry.runtime_data.photo_tours.active in robot._stores()
