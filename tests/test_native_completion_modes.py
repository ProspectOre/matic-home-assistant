"""Synthetic command-specific native completion evidence."""

import asyncio
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.cleaning_session import (
    decode_cleaning_session,
)
from custom_components.matic_robot.client.coverage_receipts import native_session_hash
from custom_components.matic_robot.client.models import CleaningSessionRecord
from custom_components.matic_robot.managed_observation import (
    NativeRoomVerdict,
    async_adjudicate_room_end,
    async_verify_leg_completion,
)
from custom_components.matic_robot.managed_reconciliation import (
    _native_completion_match,
)
from custom_components.matic_robot.managed_run import (
    PlanCancelledError,
    RoomTakenOverError,
)
from custom_components.matic_robot.native_completion import (
    match_single_room_completions,
)
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.run_history import repeat_target
from tests.plans.fakes import memory_manager
from tests.session_fakes import FakeRobot
from tests.wire_builders import _bfield, _vfield


@pytest.mark.parametrize(
    "extra",
    [
        _vfield(7, 1),
        _bfield(7, b"\xff"),
        _bfield(6, _vfield(1, 1)),
        _bfield(6, _bfield(1, b"\xff")),
        _bfield(6, _bfield(1, _vfield(2, 0))),
        _bfield(6, _bfield(1, _bfield(2, b""))),
        _bfield(6, _bfield(1, _bfield(2, _bfield(3, b"Study")))),
    ],
)
def test_partial_legacy_history_is_readable_but_cannot_repeat(extra):
    room = _bfield(3, b"Study") + _vfield(5, 2)
    summary = _bfield(4, _bfield(1, _vfield(1, 1800000000))) + _bfield(
        6, _bfield(1, _bfield(2, room)) + _vfield(9, 0)
    )
    complete = decode_cleaning_session(_bfield(5, summary))
    assert complete and repeat_target(CleaningSessionRecord(b"key", complete))
    partial = decode_cleaning_session(_bfield(5, summary + extra))
    assert partial and partial.rooms == ("Study",)
    assert partial.room_scope_incomplete
    assert repeat_target(CleaningSessionRecord(b"key", partial)) is None


@pytest.mark.parametrize(
    ("first", "second"),
    [
        (_bfield(1, b"a"), _bfield(1, b"a")),
        (b"", _bfield(1, b"")),
        (_vfield(1, 0), b""),
        (_vfield(1, 7), _bfield(1, b"key")),
    ],
)
def test_legacy_duplicate_keys_preserve_names_without_repeat(first, second):
    def group(name, key):
        return _bfield(
            6,
            _bfield(1, key + _bfield(2, _bfield(3, name) + _vfield(5, 2))),
        )

    summary = (
        _bfield(4, _bfield(1, _vfield(1, 1800000000)))
        + group(b"Hall", first)
        + group(b"Study", second)
    )
    session = decode_cleaning_session(_bfield(5, summary))
    assert session and session.rooms == ("Hall", "Study")
    assert repeat_target(CleaningSessionRecord(b"key", session)) is None


def test_same_name_across_legacy_modes_cannot_prove_room_identity():
    def entry(key):
        return _bfield(
            1, _bfield(1, key) + _bfield(2, _bfield(3, b"Hall") + _vfield(5, 2))
        )

    summary = (
        _bfield(4, _bfield(1, _vfield(1, 1800000000)))
        + _bfield(6, entry(b"a"))
        + _bfield(7, entry(b"b"))
    )
    session = decode_cleaning_session(_bfield(5, summary))
    assert session and session.rooms == ("Hall",)
    assert repeat_target(CleaningSessionRecord(b"key", session)) is None


def test_conflicting_legacy_details_cannot_repeat():
    entry = _bfield(2, _bfield(3, b"Study")) + _bfield(2, _bfield(3, b"Kitchen"))
    summary = _bfield(4, _bfield(1, _vfield(1, 1800000000))) + _bfield(
        6, _bfield(1, entry)
    )
    payload = _bfield(5, summary)
    session = decode_cleaning_session(payload)
    assert session and session.rooms == ("Study",)
    assert repeat_target(CleaningSessionRecord(b"key", session)) is None
    assert decode_cleaning_session(payload + payload) is None


