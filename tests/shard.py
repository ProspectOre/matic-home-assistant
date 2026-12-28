"""Pytest plugin that runs one part of the suite: `-p tests.shard --shard 2/3`.

CI runs the parts on separate machines. A test's ID alone decides its part, so
the machines agree without comparing notes and no test is left out or run twice.
"""

from __future__ import annotations

import re
from zlib import crc32

import pytest

_PART = re.compile(r"([1-9]\d*)/([1-9]\d*)")


def pytest_addoption(parser: pytest.Parser) -> None:
    """Add the option that names the part."""
    parser.addoption("--shard", metavar="PART/PARTS", required=True)


def pytest_collection_modifyitems(
    config: pytest.Config, items: list[pytest.Item]
) -> None:
    """Keep only this part's tests."""
    shard = config.getoption("--shard")
    match = _PART.fullmatch(shard)
    if match is None or int(match[1]) > int(match[2]):
        raise pytest.UsageError(f"--shard {shard} is not a part such as 2/3")
    part, parts = int(match[1]) - 1, int(match[2])
    kept, left = [], []
    for item in items:
        (kept if crc32(item.nodeid.encode()) % parts == part else left).append(item)
    config.hook.pytest_deselected(items=left)
    items[:] = kept
