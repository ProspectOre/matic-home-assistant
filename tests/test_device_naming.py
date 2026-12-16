"""Device naming across Home Assistant DeviceInfo representations."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.entity import MaticEntity
from tests.test_entities import _entry


@pytest.mark.parametrize("name", ["Test Robot", ""])
def test_device_naming_without_mapping_access(name: str) -> None:
    """Newer HA device info objects support attributes without item assignment."""
    entry = _entry()
    session = entry.runtime_data.session
    session.info = replace(session.info, name=name, hostname="matic-ab12.local.")
    with patch("custom_components.matic_robot.entity.DeviceInfo", SimpleNamespace):
        device = MaticEntity(entry).device_info

    assert device.identifiers == {(DOMAIN, session.info.serial_number)}
    if name:
        assert device.name == name
        assert not hasattr(device, "translation_key")
        assert not hasattr(device, "translation_placeholders")
    else:
        assert not hasattr(device, "name")
        assert device.translation_key == "robot"
        assert device.translation_placeholders == {"suffix": "ab12"}
