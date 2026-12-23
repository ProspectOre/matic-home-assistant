"""Upgrade and rollback drill phases, run by scripts/upgrade_drill.py.

The file name keeps pytest from collecting it in the normal suite. Each phase
runs in its own process against one Home Assistant config directory, so the
integration's stores are real files that carry over between phases and
between code versions. The script runs the seed, downgrade and restore phases
from a checkout of the older release, and the refused phase from this one
when the older release is below the upgrade floor.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from aiohttp.test_utils import TestClient
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import RunningSimulator, SimulatedRobot
from .plan_run import PlanRun, expect_finished
from .sim_config_entry import entry_data
from .sim_mission import two_room_floor

ENTRY_ID = "matic-upgrade-drill"
PLAN = "evening"
AREA_ID = "entry_rug"
AREA_PLAN = "entry-area"
SMART_STOP_PLAN = "smart-stop-room"
SMART_STOP_AREA_PLAN = "smart-stop-area"
LEGACY_AREA_ID = "legacy_rug"
# The older release's button for its default plan, turned on and renamed, and
# its selector for that default, turned on.
RUN_BUTTON = "button.drill_run_plan"
PLAN_SELECTOR = "select.drill_default_plan"
# Entities the older release has only for its default plan and area.
DEFAULT_ENTITIES = (
    ("button", "run_selected_plan"),
    ("button", "clean_selected_area"),
    ("select", "saved_cleaning_plan"),
    ("select", "custom_cleaning_area"),
    ("sensor", "next_cleaning_room"),
)


def _scene(page_x: int = 0) -> bytes:
    """Build a deterministic, valid synthetic scene across both code versions."""
    from tests.test_slam_history import _scene as make_scene

    return make_scene(page_x=page_x)


def _legacy_snapshot_id() -> str:
    return hashlib.sha256(_scene()).hexdigest()[:24]


async def _write_retention_examples(history: Any) -> None:
    """Persist automatic, kept, and trashed records in the v2 store."""
    start = datetime(2026, 10, 1, tzinfo=UTC)
    records = []
    for index in range(1, 4):
        scene = _scene(index)
        assert await history.async_add(
            scene,
            index,
            created_at=start + timedelta(minutes=index * 10),
        )
        record = next(
            snapshot
            for snapshot in history.catalog()
            if snapshot.snapshot_id == hashlib.sha256(scene).hexdigest()[:24]
        )
        records.append(record)

    kept = records[1]
    await history.async_mutate(
        "keep",
        [kept.record_id],
        expected_generation=history.generation,
        request_id="upgrade-drill-keep",
        name="Synthetic kept map",
    )
    trashed = records[2]
    await history.async_mutate(
        "keep",
        [trashed.record_id],
        expected_generation=history.generation,
        request_id="upgrade-drill-keep-before-trash",
        name="Synthetic deleted map",
    )
    await history.async_mutate(
        "delete",
        [trashed.record_id],
        expected_generation=history.generation,
        request_id="upgrade-drill-trash",
        allow_kept=True,
    )
    assert {item.retention for item in history.catalog()} >= {
        "automatic",
        "kept",
        "trash",
    }


def _plan_store() -> Path:
    return Path(os.environ["MATIC_DRILL_CONFIG"]) / ".storage" / "matic_robot.plans"


def _floor_plan() -> Any:
    """The simulator's floor as the integration decodes it, in either release."""
    from custom_components.matic_robot.client.floor_plan import decode_floor_plans

    (floor_plan,) = decode_floor_plans(two_room_floor().encode())
    return floor_plan


def _add_legacy_area() -> None:
    """Store a second area with the whole-floor v1 binding 0.3 releases wrote."""
    from custom_components.matic_robot.area_binding import binding_for_floor_plan

    path = _plan_store()
    store = json.loads(path.read_text())
    (robot,) = store["data"]["robots"].values()
    robot["areas"][LEGACY_AREA_ID] = {
        **robot["areas"][AREA_ID],
        "name": "Legacy rug",
        "circles": [{"x": 3.0, "y": 0.75, "radius": 0.25}],
        "map_binding": binding_for_floor_plan(_floor_plan()),
    }
    robot["areas"][LEGACY_AREA_ID].pop("outline", None)
    path.write_text(json.dumps(store))


