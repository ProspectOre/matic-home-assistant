"""Typed client models."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Literal

from .stop_reason import stop_reason_name
from .tiptoe_codec import Tiptoe

# Labels backed by physical observations and the OEM 1.182.1 decoder replay.
# Keep raw Hermes codes alongside names; this is not a firmware-wide guarantee.
# https://github.com/ProspectOre/matic-home-assistant/issues/382
OBSERVED_ERROR_NAMES = {
    205: "Bag missing",
    206: "Bag full",
    207: "Lid open (observed with code 207)",
    220: "Mopping water unavailable",
}


@dataclass(frozen=True, slots=True)
class RobotInfo:
    """Identity and connection metadata returned by a Matic robot."""

    serial_number: str
    name: str
    hostname: str
    port: int
    ip4_address: str
    ip6_address: str
    encrypted: bool
    requires_auth: bool
    network_auth: bool
    hardware_revision: str
    # False when the robot did not answer and only the pinned identity is known.
    answered: bool = True


class RobotActivity(StrEnum):
    """Stable high-level activity derived from verified Hermes states."""

    ERROR = "error"
    PAUSED = "paused"
    CLEANING = "cleaning"
    HEADING_TO_SINK = "heading_to_sink"
    WAITING_FOR_REFILL = "waiting_for_refill"
    RETURNING = "returning"
    CHARGING = "charging"
    DOCKED = "docked"
    READY = "ready"


class CleaningPhase(StrEnum):
    """Part of a room the robot is cleaning, as the Matic app names it."""

    INTERIOR = "interior"
    EDGES = "edges"
    TOEKICKS = "toekicks"


# ``kabuki_state`` reports the current goal's behavior as 130 plus the goal's
# behavior number. Live runs paired 132 with the app's toekicks text and both
# 131 and 133 with edge text; 130 is the remaining interior pass.
CLEANING_PHASE_CODES: dict[int, CleaningPhase] = {
    130: CleaningPhase.INTERIOR,
    131: CleaningPhase.EDGES,
    132: CleaningPhase.TOEKICKS,
    133: CleaningPhase.EDGES,
}


class BrushRollPrompt(StrEnum):
    """What the robot asks about its brush roll."""

    CLEAN = "clean"
    FEEDBACK = "feedback"


class CuesVoiceStatus(StrEnum):
    """Privacy-safe Matic Cues voice lifecycle reported by the robot."""

    DISABLED = "disabled"
    LISTENING_FOR_WAKE_WORD = "listening_for_wake_word"
    LISTENING_FOR_INTENT = "listening_for_intent"
    THINKING_FOR_INTENT = "thinking_for_intent"
    CLASSIFIED = "classified"
    REJECTED = "rejected"


class CuesGestureStatus(StrEnum):
    """Privacy-safe Matic Cues gesture lifecycle reported by the robot."""

    AWAITING_POINTED_TARGET = "awaiting_pointed_target"
    POINTED_TARGET_ACCEPTED = "pointed_target_accepted"
    NO_TARGET_FOUND = "no_target_found"
    FACING_USER = "facing_user"
    PERSON_NOT_FOUND = "person_not_found"
    FOLLOWING = "following"


class CuesIntent(StrEnum):
    """Automation-safe intent classifications exposed by Matic Cues."""

    CLEAN = "clean"
    CLEAN_ALL = "clean_all"
    DOCK = "dock"
    GO_AWAY = "go_away"
    NAVIGATE = "navigate"
    PAUSE = "pause"
    REDO_LAST_CLEAN = "redo_last_clean"
    RESUME = "resume"
    SINK_SUMMON = "sink_summon"
    STOP = "stop"
    FOLLOW_PERSON = "follow_person"
    POINT_TO_CLEAN = "point_to_clean"
    UNKNOWN = "unknown"


_CHARGING_TO_RESUME = (120, 302)

# A robot sent this from the moment its lid was opened until it was closed.
LID_OPEN_ERROR = 207

# Robot error-list codes with a verified meaning: the bag codes from the native
# KabukiDisplayedError mapping in the Matic 1.167.0 Android client, the lid from
# a robot. Every other code (live firmware also sends 304) is reported as unknown.
ROBOT_ALERTS: dict[int, str] = {
    205: "bag_missing",
    206: "bag_full",
    LID_OPEN_ERROR: "lid_open",
}
# The alerts about the bag, which a robot can stop for in the middle of a clean.
BAG_ERRORS = frozenset({205, 206})
# The state code of a robot standing where it is, off its dock.
PARKED = 109
# The state code of a robot on its way home, which it can report up to 8 seconds
# after it set off.
CLEAN_ENDED = 105
ROBOT_ALERT_OPTIONS = ("none", *ROBOT_ALERTS.values(), "unknown")


@dataclass(frozen=True, slots=True)
class RobotOperationalState:
    """Verified fields from the local ``kabuki_state`` property."""

    battery_percentage: int | None
    state_codes: tuple[int, ...]
    error_codes: tuple[int, ...]
    charging_idle: bool
    charging: bool
    low_charge: bool
    paused: bool
    cleaning: bool
    returning: bool
    software_version: str | None = None
    release_channel: str | None = None
    current_area: str | None = None
    previous_area: str | None = None
    robot_profile: str | None = None
    cues_voice_status: CuesVoiceStatus | None = None
    cues_voice_intent: CuesIntent | None = None
    cues_gesture_status: CuesGestureStatus | None = None
    following_person: bool | None = None
    bag_full: bool | None = None
    bag_missing: bool | None = None
    # As last reported: unlike ``error_codes``, it waits for no second sighting.
    lid_open: bool = False
    heading_to_sink: bool = False
    waiting_for_refill: bool = False
    brush_roll: BrushRollPrompt | None = None
    # The robot plays its holiday songs only while it reports that season.
    holiday_music: bool = False
    # Unnamed codes carried over from the dock; see ``StandingErrors``.
    standing_error_codes: frozenset[int] = frozenset()

    @property
    def blocking_error_codes(self) -> tuple[int, ...]:
        """Return the error codes that can mean something stopped the robot.

        An open lid is no such error: the robot goes on once it is closed.
        """
        return tuple(
            code
            for code in self.error_codes
            if code not in self.standing_error_codes and code != LID_OPEN_ERROR
        )

    @property
    def halting_bag_codes(self) -> tuple[int, ...]:
        """Return the bag errors of a robot that stands still off its dock.

        A robot paused itself 0.4 seconds after it first reported a full bag. It
        has stopped for the bag, so this waits for no second sighting.
        """
        if not self.paused and (
            self.cleaning or self.returning or PARKED not in self.state_codes
        ):
            return ()
        return tuple(code for code in self.error_codes if code in BAG_ERRORS)

    @property
    def asks_only_for_care(self) -> bool:
        """Return whether every error that could stop the robot has a known meaning.

        A missing or full bag, or missing mopping water, asks somebody to do
        something. A code without a known meaning proves nothing.
        """
        return all(code in OBSERVED_ERROR_NAMES for code in self.blocking_error_codes)

    @property
    def docked_with_known_alert(self) -> bool:
        """Return whether the robot is docked with no task and only asks for care.

        A known alert stops no clean by itself: a clean it interrupts keeps its
        cleaning or paused flag.
        """
        return (
            self.is_charging
            and not (self.cleaning or self.paused or self.returning)
            and not self.waiting_for_refill
            and self.asks_only_for_care
        )

    @property
    def refill_trip(self) -> bool:
        """Return whether the robot left its clean to get its water refilled."""
        return self.cleaning and (self.heading_to_sink or self.waiting_for_refill)

    @property
    def held_by_lid(self) -> bool:
        """Return whether the robot stands still in its clean with the lid open.

        The robot reports no pause for it. It keeps its task flag, drops its
        cleaning phase, and cleans on by itself once the lid is closed.
        """
        return not self.paused and self.activity is RobotActivity.PAUSED

    @property
    def clean_under_way(self) -> bool:
        """Return whether the robot cleans, or will once its lid is closed."""
        return self.activity is RobotActivity.CLEANING or self.held_by_lid

    @property
    def stopped_by_lid(self) -> bool:
        """Return whether an open lid is all that says why the robot stopped.

        What became of its clean shows once the lid is closed.
        """
        return self.lid_open and self.activity is RobotActivity.READY

    @property
    def activity(self) -> RobotActivity:
        """Return a conservative high-level state without inventing semantics."""
        # Pausing is an explicit user or robot action and outranks the dock and a
        # latched warning: an error code beside a retained task or on the dock
        # (see below), which stays visible through ``error_codes`` / ``problem``.
        # A paused robot with an error code and neither is stopped by a real
        # error, and reports ``ERROR``. A full bag is no such error: the robot
        # waits for a new one and then resumes the clean it paused.
        # The Matic app ranks the refill wait above a pause and the cleaning
        # flag, and only charging to resume (120, 302) above it.
        if self.waiting_for_refill and not self.charging_to_resume:
            return RobotActivity.WAITING_FOR_REFILL
        if self.paused and (
            self.cleaning
            or self.is_charging
            or self.bag_full
            or not self.blocking_error_codes
        ):
            return RobotActivity.PAUSED
        # During a clean the app shows the drive to the sink as cleaning,
        # heading to the sink; without a clean it is ordinary navigation.
        if self.refill_trip:
            return RobotActivity.HEADING_TO_SINK
        if self.returning:
            return RobotActivity.RETURNING
        # Firmware can retain task and warning flags while the robot is
        # physically docked, both during recharge-and-resume and ordinary
        # charging.  Unless the robot is paused or returning (checked above),
        # physical charging wins as the HA vacuum activity; raw warning
        # evidence remains available through ``error_codes``.
        if self.charging:
            return RobotActivity.CHARGING
        if self.charging_idle:
            return RobotActivity.DOCKED
        # Firmware can retain a non-blocking warning code while it continues an
        # accepted cleaning mission.  The active task is the primary HA vacuum
        # activity; ``error_codes`` remains exposed separately as ``problem``.
        if self.cleaning:
            if self.lid_open and self.cleaning_phase is None:
                return RobotActivity.PAUSED
            return RobotActivity.CLEANING
        if self.blocking_error_codes:
            return RobotActivity.ERROR
        return RobotActivity.READY

    @property
    def charging_to_resume(self) -> bool:
        """Return whether the robot reports a state the app calls charging to resume.

        The robot reports these codes as a pause, though nobody paused it.
        """
        return any(code in self.state_codes for code in _CHARGING_TO_RESUME)

    @property
    def recharge_and_resume(self) -> bool:
        """Return whether a low-charge cleaning task is suspended at the dock."""
        return self.charging_to_resume or (
            self.low_charge and self.cleaning and self.is_charging
        )

    def native_session_activity(self, *, identity_cleared: bool = False) -> bool | None:
        """Separate native task evidence from the public physical activity.

        An opaque error cannot prove a retained task ended. ``identity_cleared``
        requires the vetted active-session property to explicitly be empty;
        it does not classify the error or override the robot's command checks.
        An error that only asks for care, such as a full bag, leaves that answer
        standing: a robot stopped off its dock keeps reporting it.
        """
        if self.returning:
            return None
        if self.cleaning or self.paused:
            return True
        if self.is_charging:
            return False if not self.blocking_error_codes or identity_cleared else None
        if identity_cleared:
            return False if self.asks_only_for_care else None
        settled = not (self.lid_open or self.blocking_error_codes or self.state_codes)
        return False if settled else None

    @property
    def is_charging(self) -> bool:
        """Return whether the robot is docked and charging or charge-idle."""
        return self.charging or self.charging_idle

    @property
    def error_names(self) -> tuple[str, ...]:
        """Return readable labels for observed codes and raw labels otherwise.

        The app's public enum ordering is not the numeric Hermes wire mapping;
        live firmware uses values such as 207 and 304. The meaning for 207
        is physically confirmed; 220 maps to SolventUnavailable in the exact
        OEM 1.182.1 decoder replay. Unknown codes retain their numeric labels;
        the Robot alert sensor always exposes raw codes too.
        """
        return tuple(
            OBSERVED_ERROR_NAMES.get(code, f"error_code_{code}")
            for code in self.error_codes
        )

    @property
    def alerts(self) -> tuple[str, ...]:
        """Return named robot alerts, with ``unknown`` for unmapped codes."""
        return (
            *(
                ROBOT_ALERTS.get(code, "unknown")
                for code in self.error_codes
                if code != LID_OPEN_ERROR
            ),
            *((ROBOT_ALERTS[LID_OPEN_ERROR],) if self.lid_open else ()),
        )

    @property
    def cleaning_phase(self) -> CleaningPhase | None:
        """Return the phase of the current goal while a clean is under way."""
        if not self.cleaning:
            return None
        return next(
            (
                CLEANING_PHASE_CODES[code]
                for code in self.state_codes
                if code in CLEANING_PHASE_CODES
            ),
            None,
        )

    @property
    def alert(self) -> str:
        """Return the first named alert, ``unknown``, or ``none``."""
        return next(
            (name for name in self.alerts if name != "unknown"),
            # One the robot carries on its dock asks nothing of anyone.
            "unknown" if self.blocking_error_codes else "none",
        )


@dataclass(frozen=True, slots=True)
class RunProgress:
    """The robot's own time accounting for the clean under way."""

    elapsed_seconds: int
    remaining_seconds: int

    @property
    def percent(self) -> int:
        """Return elapsed time as a share of elapsed plus remaining time.

        The robot re-estimates the remaining time when the queue changes, so
        this can step down after rooms are added.
        """
        total = self.elapsed_seconds + self.remaining_seconds
        return round(100 * self.elapsed_seconds / total) if total else 0


