"""Reach the parts of Home Assistant that moved between supported versions.

2026.12 moved the Store's file writer into a file object the store holds, made
device infos dataclasses, gave repairs a data class of its own and moved event
entities out of the event component's main module. 2027.1 leaves the Repair values
an integration names out of its diagnostics download. These helpers work on every
supported version.
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from homeassistant.components.diagnostics import DiagnosticsProtocol
from homeassistant.components.event import EventEntity
from homeassistant.components.repairs import RepairsFlowManager
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

type Write = Callable[[str, str | bytes], None]
type WriteHook = Callable[[str, str, str | bytes, Write], None]

REDACTS_REPAIRS = "ISSUE_KEYS_TO_REDACT" in DiagnosticsProtocol.__annotations__

_OLD_WRITER = "_write_prepared_data"


def writes_atomically(store: Store[Any]) -> bool:
    """Whether the store replaces its file in one step."""
    return bool(getattr(store, "_io", store)._atomic_writes)


def redirect_store(store: Store[Any], path: Path | str) -> None:
    """Point the store's file somewhere else."""
    getattr(store, "_io", store).path = str(path)


def replace_writer(
    monkeypatch: pytest.MonkeyPatch, store: Store[Any], write: Write
) -> None:
    """Send one store's prepared file contents to ``write``."""
    if hasattr(Store, _OLD_WRITER):
        monkeypatch.setattr(store, _OLD_WRITER, write)
    else:
        monkeypatch.setattr(store._io, "_write", write)


def hook_every_writer(monkeypatch: pytest.MonkeyPatch, hook: WriteHook) -> None:
    """Call ``hook`` with the store's key, the file mode and contents, and the writer.

    The hook runs in the executor in place of the write and decides whether to
    call the writer.
    """
    if hasattr(Store, _OLD_WRITER):
        owner, name, key = Store, _OLD_WRITER, "key"
    else:
        from homeassistant.helpers.storage import _FileStoreIO

        owner, name, key = _FileStoreIO, "_write", "_key"
    original = getattr(owner, name)

    def write(self: Any, mode: str, payload: str | bytes) -> None:
        hook(
            getattr(self, key),
            mode,
            payload,
            lambda mode, payload: original(self, mode, payload),
        )

    monkeypatch.setattr(owner, name, write)


def device_field(info: Any, name: str) -> Any:
    """One field of an entity's device info, or None when it is not set."""
    if isinstance(info, dict):
        return info.get(name)
    from homeassistant.helpers.typing import Undefined

    value = getattr(info, name)
    return None if value is Undefined else value


def repairs_flows(hass: HomeAssistant) -> RepairsFlowManager:
    """The manager that runs the flow behind a repair."""
    data: Any = hass.data["repairs"]
    return data["flow_manager"] if isinstance(data, dict) else data.flow_manager


def event_entity_module() -> ModuleType:
    """The module that reads the clock when an event entity is triggered."""
    return sys.modules[EventEntity.__module__]
