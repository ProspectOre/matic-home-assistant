"""Shared Home Assistant fixtures."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from shutil import copytree
from typing import Any

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import (
    MockModule,
    get_test_config_dir,
    mock_integration,
)


def pytest_sessionstart() -> None:
    """Stop before collection when Matic Map is not built: tests read it."""
    from custom_components.matic_robot.frontend import PANEL_BUILT

    if not PANEL_BUILT:
        pytest.exit(
            "Matic Map is not built, and the tests read it. Run `npm ci` and "
            "`npm run build:map-studio-v4`, or scripts/check.py, which runs both.",
            returncode=1,
        )


@pytest.fixture
def midday(freezer: FrozenDateTimeFactory) -> None:
    """Hold the clock at noon in the test time zone.

    A clean that began a minute ago then began today. Just after midnight the
    day of its rooms would be unknown, which other tests cover.
    """
    freezer.move_to("2026-12-15T20:00:00+00:00")


@pytest.fixture
def mock_recorder_before_hass(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Choose the test database before the Core fixture initializes."""
    if "recorder_mock" in request.fixturenames:
        # Python 3.14 evaluates TYPE_CHECKING-only names when the recorder
        # fixture autospecs its migration and session helpers.
        from homeassistant.components.recorder import Recorder, migration
        from homeassistant.helpers import recorder as recorder_helper
        from sqlalchemy.orm import Session

        monkeypatch.setattr(migration, "Recorder", Recorder, raising=False)
        monkeypatch.setattr(recorder_helper, "Session", Session, raising=False)
        request.getfixturevalue("recorder_db_url")


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Give each test its own copy of the test configuration directory.

    Files the integration writes beside its stores, such as the map's page
    log, then never leak between tests. The copy sits below ``tmp_path`` so
    a test can still use that directory for its own files. A suite that
    needs a fixed directory overrides this fixture, as the upgrade drill does.
    """
    config = tmp_path / "hass_config"
    copytree(get_test_config_dir(), config, symlinks=True)
    return str(config)


@pytest.fixture(autouse=True)
def _enable_custom_integrations(request: pytest.FixtureRequest) -> None:
    """Enable custom integrations, but only for tests that use Home Assistant.

    ``enable_custom_integrations`` transitively requires the ``hass`` fixture,
    which builds a full HomeAssistant instance. Depending on it unconditionally
    would force that setup onto every test, including the pure protocol-client
    tests that never touch Home Assistant. Instead we activate it only when the
    test already pulls in ``hass`` (directly or through another fixture).
    """
    if "hass" in request.fixturenames:
        request.getfixturevalue("enable_custom_integrations")
        hass = request.getfixturevalue("hass")
        mock_integration(hass, MockModule("bluetooth_adapters"))
        mock_integration(hass, MockModule("zeroconf"))


@pytest.fixture
async def recovery_state(hass: HomeAssistant) -> tuple[Any, ...]:
    """A run that a restart interrupted: manager, entry, checkpoint and room."""
    from tests.plans.fakes import interrupted_run

    return await interrupted_run(hass)


@pytest.fixture
def local_bluetooth_adapter(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pass the config flow's adapter pre-check; a test may fail it again."""
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.async_has_local_bluetooth_adapter",
        lambda _hass: True,
    )


@pytest.fixture
async def detach_triggers(hass: HomeAssistant) -> AsyncIterator[None]:
    """Turn the blueprint automation off so no time trigger outlives the test."""
    yield
    await hass.services.async_call(
        "automation",
        "turn_off",
        {"entity_id": "automation.blueprint_under_test"},
        blocking=True,
    )
