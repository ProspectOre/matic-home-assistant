"""A zone's number passes to another zone just before that one is removed."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any
from unittest.mock import patch

import pytest

from .plan_run import PlanRun
from .sim_map_edits import EditableRobot, square
from .test_zone_edits import (
    STUDY,
    Answer,
    _read_zones,
    ask,
    quick_readback,
    region_token,
    robot,
)

__all__ = ["ask", "quick_readback", "robot"]
pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")


@pytest.mark.parametrize("kind", ["another shape", "gone", "unreadable"])
async def test_the_number_is_read_again_before_a_removal(
    plan: PlanRun,
    robot: EditableRobot,
    ask: Callable[..., Awaitable[Answer]],
    kind: str,
) -> None:
    robot.add_zone(square(*STUDY, 0.2), 1)
    (shown,) = await _read_zones(plan, 1)
    client = type(plan.entry.runtime_data.client)
    read_state = client.async_get_state

    async def change_zone_then_read(self: Any) -> Any:
        """The last thing Home Assistant reads after it has compared the zones."""
        robot.set_collection("zones", [])
        if kind == "another shape":
            robot.add_zone(square(*STUDY, 0.4), 1)
        elif kind == "unreadable":
            robot.set_collection("zones", [(b"\xff", b"\xff")])
        return await read_state(self)

    with patch.object(client, "async_get_state", change_zone_then_read):
        assert await ask(remove=region_token(shown)) == (409, "zone_changed")
    assert robot.received("nogo_command") == []