def test_conflicting_legacy_names_keep_history_without_repeat():
    room = _bfield(3, b"Study") + _bfield(3, b"Kitchen") + _vfield(5, 2)
    summary = _bfield(4, _bfield(1, _vfield(1, 1800000000))) + _bfield(
        6, _bfield(1, _bfield(2, room))
    )
    session = decode_cleaning_session(_bfield(5, summary))
    assert session and session.rooms == ("Study",)
    assert repeat_target(CleaningSessionRecord(b"key", session)) is None


def _session_payload(
    statuses: bytes | None,
    global_status: bytes = b"",
    mop_statuses: bytes | None = None,
) -> bytes:
    now = int(dt_util.utcnow().timestamp())
    summary = (
        _bfield(3, _bfield(1, _vfield(1, now - 60)))
        + _bfield(4, _bfield(1, _vfield(1, now - 5)))
        + global_status
    )
    for group, status in ((6, statuses), (7, mop_statuses)):
        if status is not None:
            room = _bfield(3, b"Study") + _bfield(4, _vfield(1, 30)) + status
            summary += _bfield(group, _bfield(1, _bfield(2, room)))
    return _bfield(5, summary)


@pytest.mark.parametrize("vacuum_status", [None, 0, 1, 2, 99])
@pytest.mark.parametrize("mop_status", [None, 0, 1, 2, 99])
@pytest.mark.parametrize("mode", ["vacuum", "mop", "vacuum_and_mop"])
async def test_native_mode_proof_matches_only_the_dispatched_mode(
    vacuum_status, mop_status, mode
):
    robot = FakeRobot()

    def status(value):
        return None if value is None else _vfield(5, value) + _vfield(6, 1)

    session = decode_cleaning_session(
        _session_payload(status(vacuum_status), mop_statuses=status(mop_status))
    )
    assert session is not None
    assert session.vacuum_completed_rooms == (("Study",) if vacuum_status == 2 else ())
    assert session.mop_completed_rooms == (("Study",) if mop_status == 2 else ())
    record = CleaningSessionRecord(b"synthetic-new", session)
    reader = AsyncMock(return_value=(record,))
    room = CleaningRoom("study", "Study", mode, "standard")
    dispatched = dt_util.utcnow() - timedelta(seconds=90)
    expected = {
        "vacuum": vacuum_status == 2,
        "mop": mop_status == 2,
        "vacuum_and_mop": vacuum_status == mop_status == 2,
    }[mode]
    duration = 60 if mode == "vacuum_and_mop" else 30
    evidence = []
    assert await async_adjudicate_room_end(
        reader,
        frozenset(),
        room,
        dispatched,
        robot=robot.port(),
        attempts=1,
        on_verified_completion=lambda ended, seconds: evidence.append((ended, seconds)),
    ) is (NativeRoomVerdict.COMPLETED if expected else NativeRoomVerdict.UNVERIFIED)
    assert evidence == ([(session.ended_at, duration)] if expected else [])
    leg = await async_verify_leg_completion(
        reader, frozenset(), [room], dispatched, robot=robot.port(), attempts=1
    )
    assert leg == (
        {"study": (session.ended_at, duration)}
        if expected
        else None
        if vacuum_status is mop_status is None
        else {}
    )
    native = _native_completion_match((record,), frozenset(), room, dispatched)
    assert native == ((record, duration) if expected else None)
    assert (
        _native_completion_match((record,), frozenset({record.key}), room, dispatched)
        is None
    )


