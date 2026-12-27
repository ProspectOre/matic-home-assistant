"""Tell a saved plan from another one saved later under the same ID.

A plan's ID comes from its name, so a plan that is deleted and made again gets
the same one. A schedule therefore also remembers a private identity, which a
plan gets when it is first scheduled and keeps through every edit and rename.
Older versions leave it out when they save a plan, so one they saved again is
taken for another plan.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from .plan_model import SCHEDULE_IDENTITY

if TYPE_CHECKING:
    from .plan_repository import PlanRepository


def without_identity(plan: Mapping[str, Any]) -> dict[str, Any]:
    """Return a copy of a stored plan as everyone else sees it."""
    return {
        key: deepcopy(value) for key, value in plan.items() if key != SCHEDULE_IDENTITY
    }


def plan_identities(
    repository: PlanRepository, serial_number: str
) -> dict[str, str | None]:
    """Return every saved plan's identity by plan ID, if it has one."""
    plans = repository.robot(serial_number)["plans"]
    return {plan_id: plan.get(SCHEDULE_IDENTITY) for plan_id, plan in plans.items()}


async def async_identify_plan(
    repository: PlanRepository, serial_number: str, plan_id: str
) -> str | None:
    """Return a saved plan's identity, giving it one first if it has none."""

    def identify() -> str | None:
        plan = repository.robot(serial_number)["plans"].get(plan_id)
        return None if plan is None else plan.setdefault(SCHEDULE_IDENTITY, uuid4().hex)

    identity = plan_identities(repository, serial_number).get(plan_id)
    return identity or await repository.async_mutate_and_save(
        serial_number,
        identify,
        domain_locks=(repository.plan_write_lock(serial_number),),
    )
