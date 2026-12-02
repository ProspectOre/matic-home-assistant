"""Photo tour: room visits, photo links and the photo view."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import camera_ai, photo_tours
from tests import photo_tour_fakes
from tests.photo_tour_fakes import (
    DOCKED,
    MOVING,
    _commands,
    _entry,
    _hass,
    _parked_in,
    _photo,
    _Photos,
    _run_rooms,
    _saved,
)

clock = photo_tour_fakes.clock
robot_commands = photo_tour_fakes.robot_commands


async def test_tour_photographs_each_room_and_docks() -> None:
    hass = _hass()
    store = _Photos(None, None, _photo(1), None, _photo(2))
    # Kitchen: docked, then moving and parked. Dining: already parked, so the
    # robot has to leave before its arrival counts.
    entry = _entry(
        [
            DOCKED,
            MOVING,
            _parked_in("The Kitchen"),
            _parked_in("The Kitchen"),
            _parked_in("The Kitchen"),
            _parked_in("The Kitchen"),
            MOVING,
            _parked_in("the Dining"),
            _parked_in("the Dining"),
            _parked_in("the Dining"),
            _parked_in("the Dining"),
        ],
        store,
    )
    context = Context()

    result = await _run_rooms(
        hass,
        entry,
        "vacuum.matic",
        ["Kitchen", "Dining"],
        context=context,
    )

    assert result == [
        {
            "room": room,
            "photo_id": f"photo-{n}",
            "captured_at": f"2026-10-31T01:0{n}:00+00:00",
            "url": f"/api/matic_robot/photo/e/preview/photo-{n}",
            "preview_url": f"/api/matic_robot/photo/e/preview/photo-{n}",
            "map_url": f"/matic-map?entry=e&photo=photo-{n}",
        }
        for n, room in ((1, "Kitchen"), (2, "Dining"))
    ]
    assert _commands(hass) == [
        ("robot", "go_to_room", {"room": "Kitchen"}),
        ("robot", "emote", {"kind": "snap"}),
        ("robot", "go_to_room", {"room": "Dining"}),
        ("robot", "emote", {"kind": "snap"}),
        ("return_to_base", "", None),
    ]
    assert all(
        call.kwargs == {"blocking": True, "context": context}
        for call in hass.services.async_call.await_args_list
    )
    fired = hass.bus.async_fire.call_args_list
    assert [call.args[0] for call in fired] == ["matic_robot_photo_taken"] * 2
    assert fired[1].args[1] == {"entity_id": "vacuum.matic", **result[1]}
    assert fired[1].kwargs == {"context": context}


async def test_three_robot_tours_keep_floor_policy_and_photo_urls_isolated() -> None:
    """Concurrent tours use each robot's own floor, policy, and photo store."""
    hass = _hass()
    floors = (
        ("robot-east", "East kitchen", "east-kitchen"),
        ("robot-west", "West loft", "west-loft"),
        ("robot-upper", "Upper study", "upper-study"),
    )
    entries = []
    for entry_id, room_name, room_id in floors:
        parked = _parked_in(room_name)
        entries.append(
            _entry(
                [DOCKED, MOVING, parked, parked, parked, parked],
                # Deliberately collide photo IDs across robots. URLs and bytes
                # must still resolve through the matching config entry.
                _Photos(None, _photo(1)),
                entry_id=entry_id,
                rooms=[SimpleNamespace(id=room_id, name=room_name)],
            )
        )

    # A restriction on one floor must neither block another floor nor be
    # ignored for the robot whose current map contains that room.
    entries[1].options["photo_no_photo_rooms"] = ["west-loft"]
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entries[1], "vacuum.robot-west", ["west-loft"])
    assert raised.value.translation_key == "photo_tour_room_blocked"

    results = await asyncio.gather(
        *(
            _run_rooms(hass, entry, f"vacuum.{entry.entry_id}", [room_id])
            for entry, (_, _, room_id) in zip(entries, floors, strict=True)
            if entry is not entries[1]
        )
    )

    assert [result[0]["room"] for result in results] == [
        "east-kitchen",
        "upper-study",
    ]
    assert [result[0]["photo_id"] for result in results] == ["photo-1", "photo-1"]
    assert [result[0]["url"] for result in results] == [
        "/api/matic_robot/photo/robot-east/preview/photo-1",
        "/api/matic_robot/photo/robot-upper/preview/photo-1",
    ]
    fired = [call.args[1] for call in hass.bus.async_fire.call_args_list]
    assert [(event["entity_id"], event["room"]) for event in fired] == [
        ("vacuum.robot-east", "east-kitchen"),
        ("vacuum.robot-upper", "upper-study"),
    ]
    assert all("robot-west" not in result[0]["url"] for result in results)


