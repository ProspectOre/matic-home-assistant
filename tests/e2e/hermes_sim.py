"""A simulated Matic robot that serves the local Hermes protocol.

The simulator speaks the same transport as the robot: TLS with a
``robot_server`` certificate, HTTP/2 and gRPC, with the ``Hermes`` and
``HermesDiscoveryRPC`` services. The integration's real client connects to
it unchanged; the only test substitution is the trust anchor, which points at
a CA generated for each simulator instead of Matic's.

Every value it serves is synthetic. Command payloads are compared against the
bytes captured from the official app, written out here rather than imported
from the integration's encoders, so an encoder regression fails the test
instead of agreeing with itself.

Results from this simulator are simulated evidence. They do not replace
installed or physical qualification.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import math
import ssl
import struct
import time
from collections import Counter, deque
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from enum import StrEnum
from pathlib import Path
from secrets import token_bytes
from typing import Any
from uuid import UUID, uuid4

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ObjectIdentifier
from grpclib.const import Status
from grpclib.exceptions import GRPCError
from grpclib.server import Stream

from custom_components.matic_robot.client.auth import (
    AUTHORIZATION_KEY,
    HermesCredential,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from custom_components.matic_robot.client.proto.hermes_bot_info_grpc import (
    HermesDiscoveryRPCBase,
)
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)
from custom_components.matic_robot.client.proto.hermes_grpc import HermesBase
from custom_components.matic_robot.client.proto.hermes_pb2 import (
    ChannelResponse,
    CollectionResponse,
    KabukiOutputWire,
    SequenceId,
    Unit,
    Value,
)

from .sim_faults import UNDECODABLE, Fault, Faults, Link, PingPolicedServer
from .sim_mission import (
    IDLE_SESSION_KEY,
    CoverageSession,
    Navigation,
    SimFloor,
    SimPosture,
    Visit,
    bytes_field,
    displayed_mission,
    earlier_session,
    fixed32_float,
    fixed32_int,
    map_pages,
    parse_coverage_command,
    parse_navigation,
    read_posture,
    uuid_wire,
    varint_field,
    wifi_status,
)

ROLE_OID = ObjectIdentifier("2.5.4.72")

# Official-app payloads for the ``user_command`` channel, from captures.
STOP_PAYLOAD = bytes.fromhex("7a040a022200")
PAUSE_PAYLOAD = bytes.fromhex("4801880101")
RESUME_PAYLOAD = bytes.fromhex("4801880100")
DOCK_PAYLOAD = bytes.fromhex("12042a020800")
EMOTE_SNAP_PAYLOAD = bytes.fromhex("12043a024200")


class Phase(StrEnum):
    """Physical phase of the simulated robot."""

    DOCKED = "docked"
    CHARGING = "charging"
    CLEANING = "cleaning"
    PAUSED = "paused"
    RETURNING = "returning"
    STOPPED = "stopped"
    RECHARGING = "recharging"
    FAULTED = "faulted"
    PARKED = "parked"


# ``kabuki_state`` codes per phase, copied from the live-verified transitions
# in tests/test_hermes_state.py, including codes the integration does not
# interpret. Plain charging (107 alone) is the one set not seen live.
_PHASE_STATES: dict[Phase, tuple[int, ...]] = {
    Phase.DOCKED: (106,),
    Phase.CHARGING: (107,),
    Phase.CLEANING: (101, 119, 209, 212),
    Phase.PAUSED: (109, 200, 119),
    Phase.RETURNING: (104, 105),
    Phase.STOPPED: (),
    # Low-charge recharge and resume: the task is retained on the dock.
    Phase.RECHARGING: (107, 119, 206),
    # A blocking fault: paused without the task flag, with an error code.
    Phase.FAULTED: (109, 200),
    Phase.PARKED: (109,),
}


@dataclass(frozen=True, slots=True)
class ReceivedCommand:
    """One channel write as the simulated robot received it."""

    channel: str
    payload: bytes
    target: str | None
    authorized: bool


@dataclass(slots=True)
class RobotCertificate:
    """A generated CA and ``robot_server`` leaf for one simulator."""

    ca_pem: bytes
    leaf_pem: bytes
    key_pem: bytes
    leaf_der: bytes

    @property
    def fingerprint(self) -> str:
        return hashlib.sha256(self.leaf_der).hexdigest()


@dataclass(frozen=True, slots=True)
class SimPhoto:
    """A synthetic photo queued for publication after a snap command."""

    photo_id: UUID
    # None takes the time of the snap that publishes it.
    captured_at: datetime.datetime | None
    image: bytes
    preview: bytes | None


def make_robot_certificate(
    *, hostname: str, serial_number: str, role: str = "robot_server"
) -> RobotCertificate:
    """Issue a robot certificate shaped like Matic's DirectoryName SAN."""
    now = datetime.datetime.now(datetime.UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, f"Simulated CA {serial_number}")]
    )
    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    directory_name = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, hostname),
            x509.NameAttribute(NameOID.SERIAL_NUMBER, serial_number),
            x509.NameAttribute(ROLE_OID, role),
        ]
    )
    leaf = (
        x509.CertificateBuilder()
        .subject_name(directory_name)
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DirectoryName(directory_name)]),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )
    return RobotCertificate(
        ca_pem=ca.public_bytes(serialization.Encoding.PEM),
        leaf_pem=leaf.public_bytes(serialization.Encoding.PEM),
        key_pem=leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ),
        leaf_der=leaf.public_bytes(serialization.Encoding.DER),
    )


