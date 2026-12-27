"""Tests for the Matic integration."""

from __future__ import annotations

import sys
from importlib import import_module
from importlib.abc import Loader, MetaPathFinder
from importlib.machinery import ModuleSpec
from types import ModuleType

_HELPER = "pytest_homeassistant"
_OLD_HELPER = "pytest_homeassistant_custom_component"


class _OldHelper(MetaPathFinder, Loader):
    """Import Home Assistant's test helpers from their older package.

    Home Assistant publishes ``pytest-homeassistant`` from 2026.11 on. The
    nightly run on an earlier version installs the package it replaced, which
    has the same modules.
    """

    def find_spec(self, name: str, *_args: object) -> ModuleSpec | None:
        if name.partition(".")[0] != _HELPER:
            return None
        return ModuleSpec(name, self, is_package=True)

    def create_module(self, spec: ModuleSpec) -> ModuleType:
        return import_module(_OLD_HELPER + spec.name.removeprefix(_HELPER))

    def exec_module(self, module: ModuleType) -> None:
        """The older module has already run."""


# Last, so an installed pytest-homeassistant always wins.
sys.meta_path.append(_OldHelper())
