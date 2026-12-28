"""Validation contracts for the Matic Home Assistant actions."""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from typing import Any

import probatio
from homeassistant.helpers import config_validation as cv

from .cadence import MAX_CADENCE_INTERVAL, validate_cadence_interval
from .client import (
    HERMES_ENDPOINT_NAMES,
    CleaningMode,
    CoverageSetting,
    StainKind,
    is_sha256_hex,
)
from .const import MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE, MAX_ROOM_SEQUENCE_SIZE
from .plan_model import PLAN_SETTING_DEFAULTS

CLEAN_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("rooms"): probatio.All(
            cv.ensure_list, [cv.string], probatio.Length(max=MAX_ROOM_SEQUENCE_SIZE)
        ),
        probatio.Optional("cleaning_mode"): probatio.In(
            [value.value for value in CleaningMode]
        ),
        probatio.Optional("coverage_setting"): probatio.In(
            [value.value for value in CoverageSetting]
        ),
        probatio.Optional("ordered", default=False): cv.boolean,
    }
)

GO_TO_ROOM_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("room"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        )
    }
)

_NAME = probatio.All(cv.string, probatio.Length(min=1, max=128))


def _sha256_hex(value: str) -> str:
    if not is_sha256_hex(value):
        raise probatio.Invalid("expected a lowercase SHA-256 hex digest")
    return value


_DIGEST = probatio.All(cv.string, _sha256_hex)


def _finite(value: Any) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise probatio.Invalid("expected a finite number")
    return number


GO_TO_SPOT_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("room"): _NAME,
        probatio.Required("x"): _finite,
        probatio.Required("y"): _finite,
        probatio.Required("map_session_key"): _DIGEST,
    }
)

_SPOT_FIELDS = ("room", "x", "y", "map_session_key")


def _whole_spot(data: dict[str, Any]) -> dict[str, Any]:
    """Accept a spot with all its parts, or none."""
    if len({key in data for key in _SPOT_FIELDS}) > 1:
        raise probatio.Invalid("a spot needs its room, x, y and map key")
    return data


START_MAPPING_SERVICE_SCHEMA = probatio.All(
    cv.make_entity_service_schema(
        {
            probatio.Optional("room"): _NAME,
            probatio.Optional("x"): _finite,
            probatio.Optional("y"): _finite,
            probatio.Optional("map_session_key"): _DIGEST,
        }
    ),
    _whole_spot,
)

# A stain's circle, in metres. The action takes the sizes Matic Map offers.
STAIN_RADIUS_MIN = 0.15
STAIN_RADIUS_MAX = 1.0
CLEAN_STAIN_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("room"): _NAME,
        probatio.Required("x"): _finite,
        probatio.Required("y"): _finite,
        probatio.Required("radius"): probatio.All(
            _finite, probatio.Range(min=STAIN_RADIUS_MIN, max=STAIN_RADIUS_MAX)
        ),
        probatio.Required("stain"): probatio.In([kind.value for kind in StainKind]),
        probatio.Required("map_session_key"): _DIGEST,
    }
)


def _one_place(stop: dict[str, Any]) -> dict[str, Any]:
    """Only a saved viewpoint or an explicit camera pose can turn in place."""
    if ("room" in stop) == ("viewpoint" in stop):
        raise probatio.Invalid("a stop names either a room or a viewpoint")
    if "pose" in stop:
        if "room" not in stop:
            raise probatio.Invalid("a camera position needs a room")
        if not all(math.isfinite(stop["pose"][k]) for k in ("x", "y", "heading")):
            raise probatio.Invalid("expected finite camera coordinates")
    elif "room" in stop and stop["look_around"] != 1:
        raise probatio.Invalid("choose a viewpoint or camera position to look around")
    return stop


PHOTO_TOUR_STOP_SCHEMA = probatio.All(
    {
        probatio.Optional("room"): _NAME,
        probatio.Optional("viewpoint"): _NAME,
        probatio.Optional("pose"): {
            probatio.Required("map_session_key"): _DIGEST,
            probatio.Required("x"): probatio.Coerce(float),
            probatio.Required("y"): probatio.Coerce(float),
            probatio.Required("heading"): probatio.Coerce(float),
        },
        probatio.Optional("look_around", default=1): probatio.All(
            probatio.Coerce(int), probatio.Range(min=1, max=4)
        ),
    },
    _one_place,
)

# A tour has to finish within its 15 minutes, about a minute a photo.
MAX_TOUR_PHOTOS = 12


