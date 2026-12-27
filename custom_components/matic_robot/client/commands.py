"""Encode verified Hermes commands."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID, uuid4

from .wire_encoding import (
    bytes_field as _field,
)
from .wire_encoding import (
    fixed32_field as _fixed32,
)
from .wire_encoding import (
    fixed64_field as _fixed64,
)
from .wire_encoding import (
    float_field as _float_field,
)
from .wire_encoding import (
    varint as _varint,
)
from .wire_encoding import (
    varint_field as _varint_field,
)
from .wire_encoding import (
    wrapped_uuid as _wrapped_uuid,
)

# What a person can draw at once, for a custom area or a zone.
MAX_DRAWN_CIRCLES = 512
MIN_DRAWN_RADIUS = 0.05
MAX_DRAWN_RADIUS = 2.5


class UserCommand(StrEnum):
    """Fixed user commands with the official app's exact protobuf payloads.

    STOP, PAUSE, RESUME and DOCK were verified against a real robot. STAY_PUT
    and the emotes come from the app's own encoder and await a live check.
    """

    STOP = "stop"
    PAUSE = "pause"
    RESUME = "resume"
    DOCK = "dock"
    STAY_PUT = "stay_put"
    EMOTE_NOD = "emote_nod"
    EMOTE_SHAKE = "emote_shake"
    EMOTE_PIROUETTE = "emote_pirouette"
    EMOTE_SNAP = "emote_snap"


class CleaningMode(StrEnum):
    """Cleaning modes displayed by the Matic app."""

    VACUUM = "vacuum"
    MOP = "mop"
    BOTH = "vacuum_and_mop"


class CoverageSetting(StrEnum):
    """Supported coverage passes displayed by the Matic app."""

    QUICK = "quick"
    OPTIMAL = "standard"
    HEAVY_DUTY = "heavy_duty"
    STANDARD = OPTIMAL  # Backward-compatible Python alias.


_COVERAGE_SETTING_VALUES = {
    CoverageSetting.HEAVY_DUTY: 0,
    CoverageSetting.OPTIMAL: 1,
    CoverageSetting.QUICK: 2,
}


class StainKind(StrEnum):
    """What a stain clean is for, as the Matic app asks."""

    DRY = "dry"
    WET = "wet"


class HermesConnectionKind(StrEnum):
    """Connection origins supported by Matic's official Hermes client."""

    BLUETOOTH = "bluetooth"
    REMOTE = "remote"
    IP = "ip"
    HOSTNAME = "hostname"
    AVAHI = "avahi"


_COMMAND_PAYLOADS = {
    UserCommand.STOP: bytes.fromhex("7a040a022200"),
    UserCommand.PAUSE: bytes.fromhex("4801880101"),
    UserCommand.RESUME: bytes.fromhex("4801880100"),
    UserCommand.DOCK: bytes.fromhex("12042a020800"),
    UserCommand.STAY_PUT: bytes.fromhex("820100"),
    UserCommand.EMOTE_NOD: bytes.fromhex("12043a020a00"),
    UserCommand.EMOTE_SHAKE: bytes.fromhex("12043a021200"),
    UserCommand.EMOTE_PIROUETTE: bytes.fromhex("12043a022a00"),
    UserCommand.EMOTE_SNAP: bytes.fromhex("12043a024200"),
}

_SINK_REFILL_WAIT_SECONDS = 900
_FLOAT32_MAX = 3.4028234663852886e38
# {2: {2: {1: fixed64, 2: fixed64}}}: the history key around one session UUID.
_SESSION_KEY_LENGTH = 22
_SESSION_KEY_PREFIX = bytes.fromhex("1214121209")
_FIXED64_FIELD_2 = 0x11


def encode_user_command(command: UserCommand) -> bytes:
    """Return the exact official-app protobuf payload for a user command."""
    return _COMMAND_PAYLOADS[command]


def encode_mission_id(mission_id: int) -> bytes:
    """Encode a floor's mission ID, also the key of per-floor collections."""
    if not 0 <= mission_id <= 0xFFFFFFFF:
        raise ValueError("mission_id must fit in an unsigned 32-bit integer")
    return _fixed32(2, mission_id)


