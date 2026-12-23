"""Synthetic Tiptoe schedule round trips and one-room overrides."""

from dataclasses import replace
from datetime import UTC, datetime, time
from unittest.mock import AsyncMock, patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client import MaticError, Tiptoe, decode_tiptoe
from custom_components.matic_robot.client.commands import encode_tiptoe
from custom_components.matic_robot.client.tiptoe_codec import _messages
from custom_components.matic_robot.plan_model import PLAN_SETTING_DEFAULTS
from custom_components.matic_robot.switch import TiptoeSwitch
from custom_components.matic_robot.time import TiptoeTime
from custom_components.matic_robot.tiptoe import TiptoeSchedule, _window
from tests.client.test_setting_confirmation import _client
from tests.test_entities import _entry

NIGHT = bytes.fromhex("0a100a020801120408c0b2041a0408e8b60112020801")
OFF = bytes.fromhex("0a0e0a00120408c0b2041a0408e8b6011200")
DEFAULT_BUDGET = (
    PLAN_SETTING_DEFAULTS["start_timeout"] + PLAN_SETTING_DEFAULTS["completion_timeout"]
)
NOON_END = 18 * 3600 + 8 * 60  # Six hours, two minutes to start, setup and rounding.
NOW = datetime(2026, 2, 1, 12, tzinfo=UTC)


def test_night_mode_fields():
    assert decode_tiptoe(NIGHT) == Tiptoe(True, 72000, 23400, True)
    assert decode_tiptoe(OFF) == Tiptoe(False, 72000, 23400, False)
    assert decode_tiptoe(bytes.fromhex("0a060a0012001a001200")) == Tiptoe(
        False, 0, 0, False
    )
    assert encode_tiptoe("start", 0) == b"\x12\0"
    assert encode_tiptoe("end", 23400) == bytes.fromhex("1a0408e8b601")
    assert encode_tiptoe("enabled", False) == b"\x0a\0"
    for raw in (
        None,
        b"",
        NIGHT[:-1],
        NIGHT + NIGHT,
        NIGHT[:-4] + NIGHT,  # duplicate settings with valid activity
        NIGHT[:-4] + bytes.fromhex("1001"),  # activity without its wrapper
        NIGHT[:-4] + bytes.fromhex("120408010800"),  # two scalar values
        NIGHT + b"\x12\0",
        NIGHT.replace(b"\x08\x01", b"\x08\x02"),
        NIGHT.replace(b"\xc0\xb2\x04", b"\x80\xa3\x05"),
        bytes(129),
    ):
        assert decode_tiptoe(raw) is None
    for key, value in [
        ("start", -1),
        ("end", 86400),
        ("enabled", 1),
        ("start", True),
        ("other", 5),
    ]:
        with pytest.raises(ValueError):
            encode_tiptoe(key, value)


def test_extended_night_mode_settings_preserve_known_values():
    # Extended layout observed on hardware; use the synthetic fixture hours.
    extended = bytes.fromhex("0a120a020801120408c0b2041a0408e8b601200112020801")
    assert decode_tiptoe(extended) == Tiptoe(True, 72000, 23400, True)
    assert decode_tiptoe(extended.replace(b"\x20\x01", b"\x20\x00")) == Tiptoe(
        True, 72000, 23400, True
    )
    for invalid in (
        extended.replace(b"\x20\x01", b"\x20\x02"),
        extended.replace(b"\x20\x01", b"\x28\x01"),
        extended.replace(b"\x20\x01", b"\x22\x00"),
        bytes.fromhex("0a142001") + extended[2:],  # duplicate extension
        bytes.fromhex("0a102001") + extended[6:],  # missing enabled wrapper
    ):
        assert decode_tiptoe(invalid) is None


def test_duplicate_schedule_extension_rejected_within_field_budget():
    # Field 3 is absent, leaving room for two copies of field 4.
    settings = bytes.fromhex("200120000a020801120408c0b204")
    with pytest.raises(DecodeError, match="Invalid Tiptoe schedule extension"):
        _messages(settings, 3, allow_schedule_extension=True)