def _photo_budget(stops: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if sum(stop["look_around"] for stop in stops) > MAX_TOUR_PHOTOS:
        raise probatio.Invalid(f"a tour takes at most {MAX_TOUR_PHOTOS} photos")
    return stops


PHOTO_STOPS_SCHEMA = probatio.Schema(
    probatio.All(
        cv.ensure_list,
        [PHOTO_TOUR_STOP_SCHEMA],
        probatio.Length(min=1, max=MAX_TOUR_PHOTOS),
        _photo_budget,
    )
)


def _stops_or_route(data: dict[str, Any]) -> dict[str, Any]:
    if ("stops" in data) == ("route" in data):
        raise probatio.Invalid("give either stops or a saved route")
    return data


RUN_PHOTO_TOUR_SERVICE_SCHEMA = probatio.All(
    cv.make_entity_service_schema(
        {
            probatio.Optional("stops"): PHOTO_STOPS_SCHEMA,
            probatio.Optional("route"): _NAME,
            probatio.Optional("full_resolution", default=False): cv.boolean,
            probatio.Optional("report_failures", default=False): cv.boolean,
            probatio.Optional("skip_cooldown", default=False): cv.boolean,
            probatio.Optional("question"): probatio.All(
                cv.string, probatio.Length(min=1, max=500)
            ),
            probatio.Optional("ai_task_entity_id"): cv.entity_id,
        }
    ),
    _stops_or_route,
)

SAVE_PHOTO_ROUTE_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("name"): probatio.All(
            cv.string, probatio.Length(min=1, max=64)
        ),
        probatio.Required("stops"): PHOTO_STOPS_SCHEMA,
    }
)

DELETE_PHOTO_ROUTE_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {probatio.Required("route"): _NAME}
)


def _all_or_none(data: dict[str, Any]) -> dict[str, Any]:
    if len({"x", "y", "heading"} & data.keys()) not in (0, 3):
        raise probatio.Invalid("give x, y and heading together, or none of them")
    return data


SAVE_PHOTO_VIEWPOINT_SERVICE_SCHEMA = probatio.All(
    cv.make_entity_service_schema(
        {
            probatio.Required("name"): probatio.All(
                cv.string, probatio.Length(min=1, max=64)
            ),
            probatio.Optional("x"): probatio.Coerce(float),
            probatio.Optional("y"): probatio.Coerce(float),
            probatio.Optional("heading"): probatio.All(
                probatio.Coerce(float), probatio.Range(min=-360, max=360)
            ),
        }
    ),
    _all_or_none,
)

DELETE_PHOTO_VIEWPOINT_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {probatio.Required("viewpoint"): _NAME}
)

_REVISION = probatio.All(cv.string, probatio.Length(min=65, max=65))
QUEUE_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("room"): _NAME,
        probatio.Optional("queue_revision"): _REVISION,
    }
)
CLEAN_ROOM_AGAIN_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("queue_revision"): _REVISION,
        probatio.Required("room"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("cleaning_mode"): probatio.In(
            [mode.value for mode in CleaningMode]
        ),
        probatio.Optional("coverage_setting"): probatio.In(
            [setting.value for setting in CoverageSetting]
        ),
    }
)

CLEAN_AREA_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("area"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("cleaning_mode"): probatio.In(
            [value.value for value in CleaningMode]
        ),
        probatio.Optional("coverage_setting"): probatio.In(
            [value.value for value in CoverageSetting]
        ),
    }
)


def _cadence_interval_validator(field: str) -> Callable[[object], int | None]:
    """Adapt the shared cadence validator to probatio errors."""

    def validate(value: object) -> int | None:
        try:
            return validate_cadence_interval(value, field)
        except ValueError as err:
            raise probatio.Invalid(
                f"Use a whole number from 1 to {MAX_CADENCE_INTERVAL}"
            ) from err

    return validate


def _smart_stop_threshold(value: object) -> int:
    """Validate an integer progress percentage without accepting booleans."""
    if isinstance(value, bool):
        raise probatio.Invalid("expected an integer percentage")
    return probatio.All(probatio.Coerce(int), probatio.Range(min=0, max=100))(value)


ROOM_CADENCE_SCHEMA = probatio.Schema(
    {
        probatio.Optional("scope", default="plan"): probatio.In(("plan", "shared")),
        probatio.Optional("mop_every_n"): probatio.Any(
            None,
            _cadence_interval_validator("mop_every_n"),
        ),
        probatio.Optional("coverage_every_n"): probatio.Any(
            None,
            _cadence_interval_validator("coverage_every_n"),
        ),
        probatio.Optional("periodic_coverage_setting"): probatio.Any(
            None, probatio.In([value.value for value in CoverageSetting])
        ),
        probatio.Optional("do_mop_next", default=False): cv.boolean,
        probatio.Optional("do_coverage_next", default=False): cv.boolean,
    }
)