def encode_posture(*, x: float, y: float, heading: float) -> bytes:
    """Encode a NavigateTo Posture: wire-frame metres and a heading in radians.

    The heading travels as a unit complex {1: cos, 2: sin}. Zero values are left
    off the wire, as the app's encoder leaves them. This layout comes from the
    app's encoder; no robot has received a posture built here yet.
    """
    if (
        not all(math.isfinite(value) for value in (x, y, heading))
        or max(abs(x), abs(y)) > _FLOAT32_MAX
    ):
        raise ValueError("a posture needs finite float32 x, y and heading")
    rotation = _float_field(1, math.cos(heading)) + _float_field(2, math.sin(heading))
    return _float_field(1, x) + _float_field(2, y) + _field(4, rotation)


def encode_go_to_posture_command(
    *, mission_id: int, posture: bytes, await_refill: bool = False
) -> bytes:
    """Drive to a posture on this floor, in the app encoder's NavigateTo layout.

    Without a wait task this is the app's map-tap goal. It awaits a live check,
    so what the robot does on arrival is not recorded. ``await_refill`` adds
    the sink summon's wait: the robot waits up to 15 minutes, docking once
    refilled. The sink posture is sent exactly as read from
    ``sink_summon_locations``.
    """
    if not posture:
        raise ValueError("a posture is required")
    navigate_to = _field(1, posture) + _field(2, encode_mission_id(mission_id))
    if await_refill:
        wait = _varint_field(1, _SINK_REFILL_WAIT_SECONDS)
        navigate_to += _field(4, _field(1, _field(1, wait) + _varint_field(2, 0)))
    return _field(2, _field(4, navigate_to))


def encode_redo_coverage_command(session_key: bytes) -> bytes:
    """Clean a finished session again, as the Matic app's Clean again does.

    ``session_key`` is the session's ``coverage_session_history`` key, the
    session UUID in two wrappers, sent unchanged.
    """
    if (
        len(session_key) != _SESSION_KEY_LENGTH
        or session_key[:5] != _SESSION_KEY_PREFIX
        or session_key[13] != _FIXED64_FIELD_2
    ):
        raise ValueError("a cleaning-session history key is required")
    return _field(15, _field(3, session_key))


def encode_go_to_room_command(
    *, mission_id: int, partition_id: str, region_id: str
) -> bytes:
    """Drive to a room on this floor, with no wait task, like a plain NavigateTo.

    The app's own navigation sends a posture; firmware also accepts a room as
    the goal (NavigateTo field 5), which leaves the robot to choose the spot.
    """
    room_goal = _field(1, _field(1, _wrapped_uuid(str(UUID(partition_id))))) + _field(
        4, _field(2, _wrapped_uuid(str(UUID(region_id))))
    )
    navigate_to = _field(5, room_goal) + _field(2, encode_mission_id(mission_id))
    return _field(2, _field(4, navigate_to))


def encode_user_data(
    *,
    app_id: str,
    timezone_identifier: str,
    seconds_from_gmt: int,
    connection_kind: HermesConnectionKind = HermesConnectionKind.IP,
) -> bytes:
    """Encode the official local-client context sent after each connection."""
    app_id = str(UUID(app_id))
    if not timezone_identifier:
        raise ValueError("timezone_identifier must not be empty")
    if not -(1 << 63) <= seconds_from_gmt < (1 << 63):
        raise ValueError("seconds_from_gmt must fit in a signed 64-bit integer")
    timezone = _field(2, timezone_identifier.encode()) + _varint_field(
        3, seconds_from_gmt & ((1 << 64) - 1)
    )
    connection = {
        HermesConnectionKind.BLUETOOTH: _field(4, b""),
        HermesConnectionKind.REMOTE: _field(5, b""),
        HermesConnectionKind.IP: b"",
        HermesConnectionKind.HOSTNAME: _field(7, b""),
        HermesConnectionKind.AVAHI: _field(8, b""),
    }[connection_kind]
    return _field(1, _wrapped_uuid(app_id)) + _field(2, timezone) + connection


