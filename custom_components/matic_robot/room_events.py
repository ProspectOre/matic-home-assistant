"""Home Assistant room events shared by managed and recovered plan runs."""

from typing import Literal

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, ServiceCall

from .const import DOMAIN
from .plan_model import CleaningRoom

type RoomResult = Literal[
    "started",
    "completed",
    "skipped",
    "ended_unverified",
    "cancelled",
    "interrupted",
    "failed",
]


class RoomEvents:
    """Publish each room outcome with the service call that started its run."""

    __slots__ = ()

    hass: HomeAssistant
    call: ServiceCall
    entity_id: str
    run_id: str | None
    provenance: str

    @property
    def plan_id(self) -> str:
        return str(self.call.data["plan_id"])

    def announce(self, room: CleaningRoom, result: RoomResult, **fields: str) -> None:
        self.hass.bus.async_fire(
            f"{DOMAIN}_room_{result}",
            {
                ATTR_ENTITY_ID: self.entity_id,
                "plan_id": self.call.data["plan_id"],
                "room_id": room.room_id,
                "room": room.name,
                "cleaning_mode": room.cleaning_mode,
                "coverage_setting": room.coverage_setting,
                "run_id": self.run_id,
                "provenance": self.provenance,
                **fields,
            },
            context=self.call.context,
        )