def _stored_binding_version(area_id: str) -> int:
    (robot,) = json.loads(_plan_store().read_text())["data"]["robots"].values()
    return robot["areas"][area_id]["map_binding"]["version"]


@pytest.fixture(autouse=True)
async def frontend(frontend: None) -> None:
    """Load the e2e frontend stand-in in every phase.

    The frontend package is not a test dependency, so the real component
    fails to set up wherever it isn't installed.
    """


@pytest.fixture(autouse=True)
def registries(hass: HomeAssistant) -> None:
    """Restore what the registries held when the previous phase stopped.

    The test Home Assistant starts with empty registries instead of loading
    the config directory's, so recreate the Area the vacuum maps its Kitchen
    room to, the vacuum's entity options, where 0.5 keeps the floor catalogs,
    and the entities of the default plan and area and of each saved one.
    """
    ar.async_get(hass).async_create("Kitchen")
    path = Path(os.environ["MATIC_DRILL_CONFIG"]) / ".storage" / "core.entity_registry"
    if not path.exists():
        return
    registry = er.async_get(hass)
    for stored in json.loads(path.read_text())["data"]["entities"]:
        domain, object_id = stored["entity_id"].split(".", 1)
        unique_id = stored["unique_id"]
        if stored["platform"] != DOMAIN or not (
            domain == "vacuum"
            or any(
                domain == old and unique_id.endswith(f"_{key}")
                for old, key in DEFAULT_ENTITIES
            )
            or "_run_plan_" in unique_id
            or "_clean_area_" in unique_id
        ):
            continue
        entity = registry.async_get_or_create(
            domain,
            DOMAIN,
            unique_id,
            suggested_object_id=object_id,
            disabled_by=(
                er.RegistryEntryDisabler(stored["disabled_by"])
                if stored["disabled_by"]
                else None
            ),
        )
        for options_domain, options in stored["options"].items():
            registry.async_update_entity_options(
                entity.entity_id, options_domain, options
            )


