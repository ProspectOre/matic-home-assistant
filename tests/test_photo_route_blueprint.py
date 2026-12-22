"""Runtime coverage for the Photo route check blueprint.

The blueprint runs in Home Assistant against fake check and notify actions, and
each test reads what a phone, or a plain notify target, would receive.
"""

from pathlib import Path
from typing import Any

import pytest
from homeassistant.components.automation.config import AUTOMATION_BLUEPRINT_SCHEMA
from homeassistant.components.blueprint.const import CONF_BLUEPRINT, CONF_USE_BLUEPRINT
from homeassistant.components.blueprint.models import Blueprint, BlueprintInputs
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

pytestmark = pytest.mark.usefixtures("detach_triggers")

PATH = Path(__file__).parents[1] / "blueprints/automation/matic_robot/photo_route.yaml"
VACUUM = "vacuum.matic_test"
BEDTIME = "input_boolean.bedtime"
PERSON = "person.sam"
AUTOMATION = "automation.blueprint_under_test"
AGAIN = {"action": f"MATIC_CHECK_AGAIN_{AUTOMATION}", "title": "Check again"}
AI = {"ai_task_entity_id": "ai_task.home"}
FINE = {"analysis": {"problem": False, "unclear": False, "summary": "All shut."}}


def photo(number: int, room: str, **fields: Any) -> dict[str, Any]:
    return {
        "room": room,
        "url": f"/photo/{number}",
        "map_url": f"/matic-map?photo={number}",
        **fields,
    }


def shows(number: int) -> dict[str, Any]:
    """The phone data of a notification showing one photo."""
    link = f"/matic-map?photo={number}"
    return {
        "group": "matic_photo_check",
        "tag": f"matic_route_{AUTOMATION}",
        "url": link,
        "clickAction": link,
        "image": f"/photo/{number}",
        "actions": [{"action": "URI", "title": "Open photo", "uri": link}, AGAIN],
    }


