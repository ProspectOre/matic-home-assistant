"""Tests must record events in the order Home Assistant fires them."""

from __future__ import annotations

import re
from pathlib import Path

from homeassistant.core import HassJob, HassJobType

from tests.event_capture import record_events

LIST_LISTENER = re.compile(r"async_listen(?:_once)?\([^()]*\.append\b")


async def test_events_are_recorded_in_order_as_they_fire(hass) -> None:
    events = record_events(hass, "first", "second")

    hass.bus.async_fire("second")
    hass.bus.async_fire("first")

    # Nothing is awaited: the record is complete once the event has fired.
    assert [event.event_type for event in events] == ["second", "first"]


def test_no_test_listens_with_a_list() -> None:
    assert HassJob([].append).job_type is HassJobType.Executor
    found = [
        str(path)
        for path in Path(__file__).parent.rglob("*.py")
        if LIST_LISTENER.search(path.read_text(encoding="utf-8"))
    ]
    assert found == [], "Use tests.event_capture.record_events instead"
