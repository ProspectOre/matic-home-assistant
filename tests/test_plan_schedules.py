"""When Home Assistant starts a scheduled plan, waits with it or skips it."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import CoreState, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util
from homeassistant.util.file import WriteError
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot import plan_schedules as module
from custom_components.matic_robot.client import (
    EndpointUnsupportedError,
    MaticError,
    RefillSchedule,
    StoredSchedule,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.managed_dispatch import run_provenance
from custom_components.matic_robot.plan_model import (
    SCHEDULE_IDENTITY,
    PlanRoomsHeldError,
)
from custom_components.matic_robot.plan_schedules import (
    MAX_PLAN_SCHEDULES,
    LastStart,
    PlanSchedule,
    PlanScheduleRunner,
    PlanSchedules,
)

EVERY_DAY = (
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
)
NINE = datetime(2026, 12, 7, 9, tzinfo=UTC)  # A Monday.
MINUTE = timedelta(minutes=1)


@pytest.fixture(autouse=True)
async def utc(hass: HomeAssistant) -> None:
    await hass.config.async_set_time_zone("UTC")


def _schedule(**changes: Any) -> PlanSchedule:
    values: dict[str, Any] = {
        "schedule_id": "s-1",
        "plan_id": "morning",
        "weekdays": EVERY_DAY,
        "minute": 9 * 60,
        "enabled": True,
        "settled": NINE - timedelta(hours=1),
    }
    values |= changes
    values.setdefault("plan_identity", f"which {values['plan_id']}")
    return PlanSchedule(**values)


@pytest.mark.parametrize(
    ("changes", "after", "due"),
    [
        ({}, -MINUTE, None),
        ({}, timedelta(), NINE),
        ({}, 5 * MINUTE, NINE),
        ({"settled": NINE}, 5 * MINUTE, None),
        ({"enabled": False}, 5 * MINUTE, None),
        ({"weekdays": ("tuesday",)}, 5 * MINUTE, None),
        # Only the latest of several missed starts counts.
        ({"settled": NINE - timedelta(days=90)}, MINUTE, NINE),
        (
            {"settled": NINE - timedelta(days=90), "weekdays": ("tuesday",)},
            MINUTE,
            NINE - timedelta(days=6),
        ),
    ],
)
def test_the_latest_unsettled_start_is_due(changes, after, due) -> None:
    assert _schedule(**changes).due_at(NINE + after) == due


async def test_a_start_keeps_its_time_through_daylight_saving(hass) -> None:
    await hass.config.async_set_time_zone("America/Los_Angeles")
    half_past_one = _schedule(minute=90, settled=datetime(2026, 1, 1, tzinfo=UTC))
    half_past_two = _schedule(minute=150, settled=datetime(2026, 1, 1, tzinfo=UTC))

    # 2:30 doesn't exist on March 8, so it starts at 3:30 in summer time.
    spring = datetime(2026, 3, 8, 8, tzinfo=UTC)
    assert half_past_two.starts(spring, spring + timedelta(hours=12)) == [
        datetime(2026, 3, 8, 10, 30, tzinfo=UTC)
    ]
    # 1:30 happens twice on November 1, and it starts at the first.
    autumn = datetime(2026, 11, 1, 7, tzinfo=UTC)
    assert half_past_one.starts(autumn, autumn + timedelta(hours=12)) == [
        datetime(2026, 11, 1, 8, 30, tzinfo=UTC)
    ]


async def test_schedules_survive_a_restart(hass, hass_storage) -> None:
    schedules = PlanSchedules(hass, "e")
    await schedules.async_load()
    assert schedules.all == ()
    await schedules.async_save("morning", ("monday",), 480)
    (added,) = schedules.all
    await schedules.async_settle(added.schedule_id, LastStart(NINE, "started"))
    await schedules.async_set_enabled(schedules.all[0], False)
    changed = schedules.all[0]
    assert (changed.enabled, changed.last) == (False, LastStart(NINE, "started"))
    # An edit keeps the switch, and what came of the last start.
    await schedules.async_save(
        "evening", ("sunday",), 1200, schedule_id=added.schedule_id
    )

    again = PlanSchedules(hass, "e")
    await again.async_load()

    (loaded,) = again.all
    assert loaded == schedules.all[0]
    assert (loaded.plan_id, loaded.weekdays, loaded.minute) == (
        "evening",
        ("sunday",),
        1200,
    )
    assert (loaded.enabled, loaded.last) == (False, changed.last)
    # The schedule can be removed while its plan starts.
    await again.async_delete(added.schedule_id)
    await again.async_settle(added.schedule_id, LastStart(NINE, "started"))
    assert again.all == ()
    await again.async_remove()
    assert f"{DOMAIN}.plan_schedules.e" not in hass_storage


async def test_a_start_cut_off_by_a_restart_is_not_repeated(hass) -> None:
    schedules = PlanSchedules(hass, "e")
    await schedules.async_put(_schedule(last=LastStart(NINE, "starting")))
    await schedules.async_load()
    assert schedules.all[0].last == LastStart(NINE, "skipped", "interrupted")


async def test_unreadable_schedules_are_left_out(hass, hass_storage) -> None:
    schedules = PlanSchedules(hass, "e")
    await schedules.async_put(_schedule())
    good = hass_storage[f"{DOMAIN}.plan_schedules.e"]["data"]["schedules"][0]
    broken = [
        7,
        {},
        {**good, "weekdays": ["someday"]},
        {**good, "minute": 1440},
        {**good, "settled": "2026-12-07T09:00:00"},
        {**good, "last": {}},
    ]
    hass_storage[f"{DOMAIN}.plan_schedules.e"]["data"]["schedules"] = [*broken, good]
    await schedules.async_load()
    assert schedules.all == (_schedule(),)


async def test_a_failed_save_changes_nothing(hass) -> None:
    schedules = PlanSchedules(hass, "e")
    await schedules.async_put(_schedule())
    heard = MagicMock()
    stop = schedules.async_add_listener(heard)
    with (
        patch(
            "homeassistant.helpers.storage.Store._async_write_data",
            side_effect=WriteError,
        ),
        pytest.raises(HomeAssistantError) as refused,
    ):
        await schedules.async_delete("s-1")
    assert refused.value.translation_key == "plan_state_unsaved"
    assert schedules.all == (_schedule(),)
    heard.assert_not_called()
    await schedules.async_keep_plans(lambda: {"morning"})
    heard.assert_not_called()
    await schedules.async_keep_plans(set)
    heard.assert_called_once_with()
    stop()
    await schedules.async_put(_schedule())
    heard.assert_called_once_with()


async def test_an_edit_made_during_a_failed_save_stays(hass) -> None:
    schedules = PlanSchedules(hass, "e")

    pending = []

    async def fail_after_an_edit(_data: object) -> None:
        schedules._store.async_save = AsyncMock()
        pending.append(
            asyncio.create_task(schedules.async_put(_schedule(schedule_id="s-2")))
        )
        await asyncio.sleep(0)
        raise HomeAssistantError

    schedules._store.async_save = fail_after_an_edit
    with pytest.raises(HomeAssistantError):
        await schedules.async_put(_schedule())
    await asyncio.gather(*pending)
    assert schedules.get("s-1") is None
    assert schedules.get("s-2") is not None


async def test_there_is_a_most_schedules(hass) -> None:
    schedules = PlanSchedules(hass, "e")
    for number in range(MAX_PLAN_SCHEDULES):
        schedules._schedules[str(number)] = _schedule(schedule_id=str(number))
    with pytest.raises(ValueError, match="too many"):
        await schedules.async_save("morning", ("monday",), 480)
    await schedules.async_save("morning", ("monday",), 480, schedule_id="1")


class Robot:
    """A robot whose state each test sets, and the plans it is asked to run."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.now = NINE - MINUTE
        self.hass = hass
        self.calls: list[ServiceCall] = []
        self.refusal: Exception | None = None
        self.plans = {"morning": {"name": "Morning", "enabled": True}}
        self.state = SimpleNamespace(
            cleaning=False,
            paused=False,
            returning=False,
            recharge_and_resume=False,
            heading_to_sink=False,
            waiting_for_refill=False,
            blocking_error_codes=(),
            lid_open=False,
        )
        self.lock = asyncio.Lock()
        self.stop_pending = MagicMock(return_value=False)
        self.recovery_run = MagicMock(return_value=None)
        self.plans_changed: Callable[[], None] = lambda: None
        self.clock: Callable[[datetime], None] = lambda now: None
        self.vacuum: str | None = "vacuum.matic"
        self.preview = MagicMock(return_value=(None, {"rooms": [{}]}, None))
        self.robot_schedules = MagicMock(return_value=[])
        self.session = SimpleNamespace(
            info=SimpleNamespace(serial_number="robot"),
            error=SimpleNamespace(value=None),
            state=SimpleNamespace(value=SimpleNamespace(operational=self.state)),
            telemetry=SimpleNamespace(
                value=SimpleNamespace(timezone=None, scheduled_cleanings=0)
            ),
            floor=SimpleNamespace(
                value=SimpleNamespace(rooms=[SimpleNamespace(id="k", name="Kitchen")])
            ),
        )
        self.slam_map = SimpleNamespace(
            floor_plan_is_current=MagicMock(return_value=True)
        )
        self.photo_tours = SimpleNamespace(running=False)
        self.refills = AsyncMock(return_value=())
        self.schedules = PlanSchedules(hass, "entry")
        self.entry = MockConfigEntry(domain=DOMAIN, entry_id="entry")
        self.entry.add_to_hass(hass)
        self.entry.runtime_data = SimpleNamespace(
            session=self.session,
            client=SimpleNamespace(
                async_check_idle_for_plan=AsyncMock(return_value=None),
                schedules=SimpleNamespace(async_read=self.refills),
                endpoint_health={},
            ),
            plan_schedules=self.schedules,
            photo_tours=self.photo_tours,
            slam_map=self.slam_map,
            cleaning_plans=SimpleNamespace(
                catalog=SimpleNamespace(
                    plan=lambda _serial, plan_id: self.plans[plan_id],
                    plan_names=lambda _serial: dict.fromkeys(self.plans, ""),
                ),
                control=SimpleNamespace(
                    lock=lambda _serial: self.lock, stop_pending=self.stop_pending
                ),
                recovery=SimpleNamespace(recovery_run=self.recovery_run),
                repository=SimpleNamespace(
                    async_add_listener=self._listen, robot=self._stored
                ),
            ),
        )
        hass.services.async_register(DOMAIN, "run_selected_plan", self._run)

    def _stored(self, _serial: str) -> dict[str, Any]:
        """The saved plans, each with the identity its schedules remember."""
        return {
            "plans": {
                plan_id: {SCHEDULE_IDENTITY: f"which {plan_id}"}
                for plan_id in self.plans
            }
        }

    def _listen(self, _serial: str, listener: Callable[[], None]) -> Any:
        self.plans_changed = listener
        return lambda: None

    async def _run(self, call: ServiceCall) -> None:
        self.calls.append(call)
        if self.refusal is not None:
            raise self.refusal

    async def at(self, now: datetime) -> LastStart | None:
        """Let the clock strike, and return what came of the latest start."""
        self.now = now
        self.clock(now)
        await self.hass.async_block_till_done(wait_background_tasks=True)
        return self.schedules.all[0].last if self.schedules.all else None