async def _save_custom_area(plan: PlanRun, client: TestClient) -> None:
    """Seed the area through the HTTP contract shared by both releases."""
    response = await client.post(
        f"/api/matic_robot/areas/{plan.entry.entry_id}",
        json={
            "name": "Entry rug",
            "circles": [{"x": 1.0, "y": 0.75, "radius": 0.25}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
    )
    assert response.status == 200, await response.text()
    assert await response.json() == {"id": AREA_ID}


@pytest.fixture
def hass_storage() -> dict[str, Any]:
    """Keep stores as files in the drill's config directory."""
    return {}


@pytest.fixture
def hass_config_dir() -> str:
    return os.environ["MATIC_DRILL_CONFIG"]


@pytest.fixture
def config_entry(simulator: RunningSimulator, credential: Any) -> MockConfigEntry:
    """The same entry ID in every phase, so per-entry stores carry over."""
    return MockConfigEntry(
        domain=DOMAIN,
        entry_id=ENTRY_ID,
        title=simulator.robot.name,
        unique_id=simulator.robot.serial_number,
        data=entry_data(simulator, credential),
        version=1,
        minor_version=3,
    )


async def _run_plan(plan: PlanRun, robot: SimulatedRobot) -> None:
    """Run the saved two-room plan to its verified finish."""
    await plan.start_service("run_selected_plan", plan=PLAN)
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    await plan.poll()
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )


async def _run_area_plan(plan: PlanRun, robot: SimulatedRobot) -> None:
    """Run the single-area managed plan and retain owned-session history."""
    plan.finished.clear()
    plan.docked.clear()
    plan.area_events.clear()
    await plan.start_service("run_selected_plan", plan=AREA_PLAN)
    assert robot.session is not None
    assert robot.session.current_visit is not None
    assert robot.session.current_visit.custom_area
    await plan.wait_for_area_accepted("entry_rug")
    robot.finish_room()
    robot.finish_session()
    event_name, event = await plan.wait_for_area_result()
    assert event_name == "area_finished", (
        event_name,
        event.get("reason_code"),
        event.get("cause"),
    )
    robot.arrive_at_dock()
    await plan.wait_for_docked()
    assert plan.task is not None
    async with asyncio.timeout(30):
        while not plan.task.done() or not plan.finished:
            await plan.poll()
    plan.error = plan.task.exception()
    finished = plan.finished[-1]
    assert finished["outcome"] == "completed", finished
    expect_finished(
        finished,
        "completed",
        "all_rooms_verified",
        0,
        "returning",
        "docked",
        rooms=0,
    )


async def _run_smart_stop_room_plan(plan: PlanRun, robot: SimulatedRobot) -> None:
    """Run the one-room plan used to qualify the legacy 73% setting."""
    plan.finished.clear()
    plan.docked.clear()
    await plan.start_service("run_selected_plan", plan=SMART_STOP_PLAN)
    assert robot.session is not None and robot.session.current_visit is not None
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    await plan.poll()
    assert plan.task is not None
    async with asyncio.timeout(30):
        while not plan.task.done() or not plan.finished:
            await plan.poll()
    plan.error = plan.task.exception()
    expect_finished(
        plan.finished[-1], "completed", "all_rooms_verified", 1, "docked", rooms=1
    )


async def _run_smart_stop_area_plan(plan: PlanRun, robot: SimulatedRobot) -> None:
    """Run the single-area plan used to qualify its migrated switch."""
    plan.finished.clear()
    plan.docked.clear()
    plan.area_events.clear()
    await plan.start_service("run_selected_plan", plan=SMART_STOP_AREA_PLAN)
    assert robot.session is not None and robot.session.current_visit is not None
    assert robot.session.current_visit.custom_area
    await plan.wait_for_area_accepted("entry_rug")
    robot.finish_room()
    robot.finish_session()
    event_name, event = await plan.wait_for_area_result()
    assert event_name == "area_finished", (
        event_name,
        event.get("reason_code"),
        event.get("cause"),
    )
    robot.arrive_at_dock()
    await plan.wait_for_docked()
    assert plan.task is not None
    async with asyncio.timeout(30):
        while not plan.task.done() or not plan.finished:
            await plan.poll()
    plan.error = plan.task.exception()
    expect_finished(
        plan.finished[-1],
        "completed",
        "all_rooms_verified",
        0,
        "returning",
        "docked",
        rooms=0,
    )


def _turn_on_default_entities(hass: HomeAssistant, robot: SimulatedRobot) -> None:
    """Turn on the older release's Run plan button and plan selector.

    The matching area button and selector stay off, as they start.
    """
    registry = er.async_get(hass)
    for domain, key, entity_id in (
        ("button", "run_selected_plan", RUN_BUTTON),
        ("select", "saved_cleaning_plan", PLAN_SELECTOR),
    ):
        old = registry.async_get_entity_id(
            domain, DOMAIN, f"{robot.serial_number}_{key}"
        )
        assert old is not None
        registry.async_update_entity(old, disabled_by=None, new_entity_id=entity_id)


def _check_saved_item_buttons(hass: HomeAssistant, plan: PlanRun) -> None:
    """The old button now runs what was the default plan, and every saved plan
    and area has its own. Nothing of the defaults is left."""
    registry = er.async_get(hass)
    serial = plan.entry.unique_id
    for domain, key in DEFAULT_ENTITIES:
        assert not registry.async_get_entity_id(domain, DOMAIN, f"{serial}_{key}")
    stored = plan.entry.runtime_data.cleaning_plans.repository.robot(serial)
    assert not {"selected_plan", "selected_area"} & stored.keys()
    buttons = {
        entity.unique_id.removeprefix(f"{serial}_"): entity
        for entity in er.async_entries_for_config_entry(registry, plan.entry.entry_id)
        if entity.domain == "button"
    }
    assert {key for key in buttons if key.startswith(("run_plan_", "clean_area_"))} == {
        *(f"run_plan_{plan_id}" for plan_id in stored["plans"]),
        *(f"clean_area_{area_id}" for area_id in stored["areas"]),
    }
    assert buttons[f"run_plan_{PLAN}"].entity_id == RUN_BUTTON
    for key, entity in buttons.items():
        if key.startswith(("run_plan_", "clean_area_")):
            assert entity.disabled_by is None
            assert hass.states.get(entity.entity_id) is not None
    (issue,) = (
        issue
        for (domain, issue_id), issue in ir.async_get(hass).issues.items()
        if domain == DOMAIN and issue_id.startswith("default_plan_removed")
    )
    assert issue.translation_placeholders["entities"] == f"- `{PLAN_SELECTOR}`"


async def _settle(plan: PlanRun) -> None:
    """Poll a few times so recovery can settle a run left by an earlier phase."""
    for _ in range(3):
        await plan.poll()


async def test_seed(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, hass_client
) -> None:
    """Older release: save a plan with a room schedule, finish one run and
    leave a second one cleaning when Home Assistant stops."""
    history = plan.entry.runtime_data.slam_history
    assert await history.async_add(
        _scene(),
        1,
        created_at=datetime(2026, 10, 1, tzinfo=UTC),
    )
    await history.async_shutdown()
    await _save_custom_area(plan, await hass_client())
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id=PLAN,
        name="Evening",
        run_behavior="ordered",
        rooms=[
            {
                "room": "Kitchen",
                "cleaning_mode": "vacuum",
                "cadence": {"mop_every_n": 3},
            },
            {"room": "Study", "cleaning_mode": "vacuum"},
        ],
    )
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id=AREA_PLAN,
        name="Entry area",
        run_behavior="ordered",
        rooms=[{"area": "Entry rug"}],
        select=False,
    )
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id=SMART_STOP_PLAN,
        name="Smart Stop room",
        run_behavior="ordered",
        rooms=[{"room": "Kitchen", "cleaning_mode": "vacuum"}],
        select=False,
    )
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id=SMART_STOP_AREA_PLAN,
        name="Smart Stop area",
        run_behavior="ordered",
        rooms=[{"area": "Entry rug"}],
        select=False,
    )
    _turn_on_default_entities(hass, robot)
    await _run_plan(plan, robot)
    await _run_area_plan(plan, robot)
    await _run_smart_stop_room_plan(plan, robot)
    await _run_smart_stop_area_plan(plan, robot)
    plan.finished.clear()
    await plan.start_service("run_selected_plan", plan=PLAN)
    robot.finish_room()
    await plan.poll()
    assert await hass.config_entries.async_unload(plan.entry.entry_id)
    await hass.async_block_till_done()
    _add_legacy_area()