_ROOM_FIELDS = {
    probatio.Required("room"): cv.string,
    probatio.Optional("cleaning_mode"): probatio.In(
        [value.value for value in CleaningMode]
    ),
    probatio.Optional("coverage_setting"): probatio.In(
        [value.value for value in CoverageSetting]
    ),
}
SAVED_ROOM_SCHEMA = probatio.Schema(_ROOM_FIELDS)
SAVED_PLAN_ROOM_SCHEMA = probatio.Schema(
    {
        **_ROOM_FIELDS,
        probatio.Optional("cadence"): ROOM_CADENCE_SCHEMA,
        probatio.Optional("smart_stop"): cv.boolean,
        probatio.Optional("tiptoe"): cv.boolean,
        probatio.Optional("smart_stop_threshold"): _smart_stop_threshold,
    }
)
# Areas take the same overrides as clean_area and never a cadence: the robot
# reports no per-area completion, so an area runs every time.
SAVED_PLAN_AREA_SCHEMA = probatio.Schema(
    {
        probatio.Required("area"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("cleaning_mode"): probatio.In(
            [value.value for value in CleaningMode]
        ),
        probatio.Optional("coverage_setting"): probatio.In(
            [value.value for value in CoverageSetting]
        ),
        probatio.Optional("smart_stop"): cv.boolean,
    }
)


def saved_plan_entry(value: object) -> dict[str, Any]:
    """Validate one plan entry: a mapped room or a saved custom area."""
    if isinstance(value, Mapping) and "area" in value:
        if "room" in value:
            raise probatio.Invalid("Use either room or area in one entry")
        return dict(SAVED_PLAN_AREA_SCHEMA(value))
    return dict(SAVED_PLAN_ROOM_SCHEMA(value))


SAVED_PLAN_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("plan"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        )
    }
)

RUN_SELECTED_PLAN_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("plan"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("preview_token"): _DIGEST,
        probatio.Optional("run_behavior"): probatio.In(("intelligent", "ordered")),
        probatio.Optional("wait"): cv.boolean,
    }
)


_SEQUENCE_ENTRY_SCHEMAS = {
    "room": SAVED_PLAN_ROOM_SCHEMA,
    "area": SAVED_PLAN_AREA_SCHEMA,
    "area_ref": probatio.Schema(
        {
            probatio.Required("area_ref"): probatio.All(
                cv.string, probatio.Length(min=32, max=128)
            ),
            probatio.Required("name"): probatio.All(
                cv.string, probatio.Length(min=1, max=128)
            ),
            probatio.Optional(
                "cleaning_mode", default=CleaningMode.BOTH.value
            ): probatio.In([value.value for value in CleaningMode]),
            probatio.Optional(
                "coverage_setting", default=CoverageSetting.OPTIMAL.value
            ): probatio.In([value.value for value in CoverageSetting]),
            probatio.Optional("smart_stop", default=False): cv.boolean,
        }
    ),
}


def _sequence_entry(value: object) -> dict[str, Any]:
    """Validate one room, saved area, or reviewed outline by its identity."""
    if not isinstance(value, Mapping):
        raise probatio.Invalid("a sequence entry must be an object")
    if "tiptoe" in value:
        raise probatio.Invalid("Tiptoe overrides require a saved plan")
    identities = value.keys() & _SEQUENCE_ENTRY_SCHEMAS.keys()
    if not identities:
        raise probatio.Invalid("a sequence entry needs a room or area")
    if len(identities) != 1:
        raise probatio.Invalid("Use one room or area identity per entry")
    return dict(_SEQUENCE_ENTRY_SCHEMAS[identities.pop()](value))


def _room_sequence_request(data: dict[str, Any]) -> dict[str, Any]:
    """Accept a rooms list, option-bearing entries, or every room on the floor."""
    if not data.get("all_rooms"):
        data.pop("all_rooms", None)
    if len(data.keys() & {"rooms", "entries", "all_rooms"}) != 1:
        raise probatio.Invalid("provide exactly one of rooms, entries or all_rooms")
    if "all_rooms" in data:
        return data
    if "rooms" in data:
        data["rooms"] = probatio.All(
            cv.ensure_list,
            [SAVED_ROOM_SCHEMA],
            probatio.Length(min=1, max=MAX_ROOM_SEQUENCE_SIZE),
        )(data["rooms"])
    else:
        data["entries"] = probatio.All(
            cv.ensure_list,
            [_sequence_entry],
            probatio.Length(min=1, max=MAX_ROOM_SEQUENCE_SIZE),
        )(data["entries"])
    return data


