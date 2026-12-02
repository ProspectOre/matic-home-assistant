"""Plan Entries tests."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import probatio
import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot.const import MAX_ROOM_SEQUENCE_SIZE
from custom_components.matic_robot.plan_model import (
    AreaInUseError,
    AreaLeg,
    CleaningRoom,
    DuplicatePlanAreaError,
    EmptyPlanError,
    PlanAreaLimitError,
    PlanAreaMapChangedError,
    PlanAreaMissingError,
    PlanDisabledError,
    leg_boundaries,
    leg_groups,
    plan_area_fingerprint,
    plan_entries,
    plan_floor_token,
    plan_legs,
    preview_legs,
    run_entries,
)
from custom_components.matic_robot.room_sequence import saved_plan_preview_token
from custom_components.matic_robot.service_plans import plan_request_error
from custom_components.matic_robot.service_schemas import SAVE_PLAN_SCHEMA
from tests.plan_entry_support import (
    ROOM_MAP,
    SERIAL,
    _area,
    _area_entry,
    _call,
    _context,
    _floor,
    _handler,
    _manager,
    _mixed_manager,
    _room,
    _room_entry,
)
from tests.service_fakes import registered_handler, registered_services


async def test_room_only_save_stores_identical_rooms_and_room_entries(hass) -> None:
    manager = await _manager(hass)
    rooms = [_room("room-kitchen", "vacuum_and_mop"), _room("room-study")]

    await manager.catalog.async_save_plan(
        SERIAL, "home", {"name": "Home", "rooms": rooms}
    )

    plan = manager.catalog.plan(SERIAL, "home")
    assert plan["rooms"] == rooms
    assert plan["entries"] == [_room_entry("room-kitchen"), _room_entry("room-study")]
    assert plan_entries(plan) == plan["entries"]


async def test_save_accepts_area_only_and_mixed_plans(hass) -> None:
    manager = await _manager(hass)

    await manager.catalog.async_save_plan(
        SERIAL,
        "spots",
        {"name": "Spots", "rooms": [], "entries": [_area_entry("rug")]},
    )
    await manager.catalog.async_save_plan(
        SERIAL,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [_room("room-kitchen"), _room("room-study")],
            "entries": [
                _room_entry("room-kitchen"),
                _area_entry("rug"),
                _room_entry("room-study"),
                _area_entry("mat", "mop", "standard"),
            ],
        },
    )

    assert manager.catalog.plan(SERIAL, "spots")["entries"] == [_area_entry("rug")]
    assert manager.catalog.plan(SERIAL, "spots")["rooms"] == []
    assert [
        entry["kind"] for entry in manager.catalog.plan(SERIAL, "mixed")["entries"]
    ] == [
        "room",
        "area",
        "room",
        "area",
    ]
    assert manager.catalog.plans_using_area(SERIAL, "rug") == ["mixed", "spots"]
    assert manager.catalog.plans_using_area(SERIAL, "mat") == ["mixed"]
    assert manager.catalog.plans_using_area(SERIAL, "missing") == []


@pytest.mark.parametrize(
    ("entries", "error", "message"),
    [
        ("not-a-list", ValueError, "entries are invalid"),
        (["not-an-entry"], ValueError, "entries are invalid"),
        ([{"kind": "zone"}], ValueError, "entries are invalid"),
        ([{"kind": "room", "room_id": ""}], ValueError, "entries are invalid"),
        (
            [{"kind": "room", "room_id": "room-kitchen", "cadence": {}}],
            ValueError,
            "entries are invalid",
        ),
        (
            [{**_area_entry("rug"), "cadence": {"mop_every_n": 2}}],
            ValueError,
            "entries are invalid",
        ),
        ([_area_entry("rug", "dust")], ValueError, "entries are invalid"),
        ([_area_entry("rug", "vacuum", "deep")], ValueError, "entries are invalid"),
        ([_area_entry("")], ValueError, "entries are invalid"),
        ([_room_entry("room-study")], ValueError, "do not match"),
        ([], ValueError, "do not match"),
        ([_area_entry("gone")], PlanAreaMissingError, "missing"),
        (
            [_area_entry("rug"), _area_entry("rug", "mop")],
            DuplicatePlanAreaError,
            "more than once",
        ),
    ],
)
async def test_save_rejects_invalid_entries_without_writing(
    hass, entries, error, message: str
) -> None:
    manager = await _manager(hass)
    manager.repository.store.async_save.reset_mock()
    areas_only = (
        isinstance(entries, list)
        and bool(entries)
        and all(
            isinstance(item, dict) and item.get("kind") == "area" for item in entries
        )
    )
    rooms = [] if areas_only else [_room("room-kitchen")]
    plan = {"name": "Home", "rooms": rooms, "entries": entries}

    with pytest.raises(error, match=message):
        await manager.catalog.async_save_plan(SERIAL, "home", plan)

    assert manager.catalog.plans(SERIAL) == {}
    manager.repository.store.async_save.assert_not_awaited()


async def test_save_rejects_more_areas_than_a_plan_can_hold(hass) -> None:
    manager = await _manager(hass)
    for index in range(MAX_ROOM_SEQUENCE_SIZE + 1):
        manager.repository.robot(SERIAL)["areas"][f"area-{index}"] = _area(_floor())
    entries = [_area_entry(f"area-{index}") for index in range(MAX_ROOM_SEQUENCE_SIZE)]

    await manager.catalog.async_save_plan(
        SERIAL, "many", {"name": "Many", "rooms": [], "entries": entries}
    )
    with pytest.raises(PlanAreaLimitError, match="at most 100 custom areas"):
        await manager.catalog.async_save_plan(
            SERIAL,
            "many",
            {
                "name": "Many",
                "rooms": [],
                "entries": [*entries, _area_entry(f"area-{MAX_ROOM_SEQUENCE_SIZE}")],
            },
        )
    assert (
        len(manager.catalog.plan(SERIAL, "many")["entries"]) == MAX_ROOM_SEQUENCE_SIZE
    )


def test_plan_entries_reads_unstamped_plans_and_rejects_corrupt_order() -> None:
    assert plan_entries({"rooms": [_room("room-kitchen"), "bad"]}) == [
        _room_entry("room-kitchen")
    ]
    assert plan_entries({}) == []
    assert plan_entries({"rooms": "corrupt"}) == []
    with pytest.raises(ValueError, match="do not match"):
        plan_entries({"rooms": [_room("room-kitchen")], "entries": []})
    with pytest.raises(ValueError, match="entries are invalid"):
        plan_entries({"rooms": [], "entries": [{"kind": "area"}]})


async def test_deleting_an_area_removes_it_from_every_plan_atomically(hass) -> None:
    manager = await _manager(hass)
    await manager.catalog.async_save_plan(
        SERIAL,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [_room("room-kitchen")],
            "entries": [_area_entry("rug"), _room_entry("room-kitchen")],
        },
    )
    await manager.catalog.async_save_plan(
        SERIAL,
        "spots",
        {
            "name": "Spots",
            "rooms": [],
            "entries": [_area_entry("mat"), _area_entry("rug")],
        },
        select=False,
    )
    await manager.catalog.async_select_area(SERIAL, "rug")
    listener = MagicMock()
    manager.repository.async_add_listener(SERIAL, listener)

    await manager.catalog.async_delete_area(SERIAL, "rug")

    assert "rug" not in manager.catalog.areas(SERIAL)
    assert manager.catalog.plan(SERIAL, "mixed")["entries"] == [
        _room_entry("room-kitchen")
    ]
    assert manager.catalog.plan(SERIAL, "spots")["entries"] == [_area_entry("mat")]
    assert manager.catalog.plans_using_area(SERIAL, "rug") == []
    assert manager.history.snapshot(SERIAL)["selected_area"] == "mat"
    listener.assert_called()


async def test_deleting_an_area_refuses_to_empty_a_plan(hass, caplog) -> None:
    manager = await _manager(hass)
    await manager.catalog.async_save_plan(
        SERIAL,
        "spots",
        {"name": "Rug only", "rooms": [], "entries": [_area_entry("rug")]},
    )
    await manager.catalog.async_save_plan(
        SERIAL,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [_room("room-kitchen")],
            "entries": [_room_entry("room-kitchen"), _area_entry("rug")],
        },
    )
    before = deepcopy(manager.repository.robot(SERIAL))
    manager.repository.store.async_save.reset_mock()

    with pytest.raises(AreaInUseError) as raised:
        await manager.catalog.async_delete_area(SERIAL, "rug")

    assert raised.value.plan_names == ("Rug only",)
    assert manager.repository.robot(SERIAL) == before
    manager.repository.store.async_save.assert_not_awaited()
    await hass.async_block_till_done()
    assert "Metadata persistence task failed" not in caplog.text


async def test_deleting_an_area_restores_plans_when_storage_fails(hass, caplog) -> None:
    manager = await _manager(hass)
    await manager.catalog.async_save_plan(
        SERIAL,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [_room("room-kitchen")],
            "entries": [_room_entry("room-kitchen"), _area_entry("rug")],
        },
    )
    before = deepcopy(manager.repository.robot(SERIAL))
    manager.repository.store.async_save = AsyncMock(
        side_effect=HomeAssistantError("disk")
    )

    with pytest.raises(HomeAssistantError, match="disk"):
        await manager.catalog.async_delete_area(SERIAL, "rug")

    assert manager.repository.robot(SERIAL) == before
    await hass.async_block_till_done()
    assert "Metadata persistence task failed" in caplog.text


async def test_deleting_an_unused_area_keeps_plans_untouched(hass) -> None:
    manager = await _manager(hass)
    await manager.catalog.async_save_plan(
        SERIAL, "home", {"name": "Home", "rooms": [_room("room-kitchen")]}
    )
    manager.repository.robot(SERIAL)["plans"]["legacy"] = {"rooms": "corrupt"}
    plans = deepcopy(manager.catalog.plans(SERIAL))

    await manager.catalog.async_delete_area(SERIAL, "rug")

    assert "rug" not in manager.catalog.areas(SERIAL)
    assert manager.catalog.plans(SERIAL) == plans


async def test_preview_rotates_rooms_and_areas_together_but_saved_order_is_exact(hass):
    floor = _floor()
    manager = await _mixed_manager(hass, floor)
    robot = manager.repository.robot(SERIAL)
    robot["rooms"] = {
        "room-kitchen": {"last_opportunity": "2026-01-04T00:00:00+00:00"},
        "room-study": {"last_opportunity": "2026-01-02T00:00:00+00:00"},
    }
    robot["area_history"]["rug"] = {
        "fingerprint": plan_area_fingerprint(robot["areas"]["rug"]),
        "last_opportunity": "2026-01-03T00:00:00+00:00",
    }
    # Mat and Hall are unattempted, so their saved relative order breaks the tie.
    preview = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    entries = preview["entries"]
    assert [e.get("room_id", e.get("area_id")) for e in entries] == [
        "mat",
        "room-hall",
        "room-study",
        "rug",
        "room-kitchen",
    ]
    assert [r["room_id"] for r in preview["rooms"]] == [
        "room-hall",
        "room-study",
        "room-kitchen",
    ]
    assert [r.get("room_id", r.get("area_id")) for r in preview["rotation"]] == [
        "mat",
        "room-hall",
        "room-study",
        "rug",
        "room-kitchen",
    ]
    assert entries[0]["cleaning_mode"] == "vacuum_and_mop"
    assert entries[3]["binding_fingerprint"] == plan_area_fingerprint(
        robot["areas"]["rug"]
    )
    assert preview["room_count"] == 3
    assert preview["area_count"] == 2
    # The executor receives exactly the preview's room order and area positions.
    legs = plan_legs(
        [
            CleaningRoom(
                **{
                    k: r[k]
                    for k in ("room_id", "name", "cleaning_mode", "coverage_setting")
                }
            )
            for r in preview["rooms"]
        ],
        run_entries(entries),
    )
    assert preview_legs(entries) == legs
    assert leg_boundaries(legs) == [1, 3, 4]
    assert [
        leg.area_id if isinstance(leg, AreaLeg) else [r.room_id for r in leg]
        for leg in legs
    ] == [
        "mat",
        ["room-hall", "room-study"],
        "rug",
        ["room-kitchen"],
    ]
    ordered = manager.planning.preview(
        SERIAL, ROOM_MAP, "mixed", intelligent=False, floor_plan=floor
    )
    assert [e.get("room_id", e.get("area_id")) for e in ordered["entries"]] == [
        "room-kitchen",
        "room-study",
        "rug",
        "mat",
        "room-hall",
    ]
    assert all(r["selection_reason"] == "saved_order" for r in ordered["rotation"])


async def test_preview_supports_area_only_plans(hass) -> None:
    floor = _floor()
    manager = await _manager(hass, floor)
    await manager.catalog.async_save_plan(
        SERIAL,
        "spots",
        {"name": "Spots", "rooms": [], "entries": [_area_entry("rug")]},
    )

    preview = manager.planning.preview(SERIAL, ROOM_MAP, "spots", floor_plan=floor)

    assert preview["rooms"] == []
    assert [entry["area_id"] for entry in preview["entries"]] == ["rug"]
    assert preview["room_count"] == 0
    assert preview["area_count"] == 1


async def test_room_only_preview_lists_room_entries_without_area_counts(
    hass,
) -> None:
    floor = _floor()
    manager = await _manager(hass, floor)
    await manager.catalog.async_save_plan(
        SERIAL, "home", {"name": "Home", "rooms": [_room("room-kitchen")]}
    )

    preview = manager.planning.preview(SERIAL, ROOM_MAP, "home")

    assert preview["entries"] == [{"kind": "room", **preview["rooms"][0]}]
    assert "area_count" not in preview
    manager.repository.robot(SERIAL)["plans"]["home"]["rooms"] = []
    manager.repository.robot(SERIAL)["plans"]["home"]["entries"] = []
    with pytest.raises(EmptyPlanError):
        manager.planning.preview(SERIAL, ROOM_MAP, "home")


async def test_preview_blocks_missing_and_stale_areas(hass) -> None:
    floor = _floor()
    manager = await _mixed_manager(hass, floor)

    with pytest.raises(PlanAreaMapChangedError):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed")
    with pytest.raises(PlanAreaMapChangedError):
        manager.planning.preview(
            SERIAL, ROOM_MAP, "mixed", floor_plan=_floor(mission_id=43)
        )
    manager.repository.robot(SERIAL)["areas"].pop("mat")
    with pytest.raises(PlanAreaMissingError):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    manager.repository.robot(SERIAL)["areas"]["mat"] = "corrupt"
    with pytest.raises(PlanAreaMissingError):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    manager.repository.robot(SERIAL)["plans"]["mixed"]["enabled"] = False
    with pytest.raises(PlanDisabledError):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    manager.repository.robot(SERIAL)["plans"]["mixed"]["enabled"] = True
    manager.repository.robot(SERIAL)["plans"]["mixed"]["rooms"].append("corrupt")
    with pytest.raises(ValueError, match="invalid room"):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    manager.repository.robot(SERIAL)["plans"]["mixed"]["rooms"] = "corrupt"
    manager.repository.robot(SERIAL)["plans"]["mixed"]["entries"] = [_area_entry("rug")]
    with pytest.raises(ValueError, match="invalid room"):
        manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)


async def test_preview_token_covers_area_binding_but_not_room_only_plans(
    hass,
) -> None:
    floor = _floor()
    manager = await _mixed_manager(hass, floor)
    token_inputs = {
        "entry_id": "entry",
        "floor_token": plan_floor_token(floor),
        "room_identities": {},
    }
    preview = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    token = saved_plan_preview_token(preview, **token_inputs)

    # Room-only previews hash exactly what they hashed before entries existed.
    room_only = {
        **preview,
        "entries": [{"kind": "room", **room} for room in preview["rooms"]],
    }
    legacy = {key: value for key, value in room_only.items() if key != "entries"}
    assert saved_plan_preview_token(
        room_only, **token_inputs
    ) == saved_plan_preview_token(legacy, **token_inputs)
    assert token != saved_plan_preview_token(room_only, **token_inputs)

    redrawn = deepcopy(preview)
    redrawn["entries"][2]["binding_fingerprint"] = "0" * 64
    assert saved_plan_preview_token(redrawn, **token_inputs) != token
    restated = deepcopy(preview)
    restated["entries"][2]["binding_status"] = "geometry_changed"
    assert saved_plan_preview_token(restated, **token_inputs) != token

    await manager.catalog.async_save_area(SERIAL, "rug", _area(floor, "Rug", 3.0))
    moved = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    assert saved_plan_preview_token(moved, **token_inputs) != token

    plan = manager.catalog.plan(SERIAL, "mixed")
    plan.pop("id")
    plan["entries"] = [
        {**entry, "smart_stop": True} if entry.get("area_id") == "rug" else entry
        for entry in plan["entries"]
    ]
    await manager.catalog.async_save_plan(SERIAL, "mixed", plan)
    changed = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    assert changed["smart_stop_entries"]["areas"] == ["rug"]
    assert saved_plan_preview_token(
        changed, **token_inputs
    ) != saved_plan_preview_token(moved, **token_inputs)


def test_leg_boundaries_mark_where_each_later_leg_starts() -> None:
    rooms = [
        CleaningRoom("a", "A", "vacuum", "standard"),
        CleaningRoom("b", "B", "mop", "standard"),
    ]
    area = AreaLeg("rug", "Rug", "vacuum", "quick", "f" * 64)
    assert leg_boundaries([]) == []
    assert leg_boundaries([rooms]) == []
    assert leg_boundaries([area]) == []
    assert leg_boundaries([area, area]) == [1]
    assert leg_boundaries([rooms[:1], area, rooms[1:]]) == [1, 2]
    assert leg_boundaries([area, rooms]) == [1]
    # A recovered 0.5 Smart Stop run still has one leg per room.
    assert leg_boundaries(leg_groups(rooms, single_room_missions=True)) == [1]


def test_entry_schemas_keep_room_and_area_exclusive() -> None:
    base = {"entity_id": ["vacuum.test"], "name": "Home"}
    parsed = SAVE_PLAN_SCHEMA(
        {
            **base,
            "rooms": [
                {"room": "Kitchen"},
                {"area": "Rug"},
                {"area": "Mat", "cleaning_mode": "mop", "coverage_setting": "quick"},
            ],
        }
    )
    assert parsed["rooms"][1] == {"area": "Rug"}
    assert parsed["rooms"][0] == {"room": "Kitchen"}
    for invalid in (
        {"room": "Kitchen", "area": "Rug"},
        {"area": "Rug", "cadence": {"mop_every_n": 2}},
        {"area": ""},
        "Rug",
    ):
        with pytest.raises(probatio.Invalid):
            SAVE_PLAN_SCHEMA({**base, "rooms": [invalid]})
    with pytest.raises(probatio.Invalid):
        SAVE_PLAN_SCHEMA({**base, "rooms": []})


async def test_save_plan_service_stores_areas_with_their_settings(hass) -> None:
    manager = await _manager(hass)

    saved = await _handler(
        hass,
        manager,
        "save_plan",
        SAVE_PLAN_SCHEMA,
        {
            "name": "Mixed",
            "rooms": [
                {"area": "Rug", "smart_stop": True},
                {"room": "Kitchen", "cleaning_mode": "vacuum"},
                {"area": "mat", "cleaning_mode": "mop", "coverage_setting": "quick"},
            ],
        },
    )
    spots = await _handler(
        hass,
        manager,
        "save_plan",
        SAVE_PLAN_SCHEMA,
        {"name": "Spots", "rooms": [{"area": "Rug"}]},
    )

    assert saved["plan"]["entries"] == [
        {**_area_entry("rug", "vacuum", "standard"), "smart_stop": True},
        _room_entry("room-kitchen"),
        _area_entry("mat", "mop", "quick"),
    ]
    assert saved["plan"]["rooms"] == [
        {
            "room_id": "room-kitchen",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "smart_stop": False,
            "smart_stop_threshold": 50,
        }
    ]
    assert saved["plan"]["room_order"] == ["room-kitchen"]
    assert spots["plan"]["rooms"] == []
    assert spots["plan"]["entries"] == [_area_entry("rug", "vacuum", "standard")]


@pytest.mark.parametrize(
    ("rooms", "floor", "key"),
    [
        ([{"area": "Missing"}], _floor(), "unknown_area"),
        ([{"area": "Rug"}], _floor(mission_id=43), "area_map_changed"),
        ([{"area": "Rug"}, {"area": "rug"}], _floor(), "duplicate_area"),
    ],
)
async def test_save_plan_service_rejects_unusable_areas(
    hass, rooms, floor, key: str
) -> None:
    manager = await _manager(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _handler(
            hass,
            manager,
            "save_plan",
            SAVE_PLAN_SCHEMA,
            {"name": "Spots", "rooms": rooms},
            floor,
        )

    assert raised.value.translation_key == key
    assert manager.catalog.plans(SERIAL) == {}


def test_plan_request_errors_translate_area_failures() -> None:
    assert plan_request_error(PlanAreaMissingError("x")).translation_key == (
        "plan_area_missing"
    )
    assert plan_request_error(PlanAreaMapChangedError("x")).translation_key == (
        "area_map_changed"
    )
    assert plan_request_error(DuplicatePlanAreaError("x")).translation_key == (
        "duplicate_area"
    )
    limit = plan_request_error(PlanAreaLimitError("x"))
    assert limit.translation_key == "plan_area_limit"
    assert limit.translation_placeholders == {"limit": str(MAX_ROOM_SEQUENCE_SIZE)}


@pytest.mark.parametrize(
    "cleaning_order", [{}, {"run_behavior": "intelligent"}, {"run_behavior": "ordered"}]
)
@pytest.mark.parametrize("plan", ["Mixed", "Spots"])
async def test_running_a_plan_with_areas_hands_its_run_order_to_the_executor(
    hass, cleaning_order: dict[str, str], plan: str
) -> None:
    floor = _floor()
    manager = await _mixed_manager(hass, floor)
    await manager.catalog.async_save_plan(
        SERIAL,
        "spots",
        {
            "name": "Spots",
            "rooms": [],
            "entries": [_area_entry("rug"), _area_entry("mat")],
        },
        select=False,
    )
    services = await registered_services(hass, manager)
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=MagicMock(floor=SimpleNamespace(value=floor)),
            client=MagicMock(),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, dict(ROOM_MAP)),
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as execute,
    ):
        await registered_handler(services, "run_selected_plan")(
            _call(hass, "run_selected_plan", {"plan": plan, **cleaning_order})
        )

    execute.assert_awaited_once()
    rooms = execute.await_args.args[5]
    entries = execute.await_args.kwargs["entries"]
    kwargs = execute.await_args.kwargs
    # Every area entry carries its fingerprint, in the preview's run order.
    assert all(
        entry["binding_fingerprint"]
        == plan_area_fingerprint(manager.catalog.areas(SERIAL)[entry["area_id"]])
        for entry in entries
        if entry["kind"] == "area"
    )
    assert [entry["room_id"] for entry in entries if entry["kind"] == "room"] == [
        room.room_id for room in rooms
    ]
    if plan == "Spots":
        assert rooms == []
        assert [entry["area_id"] for entry in entries] == ["rug", "mat"]
    else:
        assert {room.room_id for room in rooms} == set(ROOM_MAP)
        assert [entry["kind"] for entry in entries].count("area") == 2
    assert kwargs["floor_token"] == plan_floor_token(floor)
    assert kwargs["floor_is_current"]() is True
    kwargs["validate_prepared_run"]()
    assert manager.history.snapshot(SERIAL)["active_plan"] is None


async def test_running_a_room_only_plan_keeps_its_legacy_executor_call(hass) -> None:
    floor = _floor()
    manager = await _manager(hass, floor)
    await manager.catalog.async_save_plan(
        SERIAL, "home", {"name": "Home", "rooms": [_room("room-kitchen")]}
    )
    services = await registered_services(hass, manager)
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=MagicMock(floor=SimpleNamespace(value=floor)),
            client=MagicMock(),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, SERIAL, dict(ROOM_MAP)),
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as execute,
    ):
        await registered_handler(services, "run_selected_plan")(
            _call(hass, "run_selected_plan", {"plan": "Home"})
        )

    assert execute.await_args.kwargs["entries"] is None
    assert [room.room_id for room in execute.await_args.args[5]] == ["room-kitchen"]


async def test_preview_plan_service_returns_typed_entries(hass) -> None:
    floor = _floor()
    manager = await _mixed_manager(hass, floor)
    services = await registered_services(hass, manager)

    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=_context(floor),
    ):
        preview = await registered_handler(services, "preview_plan")(
            _call(hass, "preview_plan", {"plan": "Mixed"})
        )

    assert [entry["kind"] for entry in preview["entries"]] == [
        "room",
        "room",
        "area",
        "area",
        "room",
    ]
    assert len(preview["preview_token"]) == 64
