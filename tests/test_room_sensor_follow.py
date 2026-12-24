"""Which sensors a re-created room keeps."""

from __future__ import annotations

from unittest.mock import MagicMock

from custom_components.matic_robot.room_sensor_follow import async_merge_room_sensors


def test_a_sensor_the_user_enabled_under_the_new_id_stays() -> None:
    old = [MagicMock(room_suffix="last_cleaned"), MagicMock(room_suffix="wifi_signal")]
    enabled = MagicMock(room_suffix="last_cleaned")
    never_added = MagicMock(room_suffix="wifi_signal", hass=None)
    merged = async_merge_room_sensors("new", old, [enabled, never_added])
    assert merged == [enabled, old[1]]
    old[0].follow_room.assert_not_called()
    old[1].follow_room.assert_called_once_with("new")
