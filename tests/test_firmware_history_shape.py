"""A clean's record never reads as a change of the robot's firmware."""

from __future__ import annotations

from custom_components.matic_robot import firmware
from custom_components.matic_robot.firmware_reports import shapes


def test_a_report_leaves_out_the_nested_fields_of_a_clean() -> None:
    """Baselines of older versions hold none, so each would read as new."""
    assert shapes(
        {
            "endpoints": [
                {
                    "name": "coverage_session_history",
                    "status": "populated",
                    "entries": [{"wire_shape": ["5:2", "5:2/11:2"]}],
                },
                {
                    "name": "schedule_events",
                    "status": "populated",
                    "entries": [{"wire_shape": ["7:2", "7:2/1:2"]}],
                },
            ]
        }
    ) == {
        "coverage_session_history": ["5:2"],
        "schedule_events": ["7:2", "7:2/1:2"],
    }


def test_a_comparison_names_only_the_records_own_new_fields() -> None:
    def snapshot(*paths: str) -> dict:
        entries = [{"wire_shape": list(paths)}]
        history = {"name": "coverage_session_history", "entries": entries}
        return {
            "analysis_version": firmware.ANALYSIS_VERSION,
            "endpoints": [{**history, "status": "populated"}],
        }

    compared = firmware._compare_snapshots(
        snapshot("5:2"), snapshot("5:2", "5:2/11:2", "7:0")
    )
    assert compared["new_wire_shapes"] == {"coverage_session_history": ["7:0"]}
