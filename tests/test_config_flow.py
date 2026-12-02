from __future__ import annotations

import asyncio
import socket
from base64 import b64encode
from ipaddress import ip_address
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
from pytest_homeassistant_custom_component.common import MockConfigEntry
from zeroconf import ServiceStateChange

from custom_components.matic_robot import config_flow as flow_module
from custom_components.matic_robot import config_flow_discovery as discovery_module
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)
from custom_components.matic_robot.config_flow import (
    MaticRobotConfigFlow,
)
from custom_components.matic_robot.config_flow_discovery import (
    _preferred_discovery_host,
    async_discover_robots,
    async_select_discovery_host,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from tests.config_flow_support import _discovery_info

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


async def _discover(hass, monkeypatch, discoveries):
    """Run the user step's discovery progress and return the next dialog."""
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.async_discover_robots",
        AsyncMock(return_value=discoveries),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.async_select_discovery_host",
        AsyncMock(return_value="192.0.2.1"),
    )
    progress = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_USER},
    )
    assert progress["type"] is FlowResultType.SHOW_PROGRESS
    assert progress["progress_action"] == "discovering"
    await hass.async_block_till_done()
    return await hass.config_entries.flow.async_configure(progress["flow_id"])


def _advertised(info: ZeroconfServiceInfo, serial: str, name: str = ""):
    record = BotInformation(
        serial_number=serial,
        name=name,
        hostname=info.hostname.rstrip("."),
        port=16320,
    )
    info.properties["bot_information"] = b64encode(record.SerializeToString()).decode()
    return info


async def test_user_step_discovers_robot_and_opens_pairing(hass, monkeypatch) -> None:
    result = await _discover(
        hass, monkeypatch, [_advertised(_discovery_info(), "serial-1", "Kitchen")]
    )

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "pair"
    flow = hass.config_entries.flow.async_get(result["flow_id"])
    assert flow["context"]["title_placeholders"] == {"name": "Kitchen"}


async def test_unnamed_robot_title_uses_the_hostname_suffix(hass, monkeypatch) -> None:
    result = await _discover(
        hass, monkeypatch, [_discovery_info(hostname="matic-c0ffee.local.")]
    )

    flow = hass.config_entries.flow.async_get(result["flow_id"])
    assert flow["context"]["title_placeholders"] == {"name": "Matic (Unofficial) ffee"}


async def test_user_step_hides_recovery_until_discovery_fails(
    hass, monkeypatch
) -> None:
    result = await _discover(hass, monkeypatch, [])

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "discovery_failed"
    assert result["menu_options"] == ["retry", "manual"]


async def test_configured_robots_are_omitted_from_discovery(hass, monkeypatch) -> None:
    MockConfigEntry(domain=DOMAIN, unique_id="serial-1").add_to_hass(hass)
    first = _advertised(_discovery_info(hostname="first.local."), "serial-1")
    second = _advertised(
        _discovery_info(address="192.0.2.2", hostname="second.local."), "serial-2"
    )

    result = await _discover(hass, monkeypatch, [first, second])

    # The one robot left goes straight to pairing.
    assert result["step_id"] == "pair"
    flow = hass.config_entries.flow.async_get(result["flow_id"])
    assert flow["context"]["unique_id"] == "serial-2"


async def test_discovery_of_only_configured_robots_aborts(hass, monkeypatch) -> None:
    MockConfigEntry(domain=DOMAIN, unique_id="serial-1").add_to_hass(hass)

    result = await _discover(
        hass, monkeypatch, [_advertised(_discovery_info(), "serial-1")]
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"


async def test_user_step_allows_selection_when_multiple_robots_are_found(
    hass, monkeypatch
) -> None:
    first = _advertised(_discovery_info(hostname="first.local."), "serial-1", "Den")
    second = _discovery_info(address="192.0.2.2", hostname="matic-beef.local.")

    choose = await _discover(hass, monkeypatch, [first, second])

    assert choose["step_id"] == "select_robot"
    options = choose["data_schema"].schema["robot"].config["options"]
    assert [option["label"] for option in options] == [
        "Den (first.local)",
        "Matic (Unofficial) beef (matic-beef.local)",
    ]
    result = await hass.config_entries.flow.async_configure(
        choose["flow_id"], {"robot": second.name}
    )
    assert result["step_id"] == "pair"


async def test_discovery_recovery_navigation_is_failure_safe(hass, monkeypatch) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.async_discover_robots",
        AsyncMock(return_value=[]),
    )
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}

    retry = await flow.async_step_retry()
    flow._manual_discoveries = {"robot": _discovery_info()}
    invalid_selection = await flow.async_step_select_robot({"robot": "missing"})

    assert retry["type"] is FlowResultType.SHOW_PROGRESS
    assert retry["step_id"] == "user"
    assert invalid_selection["reason"] == "pairing_session_expired"


