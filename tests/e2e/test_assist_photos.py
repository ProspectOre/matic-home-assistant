"""Assist asking the simulated robot for a photo and an answer about it.

The tools, the photo action, the client, the private attachment and Home
Assistant's AI Task are real; only the AI's answer is made up.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from homeassistant.components.ai_task import (
    AITaskEntity,
    AITaskEntityFeature,
    GenDataTask,
    GenDataTaskResult,
)
from homeassistant.components.ai_task.const import DATA_COMPONENT
from homeassistant.components.conversation import ChatLog
from homeassistant.core import HomeAssistant
from homeassistant.helpers import llm
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import poll
from .test_assist import _api, _assist_ready, _call
from .test_camera_flows import _configure_tour, _webp

pytestmark = pytest.mark.usefixtures("fast_tour_polls")

PHOTO = _webp((30, 140, 90))
QUESTION = "Is the garage door closed?"


class Observer(AITaskEntity):
    """An AI Task entity that keeps what it was sent and answers as told."""

    _attr_name = "Observer"
    _attr_supported_features = (
        AITaskEntityFeature.GENERATE_DATA | AITaskEntityFeature.SUPPORT_ATTACHMENTS
    )

    def __init__(self) -> None:
        self.answer: dict[str, Any] = {
            "problem": True,
            "unclear": False,
            "summary": "The door is open.",
        }
        self.instructions: list[str] = []
        self.photos: list[bytes] = []
        self.paths: list[Path] = []

    async def _async_generate_data(
        self, task: GenDataTask, chat_log: ChatLog
    ) -> GenDataTaskResult:
        self.instructions.append(task.instructions)
        for attachment in task.attachments or []:
            self.paths.append(attachment.path)
            self.photos.append(await asyncio.to_thread(attachment.path.read_bytes))
        return GenDataTaskResult(chat_log.conversation_id, self.answer)


@pytest.fixture
async def observer(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> Observer:
    """Allow photos from the Study and add the AI Task entity."""
    robot.set_collection("instamatic_snaps", [])
    robot.set_native_schedules([])
    await _assist_ready(hass)
    assert await async_setup_component(hass, "ai_task", {})
    observer = Observer()
    await hass.data[DATA_COMPONENT].async_add_entities([observer])
    plan = loaded_entry.runtime_data.session.floor.value
    kitchen = next(room.id for room in plan.rooms if room.name == "Kitchen")
    await _configure_tour(hass, loaded_entry, blocked_rooms=[kitchen])
    robot.queue_photo(PHOTO)
    await poll(hass, loaded_entry, robot)
    return observer


async def test_assist_takes_a_photo_of_a_room(
    hass: HomeAssistant, robot: SimulatedRobot, observer: Observer
) -> None:
    assist = await _api(hass, llm.LLM_API_ASSIST, "conversation")

    taken = await _call(assist, "MaticTakePhoto", place="Study")

    assert taken["taken"] is True
    # A signed link would open the photo for anyone who reads the chat.
    assert "authSig" not in taken["photo"]["preview_url"]
    assert robot.phase is Phase.RETURNING
    assert observer.photos == []


async def test_assist_answers_a_question_about_a_room(
    hass: HomeAssistant, robot: SimulatedRobot, observer: Observer
) -> None:
    assist = await _api(hass, llm.LLM_API_ASSIST, "conversation")

    found = await _call(
        assist,
        "MaticInvestigate",
        place="Study",
        question=QUESTION,
        ai_task_entity_id=observer.entity_id,
    )

    assert found["done"] is True
    assert found["analysis"]["problem"] is True
    assert found["analysis"]["summary"] == "The door is open."
    assert observer.photos == [PHOTO]
    assert observer.instructions[0].endswith(QUESTION)
    assert not await asyncio.to_thread(observer.paths[0].exists)
    assert robot.phase is Phase.RETURNING


async def test_assist_takes_no_photo_of_a_private_room(
    hass: HomeAssistant, robot: SimulatedRobot, observer: Observer
) -> None:
    assist = await _api(hass, llm.LLM_API_ASSIST, "conversation")
    sent = robot.received()

    refused = await _call(
        assist,
        "MaticInvestigate",
        place="Kitchen",
        question=QUESTION,
        ai_task_entity_id=observer.entity_id,
    )

    assert refused == {"refused": "Photos are disabled in this room."}
    assert robot.received() == sent
    assert observer.photos == []
