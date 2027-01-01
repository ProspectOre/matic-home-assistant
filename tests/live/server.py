"""Run Home Assistant with the integration against the simulated robot.

Usage: ``python tests/live/server.py [--port 8123] [--control-port 8124] [--unpaired]``

This is the backend for the live browser tests. It starts the simulated
robot from ``tests/e2e/hermes_sim.py`` on loopback, writes a throwaway Home
Assistant configuration (paired unless --unpaired is set), and runs
Home Assistant Core with its frontend in this process. The robot's trust
anchor and ``.local`` name are substituted exactly as in the pytest harness.

A small control server lets a browser test move the robot:
``POST /step/<name>`` runs a scripted step (``finish_room``, ``finish_session``,
``arrive_at_dock`` and others without arguments), and ``GET /state`` returns
the robot's phase, current area, the rooms in its task, the last go-to-room
destination, the spot it stands on, its names, how many zones and photos it
keeps, and the commands it received. Home Assistant's own restart action works.

Everything here is synthetic and bound to 127.0.0.1. Results are simulated
evidence, not installed or physical qualification.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import os
import socket
import sys
import tempfile
import threading
from collections import deque
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from time import monotonic
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from aiohttp import web
from PIL import Image

REPOSITORY = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPOSITORY))

from custom_components.matic_robot import managed_observation  # noqa: E402
from custom_components.matic_robot import wifi_survey as wifi_survey_module  # noqa: E402
from custom_components.matic_robot.client import (  # noqa: E402
    queue_progress,
    tls,
)
from custom_components.matic_robot.client.cleaning_session import (  # noqa: E402
    decode_cleaning_session,
)
from tests.e2e import sim_bag, sim_lid, sim_refill  # noqa: E402
from tests.e2e.hermes_sim import (  # noqa: E402
    IDLE_SESSION_KEY,
    RunningSimulator,
    SimulatedRobot,
    start_simulator,
)
from tests.e2e.sim_config_entry import entry_data  # noqa: E402
from tests.e2e.sim_drive import DrivingRobot  # noqa: E402
from tests.e2e.sim_faults import Link  # noqa: E402
from tests.e2e.sim_map_edits import EditableRobot  # noqa: E402
from tests.e2e.sim_mission import (  # noqa: E402
    schedule_event,
    three_room_floor,
    two_room_floor,
    wifi_status,
)

OWNER_ID = "0" * 31 + "1"
STEPS = frozenset(
    {
        "start_cleaning",
        "hold_history",
        "finish_room",
        "finish_session",
        "release_history",
        "arrive_at_dock",
        "low_charge_recharge",
        "recharged",
        "fault",
        "app_takes_over",
        "queue_wifi_sample",
        "move_reported_area",
        "hold_drive",
        "finish_drive",
        "refuse_edits",
        "take_edits",
        "queue_photo",
        "save_sink_location",
        "run_dry",
        "wait_at_sink",
        "refill",
        "bag_full",
        "bag_replaced",
        "open_lid",
        "close_lid",
        "leave_lid",
        "cut_link",
        "restore_link",
        "lose_next_reply",
        "map_hall",
        "unmap_hall",
        "recreate_study",
        "forget_map",
        "load_late",
    }
)
# Each setting as a robot reports it before anyone changes it.
SETTINGS = {
    "child_lock_enabled_state": b"\x08\x00",
    "deep_mop_override_setting_state": b"\x0a\x00",
    "petwaste_enabled_state": b"\x08\x00",
    "voice_enabled_state": b"\x08\x00",
    "water_flow_override_state": bytes.fromhex("0a050d0000803f"),
}


class LiveRobot(DrivingRobot, EditableRobot):
    """A robot whose map can be edited and whose trips take time."""

    link: Link
    late_setup = False
    _photo_count = 0

    def load_late(self) -> None:
        """Let Home Assistant's next start load Matic late, as a small computer does."""
        self.late_setup = True

    def refuse_edits(self) -> None:
        """Take map edits and change nothing, until ``take_edits``."""
        self.ignore_edits = True

    def take_edits(self) -> None:
        self.ignore_edits = False

    def queue_photo(self, *args: Any, **kwargs: Any) -> UUID:
        """Queue a plain picture, a new colour each time, for the next snap."""
        if args or kwargs:
            return super().queue_photo(*args, **kwargs)
        self._photo_count += 1
        picture = io.BytesIO()
        colour = (40 * self._photo_count % 256, 90, 160)
        Image.new("RGB", (64, 48), colour).save(picture, format="WEBP", lossless=True)
        return super().queue_photo(picture.getvalue())

    def save_sink_location(self) -> None:
        """Save where the sink is, as the Matic app does."""
        self.save_sink(b"\x0a\x00")

    def run_dry(self) -> None:
        """Leave the clean for a refill in the Study."""
        sim_refill.run_dry(self, "Study")

    def wait_at_sink(self) -> None:
        sim_refill.wait_at_sink(self, "Study")

    def refill(self) -> None:
        """Take the refill and go back to the Kitchen."""
        sim_refill.refill(self, "Kitchen")

    def bag_full(self) -> None:
        """Hold the clean on a full bag."""
        sim_bag.fill_bag(self)

    def bag_replaced(self) -> None:
        """Clear the alert and carry on with the clean."""
        sim_bag.replace_bag(self)
        sim_bag.carry_on(self)

    def open_lid(self) -> None:
        """Stand still in the middle of the clean with the lid open."""
        sim_lid.open_lid(self)

    def close_lid(self) -> None:
        """Clean on by itself."""
        sim_lid.clean_edges(self)

    def leave_lid(self) -> None:
        """Report the simulator's own codes again, so the clean can end."""
        sim_lid.leave_recording(self)

    def recreate_study(self) -> None:
        """Give the Study a new ID, as when the Matic app draws it again."""
        floor = self.floor
        assert floor is not None
        self.set_floor(
            replace(
                floor,
                rooms=tuple(
                    replace(room, id=uuid4()) if room.name == "Study" else room
                    for room in floor.rooms
                ),
            )
        )

    def map_hall(self) -> None:
        """Map a third room, as after a new exploration in the Matic app."""
        self.set_floor(three_room_floor())

    def unmap_hall(self) -> None:
        self.set_floor(two_room_floor())

    def forget_map(self) -> None:
        """Hold no map, as before the robot first explores, until one is mapped."""
        self.floor = None
        self._mapped_floors = ()
        for name in (
            "map_compressed_rgb",
            "map_integrated",
            "coverage_session_history",
            "displayed_mission",
            "coverage_plan",
        ):
            self._collections.pop(name, None)
            self._properties.pop(name, None)
            self._bump(name)

    def cut_link(self) -> None:
        """Take the robot off the network until ``restore_link``."""
        self.link.cut()

    def restore_link(self) -> None:
        self.link.restore()

    def lose_next_reply(self) -> None:
        """Take the next user command and lose its acknowledgment."""
        self.faults.reset("user_command", after=1)


