"""Exercise Tiptoe against a local, paired Hermes simulator."""

import asyncio
from datetime import UTC, datetime
from unittest.mock import patch

from custom_components.matic_robot.const import DOMAIN


async def test_plan_restores_tiptoe_before_second_room(plan, robot, floor, monkeypatch):
    # At noon, extend the disabled overnight schedule to 18:08.
    original = bytes.fromhex("0a0e0a00120408c0b2041a0408e8b6011200")
    robot.set_property("night_mode_state", original)
    robot.set_property("time_zone", b"\x0a\x05\x12\x03UTC")
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()

    def check_entities(enabled, end, room=False):
        switch = plan.hass.states.get("switch.simulated_matic_tiptoe")
        assert switch.state == ("on" if enabled else "off")
        assert switch.attributes["active"] is enabled
        assert switch.attributes["restoration_pending"] is False
        assert switch.attributes["room_hours"] is room
        assert plan.hass.states.get("time.simulated_matic_tiptoe_end").state == end
        assert (
            plan.hass.states.get("time.simulated_matic_tiptoe_start").state
            == "20:00:00"
        )

    check_entities(False, "06:30:00")
    previous = robot.apply_command
    writes = []
    changes = [
        (
            bytes.fromhex("1a040880fe03"),
            bytes.fromhex("0a0e0a00120408c0b2041a040880fe031200"),
        ),
        (
            bytes.fromhex("0a020801"),
            bytes.fromhex("0a100a020801120408c0b2041a040880fe0312020801"),
        ),
        (bytes.fromhex("0a00"), bytes.fromhex("0a0e0a00120408c0b2041a040880fe031200")),
        (bytes.fromhex("1a0408e8b601"), original),
    ]

    def apply(channel, payload):
        if channel == "night_mode_command":
            expected, reply = changes[len(writes)]
            assert payload == expected
            writes.append(payload)
            robot.set_property("night_mode_state", reply)
        else:
            previous(channel, payload)

    monkeypatch.setattr(robot, "apply_command", apply)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="quiet",
        name="Quiet",
        run_behavior="ordered",
        rooms=[{"room": "Kitchen", "tiptoe": True}, {"room": "Study"}],
    )
    with patch("custom_components.matic_robot.tiptoe.dt_util") as clock:
        clock.utcnow.return_value = datetime(2026, 2, 1, 12, tzinfo=UTC)
        await plan.start_service("run_selected_plan", plan="quiet")
        assert robot.session.rooms == [floor.rooms[0].id]
        assert len(writes) == 2
        check_entities(True, "18:08:00", room=True)
        robot.finish_room()
        robot.finish_session()
        await plan.poll()
        robot.arrive_at_dock()
        async with asyncio.timeout(10):
            while len(plan.coverage_commands()) < 2:
                if plan.task.done():
                    await plan.task
                    raise AssertionError("Study was not dispatched")
                await plan.poll()
        assert writes == [item[0] for item in changes]
        assert robot.session.rooms == [floor.rooms[1].id]
        check_entities(False, "06:30:00")
        await plan.poll()
        await plan.wait_for_room_start()
        robot.finish_room()
        robot.finish_session()
        await plan.poll()
        robot.arrive_at_dock()
        assert (await plan.outcome())["outcome"] == "completed"


async def test_room_override_is_local_to_each_saved_plan(hass, plan):
    from .plan_run import VACUUM

    async def preview(name):
        return await hass.services.async_call(
            DOMAIN,
            "preview_plan",
            {"entity_id": VACUUM, "plan": name},
            blocking=True,
            return_response=True,
        )

    async def save(name, **options):
        await plan.call(
            DOMAIN,
            "save_plan",
            plan_id=name,
            name=name,
            run_behavior="ordered",
            rooms=[{"room": "Kitchen", **options}, {"room": "Study"}],
        )

    await save("quiet", tiptoe=True)
    await save("usual")
    marked = await preview("quiet")
    assert [room.get("tiptoe", False) for room in marked["rooms"]] == [True, False]
    assert not any(room.get("tiptoe") for room in (await preview("usual"))["rooms"])
    await save("quiet", tiptoe=False)
    cleared = await preview("quiet")
    assert not any(room.get("tiptoe") for room in cleared["rooms"])
    assert marked["preview_token"] != cleared["preview_token"]
