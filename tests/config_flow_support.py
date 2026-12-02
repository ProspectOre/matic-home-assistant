"""Synthetic address helpers shared by config-flow test modules."""

from ipaddress import ip_address

from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo


def _discovery_info(
    address: str = "192.0.2.1", hostname: str = "robot.local."
) -> ZeroconfServiceInfo:
    return ZeroconfServiceInfo(
        ip_address=ip_address(address),
        ip_addresses=[ip_address(address)],
        port=16320,
        hostname=hostname,
        type="_matic_hermes._tcp.local.",
        name=f"{hostname}_matic_hermes._tcp.local.",
        properties={},
    )


def set_local_adapter(monkeypatch, present: bool) -> None:
    """Patch every config-flow layer that checks host Bluetooth access."""
    from custom_components.matic_robot import (
        config_flow_pairing,
        config_flow_pairing_import,
        config_flow_recovery,
    )

    for module in (
        config_flow_pairing,
        config_flow_recovery,
        config_flow_pairing_import,
    ):
        monkeypatch.setattr(
            module, "async_has_local_bluetooth_adapter", lambda _hass: present
        )
