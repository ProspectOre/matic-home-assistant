"""What a Home Assistant user who is not an administrator can reach.

Matic Map opens for every user. Its household view reads the live map, the
robot's position and Home Assistant states, and acts through Home Assistant
actions. Every other integration data view and every workspace command still
requires an administrator.
"""

from __future__ import annotations

import re
from http import HTTPStatus
from unittest.mock import patch

import pytest
from homeassistant.auth.models import Group
from homeassistant.components import frontend as ha_frontend
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import CLIENT_ID, MockConfigEntry
from pytest_homeassistant_custom_component.typing import (
    ClientSessionGenerator,
    WebSocketGenerator,
)

from custom_components.matic_robot.const import DOMAIN, MATIC_MAP_URL_PATH
from custom_components.matic_robot.frontend import DATA_SLAM_SCENE_VIEW
from custom_components.matic_robot.scene_encoding import SCENE_PAGE_ID_BYTES
from custom_components.matic_robot.slam_scene import MANIFEST_CONTENT_TYPE
from custom_components.matic_robot.workspace_schema import HouseholdMap
from custom_components.matic_robot.workspace_socket import (
    COMMAND_SNAPSHOT,
    PROTOCOL_VERSION,
)

pytestmark = pytest.mark.usefixtures("frontend")

VACUUM = "vacuum.simulated_matic"
# Saved photos open for anyone who may read the Latest photo image.
# The live map opens for anyone who may read the Map camera.
SIGNED_IN_PATHS = re.compile(rf"^/api/{DOMAIN}/(photo|household_map|slam_scene)/")
ROOM_MAP_ATTRIBUTES = {
    "matic_entry_id",
    "map_floor_coherent",
    "map_session_verified",
    "robot_location_source",
    "source",
}


async def _household_token(hass: HomeAssistant) -> str:
    user = await hass.auth.async_create_user("Household", group_ids=["system-users"])
    assert not user.is_admin
    refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)
    return hass.auth.async_create_access_token(refresh)


def _room_map(hass: HomeAssistant, entry_id: str) -> str:
    (entity_id,) = (
        state.entity_id
        for state in hass.states.async_all("camera")
        if state.attributes.get("matic_entry_id") == entry_id
        and state.attributes.get("source") == "local_room_map"
    )
    return entity_id


async def test_a_household_user_opens_the_panel_but_no_data_view(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_client: ClientSessionGenerator,
) -> None:
    assert hass.data[ha_frontend.DATA_PANELS][MATIC_MAP_URL_PATH].require_admin is False
    household = await hass_client(await _household_token(hass))
    administrator = await hass_client()
    routes = [
        route
        for route in hass.http.app.router.routes()
        if route.method not in {"HEAD", "OPTIONS"}
        and (path := route.resource.canonical if route.resource else "").startswith(
            f"/api/{DOMAIN}/"
        )
        and not SIGNED_IN_PATHS.match(path)
    ]
    assert len({route.resource.canonical for route in routes}) == 32
    for route in routes:
        path = re.sub(r"\{[^}]+\}", loaded_entry.entry_id, route.resource.canonical)
        response = await household.request(route.method, path)
        assert response.status == HTTPStatus.UNAUTHORIZED, (route.method, path)
    # The same catalog answers an administrator, so the refusals above are
    # about the user, not a missing route.
    response = await administrator.get(f"/api/{DOMAIN}/slam_entries")
    assert response.status == HTTPStatus.OK

    response = await administrator.get(
        f"/api/{DOMAIN}/motion_status/{loaded_entry.entry_id}"
    )
    assert response.status == HTTPStatus.OK
    assert await response.json() == {
        "quiet": True,
        "answered": True,
        "working": None,
    }
    assert "no-store" in response.headers["Cache-Control"]


