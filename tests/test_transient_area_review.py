"""Admission and expiry rules for unsaved area reviews."""

import json
from dataclasses import replace
from http import HTTPStatus
from time import monotonic
from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.area_views import (
    MaticAreaReviewView,
    _area_review_floor_token,
)
from tests.test_slam_scene import _entry, _hass, _json_request, _runtime


def _review_body(name: str = "Desk", floor_token: str = "") -> dict[str, object]:
    return {
        "name": name,
        "floor_token": floor_token,
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }


def _review_request(runtime, body: object | None = None):
    runtime.cleaning_plans.transient_area_reviews = {}
    hass = _hass(_entry(runtime))
    payload = _review_body() if body is None else body
    if isinstance(payload, dict) and not payload.get("floor_token"):
        payload = {
            **payload,
            "floor_token": _area_review_floor_token(runtime.session.floor.value),
        }
    request = _json_request(hass, "POST", payload)
    request["hass_user"].id = "alice"
    return hass, request


async def test_area_review_rejects_declared_oversize_before_runtime_lookup(monkeypatch):
    runtime = _runtime()
    hass, request = _review_request(runtime)
    request = _json_request(
        hass,
        "POST",
        _review_body(floor_token=_area_review_floor_token(runtime.session.floor.value)),
        content_length=131_073,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: pytest.fail("oversize requests must stop before runtime lookup"),
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE


async def test_area_review_rejects_oversize_body_after_read():
    runtime = _runtime()
    request = _json_request(
        _hass(_entry(runtime)),
        "POST",
        "x" * 131_073,
        content_length=1,
    )
    request["hass_user"].id = "alice"

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE


async def test_area_review_returns_not_found_without_runtime(monkeypatch):
    _hass_value, request = _review_request(_runtime())
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: None,
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.NOT_FOUND


async def test_area_review_requires_admin_before_reading_or_issuing_reference():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    request["hass_user"].is_admin = False
    request.read = AsyncMock()

    with pytest.raises(Unauthorized):
        await MaticAreaReviewView().post(request, "entry")

    request.read.assert_not_awaited()
    assert runtime.cleaning_plans.transient_area_reviews == {}


@pytest.mark.parametrize(
    "unavailable",
    ("no_floor", "no_rooms", "no_identity", "stale_floor"),
)
async def test_area_review_requires_a_current_nonempty_map(unavailable):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    if unavailable == "no_floor":
        runtime.session.floor.value = None
    elif unavailable == "no_rooms":
        runtime.session.floor.value = replace(
            runtime.session.floor.value,
            rooms=(),
        )
    elif unavailable == "no_identity":
        runtime.slam_map.mission_identity = None
    else:
        runtime.slam_map.floor_plan_is_current.side_effect = None
        runtime.slam_map.floor_plan_is_current.return_value = False

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT


async def test_area_review_rejects_geometry_from_a_different_floor():
    runtime = _runtime()
    original_floor = runtime.session.floor.value
    body = _review_body(floor_token=_area_review_floor_token(original_floor))
    room = original_floor.rooms[0]
    runtime.session.floor.value = replace(
        original_floor,
        rooms=(
            replace(
                room,
                boundary=tuple((x + 0.1, y) for x, y in room.boundary),
            ),
            *original_floor.rooms[1:],
        ),
    )
    _hass_value, request = _review_request(runtime, body)

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rejects_floor_change_during_geometry_validation():
    runtime = _runtime()
    hass, request = _review_request(runtime)
    floor_plan = runtime.session.floor.value
    calls = 0

    def bind_then_change_floor(target):
        nonlocal calls
        result = target()
        calls += 1
        if calls == 2:
            runtime.session.floor.value = replace(
                floor_plan,
                partition_protocol_id="replacement-partition",
                partition_id_wire=b"replacement-partition",
            )
        return result

    hass.async_add_executor_job.side_effect = bind_then_change_floor

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_returns_bad_request_for_invalid_json():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    request._read_bytes = b"{"

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST


async def test_area_review_requires_the_catalog_floor_token():
    runtime = _runtime()
    runtime.cleaning_plans.transient_area_reviews = {}
    request = _json_request(_hass(_entry(runtime)), "POST", _review_body())
    request["hass_user"].id = "alice"

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rejects_invalid_area_geometry():
    runtime = _runtime()
    body = _review_body()
    body["circles"] = [{"x": 2.0, "y": 2.0, "radius": 0.2}]
    _hass_value, request = _review_request(runtime, body)

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST
    assert runtime.cleaning_plans.transient_area_reviews == {}


@pytest.mark.parametrize(
    "body",
    (
        ["not", "an", "object"],
        _review_body("   "),
        _review_body("D" * 129),
        {**_review_body(), "cleaning_mode": "unknown"},
        {key: value for key, value in _review_body().items() if key != "circles"},
    ),
)
async def test_area_review_rejects_invalid_fields(body):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime, body)

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rechecks_map_identity_after_geometry_validation():
    runtime = _runtime()
    hass, request = _review_request(runtime)

    def bind_then_change_map(target):
        result = target()
        runtime.slam_map.mission_identity = None
        return result

    hass.async_add_executor_job.side_effect = bind_then_change_map

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rechecks_runtime_after_geometry_validation(monkeypatch):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    replacement = _runtime()
    runtimes = iter((runtime, replacement))
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: next(runtimes),
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_removes_expired_references_before_issuing_a_new_one():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    runtime.cleaning_plans.transient_area_reviews = {
        "expired": {"expires_at": 0.0},
        "active": {"expires_at": float("inf")},
    }

    response = await MaticAreaReviewView().post(request, "entry")
    result = json.loads(response.body)

    assert response.status == HTTPStatus.OK
    assert "expired" not in runtime.cleaning_plans.transient_area_reviews
    assert "active" in runtime.cleaning_plans.transient_area_reviews
    assert result["area_ref"] in runtime.cleaning_plans.transient_area_reviews


async def test_area_review_evicts_the_earliest_expiry_at_capacity():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    now = monotonic() + 60
    runtime.cleaning_plans.transient_area_reviews = {
        f"active-{index}": {"expires_at": now + index} for index in range(256)
    }

    response = await MaticAreaReviewView().post(request, "entry")
    result = json.loads(response.body)
    reviews = runtime.cleaning_plans.transient_area_reviews

    assert response.status == HTTPStatus.OK
    assert len(reviews) == 256
    assert "active-0" not in reviews
    assert result["area_ref"] in reviews