@pytest.fixture
async def robot(hass: HomeAssistant):
    robot = Robot(hass)
    await robot.schedules.async_put(_schedule())

    def track(_hass: HomeAssistant, action: Any, *, second: int) -> Any:
        assert second == 0
        robot.clock = action
        return lambda: None

    with (
        patch.object(module, "async_track_time_change", track),
        patch.object(
            module, "entry_vacuum_entity_id", side_effect=lambda *_: robot.vacuum
        ),
        patch.object(
            module,
            "plan_occupancy_holds",
            return_value={},
        ),
        patch.object(module, "saved_plan_preview", robot.preview),
        patch.object(module, "schedule_occurrences", robot.robot_schedules),
        patch.object(dt_util, "utcnow", side_effect=lambda: robot.now),
    ):
        PlanScheduleRunner(hass, robot.entry).async_start()
        yield robot


async def test_a_plan_starts_once_at_its_time(robot: Robot) -> None:
    assert await robot.at(NINE - MINUTE) is None
    assert await robot.at(NINE) == LastStart(NINE, "started")
    assert await robot.at(NINE + MINUTE) == LastStart(NINE, "started")

    (call,) = robot.calls
    assert dict(call.data) == {"entity_id": "vacuum.matic", "plan": "morning"}
    assert run_provenance(call) == "schedule"