def test_duplicate_settings_rejected_within_field_budget():
    # Distinguish duplicate detection from a missing activity or excess fields.
    with pytest.raises(DecodeError, match="Invalid Tiptoe message"):
        _messages(NIGHT[:-4] * 2, 2)


def test_four_hours_remaining_does_not_cover_default_room():
    # Already quiet at noon, but a default clean could continue past 18:00.
    current = Tiptoe(True, 10 * 3600, 16 * 3600, True)
    target = _window(current, NOW, DEFAULT_BUDGET)
    assert target["start"] == current.start
    assert target["end"] > 18 * 3600 + 120


def test_window_covers_day_even_across_midnight():
    for start in range(0, 86400, 3600):
        for end in range(0, 86400, 3600):
            for hour in range(24):
                target = _window(
                    Tiptoe(False, start, end, False), NOW.replace(hour=hour), 43800
                )
                elapsed = (hour * 3600 - target["start"]) % 86400
                assert elapsed + 43800 < (target["end"] - target["start"]) % 86400


async def test_one_write_waits_for_readback():
    client = _client()
    client.async_get_property.side_effect = [OFF, OFF, NIGHT]
    assert await client.async_set_tiptoe("enabled", True) == decode_tiptoe(NIGHT)
    client._connection._async_send_channel_payload.assert_awaited_once_with(
        "night_mode_command", bytes.fromhex("0a020801"), before_send=None
    )
    client.async_get_property.side_effect = [None]
    with pytest.raises(MaticError):
        await client.async_set_tiptoe("start", 60)
    assert client._connection._async_send_channel_payload.await_count == 1


async def test_entities():
    entry = _entry()
    session = entry.runtime_data.session
    session.tiptoe = AsyncMock()
    switch = TiptoeSwitch(entry)
    start = TiptoeTime(entry, "start")
    end = TiptoeTime(entry, "end")
    assert not switch.available and not start.available
    session.telemetry.set(replace(session.telemetry.value, tiptoe=decode_tiptoe(NIGHT)))
    assert switch.is_on and switch.extra_state_attributes["active"]
    assert start.native_value == time(20) and end.native_value == time(6, 30)
    await end.async_set_value(time(8, 30))
    session.tiptoe.change.assert_awaited_once_with("end", 30600)


@pytest.mark.parametrize(
    "event",
    [
        "finished",
        "stop",
        "offline",
        "outside-edit",
        "inactive",
        "restart",
        "stop-offline",
    ],
)
async def test_restore_owned_hours(hass, event):
    client = _client()
    schedule = TiptoeSchedule(hass, "synthetic", client)
    original = Tiptoe(False, 72000, 23400, False)
    state = original

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        assert state == expected
        if before_send:
            await before_send()
        state = replace(state, **{key: value})
        state = replace(state, active=state.enabled and event != "inactive")

    async def read():
        if not connected:
            raise MaticError("offline")
        return state

    connected = True
    schedule.read = read
    client.async_set_tiptoe = change
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        try:
            async with schedule.room("UTC", lambda: None, budget=DEFAULT_BUDGET):
                assert state.active and event != "inactive"
                assert await schedule.store.async_load()
                with pytest.raises(MaticError):
                    await schedule.change("enabled", False)
                if event == "stop-offline":
                    connected = False
                    raise InterruptedError
                if event == "stop":
                    raise InterruptedError
                if event == "outside-edit":
                    state = replace(state, end=28800)
                if event in ("offline", "restart"):
                    connected = False
        except InterruptedError:
            assert event in ("stop", "stop-offline")
        except MaticError:
            assert event in ("offline", "inactive", "restart")
    if not connected:
        assert schedule.pending
        if event == "restart":
            schedule = TiptoeSchedule(hass, "synthetic", client)
            schedule.read = read
        connected = True
        await schedule.recover()
    assert state == (
        replace(original, end=28800) if event == "outside-edit" else original
    )
    assert not schedule.pending
    assert not await schedule.store.async_load()


