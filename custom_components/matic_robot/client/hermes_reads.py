"""Decoded robot reads and endpoint health."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import struct
from collections.abc import (
    AsyncGenerator,
    Callable,
)
from contextlib import suppress
from dataclasses import replace
from uuid import UUID

from google.protobuf.message import DecodeError
from grpclib.exceptions import GRPCError

from .cleaning_schedule import decode_schedule
from .cleaning_session import (
    decode_cleaning_session,
    decode_cleaning_session_records,
    native_history_collection_revision,
)
from .commands import QueueChangeError
from .coverage_goals import coverage_plan_goals, queue_region_order
from .coverage_receipts import native_session_hash
from .endpoints import HERMES_ENDPOINT_MAP, HermesEndpointKind
from .exceptions import (
    AuthenticationRequiredError,
    CannotConnectError,
    EndpointUnsupportedError,
    IdentityRefusedError,
    MaticError,
    NativeHistoryIncompleteError,
    ProtocolError,
    TransportError,
)
from .floor_plan import decode_floor_plans, decode_pose
from .hermes_collections import HermesCollections
from .hermes_connection import RPC_TIMEOUT, HermesConnection
from .history import (
    CleaningSessionImage,
    decode_cleaning_session_image,
)
from .mission import MissionClientState, decode_mission_client_state
from .models import (
    CleaningSessionRecord,
    FloorPlan,
    HermesCollectionEntry,
    MapZone,
    RobotInfo,
    RobotOperationalState,
    RobotPose,
    RobotTelemetry,
    RunProgress,
)
from .operational_state import (
    decode_operational_state,
    decode_pose_observation_time,
    decode_robot_name,
)
from .paused_returns import PausedReturns
from .proto.hermes_bot_info_grpc import HermesDiscoveryRPCStub
from .proto.hermes_bot_info_pb2 import Unit as DiscoveryUnit
from .queue_progress import QueueProgress
from .queue_snapshot import QueueSnapshot, decode_queue_snapshot, queue_session_tag
from .robot_care import decode_update_status
from .standing_errors import StandingErrors
from .telemetry import (
    TELEMETRY_PROPERTIES,
    decode_bag_pass,
    decode_binary_state,
    decode_coverage_time,
    decode_current_version,
    decode_deep_mop_state,
    decode_latest_maintenance,
    decode_presence_state,
    decode_run_progress,
    decode_timezone,
    decode_uploader_state,
    decode_water_flow_factor,
)
from .telemetry_fields import TELEMETRY_NESTED_MAX_BYTES, decode_text_field
from .tiptoe_codec import decode_tiptoe
from .wifi_status import WIFI_STATUS_MAX_BYTES, decode_wifi_status
from .wire import (
    decode_fields,
)
from .zones import (
    MAX_ZONES,
    decode_floor_zone,
    decode_zone,
    decode_zones,
    stored_zones,
)

_LOGGER = logging.getLogger(__name__)
_LATEST_POSE_VALUE_MAX_BYTES = 16 * 1024
_DISPLAYED_MISSION_LIMIT = 256


def decode_latest_pose(entry: HermesCollectionEntry) -> RobotPose:
    """Decode one ``latest_pose`` entry, keyed by its mission."""
    if len(entry.key) != 5:
        raise DecodeError("latest pose has a malformed mission key")
    if len(entry.value) > _LATEST_POSE_VALUE_MAX_BYTES:
        raise DecodeError("latest pose exceeds its value size bound")
    key_fields = decode_fields(entry.key, max_fields=2)
    if (
        len(key_fields) != 1
        or key_fields[0].number != 2
        or key_fields[0].wire_type != 5
        or not isinstance(key_fields[0].value, bytes)
        or len(key_fields[0].value) != 4
    ):
        raise DecodeError("latest pose has a malformed mission key")
    return decode_pose(
        entry.value,
        mission_id=struct.unpack("<I", key_fields[0].value)[0],
        observed_at=decode_pose_observation_time(entry.value),
    )


HISTORY = "coverage_session_history"
HISTORY_GAP_SECONDS = 1.5
HISTORY_READ_SECONDS = 10.0
# Lists that people edit, so a short read would show an item as deleted.
EDITED_LISTS = frozenset({"schedule_events", "semantics_override", "zones"})


class HermesReads(HermesCollections):
    """Decoded reads and endpoint health for one robot session."""

    def __init__(self, connection: HermesConnection) -> None:
        super().__init__(connection)
        self._endpoint_health: dict[str, str] = {}
        self._standing_errors = StandingErrors()
        self._paused_returns = PausedReturns()
        self.queue_progress = QueueProgress()
        self._identify_task: asyncio.Task[None] | None = None
        self._identity_refused = False
        self._records: frozenset[bytes] = frozenset()
        self._short_records: frozenset[bytes] | None = None
        self._list_sizes: dict[str, int] = {}

    async def async_get_info(self) -> RobotInfo:
        """Read identity and connection metadata from the robot.

        A robot can refuse this discovery call while it serves everything
        else. On a channel that pinned the certificate and signed in, the
        identity is already proven, so the refusal does not end the setup. The
        name then comes from the robot's status, which carries it too.
        Any other channel raises ``IdentityRefusedError``.
        """
        channel = await self._connection.async_channel()
        try:
            async with (
                self._connection._map_stream_errors("info"),
                asyncio.timeout(RPC_TIMEOUT),
            ):
                response = await HermesDiscoveryRPCStub(channel).GetBotInfo(
                    DiscoveryUnit(), metadata=self._connection._metadata
                )
        except (EndpointUnsupportedError, ProtocolError) as err:
            if not isinstance(err.__cause__, GRPCError):
                raise
            pinned = self._connection.pinned_info
            if pinned is None:
                raise IdentityRefusedError(str(err)) from err.__cause__
            # A robot that refuses once refuses every time.
            _LOGGER.log(
                logging.DEBUG if self._identity_refused else logging.WARNING,
                "The robot refused its identity request (%s: %s); continuing with"
                " the identity its pinned certificate proves",
                err.__cause__.status.name,
                err.__cause__.message,
            )
            self._identity_refused = True
            try:
                return replace(pinned, name=await self.async_get_status_name())
            except MaticError:
                return pinned
        self._identity_refused = False
        return RobotInfo(
            serial_number=response.serial_number,
            name=response.name,
            hostname=response.hostname,
            port=response.port,
            ip4_address=response.ip4_address,
            ip6_address=response.ip6_address,
            encrypted=response.encrypted,
            requires_auth=response.requires_auth,
            network_auth=response.network_auth,
            hardware_revision=response.hardware_revision,
        )

    async def async_get_status_name(self) -> str:
        """Read the robot's name from its status; empty when it has none."""
        try:
            return decode_robot_name(await self.async_get_property("kabuki_state"))
        except DecodeError as err:
            raise ProtocolError("Hermes returned malformed robot state") from err

    async def async_get_state(self) -> RobotOperationalState:
        """Read one authenticated snapshot from the ``kabuki_state`` property."""
        # The robot closes an otherwise healthy long-lived HTTP/2 session about
        # once an hour. A read in flight at that moment fails; repeat this
        # idempotent snapshot once, on the channel the supervisor opens next,
        # so a routine rollover does not mark every HA entity unavailable.
        # A dial that fails is not such a read, so it is not repeated.
        await self._connection.async_channel()
        try:
            payload = await self.async_get_property("kabuki_state")
        except TransportError:
            _LOGGER.debug("Retrying Hermes state read after a transport failure")
            payload = await self.async_get_property("kabuki_state")

        try:
            state = self._decode_state(payload)
            self._connection.activity_journal.observe_state(state, "poll")
            return state
        except DecodeError as err:
            raise ProtocolError("Hermes returned malformed robot state") from err

    async def async_get_run_progress(self) -> RunProgress | None:
        """Read elapsed and remaining time for the clean under way, if any."""
        return decode_run_progress(await self.async_get_property("coverage_time"))

    async def async_subscribe_state(self) -> AsyncGenerator[RobotOperationalState]:
        """Yield live snapshots from the local ``kabuki_state`` property."""
        self._connection.activity_journal.record("state_stream_started", source="push")
        try:
            async for entry in self.async_subscribe_collection_entries("kabuki_state"):
                try:
                    state = self._decode_state(entry.value)
                    self._connection.activity_journal.observe_state(state, "push")
                    self._follow_queue(state)
                    yield state
                except DecodeError as err:
                    raise ProtocolError(
                        "Hermes returned malformed subscribed robot state"
                    ) from err
        finally:
            self.queue_progress.stream_ended()
            if self._identify_task is not None:
                self._identify_task.cancel()
            self._connection.activity_journal.record(
                "state_stream_ended", source="push"
            )

    def _decode_state(self, payload: bytes) -> RobotOperationalState:
        """Decode a report in the light of the ones before it."""
        state = decode_operational_state(payload)
        return self._paused_returns.observe(self._standing_errors.observe(state))

    def _follow_queue(self, state: RobotOperationalState) -> None:
        """Record a pushed state; read its session beside the stream if needed."""
        if self.queue_progress.observe(state) and (
            self._identify_task is None or self._identify_task.done()
        ):
            self._identify_task = asyncio.create_task(self._async_identify_queue())

    async def _async_identify_queue(self) -> None:
        with suppress(MaticError, DecodeError):
            self.queue_progress.identify(
                await self.async_get_cleaning_session_identity()
            )

    async def async_get_displayed_mission(self) -> MissionClientState:
        """Read the selected floor independently of cached coverage partitions."""
        try:
            mission_entries = await self.async_get_tracked_collection_entries(
                "displayed_mission", limit=_DISPLAYED_MISSION_LIMIT
            )
            if len(mission_entries) >= _DISPLAYED_MISSION_LIMIT:
                raise DecodeError(
                    "displayed mission collection exceeds its snapshot bound"
                )
            mission_states: list[MissionClientState] = []
            for entry in mission_entries:
                try:
                    mission_states.append(decode_mission_client_state(entry.value))
                except DecodeError:
                    # ``displayed_mission`` is a heterogeneous collection. Only
                    # the exact verified MissionClientState shape is relevant.
                    continue
            if not mission_states:
                raise DecodeError(
                    "multi-floor coverage plan has no mission client state"
                )
            # Tracked collection delivery is the robot's authoritative order:
            # Hermes does not send the next cached or live record until the
            # prior sequence is acknowledged. The last decodable client state
            # therefore represents the currently displayed mission.
            return mission_states[-1]
        except DecodeError as err:
            raise ProtocolError("Hermes returned a malformed floor plan") from err

    async def async_get_floor_plan(
        self, *, expected_mission_id: int | None = None
    ) -> FloorPlan:
        """Read and decode the active local coverage plan."""
        try:
            payload = await self.async_get_property("coverage_plan")
            floor_plans = decode_floor_plans(payload)
            if len(floor_plans) == 1:
                return floor_plans[0]

            mission_state = await self.async_get_displayed_mission()
            # An unfinished inactive map may have no coverage partition. Only
            # the verified selected floor must have exactly one usable plan.
            if expected_mission_id is None:
                active_floor = mission_state.active_floor
                if active_floor is None:
                    raise DecodeError(
                        "multi-floor coverage plan has no verified active floor"
                    )
            else:
                verified_floors = tuple(
                    floor
                    for floor in mission_state.mapped_floors
                    if floor.mission_id == expected_mission_id
                )
                if len(verified_floors) != 1:
                    raise DecodeError(
                        "verified map mission does not identify one canonical floor"
                    )
                active_floor = verified_floors[0]
            matching = tuple(
                plan
                for plan in floor_plans
                if plan.mission_id == active_floor.mission_id
            )
            if len(matching) != 1:
                raise DecodeError("active mission does not identify one coverage floor")
            return replace(
                matching[0],
                floor_label=active_floor.label,
                mapped_floors=mission_state.mapped_floors,
            )
        except DecodeError as err:
            raise ProtocolError("Hermes returned a malformed floor plan") from err

    async def async_get_active_queue(
        self, expected_floor_plan: FloorPlan
    ) -> QueueSnapshot | None:
        """Read the active queue from the room the robot is cleaning on."""
        identity = await self.async_get_cleaning_session_identity()
        if not identity:
            return None
        state = await self.async_get_state()
        if not state.cleaning or state.native_session_activity() is not True:
            return None
        payload = await self.async_get_property("coverage_plan")
        try:
            plans = decode_floor_plans(payload)
            matching = [
                plan
                for plan in plans
                if plan.mission_id == expected_floor_plan.mission_id
            ]
            if (
                len(matching) != 1
                or matching[0].partition_id_wire
                != expected_floor_plan.partition_id_wire
            ):
                return None
            current, _certain = self.queue_progress.current_room(
                expected_floor_plan,
                identity,
                state.current_area,
                queue_region_order(coverage_plan_goals(payload)),
            )
            if current is None:
                return None
            snapshot = decode_queue_snapshot(
                payload, current_region_id=current.protocol_id
            )
        except DecodeError, QueueChangeError:
            return None
        if await self.async_get_cleaning_session_identity() != identity:
            return None
        return replace(
            snapshot,
            cleaned=self.queue_progress.cleaned_regions(expected_floor_plan),
            session_tag=queue_session_tag(identity),
        )

    async def async_get_latest_pose(self, mission_id: int) -> RobotPose | None:
        """Read the current mission's newest pose without waiting for a push."""
        newest: RobotPose | None = None
        for entry in await self.async_get_tracked_collection_entries(
            "latest_pose", limit=64, first_timeout=1
        ):
            try:
                pose = decode_latest_pose(entry)
            except DecodeError:
                continue
            if (
                pose.mission_id == mission_id
                and pose.observed_at is not None
                and (newest is None or pose.observed_at > (newest.observed_at or 0))
            ):
                newest = pose
        return newest

    async def async_subscribe_poses(self) -> AsyncGenerator[RobotPose]:
        """Yield each mission's latest pose as the robot publishes it.

        An entry that does not decode is skipped, so it cannot hold back the
        poses of other missions.
        """
        async for entry in self.async_subscribe_collection_entries("latest_pose"):
            try:
                yield decode_latest_pose(entry)
            except DecodeError as err:
                _LOGGER.debug("Skipped a malformed latest pose: %s", err)

    async def async_get_cleaning_session_identity(self) -> bytes | None:
        """Keep the vetted session property opaque and in memory for ownership.

        Empty bytes mean the native task ended; ``None`` means unknown. Never
        expose this private identifier through entities, logs, or storage.
        """
        payload = await self.async_get_property("active_session_key")
        present = decode_presence_state(payload)
        if present is None:
            return None
        return payload if present else b""

    async def async_get_active_cleaning_session_state(self) -> bool | None:
        """Derive task activity from the vetted robot operational snapshot.

        The opaque active-session key can remain visible after its native task
        has ended. Keep that identity for ownership checks, and use the
        independently decoded ``kabuki_state`` task signals to decide whether
        it is active. Public charging/docked activity is not ownership proof.
        Unclassified state codes require a stable snapshot and explicitly
        cleared identity before and after it. Integer state and error codes
        are never assigned guessed meanings here.
        """
        state = await self.async_get_state()
        active = state.native_session_activity()
        if active is not None or state.returning:
            return active
        if await self.async_get_cleaning_session_identity() != b"":
            return None
        confirmed = await self.async_get_state()
        if confirmed.native_session_activity() is True:
            return True
        if (
            confirmed.state_codes != state.state_codes
            or confirmed.error_codes != state.error_codes
        ):
            return None
        if await self.async_get_cleaning_session_identity() != b"":
            return None
        return confirmed.native_session_activity(identity_cleared=True)

    async def async_get_idle_cleaning_session_revision(self) -> str | None:
        """Fingerprint the observed UUID-valued inactive session marker."""
        payload = await self.async_get_property("active_session_key", max_bytes=96)
        if len(payload) != 16 or UUID(bytes=payload).version != 4:
            return None
        return hashlib.sha256(payload).hexdigest()

    async def async_get_cleaning_session_keys(
        self,
        *,
        session_hash: str | None = None,
        expected_hashes: frozenset[str] | None = None,
    ) -> frozenset[bytes]:
        """Read opaque history keys for a handoff, independently of results.

        The read waits through idle gaps for ``session_hash`` and every key in
        ``expected_hashes``, so a slow snapshot does not look like a change.
        """
        missing = set(expected_hashes or ())
        found_session = session_hash is None

        def ready(entry: HermesCollectionEntry) -> bool:
            nonlocal found_session
            if missing:
                missing.discard(hashlib.sha256(entry.key).hexdigest())
            if not found_session:
                found_session = native_session_hash(entry.key) == session_hash
            return found_session and not missing

        limit = 64
        entries = await self.async_get_tracked_collection_entries(
            HISTORY,
            limit=limit,
            wait_for_entry=ready if missing or not found_session else None,
            retain_values=False,
        )
        keys = frozenset(entry.key for entry in entries)
        if b"" in keys or len(keys) != len(entries):
            raise NativeHistoryIncompleteError("Native history has ambiguous keys")
        if not keys or len(entries) >= limit or not found_session:
            raise CannotConnectError("Native history handoff inventory is unavailable")
        return keys

    async def async_get_cleaning_session_records(
        self,
        *,
        strict: bool = False,
        session_hash: str | None = None,
    ) -> tuple[CleaningSessionRecord, ...]:
        """Read native history, optionally waiting for one session's record."""
        records, _revision = await self.async_get_cleaning_session_snapshot(
            strict=strict, session_hash=session_hash
        )
        return records

    async def async_get_cleaning_session_snapshot(
        self,
        *,
        strict: bool = False,
        session_hash: str | None = None,
    ) -> tuple[tuple[CleaningSessionRecord, ...], str]:
        """Decode a bounded history sample and hash the selected entries.

        For a known session, reading goes on through idle gaps until its key
        arrives or the collection ends or reaches a bound, and only its entry
        is returned.
        """
        if session_hash is None:
            entries = await self._async_history_entries()
        else:
            entries = await self.async_get_tracked_collection_entries(
                HISTORY,
                limit=64,
                wait_for_entry=lambda entry: (
                    native_session_hash(entry.key) == session_hash
                ),
            )
            entries = tuple(
                entry
                for entry in entries
                if native_session_hash(entry.key) == session_hash
            )
        records = decode_cleaning_session_records(entries, strict=strict)
        return records, native_history_collection_revision(entries)

    async def _async_history_entries(self) -> tuple[HermesCollectionEntry, ...]:
        """Read every retained cleaning record, or raise when some are missing.

        The robot sends each record once the last one is acknowledged, in no
        order of time, so a read that ends in a gap can miss any of them, the
        last clean included. It drops its oldest record only for a new one, so
        a whole read holds at least as many as the one before. A gap can still
        hide a record added since then, until the next read.
        """
        known = len(self._records)
        keys: set[bytes] = set()

        def all_known(entry: HermesCollectionEntry) -> bool:
            keys.add(entry.key)
            return len(keys) >= known

        entries = await self.async_get_tracked_collection_entries(
            HISTORY,
            limit=64,
            idle_timeout=HISTORY_GAP_SECONDS,
            read_timeout=HISTORY_READ_SECONDS,
            wait_for_entry=all_known if known else None,
        )
        read = frozenset(entry.key for entry in entries)
        # The same shorter history twice in a row is one the robot shortened.
        if len(read) < len(self._records) and read != self._short_records:
            self._short_records = read
            raise CannotConnectError("Cleaning history arrived incomplete")
        # Two stalled reads look like an emptied history, so keep what was known.
        if read:
            self._records, self._short_records = read, None
        return entries

    async def async_get_cleaning_session_images(
        self,
    ) -> tuple[CleaningSessionImage, ...]:
        """Read valid private session maps from the retained history window."""
        entries = await self.async_get_tracked_collection_entries(
            "coverage_session_thumbnails", limit=64
        )
        images: list[CleaningSessionImage] = []
        for entry in entries:
            try:
                images.append(decode_cleaning_session_image(entry))
            except DecodeError:
                continue
        return tuple(images)

    async def async_get_zones(self) -> tuple[MapZone, ...]:
        """Read every zone, or raise when one can't be told from the rest.

        Telemetry skips a zone it can't decode. An edit compares the robot's
        whole list before and after, so here that is an error.
        """
        return await self._async_get_every_zone("zones", decode_zone)

    async def async_get_floor_zones(self) -> tuple[MapZone, ...]:
        """Read every carpet and hard-floor zone, as strictly."""
        return await self._async_get_every_zone("semantics_override", decode_floor_zone)

    async def _async_get_every_zone(
        self, collection: str, decode: Callable[[HermesCollectionEntry], MapZone]
    ) -> tuple[MapZone, ...]:
        # The robot sends the next zone only once the last one is acknowledged. A
        # zone that changes meanwhile is sent again.
        updates = await self.async_get_tracked_collection_entries(
            collection, limit=2 * MAX_ZONES
        )
        entries = stored_zones(updates)
        if len(entries) > MAX_ZONES:
            raise ProtocolError("The robot has more zones than can be read")
        self._list_sizes[collection] = len(entries)
        try:
            return tuple(decode(entry) for entry in entries)
        except DecodeError as err:
            raise ProtocolError("One of the robot's zones can't be read") from err

    async def async_get_telemetry(self) -> RobotTelemetry:
        """Read the complete decoded local telemetry surface."""
        results = await asyncio.gather(
            *(self._async_optional_property(name) for name in TELEMETRY_PROPERTIES),
            self._async_optional_collection("schedule_events", limit=64),
            self._async_optional_collection(HISTORY, limit=64),
            self._async_optional_collection_count("dock_detections"),
            self._async_optional_collection_count("sink_summon_locations"),
            self._async_optional_collection("recap_history", limit=120),
            self._async_optional_collection("bag_pass_status", limit=4),
            self._async_optional_collection("zones", limit=MAX_ZONES),
            self._async_optional_collection("semantics_override", limit=MAX_ZONES),
        )
        property_count = len(TELEMETRY_PROPERTIES)
        values = dict(zip(TELEMETRY_PROPERTIES, results[:property_count], strict=True))
        schedule_entries = results[property_count]
        session_entries = results[property_count + 1]
        dock_detections = results[property_count + 2]
        sink_summon_locations = results[property_count + 3]
        recap_entries = results[property_count + 4]
        bag_pass_entries = results[property_count + 5]
        zone_entries = results[property_count + 6]
        floor_zone_entries = results[property_count + 7]
        maintenance = decode_latest_maintenance(
            recap_entries if isinstance(recap_entries, tuple) else ()
        )

        schedules = (
            tuple(
                schedule
                for entry in schedule_entries
                if (schedule := decode_schedule(entry.value)) is not None
            )
            if isinstance(schedule_entries, tuple)
            else ()
        )
        sessions = (
            tuple(
                replace(session, session_hash=native_session_hash(entry.key))
                for entry in session_entries
                if (session := decode_cleaning_session(entry.value)) is not None
            )
            if isinstance(session_entries, tuple)
            else ()
        )
        wifi_state, wifi_ssid, wifi_signal, wifi_networks = decode_wifi_status(
            values["wifi_status"]
        )
        version = decode_current_version(values["current_version"])
        update = decode_update_status(values["update_state"])
        return RobotTelemetry(
            software_version=version[0],
            software_profile=version[1],
            protocol_version=version[2],
            supports_easter_event=version[3],
            update_channel=decode_text_field(values["update_config"], 1),
            update_state=update.state if update else None,
            update_release=update.release if update else None,
            update_percentage=update.percentage if update else None,
            wifi_state=wifi_state,
            wifi_ssid=wifi_ssid,
            wifi_signal_dbm=wifi_signal,
            wifi_networks=wifi_networks,
            timezone=decode_timezone(values["time_zone"]),
            scheduled_cleanings=(
                len(schedule_entries) if isinstance(schedule_entries, tuple) else None
            ),
            schedules=schedules,
            local_cleaning_sessions=(
                len(session_entries) if isinstance(session_entries, tuple) else None
            ),
            latest_session=max(
                sessions,
                key=lambda item: item.started_at or "",
                default=None,
            ),
            native_history_revision=(
                native_history_collection_revision(session_entries)
                if isinstance(session_entries, tuple)
                else None
            ),
            tiptoe=decode_tiptoe(values["night_mode_state"]),
            child_lock_enabled=decode_binary_state(values["child_lock_enabled_state"]),
            pet_waste_enabled=decode_binary_state(values["petwaste_enabled_state"]),
            voice_enabled=decode_binary_state(values["voice_enabled_state"]),
            matter_pairing_enabled=decode_presence_state(
                values["matter_pairing_state"]
            ),
            deep_mop_enabled=decode_deep_mop_state(
                values["deep_mop_override_setting_state"]
            ),
            water_flow_factor=decode_water_flow_factor(
                values["water_flow_override_state"]
            ),
            ssh_tunnel_permission=decode_binary_state(
                values["user_tunnel_ssh_permission"]
            ),
            uploader_opt_in=decode_uploader_state(values["uploader_config_state"]),
            dock_detections=(
                dock_detections if isinstance(dock_detections, int) else None
            ),
            sink_summon_locations=(
                sink_summon_locations
                if isinstance(sink_summon_locations, int)
                else None
            ),
            coverage_time_seconds=decode_coverage_time(values["coverage_time"]),
            maintenance_recap_month=maintenance[0] if maintenance else None,
            maintenance_suggestions=maintenance[1] if maintenance else None,
            bag_pass_expires_at=decode_bag_pass(
                bag_pass_entries if isinstance(bag_pass_entries, tuple) else ()
            ),
            zones=(
                decode_zones(zone_entries) if isinstance(zone_entries, tuple) else ()
            ),
            floor_zones=decode_zones(
                floor_zone_entries if isinstance(floor_zone_entries, tuple) else (),
                decode_floor_zone,
            ),
        )

    async def _async_optional_property(self, name: str) -> bytes | None:
        """Return one optional property without hiding core robot state."""
        try:
            max_bytes = (
                WIFI_STATUS_MAX_BYTES
                if name == "wifi_status"
                else TELEMETRY_NESTED_MAX_BYTES
            )
            value = await self.async_get_property(name)
            if len(value) > max_bytes:
                raise ProtocolError("Hermes property exceeds its value byte limit")
            self._endpoint_health[name] = "ok"
            return value
        except (
            AuthenticationRequiredError,
            CannotConnectError,
            EndpointUnsupportedError,
        ) as err:
            self._endpoint_health[name] = type(err).__name__
            return None

    async def _async_edited_list(
        self, name: str, *, limit: int
    ) -> tuple[HermesCollectionEntry, ...]:
        """Read a list people edit, and read it again if it has become shorter.

        The robot says nothing at the end of a list, so a read that stalls looks
        like items somebody deleted.
        """

        def size(entries: tuple[HermesCollectionEntry, ...]) -> int:
            return len({entry.key for entry in entries if entry.value})

        entries = await self.async_get_tracked_collection_entries(name, limit=limit)
        if size(entries) < self._list_sizes.get(name, 0):
            again = await self.async_get_tracked_collection_entries(name, limit=limit)
            entries = max(again, entries, key=size)
        self._list_sizes[name] = size(entries)
        return entries

    async def _async_optional_collection_count(self, name: str) -> int | None:
        """Return one optional collection count."""
        try:
            value = await self.async_get_collection_count(name)
            self._endpoint_health[name] = "ok"
            return value
        except (
            AuthenticationRequiredError,
            CannotConnectError,
            EndpointUnsupportedError,
        ) as err:
            self._endpoint_health[name] = type(err).__name__
            return None

    async def _async_optional_collection(
        self, name: str, *, limit: int
    ) -> tuple[HermesCollectionEntry, ...] | None:
        """Return an optional local collection without hiding core state."""
        try:
            endpoint = HERMES_ENDPOINT_MAP.get(name)
            if name == HISTORY:
                value = await self._async_history_entries()
            elif name in EDITED_LISTS:
                value = await self._async_edited_list(name, limit=limit)
            elif endpoint is not None and endpoint.tracked:
                value = await self.async_get_tracked_collection_entries(
                    name, limit=limit
                )
            else:
                value = await self.async_get_collection_entries(name, limit=limit)
            self._endpoint_health[name] = "ok"
            return value
        except (
            AuthenticationRequiredError,
            CannotConnectError,
            EndpointUnsupportedError,
        ) as err:
            self._endpoint_health[name] = type(err).__name__
            return None

    async def async_inspect_endpoint(
        self, endpoint_name: str, *, limit: int = 1
    ) -> tuple[HermesCollectionEntry, ...]:
        """Read a known endpoint through its evidence-backed transport shape."""
        try:
            endpoint = HERMES_ENDPOINT_MAP[endpoint_name]
        except KeyError:
            raise ValueError(f"Unknown Hermes endpoint: {endpoint_name}") from None
        result: tuple[HermesCollectionEntry, ...]
        try:
            if endpoint.kind is HermesEndpointKind.PROPERTY:
                value = await self.async_get_property(endpoint_name)
                result = (HermesCollectionEntry(b"", value),)
            elif endpoint.tracked:
                result = await self.async_get_tracked_collection_entries(
                    endpoint_name, limit=limit
                )
            else:
                result = await self.async_get_collection_entries(
                    endpoint_name, limit=limit
                )
        except (AuthenticationRequiredError, CannotConnectError) as err:
            self._endpoint_health[endpoint_name] = type(err).__name__
            raise
        self._endpoint_health[endpoint_name] = "ok"
        return result

    @property
    def endpoint_health(self) -> dict[str, str]:
        """Return non-sensitive read health for observed endpoints."""
        return dict(self._endpoint_health)