class SimulatedRobot:
    """State and protocol behavior of one simulated robot.

    Time does not advance on its own. Tests move the robot between phases with
    the scripted methods, so every scenario is deterministic.
    """

    tracked_only_collections: frozenset[str] = frozenset()

    def __init__(
        self,
        *,
        name: str = "Simulated Matic",
        hostname: str = "matic-sim.local",
        serial_number: str = "SIM0000001",
        software_version: str = "181.10",
        battery: float = 1.0,
    ) -> None:
        self.name = name
        self.hostname = hostname
        self.serial_number = serial_number
        self.software_version = software_version
        self.phase = Phase.DOCKED
        self.battery = battery
        self.errors: tuple[int, ...] = ()
        self.state_codes: tuple[int, ...] = ()  # a recorded set over the phase's
        self.current_area: str | None = None
        self.faults = Faults(self._bump)
        self.credentials: set[str] = set()
        self.commands: list[ReceivedCommand] = []
        self.reads: Counter[str] = Counter()
        self.floor: SimFloor | None = None
        self._mapped_floors: tuple[SimFloor, ...] = ()
        self.session: CoverageSession | None = None
        self.destination: UUID | None = None
        # Where a posture goal parked the robot; None reports a room's centre.
        self.position: SimPosture | None = None
        self._area_before_tap: str | None = None
        self._blocked_goals = 0
        self.waiting_at_sink = False
        self.unsupported: set[str] = set()
        self._properties: dict[str, bytes] = {}
        self._collections: dict[str, list[tuple[bytes, bytes]]] = {}
        self._versions: dict[str, int] = {}
        self._changed = asyncio.Condition()
        self._start_ts = 1_700_000_000_000_000_000
        self._sequence = 0
        self._history: list[tuple[bytes, bytes]] = []
        self._pending_history: list[tuple[bytes, bytes]] = []
        self.hold_history_updates = False
        self._wifi_scan_results: deque[bytes | None] = deque()
        self._photos: deque[SimPhoto] = deque()
        self.hold_photo_saves = False
        self._held_photos: list[SimPhoto] = []
        self._navigation_results: deque[str | None] = deque()
        self._held_commands: list[bytes] | None = None
        self.set_collection("instamatic_snaps", [])
        self.set_property("wifi_status", wifi_status(-60))
        self.set_property("active_session_key", IDLE_SESSION_KEY)
        self._refresh_state()

    # Scripted transitions -------------------------------------------------

    def start_cleaning(self, area: str | None = None) -> None:
        """Begin a task as if the app, a schedule or a voice cue started it."""
        self.current_area = area
        self.position = None
        self._refresh_pose()
        self._set_phase(Phase.CLEANING)

    def set_floor(self, floor: SimFloor) -> None:
        """Map a floor: its room plan and live photographic and structural map."""
        self.floor = floor
        self._mapped_floors = (floor,)
        photo, structure = map_pages(floor)
        self.set_collection("map_compressed_rgb", photo)
        self.set_collection("map_integrated", structure)
        self._history = [earlier_session(floor, _now() - 86_400_000_000_000)]
        self.set_collection("coverage_session_history", self._history)
        self.set_collection(
            "displayed_mission",
            [(b"current", displayed_mission((floor,), floor))],
        )
        self._refresh_plan()
        self._refresh_pose()

    def set_mapped_floors(self, floors: tuple[SimFloor, ...], active: SimFloor) -> None:
        """Publish several mapped plans and select one as the active floor."""
        if not floors or active not in floors:
            raise ValueError("the active floor must be one of the mapped floors")
        self.set_floor(active)
        self._mapped_floors = floors
        self._refresh_plan()
        self.set_collection(
            "displayed_mission",
            [(b"current", displayed_mission(floors, active))],
        )

    def finish_room(self) -> None:
        """Complete the session's current room and move on to the next."""
        assert self.session is not None
        self.session.finish_current(_now())
        upcoming = self.session.current_visit
        self.position = None
        self.current_area = (
            self.floor.room(upcoming.room).name
            if self.floor is not None
            and upcoming is not None
            and upcoming.room is not None
            else "Custom area"
            if upcoming is not None and upcoming.custom_area
            else None
        )
        self._refresh_state()
        self._refresh_pose()

    def finish_session(self, *, unreachable: bool = False) -> None:
        """End the task, write its room results and head home."""
        self._end_session(completed=True, unreachable=unreachable)
        self.current_area = None
        self.position = None
        self._refresh_pose()
        self._set_phase(Phase.RETURNING)

    def app_takes_over(self) -> None:
        """Replace the running task with one started from the Matic app."""
        assert self.session is not None and self.floor is not None
        session = self.session
        self.session = CoverageSession(
            session_wire=bytes_field(2, uuid_wire(uuid4())),
            mission_wire=session.mission_wire,
            visits=[
                Visit(
                    visit.room,
                    [],
                    list(visit.passes),
                    custom_area=visit.custom_area,
                    circles=visit.circles,
                )
                for visit in session.visits
            ],
            started_at=_now(),
        )
        self.set_property("active_session_key", self.session.active_key)
        self._refresh_plan()

    def save_sink(self, posture: bytes) -> None:
        """Save a sink location for the mapped floor, as the app does."""
        assert self.floor is not None
        self.set_collection(
            "sink_summon_locations", [(fixed32_int(2, self.floor.mission_id), posture)]
        )

    def set_native_schedules(self, entries: Iterable[tuple[bytes, bytes]]) -> None:
        """Serve native weekly schedule collection rows."""
        self.set_collection("schedule_events", entries)

    def queue_wifi_scan(self, result: bytes | None) -> None:
        """Queue a Wi-Fi status update after the next scan-channel request."""
        self._wifi_scan_results.append(result)

    def queue_navigation_result(self, area: str | None) -> None:
        """Override the area next reported after a room navigation command.

        This drives negative tests for ignored moves and unknown reported area.
        An empty queue preserves the normal successful arrival behavior.
        """
        self._navigation_results.append(area)

    def set_current_area(self, area: str | None) -> None:
        """Change the reported area in the next state snapshot."""
        self.current_area = area
        self.position = None
        self._refresh_state()
        self._refresh_pose()

    def release_history(self) -> None:
        """Publish session-history records held back to model delayed arrival."""
        self.hold_history_updates = False
        if self._pending_history:
            self._history.extend(self._pending_history)
            self._pending_history.clear()
            self.set_collection("coverage_session_history", self._history)

    def add_foreign_history(self) -> None:
        """Record a finished whole-floor session the integration never started."""
        assert self.floor is not None
        now = _now()
        session = CoverageSession(
            session_wire=bytes_field(2, uuid_wire(uuid4())),
            mission_wire=fixed32_int(2, self.floor.mission_id),
            visits=[Visit(room.id, [], [(0, 1)], now) for room in self.floor.rooms],
            started_at=now - 600_000_000_000,
        )
        self.add_history(
            session.session_wire, session.history_value(self.floor, now, completed=True)
        )

    def add_history(self, key: bytes, value: bytes) -> None:
        """Publish one more session-history record."""
        self._history.append((key, value))
        self.set_collection("coverage_session_history", self._history)

    def hold_history(self) -> None:
        """Hold future session-history updates until ``release_history``."""
        self.hold_history_updates = True

    def queue_photo(
        self,
        image: bytes,
        *,
        preview: bytes | None = None,
        captured_at: datetime.datetime | None = None,
        photo_id: UUID | None = None,
    ) -> UUID:
        """Queue a synthetic WebP that the next snap takes, at its time by default."""
        if captured_at is not None and captured_at.tzinfo is None:
            raise ValueError("photo capture time must be timezone-aware")
        identifier = photo_id or uuid4()
        self._photos.append(SimPhoto(identifier, captured_at, image, preview))
        return identifier

    def hold_photos(self) -> None:
        """Keep snapped photos off ``instamatic_snaps`` until ``release_photos``.

        This models the robot's few seconds between a snap and the saved photo.
        """
        self.hold_photo_saves = True

    def release_photos(self) -> None:
        """Save the photos held back since ``hold_photos``."""
        self.hold_photo_saves = False
        for photo in self._held_photos:
            self._save_photo(photo)
        self._held_photos.clear()

    def hold_commands(self) -> None:
        """Accept user commands but act on them only at ``release_commands``.

        This models a robot that reports a command's effect late.
        """
        self._held_commands = []

    def release_commands(self) -> None:
        """Act on the user commands held since ``hold_commands``, in order."""
        held, self._held_commands = self._held_commands or [], None
        for payload in held:
            self.apply_command("user_command", payload)

    def block_next_goal(self) -> None:
        """Make the next map-tap goal unreachable: the robot does not move.

        A sink summon is not blocked and leaves this armed.

        How the robot reports a goal it cannot reach is not recorded, so it
        reports nothing and the integration has to time the goal out.
        """
        self._blocked_goals += 1

    def refilled(self) -> None:
        """Finish a sink refill; the robot heads back to the dock."""
        assert self.waiting_at_sink
        self.waiting_at_sink = False
        self._set_phase(Phase.RETURNING)

    def arrive_at_dock(self) -> None:
        """Finish a return trip and start charging, or idle when full."""
        self.current_area = None
        self.position = None
        self._set_phase(Phase.DOCKED if self.battery >= 1.0 else Phase.CHARGING)
        self._refresh_pose()

    def low_charge_recharge(self, battery: float = 0.15) -> None:
        """Suspend the task on the dock until the battery recovers."""
        self.battery = battery
        self._set_phase(Phase.RECHARGING)

    def recharged(self) -> None:
        """Resume a recharge-suspended task."""
        self.battery = 0.8
        self._leave_tap_point()
        self._set_phase(Phase.CLEANING)

    def schedule_takes_over(self) -> None:
        """Replace the active native task with an external schedule session.

        The Hermes session key carries no source attribution. This control
        models the new-session takeover seen by the integration; it does not
        claim to prove which app or schedule created the native task.
        """
        self.app_takes_over()

    def fault(self, code: int = 326) -> None:
        """Stop on a blocking robot error, keeping the native task."""
        self.errors = (code,)
        self._set_phase(Phase.FAULTED)

    def set_errors(self, *codes: int) -> None:
        """Report robot error codes in ``kabuki_state``."""
        self.errors = codes
        self._refresh_state()

    def set_battery(self, fraction: float) -> None:
        self.battery = fraction
        self._refresh_state()

    def replay(self, endpoints: dict[str, list[tuple[bytes, bytes]]]) -> None:
        """Serve recorded entries; later scripted steps replace what they touch."""
        for name, entries in endpoints.items():
            self._properties.pop(name, None)
            self.set_collection(name, entries)

    def set_property(self, name: str, value: bytes) -> None:
        """Serve or replace a Hermes property value."""
        self._properties[name] = value
        self._bump(name)

    def set_collection(self, name: str, entries: Iterable[tuple[bytes, bytes]]) -> None:
        """Serve or replace a Hermes collection."""
        self._collections[name] = list(entries)
        self._bump(name)

    def received(self, channel: str = "user_command") -> list[bytes]:
        """Return payloads written to one channel, oldest first."""
        return [
            command.payload for command in self.commands if command.channel == channel
        ]

    # Protocol behavior ----------------------------------------------------

    def kabuki_state(self) -> bytes:
        wire = KabukiOutputWire(
            states=self.state_codes or _PHASE_STATES[self.phase],
            errors=self.errors,
            name=self.name,
            battery_fraction=self.battery,
        )
        extra = bytes_field(4, self.software_version.encode())
        if self.current_area is not None:
            extra += bytes_field(16, self.current_area.encode())
        return wire.SerializeToString() + extra

    def add_credential(self, user_id: str) -> HermesCredential:
        """Issue a credential this robot accepts, as pairing does."""
        token = BotToken(
            user=TokenRequest(user_id=user_id).SerializeToString(),
            hashed_token=token_bytes(32),
        )
        credential = HermesCredential.from_message(token)
        self.credentials.add(credential.bearer_header())
        return credential

    def authorized(self, metadata: Any) -> bool:
        return metadata.get(AUTHORIZATION_KEY) in self.credentials

    def entries(self, name: str) -> list[tuple[bytes, bytes]] | None:
        if name in self.unsupported:
            return None
        if name in self._properties:
            return [(b"", self._properties[name])]
        return self._collections.get(name)

    def apply_command(self, channel: str, payload: bytes) -> None:
        if channel == "wifi_scan_command":
            # A completed scan includes a fresh pose observation even when
            # the simulated robot stayed at the same coordinates.
            self._refresh_pose()
            if self._wifi_scan_results:
                result = self._wifi_scan_results.popleft()
                if result is not None:
                    self.set_property("wifi_status", result)
            return
        if channel != "user_command":
            return
        if self._held_commands is not None:
            self._held_commands.append(payload)
            return
        if payload == EMOTE_SNAP_PAYLOAD:
            if self._photos:
                photo = self._photos.popleft()
                if photo.captured_at is None:
                    photo = replace(
                        photo, captured_at=datetime.datetime.now(datetime.UTC)
                    )
                if self.hold_photo_saves:
                    self._held_photos.append(photo)
                else:
                    self._save_photo(photo)
            return
        coverage = parse_coverage_command(payload, _now())
        if coverage is not None:
            self._start_coverage(coverage)
            return
        navigation = parse_navigation(payload)
        if navigation is not None:
            self._navigate(navigation)
            return
        if payload == PAUSE_PAYLOAD and self.phase is Phase.CLEANING:
            self._set_phase(Phase.PAUSED)
        elif payload == RESUME_PAYLOAD and self.phase is Phase.PAUSED:
            self._leave_tap_point()
            self._set_phase(Phase.CLEANING)
        elif payload == STOP_PAYLOAD and self.phase in (
            Phase.CLEANING,
            Phase.PAUSED,
            Phase.RETURNING,
        ):
            self._end_session(completed=False)
            self.current_area = None
            self.position = None
            self._refresh_pose()
            self._set_phase(Phase.STOPPED)
        elif payload == STOP_PAYLOAD and self.phase is Phase.RECHARGING:
            self._set_phase(Phase.CHARGING)
        elif payload == DOCK_PAYLOAD and self.phase in (Phase.STOPPED, Phase.PARKED):
            self._set_phase(Phase.RETURNING)

    def _save_photo(self, photo: SimPhoto) -> None:
        assert photo.captured_at is not None
        captured_at = photo.captured_at.astimezone(datetime.UTC)
        timestamp = varint_field(1, int(captured_at.timestamp()))
        timestamp += varint_field(2, captured_at.microsecond * 1000)
        value = bytes_field(1, timestamp) + bytes_field(2, bytes_field(1, photo.image))
        if photo.preview is not None:
            value += bytes_field(3, bytes_field(1, photo.preview))
        existing = self._collections.get("instamatic_snaps", [])
        self.set_collection(
            "instamatic_snaps", [*existing, (uuid_wire(photo.photo_id), value)]
        )

    def next_sequence(self) -> SequenceId:
        self._sequence += 1
        return SequenceId(start_ts_nanos=self._start_ts, sequence_no=self._sequence)

    def version(self, name: str) -> int:
        return self._versions.get(name, 0)

    async def wait_for_phase(self, phase: Phase) -> None:
        """Wait until commands or scripted steps move the robot to ``phase``."""
        async with self._changed:
            await self._changed.wait_for(lambda: self.phase is phase)

    async def wait_for_change(self, name: str, seen: int) -> None:
        async with self._changed:
            await self._changed.wait_for(lambda: self.version(name) != seen)

    def _start_coverage(self, coverage: CoverageSession) -> None:
        previous = self.session
        if previous is not None and previous.session_wire == coverage.session_wire:
            # An UPDATE keeps the task and its finished rooms; the goals from
            # the current room onward are replaced.
            previous.update(coverage)
            coverage = previous
        self.session = coverage
        self.position = None
        self.set_property("active_session_key", coverage.active_key)
        self._refresh_plan()
        current = coverage.current_room
        self.current_area = (
            self.floor.room(current).name
            if self.floor is not None and current is not None
            else "Custom area"
            if coverage.current_visit is not None and coverage.current_visit.custom_area
            else None
        )
        self._refresh_pose()
        self._set_phase(Phase.CLEANING)

    def _leave_tap_point(self) -> None:
        """Go back to the held task's room from a map-tap point."""
        if self.position is not None:
            self.position = None
            self.current_area = self._area_before_tap
            self._refresh_pose()

    def _navigate(self, navigation: Navigation) -> None:
        # The robot's state codes while it drives somewhere are not recorded,
        # so it arrives at once. Without a task it stands ready there; a task
        # it holds stays held, paused until Resume.
        assert self.floor is not None
        if navigation.mission_wire != fixed32_int(2, self.floor.mission_id):
            return
        if navigation.room is not None:
            self.destination = navigation.room
            self.position = None
            self.current_area = (
                self._navigation_results.popleft()
                if self._navigation_results
                else self.floor.room(navigation.room).name
            )
        elif navigation.waits:
            self.waiting_at_sink = True
        elif self._blocked_goals:
            self._blocked_goals -= 1
            return
        else:
            # A map-tap goal parks at the point, facing the given heading.
            assert navigation.posture is not None
            if self.position is None:
                self._area_before_tap = self.current_area
            self.waiting_at_sink = False
            self.position = read_posture(navigation.posture)
            room = self.floor.room_at(self.position.x, self.position.y)
            self.current_area = room.name if room is not None else None
        if self.phase is Phase.CLEANING:
            self._set_phase(Phase.PAUSED)
        elif self.session is None:
            self._set_phase(Phase.PARKED)
        else:
            self._refresh_state()
        self._refresh_pose()

    def _end_session(self, *, completed: bool, unreachable: bool = False) -> None:
        session = self.session
        if session is None:
            return
        self.session = None
        if self.floor is not None:
            history = session.history_value(
                self.floor, _now(), completed=completed, unreachable=unreachable
            )
            record = (session.session_wire, history)
            if self.hold_history_updates:
                self._pending_history.append(record)
            else:
                self._history.append(record)
                self.set_collection("coverage_session_history", self._history)
        self.set_property("active_session_key", IDLE_SESSION_KEY)
        self._refresh_plan()

    def _refresh_plan(self) -> None:
        if self.floor is None:
            return
        retained = self.session.retained_goals() if self.session is not None else b""
        plans = b"".join(
            (floor.encode() + retained)
            if floor.mission_id == self.floor.mission_id
            else floor.encode()
            for floor in self._mapped_floors
        )
        self.set_property("coverage_plan", plans)

    def _set_phase(self, phase: Phase) -> None:
        self.phase = phase
        self._refresh_state()

    def _refresh_state(self) -> None:
        self.set_property("kabuki_state", self.kabuki_state())

    def _refresh_pose(self) -> None:
        """Serve a stable local pose tied to the current synthetic mission."""
        if self.floor is None or not self.floor.rooms:
            return
        rotation = b""
        if self.position is not None:
            x, y = self.position.x, self.position.y
            # Yaw as the quaternion (0, 0, sin(yaw/2), cos(yaw/2)) at 3 -> 2.
            # The simulator reports a goal's heading in the frame it was sent
            # in; whether a real robot does is one of the viewpoint robot checks.
            half = self.position.heading / 2
            quaternion = b"".join(
                fixed32_float(1, value)
                for value in (0.0, 0.0, math.sin(half), math.cos(half))
            )
            rotation = bytes_field(3, bytes_field(2, quaternion))
        else:
            room = next(
                (room for room in self.floor.rooms if room.name == self.current_area),
                self.floor.rooms[0],
            )
            x = sum(point[0] for point in room.outline) / len(room.outline)
            y = sum(point[1] for point in room.outline) / len(room.outline)
        position = fixed32_float(1, x) + fixed32_float(1, y) + fixed32_float(1, 0.0)
        now = datetime.datetime.now(datetime.UTC)
        timestamp = varint_field(1, int(now.timestamp())) + varint_field(
            2, now.microsecond * 1000
        )
        value = bytes_field(2, bytes_field(1, position + rotation)) + bytes_field(
            5, bytes_field(1, timestamp)
        )
        self.set_collection(
            "latest_pose", [(fixed32_int(2, self.floor.mission_id), value)]
        )

    def _bump(self, name: str) -> None:
        self._versions[name] = self.version(name) + 1
        try:
            loop_running = asyncio.get_running_loop() is not None
        except RuntimeError:
            loop_running = False
        if loop_running:
            asyncio.get_running_loop().create_task(self._notify())

    async def _notify(self) -> None:
        async with self._changed:
            self._changed.notify_all()


