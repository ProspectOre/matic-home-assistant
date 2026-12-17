"""Wi-Fi surveys persist even while scans keep arriving."""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import patch

from pytest_homeassistant_custom_component.common import async_fire_time_changed_exact

from custom_components.matic_robot.wifi_survey import (
    SAVE_DELAY_SECONDS,
    WifiSurveyStore,
    survey_frame,
)

KEY = "matic_robot.wifi_survey.entry"
FRAME = survey_frame(b"partition")


async def test_continuous_samples_save_on_the_first_deadline(
    hass, hass_storage
) -> None:
    survey = WifiSurveyStore(hass, "entry")
    elapsed = 0
    start = hass.loop.time()
    with patch.object(hass.loop, "time", lambda: start + elapsed):
        survey.set_enabled(True)
        # Every scan is closer together than the save delay.
        for elapsed in range(0, SAVE_DELAY_SECONDS, 5):
            assert survey.add_sample(7, FRAME, 0.1, 0.2, -55, elapsed)
            assert KEY not in hass_storage

        elapsed = SAVE_DELAY_SECONDS + 1
        async_fire_time_changed_exact(hass, datetime.now(UTC))
        await hass.async_block_till_done()
        assert hass_storage[KEY]["data"]["floors"]["7"][0][3] == 6

        elapsed += 4
        assert survey.add_sample(7, FRAME, 0.1, 0.2, -55, elapsed)
        assert hass_storage[KEY]["data"]["floors"]["7"][0][3] == 6
        elapsed += SAVE_DELAY_SECONDS + 1
        async_fire_time_changed_exact(hass, datetime.now(UTC))
        await hass.async_block_till_done()
        assert hass_storage[KEY]["data"]["floors"]["7"][0][3] == 7
        await survey.async_shutdown()


async def test_clear_is_flushed_on_shutdown_without_a_later_save(
    hass, hass_storage
) -> None:
    survey = WifiSurveyStore(hass, "entry")
    survey.set_enabled(True)
    assert survey.add_sample(7, FRAME, 0.1, 0.2, -55, 0)
    survey.clear()
    await survey.async_shutdown()
    assert hass_storage[KEY]["data"] == {"enabled": True, "floors": {}, "frames": {}}

    survey.set_enabled(False)
    async_fire_time_changed_exact(hass, datetime.max.replace(tzinfo=UTC))
    await hass.async_block_till_done()
    assert hass_storage[KEY]["data"] == {"enabled": True, "floors": {}, "frames": {}}
