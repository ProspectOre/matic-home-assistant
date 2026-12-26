"""A sent skip with an interrupted confirmation remains uncertain."""

import asyncio

import pytest

from custom_components.matic_robot.client.commands import QueueAction
from custom_components.matic_robot.client.exceptions import ConfirmationInterrupted
from tests.test_queue_changes import FLOOR, LIVE, ROOMS, _client, _readback


async def test_written_skip_interrupted_during_ack_is_unconfirmed(monkeypatch):
    client = _client(monkeypatch, _readback(LIVE))
    writes = []

    async def send(_payload, *, command_name, **options):
        writes.append(command_name)
        if callback := options.get("on_transmitted"):
            callback()
        raise ConfirmationInterrupted("Stop or Pause")

    client._connection._async_send_user_payload = send
    with pytest.raises(ConfirmationInterrupted) as caught:
        await client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=asyncio.Event()
        )
    assert type(caught.value).__name__ == "QueueChangeUnconfirmed"
    assert writes == ["UPDATE_QUEUE"]


async def test_written_skip_interrupted_during_readback_is_unconfirmed(monkeypatch):
    from custom_components.matic_robot.client import QueueChangeUnconfirmed

    signal = asyncio.Event()
    client = _client(monkeypatch, _readback(LIVE))

    async def send(_payload, *, on_transmitted, **_kwargs):
        on_transmitted()
        signal.set()

    client._connection._async_send_user_payload = send
    with pytest.raises(QueueChangeUnconfirmed):
        await client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=signal
        )


async def test_unwritten_skip_interruption_is_not_reported_as_sent(monkeypatch):
    from custom_components.matic_robot.client import QueueChangeUnconfirmed

    client = _client(monkeypatch, _readback(LIVE))
    client._connection._async_send_user_payload.side_effect = ConfirmationInterrupted()
    with pytest.raises(ConfirmationInterrupted) as caught:
        await client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=asyncio.Event()
        )
    assert not isinstance(caught.value, QueueChangeUnconfirmed)


async def test_uncertain_skip_emits_event_and_warns_without_recording_a_confirmed_skip(
    hass,
):
    from homeassistant.exceptions import HomeAssistantError

    from custom_components.matic_robot.client import QueueChangeUnconfirmed
    from tests.event_capture import record_events
    from tests.test_queue_actions import SERIAL, _cleaning_entity

    entity, session, manager = _cleaning_entity(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    session.client.async_change_queue.side_effect = QueueChangeUnconfirmed()
    events = record_events(hass, "matic_robot_queue_changed")
    with pytest.raises(HomeAssistantError) as caught:
        await entity._commands.async_change_queue(QueueAction.SKIP, "Study")
    await hass.async_block_till_done()
    assert caught.value.translation_key == "queue_change_unconfirmed"
    assert caught.value.translation_placeholders == {"room": "Study"}
    assert manager.ledger.skipped_room_ids(SERIAL, "run-1") == frozenset()
    assert [event.data for event in events] == [
        {
            "entity_id": "vacuum.matic",
            "action": "skip",
            "room_id": "room-2",
            "room": "Study",
            "run_id": "run-1",
            "confirmed": False,
        }
    ]


async def test_timeout_before_skip_transmission_is_not_a_written_skip(monkeypatch):
    from custom_components.matic_robot.client import MaticError, QueueChangeUnconfirmed

    client = _client(monkeypatch, _readback(LIVE))
    client._connection._async_send_user_payload.side_effect = TimeoutError
    with pytest.raises(MaticError, match="did not confirm") as caught:
        await client.async_change_queue(
            FLOOR, QueueAction.SKIP, ROOMS[2], confirmation_cancel=asyncio.Event()
        )
    assert not isinstance(caught.value, QueueChangeUnconfirmed)
