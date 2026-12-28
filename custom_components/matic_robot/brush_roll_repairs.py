"""Repairs for what the robot asks about its brush roll, answered from there.

The robot asks to have the brush roll cleaned, and asks how dirty it was: whether
the reminder came just right, too late or too soon.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.repairs import RepairsFlow, RepairsFlowResult
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir

from .client import BrushRollAnswer, BrushRollPrompt, MaticError
from .const import DOMAIN
from .repair_placeholders import repair_placeholders

if TYPE_CHECKING:
    from . import MaticConfigEntry

BRUSH_ROLL_ISSUE = "brush_roll_"


def _issue_id(prompt: BrushRollPrompt, entry_id: str) -> str:
    return f"{BRUSH_ROLL_ISSUE}{prompt}_{entry_id}"


class BrushRollRepairs:
    """Keep the Repair of the question one robot asks now."""

    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._hass = hass
        self._entry_id = entry_id
        # Unknown until the first look, which also clears an old session's Repair.
        self._shown: BrushRollPrompt | bool | None = False

    @callback
    def observe(self, prompt: BrushRollPrompt | None) -> None:
        """Raise the Repair for a new question and withdraw the one before."""
        if prompt is self._shown:
            return
        self._shown = prompt
        async_delete_brush_roll_issues(self._hass, self._entry_id)
        if prompt is not None:
            ir.async_create_issue(
                self._hass,
                DOMAIN,
                _issue_id(prompt, self._entry_id),
                data={"entry_id": self._entry_id, "prompt": prompt.value},
                is_fixable=True,
                is_persistent=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key=f"{BRUSH_ROLL_ISSUE}{prompt}",
                translation_placeholders=repair_placeholders(
                    self._hass, self._entry_id
                ),
            )


@callback
def async_delete_brush_roll_issues(hass: HomeAssistant, entry_id: str) -> None:
    """Remove a robot's brush roll Repairs."""
    for prompt in BrushRollPrompt:
        ir.async_delete_issue(hass, DOMAIN, _issue_id(prompt, entry_id))


class BrushRollRepairFlow(RepairsFlow):
    """Tell the robot that its brush roll is clean, or how dirty it was."""

    def __init__(self, entry_id: str, prompt: str) -> None:
        self._entry_id = entry_id
        self._prompt = prompt

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Open the question the robot asked."""
        if self._prompt == BrushRollPrompt.CLEAN:
            return await self.async_step_confirm()
        return self.async_show_menu(
            step_id="init",
            menu_options=[
                BrushRollAnswer.JUST_RIGHT,
                BrushRollAnswer.TOO_LATE,
                BrushRollAnswer.TOO_SOON,
            ],
            description_placeholders=self._placeholders(),
        )

    async def async_step_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Say how to clean the brush roll, then tell the robot it is done."""
        if user_input is None:
            return self.async_show_form(
                step_id="confirm", description_placeholders=self._placeholders()
            )
        return await self._async_answer(BrushRollAnswer.CLEANED)

    async def async_step_just_right(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Say that the reminder came in time."""
        return await self._async_answer(BrushRollAnswer.JUST_RIGHT)

    async def async_step_too_late(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Say that the brush roll was already too dirty."""
        return await self._async_answer(BrushRollAnswer.TOO_LATE)

    async def async_step_too_soon(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Say that the brush roll was still clean."""
        return await self._async_answer(BrushRollAnswer.TOO_SOON)

    def _placeholders(self) -> dict[str, str]:
        return repair_placeholders(self.hass, self._entry_id)

    async def _async_answer(self, answer: BrushRollAnswer) -> RepairsFlowResult:
        entry: MaticConfigEntry | None = self.hass.config_entries.async_get_entry(
            self._entry_id
        )
        if entry is None or entry.state is not ConfigEntryState.LOADED:
            return self.async_abort(reason="robot_unavailable")
        try:
            await entry.runtime_data.client.care.async_answer_brush_roll(answer)
        except MaticError:
            return self.async_abort(reason="unconfirmed")
        return self.async_create_entry(data={})
