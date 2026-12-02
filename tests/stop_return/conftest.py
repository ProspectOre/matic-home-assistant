"""Shorten the poll intervals for the stop and dock tests."""

import pytest

from custom_components.matic_robot import stop_return


@pytest.fixture(autouse=True)
def _fast_poll(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep the watcher's real control flow but drop its wait between polls."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 0)
