"""Map a floor, map on from a spot, find the map again and label rooms anew."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from .client import FloorPlan, MappingRefusedError, RobotBusyError
from .managed_run import validation_error
from .plan_model import plan_floor_token
from .robot_care import async_confirmed, busy_error
from .robot_controls import RobotControls

if TYPE_CHECKING:
    from . import MaticConfigEntry

type _Spot = tuple[str, tuple[float, float], str]


class MappingControls:
    """Map work for one robot, under the same leases as its other commands."""

    def __init__(
        self, hass: HomeAssistant, entry: MaticConfigEntry, entity_id: str
    ) -> None:
        self._runtime = entry.runtime_data
        self._session = entry.runtime_data.session
        self._mapping = entry.runtime_data.client.mapping
        self._robot = RobotControls(hass, entry, entity_id)

    async def async_start(self, spot: _Spot | None) -> None:
        """Map the floor the robot stands on, or map on from a tapped spot."""
        if spot is None:
            await self._async_drive(
                self._mapping.async_map_floor,
                validation_error(
                    "The robot is on a floor it has mapped", "mapping_floor_known"
                ),
            )
            return
        floor_plan = self._robot.current_floor_plan()
        floor_token = plan_floor_token(floor_plan)
        room, (x, y), map_key = spot

        def require_spot() -> None:
            self._robot.require_open_spot(
                self._robot.current_floor_plan(floor_token), room, (x, y), map_key
            )

        require_spot()
        posture = self._robot.posture_at(floor_plan, (x, y))

        async def send(require_current: Callable[[], None]) -> None:
            def check() -> None:
                require_current()
                require_spot()

            await self._mapping.async_map_from(floor_plan, posture, check)

        await self._async_drive(send, _floor_changed())
        self._session.visit.begin("spot")

    async def async_find_itself(self) -> None:
        """Let the robot look for its place on a map it saved."""
        await self._async_drive(
            self._mapping.async_find_itself,
            validation_error(
                "The robot knows which floor it is on", "mapping_place_known"
            ),
        )

    async def async_label_rooms(self) -> None:
        """Let the robot divide this floor into rooms again, unless it is busy."""
        serial_number = self._session.info.serial_number
        control = self._runtime.cleaning_plans.control
        # Another change to the map can't be told from this one.
        async with (
            self._runtime.map_edits,
            control.external_command(serial_number),
        ):
            floor_plan: FloorPlan = self._robot.current_floor_plan()
            await _async_send(
                self._mapping.async_label_rooms(floor_plan, self._require_no_plan),
                _floor_changed(),
            )
            await self._session.heartbeat.async_request_full_refresh()

    async def _async_drive(
        self,
        send: Callable[[Callable[[], None]], Awaitable[None]],
        refused: ServiceValidationError,
    ) -> None:
        """Send the robot off under the rules of the other navigation commands."""

        def check() -> None:
            self._robot.require_fence(fence)

        # Mapping never ends a plan, not even one whose robot waits at the dock.
        if self._plan_running():
            raise busy_error()
        admitted = await self._robot.async_admit_motion()
        async with (
            self._runtime.map_edits,
            self._robot.motion_lease(admitted) as fence,
        ):
            await _async_send(send(check), refused)
            await self._session.heartbeat.async_request_refresh()

    def _plan_running(self) -> bool:
        return self._runtime.cleaning_plans.control.has_managed_task(
            self._session.info.serial_number
        )

    def _require_no_plan(self) -> None:
        if self._plan_running():
            raise RobotBusyError("A plan is running")


def _floor_changed() -> ServiceValidationError:
    return validation_error("The robot is not on this floor", "mapping_floor_changed")


async def _async_send(
    command: Awaitable[None], refused: ServiceValidationError
) -> None:
    """Send one command, and say in Home Assistant's words why it failed."""

    async def send() -> None:
        try:
            await command
        except MappingRefusedError as err:
            raise refused from err

    await async_confirmed(send())