def _storage(key: str, version: int, data: dict[str, Any], minor: int = 1) -> str:
    return json.dumps(
        {"version": version, "minor_version": minor, "key": key, "data": data}
    )


def write_config(
    directory: Path,
    simulator: RunningSimulator,
    port: int,
    *,
    unpaired: bool,
) -> None:
    """Onboard the owner. The setup test pairs the robot from the browser."""
    time_zone = os.environ.get("MATIC_LIVE_TIME_ZONE", "UTC")
    (directory / "configuration.yaml").write_text(
        "homeassistant:\n"
        "  name: Matic simulation\n"
        f"  time_zone: {json.dumps(time_zone)}\n"
        "  auth_providers:\n"
        "    - type: trusted_networks\n"
        "      trusted_networks: [127.0.0.1/32]\n"
        "      allow_bypass_login: true\n"
        "frontend:\n"
        "config:\n"
    )
    storage = directory / ".storage"
    storage.mkdir()
    now = datetime.now(UTC).isoformat()
    # Home Assistant keeps HTTP settings in storage and asks to confirm a
    # change; store them as already confirmed.
    (storage / "http").write_text(
        _storage(
            "http",
            2,
            {
                "stable": {
                    "server_port": port,
                    "server_host": ["127.0.0.1"],
                    "cors_allowed_origins": [],
                    "login_attempts_threshold": -1,
                    "ip_ban_enabled": False,
                    "ssl_profile": "modern",
                    "use_x_frame_options": True,
                    "created_at": now,
                    "error": None,
                    "error_message": None,
                },
                "pending": None,
                "yaml_migration_done": True,
            },
            minor=2,
        )
    )
    (storage / "onboarding").write_text(
        _storage(
            "onboarding",
            4,
            {"done": ["user", "core_config", "analytics", "integration"]},
        )
    )
    (storage / "auth").write_text(
        _storage(
            "auth",
            1,
            {
                "users": [
                    {
                        "id": OWNER_ID,
                        "group_ids": ["system-admin"],
                        "is_owner": True,
                        "is_active": True,
                        "name": "Owner",
                        "system_generated": False,
                        "local_only": True,
                    }
                ],
                "groups": [
                    {"id": "system-admin", "name": "Administrators"},
                    {"id": "system-users", "name": "Users"},
                    {"id": "system-read-only", "name": "Read Only"},
                ],
                "credentials": [],
                "refresh_tokens": [],
            },
        )
    )
    if unpaired:
        _offer_pairing(simulator, port)
        return
    credential = simulator.robot.add_credential(str(uuid4()))
    entry_id = uuid4().hex
    simulator.robot.entry_id = entry_id
    (storage / "core.config_entries").write_text(
        _storage(
            "core.config_entries",
            1,
            {
                "entries": [
                    {
                        "entry_id": entry_id,
                        "version": 1,
                        "minor_version": 3,
                        "domain": "matic_robot",
                        "title": simulator.robot.name,
                        "data": entry_data(simulator, credential),
                        "options": {},
                        "pref_disable_new_entities": False,
                        "pref_disable_polling": False,
                        "source": "user",
                        "unique_id": simulator.robot.serial_number,
                        "disabled_by": None,
                        "discovery_keys": {},
                        "subentries": [],
                        "created_at": now,
                        "modified_at": now,
                    }
                ]
            },
            minor=5,
        )
    )