def encode_coverage_command(
    *,
    mission_id: int,
    partition_id: str,
    region_ids: Sequence[str],
    cleaning_mode: CleaningMode = CleaningMode.BOTH,
    coverage_setting: CoverageSetting = CoverageSetting.OPTIMAL,
    ordered: bool = False,
    command_id_factory: Callable[[], UUID] = uuid4,
    session_id: UUID | None = None,
    _region_settings: Sequence[CoverageSetting] | None = None,
    _region_modes: Sequence[CleaningMode] | None = None,
) -> bytes:
    """Encode a verified normal coverage command.

    UUIDs are used for command bookkeeping only. ``session_id`` pins the
    verified field-6 session identity when a tracked caller must prove which
    new native task accepted this command. The active mission, partition, and
    region identifiers come from the robot.
    """
    if not region_ids:
        raise ValueError("at least one region is required")

    partition_id = str(UUID(partition_id))
    normalized_regions = tuple(str(UUID(value)) for value in region_ids)
    settings = (
        tuple(_region_settings)
        if _region_settings is not None
        else (coverage_setting,) * len(normalized_regions)
    )
    if len(settings) != len(normalized_regions):
        raise ValueError("one coverage setting is required per region")
    modes = (
        tuple(_region_modes)
        if _region_modes is not None
        else (cleaning_mode,) * len(normalized_regions)
    )
    if len(modes) != len(normalized_regions):
        raise ValueError("one cleaning mode is required per region")
    goals = encode_coverage_goals(
        partition_id=partition_id,
        rooms=tuple(zip(normalized_regions, settings, modes, strict=True)),
        ordered=ordered,
        command_id_factory=command_id_factory,
    )
    coverage = (
        _field(2, _field(2, _field(1, b"")))
        + _field(3, encode_mission_id(mission_id))
        + _field(5, goals)
        + _field(
            6,
            _field(
                2,
                _wrapped_uuid(
                    str(session_id if session_id is not None else command_id_factory())
                ),
            ),
        )
        + _field(7, _field(1, _wrapped_uuid(str(command_id_factory()))))
    )
    return _field(15, _field(1, _field(3, coverage)))


@dataclass(frozen=True, slots=True)
class MixedCoverageCommands:
    """A normal start and an identity-preserving, live-verified goal update."""

    initial: bytes
    update: bytes
    session_id: str


def encode_mixed_coverage_commands(
    *,
    mission_id: int,
    partition_id: str,
    region_ids: Sequence[str],
    settings: Sequence[CoverageSetting],
    modes: Sequence[CleaningMode],
    command_id_factory: Callable[[], UUID] = uuid4,
    session_id: UUID | None = None,
) -> MixedCoverageCommands:
    """Prepare a normal start and a per-room goal update.

    The update must only be sent after observing this exact session cleaning
    its first room. Round IDs, floor identity and room order stay unchanged.
    """
    if (
        len(region_ids) < 2
        or len(settings) != len(region_ids)
        or len(modes) != len(region_ids)
    ):
        raise ValueError("mixed coverage requires settings for two or more rooms")
    settings = tuple(CoverageSetting(setting) for setting in settings)
    modes = tuple(CleaningMode(mode) for mode in modes)
    if len({str(UUID(region)) for region in region_ids}) != len(region_ids):
        raise ValueError("mixed coverage rooms must be distinct")
    initial_count = len(_coverage_specs(modes[0], 0))
    goal_ids = tuple(
        command_id_factory() for _ in range(len(region_ids) * initial_count)
    )
    session_id = session_id or command_id_factory()
    initial_command_id = command_id_factory()
    # START can begin under one mode/setting only. Keep it scoped to the first
    # room until the exact session is observed; the subsequent UPDATE carries
    # the complete ordered, per-room goals.
    initial_ids = iter((*goal_ids[:initial_count], initial_command_id))
    initial = encode_coverage_command(
        mission_id=mission_id,
        partition_id=partition_id,
        region_ids=region_ids[:1],
        cleaning_mode=modes[0],
        coverage_setting=settings[0],
        ordered=True,
        command_id_factory=lambda: next(initial_ids),
        session_id=session_id,
    )
    updated_ids: list[UUID] = []
    for index, mode in enumerate(modes):
        count = len(_coverage_specs(mode, 0))
        old_ids = goal_ids[index * initial_count : (index + 1) * initial_count]
        updated_ids.extend(old_ids[:count])
        updated_ids.extend(
            command_id_factory() for _ in range(max(0, count - initial_count))
        )
    update_ids = iter((*updated_ids, command_id_factory()))
    update = encode_coverage_command(
        mission_id=mission_id,
        partition_id=partition_id,
        region_ids=region_ids,
        cleaning_mode=modes[0],
        coverage_setting=settings[0],
        ordered=True,
        command_id_factory=lambda: next(update_ids),
        session_id=session_id,
        _region_settings=settings,
        _region_modes=modes,
    )
    return MixedCoverageCommands(initial, update, str(session_id))