async def test_plans_due_together_start_in_order(robot: Robot) -> None:
    robot.plans["evening"] = {"name": "Evening", "enabled": True}
    await robot.schedules.async_put(
        _schedule(schedule_id="s-2", plan_id="evening", minute=9 * 60 - 1)
    )
    await robot.at(NINE)
    # The next one looks at what the first left the robot doing.
    assert [call.data["plan"] for call in robot.calls] == ["evening"]
    await robot.at(NINE + MINUTE)
    assert [call.data["plan"] for call in robot.calls] == ["evening", "morning"]


async def test_a_schedule_removed_during_the_look_does_not_start(robot: Robot) -> None:
    robot.plans["evening"] = {"name": "Evening", "enabled": True}
    await robot.schedules.async_put(
        _schedule(schedule_id="s-2", plan_id="evening", minute=9 * 60 - 1)
    )

    def blocked(*_args: Any, **_kwargs: Any) -> None:
        robot.schedules._schedules.pop("s-1", None)
        raise ValueError

    robot.preview.side_effect = blocked
    assert (await robot.at(NINE)).reason == "plan_blocked"
    assert robot.calls == []


async def test_adding_the_same_time_twice_keeps_one(hass) -> None:
    schedules = PlanSchedules(hass, "e")
    await schedules.async_save("morning", ("monday",), 480)
    await schedules.async_set_enabled(schedules.all[0], False)
    await schedules.async_save("morning", ("monday",), 480)
    await schedules.async_save("morning", ("monday",), 481)
    assert [(item.minute, item.enabled) for item in schedules.all] == [
        (480, True),
        (481, True),
    ]

    # Changing one to another's time leaves that one, turned on.
    first, second = schedules.all
    await schedules.async_set_enabled(first, False)
    await schedules.async_save(
        "morning", ("monday",), 480, schedule_id=second.schedule_id
    )
    assert [(item.schedule_id, item.enabled) for item in schedules.all] == [
        (first.schedule_id, True)
    ]
    # Saving one as it was keeps it.
    await schedules.async_save(
        "morning", ("monday",), 480, schedule_id=first.schedule_id
    )
    assert len(schedules.all) == 1