async def test_manual_setup_uses_home_assistant_shared_zeroconf(
    hass, monkeypatch
) -> None:
    handler = None

    class FakeBrowser:
        def __init__(self, _zeroconf, _service_type, handlers):
            nonlocal handler
            handler = handlers[0]
            handler(
                zeroconf=None,
                service_type="service",
                name="robot.service",
                state_change=ServiceStateChange.Added,
            )

        async def async_cancel(self):
            return None

    class FakeServiceInfo:
        def __init__(self, service_type, name):
            self.type = service_type
            self.name = name
            self.port = 16320
            self.server = "robot.local."
            self.decoded_properties = {"model": "Matic"}

        async def async_request(self, _zeroconf, _timeout):
            return True

        def parsed_scoped_addresses(self, _ip_version):
            return ["192.0.2.1"]

    monkeypatch.setattr(
        discovery_module,
        "async_get_async_instance",
        AsyncMock(return_value=SimpleNamespace(zeroconf=object())),
    )
    monkeypatch.setattr(discovery_module, "AsyncServiceBrowser", FakeBrowser)
    monkeypatch.setattr(discovery_module, "AsyncServiceInfo", FakeServiceInfo)
    monkeypatch.setattr(discovery_module.asyncio, "sleep", AsyncMock())

    discoveries = await async_discover_robots(hass)

    assert handler is not None
    assert discoveries[0].hostname == "robot.local."
    assert str(discoveries[0].ip_address) == "192.0.2.1"


@pytest.mark.parametrize(
    ("resolved", "addresses"),
    [(False, ["192.0.2.1"]), (True, [])],
)
async def test_manual_discovery_discards_incomplete_records(
    hass, monkeypatch, resolved, addresses
) -> None:
    class FakeBrowser:
        def __init__(self, _zeroconf, _service_type, handlers):
            handlers[0](
                zeroconf=None,
                service_type="service",
                name="robot.service",
                state_change=ServiceStateChange.Added,
            )

        async def async_cancel(self):
            return None

    class FakeServiceInfo:
        port = 16320
        server = "robot.local."
        type = "_matic_hermes._tcp.local."
        name = "robot.service"

        def __init__(self, _service_type, _name):
            self.decoded_properties = {}

        async def async_request(self, _zeroconf, _timeout):
            return resolved

        def parsed_scoped_addresses(self, _ip_version):
            return addresses

    monkeypatch.setattr(
        discovery_module,
        "async_get_async_instance",
        AsyncMock(return_value=SimpleNamespace(zeroconf=object())),
    )
    monkeypatch.setattr(discovery_module, "AsyncServiceBrowser", FakeBrowser)
    monkeypatch.setattr(discovery_module, "AsyncServiceInfo", FakeServiceInfo)
    monkeypatch.setattr(discovery_module.asyncio, "sleep", AsyncMock())

    assert await async_discover_robots(hass) == []


async def test_manual_discovery_returns_empty_when_no_services_are_seen(
    hass, monkeypatch
) -> None:
    class FakeBrowser:
        def __init__(self, _zeroconf, _service_type, handlers):
            assert handlers

        async def async_cancel(self):
            return None

    monkeypatch.setattr(
        discovery_module,
        "async_get_async_instance",
        AsyncMock(return_value=SimpleNamespace(zeroconf=object())),
    )
    monkeypatch.setattr(discovery_module, "AsyncServiceBrowser", FakeBrowser)

    assert await async_discover_robots(hass, discovery_seconds=0) == []


