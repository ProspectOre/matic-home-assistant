"""Protocol fixtures for official Matic coverage commands."""

from __future__ import annotations

import hashlib
from base64 import b64decode
from collections.abc import Iterator
from uuid import UUID

import pytest

from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    StainKind,
    encode_coverage_command,
    encode_custom_coverage_command,
    encode_stain_command,
)
from custom_components.matic_robot.client.wire import (
    bytes_fields,
    first_bytes,
    uuid_string,
)

PARTITION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
REGION_ID = "11111111-1111-4111-8111-111111111111"

# Produced by Matic 1.167.0's own offline Android encoder from the public,
# synthetic identifiers above and mission 42. No robot data is present.
OFFICIAL_STANDARD_VACUUM = b64decode(
    "erYGCrMGGrAGEgQSAgoAGgUVKgAAACrwBRJcMiIKFhIUEhIJVEAyPVHmPY8R0uwgOi/3oKoaCAgBEAAgACgAOjYKFgoUEhIJqkqqqqqqqqoRqqqqqqqqqooSAgoAGhgaFhIUEhIJEUEREREREREREREREREREYESXDIiChYSFBISCe9NP5mwx/aREZc5e6+VCpGBGggIARAAIAAoATo2ChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEgIKABoYGhYSFBISCRFBERERERERERERERERERGBElwyIgoWEhQSEgk3T/slO/8awxEdIG4p+wgklxoICAEQACAAKAI6NgoWChQSEgmqSqqqqqqqqhGqqqqqqqqqihICCgAaGBoWEhQSEgkRQRERERERERERERERERERgRJcMiIKFhIUEhIJ7ER+9T7qt30RA04GIBgwWqYaCAgBEAAgACgDOjYKFgoUEhIJqkqqqqqqqqoRqqqqqqqqqooSAgoAGhgaFhIUEhIJEUEREREREREREREREREREYESXDIiChYSFBISCf1IraEapU9YERt4dSaECMKdGggIARABIAAoADo2ChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEgIKABoYGhYSFBISCRFBERERERERERERERERERGBElwyIgoWEhQSEgloTx815MxcyhGHicpgzolqlhoICAEQASAAKAE6NgoWChQSEgmqSqqqqqqqqhGqqqqqqqqqihICCgAaGBoWEhQSEgkRQRERERERERERERERERERgRJcMiIKFhIUEhIJnEEjIPluMWoRNg1WxEKmCrYaCAgBEAEgACgCOjYKFgoUEhIJqkqqqqqqqqoRqqqqqqqqqooSAgoAGhgaFhIUEhIJEUEREREREREREREREREREYESXDIiChYSFBISCZlIYs7tFb6HEa4/Cl1WuGuiGggIARABIAAoAzo2ChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEgIKABoYGhYSFBISCRFBERERERERERERERERERGBMhYSFBISCTZMu/4b2kTVEaVipiuDrFCYOhYKFBISCdJBKixDHtAGEaWF5brPjbSB"
)

# Produced by Matic 1.167.0's own offline Android encoder from synthetic
# identifiers, mission 42, and three synthetic circles. No robot data is
# present. This is the release gate for the verified custom-area wire shape.
OFFICIAL_CUSTOM_VACUUM = b64decode(
    "euYICuMIGuAIEgQSAgoAGgUVKgAAACqgCBKBATIiChYSFBISCd1Oxzk1tK0UEYXsFsjReLyMGggIARAAIAAoADpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCTVGSLFb+nrWEd6scAyWIIunGggIARAAIAAoATpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCQZAPtW9kpVVEXueU1JRS2mFGggIARAAIAAoAjpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCWRIP9EONzD/EQ/5lKQf1jOTGggIARAAIAAoAzpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCXFL+5F1tCqBEdZjRE6sJymaGggIARABIAAoADpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCXFIFnKXyxerEdMmhjyf/KybGggIARABIAAoATpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCX5KFUloV6/fERLWXzJDcAKrGggIARABIAAoAjpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCf9L3S/p7FkwEfJgsD6Lt+6RGggIARABIAAoAzpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISADIWEhQSEgk3Rd79CxMrFhFPEAAeY5kzqjoWChQSEgngQq4yRROC3RG3kczH3BUyiA=="
)

# Produced by Matic 1.167.0's native encoder from the same synthetic custom
# area input as OFFICIAL_CUSTOM_VACUUM, with its DeprecatedDeep setting. The
# current app presents this wire-compatible setting as Heavy Duty.
OFFICIAL_CUSTOM_HEAVY_DUTY_VACUUM = b64decode(
    "euYICuMIGuAIEgQSAgoAGgUVKgAAACqgCBKBATIiChYSFBISCb1EDEaIL1VmETswGOawfOWtGggIABAAIAAoADpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCSxEQjj5VndnEQNW352r2C2JGggIABAAIAAoATpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCWlAJYb/Pv7lEbkD9gpsYeitGggIABAAIAAoAjpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCSpNLh2juupNEaebZMHnwMywGggIABAAIAAoAzpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCb9HsSXRd94IEVp3o/UCGHmuGggIABABIAAoADpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCeZIzRhm0r7hEaPtZE2naCyoGggIABABIAAoATpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCUNPP2k2tFBnEXlYrX7BhGuXGggIABABIAAoAjpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISABKBATIiChYSFBISCSVFiR+E71MlEab1SomDWk6dGggIABABIAAoAzpbChYKFBISCapKqqqqqqqqEaqqqqqqqqqKEj0aOxI5ChEKCg0AAADAFQAAgL8VzczMPgoRCgoNAAAAwBWamZm/Fc3MzD4KEQoKDQAAAMAVMzOzvxXNzMw+GgISADIWEhQSEgnESLEDH+YWTRGkpyQgdxbFmjoWChQSEglqTyOtqc2BrhFmJ12WbM7QgQ=="
)