def encode_custom_coverage_command(
    *,
    mission_id: int,
    circles: Sequence[tuple[float, float, float]],
    cleaning_mode: CleaningMode = CleaningMode.BOTH,
    coverage_setting: CoverageSetting = CoverageSetting.OPTIMAL,
    command_id_factory: Callable[[], UUID] = uuid4,
    session_id: UUID | None = None,
) -> bytes:
    """Encode an official-app-compatible drawn-circle coverage command.

    Circle coordinates use the same robot map coordinate system as room
    boundaries. A fresh synthetic partition ID is required by the custom-area
    target and contains no robot identity. A managed plan pins the field-6
    session identity, as it does for room coverage, so it can recognise its
    own mission; otherwise that identity is generated like the other IDs.
    """
    return _drawn_coverage_command(
        mission_id=mission_id,
        circles=circles,
        specs=_coverage_specs(
            cleaning_mode, _COVERAGE_SETTING_VALUES[coverage_setting]
        ),
        command_id_factory=command_id_factory,
        session_id=session_id,
    )


def encode_stain_command(
    *,
    mission_id: int,
    circle: tuple[float, float, float],
    kind: StainKind,
    session_id: UUID,
    command_id_factory: Callable[[], UUID] = uuid4,
) -> bytes:
    """Encode the app's Target stain clean: one drawn circle, mopped three times.

    A dry stain is vacuumed too. The mop goals carry setting 0, where every
    other clean sends Standard. Only the goals differ from a custom area.
    """
    mop = tuple(_coverage_spec(0, 0, 1, behavior) for behavior in range(4)) * 3
    vacuum = _coverage_specs(
        CleaningMode.VACUUM, _COVERAGE_SETTING_VALUES[CoverageSetting.STANDARD]
    )
    return _drawn_coverage_command(
        mission_id=mission_id,
        circles=(circle,),
        specs=vacuum + mop if kind is StainKind.DRY else mop,
        command_id_factory=command_id_factory,
        session_id=session_id,
    )


def _drawn_coverage_command(
    *,
    mission_id: int,
    circles: Sequence[tuple[float, float, float]],
    specs: Sequence[bytes],
    command_id_factory: Callable[[], UUID],
    session_id: UUID | None,
) -> bytes:
    """Encode one coverage command that runs every spec on the drawn circles."""
    custom_partition_id = str(command_id_factory())
    drawn_area = _drawn_area(circles)
    target = (
        _field(1, _field(1, _wrapped_uuid(custom_partition_id)))
        + _field(2, _field(3, drawn_area))
        + _field(3, _field(2, b""))
    )
    goals = b"".join(
        _field(
            2,
            _field(
                6,
                _field(1, _field(2, _wrapped_uuid(str(command_id_factory()))))
                + _field(3, spec),
            )
            + _field(7, target),
        )
        for spec in specs
    )
    coverage = (
        _field(2, _field(2, _field(1, b"")))
        + _field(3, encode_mission_id(mission_id))
        + _field(5, goals)
        + _field(
            6,
            _field(
                2,
                _wrapped_uuid(
                    str(session_id if session_id is not None else command_id_factory())
                ),
            ),
        )
        + _field(7, _field(1, _wrapped_uuid(str(command_id_factory()))))
    )
    return _field(15, _field(1, _field(3, coverage)))