# What a zone drawn in the Matic app tells the robot to do there.
type ZoneKind = Literal[
    "no_go", "stairs", "pass_through", "carpet", "hard_floor", "unknown"
]


@dataclass(frozen=True, slots=True)
class MapZone:
    """One robot zone outline in floor-plan metres, bound to its SLAM mission."""

    mission_id: int
    kind: ZoneKind
    class_value: int
    outline: tuple[tuple[float, float], ...]
    holes: tuple[tuple[tuple[float, float], ...], ...] = ()
    # The entry's field numbers and wire types, for diagnostics; no geometry.
    field_paths: tuple[str, ...] = field(default=(), compare=False)
    # Numbered per mission and class; the key leaves it off for region 0. A
    # carpet or hard-floor zone has a UUID, held here as its integer.
    region_id: int = 0


@dataclass(frozen=True, slots=True)
class RobotTelemetry:
    """Decoded local settings, software, schedules, history, and diagnostics."""

    software_version: str | None = None
    software_profile: str | None = None
    protocol_version: int | None = None
    supports_easter_event: bool | None = None
    update_channel: str | None = None
    update_state: str | None = None
    update_release: str | None = None
    update_percentage: int | None = None
    wifi_state: str | None = None
    wifi_ssid: str | None = None
    wifi_signal_dbm: int | None = None
    wifi_networks: tuple[WifiNetwork, ...] = ()
    timezone: str | None = None
    scheduled_cleanings: int | None = None
    schedules: tuple[CleaningSchedule, ...] = ()
    local_cleaning_sessions: int | None = None
    latest_session: CleaningSession | None = None
    native_history_revision: str | None = None
    tiptoe: Tiptoe | None = None
    child_lock_enabled: bool | None = None
    pet_waste_enabled: bool | None = None
    voice_enabled: bool | None = None
    matter_pairing_enabled: bool | None = None
    deep_mop_enabled: bool | None = None
    water_flow_factor: float | None = None
    ssh_tunnel_permission: bool | None = None
    uploader_opt_in: bool | None = None
    dock_detections: int | None = None
    sink_summon_locations: int | None = None
    zones: tuple[MapZone, ...] = ()
    # Where a person told the robot which floor it is on.
    floor_zones: tuple[MapZone, ...] = ()
    coverage_time_seconds: int | None = None
    # Raw part codes from the newest monthly recap. None when it could not be
    # read; empty when it suggests nothing.
    maintenance_suggestions: tuple[int, ...] | None = None
    maintenance_recap_month: str | None = None
    bag_pass_expires_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class WifiNetwork:
    """One network reported by the robot's local Wi-Fi scan."""

    ssid: str
    signal_dbm: int | None
    connected: bool
    known: bool


