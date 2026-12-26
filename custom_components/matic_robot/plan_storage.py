"""Private plan storage and its version check.

0.5.1 to 0.5.5 and 0.6 all write 1.13, so 0.6 has no version step. 0.5.0
wrote 1.12 and 0.4 wrote 1.5: those files are refused and left as saved.
"""

from __future__ import annotations

from typing import Any, override

from homeassistant.exceptions import HomeAssistantError

from .const import DOMAIN
from .raising_store import RaisingStore

STORAGE_VERSION = 1

STORAGE_MINOR_VERSION = 13

STORAGE_KEY = f"{DOMAIN}.plans"

STOP_FENCE_EXPIRES_AT = "stop_fence_expires_at"

STOP_FENCE_RUN_ID = "stop_fence_run_id"


class PlanStoreTooOldError(HomeAssistantError):
    """The plan file predates 1.13; a release before 0.5.1 saved it."""


class PlanRaisingStore(RaisingStore):
    """Report plan and schedule write failures using the plan translation."""

    @override
    def _write_error(self) -> HomeAssistantError:
        return HomeAssistantError(
            self.write_error_message,
            translation_domain=DOMAIN,
            translation_key="plan_state_unsaved",
        )


class CleaningPlanStore(PlanRaisingStore):
    """Private plan storage that reads 1.13 and refuses every other version."""

    write_error_message = "Cleaning plan state could not be saved"

    @override
    async def _async_migrate_func(
        self,
        old_major_version: int,
        old_minor_version: int,
        old_data: dict[str, Any],
    ) -> dict[str, Any]:
        """Refuse another version; raising keeps Home Assistant from saving it."""
        if old_major_version != STORAGE_VERSION:
            raise ValueError(f"unsupported plan storage version {old_major_version}")
        if old_minor_version > STORAGE_MINOR_VERSION:
            raise ValueError(
                f"unsupported plan storage minor version {old_minor_version}"
            )
        raise PlanStoreTooOldError(
            f"plan storage minor version {old_minor_version} is older than "
            f"{STORAGE_MINOR_VERSION}"
        )
