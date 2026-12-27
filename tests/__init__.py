"""Tests for the Matic integration."""

from __future__ import annotations

import sys
from importlib import import_module
from importlib.abc import Loader, MetaPathFinder
from importlib.machinery import ModuleSpec
from importlib.util import find_spec
from types import ModuleType

_HELPER = "pytest_homeassistant"
_OLD_HELPER = "pytest_homeassistant_custom_component"


class _OtherHelper(MetaPathFinder, Loader):
    """Import Home Assistant's test helpers by either of their package names.

    Home Assistant publishes ``pytest-homeassistant`` from 2026.11 on. The
    nightly run on an earlier version installs the package it replaced, and the
    upgrade drill runs an older release's tests, which import that package by
    name. Both have the same modules.
    """

    def __init__(self, missing: str, installed: str) -> None:
        self._missing = missing
        self._installed = installed

    def find_spec(self, name: str, *_args: object) -> ModuleSpec | None:
        if name.partition(".")[0] != self._missing:
            return None
        return ModuleSpec(name, self, is_package=True)

    def create_module(self, spec: ModuleSpec) -> ModuleType:
        return import_module(self._installed + spec.name.removeprefix(self._missing))

    def exec_module(self, module: ModuleType) -> None:
        """The installed module has already run."""


# First, so a submodule also comes from the installed package. Python would
# otherwise find its file through the package's path and load a second copy.
if find_spec(_HELPER) is None:
    sys.meta_path.insert(0, _OtherHelper(_HELPER, _OLD_HELPER))
elif find_spec(_OLD_HELPER) is None:
    sys.meta_path.insert(0, _OtherHelper(_OLD_HELPER, _HELPER))