async def test_nothing_starts_before_home_assistant_has(hass) -> None:
    hass.set_state(CoreState.starting)
    robot = Robot(hass)
    with patch.object(module, "async_track_time_change") as track:
        PlanScheduleRunner(hass, robot.entry).async_start()
        track.assert_not_called()


def _set(name: str, value: object = True) -> Callable[[Robot], None]:
    return lambda robot: setattr(robot.state, name, value)


WAITS: dict[str, list[Callable[[Robot], None]]] = {
    "robot_unavailable": [
        lambda robot: setattr(robot, "vacuum", None),
        lambda robot: setattr(robot.session.error, "value", "offline"),
    ],
    "robot_busy": [
        _set("cleaning"),
        _set("paused"),
        _set("returning"),
        _set("recharge_and_resume"),
        _set("heading_to_sink"),
        _set("waiting_for_refill"),
        lambda robot: setattr(robot.photo_tours, "running", True),
        lambda robot: setattr(robot.stop_pending, "return_value", True),
        lambda robot: setattr(robot.recovery_run, "return_value", object()),
    ],
    "robot_problem": [_set("blocking_error_codes", (1,)), _set("lid_open")],
    "map_unavailable": [
        lambda robot: setattr(robot.session.floor, "value", None),
        lambda robot: setattr(robot.session.floor.value, "rooms", []),
        lambda robot: setattr(
            robot.slam_map.floor_plan_is_current, "return_value", False
        ),
    ],
    "rooms_occupied": [
        lambda robot: setattr(robot.preview, "side_effect", PlanRoomsHeldError("held")),
    ],
}