def test_shared_single_room_matcher_bounds_ambiguity_and_honors_baseline():
    session = decode_cleaning_session(_session_payload(_vfield(5, 2) + _vfield(6, 1)))
    assert session is not None
    first = CleaningSessionRecord(b"synthetic-first", session)
    second = CleaningSessionRecord(b"synthetic-second", session)
    room = CleaningRoom("study", "Study", "vacuum", "standard")
    dispatched = dt_util.utcnow() - timedelta(seconds=90)
    arguments = {
        "room_name": room.name,
        "cleaning_mode": room.cleaning_mode,
        "dispatched_at": dispatched,
        "now": dt_util.utcnow(),
    }

    assert len(match_single_room_completions((first,), **arguments)) == 1
    assert len(match_single_room_completions((first, second), **arguments)) == 2
    assert (
        len(
            match_single_room_completions(
                (first, second), baseline={first.key}, **arguments
            )
        )
        == 1
    )


def test_shared_matcher_preserves_distinct_legacy_admission_rules():
    from custom_components.matic_robot.client.models import CleaningSession

    now = dt_util.utcnow()
    session = CleaningSession(
        started_at=(now - timedelta(seconds=60)).isoformat(),
        ended_at=(now - timedelta(seconds=5)).isoformat(),
        duration_seconds=55,
        rooms=("Study",),
        room_durations=(("Study", 55),),
        completed=True,
    )
    record = CleaningSessionRecord(b"synthetic-legacy", session)
    arguments = {
        "room_name": "Study",
        "cleaning_mode": "mop",
        "dispatched_at": now - timedelta(seconds=90),
        "now": now,
    }

    assert len(match_single_room_completions((record,), **arguments)) == 1
    assert (
        match_single_room_completions((record,), legacy_policy="room_list", **arguments)
        == ()
    )

    incomplete = CleaningSession(
        started_at=session.started_at,
        ended_at=session.ended_at,
        duration_seconds=55,
        rooms=("Study",),
        room_durations=(("Study", 55),),
        completed=False,
        completed_rooms=("Study",),
    )
    incomplete_record = CleaningSessionRecord(b"synthetic-incomplete", incomplete)
    assert (
        match_single_room_completions(
            (incomplete_record,), legacy_policy="room_list", **arguments
        )
        == ()
    )

    vacuum_evidence = CleaningSession(
        started_at=session.started_at,
        ended_at=session.ended_at,
        duration_seconds=55,
        rooms=("Study",),
        room_durations=(("Study", 55),),
        completed=False,
        completed_rooms=("Study",),
        vacuum_completed_rooms=("Study",),
    )
    vacuum_record = CleaningSessionRecord(b"synthetic-vacuum-proof", vacuum_evidence)
    vacuum_arguments = {**arguments, "cleaning_mode": "vacuum"}
    assert (
        len(
            match_single_room_completions(
                (vacuum_record,), legacy_policy="room_list", **vacuum_arguments
            )
        )
        == 1
    )


def test_shared_matcher_rejects_unsupported_legacy_policy():
    now = dt_util.utcnow()
    session = decode_cleaning_session(_session_payload(_vfield(5, 2) + _vfield(6, 1)))
    assert session is not None
    record = CleaningSessionRecord(b"synthetic-policy", session)

    with pytest.raises(ValueError, match="unsupported legacy"):
        match_single_room_completions(
            (record,),
            room_name="Study",
            cleaning_mode="vacuum",
            dispatched_at=now - timedelta(seconds=90),
            now=now,
            legacy_policy="unsupported",  # type: ignore[arg-type]
        )


@pytest.mark.parametrize(
    "statuses,global_status",
    [
        (_vfield(6, 2), b""),
        (_vfield(5, 3), b""),
        (_bfield(5, b"malformed"), b""),
        (_vfield(5, 2) + _vfield(5, 2), b""),
        (_vfield(5, 2), _vfield(5, 2)),
        (_vfield(5, 2), _bfield(5, b"malformed")),
    ],
)
@pytest.mark.parametrize("group", [6, 7])
def test_mode_proof_rejects_unknown_ambiguous_and_failed_results(
    statuses, global_status, group
):
    session = decode_cleaning_session(
        _session_payload(
            statuses if group == 6 else None,
            global_status,
            mop_statuses=statuses if group == 7 else None,
        )
    )
    assert session is not None
    assert session.vacuum_completed_rooms == ()
    assert session.mop_completed_rooms == ()
    assert session.combined_completed_rooms == ()