def _now() -> int:
    """Wall-clock nanoseconds: history must fall between dispatch and now."""
    return time.time_ns()


async def _send_frame(stream: Stream[Any, Any], body: bytes) -> None:
    """Send ``body`` as one gRPC message, bypassing the response encoder."""
    if not stream._send_initial_metadata_done:
        await stream.send_initial_metadata()
    await stream._stream.send_data(struct.pack(">?I", False, len(body)) + body)


def _require_auth(robot: SimulatedRobot, stream: Stream[Any, Any]) -> None:
    if not robot.authorized(stream.metadata):
        raise GRPCError(Status.UNAUTHENTICATED, "missing or unknown credential")


class _Hermes(HermesBase):
    def __init__(self, robot: SimulatedRobot) -> None:
        self._robot = robot

    async def Handshake(self, stream: Stream[Unit, Unit]) -> None:
        await stream.recv_message()
        _require_auth(self._robot, stream)
        await stream.send_message(Unit())

    async def _reset(self, stream: Stream[Any, Any], name: str, handled: int) -> bool:
        """Reset the stream if a queued reset is due at ``handled`` messages."""
        if not self._robot.faults.take(name, Fault.RESET, handled):
            return False
        await stream.cancel()
        return True

    async def FetchCollection(self, stream: Stream[Any, CollectionResponse]) -> None:
        _require_auth(self._robot, stream)
        request = await stream.recv_message()
        if request is None or not request.HasField("initial_request"):
            raise GRPCError(Status.INVALID_ARGUMENT, "initial request required")
        name = request.initial_request.collection_name
        self._robot.reads[name] += 1
        if self._robot.entries(name) is None:
            raise GRPCError(Status.UNIMPLEMENTED, f"{name} is not served")
        # A snapshot reader half-closes after its initial request; a tracked
        # subscriber keeps the stream open and acknowledges every sequence id.
        faults = self._robot.faults
        tracking = True
        sent = 0
        while True:
            seen = self._robot.version(name)
            for key, value in self._robot.entries(name) or ():
                if await self._reset(stream, name, sent):
                    return
                await faults.pace(name)
                sequence = self._robot.next_sequence()
                if faults.take(name, Fault.FRAME, sent):
                    await _send_frame(stream, UNDECODABLE)
                else:
                    if faults.take(name, Fault.VALUE, sent):
                        value = UNDECODABLE
                    await stream.send_message(
                        CollectionResponse(
                            key_bytes=key,
                            value=Value(value_bytes=value),
                            sequence_id=sequence,
                        )
                    )
                sent += 1
                if not tracking:
                    continue
                ack = await stream.recv_message()
                if ack is None:
                    if name in self._robot.tracked_only_collections:
                        return
                    tracking = False
                elif ack.sequence_id != sequence:
                    raise GRPCError(
                        Status.INVALID_ARGUMENT,
                        f"acknowledged {ack.sequence_id} instead of {sequence}",
                    )
            if await self._reset(stream, name, sent) or not tracking:
                return
            await self._robot.wait_for_change(name, seen)

    async def SendToChannel(self, stream: Stream[Any, ChannelResponse]) -> None:
        authorized = self._robot.authorized(stream.metadata)
        target = stream.metadata.get("hermes-target")
        async for request in stream:
            name = request.channel_name
            if await self._reset(stream, name, 0):
                return
            self._robot.commands.append(
                ReceivedCommand(name, bytes(request.value), target, authorized)
            )
            if authorized:
                self._robot.apply_command(name, bytes(request.value))
            if await self._reset(stream, name, 1):
                return
            await self._robot.faults.pace(name)
        if not authorized:
            raise GRPCError(Status.UNAUTHENTICATED, "missing or unknown credential")
        await stream.send_message(ChannelResponse())