class QueueAction(StrEnum):
    """Changes the app's queue sheet makes to a running clean."""

    SKIP = "skip"
    CLEAN_NEXT = "clean_next"
    CLEAN_AGAIN = "clean_again"
    # Every waiting room skipped at once: the clean ends after the current room.
    END_AFTER_CURRENT = "end_after_current"


class QueueChangeError(ValueError):
    """A queue change that the running clean cannot take."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class CoverageUpdateGoal:
    """One goal of a running task: its round ID, room and spec."""

    round_id: str
    region_id: str
    setting: int
    floor: int
    mode: int
    behavior: int


# The robot reports a Heavy Duty vacuum goal and a double-pass mop goal with
# setting 3. That value is never sent; the goal goes back as it was asked for.
_READBACK_SETTINGS = {0: 0, 1: 1}


def requeue_coverage_goals(
    goals: Sequence[CoverageUpdateGoal],
    *,
    action: QueueAction,
    current_region: str,
    target_region: str,
    cleaning_mode: CleaningMode | None = None,
    coverage_setting: CoverageSetting | None = None,
    round_id_factory: Callable[[], UUID] = uuid4,
) -> tuple[CoverageUpdateGoal, ...]:
    """Return the goal list the app sends for one queue change.

    ``goals`` is the robot's plan in order. Rooms before the current one are
    finished; the robot keeps them, so like the app this returns only the
    current room and the rooms after it. Kept goals keep their round IDs and
    goals for a room cleaned again get fresh ones.
    """
    # A room cleaned again after it finished appears twice, so the plan is
    # split into consecutive visits rather than grouped by room.
    visits: list[tuple[str, list[CoverageUpdateGoal]]] = []
    for goal in goals:
        if goal.setting == 3:
            goal = CoverageUpdateGoal(
                goal.round_id,
                goal.region_id,
                _READBACK_SETTINGS[goal.mode],
                goal.floor,
                goal.mode,
                goal.behavior,
            )
        if visits and visits[-1][0] == goal.region_id:
            visits[-1][1].append(goal)
        else:
            visits.append((goal.region_id, [goal]))
    queue = visits[queue_start_visit(visits, current_region) :]
    queued = [region for region, _goals in queue]
    if action is QueueAction.END_AFTER_CURRENT:
        if len(queue) == 1:
            raise QueueChangeError("last_room")
        del queue[1:]
    elif action is QueueAction.SKIP:
        if target_region not in queued:
            raise QueueChangeError("room_not_queued")
        if len(queue) == 1:
            raise QueueChangeError("last_room")
        del queue[queued.index(target_region)]
    elif action is QueueAction.CLEAN_NEXT:
        if target_region not in queued:
            raise QueueChangeError("room_not_queued")
        index = queued.index(target_region)
        if index <= 1:
            raise QueueChangeError("already_next")
        queue.insert(1, queue.pop(index))
    else:
        fresh = _fresh_goals(
            target_region,
            [
                goal
                for region, room in visits
                if region == target_region
                for goal in room
            ],
            cleaning_mode,
            coverage_setting,
            round_id_factory,
        )
        if target_region in queued:
            queue[queued.index(target_region)] = (target_region, fresh)
        else:
            queue.append((target_region, fresh))
    return tuple(goal for _region, room in queue for goal in room)


def queue_start_visit(
    visits: Sequence[tuple[str, Sequence[object]]], current_region: str
) -> int:
    """Return the index of the visit the robot is on: the room's last visit.

    A room appears twice only when it finished and was added again, and the
    robot reaches that second visit after the first.
    """
    for index in range(len(visits) - 1, -1, -1):
        if visits[index][0] == current_region:
            return index
    raise QueueChangeError("current_room_unknown")


def _fresh_goals(
    region_id: str,
    existing: Sequence[CoverageUpdateGoal],
    cleaning_mode: CleaningMode | None,
    coverage_setting: CoverageSetting | None,
    round_id_factory: Callable[[], UUID],
) -> list[CoverageUpdateGoal]:
    if not existing and (cleaning_mode is None or coverage_setting is None):
        # The plan no longer holds this room's goals, so its settings are unknown.
        raise QueueChangeError("room_settings_unknown")
    modes = {goal.mode for goal in existing}
    if cleaning_mode is None:
        cleaning_mode = (
            CleaningMode.VACUUM
            if modes == {0}
            else CleaningMode.MOP
            if modes == {1}
            else CleaningMode.BOTH
        )
    if coverage_setting is not None:
        setting = _COVERAGE_SETTING_VALUES[coverage_setting]
    else:
        setting = next(
            (goal.setting for goal in existing if goal.mode == 0),
            _COVERAGE_SETTING_VALUES[CoverageSetting.OPTIMAL],
        )
    fresh = []
    for setting_value, floor, mode, behavior in _coverage_spec_values(
        cleaning_mode, setting
    ):
        fresh.append(
            CoverageUpdateGoal(
                str(round_id_factory()),
                region_id,
                setting_value,
                floor,
                mode,
                behavior,
            )
        )
    return fresh


def encode_coverage_goal_update(
    *,
    mission_id: int,
    partition_id: str,
    session_id: str,
    goals: Sequence[CoverageUpdateGoal],
    command_id_factory: Callable[[], UUID] = uuid4,
) -> bytes:
    """Encode an ordered goal list for a task the robot is already running.

    This is the coverage command with the task's own session ID, as the app's
    queue sheet sends it; the robot replaces the goals still ahead of it.
    """
    if not goals:
        raise ValueError("at least one goal is required")
    partition_id = str(UUID(partition_id))
    encoded = b"".join(
        _field(
            1,
            _coverage_goal(
                partition_id=partition_id,
                region_id=str(UUID(goal.region_id)),
                spec=_coverage_spec(goal.setting, goal.floor, goal.mode, goal.behavior),
                command_id=str(UUID(goal.round_id)),
            ),
        )
        for goal in goals
    )
    coverage = (
        _field(2, _field(2, _field(1, b"")))
        + _field(3, encode_mission_id(mission_id))
        + _field(5, encoded)
        + _field(6, _field(2, _wrapped_uuid(str(UUID(session_id)))))
        + _field(7, _field(1, _wrapped_uuid(str(command_id_factory()))))
    )
    return _field(15, _field(1, _field(3, coverage)))


def _coverage_spec(setting: int, floor: int, mode: int, behavior: int) -> bytes:
    return (
        _varint_field(1, setting)
        + _varint_field(2, floor)
        + _varint_field(4, mode)
        + _varint_field(5, behavior)
    )


def _coverage_spec_values(
    cleaning_mode: CleaningMode, setting_value: int
) -> tuple[tuple[int, int, int, int], ...]:
    values: list[tuple[int, int, int, int]] = []
    if cleaning_mode in {CleaningMode.VACUUM, CleaningMode.BOTH}:
        values.extend(
            (setting_value, floor, 0, behavior)
            for floor in (0, 1)
            for behavior in range(4)
        )
    if cleaning_mode in {CleaningMode.MOP, CleaningMode.BOTH}:
        # The native app's strength selector controls vacuum coverage only.
        # Mop goals always request Standard; double-pass is a robot override.
        values.extend(
            (_COVERAGE_SETTING_VALUES[CoverageSetting.STANDARD], 0, 1, behavior)
            for behavior in range(4)
        )
    return tuple(values)


def _coverage_specs(
    cleaning_mode: CleaningMode, setting_value: int
) -> tuple[bytes, ...]:
    return tuple(
        _coverage_spec(*values)
        for values in _coverage_spec_values(cleaning_mode, setting_value)
    )


def encode_coverage_goals(
    *,
    partition_id: str,
    rooms: Sequence[tuple[str, CoverageSetting, CleaningMode]],
    ordered: bool,
    command_id_factory: Callable[[], UUID] = uuid4,
) -> bytes:
    """Encode every pass over each room, as a start and a schedule both carry them."""
    return b"".join(
        _field(
            1 if ordered else 2,
            _coverage_goal(
                partition_id=str(UUID(partition_id)),
                region_id=str(UUID(region_id)),
                spec=spec,
                command_id=str(command_id_factory()),
            ),
        )
        for region_id, setting, mode in rooms
        for spec in _coverage_specs(mode, _COVERAGE_SETTING_VALUES[setting])
    )


def _coverage_goal(
    *, partition_id: str, region_id: str, spec: bytes, command_id: str
) -> bytes:
    goal = _field(
        6,
        _field(1, _field(2, _wrapped_uuid(command_id))) + _field(3, spec),
    )
    target = (
        _field(1, _field(1, _wrapped_uuid(partition_id)))
        + _field(2, _field(1, b""))
        + _field(3, _field(3, _field(2, _wrapped_uuid(region_id))))
    )
    return goal + _field(7, target)


def encode_robot_name(name: str) -> bytes:
    """Encode the robot's new name for ``new_bot_name``."""
    return _field(1, name.encode())


