"""Synthetic stop owner, robot and command lease."""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot.stop_return import (
    async_dock_when_stop_settles,
)

ENTITY = "vacuum.matic"


def stop_manager(pending: bool = True) -> SimpleNamespace:
    manager = SimpleNamespace(
        control=SimpleNamespace(
            stop_pending=MagicMock(return_value=pending),
            stop_fence_token=MagicMock(return_value=None),
            async_clear_stop_pending_if_token=AsyncMock(return_value=True),
            register_reconciliation_task=MagicMock(),
            command_admission_open=MagicMock(return_value=True),
            command_lock=MagicMock(side_effect=lambda _serial: asyncio.Lock()),
        )
    )
    manager.control.external_command = MagicMock(
        side_effect=lambda serial: stop_command_context(manager, serial)
    )
    return manager


@asynccontextmanager
async def stop_command_context(manager: SimpleNamespace, serial_number: str):
    async with manager.control.command_lock(serial_number):
        if not manager.control.command_admission_open(serial_number):
            raise HomeAssistantError("Matic commands are unavailable during unload")
        yield


def stop_client(session: object = False) -> SimpleNamespace:
    reader = (
        AsyncMock(side_effect=session)
        if isinstance(session, list)
        else AsyncMock(return_value=session)
    )
    return SimpleNamespace(
        async_get_active_cleaning_session_state=reader,
        async_get_state=AsyncMock(
            return_value=SimpleNamespace(
                returning=False,
                cleaning=False,
                paused=False,
                charging=False,
                charging_idle=False,
                error_codes=(),
            )
        ),
        async_send_user_command=AsyncMock(),
    )


async def settle_stop(hass, client, manager, refresh=None) -> bool:
    return await async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh or AsyncMock(),
        manager=manager,
        serial_number="serial",
        entity_id=ENTITY,
    )
