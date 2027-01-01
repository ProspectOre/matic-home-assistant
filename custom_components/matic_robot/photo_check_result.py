"""What a photo check brought back, and why it missed a stop or ended early."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.translation import async_get_exception_message

from .client import RobotOperationalState


@dataclass(frozen=True, slots=True)
class MissedStop:
    """A stop that ended without its photos while the check went on."""

    stop: dict[str, Any]
    error: HomeAssistantError


@dataclass(frozen=True, slots=True)
class PhotoCheck:
    """The photos of a check, in order, and the stops it missed."""

    photos: list[dict[str, Any]]
    missed: list[MissedStop]
    # Whether the robot set out, and the last area it reached.
    set_out: bool = False
    area: str | None = None
    # Compare the fresh state before a clean with the one before preflight.
    start: RobotOperationalState | None = None
    # An earlier arrival need not be where a later drive ended.
    missed_arrival: bool = False


class PhotoCheckFailed(HomeAssistantError):
    """A check that ended early, with what it had already brought back."""

    def __init__(
        self, reason: HomeAssistantError, check: PhotoCheck, *, set_off: bool = True
    ) -> None:
        super().__init__(
            *reason.args,
            translation_domain=reason.translation_domain,
            translation_key=reason.translation_key,
            translation_placeholders=reason.translation_placeholders,
        )
        self.check = check
        # Whether it got as far as its first stop.
        self.set_off = set_off


def finished_event(
    entity_id: str,
    route: str | None,
    check: PhotoCheck,
    err: HomeAssistantError | None,
) -> dict[str, Any]:
    """What automations hear when a check ends. AI answers stay out of it."""
    return {
        ATTR_ENTITY_ID: entity_id,
        "route": route,
        "photos": [
            {k: v for k, v in photo.items() if not k.startswith("analysis")}
            for photo in check.photos
        ],
        "missed": [
            {**item.stop, "reason": item.error.translation_key} for item in check.missed
        ],
        "error": err.translation_key if err is not None else None,
    }


def failure_json(err: HomeAssistantError) -> dict[str, Any]:
    """The reason to branch on and the message to show."""
    message = (
        async_get_exception_message(
            err.translation_domain, err.translation_key, err.translation_placeholders
        )
        if err.translation_domain and err.translation_key
        else str(err)
    )
    return {"reason": err.translation_key, "message": message}


def missed_json(missed: list[MissedStop]) -> list[dict[str, Any]]:
    """The missed stops as a response or event names them."""
    return [{**item.stop, **failure_json(item.error)} for item in missed]
