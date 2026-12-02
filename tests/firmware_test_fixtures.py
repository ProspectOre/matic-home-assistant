"""Synthetic firmware snapshot fixtures shared by firmware tests."""

from __future__ import annotations

from custom_components.matic_robot.firmware import ANALYSIS_VERSION


def _snapshot(
    version: str = "v168.11",
    *,
    status: str = "populated",
    value_hash: str = "one",
    wire_shapes: list[str] | None = None,
) -> dict[str, object]:
    return {
        "analysis_version": ANALYSIS_VERSION,
        "captured_at": "2026-07-20T00:00:00+00:00",
        "firmware_version": version,
        "protocol_version": 25,
        "endpoint_count": 1,
        "populated_endpoints": int(status == "populated"),
        "empty_endpoints": int(status == "empty"),
        "failed_endpoints": int(status == "error"),
        "structural_endpoints": 1,
        "wire_shape_count": len(wire_shapes) if wire_shapes is not None else 1,
        "endpoints": [
            {
                "name": "current_version",
                "kind": "property",
                "status": status,
                "entries": [
                    {
                        "value_sha256": value_hash,
                        "wire_shape": wire_shapes
                        if wire_shapes is not None
                        else ["1:2"],
                    }
                ],
            }
        ],
    }