@pytest.mark.parametrize("marked", [0, 1])
async def test_only_marked_leg_uses_tiptoe(hass, marked):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    from custom_components.matic_robot.managed_executor import (
        PlanRun,
        async_execute_rooms,
    )
    from custom_components.matic_robot.service_execution import _execution_call
    from tests.plans.fakes import memory_manager, plan_room, run_plan_call
    from tests.session_fakes import FakeRobot

    manager = memory_manager(hass)
    robot = FakeRobot()
    robot.show("idle")
    rooms = [plan_room("Kitchen", "k"), plan_room("Study", "s")]
    events = []

    @asynccontextmanager
    async def quiet(zone, guard, verify, *, budget):
        assert budget == DEFAULT_BUDGET
        guard()
        events.append("quiet")
        try:
            yield
        finally:
            events.append("restored")

    async def observe(run, index, leg):
        if run.robot.before_room:
            await run.robot.before_room(b"")
            # Refused on return, redispatched at the dock.
            await run.robot.before_room(b"")
        events.append([room.room_id for room in leg])
        return index == 0

    selected = [{"room_id": rooms[marked].room_id, "tiptoe": True}]
    call = _execution_call(
        hass, run_plan_call(hass), {"id": "away", "return_to_base": False}, selected
    )
    port = replace(
        robot.port(session_identity=AsyncMock(return_value=b"")),
        tiptoe=SimpleNamespace(room=quiet),
        time_zone="UTC",
    )
    with (
        patch.object(PlanRun, "_async_one_leg", observe),
        patch.object(
            PlanRun,
            "async_read_handoff",
            AsyncMock(return_value=("revision", frozenset())),
        ),
    ):
        await async_execute_rooms(
            hass,
            call,
            manager,
            "vacuum.matic",
            "serial",
            rooms,
            robot=port,
            floor_token="floor",
        )
    assert events == (
        ["quiet", "restored", "quiet", ["k"], "restored", ["s"]]
        if marked == 0
        else [["k"], "quiet", "restored", "quiet", ["s"], "restored"]
    )


@pytest.mark.parametrize("late", [False, True])
async def test_stop_before_send_or_late_delivery(hass, late):
    client = _client()
    schedule = TiptoeSchedule(hass, "delayed", client)
    original = Tiptoe(False, 72000, 23400, False)
    state = original
    sent = []

    async def read():
        return state

    async def verify():
        nonlocal state
        if not late and schedule.pending:
            # Stop before send. Someone else independently chose the target.
            state = replace(state, end=NOON_END)
            raise InterruptedError

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        assert expected == state
        if before_send:
            await before_send()
            sent.append((key, value))
            raise MaticError("Lost reply")
        sent.append((key, value))
        state = replace(state, **{key: value})

    schedule.read = read
    client.async_set_tiptoe = change
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        with pytest.raises(MaticError if late else InterruptedError):
            async with schedule.room(
                "UTC", lambda: None, verify, budget=DEFAULT_BUDGET
            ):
                pytest.fail("Unconfirmed settings must block the room")
        if late:
            assert schedule.pending and sent == [("end", NOON_END)]
            state = replace(state, end=NOON_END)
            await schedule.recover()
            assert sent == [("end", NOON_END), ("end", original.end)]
            assert state == original
        else:
            assert not sent and state.end == NOON_END
        assert not schedule.pending
        assert not await TiptoeSchedule(hass, "delayed", client).store.async_load()


@pytest.mark.parametrize("active", [True, None])
async def test_unowned_mission_blocks_override(active):
    from custom_components.matic_robot.managed_dispatch import (
        async_dispatch_leg_command,
    )
    from custom_components.matic_robot.managed_run import RoomTakenOverError
    from tests.plans.fakes import plan_room
    from tests.session_fakes import FakeRobot

    before = AsyncMock()
    start = AsyncMock()
    port = replace(
        FakeRobot().port(
            session_identity=AsyncMock(return_value=b"foreign"),
            active_session=AsyncMock(return_value=active),
        ),
        before_room=before,
        start=start,
    )
    with pytest.raises(RoomTakenOverError):
        await async_dispatch_leg_command(
            port, [plan_room("Kitchen", "k")], 7, floor_token="floor"
        )
    before.assert_not_awaited()
    start.assert_not_awaited()


