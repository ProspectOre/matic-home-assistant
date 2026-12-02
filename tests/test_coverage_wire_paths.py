"""Synthetic official-encoder fixtures and mixed mission ownership tests."""

from collections import Counter
from itertools import product
from uuid import UUID

import pytest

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
    coverage_command_goal_signatures,
    coverage_plan_goal_signatures,
)
from custom_components.matic_robot.client.wire import (
    bytes_fields,
    uuid_string,
)
from custom_components.matic_robot.client.wire import (
    first_bytes as b,
)
from custom_components.matic_robot.client.wire import (
    first_varint as v,
)
from tests.mixed_coverage_fakes import (
    OFFICIAL_MOP,
    OFFICIAL_VACUUM,
    PARTITION,
    ROOMS,
    coverage,
    coverage_plan_from_command,
)


@pytest.mark.parametrize(
    "official,second_mode", [(OFFICIAL_VACUUM, Mode.VACUUM), (OFFICIAL_MOP, Mode.MOP)]
)
def test_mixed_update_matches_official_bytes(official, second_mode):
    c = coverage(official)
    goals = bytes_fields(b(c, 5), 1)
    rounds = [UUID(uuid_string(b(b(g, 6), 1))) for g in goals]
    rounds += [UUID(int=900 + n) for n in range(16 - len(rounds))]
    session = UUID(uuid_string(b(c, 6)))
    ids = iter([*rounds, session, UUID(int=999), UUID(uuid_string(b(c, 7)))])
    commands = encode_mixed_coverage_commands(
        mission_id=42,
        partition_id=PARTITION,
        region_ids=ROOMS,
        settings=[Setting.QUICK, Setting.OPTIMAL],
        modes=[Mode.VACUUM, second_mode],
        command_id_factory=lambda: next(ids),
    )
    assert commands.update == official
    assert commands.session_id == str(session)
    initial = coverage(commands.initial)
    assert b(initial, 6) == b(c, 6)
    assert b(initial, 7) != b(c, 7)
    assert bytes_fields(b(initial, 5), 1)[:8] == goals[:8]


def test_mixed_commands_keep_a_supplied_session_identity():
    session_id = UUID("33333333-3333-4333-8333-333333333333")
    commands = encode_mixed_coverage_commands(
        mission_id=42,
        partition_id=PARTITION,
        region_ids=ROOMS,
        settings=[Setting.QUICK, Setting.OPTIMAL],
        modes=[Mode.VACUUM, Mode.MOP],
        session_id=session_id,
    )

    assert commands.session_id == str(session_id)
    assert uuid_string(b(coverage(commands.initial), 6)) == str(session_id)
    assert uuid_string(b(coverage(commands.update), 6)) == str(session_id)


@pytest.mark.parametrize(
    "mode1,mode2,setting1,setting2", list(product(Mode, Mode, Setting, Setting))
)
def test_all_mode_setting_pairs_preserve_first_room(mode1, mode2, setting1, setting2):
    commands = encode_mixed_coverage_commands(
        mission_id=42,
        partition_id=PARTITION,
        region_ids=ROOMS,
        settings=[setting1, setting2],
        modes=[mode1, mode2],
    )
    initial, update = map(coverage, (commands.initial, commands.update))
    count = {Mode.VACUUM: 8, Mode.MOP: 4, Mode.BOTH: 12}
    before, after = [bytes_fields(b(c, 5), 1) for c in (initial, update)]
    assert len(after) == count[mode1] + count[mode2]
    assert before[: count[mode1]] == after[: count[mode1]]
    assert b(initial, 6) == b(update, 6)
    for goal in after[count[mode1] :]:
        spec = b(b(goal, 6), 3)
        assert v(spec, 1) == (
            1
            if v(spec, 4) == 1
            else {Setting.QUICK: 2, Setting.OPTIMAL: 1, Setting.HEAVY_DUTY: 0}[setting2]
        )
        assert v(spec, 4) in (
            {0, 1} if mode2 == Mode.BOTH else {0} if mode2 == Mode.VACUUM else {1}
        )
        if v(spec, 4) == 1:
            assert v(spec, 2) == 0


def test_coverage_plan_readback_matches_full_transmitted_goal_multiset():
    expected = coverage_command_goal_signatures(OFFICIAL_MOP)
    readback = coverage_plan_goal_signatures(coverage_plan_from_command(OFFICIAL_MOP))

    assert len(expected) == 12
    assert Counter(readback) == Counter(expected)