def _offer_pairing(simulator: RunningSimulator, port: int) -> None:
    """Stand in for network discovery and the Bluetooth bond in this process."""
    from homeassistant import bootstrap
    from homeassistant.core import HomeAssistant, callback
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
    from homeassistant.helpers.start import async_at_started
    from homeassistant.runner import RuntimeConfig

    from custom_components.matic_robot import config_flow
    from custom_components.matic_robot.config_flow_discovery import (
        MANUAL_DISCOVERY_SECONDS,
    )
    from tests.e2e.sim_pairing import PairingWindow, discovery_record

    # The login page can respond while Core is still installing requirements.
    # Opening the setup flow then can fail the frontend's first get_services.
    setup_hass = bootstrap.async_setup_hass

    @callback
    def ready(_hass: HomeAssistant) -> None:
        print("Matic pairing server ready", flush=True)

    async def setup(runtime_config: RuntimeConfig) -> HomeAssistant | None:
        hass = await setup_hass(runtime_config)
        if hass is not None:
            # A failed bind can boot Core in recovery mode on a different
            # port. Never send the browser to the original listener.
            if (
                hass.config.recovery_mode
                or hass.config.safe_mode
                or hass.http.server_port != port
                or hass.http.server_host != ["127.0.0.1"]
            ):
                raise RuntimeError("Home Assistant did not start on the test address")
            async_at_started(hass, ready)
        return hass

    bootstrap.async_setup_hass = setup

    async def discover(_hass: Any) -> list[ZeroconfServiceInfo]:
        # Mirror the real browse interval so Core delivers a progress step.
        await asyncio.sleep(MANUAL_DISCOVERY_SECONDS)
        return [discovery_record(simulator)]

    pairing = PairingWindow(simulator.robot, "042137")
    config_flow.async_discover_robots = discover
    config_flow.async_has_local_bluetooth_adapter = lambda _hass: True
    config_flow.async_request_bluetooth_credential = pairing.request_credential


