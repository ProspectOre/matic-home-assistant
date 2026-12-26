"""Who may open saved photos, change plans and start a clean from a button."""

from __future__ import annotations

from http import HTTPStatus
from typing import Any
from uuid import uuid4

import pytest
from homeassistant.auth.models import Group, User
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import (
    CLIENT_ID,
    MockConfigEntry,
    MockUser,
)
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_links import photo_url

from .hermes_sim import SimulatedRobot
from .plan_run import poll
from .test_camera_flows import VACUUM, _configure_tour, _webp
from .test_household_access import _household_token

pytestmark = pytest.mark.usefixtures("frontend", "fast_tour_polls")


async def _limited_token(hass: HomeAssistant) -> str:
    """Sign in a user who may control vacuums and see nothing else."""
    group = Group(
        name="Vacuum only", policy={"entities": {"domains": {"vacuum": True}}}
    )
    user = await hass.auth.async_create_user("Limited")
    user.groups = [group]
    user.invalidate_cache()
    refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)
    return hass.auth.async_create_access_token(refresh)


async def test_a_saved_photo_follows_the_latest_photo_entity(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    robot.set_native_schedules([])
    await _configure_tour(hass, loaded_entry)
    robot.arrive_at_dock()
    await poll(hass, loaded_entry, robot)
    robot.queue_photo(_webp((10, 20, 30)), photo_id=uuid4())
    tour = await hass.services.async_call(
        DOMAIN,
        "run_photo_tour",
        {"entity_id": VACUUM, "stops": [{"room": "Study"}], "full_resolution": True},
        blocking=True,
        return_response=True,
    )
    (photo,) = tour["robots"][0]["photos"]
    base = f"/api/{DOMAIN}/photo/{loaded_entry.entry_id}"
    paths = (f"{base}/{photo['photo_id']}", f"{base}/preview/{photo['photo_id']}")

    async def answers(token: str | None = None) -> set[int]:
        client = await hass_client(token) if token else await hass_client()
        return {(await client.get(path)).status for path in paths}

    household = await _household_token(hass)
    limited = await _limited_token(hass)
    assert await answers() == {HTTPStatus.OK}
    assert await answers(household) == {HTTPStatus.OK}
    assert await answers(limited) == {HTTPStatus.FORBIDDEN}

    registry = er.async_get(hass)
    image = registry.async_get_entity_id(
        "image",
        DOMAIN,
        f"{loaded_entry.runtime_data.session.info.serial_number}_latest_photo",
    )
    assert image is not None
    registry.async_update_entity(image, disabled_by=er.RegistryEntryDisabler.USER)
    assert await answers(household) == {HTTPStatus.FORBIDDEN}
    assert await answers() == {HTTPStatus.OK}
    # A link the photo check signed still opens its one photo in a notification.
    anonymous = await hass_client_no_auth()
    assert (await anonymous.get(photo["url"])).status == HTTPStatus.OK


async def test_a_photo_check_signs_links_only_for_who_may_see_photos(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    robot.set_native_schedules([])
    await _configure_tour(hass, loaded_entry)
    limited = MockUser().add_to_hass(hass)
    limited.mock_policy({"entities": {"domains": {"vacuum": True}}})
    household = MockUser().add_to_hass(hass)
    household.mock_policy({"entities": True})
    anonymous = await hass_client_no_auth()

    async def link(user: MockUser) -> str:
        robot.arrive_at_dock()
        await poll(hass, loaded_entry, robot)
        robot.queue_photo(_webp((10, 20, 30)), photo_id=uuid4())
        tour = await hass.services.async_call(
            DOMAIN,
            "run_photo_tour",
            {
                "entity_id": VACUUM,
                "stops": [{"room": "Study"}],
                "full_resolution": True,
                "skip_cooldown": True,
            },
            blocking=True,
            return_response=True,
            context=Context(user_id=user.id),
        )
        (photo,) = tour["robots"][0]["photos"]
        if user is limited:
            assert not {"url", "preview_url", "map_url", "analysis"}.intersection(photo)
            # The response has no link. Check the saved file's access separately.
            return photo_url(loaded_entry.entry_id, photo["photo_id"])
        assert ("authSig" in photo["preview_url"]) == ("authSig" in photo["url"])
        return str(photo["url"])

    assert (await anonymous.get(await link(household))).status == HTTPStatus.OK
    refused = await link(limited)
    assert (await anonymous.get(refused)).status == HTTPStatus.UNAUTHORIZED
    # The photo is there, for someone who may see it.
    assert (await (await hass_client()).get(refused)).status == HTTPStatus.OK


async def test_a_photo_question_needs_sight_of_the_photos(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.set_native_schedules([])
    await _configure_tour(hass, loaded_entry)
    limited = MockUser().add_to_hass(hass)
    limited.mock_policy({"entities": {"domains": {"vacuum": True}}})
    household = MockUser().add_to_hass(hass)
    household.mock_policy({"entities": True})
    sent = len(robot.commands)

    async def ask(context: Context | None) -> None:
        await hass.services.async_call(
            DOMAIN,
            "run_photo_tour",
            {
                "entity_id": VACUUM,
                "stops": [{"room": "Study"}],
                "question": "What is on the floor?",
                "ai_task_entity_id": "ai_task.missing",
                "report_failures": False,
            },
            blocking=True,
            context=context,
        )

    with pytest.raises(Unauthorized):
        await ask(Context(user_id=limited.id))
    # Anyone else gets as far as the AI task, which this home does not have.
    for context in (Context(user_id=household.id), None):
        with pytest.raises(HomeAssistantError, match="photo_tour_ai_unavailable"):
            await ask(context)
    assert len(robot.commands) == sent


async def test_a_run_button_needs_control_of_the_vacuum(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    await hass.services.async_call(
        DOMAIN,
        "save_plan",
        {"entity_id": VACUUM, "name": "Daily", "rooms": [{"room": "Kitchen"}]},
        blocking=True,
    )
    await hass.async_block_till_done()
    button = "button.simulated_matic_run_daily"
    assert hass.states.get(button) is not None
    user = MockUser().add_to_hass(hass)
    user.mock_policy({"entities": {"domains": {"button": True}}})

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "button",
            "press",
            {"entity_id": button},
            blocking=True,
            context=Context(user_id=user.id),
        )

    await poll(hass, loaded_entry, robot)
    state = hass.states.get(VACUUM)
    assert state is not None and state.state == "docked"


async def test_a_person_changes_plans_only_as_an_administrator(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, hass_admin_user: User
) -> None:
    # A user who may control every entity, but is no administrator.
    user = MockUser().add_to_hass(hass)
    user.mock_policy({"entities": True})
    changes = {
        "save_plan": {"name": "Daily", "rooms": [{"room": "Kitchen"}]},
        "reset_plan_history": {"plan": "Daily"},
        "reset_room_cadence": {"plan": "Daily"},
        "delete_plan": {"plan": "Daily"},
        "firmware_snapshot": {},
        "inspect_hermes_endpoint": {"endpoint": "latest_pose"},
    }
    plans = loaded_entry.runtime_data.cleaning_plans.catalog
    serial = loaded_entry.runtime_data.session.info.serial_number

    async def call(service: str, data: dict[str, Any], context: Context) -> None:
        await hass.services.async_call(
            DOMAIN,
            service,
            {"entity_id": VACUUM, **data},
            blocking=True,
            context=context,
            return_response=service != "reset_plan_history",
        )

    refused = {
        **changes,
        "delete_room_schedule": {"room_id": "kitchen", "expected_token": "0" * 64},
    }
    for service, data in refused.items():
        with pytest.raises(Unauthorized):
            await call(service, data, Context(user_id=user.id))
    assert plans.plans(serial) == {}

    # An administrator and an automation, which has no user, may.
    for context in (Context(user_id=hass_admin_user.id), Context()):
        for service, data in changes.items():
            await call(service, data, context)
