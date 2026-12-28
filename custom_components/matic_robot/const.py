"""Constants for Matic Hermes."""

from typing import Final

DOMAIN: Final = "matic_robot"
BLUETOOTH_HELP_URL: Final = (
    "https://github.com/ProspectOre/matic-home-assistant/"
    "blob/main/docs/hermes-pairing.md#home-assistant-container"
)
# Matic Map's panel, at /matic-map in Home Assistant.
MATIC_MAP_URL_PATH: Final = "matic-map"
PLATFORMS: Final = [
    "binary_sensor",
    "button",
    "calendar",
    "camera",
    "event",
    "image",
    "number",
    "select",
    "sensor",
    "switch",
    "time",
    "update",
    "vacuum",
]

# The Bluetooth address of the robot that issued the saved credential.
CONF_BLUETOOTH_ADDRESS: Final = "bluetooth_address"
CONF_CERTIFICATE_FINGERPRINT: Final = "certificate_fingerprint"
CONF_CLEANING_MODE: Final = "cleaning_mode"
CONF_COVERAGE_SETTING: Final = "coverage_setting"
CONF_HERMES_CREDENTIAL: Final = "hermes_credential"
CONF_HOSTNAME: Final = "hostname"
# How the saved credential was obtained: paired here over Bluetooth, or
# imported from a pairing made on another device. Entries saved before this
# was recorded were all paired over Bluetooth.
CONF_PAIRING_METHOD: Final = "pairing_method"
CONF_SERIAL_NUMBER: Final = "serial_number"
CONF_PHOTO_ALLOW_UNATTENDED: Final = "photo_allow_unattended"
CONF_PHOTO_NO_PHOTO_ROOMS: Final = "photo_no_photo_rooms"
CONF_PHOTO_COOLDOWN_SECONDS: Final = "photo_cooldown_seconds"
CONF_PHOTO_CLEAR_ROBOT: Final = "photo_clear_robot"

PAIRING_METHOD_BLUETOOTH: Final = "bluetooth"
PAIRING_METHOD_IMPORT: Final = "import"

DEFAULT_PORT: Final = 16320
SERVICE_TYPE: Final = "_matic_hermes._tcp.local."
# The heartbeat reads what the robot does not push: this often while it is
# off its dock, and at the slow interval on it. Telemetry is cached for the
# slow interval and the floor plan for the map interval.
UPDATE_INTERVAL_SECONDS: Final = 30
SLOW_UPDATE_INTERVAL_SECONDS: Final = 300
MAP_UPDATE_INTERVAL_SECONDS: Final = 900
MAP_REOPEN_INTERVAL_SECONDS: Final = 10
MAX_ROOM_SEQUENCE_SIZE: Final = 100
MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE: Final = 256

DATA_PLAN_MANAGER: Final = "cleaning_plan_manager"
DATA_FIRMWARE_TRACKER: Final = "firmware_tracker"
DATA_LLM_API: Final = "llm_api"

EVENT_FIRMWARE_CHANGED: Final = f"{DOMAIN}_firmware_changed"
EVENT_FIRMWARE_ANALYZED: Final = f"{DOMAIN}_firmware_analyzed"
EVENT_CLEANING_FINISHED: Final = f"{DOMAIN}_cleaning_finished"
EVENT_PLAN_STARTED: Final = f"{DOMAIN}_plan_started"
EVENT_PLAN_FINISHED: Final = f"{DOMAIN}_plan_finished"
EVENT_PLAN_DOCKED: Final = f"{DOMAIN}_plan_docked"
EVENT_ACTIVITY_OBSERVED: Final = f"{DOMAIN}_activity_observed"
EVENT_CUES: Final = f"{DOMAIN}_cues"
EVENT_HAZARD_DETECTED: Final = f"{DOMAIN}_hazard_detected"

# Run lifecycle bus events, as `matic_robot_<type>`. Every one but
# cleaning_finished, the robot's own record, names the robot's vacuum entity.
CLEANING_FINISHED: Final = "cleaning_finished"
RUN_EVENT_TYPES: Final = (
    "plan_started",
    "room_held",
    "room_started",
    "room_completed",
    "room_skipped",
    "room_failed",
    "room_cancelled",
    "room_interrupted",
    "room_ended_unverified",
    "room_reconciled",
    "area_started",
    "area_finished",
    "area_skipped",
    "area_failed",
    "plan_finished",
    "plan_docked",
    CLEANING_FINISHED,
)

CUES_EVENT_TYPES: Final = (
    "disabled",
    "ready",
    "wake_word_detected",
    "intent_processing",
    "intent_classified",
    "intent_rejected",
    "gesture_awaiting_pointed_target",
    "gesture_pointed_target_accepted",
    "gesture_no_target_found",
    "gesture_facing_user",
    "gesture_person_not_found",
    "gesture_following",
    "following_started",
    "following_stopped",
)

CONF_INCLUDE_NATIVE_CLEANINGS = "include_native_cleanings"

# The buttons for one saved plan and one saved custom area. Each unique ID is
# the serial number, this key and the item's ID.
PLAN_BUTTON_KEY: Final = "run_plan"
AREA_BUTTON_KEY: Final = "clean_area"