def test_tiptoe_only_accepted_on_saved_rooms():
    import probatio

    from custom_components.matic_robot.service_schemas import (
        _sequence_entry,
        saved_plan_entry,
    )

    room = {"room": "Kitchen", "tiptoe": True}
    assert saved_plan_entry(room)["tiptoe"] is True
    with pytest.raises(probatio.Invalid):
        _sequence_entry(room)
    with pytest.raises(probatio.Invalid):
        saved_plan_entry({"area": "rug", "tiptoe": True})


@pytest.mark.parametrize(
    "case", ["offline", "inactive", "takeover", "stop", "active", "no_callback"]
)
async def test_check_at_quiet_start_transmission(case):
    from custom_components.matic_robot.client import CleaningMode, CoverageSetting
    from tests.client.test_coverage_receipt_api import FLOOR, REGION

    client = _client()
    client._async_require_idle_native_session = AsyncMock(
        side_effect=[b"", b"other" if case == "takeover" else b""]
    )
    client.async_get_property.return_value = {"offline": None, "inactive": OFF}.get(
        case, NIGHT
    )
    client._async_wait_for_coverage_readback = AsyncMock()
    sent = []
    waiting = False

    async def transmit(channel, payload, **kwargs):
        nonlocal waiting
        waiting = True
        await kwargs["before_send"]()
        sent.append(channel)

    def check():
        if waiting and case == "stop":
            raise InterruptedError

    client._connection._async_send_channel_payload = transmit
    start = client.async_start_coverage(
        FLOOR,
        [REGION],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        require_settings_readback=True,
        require_tiptoe=True,
        require_current=None if case == "no_callback" else check,
    )
    if case in ("active", "no_callback"):
        await start
        assert sent == ["user_command"]
    else:
        with pytest.raises(InterruptedError if case == "stop" else MaticError):
            await start
        assert not sent


async def test_oem_edit_while_restore_waits_for_channel():
    client = _client()
    client.async_get_property.side_effect = [NIGHT, OFF]

    async def transmit(channel, payload, **kwargs):
        await kwargs["before_send"]()
        pytest.fail("Must not overwrite a changed OEM preference")

    client._connection._async_send_channel_payload = transmit
    with pytest.raises(MaticError, match="before restoration"):
        await client.async_set_tiptoe("enabled", False, expected=decode_tiptoe(NIGHT))


@pytest.mark.parametrize("external", [False, True])
async def test_ambiguous_change_survives_restart(hass, external):
    client = _client()
    first = TiptoeSchedule(hass, "restart", client)
    original = {"start": 72000, "end": 23400, "enabled": False}
    await first.store.async_save(
        {
            "original": original,
            "expected": {**original, "end": 68400},
            "sending": "end",
            "settle_until": NOW.timestamp() + 120,
        }
    )
    restarted = TiptoeSchedule(hass, "restart", client)
    restarted.read = AsyncMock(
        side_effect=[
            MaticError("offline"),
            Tiptoe(**original, active=False),
            Tiptoe(False, 72000, 28800 if external else 68400, False),
        ]
    )
    client.async_set_tiptoe = AsyncMock()
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        for _ in range(2):
            await restarted.recover_if_possible()
            assert restarted.pending
            client.async_set_tiptoe.assert_not_awaited()
        await restarted.recover()
    assert not restarted.pending
    if external:
        client.async_set_tiptoe.assert_not_awaited()
    else:
        client.async_set_tiptoe.assert_awaited_once_with(
            "end", 23400, expected=Tiptoe(False, 72000, 68400, False)
        )


async def test_partial_heartbeat_reconciles_journal_and_reloads_schedule(hass):
    from tests.session_fakes import idle_client, start_session

    client = idle_client()
    session = await start_session(hass, client)
    schedule = session.tiptoe
    original = {"start": 72000, "end": 23400, "enabled": False}
    await schedule.store.async_save(
        {
            "original": original,
            "expected": {**original, "enabled": True},
        }
    )
    schedule.pending = True
    client.async_get_property.return_value = NIGHT
    partial = client.async_get_telemetry.return_value
    restored = replace(partial, tiptoe=decode_tiptoe(OFF))
    client.async_get_telemetry.side_effect = [partial]
    client.async_set_tiptoe.return_value = restored.tiptoe
    await session.heartbeat.async_request_full_refresh()
    assert session.telemetry.value.tiptoe == restored.tiptoe
    await session.heartbeat.async_refresh()
    assert session.telemetry.value == restored
    assert not schedule.pending
    client.async_set_tiptoe.assert_awaited_once_with(
        "enabled", False, expected=decode_tiptoe(NIGHT)
    )
    await session.heartbeat.async_stop()


