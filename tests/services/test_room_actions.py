"""Room references, command routing and bounded service requests."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import probatio
import pytest
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    QueueAction,
)
from custom_components.matic_robot.const import (
    DOMAIN,
    MAX_ROOM_SEQUENCE_SIZE,
)
from custom_components.matic_robot.managed_dispatch import run_provenance
from custom_components.matic_robot.plan_model import (
    RoomSequenceLimitError,
)
from custom_components.matic_robot.robot_controls import RobotControls
from custom_components.matic_robot.service_option_sequence import (
    resolve_option_sequence,
)
from custom_components.matic_robot.service_plans import (
    resolve_room_id,
)
from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    CLEAN_SERVICE_SCHEMA,
    PREVIEW_ROOM_SEQUENCE_SCHEMA,
    SAVE_PLAN_SCHEMA,
)
from custom_components.matic_robot.stop_return import (
    async_mark_run_docked,
)
from tests.service_fakes import (
    reachable_entry,
    registered_handler,
    registered_services,
    service_session,
)
from tests.session_fakes import robot_client


def test_room_sequence_default_resolver_uses_canonical_reference_rules() -> None:
    room_map = {"room-office": "Office"}

    assert resolve_room_id(" ROOM-OFFICE ", room_map) == "room-office"
    with pytest.raises(ServiceValidationError, match="Unknown Matic room: missing"):
        resolve_room_id("missing", room_map)


def test_room_service_schemas_share_the_bounded_sequence_size() -> None:
    rooms = [
        {
            "room": f"Room {index}",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        }
        for index in range(257)
    ]
    entity = {"entity_id": ["vacuum.test"]}
    for schema, payload in (
        (
            CLEAN_ROOM_SEQUENCE_SCHEMA,
            {**entity, "rooms": rooms[:MAX_ROOM_SEQUENCE_SIZE]},
        ),
        (
            PREVIEW_ROOM_SEQUENCE_SCHEMA,
            {**entity, "rooms": rooms[:MAX_ROOM_SEQUENCE_SIZE]},
        ),
    ):
        assert len(schema(payload)["rooms"]) == MAX_ROOM_SEQUENCE_SIZE
        with pytest.raises(probatio.Invalid):
            schema({**payload, "rooms": rooms[: MAX_ROOM_SEQUENCE_SIZE + 1]})

    save_payload = {
        **entity,
        "name": "Bounded",
        "rooms": rooms[:MAX_ROOM_SEQUENCE_SIZE],
    }
    assert len(SAVE_PLAN_SCHEMA(save_payload)["rooms"]) == MAX_ROOM_SEQUENCE_SIZE
    assert len(SAVE_PLAN_SCHEMA({**save_payload, "rooms": rooms[:101]})["rooms"]) == 101
    assert len(SAVE_PLAN_SCHEMA({**save_payload, "rooms": rooms[:256]})["rooms"]) == 256
    with pytest.raises(probatio.Invalid):
        SAVE_PLAN_SCHEMA({**save_payload, "rooms": rooms})

    clean_payload = {**entity, "rooms": [room["room"] for room in rooms]}
    assert (
        len(
            CLEAN_SERVICE_SCHEMA(
                {
                    **clean_payload,
                    "rooms": clean_payload["rooms"][:MAX_ROOM_SEQUENCE_SIZE],
                }
            )["rooms"]
        )
        == MAX_ROOM_SEQUENCE_SIZE
    )
    with pytest.raises(probatio.Invalid):
        CLEAN_SERVICE_SCHEMA(clean_payload)


def test_room_sequence_resolver_rejects_oversized_internal_requests() -> None:
    with pytest.raises(RoomSequenceLimitError, match="at most 100 entries"):
        resolve_option_sequence(
            None,
            "serial",
            None,
            None,
            {},
            {
                "entries": [
                    {
                        "room": str(index),
                        "cleaning_mode": "vacuum_and_mop",
                        "coverage_setting": "standard",
                    }
                    for index in range(MAX_ROOM_SEQUENCE_SIZE + 1)
                ],
                "return_to_base": True,
                "use_room_schedule": False,
                "override_room_schedule": False,
            },
            plan_id="oversized",
            user_id=None,
        )


async def test_run_provenance_and_docked_bridge_are_bounded(hass) -> None:
    """Automation/user context maps to labels and never stores identity."""
    automation = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        {},
        context=Context(parent_id="parent", user_id="private-user"),
    )
    user = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        {},
        context=Context(user_id="private-user"),
    )
    unknown = ServiceCall(hass, DOMAIN, "run_selected_plan", {}, context=Context())
    assert run_provenance(automation) == "automation"
    assert run_provenance(user) == "user"
    assert run_provenance(unknown) == "external_unknown"

    manager = SimpleNamespace(
        ledger=SimpleNamespace(
            async_mark_run_docked=AsyncMock(),
            run_record=MagicMock(return_value=None),
        ),
    )
    stop_fence_token = 19
    await async_mark_run_docked(
        manager,
        "serial",
        "run-1",
        "vacuum.matic",
        automation.context,
        stop_fence_token,
    )
    manager.ledger.async_mark_run_docked.assert_awaited_once_with(
        "serial",
        "run-1",
        entity_id="vacuum.matic",
        context=automation.context,
        stop_fence_token=stop_fence_token,
    )


def test_room_management_reference_is_stable_and_fail_closed() -> None:
    assert (
        resolve_room_id(
            "stable-bedroom",
            {
                "stable-bedroom": "Primary Bedroom",
                "other-room": "stable-bedroom",
            },
        )
        == "stable-bedroom"
    )

    with pytest.raises(ServiceValidationError, match="Ambiguous Matic room") as err:
        resolve_room_id(
            "Bedroom",
            {
                "room-bedroom-east": "Bedroom",
                "room-bedroom-west": "BEDROOM",
            },
        )
    assert err.value.translation_key == "ambiguous_room"
    assert err.value.translation_placeholders == {"room": "Bedroom"}

    with pytest.raises(ServiceValidationError, match="Unknown Matic room"):
        resolve_room_id("Missing", {"room-bedroom": "Bedroom"})


async def _route(hass, services, service: str, data: dict, method: str):
    """Run ``service`` on one reachable robot; return the call and its method."""
    call = ServiceCall(hass, DOMAIN, service, {"entity_id": ["vacuum.test"], **data})
    entry = reachable_entry()
    sent = AsyncMock()
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=entry,
        ),
        patch.object(RobotControls, method, sent),
    ):
        await registered_handler(services, service)(call)
    return call, sent


async def test_clean_action_routes_every_verified_preference() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    _call, sent = await _route(
        hass,
        services,
        "clean",
        {
            "rooms": ["Study", "Kitchen"],
            "cleaning_mode": "mop",
            "coverage_setting": "heavy_duty",
            "ordered": True,
        },
        "async_clean",
    )

    sent.assert_awaited_once_with(
        ["Study", "Kitchen"], cleaning_mode="mop", coverage="heavy_duty", ordered=True
    )
    services.async_call.assert_not_awaited()


async def test_go_to_room_action_sends_the_room() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    _call, sent = await _route(
        hass, services, "go_to_room", {"room": "Study"}, "async_go_to_room"
    )

    sent.assert_awaited_once_with("Study")
    services.async_call.assert_not_awaited()


@pytest.mark.parametrize(
    ("service", "data", "args", "options"),
    [
        ("skip_room", {}, (QueueAction.SKIP, "Study"), {}),
        ("clean_room_next", {}, (QueueAction.CLEAN_NEXT, "Study"), {}),
        (
            "clean_room_again",
            {},
            (QueueAction.CLEAN_AGAIN, "Study"),
            {
                "cleaning_mode": CleaningMode.BOTH,
                "coverage_setting": CoverageSetting.OPTIMAL,
            },
        ),
        (
            "clean_room_again",
            {"cleaning_mode": "mop", "coverage_setting": "quick"},
            (QueueAction.CLEAN_AGAIN, "Study"),
            {
                "cleaning_mode": CleaningMode.MOP,
                "coverage_setting": CoverageSetting.QUICK,
            },
        ),
    ],
)
async def test_queue_actions_send_the_queue_change(
    service, data, args, options
) -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    _call, sent = await _route(
        hass, services, service, {"room": "Study", **data}, "async_change_queue"
    )

    sent.assert_awaited_once_with(*args, **options)
    services.async_call.assert_not_awaited()


async def test_clean_action_without_rooms_targets_entire_floor() -> None:
    hass = SimpleNamespace(data={})
    services = await registered_services(hass)
    _call, sent = await _route(
        hass, services, "clean", {"ordered": False}, "async_clean"
    )
    sent.assert_awaited_once_with(
        None, cleaning_mode=None, coverage=None, ordered=False
    )


async def test_clean_action_checks_oem_stop_fence() -> None:
    """The generic clean service cannot bypass a graceful OEM STOP."""
    hass = SimpleNamespace(data={})
    manager = SimpleNamespace(
        async_load=AsyncMock(),
        control=SimpleNamespace(stop_pending=MagicMock(return_value=False)),
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass, DOMAIN, "clean", {"entity_id": ["vacuum.test"], "ordered": False}
    )
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            session=service_session(info=SimpleNamespace(serial_number="serial")),
            client=robot_client(async_get_active_cleaning_session_state=AsyncMock()),
        )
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
        await registered_handler(services, "clean")(call)

    manager.control.stop_pending.assert_called_once_with("serial")
