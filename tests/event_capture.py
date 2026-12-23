"""Records of the Home Assistant events a test causes."""

from __future__ import annotations

from homeassistant.core import Event, HomeAssistant, callback


def record_events(hass: HomeAssistant, *names: str) -> list[Event]:
    """Return a list that collects the named events in the order they fire.

    Home Assistant runs a listener that is not a callback, such as
    ``list.append``, on worker threads, which can reorder two events.
    """
    events: list[Event] = []

    @callback
    def record(event: Event) -> None:
        events.append(event)

    for name in names:
        hass.bus.async_listen(name, record)
    return events