def _record_robot_state_trace(
    robot: SimulatedRobot,
    trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
    property_name: str,
) -> None:
    key = robot._properties.get("active_session_key", b"")
    session = robot.session
    event = {
        "sequence": len(trace),
        "elapsed_ms": round((monotonic() - started_at) * 1000),
        "property": property_name,
        "phase": robot.phase.value,
        "current_area": robot.current_area,
        "session_active": key != IDLE_SESSION_KEY,
        "session_key_fingerprint": hashlib.sha256(key).hexdigest()[:12],
        "session_rooms": (
            [
                robot.floor.room(visit.room).name
                if visit.room is not None
                else "Custom area"
                if visit.custom_area
                else "Unknown area"
                for visit in session.visits
            ]
            if robot.floor is not None and session is not None
            else []
        ),
        "history_held": robot.hold_history_updates,
        "pending_history_count": len(robot._pending_history),
        "user_command_count": sum(
            command.channel == "user_command" for command in robot.commands
        ),
    }
    with trace_lock:
        trace.append(event)


def _half_a_day_away() -> int:
    """A schedule time far from now: photo checks refuse to run near a schedule.

    Seven past the hour, a time no journey gives a schedule of its own.
    """
    hour = datetime.now(ZoneInfo("America/Los_Angeles")).hour
    return (hour + 12) % 24 * 60 + 7


def _install_robot_state_trace(
    robot: SimulatedRobot,
    trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
) -> None:
    """Record only privacy-safe simulator identity/state transitions."""
    original_set_property = robot.set_property

    def traced_set_property(name: str, value: bytes) -> None:
        original_set_property(name, value)
        if name in {"active_session_key", "kabuki_state"}:
            _record_robot_state_trace(robot, trace, trace_lock, started_at, name)

    robot.set_property = traced_set_property  # type: ignore[method-assign]


def _session_state_trace(
    trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
) -> None:
    """Record what each push and heartbeat published, without identifiers."""
    from custom_components.matic_robot.client.api import MaticHermesClient
    from custom_components.matic_robot.heartbeat import Heartbeat
    from custom_components.matic_robot.session import RobotSession

    def record(event: str, session: Any, error_type: str | None = None) -> None:
        live = session.state.value
        item = {
            "elapsed_ms": round((monotonic() - started_at) * 1000),
            "event": event,
            "published_active": live.session_active,
            "published_cleaning": live.operational.cleaning,
            "published_returning": live.operational.returning,
            "error_type": error_type,
        }
        with trace_lock:
            trace.append(item)

    original_push = RobotSession._async_publish_pending

    def traced_push(self: Any) -> None:
        original_push(self)
        record("push", self)

    RobotSession._async_publish_pending = traced_push  # type: ignore[method-assign]
    original_heartbeat = Heartbeat._async_read

    async def traced_heartbeat(self: Any) -> None:
        try:
            await original_heartbeat(self)
        except asyncio.CancelledError:
            raise
        except Exception as err:
            record("heartbeat_error", self._session, type(err).__name__)
            raise
        record("heartbeat", self._session)

    Heartbeat._async_read = traced_heartbeat  # type: ignore[method-assign]

    original_identity_read = MaticHermesClient.async_get_cleaning_session_identity

    async def traced_identity_read(self: Any) -> bytes | None:
        identity = await original_identity_read(self)
        with trace_lock:
            trace.append(
                {
                    "elapsed_ms": round((monotonic() - started_at) * 1000),
                    "event": "identity_read",
                    "identity_state": (
                        "unknown"
                        if identity is None
                        else "idle"
                        if identity == b""
                        else "active"
                    ),
                    "identity_fingerprint": (
                        hashlib.sha256(identity).hexdigest()[:12] if identity else None
                    ),
                }
            )
        return identity

    MaticHermesClient.async_get_cleaning_session_identity = traced_identity_read


def _late_setup(robot: LiveRobot) -> None:
    """Hold Matic back in the start after ``load_late``: its page, then its robot."""
    from custom_components import matic_robot as integration

    setup, setup_entry = integration.async_setup, integration.async_setup_entry

    async def async_setup(*args: Any) -> bool:
        if robot.late_setup:
            await asyncio.sleep(3)
        return await setup(*args)

    async def async_setup_entry(*args: Any) -> bool:
        if robot.late_setup:
            robot.late_setup = False
            await asyncio.sleep(3)
        return await setup_entry(*args)

    integration.async_setup = async_setup
    integration.async_setup_entry = async_setup_entry