def _coverage(payload: bytes) -> bytes:
    return first_bytes(first_bytes(first_bytes(payload, 15), 1), 3)


def _official_ids(payload: bytes) -> Iterator[UUID]:
    coverage = _coverage(payload)
    goals = first_bytes(coverage, 5)
    for goal in bytes_fields(goals, 2):
        yield UUID(uuid_string(first_bytes(first_bytes(goal, 6), 1)))
    yield UUID(uuid_string(first_bytes(coverage, 6)))
    yield UUID(uuid_string(first_bytes(coverage, 7)))


def _official_custom_ids(payload: bytes) -> Iterator[UUID]:
    coverage = _coverage(payload)
    goals = bytes_fields(first_bytes(coverage, 5), 2)
    target = first_bytes(goals[0], 7)
    yield UUID(uuid_string(first_bytes(first_bytes(target, 1), 1)))
    for goal in goals:
        yield UUID(uuid_string(first_bytes(first_bytes(goal, 6), 1)))
    for field in (6, 7):
        yield UUID(uuid_string(first_bytes(coverage, field)))


def test_optimal_keeps_the_existing_standard_storage_value() -> None:
    assert CoverageSetting.OPTIMAL.value == "standard"
    assert CoverageSetting.STANDARD is CoverageSetting.OPTIMAL


def test_optimal_vacuum_matches_official_encoder_byte_for_byte() -> None:
    ids = _official_ids(OFFICIAL_STANDARD_VACUUM)

    assert (
        encode_coverage_command(
            mission_id=42,
            partition_id=PARTITION_ID,
            region_ids=[REGION_ID],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.OPTIMAL,
            command_id_factory=lambda: next(ids),
        )
        == OFFICIAL_STANDARD_VACUUM
    )


def test_custom_vacuum_matches_official_encoder_byte_for_byte() -> None:
    ids = _official_custom_ids(OFFICIAL_CUSTOM_VACUUM)

    assert (
        encode_custom_coverage_command(
            mission_id=42,
            circles=((-2.0, -1.0, 0.4), (-2.0, -1.2, 0.4), (-2.0, -1.4, 0.4)),
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.STANDARD,
            command_id_factory=lambda: next(ids),
        )
        == OFFICIAL_CUSTOM_VACUUM
    )


def test_heavy_duty_custom_vacuum_matches_official_encoder_byte_for_byte() -> None:
    ids = _official_custom_ids(OFFICIAL_CUSTOM_HEAVY_DUTY_VACUUM)

    assert (
        encode_custom_coverage_command(
            mission_id=42,
            circles=((-2.0, -1.0, 0.4), (-2.0, -1.2, 0.4), (-2.0, -1.4, 0.4)),
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.HEAVY_DUTY,
            command_id_factory=lambda: next(ids),
        )
        == OFFICIAL_CUSTOM_HEAVY_DUTY_VACUUM
    )


def test_custom_coverage_pins_a_managed_session_in_field_six() -> None:
    """A managed area start carries its own session UUID, nothing else changes."""
    official = list(_official_custom_ids(OFFICIAL_CUSTOM_VACUUM))
    session = official[-2]
    generated = iter([*official[:-2], official[-1]])
    calls = 0

    def factory() -> UUID:
        nonlocal calls
        calls += 1
        return next(generated)

    payload = encode_custom_coverage_command(
        mission_id=42,
        circles=((-2.0, -1.0, 0.4), (-2.0, -1.2, 0.4), (-2.0, -1.4, 0.4)),
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.STANDARD,
        command_id_factory=factory,
        session_id=session,
    )

    assert payload == OFFICIAL_CUSTOM_VACUUM
    assert UUID(uuid_string(first_bytes(_coverage(payload), 6))) == session
    # Every identifier but the pinned session still comes from the factory.
    assert calls == len(official) - 1


