"""Matic Map's list of viewpoints and photo albums."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import photo_gallery_view
from custom_components.matic_robot.photo_gallery_view import MaticPhotoGalleryView
from custom_components.matic_robot.photo_records import (
    CheckShot,
    CleanPhoto,
    PhotoPlace,
    PhotoRecord,
    PhotoSource,
)
from custom_components.matic_robot.photo_routes import (
    PhotoRoute,
    RouteSpot,
    RouteStop,
)
from custom_components.matic_robot.viewpoints import Viewpoint

START = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
STOVE = Viewpoint("vp-1", "Stove", 7, 1.5, 2.0, 0.5, "kitchen")
ROUND = PhotoRoute(
    "r-1",
    "Morning check",
    7,
    (
        RouteStop("Stove", "kitchen", viewpoint_id="vp-1", look_around=2),
        RouteStop("Study", "study", spot=RouteSpot(3.0, 1.0, 0.5)),
    ),
)


def _record(number: int, album: str, place: PhotoPlace) -> PhotoRecord:
    return PhotoRecord(
        f"photo-{number}",
        START + timedelta(minutes=number),
        album,
        PhotoSource.HOME_ASSISTANT,
        10,
        "0" * 64,
        True,
        place,
        starred=number == 1,
        check=CheckShot("Stove", 0, 1, "Morning check", "r-1") if number == 2 else None,
        clean=CleanPhoto("run-1", "before", "kitchen") if number == 2 else None,
    )


RECORDS = (
    _record(1, "manual", PhotoPlace("the Kitchen", 1.5, 2.0, 0.5, 7)),
    _record(2, "tour-a", PhotoPlace(None)),
    _record(3, "manual", PhotoPlace("Study", 3.0, 1.0, None, 7)),
)


def _photo(number: int, album_place: dict, *, starred: bool = False) -> dict:
    return {
        "photo_id": f"photo-{number}",
        "captured_at": (START + timedelta(minutes=number)).isoformat(),
        "source": "home_assistant",
        "starred": starred,
        "check": None,
        "clean": None,
        **album_place,
        "url": f"/api/matic_robot/photo/e/photo-{number}",
        "preview_url": f"/api/matic_robot/photo/e/preview/photo-{number}",
    }


GALLERY = {
    "map": None,
    "viewpoints": [
        {
            "viewpoint_id": "vp-1",
            "name": "Stove",
            "mission_id": 7,
            "x": 1.5,
            "y": 2.0,
            "heading": 0.5,
            "room_id": "kitchen",
        }
    ],
    "routes": [
        {
            "route_id": "r-1",
            "name": "Morning check",
            "mission_id": 7,
            "stops": [
                {
                    "label": "Stove",
                    "room_id": "kitchen",
                    "viewpoint_id": "vp-1",
                    "spot": None,
                    "look_around": 2,
                },
                {
                    "label": "Study",
                    "room_id": "study",
                    "viewpoint_id": None,
                    "spot": {"x": 3.0, "y": 1.0, "heading": 0.5},
                    "look_around": 1,
                },
            ],
        }
    ],
    "albums": [
        {
            "album": "manual",
            "photos": [
                _photo(
                    3,
                    {
                        "area": "Study",
                        "pose": {"x": 3.0, "y": 1.0, "heading": None, "mission_id": 7},
                    },
                ),
                _photo(
                    1,
                    {
                        "area": "Kitchen",
                        "pose": {"x": 1.5, "y": 2.0, "heading": 0.5, "mission_id": 7},
                    },
                    starred=True,
                ),
            ],
        },
        {
            "album": "tour-a",
            "photos": [
                _photo(
                    2,
                    {
                        "area": None,
                        "pose": None,
                        "check": {
                            "stop": "Stove",
                            "index": 0,
                            "turn": 1,
                            "route": "Morning check",
                            "route_id": "r-1",
                        },
                        "clean": {
                            "run_id": "run-1",
                            "moment": "before",
                            "room_id": "kitchen",
                        },
                    },
                )
            ],
        },
    ],
}


@pytest.fixture(autouse=True)
def _no_current_map():
    with patch.object(photo_gallery_view, "map_session_key", return_value=None):
        yield


class _Request(dict):
    def __init__(self, **values: object) -> None:
        super().__init__(values)
        self.app = {KEY_HASS: object()}


async def test_lists_viewpoints_and_albums_newest_first() -> None:
    runtime = SimpleNamespace(
        photos=SimpleNamespace(records=RECORDS),
        viewpoints=SimpleNamespace(all=(STOVE,)),
        photo_routes=SimpleNamespace(all=(ROUND,)),
        slam_map=SimpleNamespace(mission_identity=None),
    )
    request = _Request(hass_user=SimpleNamespace(is_admin=True))
    with patch.object(photo_gallery_view, "runtime_for_entry", return_value=runtime):
        response = await MaticPhotoGalleryView().get(request, "e")

    assert json.loads(response.body) == GALLERY
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"


async def test_lists_only_the_newest_photos() -> None:
    runtime = SimpleNamespace(
        photos=SimpleNamespace(records=RECORDS),
        viewpoints=SimpleNamespace(all=()),
        photo_routes=SimpleNamespace(all=()),
        slam_map=SimpleNamespace(mission_identity=None),
    )
    request = _Request(hass_user=SimpleNamespace(is_admin=True))
    with (
        patch.object(photo_gallery_view, "runtime_for_entry", return_value=runtime),
        patch.object(photo_gallery_view, "GALLERY_MAX_PHOTOS", 2),
    ):
        response = await MaticPhotoGalleryView().get(request, "e")

    albums = json.loads(response.body)["albums"]
    assert [[photo["photo_id"] for photo in album["photos"]] for album in albums] == [
        ["photo-3"],
        ["photo-2"],
    ]


async def test_names_the_map_matic_map_shows() -> None:
    runtime = SimpleNamespace(
        photos=SimpleNamespace(records=()),
        viewpoints=SimpleNamespace(all=()),
        photo_routes=SimpleNamespace(all=()),
        slam_map=SimpleNamespace(mission_identity=SimpleNamespace(mission_id=7)),
    )
    request = _Request(hass_user=SimpleNamespace(is_admin=True))
    with (
        patch.object(photo_gallery_view, "runtime_for_entry", return_value=runtime),
        patch.object(photo_gallery_view, "map_session_key", return_value="a" * 64),
    ):
        response = await MaticPhotoGalleryView().get(request, "e")

    assert json.loads(response.body)["map"] == {
        "map_session_key": "a" * 64,
        "mission_id": 7,
    }


async def test_only_an_administrator_reads_the_gallery() -> None:
    request = _Request(hass_user=SimpleNamespace(is_admin=False))
    with pytest.raises(Unauthorized):
        await MaticPhotoGalleryView().get(request, "e")


async def test_an_unloaded_robot_has_no_gallery() -> None:
    request = _Request(hass_user=SimpleNamespace(is_admin=True))
    with patch.object(photo_gallery_view, "runtime_for_entry", return_value=None):
        response = await MaticPhotoGalleryView().get(request, "e")

    assert response.status == 404
    assert MaticPhotoGalleryView.requires_auth is True