@pytest.mark.parametrize(
    "setting",
    [b"", _vfield(6, 1), _vfield(6, 2), _vfield(6, 99), _bfield(6, b"unknown")],
)
def test_coverage_setting_is_not_cleaning_status(setting):
    session = decode_cleaning_session(_session_payload(_vfield(5, 2) + setting))
    assert session.completed is True
    assert session.mode_results[0].status == "completed"
    assert session.vacuum_completed_rooms == ("Study",)
    assert session.combined_completed_rooms == ()


@pytest.mark.parametrize("mop_status", [None, 0, 1, 2])
def test_unscoped_history_does_not_infer_requested_modes_from_native_summaries(
    mop_status,
):
    from custom_components.matic_robot.llm_history import (
        _bounded_native_room_evidence,
    )

    session = decode_cleaning_session(
        _session_payload(
            _vfield(5, 2),
            mop_statuses=None if mop_status is None else _vfield(5, mop_status),
        )
    )
    # A native single-mode room summary can be true while combined proof is
    # absent. Neither the summary nor missing mop data identifies user intent.
    assert session.completed_rooms == (("Study",) if mop_status in (None, 2) else ())
    generic, _, _, _ = _bounded_native_room_evidence(session, 20, 5000)
    assert generic[0]["completed"] is None
    vacuum, _, _, _ = _bounded_native_room_evidence(
        session, 20, 5000, cleaning_mode="vacuum"
    )
    combined, _, _, _ = _bounded_native_room_evidence(
        session, 20, 5000, cleaning_mode="vacuum_and_mop"
    )
    assert vacuum[0]["completed"] is True
    assert vacuum[0]["duration_seconds"] == 30
    assert combined[0]["completed"] is (mop_status == 2)


@pytest.mark.parametrize(
    "mode", ["vacuum", "mop", "vacuum_and_mop", "absent", None, "unknown", 5]
)
@pytest.mark.parametrize("legacy", [False, True])
@pytest.mark.parametrize("admission", ["write", "load"])
async def test_restart_reconciliation_preserves_mode_admission(
    hass, mode, legacy, admission
):
    import json
    from types import SimpleNamespace

    from custom_components.matic_robot.client.models import (
        CleaningSession,
        FloorPlan,
        Room,
    )
    from custom_components.matic_robot.managed_reconciliation import (
        build_native_reconciliation,
        native_reconciliation_data,
    )
    from custom_components.matic_robot.managed_run import PreparedRoomDispatch
    from custom_components.matic_robot.plans import CleaningPlanManager

    room = CleaningRoom("study", "Study", "vacuum", "standard")
    dispatched = dt_util.utcnow() - timedelta(seconds=90)
    marker = native_reconciliation_data(
        build_native_reconciliation(
            "synthetic-plan",
            room,
            PreparedRoomDispatch((room,), None, dispatched),
            True,
            None,
            "f" * 64,
        )
    )
    assert marker["cleaning_mode"] == "vacuum"
    assert marker["coverage_setting"] == "standard"
    if mode == "absent":
        marker.pop("cleaning_mode")
    else:
        marker["cleaning_mode"] = mode
    manager = memory_manager(hass)
    await manager.ledger.async_mark_started("synthetic-serial", "synthetic-plan", room)
    await manager.ledger.async_mark_failed(
        "synthetic-serial",
        "synthetic-plan",
        room,
        "synthetic interruption",
        native_reconciliation=marker,
    )
    stored = json.loads(json.dumps(manager.repository.data))
    if admission == "load":
        # Malformed data can also arrive from a persisted pre-fix marker.
        stored["robots"]["synthetic-serial"]["pending_native_reconciliation"] = {
            **marker,
            "expires_at": (dt_util.utcnow() + timedelta(seconds=60)).isoformat(),
        }
    restarted = CleaningPlanManager(hass)
    restarted.repository.store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
    )
    await restarted.async_load()
    session = (
        CleaningSession(
            started_at=(dt_util.utcnow() - timedelta(seconds=60)).isoformat(),
            ended_at=(dt_util.utcnow() - timedelta(seconds=5)).isoformat(),
            duration_seconds=55,
            rooms=("Study",),
            completed_rooms=("Study",),
            room_durations=(("Study", 55),),
            completed=True,
        )
        if legacy
        else decode_cleaning_session(_session_payload(_vfield(5, 2) + _vfield(6, 1)))
    )
    record = CleaningSessionRecord(b"synthetic-new", session)
    floor = FloorPlan(
        1,
        "synthetic",
        b"synthetic",
        (
            Room(
                "study",
                "Study",
                "synthetic-study",
                b"synthetic-study",
                ((0, 0), (1, 0), (1, 1)),
            ),
        ),
    )
    await restarted.ledger.async_import_native_history(
        "synthetic-serial", floor, [record]
    )
    state = restarted.history.snapshot("synthetic-serial")
    result = state["plan_history"]["synthetic-plan"]["rooms"]["study"]
    valid_marker = mode in ("vacuum", "mop", "vacuum_and_mop", "absent")
    completed = valid_marker and (legacy or mode == "vacuum")
    assert result["last_result"] == ("completed" if completed else "failed")
    if completed and mode != "absent":
        assert result["cleaning_mode"] == mode
        assert result["coverage_setting"] == "standard"
    assert state["native_reconciliation_pending"] is (valid_marker and not completed)
    await restarted.ledger.async_import_native_history(
        "synthetic-serial", floor, [record]
    )
    assert restarted.history.snapshot("synthetic-serial")["plan_history"][
        "synthetic-plan"
    ]["rooms"]["study"].get("completed_runs", 0) == (1 if completed else 0)