@pytest.mark.parametrize("kind", ("rooms", "custom"))
@pytest.mark.parametrize("mode", CleaningMode)
@pytest.mark.parametrize(
    "setting,value",
    (
        (CoverageSetting.QUICK, 2),
        (CoverageSetting.STANDARD, 1),
        (CoverageSetting.HEAVY_DUTY, 0),
    ),
)
def test_vacuum_strength_never_changes_native_standard_mop_specs(
    kind, mode, setting, value
):
    """Independent spec-byte contract from the native app serializer trace.

    These are synthetic expected bytes, not new native-generated fixtures.
    Existing official fixtures separately bind the surrounding wire shape.
    """
    if kind == "rooms":
        payload = encode_coverage_command(
            mission_id=42,
            partition_id=PARTITION_ID,
            region_ids=[REGION_ID],
            cleaning_mode=mode,
            coverage_setting=setting,
        )
    else:
        payload = encode_custom_coverage_command(
            mission_id=42,
            circles=((0.0, 0.0, 0.4),),
            cleaning_mode=mode,
            coverage_setting=setting,
        )
    goals = bytes_fields(first_bytes(_coverage(payload), 5), 2)
    specs = [first_bytes(first_bytes(goal, 6), 3) for goal in goals]
    vacuum = [
        bytes((8, value, 16, floor, 32, 0, 40, behavior))
        for floor in (0, 1)
        for behavior in range(4)
    ]
    mop = [bytes.fromhex(f"08011000200128{behavior:02x}") for behavior in range(4)]
    assert specs == (vacuum if mode != CleaningMode.MOP else []) + (
        mop if mode != CleaningMode.VACUUM else []
    )


@pytest.mark.parametrize(
    ("mode", "expected_goals"),
    [
        (CleaningMode.VACUUM, 8),
        (CleaningMode.MOP, 4),
        (CleaningMode.BOTH, 12),
    ],
)
def test_coverage_modes_have_official_goal_counts(
    mode: CleaningMode, expected_goals: int
) -> None:
    payload = encode_coverage_command(
        mission_id=42,
        partition_id=PARTITION_ID,
        region_ids=[REGION_ID],
        cleaning_mode=mode,
    )
    assert len(bytes_fields(first_bytes(_coverage(payload), 5), 2)) == expected_goals


def test_ordered_coverage_uses_ordered_goal_field() -> None:
    payload = encode_coverage_command(
        mission_id=42,
        partition_id=PARTITION_ID,
        region_ids=[REGION_ID],
        ordered=True,
    )
    goals = first_bytes(_coverage(payload), 5)
    assert len(bytes_fields(goals, 1)) == 12
    assert not bytes_fields(goals, 2)


def test_coverage_rejects_empty_room_selection() -> None:
    with pytest.raises(ValueError, match="at least one region"):
        encode_coverage_command(
            mission_id=42,
            partition_id=PARTITION_ID,
            region_ids=[],
        )


@pytest.mark.parametrize(
    ("circles", "message"),
    [
        ((), "at least one circle"),
        (((0.0, 0.0, 0.01),), "radius"),
        (((float("nan"), 0.0, 0.4),), "finite"),
        (((0.0, 0.0),), "x, y, and radius"),
    ],
)
def test_custom_coverage_rejects_invalid_geometry(circles, message) -> None:
    with pytest.raises(ValueError, match=message):
        encode_custom_coverage_command(mission_id=42, circles=circles)


def test_custom_coverage_bounds_mission_and_geometry_count() -> None:
    with pytest.raises(ValueError, match="mission_id"):
        encode_custom_coverage_command(mission_id=-1, circles=((0.0, 0.0, 0.4),))
    with pytest.raises(ValueError, match="at most 512"):
        encode_custom_coverage_command(mission_id=42, circles=((0.0, 0.0, 0.4),) * 513)


@pytest.mark.parametrize(
    ("kind", "goals", "size", "digest"),
    [
        (
            StainKind.DRY,
            20,
            1933,
            "342caf2e07d6ef60a2ca474f7b351936e9112e59da24a349d084b7230728d1df",
        ),
        (
            StainKind.WET,
            12,
            1189,
            "4cdf103e7bcb0f6b49a1366b8f758bc6eb682e2ce83bc258f923a22c182138a4",
        ),
    ],
)
def test_a_stain_clean_matches_the_app_encoder(
    kind: StainKind, goals: int, size: int, digest: str
) -> None:
    """Size and digest of the app encoder's bytes for these made-up inputs."""

    def made_up(number: int) -> UUID:
        return UUID(int=0x4000 << 64 | 0x8000 << 48 | number)

    ids = map(made_up, (2, *range(3, 3 + goals), 3 + goals))
    payload = encode_stain_command(
        mission_id=42,
        circle=(-2.0, -1.0, 0.5),
        kind=kind,
        session_id=made_up(1),
        command_id_factory=lambda: next(ids),
    )
    assert len(payload) == size
    assert hashlib.sha256(payload).hexdigest() == digest
    assert next(ids, None) is None


def test_every_stain_clean_has_its_own_identifiers() -> None:
    session = UUID(PARTITION_ID)
    seen = [
        set(
            _official_custom_ids(
                encode_stain_command(
                    mission_id=42,
                    circle=(0.0, 0.0, 0.3),
                    kind=StainKind.WET,
                    session_id=session,
                )
            )
        )
        for _ in range(2)
    ]
    assert [len(ids) for ids in seen] == [15, 15]
    assert seen[0] & seen[1] == {session}