@pytest.mark.parametrize(
    ("reason", "arrange"),
    [(reason, arrange) for reason, cases in WAITS.items() for arrange in cases],
)
async def test_a_plan_that_cannot_start_waits_an_hour(
    robot: Robot, reason: str, arrange: Callable[[Robot], None]
) -> None:
    arrange(robot)
    assert await robot.at(NINE) is None
    assert robot.schedules.waiting == {"s-1": reason}
    assert await robot.at(NINE + 59 * MINUTE) is None
    skipped = LastStart(NINE, "skipped", reason)
    assert await robot.at(NINE + 60 * MINUTE) == skipped
    assert robot.schedules.waiting == {}
    assert await robot.at(NINE + 61 * MINUTE) == skipped
    assert robot.calls == []


async def test_a_waiting_plan_starts_when_the_robot_is_free(robot: Robot) -> None:
    heard = MagicMock()
    robot.schedules.async_add_listener(heard)
    async with robot.lock:
        await robot.at(NINE)
        await robot.at(NINE + MINUTE)
        heard.assert_called_once_with()
    assert await robot.at(NINE + 2 * MINUTE) == LastStart(NINE, "started")
    assert len(robot.calls) == 1


async def test_a_schedule_of_the_robots_own_goes_first(robot: Robot) -> None:
    robot.robot_schedules.return_value = [
        SimpleNamespace(start_datetime_local=NINE + 2 * MINUTE)
    ]
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": "robot_busy"}
    assert await robot.at(NINE + 5 * MINUTE) == LastStart(NINE, "started")


def _refill(minute: int | None = 9 * 60 + 1, enabled: bool = True) -> StoredSchedule:
    return StoredSchedule(
        b"key", "revision", RefillSchedule(EVERY_DAY, minute, "UTC", enabled)
    )


async def test_a_refill_goes_first(robot: Robot) -> None:
    robot.refills.return_value = (_refill(),)
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": "robot_busy"}
    assert await robot.at(NINE + 4 * MINUTE) == LastStart(NINE, "started")


@pytest.mark.parametrize(
    "refill",
    [_refill(enabled=False), _refill(None), _refill(9 * 60 + 30), _refill(8 * 60)],
)
async def test_other_refills_hold_nothing_up(robot: Robot, refill: Any) -> None:
    robot.refills.return_value = (refill,)
    assert await robot.at(NINE) == LastStart(NINE, "started")


async def test_a_robot_without_refill_schedules_starts(robot: Robot) -> None:
    robot.refills.side_effect = EndpointUnsupportedError("sink_summons")
    assert await robot.at(NINE) == LastStart(NINE, "started")


async def test_refills_that_cannot_be_read_hold_the_start(robot: Robot) -> None:
    robot.refills.side_effect = MaticError
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": "robot_unavailable"}
    robot.refills.side_effect = None
    assert await robot.at(NINE + MINUTE) == LastStart(NINE, "started")


@pytest.mark.parametrize("change", ["removed", "robot"])
async def test_a_change_while_refills_are_read_counts(
    robot: Robot, change: str
) -> None:
    async def read(_kind: object) -> tuple[()]:
        if change == "removed":
            await robot.schedules.async_delete("s-1")
        else:
            robot.state.cleaning = True
        return ()

    robot.refills.side_effect = read
    await robot.at(NINE)
    assert robot.calls == []
    assert robot.schedules.waiting == (
        {} if change == "removed" else {"s-1": "robot_busy"}
    )


@pytest.mark.parametrize(
    ("reason", "arrange"),
    [
        ("plan_off", lambda robot: robot.plans["morning"].update(enabled=False)),
        (
            "plan_blocked",
            lambda robot: setattr(robot.preview, "side_effect", ValueError),
        ),
        (
            "daily_limit",
            lambda robot: setattr(
                robot.preview,
                "return_value",
                (None, {"rooms": [], "daily_limit_held_rooms": ["Kitchen"]}, None),
            ),
        ),
    ],
)
async def test_waiting_would_not_help(robot: Robot, reason, arrange) -> None:
    arrange(robot)
    assert await robot.at(NINE) == LastStart(NINE, "skipped", reason)
    assert robot.calls == []


async def test_a_time_missed_by_more_than_an_hour_is_skipped(robot: Robot) -> None:
    assert await robot.at(NINE + 60 * MINUTE) == LastStart(NINE, "skipped", "missed")
    assert robot.calls == []