async def test_unchanged_and_conflicting_settings_do_not_send():
    client = _client()
    client.async_get_property.return_value = NIGHT
    assert await client.async_set_tiptoe("enabled", True) == decode_tiptoe(NIGHT)
    with pytest.raises(MaticError, match="settings changed"):
        await client.async_set_tiptoe("enabled", False, expected=decode_tiptoe(OFF))
    client._connection._async_send_channel_payload.assert_not_awaited()


async def test_schedule_controls_read_the_robot_again_after_each_change(hass):
    from unittest.mock import call

    from homeassistant.exceptions import HomeAssistantError

    entry = _entry()
    session = entry.runtime_data.session
    client = _client()
    session.tiptoe = TiptoeSchedule(hass, "entity", client)
    session.heartbeat.async_request_full_refresh = AsyncMock()
    switch = TiptoeSwitch(entry)
    client.async_set_tiptoe = AsyncMock()
    await switch.async_turn_on()
    await switch.async_turn_off()
    assert client.async_set_tiptoe.await_args_list == [
        call("enabled", True),
        call("enabled", False),
    ]
    client.async_set_tiptoe.side_effect = MaticError("unconfirmed")
    with pytest.raises(HomeAssistantError):
        await switch.async_turn_on()
    with pytest.raises(HomeAssistantError):
        await TiptoeTime(entry, "start").async_set_value(time(22))
    assert session.heartbeat.async_request_full_refresh.await_count == 4


async def test_in_window_and_unsupported_room_preparation(hass):
    client = _client()
    schedule = TiptoeSchedule(hass, "hours", client)
    client.async_get_property.return_value = None
    with pytest.raises(MaticError, match="time zone"):
        async with schedule.room(None, lambda: None, budget=DEFAULT_BUDGET):
            pytest.fail("Unknown time zone")
    client.async_get_property.assert_not_awaited()
    with pytest.raises(MaticError, match="unavailable"):
        async with schedule.room("UTC", lambda: None, budget=DEFAULT_BUDGET):
            pytest.fail("No settings")
    client.async_get_property.return_value = NIGHT
    with patch(
        "custom_components.matic_robot.tiptoe.dt_util.utcnow",
        return_value=NOW.replace(hour=22),
    ):
        async with schedule.room("UTC", lambda: None, budget=DEFAULT_BUDGET):
            await schedule.recover()
            assert not schedule.pending
            assert not await schedule.store.async_load()
    client._connection._async_send_channel_payload.assert_not_awaited()


@pytest.mark.parametrize("when", ["before", "after", "no-send"])
async def test_concurrent_schedule_change_blocks_the_room(hass, when):
    client = _client()
    schedule = TiptoeSchedule(hass, "competing", client)
    state = decode_tiptoe(OFF)
    external = replace(state, start=75600)
    sent = []

    async def read():
        return state

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        assert state == expected
        if before_send:
            if when == "no-send":
                state = replace(state, **{key: value})
                return
            if when == "before":
                state = external
            await before_send()
            state = external
        sent.append((key, value))
        state = replace(state, **{key: value})

    schedule.read = read
    client.async_set_tiptoe = change
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        with pytest.raises(MaticError, match="changed"):
            async with schedule.room("UTC", lambda: None, budget=DEFAULT_BUDGET):
                pytest.fail("Conflicting settings must prevent dispatch")
    assert not schedule.pending
    assert sent == ([("end", NOON_END), ("end", 23400)] if when == "after" else [])
    assert state == (
        replace(decode_tiptoe(OFF), end=NOON_END) if when == "no-send" else external
    )