def encode_floor_name(mission_id: int, name: str) -> bytes:
    """Encode one floor's new name for ``floor_command``."""
    return _field(
        3, _field(1, encode_mission_id(mission_id)) + _field(2, name.encode())
    )


def encode_room_name(
    mission_id: int, partition_id: str, room_id: str, name: str
) -> bytes:
    """Encode one room's new name for ``rename_area_command``.

    ``partition_id`` and ``room_id`` are the protocol UUIDs of the floor plan.
    """
    label = _field(2, _field(2, name.encode()))
    return _room_edit(mission_id, partition_id, 5, _room_reference(1, room_id) + label)


def encode_room_merge(
    mission_id: int, partition_id: str, room_ids: Sequence[str], name: str
) -> bytes:
    """Encode making adjacent rooms one, for ``rename_area_command``.

    Fields 1 and 2 are an older pair of rooms, which the app leaves out.
    """
    label = _field(3, _field(2, name.encode()))
    rooms = b"".join(_room_reference(4, room_id) for room_id in room_ids)
    return _room_edit(mission_id, partition_id, 6, label + rooms)


def encode_room_split(
    mission_id: int,
    partition_id: str,
    room_id: str,
    start: tuple[float, float],
    end: tuple[float, float],
) -> bytes:
    """Encode cutting a room along a line, for ``rename_area_command``.

    The line is in the map coordinates of room boundaries.
    """
    line = _field(
        2,
        b"".join(
            _field(
                number,
                b"".join(
                    _float_field(axis, value)
                    for axis, value in enumerate(point, 1)
                    if value
                ),
            )
            for number, point in enumerate((start, end), 1)
        ),
    )
    return _room_edit(mission_id, partition_id, 7, _room_reference(1, room_id) + line)