@pytest.mark.usefixtures("midday")
async def test_seven_room_partial_session_credits_only_completed_requested_modes(hass):
    robot = FakeRobot()
    from custom_components.matic_robot.client.wire import first_bytes
    from custom_components.matic_robot.llm_history import (
        _bounded_native_room_evidence,
    )

    # Synthetic names, intervals and durations; omitted status is native zero.
    rows = [
        ("Study", 2, 1, 120, 20),
        ("Gallery", 2, 2, 100, 70),
        ("Store", 0, None, 0, None),
        ("Atrium", 2, 2, 160, 80),
        ("Den", 2, 2, 110, 50),
        ("Pantry", 2, 0, 60, 0),
        ("Utility", 0, 0, 0, 0),
    ]
    summary = first_bytes(_session_payload(None), 5)
    for group, status_index, duration_index in ((6, 1, 3), (7, 2, 4)):
        for row in rows:
            if row[status_index] is None:
                continue
            status = _vfield(5, row[status_index]) if row[status_index] else b""
            duration = _vfield(1, row[duration_index]) if row[duration_index] else b""
            detail = (
                _bfield(3, row[0].encode())
                + _bfield(4, duration)
                + status
                + _vfield(6, 1)
            )
            summary += _bfield(group, _bfield(1, _bfield(2, detail)))
    session = decode_cleaning_session(_bfield(5, summary))
    assert session.completed is False
    assert session.completed_rooms == ("Gallery", "Atrium", "Den")
    assert session.vacuum_completed_rooms == (
        "Study",
        "Gallery",
        "Atrium",
        "Den",
        "Pantry",
    )
    assert session.mop_completed_rooms == ("Gallery", "Atrium", "Den")
    reader = AsyncMock(return_value=(CleaningSessionRecord(b"synthetic-leg", session),))
    rooms = [
        CleaningRoom(row[0].lower(), row[0], "vacuum_and_mop", "standard")
        for row in rows
    ]
    evidence = await async_verify_leg_completion(
        reader,
        frozenset(),
        rooms,
        dt_util.utcnow() - timedelta(seconds=90),
        robot=robot.port(),
        attempts=1,
    )
    assert evidence == {
        "gallery": (session.ended_at, 170),
        "atrium": (session.ended_at, 240),
        "den": (session.ended_at, 160),
    }
    readout, _, _, count = _bounded_native_room_evidence(session, 20, 5000)
    assert count == 7
    reported = {item["room"]: item for item in readout}
    assert reported["Study"]["modes"] == {
        "vacuum": {"status": "completed", "duration_seconds": 120},
        "mop": {"status": "partial", "duration_seconds": 20},
    }
    assert reported["Store"]["visited"] is False
    assert reported["Utility"]["visited"] is False
    assert reported["Pantry"]["visited"] is True
    assert reported["Pantry"]["completed"] is None
    assert reported["Pantry"]["modes"]["mop"]["status"] == "unattempted"

    from custom_components.matic_robot.client.models import FloorPlan, Room

    manager = memory_manager(hass)
    floor = FloorPlan(
        1,
        "synthetic",
        b"synthetic",
        tuple(
            Room(row[0].lower(), row[0], row[0].lower(), b"synthetic-room", ())
            for row in rows
        ),
    )
    records = (CleaningSessionRecord(b"synthetic-leg", session),)
    assert await manager.ledger.async_import_native_history("synthetic", floor, records)
    history = manager.repository.robot("synthetic")["rooms"]
    for name in ("study", "gallery", "atrium", "den", "pantry"):
        assert history[name]["last_opportunity"] == session.ended_at
        assert not history[name].get("last_completed")
        assert history[name].get("completed_runs", 0) == 0
    for name in ("store", "utility"):
        assert not history.get(name, {}).get("last_opportunity")
    assert not await manager.ledger.async_import_native_history(
        "synthetic", floor, records
    )


