"""The run_photo_tour action across the selected robots."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import HomeAssistantError, Unauthorized

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_check_result import PhotoCheck
from custom_components.matic_robot.photo_tours import TourStop
from tests.test_services import _registered_handler, _registered_services

SERVICE = "custom_components.matic_robot.service_photos"


async def _run(
    entity_ids: list[str],
    check: object,
    *,
    report_failures: bool = False,
    tour_error: HomeAssistantError | None = None,
) -> tuple[object, AsyncMock]:
    """Call the action; return its response or the error it raised.

    With ``tour_error``, the tour fails that way for the first robot only.
    """
    hass = SimpleNamespace(data={})
    services = await _registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "run_photo_tour",
        {
            "entity_id": entity_ids,
            "stops": [{"viewpoint": "Stove", "look_around": 1}],
            "full_resolution": False,
            "skip_cooldown": False,
            "report_failures": report_failures,
        },
    )
    taken = [{"viewpoint": "Stove", "url": "/api/matic_robot/photo/e/p"}]
    done = PhotoCheck(taken, [])
    tour = AsyncMock(return_value=done)
    if tour_error is not None:
        tour.side_effect = [tour_error, done]
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=entity_ids,
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            side_effect=lambda _hass, entity_id: f"entry:{entity_id}",
        ),
        patch(f"{SERVICE}.check_photo_tour", side_effect=check) as checked,
        patch(f"{SERVICE}.async_run_photo_tour", tour),
        patch(
            f"{SERVICE}.async_sign_path",
            side_effect=lambda _hass, path, lifetime, **_: f"{path}?for={lifetime}",
        ),
    ):
        try:
            response = await _registered_handler(services, "run_photo_tour")(call)
        except HomeAssistantError as err:
            response = err
    assert [c.args[0] for c in checked.call_args_list] == [
        f"entry:{entity_id}" for entity_id in entity_ids
    ]
    return response, tour


async def test_returns_each_robots_photos_in_turn() -> None:
    response, tour = await _run(["vacuum.a", "vacuum.b"], None)

    # Each link is signed for a day so a phone can fetch it without signing in.
    signed = [
        {"viewpoint": "Stove", "url": "/api/matic_robot/photo/e/p?for=1 day, 0:00:00"}
    ]
    assert response == {
        "robots": [
            {"entity_id": entity_id, "photos": signed, "missed": []}
            for entity_id in ("vacuum.a", "vacuum.b")
        ]
    }
    assert [c.args[1:4] for c in tour.await_args_list] == [
        (f"entry:{entity_id}", entity_id, [TourStop(viewpoint="Stove")])
        for entity_id in ("vacuum.a", "vacuum.b")
    ]


async def test_no_robot_moves_when_another_lacks_a_stop() -> None:
    def check(entry: str, _stops: list[TourStop]) -> None:
        if entry == "entry:vacuum.b":
            raise HomeAssistantError(translation_key="viewpoint_unknown")

    raised, tour = await _run(["vacuum.a", "vacuum.b"], check)

    assert isinstance(raised, HomeAssistantError)
    assert raised.translation_key == "viewpoint_unknown"
    tour.assert_not_awaited()


def _error(reason: str) -> HomeAssistantError:
    return HomeAssistantError(f"Message for {reason}", translation_key=reason)


async def test_reported_failures_name_the_robot_and_the_others_carry_on() -> None:
    response, tour = await _run(
        ["vacuum.a", "vacuum.b"],
        None,
        report_failures=True,
        tour_error=_error("photo_tour_low_battery"),
    )

    failed, done = response["robots"]
    assert failed == {
        "entity_id": "vacuum.a",
        "photos": [],
        "missed": [],
        "error": {
            "reason": "photo_tour_low_battery",
            "message": "Message for photo_tour_low_battery",
        },
    }
    assert tour.await_count == 2
    assert done["entity_id"] == "vacuum.b"
    assert len(done["photos"]) == 1


async def test_a_failure_is_raised_unless_reported() -> None:
    raised, _tour = await _run(
        ["vacuum.a", "vacuum.b"], None, tour_error=_error("photo_tour_low_battery")
    )

    assert isinstance(raised, HomeAssistantError)
    assert raised.translation_key == "photo_tour_low_battery"


async def test_a_stop_one_robot_lacks_is_reported_for_every_robot() -> None:
    def check(entry: str, _stops: list[TourStop]) -> None:
        if entry == "entry:vacuum.b":
            raise _error("viewpoint_unknown")

    response, tour = await _run(["vacuum.a", "vacuum.b"], check, report_failures=True)

    assert [robot["error"]["reason"] for robot in response["robots"]] == [
        "viewpoint_unknown",
        "viewpoint_unknown",
    ]
    tour.assert_not_awaited()


async def test_temporary_camera_positions_require_an_administrator() -> None:
    hass = SimpleNamespace(data={})
    services = await _registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "run_photo_tour",
        {
            "entity_id": ["vacuum.a"],
            "stops": [
                {
                    "room": "kitchen",
                    "pose": {"x": 1, "y": 1, "heading": 0, "map_session_key": "a" * 64},
                }
            ],
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.a"],
        ),
        pytest.raises(Unauthorized),
    ):
        await _registered_handler(services, "run_photo_tour")(call)


@pytest.mark.parametrize("partial", [False, True])
@pytest.mark.parametrize("revoked", [False, True])
async def test_photo_results_use_one_fresh_permission_lookup(
    partial: bool, revoked: bool
) -> None:
    from custom_components.matic_robot.photo_check_result import PhotoCheckFailed

    user = SimpleNamespace(allowed={"vacuum.a", "vacuum.b"})

    async def lookup(_user_id):
        if lookup_mock.await_count > 1:
            user.allowed.discard("vacuum.a")
        return user

    lookup_mock = AsyncMock(side_effect=lookup)
    hass = SimpleNamespace(data={}, auth=SimpleNamespace(async_get_user=lookup_mock))
    services = await _registered_services(hass)
    from homeassistant.core import Context

    call = ServiceCall(
        hass,
        DOMAIN,
        "run_photo_tour",
        {
            "entity_id": ["vacuum.a", "vacuum.b"],
            "stops": [{"viewpoint": "Stove", "look_around": 1}],
            "full_resolution": False,
            "skip_cooldown": False,
            "report_failures": True,
        },
        context=Context(user_id="synthetic-user"),
    )
    photo = {"photo_id": "p", "url": "/photo", "analysis": "private answer"}
    check = PhotoCheck([photo], [])

    async def run_tour(_hass, _entry, entity_id, *_args, **_kwargs):
        if entity_id == "vacuum.a" and partial:
            raise PhotoCheckFailed(HomeAssistantError("partial"), check)
        if entity_id == "vacuum.b" and revoked:
            user.allowed.discard("vacuum.a")
        return check

    tour = AsyncMock(side_effect=run_tour)
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.a", "vacuum.b"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            side_effect=lambda _hass, entity_id: SimpleNamespace(
                runtime_data=entity_id
            ),
        ),
        patch(f"{SERVICE}.check_photo_tour"),
        patch(f"{SERVICE}.async_run_photo_tour", tour),
        patch(
            f"{SERVICE}.user_may_read_photos",
            side_effect=lambda _h, u, e: e in u.allowed,
        ),
        patch(
            f"{SERVICE}.async_sign_path",
            side_effect=lambda _h, path, *_a, **_k: path + "?signed",
        ),
    ):
        response = await _registered_handler(services, "run_photo_tour")(call)
    assert lookup_mock.await_count == 1
    first = response["robots"][0]["photos"][0]
    if revoked:
        assert first == {"photo_id": "p"}
    else:
        assert first["url"] == "/photo?signed"
    assert response["robots"][1]["photos"][0]["url"] == "/photo?signed"


@pytest.mark.parametrize("user_exists", [False, True])
async def test_question_requires_photo_permission_before_movement(
    user_exists: bool,
) -> None:
    from homeassistant.core import Context

    user = SimpleNamespace() if user_exists else None
    hass = SimpleNamespace(
        data={}, auth=SimpleNamespace(async_get_user=AsyncMock(return_value=user))
    )
    services = await _registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "run_photo_tour",
        {"entity_id": ["vacuum.a"], "question": "What is visible?"},
        context=Context(user_id="synthetic-user"),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.a"],
        ),
        patch(
            "custom_components.matic_robot.service_context.entry_for_entity",
            return_value=SimpleNamespace(runtime_data="vacuum.a"),
        ),
        patch(f"{SERVICE}.user_may_read_photos", return_value=False) as may_read,
        patch(f"{SERVICE}.async_run_photo_tour") as tour,
        pytest.raises(Unauthorized),
    ):
        await _registered_handler(services, "run_photo_tour")(call)
    assert may_read.call_count == int(user_exists)
    tour.assert_not_awaited()