async def _control_app(
    robot: SimulatedRobot,
    robot_trace: deque[dict[str, Any]],
    session_trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
) -> web.Application:
    last_finished_session: dict[str, Any] | None = None

    async def step(request: web.Request) -> web.Response:
        nonlocal last_finished_session
        name = request.match_info["name"]
        if name not in STEPS:
            raise web.HTTPNotFound(text=f"unknown step {name}")
        if name == "queue_wifi_sample":
            robot.queue_wifi_scan(wifi_status(-42))
        elif name == "move_reported_area":
            # Change only the simulated reported location; issue no command.
            robot.set_current_area("Study")
        elif name == "hold_history":
            with trace_lock:
                robot_trace.clear()
                session_trace.clear()
            robot.hold_history()
            _record_robot_state_trace(
                robot, robot_trace, trace_lock, started_at, "hold_history_checkpoint"
            )
        elif name == "finish_session":
            session = robot.session
            robot.finish_session()
            native = (
                decode_cleaning_session(robot._history[-1][1])
                if robot._history
                else None
            )
            last_finished_session = {
                "history_recorded": native is not None,
                "completed": native.completed if native is not None else None,
                "rooms": list(native.rooms) if native is not None else [],
                "custom_area": bool(
                    session
                    and session.visits
                    and all(visit.custom_area for visit in session.visits)
                ),
                "custom_area_circles": [
                    list(circle)
                    for visit in (session.visits if session else ())
                    for circle in visit.circles
                ],
            }
        else:
            getattr(robot, name)()
        return web.json_response({"phase": robot.phase.value})

    async def state(_request: web.Request) -> web.Response:
        with trace_lock:
            robot_events = list(robot_trace)
            session_events = list(session_trace)
        return web.json_response(
            {
                "phase": robot.phase.value,
                "last_finished_session": last_finished_session,
                "entry_id": getattr(robot, "entry_id", None),
                "current_area": robot.current_area,
                "plan": (
                    [
                        robot.floor.room(visit.room).name
                        if visit.room is not None
                        else "Custom area"
                        if visit.custom_area
                        else "Unknown area"
                        for visit in robot.session.visits
                    ]
                    if robot.floor is not None and robot.session is not None
                    else []
                ),
                "destination": (
                    robot.floor.room(robot.destination).name
                    if robot.floor is not None and robot.destination is not None
                    else None
                ),
                "name": robot.name,
                "rooms": (
                    [room.name for room in robot.floor.rooms] if robot.floor else []
                ),
                "zones": len(robot.entries("zones") or []),
                "floor_zones": len(robot.entries("semantics_override") or []),
                "photos": len(robot.entries("instamatic_snaps") or []),
                "position": (
                    [robot.position.x, robot.position.y]
                    if robot.position is not None
                    else None
                ),
                "commands": [
                    {"channel": command.channel, "payload": command.payload.hex()}
                    for command in robot.commands
                ],
                "identity_trace": robot_events,
                "session_trace": session_events,
            }
        )

    app = web.Application()
    app.router.add_post("/step/{name}", step)
    app.router.add_get("/state", state)
    return app


def start_robot_thread(
    directory: Path,
    control_port: int,
    robot_trace: deque[dict[str, Any]],
    session_trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
) -> tuple[LiveRobot, RunningSimulator]:
    """Run the simulator and its control server on their own event loop."""
    ready: dict[str, Any] = {}
    started = threading.Event()

    def run() -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)

        async def serve() -> None:
            robot = LiveRobot()
            for setting, value in SETTINGS.items():
                robot.set_property(setting, value)
            robot.set_collection("sink_summons", [])
            _install_robot_state_trace(robot, robot_trace, trace_lock, started_at)
            robot.set_floor(two_room_floor())
            robot.set_native_schedules(
                [
                    schedule_event(
                        name="Live schedule sample",
                        weekdays=(1, 2, 3, 4, 5, 6, 7),
                        minute_of_day=_half_a_day_away(),
                        room_ids=(UUID("11111111-1111-4111-8111-111111111111"),),
                        cleaning_mode="vacuum",
                    )
                ]
            )
            simulator = await start_simulator(robot, directory)
            robot.link = simulator.link
            runner = web.AppRunner(
                await _control_app(
                    robot, robot_trace, session_trace, trace_lock, started_at
                )
            )
            await runner.setup()
            await web.TCPSite(runner, "127.0.0.1", control_port).start()
            ready.update(robot=robot, simulator=simulator)
            started.set()
            await asyncio.Event().wait()

        loop.run_until_complete(serve())

    threading.Thread(target=run, name="simulated-robot", daemon=True).start()
    if not started.wait(30):
        raise RuntimeError("simulated robot did not start")
    return ready["robot"], ready["simulator"]


