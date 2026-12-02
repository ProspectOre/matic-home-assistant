"""Use short recovery intervals in the session ownership tests."""

import pytest


@pytest.fixture(autouse=True)
def fast_identity_polls(monkeypatch):
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS",
        0.001,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_dispatch.DISPATCH_IDENTITY_RECOVERY_TIMEOUT_SECONDS",
        0.02,
    )
    # Give up on a robot that stops answering after 50 ms, not two minutes.
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_run.RECONNECT_SECONDS", 0.05
    )
