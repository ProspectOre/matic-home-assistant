"""Saved photo routes through Home Assistant, the real client and the simulator."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest
from homeassistant.core import Context, Event, HomeAssistant
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    MockUser,
    async_capture_events,
)

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_library import CheckShot
from custom_components.matic_robot.photo_routes import PhotoRoutes

from .hermes_sim import SimulatedRobot
from .plan_run import poll
from .test_camera_flows import VACUUM, _configure_tour, _webp
from .test_photo_viewpoints import _Actions, actions, zones

__all__ = ["actions", "zones"]

pytestmark = pytest.mark.usefixtures("fast_tour_polls")

ROOMS = [{"room": "Kitchen"}, {"room": "Study"}]


def _buttons(hass: HomeAssistant, entry: MockConfigEntry) -> list[str]:
    return [
        item.entity_id
        for item in er.async_entries_for_config_entry(
            er.async_get(hass), entry.entry_id
        )
        if "_photo_route_" in item.unique_id
    ]


async def _dock(
    hass: HomeAssistant, entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.arrive_at_dock()
    await poll(hass, entry, robot)


async def _press(hass: HomeAssistant, button: str, context: Context) -> None:
    await hass.services.async_call(
        "button", "press", {"entity_id": button}, blocking=True, context=context
    )


async def test_a_saved_route_gets_a_button_that_runs_it(
    hass: HomeAssistant,
    actions: _Actions,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    hass_admin_user: Any,
) -> None:
    robot.set_native_schedules([])
    await _configure_tour(hass, loaded_entry, cooldown_seconds=900)
    await _dock(hass, loaded_entry, robot)
    assert _buttons(hass, loaded_entry) == []

    saved = await actions.call("save_photo_route", name="Morning check", stops=ROOMS)
    await hass.async_block_till_done()
    (route,) = saved["robots"]
    (button,) = _buttons(hass, loaded_entry)
    state = hass.states.get(button)
    assert state is not None and state.name == "Simulated Matic Morning check"
    assert button == "button.simulated_matic_photo_route_morning_check"

    finished: list[Event] = async_capture_events(
        hass, "matic_robot_photo_check_finished"
    )
    for color in ((10, 20, 30), (40, 50, 60)):
        robot.queue_photo(_webp(color), photo_id=uuid4())
    await _press(hass, button, Context(user_id=hass_admin_user.id))
    await hass.async_block_till_done()

    (event,) = finished
    assert event.data["route"] == "Morning check"
    assert [photo["room"] for photo in event.data["photos"]] == ["Kitchen", "Study"]
    assert (event.data["missed"], event.data["error"]) == ([], None)
    # Matic Map groups and compares photos by the route and stop they show.
    library = loaded_entry.runtime_data.photos
    assert [
        library.photo(photo["photo_id"]).check for photo in event.data["photos"]
    ] == [
        CheckShot("Kitchen", 0, 0, "Morning check", route["route_id"]),
        CheckShot("Study", 1, 0, "Morning check", route["route_id"]),
    ]

    # An automation's press waits for the cooldown; a person's does not.
    await _dock(hass, loaded_entry, robot)
    with pytest.raises(HomeAssistantError) as raised:
        await _press(hass, button, Context())
    assert raised.value.translation_key == "photo_tour_cooldown"
    robot.queue_photo(_webp((70, 80, 90)), photo_id=uuid4())
    # Only one photo arrives, so the study is missed.
    await _press(hass, button, Context(user_id=hass_admin_user.id))
    await hass.async_block_till_done()
    assert finished[-1].data["missed"] == [
        {"room": "Study", "reason": "photo_tour_no_photo"}
    ]

    # Saving under the same name replaces the stops and keeps the button.
    await _dock(hass, loaded_entry, robot)
    again = await actions.call(
        "save_photo_route", name="morning check", stops=[{"room": "Study"}]
    )
    assert again["robots"][0]["route_id"] == route["route_id"]
    await hass.async_block_till_done()
    assert _buttons(hass, loaded_entry) == [button]
    state = hass.states.get(button)
    assert state is not None and state.name == "Simulated Matic morning check"

    # The route and its button outlive a reload.
    assert await hass.config_entries.async_reload(loaded_entry.entry_id)
    await poll(hass, loaded_entry, robot)
    assert _buttons(hass, loaded_entry) == [button]
    robot.queue_photo(_webp((90, 80, 70)), photo_id=uuid4())
    check = await actions.call(
        "run_photo_tour", route="Morning Check", skip_cooldown=True
    )
    (result,) = check["robots"]
    assert [photo["room"] for photo in result["photos"]] == ["Study"]
    assert result["missed"] == []

    await hass.services.async_call(
        DOMAIN,
        "delete_photo_route",
        {"entity_id": VACUUM, "route": "Morning check"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await hass.async_block_till_done()
    assert _buttons(hass, loaded_entry) == []
    assert hass.states.get(button) is None
    refusal = await actions.refused("run_photo_tour", route="Morning check")
    assert refusal == "photo_route_unknown"


async def test_a_reported_response_says_why_each_stop_was_missed(
    hass: HomeAssistant,
    actions: _Actions,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
) -> None:
    robot.set_native_schedules([])
    await _configure_tour(hass, loaded_entry)
    await _dock(hass, loaded_entry, robot)

    # Nothing is queued, so every stop is missed and the first reason is given.
    check = await actions.call("run_photo_tour", stops=ROOMS, report_failures=True)
    (result,) = check["robots"]
    assert result["photos"] == []
    assert result["error"]["reason"] == "photo_tour_no_photo"
    assert [(stop["room"], stop["reason"]) for stop in result["missed"]] == [
        ("Kitchen", "photo_tour_no_photo"),
        ("Study", "photo_tour_no_photo"),
    ]
    assert "Kitchen" in result["missed"][0]["message"]


async def test_removing_the_robot_erases_its_routes(
    hass: HomeAssistant,
    actions: _Actions,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
) -> None:
    await _configure_tour(hass, loaded_entry)
    await poll(hass, loaded_entry, robot)
    await actions.call("save_photo_route", name="Morning check", stops=ROOMS)
    routes = PhotoRoutes(hass, loaded_entry.entry_id)
    await routes.async_load()
    assert [route.name for route in routes.all] == ["Morning check"]

    assert await hass.config_entries.async_remove(loaded_entry.entry_id)
    routes = PhotoRoutes(hass, loaded_entry.entry_id)
    await routes.async_load()
    assert routes.all == ()


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("save_photo_route", {"name": "Morning check", "stops": ROOMS}),
        ("delete_photo_route", {"route": "Morning check"}),
    ],
)
async def test_only_an_administrator_saves_or_deletes_a_route(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    service: str,
    data: dict[str, Any],
) -> None:
    user = MockUser().add_to_hass(hass)
    user.mock_policy({"entities": True})
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN,
            service,
            {"entity_id": VACUUM, **data},
            blocking=True,
            context=Context(user_id=user.id),
            return_response=service == "save_photo_route",
        )
    assert loaded_entry.runtime_data.photo_routes.all == ()
