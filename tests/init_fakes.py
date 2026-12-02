"""Synthetic Home Assistant setup fixtures and entry data."""

from collections.abc import Iterator
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from custom_components.matic_robot.client.models import RobotOperationalState
from custom_components.matic_robot.const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_SERIAL_NUMBER,
)
from tests.session_fakes import fake_session


@pytest.fixture(autouse=True, name="robot_session")
def robot_session() -> Iterator[SimpleNamespace]:
    """Put a fake session over the fake client and return it.

    Its ``async_start`` is a mock, and stopping it shuts the client down.
    """
    session = fake_session(
        operational=RobotOperationalState(
            50, (), (), False, False, False, False, False, False
        )
    )
    session.async_start = AsyncMock()

    def build(_hass, _entry, client) -> SimpleNamespace:
        session.client = client
        session.async_stop = client.async_shutdown
        return session

    with patch("custom_components.matic_robot.RobotSession", build):
        yield session


def _wifi_survey() -> SimpleNamespace:
    return SimpleNamespace(
        async_load=AsyncMock(),
        async_collect=MagicMock(return_value=MagicMock()),
        async_shutdown=AsyncMock(),
        async_remove=AsyncMock(),
    )


def _entry() -> SimpleNamespace:
    def close_background_coroutine(hass, target, name):
        target.close()

    return SimpleNamespace(
        data={
            "host": "192.0.2.1",
            "port": 16320,
            CONF_HOSTNAME: "robot.invalid",
            CONF_SERIAL_NUMBER: "synthetic-serial",
            CONF_CERTIFICATE_FINGERPRINT: "00" * 32,
            CONF_HERMES_CREDENTIAL: "test-credential",
        },
        options={},
        runtime_data=None,
        entry_id="entry",
        async_create_background_task=MagicMock(side_effect=close_background_coroutine),
        async_on_unload=MagicMock(),
        add_update_listener=MagicMock(),
    )