async def test_a_refused_start_is_not_repeated(robot: Robot) -> None:
    robot.refusal = HomeAssistantError()
    assert await robot.at(NINE) == LastStart(NINE, "skipped", "not_started")
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 1


async def test_a_start_that_cannot_be_saved_is_not_made(
    robot: Robot, caplog: pytest.LogCaptureFixture
) -> None:
    with patch(
        "homeassistant.helpers.storage.Store._async_write_data",
        side_effect=WriteError,
    ):
        assert await robot.at(NINE) is None
    assert robot.calls == []
    assert "couldn't be saved" in caplog.text
    # The next look has it again.
    assert await robot.at(NINE + MINUTE) == LastStart(NINE, "started")


async def test_a_deleted_plan_takes_its_schedules_along(robot: Robot) -> None:
    robot.plans_changed()
    await robot.hass.async_block_till_done()
    assert len(robot.schedules.all) == 1
    del robot.plans["morning"]
    robot.plans_changed()
    await robot.hass.async_block_till_done()
    assert robot.schedules.all == ()
    assert await robot.at(NINE) is None


@pytest.mark.parametrize("first", [True, False])
@pytest.mark.parametrize("second", [True, False])
async def test_merging_keeps_the_switches_in_one_write(
    robot: Robot, first, second
) -> None:
    store = robot.schedules
    await store.async_put(_schedule(enabled=first))
    await store.async_put(_schedule(schedule_id="other", minute=480, enabled=second))
    with patch.object(
        store._store, "async_save", wraps=store._store.async_save
    ) as save:
        await store.async_save("morning", EVERY_DAY, 540, schedule_id="other")
    await store.async_load()
    (remaining,) = store.all
    assert remaining.enabled is (first or second)
    await robot.at(NINE)
    assert len(robot.calls) == int(first or second)
    save.assert_awaited_once()


@pytest.mark.parametrize("reload", [True, False])
async def test_overlapping_weekdays_share_one_claim(robot: Robot, reload: bool) -> None:
    store = robot.schedules
    await store.async_put(_schedule(weekdays=("monday",)))
    await store.async_save("morning", ("monday", "tuesday"), 540)
    await robot.at(NINE)
    if reload:
        await store.async_load()
    await robot.at(NINE + 5 * MINUTE)
    assert len(robot.calls) == 1
    assert [row.last for row in store.all] == [LastStart(NINE, "started")] * 2
    await robot.at(NINE + timedelta(days=1))
    assert len(robot.calls) == 2


async def test_weekday_order_does_not_create_a_second_schedule(robot: Robot) -> None:
    store = robot.schedules
    await store.async_save("morning", ("tuesday", "monday"), 540, schedule_id="s-1")
    await store.async_save("morning", ("monday", "tuesday"), 540)
    (row,) = store.all
    assert row.weekdays == ("monday", "tuesday")
    await store.async_load()
    assert store.all == (row,)


@pytest.mark.parametrize("fail_again", [True, False])
async def test_a_failed_enable_never_reaches_another_save(
    robot: Robot, fail_again
) -> None:
    store = robot.schedules
    off = _schedule(enabled=False)
    await store.async_put(off)
    save = store._store.async_save
    entered, release, last = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def write(data):
        if not entered.is_set():
            entered.set()
            await release.wait()
            raise HomeAssistantError
        if fail_again:
            await last.wait()
            raise HomeAssistantError
        await save(data)

    with patch.object(store._store, "async_save", write):
        first = asyncio.create_task(store.async_set_enabled(off, True))
        await entered.wait()
        other = asyncio.create_task(store.async_save("morning", ("friday",), 600))
        await asyncio.sleep(0)
        release.set()
        with pytest.raises(HomeAssistantError):
            await first
        last.set()
        if fail_again:
            with pytest.raises(HomeAssistantError):
                await other
        else:
            await other
    assert store.get("s-1") == off
    assert len(store.all) == (1 if fail_again else 2)
    await store.async_load()
    assert store.get("s-1") == off
    assert len(store.all) == (1 if fail_again else 2)
    await robot.at(NINE)
    assert not robot.calls