async def test_upgrade(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    """Newer release on the older stores: settle the interrupted run, then
    run the saved plan again. Setup converts the 0.5 area's binding to v7 and
    leaves the v1 area as saved, invalid until it is redrawn. The button that
    ran the default plan becomes that plan's own."""
    from custom_components.matic_robot.area_binding import (
        AreaBindingStatus,
        area_binding_status,
    )

    assert _stored_binding_version(AREA_ID) == 7
    assert _stored_binding_version(LEGACY_AREA_ID) == 1
    _check_saved_item_buttons(hass, plan)
    await _settle(plan)
    await _run_plan(plan, robot)
    if os.environ.get("MATIC_DRILL_SKIP_AREA_PLAN") != "1":
        await _run_area_plan(plan, robot)
    await _run_smart_stop_room_plan(plan, robot)
    await _run_smart_stop_area_plan(plan, robot)
    # The seed's completed area run still counts after conversion.
    stored = plan.entry.runtime_data.cleaning_plans.repository.robot(
        plan.entry.unique_id
    )
    assert stored["area_history"][AREA_ID]["completed_runs"] == 4
    assert stored["rotations"][AREA_PLAN]["areas"][AREA_ID]["completed_runs"] == 2
    assert (
        area_binding_status(stored["areas"][LEGACY_AREA_ID], _floor_plan())
        is AreaBindingStatus.INVALID
    )
    assert _stored_binding_version(LEGACY_AREA_ID) == 1
    history = plan.entry.runtime_data.slam_history
    assert any(item.snapshot_id == _legacy_snapshot_id() for item in history.catalog())
    await _write_retention_examples(history)
    await history.async_shutdown()


@pytest.mark.parametrize("floor", [None])
async def test_migrate(hass: HomeAssistant, config_entry: MockConfigEntry) -> None:
    """Newer release on a copy of the seeded stores, against a robot with no
    map. Nothing can resend a map page, so the script finds on disk only the
    pages the migration wrote."""
    config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(config_entry.entry_id)
    await hass.async_block_till_done()


async def test_refused(hass: HomeAssistant, config_entry: MockConfigEntry) -> None:
    """Newer release on stores below its floor: it asks for 0.5.4 and does
    not start. The script checks that no store file changed."""
    from custom_components.matic_robot.migrations import UPGRADE_ISSUE_ID

    config_entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    assert ir.async_get(hass).async_get_issue(DOMAIN, UPGRADE_ISSUE_ID)


async def test_downgrade(
    plan: PlanRun, hass_client: Any, caplog: pytest.LogCaptureFixture
) -> None:
    """0.5.4 starts on 0.6's stores and hides the area 0.6 converted.

    It reads 0.6's plan store but not the v7 binding, so Matic Map lists that
    area as invalid without its circles. The v1 area 0.6 left as saved is
    one 0.5.4 still converts, so it stays usable. 0.5.4 keeps a temporary,
    empty timeline instead of reading the v2 history file; the script checks
    that the file is unchanged.
    """
    response = await (await hass_client()).get(
        f"/api/matic_robot/areas/{plan.entry.entry_id}"
    )
    assert response.status == 200, await response.text()
    areas = {area["id"]: area for area in (await response.json())["areas"]}
    assert areas[AREA_ID]["status"] == "invalid"
    assert areas[AREA_ID]["circles"] == []
    assert _stored_binding_version(AREA_ID) == 7
    assert areas[LEGACY_AREA_ID]["status"] == "current"
    assert areas[LEGACY_AREA_ID]["circles"] == [{"x": 3.0, "y": 0.75, "radius": 0.25}]
    assert _stored_binding_version(LEGACY_AREA_ID) == 3
    assert set(plan.entry.runtime_data.cleaning_plans.plans(plan.entry.unique_id)) == {
        PLAN,
        AREA_PLAN,
        SMART_STOP_PLAN,
        SMART_STOP_AREA_PLAN,
    }
    assert not plan.entry.runtime_data.slam_history.catalog()
    assert not [
        record
        for record in caplog.records
        if record.levelno >= logging.ERROR and DOMAIN in record.name
    ]


async def test_restore(plan: PlanRun, robot: SimulatedRobot) -> None:
    """The older release operates normally on the matching v1 backup."""
    history = plan.entry.runtime_data.slam_history
    assert any(item.snapshot_id == _legacy_snapshot_id() for item in history.catalog())
    await _settle(plan)
    await _run_plan(plan, robot)
    if os.environ.get("MATIC_DRILL_SKIP_AREA_PLAN") != "1":
        await _run_area_plan(plan, robot)
    await _run_smart_stop_room_plan(plan, robot)
    if os.environ.get("MATIC_DRILL_SKIP_SMART_STOP_AREA_PLAN") != "1":
        await _run_smart_stop_area_plan(plan, robot)