@pytest.mark.parametrize("group", [6, 7])
def test_duplicate_room_results_cannot_credit_or_double_duration(group):
    from custom_components.matic_robot.client.wire import first_bytes

    payload = _session_payload(_vfield(5, 2))
    summary = first_bytes(payload, 5)
    duplicated = first_bytes(summary, 6)
    session = decode_cleaning_session(
        _bfield(5, summary + _bfield(group, duplicated) + _bfield(group, duplicated))
    )
    assert session.completed is None
    assert session.completed_rooms == ()
    assert session.mode_results[-1].status is None
    assert session.mode_results[-1].duration_seconds is None
    assert session.completed_rooms_for_mode("vacuum" if group == 6 else "mop") == ()


@pytest.mark.parametrize(
    "duration",
    [None, b"", _bfield(1, b"bad"), _vfield(1, 5) + _vfield(1, 6), b"\x0a\xff"],
)
async def test_combined_completion_requires_usable_duration_for_both_modes(duration):
    robot = FakeRobot()
    from custom_components.matic_robot.client.wire import first_bytes

    summary = first_bytes(_session_payload(_vfield(5, 2)), 5)
    mop = _bfield(3, b"Study") + _vfield(5, 2)
    if duration is not None:
        mop += _bfield(4, duration)
    session = decode_cleaning_session(
        _bfield(5, summary + _bfield(7, _bfield(1, _bfield(2, mop))))
    )
    reader = AsyncMock(
        return_value=(CleaningSessionRecord(b"synthetic-duration", session),)
    )
    room = CleaningRoom("study", "Study", "vacuum_and_mop", "standard")
    assert (
        await async_verify_leg_completion(
            reader,
            frozenset(),
            [room],
            dt_util.utcnow() - timedelta(seconds=90),
            robot=robot.port(),
            attempts=1,
        )
        == {}
    )
    assert session.room_durations_for_mode("mop") == ()
    assert session.room_durations_for_mode("vacuum") == (("Study", 30),)


def test_legacy_session_preserves_explicit_vacuum_evidence():
    from custom_components.matic_robot.client.models import CleaningSession

    session = CleaningSession(
        None,
        None,
        30,
        ("Study",),
        (("Study", 30),),
        None,
        vacuum_completed_rooms=("Study",),
    )
    assert session.completed_rooms_for_mode("vacuum") == ("Study",)
    assert session.completed_rooms_for_mode("vacuum_and_mop") == ()
    assert session.room_durations_for_mode("vacuum") == (("Study", 30),)


