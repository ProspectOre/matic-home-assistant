"""Focused regression coverage for redesigned native options."""

from homeassistant.data_entry_flow import FlowResultType

from tests import test_config_flow as flow_tests


async def test_history_reset_actions_are_grouped_under_reset(hass) -> None:
    entry, _manager = await flow_tests._options_entry(hass)

    result = await flow_tests._start_options_step(hass, entry, "reset")

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "reset"
    assert result["menu_options"] == ("reset_history", "confirm_reset_all_history")


async def test_photo_cooldown_minutes_preserve_legacy_second_precision(hass) -> None:
    entry, _manager = await flow_tests._options_entry(
        hass, options={"photo_cooldown_seconds": 901}
    )
    flow = flow_tests._direct_options_flow(hass, entry)

    form = await flow.async_step_photo_settings()
    cooldown_minutes = flow_tests._form_defaults(form)["photo_cooldown_minutes"]
    assert cooldown_minutes == 901 / 60

    saved = await flow.async_step_photo_settings(
        {
            "photo_allow_unattended": False,
            "photo_no_photo_rooms": [],
            "photo_cooldown_minutes": cooldown_minutes,
        }
    )

    assert saved["data"]["photo_cooldown_seconds"] == 901


async def test_photo_settings_default_to_safe_values_and_preserve_options(
    hass,
) -> None:
    entry, _manager = await flow_tests._options_entry(
        hass, options={"existing_option": "preserved"}
    )
    flow = flow_tests._direct_options_flow(hass, entry)

    form = await flow.async_step_photo_settings()

    assert flow_tests._form_defaults(form) == {
        "photo_allow_unattended": False,
        "photo_no_photo_rooms": [],
        "photo_cooldown_minutes": 15,
        "photo_clear_robot": False,
    }
    saved = await flow.async_step_photo_settings(
        {
            "photo_allow_unattended": True,
            "photo_no_photo_rooms": ["room-2"],
            "photo_cooldown_minutes": 30,
            "photo_clear_robot": True,
        }
    )
    assert saved["type"] is FlowResultType.CREATE_ENTRY
    assert saved["data"] == {
        "existing_option": "preserved",
        "photo_allow_unattended": True,
        "photo_no_photo_rooms": ["room-2"],
        "photo_cooldown_seconds": 1800,
        "photo_clear_robot": True,
    }