_ROOM_SEQUENCE_FIELDS = {
    probatio.Optional("rooms"): cv.ensure_list,
    probatio.Optional("entries"): cv.ensure_list,
    probatio.Optional("all_rooms"): cv.boolean,
    probatio.Optional(
        "return_to_base", default=PLAN_SETTING_DEFAULTS["return_to_base"]
    ): cv.boolean,
    probatio.Optional("use_room_schedule", default=False): cv.boolean,
    probatio.Optional("override_room_schedule", default=False): cv.boolean,
}
CLEAN_ROOM_SEQUENCE_SCHEMA = probatio.All(
    cv.make_entity_service_schema(
        {
            **_ROOM_SEQUENCE_FIELDS,
            probatio.Optional("preview_token"): _DIGEST,
            probatio.Optional("wait"): cv.boolean,
        }
    ),
    _room_sequence_request,
)
PREVIEW_ROOM_SEQUENCE_SCHEMA = probatio.All(
    cv.make_entity_service_schema(_ROOM_SEQUENCE_FIELDS), _room_sequence_request
)

PLAN_TARGET_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("include_unmanaged", default=False): cv.boolean,
        probatio.Optional("stop_now", default=False): cv.boolean,
        probatio.Optional("expected_run_id"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
    }
)

RESET_PLAN_HISTORY_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("plan"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("all_plans", default=False): cv.boolean,
    }
)

RESET_ROOM_CADENCE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("plan"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("room_id"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional("modes"): probatio.All(
            cv.ensure_list,
            [probatio.In(("mop", "coverage"))],
            probatio.Length(min=1, max=2),
        ),
    }
)

DELETE_ROOM_SCHEDULE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("room_id"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Required("expected_token"): _DIGEST,
    }
)

LIST_PLANS_SCHEMA = cv.make_entity_service_schema({})

SAVE_PLAN_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Optional("create_only", default=False): cv.boolean,
        probatio.Optional("plan_id"): probatio.All(
            cv.string, probatio.Length(min=1, max=64)
        ),
        probatio.Required("name"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        ),
        probatio.Optional(
            "enabled", default=PLAN_SETTING_DEFAULTS["enabled"]
        ): cv.boolean,
        probatio.Optional(
            "run_behavior", default=PLAN_SETTING_DEFAULTS["run_behavior"]
        ): probatio.In(("intelligent", "ordered")),
        probatio.Required("rooms"): probatio.All(
            cv.ensure_list,
            [saved_plan_entry],
            probatio.Length(min=1, max=MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE),
        ),
        probatio.Optional(
            "return_to_base", default=PLAN_SETTING_DEFAULTS["return_to_base"]
        ): cv.boolean,
        # Deprecated save_plan compatibility: when supplied these are fallback
        # values for entries that omit their own Smart Stop settings.
        probatio.Optional("finish_current_room"): cv.boolean,
        probatio.Optional("finish_current_room_threshold"): _smart_stop_threshold,
        probatio.Optional(
            "occupancy_aware", default=PLAN_SETTING_DEFAULTS["occupancy_aware"]
        ): cv.boolean,
        probatio.Optional(
            "before_after_photos", default=PLAN_SETTING_DEFAULTS["before_after_photos"]
        ): cv.boolean,
        probatio.Optional("occupancy_sensors", default=dict): probatio.All(
            {
                probatio.All(cv.string, probatio.Length(min=1, max=128)): (
                    cv.entity_domain("binary_sensor")
                )
            },
            probatio.Length(max=MAX_LEGACY_PLAN_ROOM_SEQUENCE_SIZE),
        ),
        probatio.Optional(
            "start_timeout", default=PLAN_SETTING_DEFAULTS["start_timeout"]
        ): probatio.All(probatio.Coerce(int), probatio.Range(min=10, max=600)),
        probatio.Optional(
            "completion_timeout", default=PLAN_SETTING_DEFAULTS["completion_timeout"]
        ): probatio.All(probatio.Coerce(int), probatio.Range(min=60, max=43200)),
    }
)

PLAN_REFERENCE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("plan"): probatio.All(
            cv.string, probatio.Length(min=1, max=128)
        )
    }
)

INSPECT_ENDPOINT_SERVICE_SCHEMA = cv.make_entity_service_schema(
    {
        probatio.Required("endpoint"): probatio.In(HERMES_ENDPOINT_NAMES),
        probatio.Optional("limit", default=32): probatio.All(
            probatio.Coerce(int), probatio.Range(min=1, max=256)
        ),
    }
)

FIRMWARE_SNAPSHOT_SCHEMA = cv.make_entity_service_schema({})