@dataclass(frozen=True, slots=True)
class CleaningSchedule:
    """One locally stored cleaning schedule."""

    name: str | None
    weekdays: tuple[str, ...]
    minute_of_day: int | None
    timezone: str | None
    ordered: bool | None
    enabled: bool | None
    room_ids: tuple[str, ...]
    # "vacuum", "mop" or "vacuum_and_mop" from the schedule's cleaning goals.
    cleaning_mode: str | None = None
    # Proposed by the Matic app and not in use, so ``enabled`` is False.
    suggested: bool = False

    @property
    def time(self) -> str | None:
        """Return the schedule wall-clock time."""
        if self.minute_of_day is None:
            return None
        hours, minutes = divmod(self.minute_of_day, 60)
        return f"{hours:02d}:{minutes:02d}"


# AreaModeSummary status (field 5), read the same in legacy and modern records.
MODE_STATUSES = {0: "unattempted", 1: "partial", 2: "completed"}


@dataclass(frozen=True, slots=True)
class CleaningModeResult:
    """One room's native result for one cleaning mode."""

    room: str
    cleaning_mode: str
    status: str | None
    duration_seconds: int | None
    room_id: str | None = None


@dataclass(frozen=True, slots=True)
class CleaningSession:
    """One session's room scope, visited rooms, and native mode outcomes."""

    started_at: str | None
    ended_at: str | None
    duration_seconds: int | None
    rooms: tuple[str, ...]
    room_durations: tuple[tuple[str, int], ...]
    completed: bool | None
    completed_rooms: tuple[str, ...] = ()
    vacuum_completed_rooms: tuple[str, ...] = ()
    mop_completed_rooms: tuple[str, ...] = ()
    combined_completed_rooms: tuple[str, ...] = ()
    mode_results: tuple[CleaningModeResult, ...] = ()
    # Oneof tag of the robot's SessionStopReason (summary field 10).
    stop_reason_code: int | None = None
    mission_id: int | None = None
    partition_id: str | None = None
    initiator: str | None = None
    stop_reason: str | None = None
    completion_kind: str | None = None
    room_scope_incomplete: bool = False
    legacy_scope_digest: str | None = None
    # The robot's ID for the session, hashed; None on a run only watched here.
    session_hash: str | None = None

    def __post_init__(self) -> None:
        """Name the stop reason from its code when only the code is given."""
        if self.stop_reason is None and self.stop_reason_code is not None:
            object.__setattr__(
                self, "stop_reason", stop_reason_name(self.stop_reason_code)
            )

    @property
    def visited_rooms(self) -> tuple[str, ...]:
        """Keep requested but unattempted native rooms out of activity outputs."""
        if not self.mode_results:
            return self.rooms
        visited = {
            result.room
            for result in self.mode_results
            if result.status in ("partial", "completed")
        }
        return tuple(name for name in self.rooms if name in visited)

    def completed_rooms_for_mode(self, mode: str | None) -> tuple[str, ...]:
        """Require explicit evidence for every mode in a native dispatch."""
        if self.mode_results:
            return {
                "vacuum": self.vacuum_completed_rooms,
                "mop": self.mop_completed_rooms,
                "vacuum_and_mop": self.combined_completed_rooms,
            }.get(mode or "", ())
        # Locally tracked sessions predate native per-mode evidence.
        if mode == "vacuum" and self.vacuum_completed_rooms:
            return self.vacuum_completed_rooms
        return self.completed_rooms

    def room_durations_for_mode(self, mode: str | None) -> tuple[tuple[str, int], ...]:
        """Sum only the requested native modes, retaining tracked-session data."""
        if not self.mode_results:
            return self.room_durations
        durations: dict[str, int | None] = {}
        for result in self.mode_results:
            if mode not in (result.cleaning_mode, "vacuum_and_mop"):
                continue
            previous = durations.get(result.room, 0)
            duration = result.duration_seconds
            # A second mode must not conceal a missing or unusable duration.
            durations[result.room] = (
                previous + duration
                if previous is not None and duration is not None and duration > 0
                else None
            )
        return tuple(
            (name, value) for name, value in durations.items() if value is not None
        )


