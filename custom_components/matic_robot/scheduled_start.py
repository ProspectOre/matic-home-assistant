"""Outcomes of starting a plan on behalf of a schedule."""

from typing import Literal

from homeassistant.exceptions import HomeAssistantError

type DeferredReason = Literal["robot_busy", "robot_unavailable", "rooms_occupied"]


class ScheduledStartDeferred(HomeAssistantError):
    """The start was refused before sending and can be tried later."""

    def __init__(self, reason: DeferredReason) -> None:
        super().__init__(reason)
        self.reason = reason


class ScheduledStartEnded(HomeAssistantError):
    """The run ended before attempting its first command."""


class ScheduledStartUnconfirmed(HomeAssistantError):
    """A start may have reached the robot but was not confirmed."""