async def test_a_household_user_sees_only_the_room_map_camera(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    camera = _room_map(hass, loaded_entry.entry_id)
    state = hass.states.get(camera)
    assert state is not None
    picture = state.attributes["entity_picture"]
    assert set(state.attributes) - {
        "access_token",
        "entity_picture",
        "friendly_name",
        "supported_features",
    } == (ROOM_MAP_ATTRIBUTES)
    # The 3D photo map is off by default, so it is not a state anyone reads.
    assert not [
        other
        for other in hass.states.async_all("camera")
        if other.attributes.get("source") == "local_robot_slam"
    ]

    household = await hass_client(await _household_token(hass))
    response = await household.get(f"/api/camera_proxy/{camera}")
    assert response.status == HTTPStatus.OK
    assert response.content_type == "image/png"

    anonymous = await hass_client_no_auth()
    assert (await anonymous.get(f"/api/camera_proxy/{camera}")).status == (
        HTTPStatus.FORBIDDEN
    )
    # The household view loads the picture Home Assistant signed for this state.
    signed = await anonymous.get(f"{picture}&width=512&height=512&time=1")
    assert signed.status == HTTPStatus.OK


def _map_paths(entry_id: str) -> tuple[str, str, str]:
    """Return the paths that together draw the live map."""
    scene = f"/api/{DOMAIN}/slam_scene/{entry_id}"
    return (
        f"/api/{DOMAIN}/household_map/{entry_id}",
        scene,
        f"{scene}/pages?ids={'00' * SCENE_PAGE_ID_BYTES}",
    )


async def test_a_household_user_reads_the_live_map(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    path, scene, _pages = _map_paths(loaded_entry.entry_id)
    household = await hass_client(await _household_token(hass))
    administrator = await hass_client()

    response = await household.get(path)
    assert response.status == HTTPStatus.OK
    assert "no-store" in response.headers["Cache-Control"]
    payload = await response.json()
    # Nothing here describes plans, saved maps or the robot's work.
    assert set(payload) == set(HouseholdMap.__annotations__)
    assert payload["scene_url"] == scene
    assert payload["map_floor_coherent"] is True
    assert payload["map_session_verified"] is True
    assert payload["pose"]["map_session_key"] == payload["map_session_key"]
    catalog = await (await administrator.get(f"/api/{DOMAIN}/slam_entries")).json()
    (row,) = catalog["entries"]
    # The simulated robot keeps mapping, so the revisions move between reads.
    moving = {"map_revision", "scene_revision", "pose"}
    assert {key: row[key] for key in payload.keys() - moving} == {
        key: payload[key] for key in payload.keys() - moving
    }

    # The scene, 3D photo included, is the one an administrator reads.
    manifest = await household.get(scene)
    assert manifest.status == HTTPStatus.OK
    assert manifest.content_type == MANIFEST_CONTENT_TYPE
    assert (await manifest.read()).startswith(b"MATICMF\0")
    view = hass.data[DATA_SLAM_SCENE_VIEW]
    page_id = next(iter(view._cache[loaded_entry.entry_id].encoded.by_address))
    pages = f"{scene}/pages?ids={page_id.hex()}"
    points = await household.get(pages)
    assert points.status == HTTPStatus.OK
    assert await points.read() == await (await administrator.get(pages)).read()

    anonymous = await hass_client_no_auth()
    for private in (path, scene, pages):
        assert (await anonymous.get(private)).status == HTTPStatus.UNAUTHORIZED
    unknown = await household.get(f"/api/{DOMAIN}/household_map/unknown")
    assert unknown.status == HTTPStatus.NOT_FOUND


async def test_the_live_map_follows_the_map_camera(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_client: ClientSessionGenerator,
) -> None:
    paths = _map_paths(loaded_entry.entry_id)
    registry = er.async_get(hass)
    camera = _room_map(hass, loaded_entry.entry_id)

    async def answers(token: str | None = None) -> list[int]:
        client = await hass_client(token) if token else await hass_client()
        return [(await client.get(path)).status for path in paths]

    # A user whose permissions leave out the camera is refused the map too.
    group = Group(
        name="Vacuum only", policy={"entities": {"domains": {"vacuum": True}}}
    )
    user = await hass.auth.async_create_user("Limited")
    user.groups = [group]
    user.invalidate_cache()
    refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)
    limited = hass.auth.async_create_access_token(refresh)
    # A refusal is not a failed sign-in, which Home Assistant would count
    # towards banning the address.
    with patch("homeassistant.components.http.ban.process_wrong_login") as wrong_login:
        assert await answers(limited) == [HTTPStatus.FORBIDDEN] * 3
    wrong_login.assert_not_called()

    # An administrator who disables or removes the camera closes the map to
    # everyone else. The unknown page is the 404: that request was let in.
    household = await _household_token(hass)
    let_in = [HTTPStatus.OK, HTTPStatus.OK, HTTPStatus.NOT_FOUND]
    assert await answers(household) == let_in
    registry.async_update_entity(camera, disabled_by=er.RegistryEntryDisabler.USER)
    assert await answers(household) == [HTTPStatus.FORBIDDEN] * 3
    assert await answers() == let_in
    registry.async_remove(camera)
    assert await answers(household) == [HTTPStatus.FORBIDDEN] * 3


async def test_the_household_map_says_when_its_floor_is_not_current(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_client: ClientSessionGenerator,
) -> None:
    path, _scene, _pages = _map_paths(loaded_entry.entry_id)
    household = await hass_client(await _household_token(hass))
    slam_map = loaded_entry.runtime_data.slam_map
    with patch.object(slam_map, "floor_plan_is_current", return_value=False):
        payload = await (await household.get(path)).json()
    assert payload["map_floor_coherent"] is False
    assert payload["pose"]["position"] is None


async def test_a_household_user_acts_only_through_home_assistant_actions(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    ws = await hass_ws_client(hass, await _household_token(hass))

    await ws.send_json_auto_id(
        {
            "type": COMMAND_SNAPSHOT,
            "version": PROTOCOL_VERSION,
            "entry_id": loaded_entry.entry_id,
        }
    )
    reply = await ws.receive_json()
    assert not reply["success"], reply
    assert reply["error"]["code"] == "unauthorized", reply

    # Previewing rooms is for administrators; stopping is not.
    await ws.send_json_auto_id(
        {
            "type": "call_service",
            "domain": DOMAIN,
            "service": "preview_room_sequence",
            "service_data": {"rooms": [{"room": "kitchen"}]},
            "target": {"entity_id": VACUUM},
            "return_response": True,
        }
    )
    reply = await ws.receive_json()
    assert not reply["success"], reply
    # Core reports a refusal inside an entity action as this error.
    assert reply["error"] == {"code": "home_assistant_error", "message": "Unauthorized"}

    await ws.send_json_auto_id(
        {
            "type": "call_service",
            "domain": DOMAIN,
            "service": "stop_intelligent_cleaning",
            "service_data": {"include_unmanaged": True},
            "target": {"entity_id": VACUUM},
        }
    )
    reply = await ws.receive_json()
    assert reply["success"], reply