class _Discovery(HermesDiscoveryRPCBase):
    def __init__(self, robot: SimulatedRobot, port: int) -> None:
        self._robot = robot
        self.port = port

    async def GetBotInfo(self, stream: Stream[Any, BotInformation]) -> None:
        await stream.recv_message()
        await self._robot.faults.pace("bot_info")
        await stream.send_message(
            BotInformation(
                serial_number=self._robot.serial_number,
                name=self._robot.name,
                hostname=self._robot.hostname,
                port=self.port,
                ip4_address="127.0.0.1",
                encrypted=True,
                requires_auth=True,
                hardware_revision="sim",
            )
        )

    async def RequestRemoteToken(self, stream: Stream[Any, Any]) -> None:
        raise GRPCError(Status.UNIMPLEMENTED, "remote access is not simulated")


@dataclass(slots=True)
class RunningSimulator:
    """A started simulator and the values a config entry needs to reach it."""

    robot: SimulatedRobot
    certificate: RobotCertificate
    ca_path: Path
    host: str
    port: int
    link: Link
    _server: PingPolicedServer = field(repr=False)

    def refuse_pings(self, faster_than: float) -> None:
        """End a connection whose pings come less than this many seconds apart."""
        self._server.min_ping_interval = faster_than

    async def close(self) -> None:
        await self.link.close()
        self._server.close()
        await self._server.wait_closed()


async def start_simulator(robot: SimulatedRobot, directory: Path) -> RunningSimulator:
    """Serve ``robot`` over TLS behind a link relay on a free loopback port."""
    certificate = make_robot_certificate(
        hostname=robot.hostname, serial_number=robot.serial_number
    )
    ca_path = directory / "sim-ca.pem"
    ca_path.write_bytes(certificate.ca_pem)
    chain_path = directory / "sim-robot.pem"
    chain_path.write_bytes(certificate.leaf_pem + certificate.key_pem)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(chain_path)
    context.set_alpn_protocols(["h2"])
    discovery = _Discovery(robot, 0)
    server = PingPolicedServer([_Hermes(robot), discovery])
    await server.start("127.0.0.1", 0, ssl=context)
    sockets = server._server.sockets if server._server is not None else ()
    link = Link()
    port = await link.start(int(sockets[0].getsockname()[1]))
    discovery.port = port
    return RunningSimulator(
        robot, certificate, ca_path, "127.0.0.1", port, link, server
    )