def encode_room_deletion(mission_id: int, partition_id: str, room_id: str) -> bytes:
    """Encode removing one room from the map, for ``rename_area_command``."""
    return _room_edit(mission_id, partition_id, 8, _room_reference(1, room_id))


def _room_reference(number: int, room_id: str) -> bytes:
    return _field(number, _field(2, _sparse_uuid(room_id)))


def _room_edit(mission_id: int, partition_id: str, action: int, edit: bytes) -> bytes:
    """Address one edit of a floor plan's rooms; ``action`` is its field."""
    return (
        _field(1, encode_mission_id(mission_id))
        + _field(4, _field(1, _sparse_uuid(partition_id)))
        + _field(action, edit)
    )


def encode_photo_deletion(photo_id: str) -> bytes:
    """Encode one photo's ID for ``delete_instamatic_snap``."""
    return _field(1, _sparse_uuid(photo_id))


def _sparse_uuid(value: str) -> bytes:
    """Encode a UUID message as edits carry it: without a word that is zero."""
    number = UUID(value).int
    words = (number >> 64, number & ((1 << 64) - 1))
    return _field(
        2, b"".join(_fixed64(n, word) for n, word in enumerate(words, 1) if word)
    )


def encode_tiptoe(field: str, value: int | bool) -> bytes:
    """Change one preference without replacing the other two."""
    if field == "enabled" and isinstance(value, bool):
        return _field(1, b"\x08\x01" if value else b"")
    if (
        field not in ("start", "end")
        or type(value) is not int
        or not 0 <= value < 86400
    ):
        raise ValueError("Invalid Tiptoe preference")
    return _field(
        2 if field == "start" else 3, _varint_field(1, value) if value else b""
    )