async def test_manual_discovery_caps_names_addresses_and_resolution_concurrency(
    hass, monkeypatch
) -> None:
    active = 0
    max_active = 0
    created_names: list[str] = []

    class FakeBrowser:
        def __init__(self, _zeroconf, _service_type, handlers):
            for state in (ServiceStateChange.Added, ServiceStateChange.Removed):
                handlers[0](None, "service", "departed.service", state)
            for index in range(10):
                handlers[0](
                    zeroconf=None,
                    service_type="service",
                    name=f"robot-{index}.service",
                    state_change=ServiceStateChange.Added,
                )

        async def async_cancel(self):
            return None

    class FakeServiceInfo:
        def __init__(self, service_type, name):
            self.type = service_type
            self.name = name
            self.port = 16320
            self.server = "robot.local."
            self.decoded_properties = {}
            created_names.append(name)

        async def async_request(self, _zeroconf, _timeout):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            await asyncio.sleep(0)
            active -= 1
            return True

        def parsed_scoped_addresses(self, _ip_version):
            return [f"192.0.2.{index}" for index in range(1, 10)]

    monkeypatch.setattr(discovery_module, "MAX_DISCOVERY_SERVICES", 3)
    monkeypatch.setattr(discovery_module, "MAX_DISCOVERY_ADDRESSES", 2)
    monkeypatch.setattr(discovery_module, "DISCOVERY_RESOLVE_CONCURRENCY", 2)
    monkeypatch.setattr(
        discovery_module,
        "async_get_async_instance",
        AsyncMock(return_value=SimpleNamespace(zeroconf=object())),
    )
    monkeypatch.setattr(discovery_module, "AsyncServiceBrowser", FakeBrowser)
    monkeypatch.setattr(discovery_module, "AsyncServiceInfo", FakeServiceInfo)

    discoveries = await async_discover_robots(hass, discovery_seconds=0)

    assert set(created_names) == {
        "robot-0.service",
        "robot-1.service",
        "robot-2.service",
    }
    assert len(discoveries) == 3
    assert all(len(info.ip_addresses) == 2 for info in discoveries)
    assert max_active == 2


async def test_manual_discovery_has_one_global_resolution_deadline(
    hass, monkeypatch
) -> None:
    started_names: list[str] = []
    cancelled_names: list[str] = []
    never = asyncio.Event()

    class FakeBrowser:
        def __init__(self, _zeroconf, _service_type, handlers):
            for index in range(3):
                handlers[0](
                    zeroconf=None,
                    service_type="service",
                    name=f"stale-{index}.service",
                    state_change=ServiceStateChange.Added,
                )

        async def async_cancel(self):
            return None

    class FakeServiceInfo:
        def __init__(self, _service_type, name):
            self.name = name

        async def async_request(self, _zeroconf, _timeout):
            started_names.append(self.name)
            try:
                await never.wait()
            finally:
                cancelled_names.append(self.name)

    monkeypatch.setattr(discovery_module, "DISCOVERY_RESOLVE_CONCURRENCY", 1)
    monkeypatch.setattr(discovery_module, "DISCOVERY_RESOLVE_TIMEOUT_SECONDS", 0.01)
    monkeypatch.setattr(
        discovery_module,
        "async_get_async_instance",
        AsyncMock(return_value=SimpleNamespace(zeroconf=object())),
    )
    monkeypatch.setattr(discovery_module, "AsyncServiceBrowser", FakeBrowser)
    monkeypatch.setattr(discovery_module, "AsyncServiceInfo", FakeServiceInfo)

    assert await async_discover_robots(hass, discovery_seconds=0) == []
    assert started_names == ["stale-0.service"]
    assert cancelled_names == started_names


async def test_discovery_opens_single_action_pairing_form(hass, monkeypatch) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.async_select_discovery_host",
        AsyncMock(return_value="192.0.2.1"),
    )
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_ZEROCONF},
        data=_discovery_info(),
    )

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "pair"


async def test_manual_connection_never_accepts_credentials(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    result = await flow.async_step_manual()
    assert set(result["data_schema"].schema) == {"host", "port"}


def test_discovery_prefers_ipv4_when_ipv6_was_updated_last() -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("2001:db8::1"),
        ip_addresses=[ip_address("2001:db8::1"), ip_address("192.0.2.1")],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )

    assert _preferred_discovery_host(info) == "192.0.2.1"


def test_discovery_prefers_current_ipv4_over_stale_advertisement() -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("192.0.2.2"),
        ip_addresses=[ip_address("192.0.2.1"), ip_address("192.0.2.2")],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )

    assert _preferred_discovery_host(info) == "192.0.2.2"


def test_discovery_prefers_newest_ipv4_when_current_address_is_ipv6() -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("2001:db8::1"),
        ip_addresses=[
            ip_address("192.0.2.1"),
            ip_address("192.0.2.2"),
            ip_address("2001:db8::1"),
        ],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )

    assert _preferred_discovery_host(info) == "192.0.2.2"


async def test_discovery_probes_advertised_addresses_for_live_robot(
    monkeypatch,
) -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("2001:db8::1"),
        ip_addresses=[
            ip_address("192.0.2.1"),
            ip_address("192.0.2.2"),
            ip_address("2001:db8::1"),
        ],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )

    async def fetch_certificate(host: str, _port: int) -> bytes:
        if host != "192.0.2.1":
            raise CannotConnectError("stale address")
        return b"certificate"

    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_discovery.validate_certificate",
        lambda _certificate, **_kwargs: None,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_discovery.async_fetch_peer_certificate",
        fetch_certificate,
    )
    monkeypatch.setattr(
        asyncio.get_running_loop(), "getaddrinfo", AsyncMock(return_value=[])
    )

    assert await async_select_discovery_host(info) == "192.0.2.1"