@pytest.mark.parametrize("change", ["off", "delete", "plan", "minute", "days"])
async def test_an_edit_queued_during_a_claim_cancels_dispatch(
    robot: Robot, change
) -> None:
    store = robot.schedules
    row = store.all[0]
    save = store._store.async_save
    entered, release = asyncio.Event(), asyncio.Event()

    async def write(data):
        if not entered.is_set():
            entered.set()
            await release.wait()
        await save(data)

    with patch.object(store._store, "async_save", write):
        robot.now = NINE
        robot.clock(NINE)
        await entered.wait()
        if change == "off":
            edit = store.async_set_enabled(row, False)
        elif change == "delete":
            edit = store.async_delete("s-1")
        else:
            edit = store.async_save(
                "other" if change == "plan" else "morning",
                ("tuesday",) if change == "days" else EVERY_DAY,
                600 if change == "minute" else 540,
                schedule_id="s-1",
            )
        task = asyncio.create_task(edit)
        await asyncio.sleep(0)
        release.set()
        await task
        await robot.hass.async_block_till_done(wait_background_tasks=True)
    assert robot.calls == []
    await store.async_load()
    assert all(row.last is None for row in store.all)


@pytest.mark.parametrize("stage", ["refills", "claim"])
@pytest.mark.parametrize("minutes", [-1, 60])
async def test_the_clock_still_has_to_be_in_the_hour(
    robot: Robot, stage, minutes
) -> None:
    save = robot.schedules._store.async_save

    async def delayed(data):
        robot.now = NINE + minutes * MINUTE
        if stage == "claim":
            await save(data)
        return ()

    if stage == "refills":
        robot.refills.side_effect = delayed
    else:
        robot.schedules._store.async_save = delayed
    await robot.at(NINE)
    assert not robot.calls


@pytest.mark.parametrize(
    ("zone", "hours", "starts"),
    [
        ("Etc/GMT+1", 1, 1),
        ("Etc/GMT-1", 23, 2),
        ("Pacific/Kiritimati", 10, 2),
        ("Etc/GMT+12", 12, 1),
    ],
)
async def test_a_local_minute_runs_once_across_zone_changes(
    robot: Robot, zone, hours, starts
) -> None:
    await robot.at(NINE)
    await robot.schedules.async_load()
    await robot.hass.config.async_set_time_zone(zone)
    shifted = NINE + timedelta(hours=hours)
    await robot.at(shifted)
    assert len(robot.calls) == starts
    await robot.at(shifted + timedelta(days=1))
    assert len(robot.calls) == starts + 1


@pytest.mark.parametrize("orphan", ["deleted", "Morning"])
async def test_an_orphan_cannot_block_or_redirect_a_start(robot: Robot, orphan) -> None:
    if orphan == "Morning":
        robot.entry.runtime_data.cleaning_plans.catalog.plan = lambda *_: robot.plans[
            "morning"
        ]
    await robot.schedules.async_put(
        _schedule(schedule_id="gone", plan_id=orphan, minute=539)
    )
    await robot.at(NINE)
    assert [call.data["plan"] for call in robot.calls] == ["morning"]
    assert robot.schedules.get("gone") is None


@pytest.mark.parametrize("container", [17, {"name": {}}])
async def test_a_bad_container_does_not_stop_loading(
    robot: Robot, hass_storage, container
) -> None:
    hass_storage[f"{DOMAIN}.plan_schedules.entry"]["data"]["schedules"] = container
    await robot.schedules.async_load()
    assert robot.schedules.all == ()


async def test_an_unsaved_orphan_does_not_block_another_plan(robot: Robot) -> None:
    store = robot.schedules
    await store.async_put(_schedule(schedule_id="gone", plan_id="missing", minute=539))
    save = store._store.async_save

    async def fail_cleanup(data):
        if len(data["schedules"]) == 1:
            raise HomeAssistantError
        await save(data)

    with patch.object(store._store, "async_save", fail_cleanup):
        await robot.at(NINE)
    assert [call.data["plan"] for call in robot.calls] == ["morning"]