def _isolate_discovery() -> None:
    """Keep real mDNS traffic out of the simulator, including across restarts."""
    from homeassistant.components import zeroconf
    from zeroconf import IPVersion

    # Core redirects the base constructor to its shared instance until process
    # exit. Here the same process can host another Core after the old loop closes.
    initialize = zeroconf.HaZeroconf.__init__

    class IsolatedZeroconf(zeroconf.HaZeroconf):
        def __new__(cls, **_kwargs: Any) -> IsolatedZeroconf:
            return object.__new__(cls)

        def __init__(self, **_kwargs: Any) -> None:
            initialize(
                self,
                # No senders, and no multicast listener on the host network.
                interfaces=[],
                unicast=True,
                ip_version=IPVersion.V4Only,
            )

    zeroconf.HaZeroconf = IsolatedZeroconf


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8123)
    parser.add_argument("--control-port", type=int, default=8124)
    parser.add_argument(
        "--unpaired",
        action="store_true",
        help="Pair from setup with the simulated code 042137",
    )
    args = parser.parse_args()
    # Fail before creating a home or a simulated robot. Recheck the server
    # after bootstrap in case another process claims the port during startup.
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", args.port))
            probe.listen()
        except OSError as err:
            parser.error(f"Cannot start the test server on port {args.port}: {err}")

    with tempfile.TemporaryDirectory(prefix="matic-live-") as temporary:
        robot_trace: deque[dict[str, Any]] = deque(maxlen=256)
        session_trace: deque[dict[str, Any]] = deque(maxlen=256)
        trace_lock = threading.Lock()
        started_at = monotonic()
        return run(
            Path(temporary),
            args.port,
            args.control_port,
            unpaired=args.unpaired,
            robot_trace=robot_trace,
            session_trace=session_trace,
            trace_lock=trace_lock,
            started_at=started_at,
        )


def run(
    workspace: Path,
    port: int,
    control_port: int,
    *,
    unpaired: bool,
    robot_trace: deque[dict[str, Any]],
    session_trace: deque[dict[str, Any]],
    trace_lock: threading.Lock,
    started_at: float,
) -> int:
    # Keep survey evidence deterministic and the live observation bounded.
    wifi_survey_module.SCAN_REST_SECONDS = 0.25
    managed_observation.SESSION_HISTORY_TIMEOUT_SECONDS = 15
    # The simulator never names a neighboring room while it cleans.
    queue_progress.SETTLED_SECONDS = 0
    robot, simulator = start_robot_thread(
        workspace,
        control_port,
        robot_trace,
        session_trace,
        trace_lock,
        started_at,
    )
    tls.MATIC_INTERMEDIATE_CA = simulator.ca_path
    resolve = socket.getaddrinfo

    def getaddrinfo(host: Any, *rest: Any, **kwargs: Any) -> Any:
        if host == robot.hostname.rstrip("."):
            host = simulator.host
        return resolve(host, *rest, **kwargs)

    socket.getaddrinfo = getaddrinfo
    config = workspace / "config"
    config.mkdir()
    write_config(config, simulator, port, unpaired=unpaired)
    _session_state_trace(session_trace, trace_lock, started_at)
    _late_setup(robot)

    from homeassistant import __main__ as hass_main
    from homeassistant import block_async_io
    from homeassistant.const import RESTART_EXIT_CODE

    _isolate_discovery()
    sys.argv = ["hass", "--config", str(config)]
    # The robot keeps its own thread, so it carries on while this restarts.
    while (exit_code := hass_main.main()) == RESTART_EXIT_CODE:
        block_async_io._BLOCKED_CALLS.calls.clear()  # It refuses a second start.
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