def _drawn_circle(x: float, y: float, radius: float) -> bytes:
    """Encode one drawn circle, in the map coordinates of room boundaries."""
    centre = _field(1, _float_field(1, x) + _float_field(2, y))
    return _field(1, centre + _float_field(2, radius))


def _drawn_area(circles: Sequence[tuple[float, float, float]]) -> bytes:
    """Encode the circles that together make one drawn shape."""
    if not circles:
        raise ValueError("at least one circle is required")
    if len(circles) > MAX_DRAWN_CIRCLES:
        raise ValueError(f"at most {MAX_DRAWN_CIRCLES} circles are supported")
    drawn = b""
    for circle in circles:
        if len(circle) != 3:
            raise ValueError("each circle must contain x, y, and radius")
        x, y, radius = (float(value) for value in circle)
        if not all(math.isfinite(value) for value in (x, y, radius)):
            raise ValueError("circle values must be finite")
        if not MIN_DRAWN_RADIUS <= radius <= MAX_DRAWN_RADIUS:
            raise ValueError(
                f"circle radius must be between {MIN_DRAWN_RADIUS} "
                f"and {MAX_DRAWN_RADIUS} meters"
            )
        drawn += _drawn_circle(x, y, radius)
    return _field(2, drawn)


def encode_zone_addition(
    *, mission_id: int, circles: Sequence[tuple[float, float, float]]
) -> bytes:
    """Encode the command that makes a drawn shape a zone; its channel sets the kind.

    With one circle the layout matches a sample from the app's encoder. Several
    circles repeat the field as a custom area does; no robot has received a zone
    drawn that way yet.
    """
    return _field(1, encode_mission_id(mission_id)) + _field(4, _drawn_area(circles))


def encode_zone_removal(*, mission_id: int, region_id: int) -> bytes:
    """Encode the command that removes one region; its channel sets the kind.

    ``region_id`` is field 2 of the region's ``zones`` key, 0 when left off.
    """
    if not 0 <= region_id <= 0xFFFFFFFF:
        raise ValueError("region_id must fit in an unsigned 32-bit integer")
    return _field(1, encode_mission_id(mission_id)) + _field(3, _varint(region_id))


def encode_floor_zone_addition(
    *,
    mission_id: int,
    floor_type: int,
    circles: Sequence[tuple[float, float, float]],
) -> bytes:
    """Encode the command that tells the robot what floor a drawn shape has.

    ``floor_type`` is 1 for hard floor or 2 for carpet. Like the zone commands,
    this matches a sample and awaits a check on a robot.
    """
    if floor_type not in (1, 2):
        raise ValueError("floor_type must be hard floor or carpet")
    return _field(1, encode_mission_id(mission_id)) + _field(
        2,
        _varint_field(2, floor_type) + _field(3, _drawn_area(circles)),
    )


def encode_floor_zone_removal(*, mission_id: int, region_id: int) -> bytes:
    """Encode the command that removes one floor zone by its UUID's integer."""
    if not 0 < region_id < 1 << 128:
        raise ValueError("region_id must be a UUID's integer")
    words = enumerate((region_id >> 64, region_id & ((1 << 64) - 1)), start=1)
    uuid = b"".join(_fixed64(number, word) for number, word in words if word)
    return _field(1, encode_mission_id(mission_id)) + _field(3, _field(2, uuid))
