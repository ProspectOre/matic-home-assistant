"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

from collections import Counter

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client import wire as wire_module
from custom_components.matic_robot.client.commands import (
    CleaningMode as Mode,
)
from custom_components.matic_robot.client.commands import (
    CoverageSetting as Setting,
)
from custom_components.matic_robot.client.commands import (
    encode_mixed_coverage_commands,
)
from custom_components.matic_robot.client.coverage_goals import (
    _MAX_COVERAGE_FIELDS_PER_MESSAGE,
    _MAX_COVERAGE_FIELDS_PER_PLAN,
    coverage_command_goal_signatures,
    coverage_plan_goal_signatures,
    coverage_readback_matches,
)
from tests.mixed_coverage_fakes import (
    OFFICIAL_MOP,
    PARTITION,
    ROOMS,
    _command_for_goal_containers,
    _command_for_goals,
    _plan_for_goals,
    _plan_for_groups,
    _synthetic_goal,
    coverage_plan_from_command,
)
from tests.wire_builders import _field, _varint_field


def test_mixed_readback_normalization_rejects_other_missing_or_changed_goals():
    expected = Counter(coverage_command_goal_signatures(OFFICIAL_MOP))
    assert not coverage_readback_matches(Counter(), Counter())
    for index in (0, -2):
        actual = Counter(
            coverage_plan_goal_signatures(
                coverage_plan_from_command(OFFICIAL_MOP, drop_goal_index=index)
            )
        )
        assert not coverage_readback_matches(expected, actual)

    normalized = Counter(
        coverage_plan_goal_signatures(
            coverage_plan_from_command(OFFICIAL_MOP, drop_goal_index=-1)
        )
    )
    optional = next(goal for goal in expected if goal[3:] == (1, 3))
    required = next(goal for goal in expected if goal[3:] == (1, 2))
    assert coverage_readback_matches(expected, normalized)
    assert not coverage_readback_matches(expected, normalized + Counter({required: 1}))
    assert not coverage_readback_matches(expected, normalized + Counter({optional: 2}))
    changed_setting = (*required[:1], 2, *required[2:])
    assert not coverage_readback_matches(
        expected, normalized - Counter({required: 1}) + Counter({changed_setting: 1})
    )


def test_mixed_readback_normalization_rejects_unupdated_initial_plan():
    commands = encode_mixed_coverage_commands(
        mission_id=42,
        partition_id=PARTITION,
        region_ids=ROOMS,
        settings=[Setting.QUICK, Setting.OPTIMAL],
        modes=[Mode.VACUUM, Mode.MOP],
    )
    expected = Counter(coverage_command_goal_signatures(commands.update))
    initial = Counter(
        coverage_plan_goal_signatures(coverage_plan_from_command(commands.initial))
    )
    assert not coverage_readback_matches(expected, initial)


def test_mixed_readback_normalizes_each_mop_room_independently():
    commands = encode_mixed_coverage_commands(
        mission_id=42,
        partition_id=PARTITION,
        region_ids=ROOMS,
        settings=[Setting.QUICK, Setting.OPTIMAL],
        modes=[Mode.MOP, Mode.MOP],
    )
    expected = Counter(coverage_command_goal_signatures(commands.update))
    optional = Counter({goal: 1 for goal in expected if goal[3:] == (1, 3)})
    assert optional.total() == 2
    assert coverage_readback_matches(expected, expected - optional)


def test_coverage_plan_readback_ignores_unknown_spec_extensions():
    assert len(coverage_plan_goal_signatures(_plan_for_goals(_synthetic_goal()))) == 1


def test_coverage_goal_decoders_reject_unbounded_or_empty_shapes():
    with pytest.raises(DecodeError, match="byte limit"):
        coverage_command_goal_signatures(b"x" * (2 * 1024 * 1024 + 1))
    with pytest.raises(DecodeError, match="invalid goal count"):
        coverage_command_goal_signatures(_command_for_goals())
    with pytest.raises(DecodeError, match="missing protobuf field 15"):
        coverage_command_goal_signatures(b"")
    with pytest.raises(DecodeError, match="byte limit"):
        coverage_plan_goal_signatures(b"x" * (2 * 1024 * 1024 + 1))
    with pytest.raises(DecodeError, match="no observed"):
        coverage_plan_goal_signatures(b"")
    with pytest.raises(DecodeError, match="container is malformed"):
        coverage_plan_goal_signatures(_field(7, b""))
    with pytest.raises(DecodeError, match="list is empty"):
        coverage_plan_goal_signatures(_field(7, _field(1, b"")))


def test_coverage_command_rejects_malformed_trailing_envelope_data():
    with pytest.raises(DecodeError, match="truncated protobuf varint"):
        coverage_command_goal_signatures(
            _command_for_goals(_synthetic_goal()) + b"\x08\x80"
        )


def test_coverage_goal_decoders_reject_excessive_counts_and_fields():
    goal = _synthetic_goal()
    all_goal_fields = [_field(1, goal) for _ in range(4097)]
    with pytest.raises(DecodeError, match="invalid goal count"):
        coverage_command_goal_signatures(
            _command_for_goal_containers(
                b"".join(all_goal_fields[:2049]),
                b"".join(all_goal_fields[2049:]),
            )
        )
    with pytest.raises(DecodeError, match="too many active goals"):
        coverage_plan_goal_signatures(
            _plan_for_groups(
                b"".join(all_goal_fields[:2049]),
                b"".join(all_goal_fields[2049:]),
            )
        )
    too_many_fields = _field(7, _field(1, _varint_field(2, 0) * 4097))
    with pytest.raises(DecodeError, match="too many fields"):
        coverage_plan_goal_signatures(too_many_fields)


