"""What a Home Assistant user who is not an administrator can reach.

Matic Map opens for every user. Its household view reads the room map camera
and Home Assistant states, and acts through Home Assistant actions. Every
integration data view and workspace command still requires an administrator.
"""

from __future__ import annotations

import re
from http import HTTPStatus

import pytest
from homeassistant.components import frontend as ha_frontend
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import CLIENT_ID, MockConfigEntry
from pytest_homeassistant_custom_component.typing import (
    ClientSessionGenerator,
    WebSocketGenerator,
)

from custom_components.matic_robot.const import DOMAIN, MATIC_MAP_URL_PATH
from custom_components.matic_robot.workspace_socket import (
    COMMAND_SNAPSHOT,
    PROTOCOL_VERSION,
)

pytestmark = pytest.mark.usefixtures("frontend")

VACUUM = "vacuum.simulated_matic"
# Photo links in notifications open for any signed-in user, as before.
SIGNED_IN_PATHS = re.compile(rf"^/api/{DOMAIN}/photo/")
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
    assert len({route.resource.canonical for route in routes}) == 25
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
    assert await response.json() == {"quiet": True}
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
