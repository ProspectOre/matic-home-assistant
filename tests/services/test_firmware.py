"""Firmware service inspection, reports and replay."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
    Unauthorized,
)

from custom_components.matic_robot.client.endpoints import HERMES_ENDPOINTS
from custom_components.matic_robot.client.exceptions import (
    CannotConnectError,
)
from custom_components.matic_robot.client.models import (
    HermesCollectionEntry,
)
from custom_components.matic_robot.const import (
    DATA_FIRMWARE_TRACKER,
    DOMAIN,
)
from custom_components.matic_robot.firmware import ANALYSIS_VERSION
from custom_components.matic_robot.stores import LiveState, Store
from tests.service_fakes import registered_handler, registered_services


async def test_inspect_hermes_endpoint_returns_bounded_safe_snapshot() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    client = SimpleNamespace(
        async_inspect_endpoint=AsyncMock(
            return_value=(HermesCollectionEntry(b"key", b"payload"),)
        )
    )
    entry = SimpleNamespace(runtime_data=SimpleNamespace(client=client))
    call = ServiceCall(
        hass,
        DOMAIN,
        "inspect_hermes_endpoint",
        {
            "entity_id": ["vacuum.test"],
            "endpoint": "wifi_status",
            "limit": 1,
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=entry,
        ),
    ):
        response = await registered_handler(services, "inspect_hermes_endpoint")(call)
    assert response["kind"] == "property"
    assert response["entries"][0]["key_size"] == 3
    assert response["entries"][0]["value_size"] == 7
    assert "key" not in response["entries"][0]
    client.async_inspect_endpoint.assert_awaited_once_with("wifi_status", limit=1)


async def test_inspect_hermes_endpoint_requires_exactly_one_robot() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "inspect_hermes_endpoint",
        {
            "entity_id": ["vacuum.one", "vacuum.two"],
            "endpoint": "wifi_status",
            "limit": 1,
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one", "vacuum.two"],
        ),
        pytest.raises(ServiceValidationError, match="exactly one"),
    ):
        await registered_handler(services, "inspect_hermes_endpoint")(call)


async def test_inspect_hermes_endpoint_fingerprints_payloads() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    client = SimpleNamespace(
        async_inspect_endpoint=AsyncMock(
            return_value=(HermesCollectionEntry(b"key", b"payload"),)
        )
    )
    entry = SimpleNamespace(runtime_data=SimpleNamespace(client=client))
    call = ServiceCall(
        hass,
        DOMAIN,
        "inspect_hermes_endpoint",
        {
            "entity_id": ["vacuum.test"],
            "endpoint": "wifi_status",
            "limit": 1,
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=entry,
        ),
    ):
        response = await registered_handler(services, "inspect_hermes_endpoint")(call)
    assert response["entries"][0]["key_sha256"] == (
        "2c70e12b7a0646f92279f427c7b38e7334d8e5389cff167a1dc30e73f826b683"
    )
    assert response["entries"][0]["value_sha256"] == (
        "239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5"
    )


async def test_inspect_pose_endpoint_returns_only_safe_vector_paths() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    client = SimpleNamespace(
        async_inspect_endpoint=AsyncMock(
            return_value=(HermesCollectionEntry(b"", b"synthetic"),)
        )
    )
    entry = SimpleNamespace(runtime_data=SimpleNamespace(client=client))
    call = ServiceCall(
        hass,
        DOMAIN,
        "inspect_hermes_endpoint",
        {
            "entity_id": ["vacuum.test"],
            "endpoint": "latest_pose",
            "limit": 1,
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=entry,
        ),
        patch(
            "custom_components.matic_robot.service_firmware.pose_vector_paths",
            return_value=((2, 1, 1),),
        ),
    ):
        response = await registered_handler(services, "inspect_hermes_endpoint")(call)

    assert response["pose_vector_paths"] == [[2, 1, 1]]


async def test_firmware_snapshot_persists_safe_full_endpoint_sweep() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)

    async def inspect(name: str, *, limit: int):
        assert limit == 1
        if name == "zones":
            return ()
        if name == "map_integrated":
            raise CannotConnectError("synthetic failure with private context")
        return (HermesCollectionEntry(b"key", b"value"),)

    client = SimpleNamespace(async_inspect_endpoint=AsyncMock(side_effect=inspect))
    session = SimpleNamespace(
        client=client,
        telemetry=Store(
            SimpleNamespace(software_version="v168.11", protocol_version=25)
        ),
        state=Store(
            LiveState(
                SimpleNamespace(
                    software_version="fallback",
                    activity=SimpleNamespace(value="cleaning"),
                ),
                None,
            )
        ),
    )
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(client=client, session=session),
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_snapshot",
        {"entity_id": ["vacuum.test"]},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=entry,
        ),
        patch(
            "custom_components.matic_robot.firmware.snapshot_timestamp",
            return_value="timestamp",
        ),
    ):
        response = await registered_handler(services, "firmware_snapshot")(call)

    assert response["endpoint_count"] == len(HERMES_ENDPOINTS)
    assert response["analysis_version"] == ANALYSIS_VERSION
    assert response["observation_context"] == "cleaning"
    assert response["populated_endpoints"] == len(HERMES_ENDPOINTS) - 2
    assert response["empty_endpoints"] == 1
    assert response["failed_endpoints"] == 1
    assert response["structural_endpoints"] == 0
    assert response["wire_shape_count"] == 0
    failed = next(item for item in response["endpoints"] if item["status"] == "error")
    assert failed["error_type"] == "CannotConnectError"
    assert "synthetic failure" not in repr(response)
    tracker = hass.data[DOMAIN]["firmware_tracker"]
    tracker.async_record_snapshot.assert_awaited_once()
    tracker.occurrence_generation.assert_called_once_with("entry")
    assert tracker.async_record_snapshot.await_args.kwargs == {
        "occurrence_generation": 0
    }


async def test_firmware_admin_services_resolve_one_robot_and_wrap_tracker_errors() -> (
    None
):
    hass = SimpleNamespace(data={}, auth=SimpleNamespace(async_get_user=AsyncMock()))
    services = await registered_services(hass)
    first_entry = SimpleNamespace(entry_id="entry-one")
    second_entry = SimpleNamespace(entry_id="entry-two")
    tracker = hass.data[DOMAIN]["firmware_tracker"]
    investigator_call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_investigator",
        {"entity_id": ["vacuum.one"], "provider": "researcher"},
        context=Context(user_id="admin"),
    )
    notification_call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_notification",
        {
            "entity_id": ["vacuum.two"],
            "report_id": "a" * 24,
            "revision": 7,
            "action": "acknowledge",
        },
        context=Context(user_id="admin"),
    )
    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=True)
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            side_effect=[["vacuum.one"], ["vacuum.two"]],
        ) as resolve,
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            side_effect=[first_entry, second_entry],
        ) as entry_for_entity,
    ):
        await registered_handler(services, "firmware_investigator")(investigator_call)
        await registered_handler(services, "firmware_notification")(notification_call)

    assert resolve.call_count == 2
    assert entry_for_entity.call_args_list[-2].args == (hass, "vacuum.one")
    assert entry_for_entity.call_args_list[-1].args == (hass, "vacuum.two")
    tracker.async_configure_investigator.assert_awaited_once_with(
        "entry-one", "researcher"
    )
    tracker.async_notification_action.assert_awaited_once_with(
        "entry-two", "a" * 24, 7, "acknowledge"
    )


async def test_firmware_services_require_admin_and_one_robot() -> None:
    hass = SimpleNamespace(data={}, auth=SimpleNamespace(async_get_user=AsyncMock()))
    services = await registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_investigator",
        {"entity_id": ["vacuum.one"], "provider": "researcher"},
        context=Context(user_id="non-admin"),
    )
    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=False)
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one"],
        ),
        pytest.raises(Unauthorized),
    ):
        await registered_handler(services, "firmware_investigator")(call)
    tracker = hass.data[DOMAIN]["firmware_tracker"]
    tracker.async_configure_investigator.assert_not_awaited()

    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=True)
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one", "vacuum.two"],
        ),
        pytest.raises(ServiceValidationError, match="exactly one"),
    ):
        await registered_handler(services, "firmware_investigator")(call)
    notification = ServiceCall(
        hass,
        DOMAIN,
        "firmware_notification",
        {
            "entity_id": ["vacuum.one", "vacuum.two"],
            "report_id": "a" * 24,
            "revision": 1,
            "action": "delivered",
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one", "vacuum.two"],
        ),
        pytest.raises(ServiceValidationError, match="exactly one"),
    ):
        await registered_handler(services, "firmware_notification")(notification)


@pytest.mark.parametrize(
    ("service", "method", "call_data"),
    [
        (
            "firmware_investigator",
            "async_configure_investigator",
            {"entity_id": ["vacuum.one"], "provider": "researcher"},
        ),
        (
            "firmware_notification",
            "async_notification_action",
            {
                "entity_id": ["vacuum.one"],
                "report_id": "a" * 24,
                "revision": 3,
                "action": "recheck",
            },
        ),
    ],
)
async def test_firmware_services_translate_tracker_value_errors(
    service, method, call_data
) -> None:
    hass = SimpleNamespace(data={}, auth=SimpleNamespace(async_get_user=AsyncMock()))
    services = await registered_services(hass)
    tracker = hass.data[DOMAIN]["firmware_tracker"]
    getattr(tracker, method).side_effect = ValueError("stale firmware request")
    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=True)
    call = ServiceCall(
        hass, DOMAIN, service, call_data, context=Context(user_id="admin")
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=SimpleNamespace(entry_id="entry-one"),
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, service)(call)
    assert (
        raised.value.translation_key
        == {
            "firmware_investigator": "firmware_evidence_unavailable",
            "firmware_notification": "firmware_notification_stale",
        }[service]
    )


async def test_firmware_investigator_rejects_unusable_names() -> None:
    hass = SimpleNamespace(data={}, auth=SimpleNamespace(async_get_user=AsyncMock()))
    services = await registered_services(hass)
    tracker = hass.data[DOMAIN]["firmware_tracker"]
    hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=True)
    call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_investigator",
        {"entity_id": ["vacuum.one"], "provider": "Open Claw"},
        context=Context(user_id="admin"),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=SimpleNamespace(entry_id="entry-one"),
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "firmware_investigator")(call)
    assert raised.value.translation_key == "invalid_investigator"
    tracker.async_configure_investigator.assert_not_called()


async def test_firmware_snapshot_requires_exactly_one_robot() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "firmware_snapshot",
        {"entity_id": ["vacuum.one", "vacuum.two"]},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.one", "vacuum.two"],
        ),
        pytest.raises(ServiceValidationError, match="exactly one"),
    ):
        await registered_handler(services, "firmware_snapshot")(call)


async def test_firmware_reports_replay_after_home_assistant_started(hass):
    """Late-loaded integration immediately republishes persisted reports."""
    await registered_services(hass, is_running=True)

    tracker = hass.data[DOMAIN][DATA_FIRMWARE_TRACKER]
    tracker.replay_reports.assert_called_once_with()
    hass.data[DOMAIN]["test_firmware_listen_once"].assert_not_called()


async def test_firmware_reports_replay_waits_for_home_assistant_started(hass):
    """Startup loads replay reports once the started event fires."""
    await registered_services(hass)

    tracker = hass.data[DOMAIN][DATA_FIRMWARE_TRACKER]
    tracker.replay_reports.assert_not_called()
    listen_once = hass.data[DOMAIN]["test_firmware_listen_once"]
    listen_once.assert_called_once()
    event, callback = listen_once.call_args.args
    assert event == "homeassistant_started"
    from homeassistant.core import is_callback

    assert is_callback(callback)
    import threading

    callback_threads = []
    loop_thread = threading.get_ident()
    tracker.replay_reports.side_effect = lambda: callback_threads.append(
        threading.get_ident()
    )
    hass.bus.async_listen_once(event, callback)
    hass.bus.async_fire(event)
    await hass.async_block_till_done()
    tracker.replay_reports.assert_called_once_with()
    assert callback_threads == [loop_thread]