def test_coverage_field_limit_stops_before_materializing_excess_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    materialized_fields = 0
    original_field_factory = wire_module.WireField

    def count_field_allocations(
        number: int, wire_type: int, value: int | bytes
    ) -> wire_module.WireField:
        nonlocal materialized_fields
        materialized_fields += 1
        return original_field_factory(number, wire_type, value)

    monkeypatch.setattr(wire_module, "WireField", count_field_allocations)
    too_many_fields = _field(7, _field(1, _varint_field(2, 0) * 4097))

    with pytest.raises(DecodeError, match="too many fields"):
        coverage_plan_goal_signatures(too_many_fields)

    # The outer container and group each contain one field; the dense goal
    # message constructs exactly the configured maximum, then stops.
    assert materialized_fields == _MAX_COVERAGE_FIELDS_PER_MESSAGE + 2


def test_coverage_command_field_limit_stops_before_materializing_excess_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    materialized_fields = 0
    original_field_factory = wire_module.WireField

    def count_field_allocations(
        number: int, wire_type: int, value: int | bytes
    ) -> wire_module.WireField:
        nonlocal materialized_fields
        materialized_fields += 1
        return original_field_factory(number, wire_type, value)

    monkeypatch.setattr(wire_module, "WireField", count_field_allocations)
    payload = _varint_field(1, 0) * (_MAX_COVERAGE_FIELDS_PER_MESSAGE + 1)

    with pytest.raises(DecodeError, match="too many fields"):
        coverage_command_goal_signatures(payload)

    assert materialized_fields == _MAX_COVERAGE_FIELDS_PER_MESSAGE


def test_coverage_plan_accepts_the_configured_goal_limit() -> None:
    goal = _synthetic_goal()

    signatures = coverage_plan_goal_signatures(_plan_for_goals(*([goal] * 4096)))

    assert len(signatures) == 4096


def test_coverage_command_accepts_the_configured_goal_limit() -> None:
    goal = _synthetic_goal()

    signatures = coverage_command_goal_signatures(_command_for_goals(*([goal] * 4096)))

    assert len(signatures) == 4096


@pytest.mark.parametrize(
    "parser,payload_builder",
    [
        (coverage_plan_goal_signatures, _plan_for_goals),
        (coverage_command_goal_signatures, _command_for_goals),
    ],
    ids=("plan", "command"),
)
def test_coverage_decoders_bound_aggregate_field_allocations(
    parser,
    payload_builder,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    materialized_fields = 0
    original_field_factory = wire_module.WireField

    def count_field_allocations(
        number: int, wire_type: int, value: int | bytes
    ) -> wire_module.WireField:
        nonlocal materialized_fields
        materialized_fields += 1
        return original_field_factory(number, wire_type, value)

    monkeypatch.setattr(wire_module, "WireField", count_field_allocations)
    spec = (
        _varint_field(1, 1)
        + _varint_field(2, 0)
        + _varint_field(4, 1)
        + _varint_field(5, 0)
        + _varint_field(6, 0) * 100
    )
    goal = _synthetic_goal(spec=spec)
    payload = payload_builder(*([goal] * 4096))
    assert len(payload) <= 2 * 1024 * 1024

    with pytest.raises(DecodeError, match="too many fields"):
        parser(payload)

    assert materialized_fields == _MAX_COVERAGE_FIELDS_PER_PLAN


@pytest.mark.parametrize(
    "goal",
    [
        b"bad",
        _synthetic_goal(
            spec=_field(1, b"\x01")
            + _varint_field(2, 0)
            + _varint_field(4, 1)
            + _varint_field(5, 0)
        ),
        _synthetic_goal(
            spec=_varint_field(1, 1)
            + _varint_field(1, 1)
            + _varint_field(2, 0)
            + _varint_field(4, 1)
            + _varint_field(5, 0)
        ),
        _synthetic_goal(
            spec=_varint_field(1, 1) + _varint_field(2, 0) + _varint_field(4, 1)
        ),
        _synthetic_goal(duplicate_round=True),
    ],
)
def test_coverage_goal_decoder_rejects_malformed_goal_specs(goal):
    with pytest.raises(DecodeError):
        coverage_plan_goal_signatures(_plan_for_goals(goal))


@pytest.mark.parametrize(
    "overrides",
    [
        {"region_ids": ROOMS[:1]},
        {"settings": []},
        {"modes": []},
        {"region_ids": [ROOMS[0], ROOMS[0]]},
        {"modes": ["unknown", Mode.VACUUM]},
        {"settings": ["unknown", Setting.QUICK]},
    ],
)
def test_mixed_rejects_invalid_inputs(overrides):
    args = {
        "mission_id": 42,
        "partition_id": PARTITION,
        "region_ids": ROOMS,
        "settings": [Setting.QUICK, Setting.OPTIMAL],
        "modes": [Mode.VACUUM, Mode.MOP],
    }
    args.update(overrides)
    with pytest.raises(ValueError):
        encode_mixed_coverage_commands(**args)
