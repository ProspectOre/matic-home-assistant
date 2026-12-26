"""Photo trip action text describes the optional external destination."""

import json
from pathlib import Path


def test_photo_trip_fields_describe_ai_destination() -> None:
    root = Path("custom_components/matic_robot")
    for path in [
        root / "strings.json",
        *sorted((root / "translations").glob("*.json")),
    ]:
        fields = json.loads(path.read_text())["services"]["run_photo_tour"]["fields"]
        for field in ("question", "ai_task_entity_id"):
            assert fields[field]["name"]
            assert fields[field]["description"]


def test_schedule_tool_says_refills_are_excluded() -> None:
    from custom_components.matic_robot.llm_status import MaticGetSchedulesTool

    assert "refill schedules" in MaticGetSchedulesTool.description
    assert "refill schedules" in Path("docs/assistant-tools.md").read_text()