async def test_analysis_summary_is_returned_but_not_fired_in_photo_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hass = _hass()
    store = _Photos(None, _photo(1), None)
    entry = _entry(
        [
            DOCKED,
            MOVING,
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
        ],
        store,
    )
    analysis = {
        "problem": True,
        "summary": "Private photo-derived answer.",
        "ai_task_entity_id": "ai_task.selected",
        "disclosure": "Selected provider may be cloud-based.",
    }

    async def answer(*_args, **_kwargs):
        return analysis

    monkeypatch.setattr(photo_tours, "validate_ai_task_entity", lambda *_: None)
    monkeypatch.setattr(photo_tours, "async_answer_about_photo", answer)
    result = await _run_rooms(
        hass,
        entry,
        "vacuum.matic",
        ["Kitchen"],
        question="Is there a problem?",
        ai_task_entity_id="ai_task.selected",
    )

    assert result[0]["analysis"] == analysis
    event_data = hass.bus.async_fire.call_args.args[1]
    assert "analysis" not in event_data
    assert "Private photo-derived answer." not in str(event_data)


async def test_a_photo_gone_from_disk_is_not_sent_for_analysis(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Photos(None, _photo(1), None)
    store.async_image = AsyncMock(return_value=None)
    entry = _entry([DOCKED, MOVING] + [_parked_in("Kitchen")] * 5, store)
    answer = AsyncMock()
    monkeypatch.setattr(photo_tours, "validate_ai_task_entity", lambda *_: None)
    monkeypatch.setattr(photo_tours, "async_answer_about_photo", answer)

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(
            _hass(),
            entry,
            "vacuum.matic",
            ["Kitchen"],
            question="Is there a problem?",
            ai_task_entity_id="ai_task.selected",
        )

    assert raised.value.translation_key == "photo_tour_no_photo"
    store.async_image.assert_awaited_once_with("photo-1")
    answer.assert_not_awaited()


async def test_old_tour_cannot_stage_photo_after_entry_unload_and_reload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hass = _hass()
    entry = _entry([DOCKED], _saved(_photo(1)), entry_id="entry-one")
    source = photo_tours.photo_attachment_source(hass)
    photo_started = asyncio.Event()
    allow_photo = asyncio.Event()
    provider = AsyncMock(
        return_value=SimpleNamespace(
            data={"problem": False, "summary": "No issue visible."}
        )
    )

    async def hold_photo(*_args, **_kwargs):
        photo_started.set()
        await allow_photo.wait()
        return _photo(1)

    monkeypatch.setattr(photo_tours, "validate_ai_task_entity", lambda *_: None)
    monkeypatch.setattr(photo_tours, "_async_photograph", hold_photo)
    monkeypatch.setattr(camera_ai, "_async_generate_data", provider)
    tour = asyncio.create_task(
        _run_rooms(
            hass,
            entry,
            "vacuum.matic",
            ["Kitchen"],
            question="Is there a problem?",
            ai_task_entity_id="ai_task.selected",
        )
    )
    await photo_started.wait()

    await source.async_release_entry(entry.entry_id)
    source.activate_entry(entry.entry_id)
    allow_photo.set()

    with pytest.raises(HomeAssistantError, match="photo analysis is unavailable"):
        await tour
    provider.assert_not_awaited()
    assert source._staged == {}
    await source.async_close()


async def test_tour_rejects_released_entry_before_robot_io(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hass = _hass()
    entry = _entry([DOCKED], _Photos(None), entry_id="released-entry")
    source = photo_tours.photo_attachment_source(hass)
    await source.async_release_entry(entry.entry_id)
    monkeypatch.setattr(photo_tours, "validate_ai_task_entity", lambda *_: None)

    with pytest.raises(HomeAssistantError, match="photo_tour_ai_unavailable"):
        await _run_rooms(
            hass,
            entry,
            "vacuum.matic",
            ["Kitchen"],
            question="Is there a problem?",
            ai_task_entity_id="ai_task.selected",
        )

    assert _commands(hass) == []
    assert source._staged == {}
    await source.async_close()
