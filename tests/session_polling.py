"""Polling budgets for simulated session ownership checks."""

import pytest

import custom_components.matic_robot.managed_observation as observation


@pytest.fixture(autouse=True)
def fast_identity_polls(monkeypatch):
    integration = "custom_components.matic_robot"
    for name, seconds in (
        ("managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS", 0.001),
        ("managed_observation.SESSION_HISTORY_RETRY_SECONDS", 0),
        ("managed_dispatch.DISPATCH_IDENTITY_RECOVERY_TIMEOUT_SECONDS", 0.02),
        # Give up on a robot that stops answering after 50 ms, not two minutes.
        ("managed_run.RECONNECT_SECONDS", 0.05),
    ):
        monkeypatch.setattr(f"{integration}.{name}", seconds)


@pytest.fixture
def empty_history_reads(monkeypatch: pytest.MonkeyPatch) -> int:
    """Exercise the first read and both retries within the one-second deadline."""
    monkeypatch.setattr(observation, "SESSION_HISTORY_ATTEMPTS", 3)
    return observation.SESSION_HISTORY_ATTEMPTS