@dataclass(frozen=True, slots=True)
class CleaningSessionRecord:
    """One opaque native history key and its decoded session summary."""

    key: bytes
    session: CleaningSession
    decoded: bool = True

    @classmethod
    def undecodable(cls, key: bytes) -> CleaningSessionRecord:
        """Keep the key of an entry whose value cannot be decoded.

        The session is empty and ``decoded`` is false, so the record identifies
        the entry but is not evidence of anything.
        """
        return cls(key, CleaningSession(None, None, None, (), (), None), False)


@dataclass(frozen=True, slots=True)
class HermesCollectionEntry:
    """One raw Hermes collection entry and its private version sequence."""

    key: bytes
    value: bytes
    sequence_start_ns: int | None = field(default=None, compare=False)
    sequence_no: int | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class Room:
    """A named room from the robot's local coverage plan."""

    id: str
    name: str
    protocol_id: str
    id_wire: bytes
    boundary: tuple[tuple[float, float], ...]
    # False when ``name`` is only the room's place in the list.
    named: bool = True


@dataclass(frozen=True, slots=True)
class MappedFloor:
    """One robot-owned floor identity and its customer-facing label."""

    mission_id: int
    label: str
    mission_token: str


@dataclass(frozen=True, slots=True)
class FloorPlan:
    """The active mission's standard partition."""

    mission_id: int
    partition_protocol_id: str
    partition_id_wire: bytes
    rooms: tuple[Room, ...]
    floor_label: str | None = None
    mapped_floors: tuple[MappedFloor, ...] = ()
    history_floor_plans: tuple[FloorPlan, ...] = ()
    room_inventory_complete: bool = True


@dataclass(frozen=True, slots=True)
class RobotPose:
    """Latest robot translation in map coordinates."""

    x: float
    y: float
    z: float
    mission_id: int | None = None
    observed_at: float | None = None
    # Yaw in radians, counter-clockwise from the map's +x axis. None when the
    # pose carried no unambiguous rotation.
    heading: float | None = None