@pytest.mark.parametrize(
    ("identity", "cancel_during_read", "raises"),
    [
        (b"", False, None),
        (b"another-task", False, RoomTakenOverError),
        (None, False, RoomTakenOverError),
        (b"", True, PlanCancelledError),
    ],
)
@pytest.mark.parametrize("single_room", [True, False])
async def test_stale_pause_reads_the_native_session_before_calling_a_takeover(
    identity, cancel_during_read, raises, single_room
):
    """A water pause can outlive the native mission in the stored state."""
    key = bytes.fromhex("1214121209010203040506070811090a0b0c0d0e0f10")
    session_hash = native_session_hash(key)
    assert session_hash is not None
    session = decode_cleaning_session(_session_payload(_vfield(5, 2) + _vfield(6, 1)))
    reader = AsyncMock(return_value=(CleaningSessionRecord(key, session),))
    cancel_event = asyncio.Event()

    async def read_identity() -> bytes | None:
        if cancel_during_read:
            cancel_event.set()
        return identity

    robot = FakeRobot()
    robot.show("paused", current_area="Study")
    port = robot.port(session_identity=read_identity)
    room = CleaningRoom("study", "Study", "vacuum", "standard")
    dispatched = dt_util.utcnow() - timedelta(seconds=90)
    arguments = {
        "robot": port,
        "cancel_event": cancel_event,
        "attempts": 1,
        "session_hash": session_hash,
    }
    if single_room:
        verify = async_adjudicate_room_end(reader, None, room, dispatched, **arguments)
        expected = NativeRoomVerdict.COMPLETED
    else:
        verify = async_verify_leg_completion(
            reader, None, [room], dispatched, **arguments
        )
        expected = {"study": (session.ended_at, 30)}
    if raises is None:
        assert await verify == expected
    else:
        with pytest.raises(raises):
            await verify


async def test_stale_pause_without_a_session_hash_is_still_a_takeover():
    robot = FakeRobot()
    robot.show("paused", current_area="Study")
    session_identity = AsyncMock(return_value=b"")
    with pytest.raises(RoomTakenOverError):
        await async_verify_leg_completion(
            AsyncMock(return_value=()),
            frozenset(),
            [CleaningRoom("study", "Study", "vacuum", "standard")],
            dt_util.utcnow() - timedelta(seconds=90),
            robot=robot.port(session_identity=session_identity),
            attempts=1,
        )
    session_identity.assert_not_awaited()


@pytest.mark.parametrize("own_record", [True, False])
@pytest.mark.parametrize("name", ["Study", "Den"])
async def test_only_the_missions_own_record_may_name_other_rooms(own_record, name):
    """Rooms the owner added join the mission's record, or replace a finished one."""
    key = bytes.fromhex("1214121209010203040506070811090a0b0c0d0e0f10")
    session = decode_cleaning_session(_session_payload(_vfield(5, 2) + _vfield(6, 1)))
    assert session is not None
    session = replace(session, rooms=(name, "Hall"))
    reader = AsyncMock(return_value=(CleaningSessionRecord(key, session),))
    room = CleaningRoom("study", "Study", "vacuum", "standard")
    dispatched = dt_util.utcnow() - timedelta(seconds=90)
    credits: list[object] = []
    arguments = {
        "robot": FakeRobot().port(),
        "attempts": 1,
        "session_hash": native_session_hash(key) if own_record else None,
    }

    for report in (None, lambda ended, seconds: credits.append(seconds)):
        verdict = await async_adjudicate_room_end(
            reader,
            frozenset(),
            room,
            dispatched,
            observed_at=dt_util.utcnow().isoformat(),
            on_verified_completion=report,
            **arguments,
        )
        assert verdict is (
            NativeRoomVerdict.COMPLETED if own_record else NativeRoomVerdict.UNVERIFIED
        )
    assert credits == ([30 if name == "Study" else None] if own_record else [])
    if name == "Study":
        leg = await async_verify_leg_completion(
            reader, frozenset(), [room], dispatched, **arguments
        )
        assert leg == ({"study": (session.ended_at, 30)} if own_record else None)