@pytest.mark.parametrize("skip", [True, False])
async def test_a_queued_edit_wins_before_a_claim_or_skip(robot: Robot, skip) -> None:
    store = robot.schedules
    robot.plans["morning"]["enabled"] = not skip
    robot.now = NINE
    async with store._lock:
        edit = asyncio.create_task(
            store.async_save("evening", EVERY_DAY, 540, schedule_id="s-1")
        )
        await asyncio.sleep(0)
        robot.clock(NINE)
        await asyncio.sleep(0)
    await edit
    await robot.hass.async_block_till_done(wait_background_tasks=True)
    assert not robot.calls
    assert store.all[0].last is None
    assert store.all[0].plan_id == "evening"


async def test_the_plan_disappears_while_reading_refills(robot: Robot) -> None:
    async def read(_kind):
        robot.plans.clear()
        return ()

    robot.refills.side_effect = read
    await robot.at(NINE)
    assert robot.schedules.all == ()
    assert not robot.calls


async def test_a_claim_cannot_finish_on_a_new_target(robot: Robot) -> None:
    async def retarget(call: ServiceCall) -> None:
        robot.calls.append(call)
        await robot.schedules.async_save("evening", EVERY_DAY, 540, schedule_id="s-1")

    robot.hass.services.async_register(DOMAIN, "run_selected_plan", retarget)
    await robot.at(NINE)
    assert len(robot.calls) == 1
    await robot.schedules.async_load()
    assert robot.schedules.all[0].last is None


@pytest.mark.parametrize("stage", ["refills", "claim"])
async def test_a_zone_change_during_a_read_or_save_keeps_the_local_time(
    robot: Robot, stage
) -> None:
    save = robot.schedules._store.async_save

    async def west(data):
        await robot.hass.config.async_set_time_zone("Etc/GMT+1")
        if stage == "claim":
            await save(data)
        return ()

    if stage == "refills":
        robot.refills.side_effect = west
    else:
        robot.schedules._store.async_save = west
    await robot.at(NINE)
    assert not robot.calls
    await robot.schedules.async_load()
    await robot.at(NINE + timedelta(hours=1))
    assert len(robot.calls) == 1


async def test_a_failed_result_write_ends_this_look(robot: Robot) -> None:
    store = robot.schedules
    robot.plans["evening"] = {"name": "Evening", "enabled": True}
    await store.async_put(_schedule(schedule_id="other", plan_id="evening"))
    save = store._store.async_save

    async def write(data):
        if robot.calls:
            # After the first result fails, storage is writable again.
            store._store.async_save = save
            raise HomeAssistantError
        await save(data)

    store._store.async_save = write
    await robot.at(NINE)
    assert [call.data["plan"] for call in robot.calls] == ["morning"]
    await store.async_load()
    assert store.all[0].last == LastStart(NINE, "skipped", "interrupted")
    assert store.all[1].last is None
    await robot.at(NINE + MINUTE)
    assert [call.data["plan"] for call in robot.calls] == ["morning", "evening"]


async def test_a_cancelled_claim_releases_an_unchanged_overlapping_row(
    robot: Robot,
) -> None:
    store = robot.schedules
    await store.async_put(_schedule(schedule_id="other", weekdays=("monday",)))
    save = store._store.async_save
    edits = []

    async def write(data):
        store._store.async_save = save
        edits.append(asyncio.create_task(store.async_delete("s-1")))
        await asyncio.sleep(0)
        await save(data)

    store._store.async_save = write
    await robot.at(NINE)
    await asyncio.gather(*edits)
    assert not robot.calls
    await store.async_load()
    await robot.at(NINE + MINUTE)
    assert [call.data["plan"] for call in robot.calls] == ["morning"]


async def test_switching_off_during_dispatch_preserves_the_previous_result(
    robot: Robot,
) -> None:
    previous = LastStart(NINE - timedelta(days=1), "started")
    await robot.schedules.async_put(_schedule(last=previous))

    async def switch_off(call: ServiceCall) -> None:
        robot.calls.append(call)
        await robot.schedules.async_set_enabled(robot.schedules.all[0], False)
        raise HomeAssistantError

    robot.hass.services.async_register(DOMAIN, "run_selected_plan", switch_off)
    await robot.at(NINE)
    assert len(robot.calls) == 1
    await robot.schedules.async_load()
    assert not robot.schedules.all[0].enabled
    assert robot.schedules.all[0].last == previous
