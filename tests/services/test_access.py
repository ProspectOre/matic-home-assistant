"""Robot selection and service authorization."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
    Unauthorized,
    UnknownUser,
)

from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.service_context import (
    entry_for_entity,
    require_matic_control,
    resolve_loaded_matic_vacuums,
)
from tests.service_fakes import (
    registered_handler,
    registered_services,
    service_registration,
)


def _resolution_hass(*, loaded: bool = True, available: bool = True):
    entity = SimpleNamespace(platform=DOMAIN, config_entry_id="entry")
    registry = SimpleNamespace(async_get=MagicMock(return_value=entity))
    entry = SimpleNamespace(
        state=ConfigEntryState.LOADED if loaded else ConfigEntryState.SETUP_RETRY
    )
    state = SimpleNamespace(state="docked" if available else "unavailable")
    hass = SimpleNamespace(
        config_entries=SimpleNamespace(async_get_entry=MagicMock(return_value=entry)),
        states=SimpleNamespace(get=MagicMock(return_value=state)),
    )
    call = ServiceCall(
        hass, DOMAIN, "clean", {"entity_id": ["vacuum.test"], "ordered": False}
    )
    referenced = SimpleNamespace(
        referenced={"vacuum.test"}, indirectly_referenced=set()
    )
    return hass, call, registry, referenced


def test_action_target_resolution_accepts_loaded_matic_vacuum() -> None:
    hass, call, registry, referenced = _resolution_hass()
    with (
        patch(
            "custom_components.matic_robot.service_context.target.async_extract_referenced_entity_ids",
            return_value=referenced,
        ),
        patch(
            "custom_components.matic_robot.service_context.er.async_get",
            return_value=registry,
        ),
    ):
        assert resolve_loaded_matic_vacuums(hass, call.data) == ["vacuum.test"]


async def test_firmware_metadata_services_accept_offline_loaded_robot() -> None:
    hass = SimpleNamespace(
        data={},
        auth=SimpleNamespace(
            async_get_user=AsyncMock(return_value=SimpleNamespace(is_admin=True))
        ),
    )
    services = await registered_services(hass)
    entity = SimpleNamespace(platform=DOMAIN, config_entry_id="entry")
    registry = SimpleNamespace(async_get=MagicMock(return_value=entity))
    entry = SimpleNamespace(state=ConfigEntryState.LOADED, entry_id="entry")
    hass.config_entries = SimpleNamespace(async_get_entry=MagicMock(return_value=entry))
    hass.states = SimpleNamespace(
        get=MagicMock(return_value=SimpleNamespace(state="unavailable"))
    )
    referenced = SimpleNamespace(
        referenced={"vacuum.test"}, indirectly_referenced=set()
    )
    investigator = ServiceCall(
        hass,
        DOMAIN,
        "firmware_investigator",
        {"entity_id": ["vacuum.test"], "provider": "researcher"},
        context=Context(user_id="admin"),
    )
    notification = ServiceCall(
        hass,
        DOMAIN,
        "firmware_notification",
        {
            "entity_id": ["vacuum.test"],
            "report_id": "a" * 24,
            "revision": 2,
            "action": "acknowledge",
        },
        context=Context(user_id="admin"),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.target.async_extract_referenced_entity_ids",
            return_value=referenced,
        ),
        patch(
            "custom_components.matic_robot.service_context.er.async_get",
            return_value=registry,
        ),
    ):
        await registered_handler(services, "firmware_investigator")(investigator)
        await registered_handler(services, "firmware_notification")(notification)

    tracker = hass.data[DOMAIN]["firmware_tracker"]
    tracker.async_configure_investigator.assert_awaited_once_with("entry", "researcher")
    tracker.async_notification_action.assert_awaited_once_with(
        "entry", "a" * 24, 2, "acknowledge"
    )


async def test_physical_domain_service_still_rejects_offline_loaded_robot() -> None:
    hass = SimpleNamespace(
        data={},
        services=SimpleNamespace(async_call=AsyncMock()),
    )
    services = await registered_services(hass)
    entity = SimpleNamespace(platform=DOMAIN, config_entry_id="entry")
    registry = SimpleNamespace(async_get=MagicMock(return_value=entity))
    entry = SimpleNamespace(state=ConfigEntryState.LOADED, entry_id="entry")
    hass.config_entries = SimpleNamespace(async_get_entry=MagicMock(return_value=entry))
    hass.states = SimpleNamespace(
        get=MagicMock(return_value=SimpleNamespace(state="unavailable"))
    )
    referenced = SimpleNamespace(
        referenced={"vacuum.test"}, indirectly_referenced=set()
    )
    call = ServiceCall(
        hass, DOMAIN, "clean", {"entity_id": ["vacuum.test"], "ordered": False}
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.target.async_extract_referenced_entity_ids",
            return_value=referenced,
        ),
        patch(
            "custom_components.matic_robot.service_context.er.async_get",
            return_value=registry,
        ),
        pytest.raises(ServiceValidationError, match="unavailable"),
    ):
        service_registration(services, "clean")[3](dict(call.data))
    hass.services.async_call.assert_not_awaited()


async def test_domain_service_rejects_unauthorized_direct_and_indirect_targets() -> (
    None
):
    user = SimpleNamespace(
        is_admin=False,
        permissions=SimpleNamespace(
            check_entity=MagicMock(
                side_effect=lambda entity_id, _policy: entity_id.endswith("allowed")
            )
        ),
    )
    hass = SimpleNamespace(
        auth=SimpleNamespace(async_get_user=AsyncMock(return_value=user))
    )
    handler = AsyncMock()
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        {"device_id": ["robot-device"]},
        context=Context(user_id="restricted-user"),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.allowed", "vacuum.denied"],
        ),
        pytest.raises(Unauthorized) as raised,
    ):
        await require_matic_control(hass, handler)(call)

    assert raised.value.entity_id == "vacuum.denied"
    handler.assert_not_awaited()


async def test_domain_service_allows_control_admin_and_system_contexts() -> None:
    handler = AsyncMock(return_value={"ok": True})
    allowed_user = SimpleNamespace(
        is_admin=False,
        permissions=SimpleNamespace(check_entity=MagicMock(return_value=True)),
    )
    admin = SimpleNamespace(
        is_admin=True,
        permissions=SimpleNamespace(check_entity=MagicMock(return_value=False)),
    )
    hass = SimpleNamespace(
        auth=SimpleNamespace(
            async_get_user=AsyncMock(side_effect=(allowed_user, admin, None))
        )
    )
    guarded = require_matic_control(hass, handler)
    with patch(
        "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
        return_value=["vacuum.test"],
    ):
        assert await guarded(
            ServiceCall(
                hass,
                DOMAIN,
                "clean",
                {"entity_id": ["vacuum.test"]},
                context=Context(user_id="allowed-user"),
            )
        ) == {"ok": True}
        assert await guarded(
            ServiceCall(
                hass,
                DOMAIN,
                "clean",
                {"entity_id": ["vacuum.test"]},
                context=Context(user_id="admin-user"),
            )
        ) == {"ok": True}
        assert await guarded(
            ServiceCall(hass, DOMAIN, "clean", {"entity_id": ["vacuum.test"]})
        ) == {"ok": True}
        with pytest.raises(UnknownUser):
            await guarded(
                ServiceCall(
                    hass,
                    DOMAIN,
                    "clean",
                    {"entity_id": ["vacuum.test"]},
                    context=Context(user_id="missing-user"),
                )
            )

    admin.permissions.check_entity.assert_not_called()
    assert handler.await_count == 3


@pytest.mark.parametrize(("loaded", "available"), [(False, True), (True, False)])
def test_action_target_resolution_rejects_unavailable_robot(loaded, available) -> None:
    hass, call, registry, referenced = _resolution_hass(
        loaded=loaded, available=available
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.target.async_extract_referenced_entity_ids",
            return_value=referenced,
        ),
        patch(
            "custom_components.matic_robot.service_context.er.async_get",
            return_value=registry,
        ),
        pytest.raises(ServiceValidationError, match="unavailable"),
    ):
        resolve_loaded_matic_vacuums(hass, call.data)


def test_action_target_resolution_rejects_non_matic_target() -> None:
    hass, call, registry, referenced = _resolution_hass()
    registry.async_get.return_value = SimpleNamespace(
        platform="other", config_entry_id="entry"
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.target.async_extract_referenced_entity_ids",
            return_value=referenced,
        ),
        patch(
            "custom_components.matic_robot.service_context.er.async_get",
            return_value=registry,
        ),
        pytest.raises(ServiceValidationError, match="Select at least one"),
    ):
        resolve_loaded_matic_vacuums(hass, call.data)


def test_entry_lookup_returns_loaded_entry_and_rejects_stale_references() -> None:
    registry = SimpleNamespace(
        async_get=MagicMock(return_value=SimpleNamespace(config_entry_id="entry"))
    )
    entry = SimpleNamespace()
    hass = SimpleNamespace(
        config_entries=SimpleNamespace(async_get_entry=MagicMock(return_value=entry))
    )
    with patch(
        "custom_components.matic_robot.service_context.er.async_get",
        return_value=registry,
    ):
        assert entry_for_entity(hass, "vacuum.test") is entry
        hass.config_entries.async_get_entry.return_value = None
        with pytest.raises(ServiceValidationError, match="unavailable"):
            entry_for_entity(hass, "vacuum.test")
