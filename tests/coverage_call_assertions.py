"""Assertions for managed coverage dispatch options."""

import asyncio


def assert_current_coverage_call(call, expected_kwargs: dict[str, object]) -> None:
    expected_kwargs = {
        **expected_kwargs,
        "confirmation_cancel": call.kwargs["confirmation_cancel"],
        "on_transmitted": None,
        "on_attempted": None,
    }
    assert isinstance(call.kwargs["confirmation_cancel"], asyncio.Event)
    assert set(call.kwargs) == {*expected_kwargs, "require_current", "session_id"}
    assert call.kwargs["session_id"] is not None
    assert {
        name: value
        for name, value in call.kwargs.items()
        if name != "require_current"
        and (name != "session_id" or name in expected_kwargs)
    } == expected_kwargs
    require_current = call.kwargs["require_current"]
    assert callable(require_current)
    require_current()