async def run_check(
    hass: HomeAssistant, result: dict[str, Any] | None, **inputs: Any
) -> tuple[list[ServiceCall], list[dict[str, Any]]]:
    """Load the blueprint, turn on its trigger and return what it did."""
    blueprint = Blueprint(
        load_yaml(PATH),
        path=str(PATH),
        expected_domain="automation",
        schema=AUTOMATION_BLUEPRINT_SCHEMA,
    )
    chosen = {
        "vacuum": VACUUM,
        "route": " Evening check ",
        "when": [{"trigger": "state", "entity_id": [BEDTIME], "to": "on"}],
        "notify_service": "notify.phone",
        **inputs,
    }
    automation = BlueprintInputs(
        blueprint,
        {
            CONF_BLUEPRINT: {"path": str(PATH)},
            CONF_USE_BLUEPRINT: {"path": str(PATH), "input": chosen},
        },
    ).async_substitute()
    automation |= {"id": "photo_route", "alias": "blueprint under test"}
    checks: list[ServiceCall] = []
    notified: list[dict[str, Any]] = []

    async def run_photo_tour(call: ServiceCall) -> ServiceResponse:
        checks.append(call)
        if result is None:
            raise HomeAssistantError("refused before it could report")
        return {"robots": [{"entity_id": VACUUM, "missed": [], **result}]}

    async def notify(call: ServiceCall) -> None:
        notified.append(dict(call.data))

    hass.services.async_register(
        "matic_robot",
        "run_photo_tour",
        run_photo_tour,
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register("notify", "phone", notify)
    hass.states.async_set(BEDTIME, "off")
    assert await async_setup_component(hass, "automation", {"automation": [automation]})
    await hass.async_block_till_done()
    hass.states.async_set(BEDTIME, "on")
    await hass.async_block_till_done()
    return checks, notified


async def test_a_check_without_ai_always_sends_its_photos(hass: HomeAssistant) -> None:
    checks, notified = await run_check(
        hass, {"photos": [photo(1, "Kitchen"), photo(2, "Study")]}
    )

    assert checks[0].data == {
        "entity_id": [VACUUM],
        "route": "Evening check",
        "report_failures": True,
        "full_resolution": False,
        "skip_cooldown": False,
    }
    assert notified == [
        {"title": "Evening check", "message": "2 photos taken.", "data": shows(1)}
    ]


async def test_ai_keeps_a_good_check_quiet_unless_asked(hass: HomeAssistant) -> None:
    checks, notified = await run_check(
        hass, {"photos": [photo(1, "Kitchen", **FINE)]}, question="Is it shut?", **AI
    )

    assert checks[0].data["question"] == "Is it shut?"
    assert checks[0].data["ai_task_entity_id"] == "ai_task.home"
    assert notified == []


async def test_a_good_check_can_be_reported_too(hass: HomeAssistant) -> None:
    _, notified = await run_check(
        hass, {"photos": [photo(1, "Kitchen", **FINE)]}, only_problems=False, **AI
    )

    assert notified[0]["message"] == "1 photo. No problem seen."


async def test_every_problem_is_named_and_the_first_is_shown(
    hass: HomeAssistant,
) -> None:
    open_door = {
        "analysis": {"problem": True, "unclear": False, "summary": "The door is open."}
    }
    _, notified = await run_check(
        hass,
        {
            "photos": [
                photo(1, "Kitchen", **FINE),
                photo(2, "Hall", viewpoint="Back door", **open_door),
                photo(3, "Study", analysis_error="photo_tour_ai_failed"),
            ],
            "missed": [{"room": "Den", "message": "The robot did not get there."}],
            "error": {"reason": "photo_tour_low_battery", "message": "Low battery."},
        },
        **AI,
    )

    assert notified == [
        {
            "title": "Evening check",
            "message": (
                "Back door: The door is open.\n"
                "Study: the AI task gave no answer, so look for yourself.\n"
                "Den was missed. The robot did not get there.\n"
                "Low battery."
            ),
            "data": shows(2),
        }
    ]


async def test_a_photo_too_dark_to_judge_is_reported(hass: HomeAssistant) -> None:
    dark = {"problem": False, "unclear": True, "summary": "It is too dark to tell."}
    _, notified = await run_check(
        hass,
        {"photos": [photo(1, "Kitchen", **FINE), photo(2, "Hall", analysis=dark)]},
        **AI,
    )

    (sent,) = notified
    assert sent["message"] == "Hall: It is too dark to tell."
    assert sent["data"] == shows(2)


@pytest.mark.parametrize("phone_app", [True, False])
async def test_a_check_that_never_started_is_reported(
    hass: HomeAssistant, phone_app: bool
) -> None:
    _, notified = await run_check(hass, None, phone_app=phone_app, **AI)

    (sent,) = notified
    assert sent["message"] == (
        "The check did not start. Check the robot and the route name."
    )
    assert sent["data"] == (
        {
            "group": "matic_photo_check",
            "tag": f"matic_route_{AUTOMATION}",
            "url": "/matic-map",
            "clickAction": "/matic-map",
            "actions": [AGAIN],
        }
        if phone_app
        else {}
    )


async def test_someone_at_home_skips_the_check_but_not_check_again(
    hass: HomeAssistant,
) -> None:
    hass.states.async_set(PERSON, "home")
    checks, _ = await run_check(
        hass, {"photos": [photo(1, "Kitchen")]}, household=[PERSON]
    )
    assert checks == []

    for action in ("SOMETHING_ELSE", AGAIN["action"]):
        hass.bus.async_fire("mobile_app_notification_action", {"action": action})
        await hass.async_block_till_done()
    assert [call.data["skip_cooldown"] for call in checks] == [True]

    hass.states.async_set(PERSON, "Work")
    hass.states.async_set(BEDTIME, "off")
    hass.states.async_set(BEDTIME, "on")
    await hass.async_block_till_done()
    assert [call.data["skip_cooldown"] for call in checks] == [True, False]