async def test_discovery_probes_fresh_hostname_resolution(monkeypatch) -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("192.0.2.1"),
        ip_addresses=[ip_address("192.0.2.1")],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )

    async def fetch_certificate(host: str, _port: int) -> bytes:
        if host != "192.0.2.3":
            raise CannotConnectError("stale address")
        return b"certificate"

    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_discovery.validate_certificate",
        lambda _certificate, **_kwargs: None,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_discovery.async_fetch_peer_certificate",
        fetch_certificate,
    )
    monkeypatch.setattr(
        asyncio.get_running_loop(),
        "getaddrinfo",
        AsyncMock(
            return_value=[
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    ("192.0.2.3", 16320),
                )
            ]
        ),
    )

    assert await async_select_discovery_host(info) == "192.0.2.3"


async def test_discovery_falls_back_when_resolution_and_probes_fail(
    monkeypatch,
) -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("192.0.2.2"),
        ip_addresses=[ip_address("192.0.2.1"), ip_address("192.0.2.2")],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )
    monkeypatch.setattr(
        asyncio.get_running_loop(),
        "getaddrinfo",
        AsyncMock(side_effect=OSError("resolution failed")),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_discovery.async_fetch_peer_certificate",
        AsyncMock(side_effect=CannotConnectError("offline")),
    )

    assert await async_select_discovery_host(info) == "192.0.2.2"


async def test_discovery_probe_timeout_falls_back_to_advertised_address(
    monkeypatch,
) -> None:
    info = _discovery_info(address="192.0.2.2")
    never = asyncio.Event()

    async def fetch_certificate(_host: str, _port: int) -> bytes:
        await never.wait()
        return b"certificate"

    monkeypatch.setattr(discovery_module, "DISCOVERY_PROBE_TIMEOUT_SECONDS", 0)
    monkeypatch.setattr(
        discovery_module, "async_fetch_peer_certificate", fetch_certificate
    )
    monkeypatch.setattr(
        asyncio.get_running_loop(), "getaddrinfo", AsyncMock(return_value=[])
    )

    assert await async_select_discovery_host(info) == "192.0.2.2"


async def test_discovery_caps_candidate_address_probe_fanout(monkeypatch) -> None:
    info = ZeroconfServiceInfo(
        ip_address=ip_address("192.0.2.1"),
        ip_addresses=[ip_address(f"192.0.2.{index}") for index in range(1, 10)],
        port=16320,
        hostname="robot.local.",
        type="_grpc._tcp.local.",
        name="robot._grpc._tcp.local.",
        properties={},
    )
    probed: list[str] = []

    async def fetch_certificate(host: str, _port: int) -> bytes:
        probed.append(host)
        raise CannotConnectError("offline")

    monkeypatch.setattr(discovery_module, "MAX_DISCOVERY_ADDRESSES", 3)
    monkeypatch.setattr(
        discovery_module, "async_fetch_peer_certificate", fetch_certificate
    )
    monkeypatch.setattr(
        asyncio.get_running_loop(),
        "getaddrinfo",
        AsyncMock(
            return_value=[
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    (f"198.51.100.{index}", 16320),
                )
                for index in range(1, 10)
            ]
        ),
    )

    assert await async_select_discovery_host(info) == "192.0.2.1"
    assert len(probed) == 3


async def test_zeroconf_uses_advertised_serial_for_duplicate_protection(
    hass, monkeypatch
) -> None:
    encoded = b64encode(
        BotInformation(
            serial_number="synthetic-serial",
            name="Matic",
            hostname="robot.local",
            port=16320,
        ).SerializeToString()
    ).decode()
    info = _discovery_info()
    info = ZeroconfServiceInfo(
        ip_address=info.ip_address,
        ip_addresses=info.ip_addresses,
        port=info.port,
        hostname=info.hostname,
        type=info.type,
        name=info.name,
        properties={"bot_information": encoded},
    )
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow.async_set_unique_id = AsyncMock()
    flow._abort_if_unique_id_configured = MagicMock()
    monkeypatch.setattr(
        flow_module, "async_select_discovery_host", AsyncMock(return_value="192.0.2.1")
    )

    result = await flow.async_step_zeroconf(info)

    assert result["step_id"] == "pair"
    flow.async_set_unique_id.assert_awaited_once_with("synthetic-serial")
    flow._abort_if_unique_id_configured.assert_called_once()
