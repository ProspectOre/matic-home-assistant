"""Matic Map's list of scheduled plans, and its edits of them."""

from __future__ import annotations

import json
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import plan_schedule_view as module
from custom_components.matic_robot.plan_catalog import _names
from custom_components.matic_robot.plan_schedules import (
    MAX_PLAN_SCHEDULES,
    LastStart,
    PlanSchedule,
    PlanSchedules,
)
from tests.test_schedule_edit_view import Request

TIMES = {"plan_id": "morning", "weekdays": ["monday", "friday"], "minute": 480}


@pytest.fixture
def api(hass):
    request = Request(hass_user=SimpleNamespace(is_admin=True))
    request.app = {KEY_HASS: hass}
    plans = {"morning": {"name": "Morning"}, "evening": {"name": "Evening"}}
    runtime = SimpleNamespace(
        plan_schedules=PlanSchedules(hass, "e"),
        session=SimpleNamespace(info=SimpleNamespace(serial_number="s"), hass=hass),
        cleaning_plans=SimpleNamespace(
            catalog=SimpleNamespace(
                plans=lambda _serial: plans, plan_names=lambda _serial: _names(plans)
            ),
            repository=object(),
        ),
    )

    async def call(method: str, body: object = None) -> tuple[int, dict]:
        request.body = body
        answer = await getattr(module.MaticPlanSchedulesView(), method)(request, "e")
        assert "no-store" in answer.headers["Cache-Control"]
        return answer.status, json.loads(answer.body) if answer.body else {}

    async def identify(_repository: object, _serial: str, plan_id: str) -> str:
        return f"which {plan_id}"

    with (
        patch.object(module, "runtime_for_entry", return_value=runtime) as lookup,
        patch.object(module, "async_identify_plan", identify),
    ):
        yield SimpleNamespace(
            call=call, request=request, runtime=runtime, plans=plans, lookup=lookup
        )


async def test_adds_changes_switches_and_removes(hass, api) -> None:
    assert await api.call("post", TIMES) == (204, {})
    status, listed = await api.call("get")
    assert status == 200
    assert listed["plans"] == [
        {"id": "morning", "name": "Morning"},
        {"id": "evening", "name": "Evening"},
    ]
    (row,) = listed["schedules"]
    key = {"id": row["id"], "revision": row["revision"]}
    assert row == {
        **TIMES,
        **key,
        "name": "Morning",
        "plan_enabled": True,
        "enabled": True,
        "timezone": hass.config.time_zone,
        "waiting": None,
        "last": None,
    }

    assert await api.call("put", {**key, "enabled": False}) == (204, {})
    key["revision"] = (await api.call("get"))[1]["schedules"][0]["revision"]
    assert await api.call(
        "put", {**key, "plan_id": "evening", "weekdays": ["sunday"], "minute": 0}
    ) == (204, {})
    (row,) = (await api.call("get"))[1]["schedules"]
    assert (row["name"], row["weekdays"], row["minute"], row["enabled"]) == (
        "Evening",
        ["sunday"],
        0,
        False,
    )

    key["revision"] = row["revision"]
    assert await api.call("delete", key) == (204, {})
    assert (await api.call("get"))[1]["schedules"] == []
    assert await api.call("delete", key) == (409, {"error": "schedule_changed"})


async def test_shows_what_a_start_waits_for_and_the_last_one(api) -> None:
    now = dt_util.utcnow()
    schedules = api.runtime.plan_schedules
    every_day = tuple(module.WEEKDAY_NUMBERS)
    local = dt_util.as_local(now)
    due = PlanSchedule(
        "s",
        "morning",
        every_day,
        local.hour * 60 + local.minute,
        True,
        now - timedelta(days=1),
        LastStart(now, "skipped", "robot_busy"),
    )
    await schedules.async_put(due)
    await schedules.async_wait(due, due.due_at(now), "robot_unavailable")
    (row,) = (await api.call("get"))[1]["schedules"]
    assert row["waiting"] == "robot_unavailable"
    assert row["last"] == {
        "at": now.isoformat(),
        "result": "skipped",
        "reason": "robot_busy",
    }
    # An edit is for the next time, so nothing waits any more.
    await schedules.async_set_enabled(schedules.get("s"), True)
    assert (await api.call("get"))[1]["schedules"][0]["waiting"] is None
    # A plan saved without a name goes by its ID.
    api.plans["morning"] = {}
    assert (await api.call("get"))[1]["schedules"][0]["name"] == "morning"
    # Until its schedules go, a deleted plan's are left out.
    del api.plans["morning"]
    assert (await api.call("get"))[1]["schedules"] == []


@pytest.mark.parametrize(
    ("method", "body"),
    [
        ("post", None),
        ("post", {**TIMES, "weekdays": []}),
        ("post", {**TIMES, "weekdays": ["monday", "monday"]}),
        ("post", {**TIMES, "weekdays": ["someday"]}),
        ("post", {**TIMES, "minute": 1440}),
        ("post", {**TIMES, "minute": "480"}),
        ("post", {**TIMES, "plan_id": "deleted"}),
        ("put", TIMES),
        ("put", {"id": "s"}),
        ("put", {"id": "s", "enabled": 1}),
        ("delete", {}),
        ("delete", {"id": "s"}),
        ("put", {"id": "s", "enabled": False}),
    ],
)
async def test_refuses_a_malformed_edit(api, method, body) -> None:
    assert await api.call(method, body) == (400, {"error": "invalid_request"})
    assert api.runtime.plan_schedules.all == ()


async def test_refuses_more_than_it_keeps(api) -> None:
    for minute in range(MAX_PLAN_SCHEDULES):
        assert (await api.call("post", {**TIMES, "minute": minute}))[0] == 204
    assert await api.call("post", TIMES) == (409, {"error": "schedule_limit"})


async def test_needs_a_robot_and_an_administrator(api) -> None:
    api.lookup.return_value = None
    assert await api.call("get") == (404, {"error": "robot_not_found"})
    assert await api.call("post", TIMES) == (404, {"error": "robot_not_found"})
    api.request["hass_user"].is_admin = False
    for method in ("get", "post", "put", "delete"):
        with pytest.raises(Unauthorized):
            await api.call(method, TIMES)


@pytest.mark.parametrize(
    ("method", "fields"),
    [
        ("put", {"enabled": True}),
        ("put", TIMES),
        ("delete", {}),
    ],
)
async def test_an_old_tab_cannot_edit_a_retargeted_schedule(
    api, method, fields
) -> None:
    await api.call("post", TIMES)
    (row,) = (await api.call("get"))[1]["schedules"]
    stale = {"id": row["id"], "revision": row["revision"]}
    assert await api.call("put", {**stale, **TIMES, "plan_id": "evening"}) == (204, {})
    assert await api.call(method, {**stale, **fields}) == (
        409,
        {"error": "schedule_changed"},
    )
    (current,) = (await api.call("get"))[1]["schedules"]
    assert current["plan_id"] == "evening"
    assert current["revision"] != row["revision"]


@pytest.mark.parametrize(
    "change", [{"weekdays": ["monday"]}, {"minute": 481}, {"enabled": False}]
)
async def test_a_revision_covers_the_switch_and_weekly_time(api, change) -> None:
    await api.call("post", TIMES)
    (row,) = (await api.call("get"))[1]["schedules"]
    key = {"id": row["id"], "revision": row["revision"]}
    fields = change if "enabled" in change else {**TIMES, **change}
    assert await api.call("put", {**key, **fields}) == (204, {})
    assert await api.call("delete", key) == (409, {"error": "schedule_changed"})
