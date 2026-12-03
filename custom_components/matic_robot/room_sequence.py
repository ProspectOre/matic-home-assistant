"""Immutable fingerprints for saved plan previews."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from typing import Any


def saved_plan_preview_token(
    preview: Mapping[str, Any],
    *,
    entry_id: str,
    floor_token: str,
    room_identities: Mapping[str, str],
) -> str:
    """Fingerprint only the authoritative inputs and output of a saved run."""
    execution_keys = (
        "plan_id",
        "intelligent",
        "run_behavior",
        "return_to_base",
        "finish_current_room",
        "finish_current_room_threshold",
        "start_timeout",
        "completion_timeout",
    )
    rooms = preview.get("rooms")
    execution = {key: preview.get(key) for key in execution_keys}
    if "smart_stop_entries" in preview:
        execution["smart_stop_entries"] = preview["smart_stop_entries"]
    payload = {
        "kind": "saved_plan_preview_v1",
        "entry_id": entry_id,
        "floor_token": floor_token,
        "room_identities": dict(sorted(room_identities.items())),
        "execution": execution,
        "rooms": rooms if isinstance(rooms, list) else [],
    }
    entries = preview.get("entries")
    if isinstance(entries, list) and any(
        isinstance(entry, Mapping) and entry.get("kind") == "area" for entry in entries
    ):
        # Each area's binding status and geometry fingerprint, and its place
        # among the rooms, decide the run. Room-only plans keep their token.
        payload["entries"] = entries
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()
