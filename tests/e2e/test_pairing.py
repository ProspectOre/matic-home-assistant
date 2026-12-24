"""Pairing a robot through Home Assistant's setup and Reconfigure dialogs.

The real config flow pins the simulator's certificate and checks each
credential over Hermes; ``sim_pairing`` stands in for the Bluetooth bond.
"""

from __future__ import annotations

import asyncio
from base64 import b64encode
from ipaddress import ip_address
from typing import Any
from uuid import uuid4

import pytest
from homeassistant.config_entries import (
    SOURCE_REAUTH,
    SOURCE_RECONFIGURE,
    SOURCE_ZEROCONF,
    ConfigEntryState,
)
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import (
    EVENT_DATA_ENTRY_FLOW_PROGRESSED,
    FlowResultType,
)
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
)

from custom_components.matic_robot import config_flow
from custom_components.matic_robot.client import HermesCredential
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)
from custom_components.matic_robot.const import (
    CONF_BLUETOOTH_ADDRESS,
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_PAIRING_METHOD,
    CONF_SERIAL_NUMBER,
    DOMAIN,
)

from .hermes_sim import RunningSimulator, SimulatedRobot
from .sim_pairing import ADDRESS, PairingWindow, issue_token, user_data_app_ids

# A paired entry loads at once; its empty reads do not wait out the timeout.
pytestmark = pytest.mark.usefixtures("fast_empty_reads")

CODE = "042137"


@pytest.fixture
def window(robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch) -> PairingWindow:
    """Matic in Pairing mode, showing CODE, beside a local adapter."""
    window = PairingWindow(robot, CODE)
    monkeypatch.setattr(
        config_flow, "async_request_bluetooth_credential", window.request_credential
    )
    monkeypatch.setattr(
        config_flow, "async_has_local_bluetooth_adapter", lambda _: True
    )
    # A failed attempt that ends the flow never waits out the retry pause.
    monkeypatch.setattr(config_flow, "PAIRING_RETRY_SECONDS", 0)
    return window


async def _discover(hass: HomeAssistant, simulator: RunningSimulator) -> dict[str, Any]:
    """Hand Home Assistant the robot's mDNS record and return its first step."""
    robot = simulator.robot
    advertised = BotInformation(
        serial_number=robot.serial_number,
        name=robot.name,
        hostname=robot.hostname,
        port=simulator.port,
    )
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": SOURCE_ZEROCONF},
        data=ZeroconfServiceInfo(
            ip_address=ip_address(simulator.host),
            ip_addresses=[ip_address(simulator.host)],
            port=simulator.port,
            hostname=f"{robot.hostname}.",
            type="_matic_hermes._tcp.local.",
            name=f"{robot.hostname}._matic_hermes._tcp.local.",
            properties={
                "bot_information": b64encode(advertised.SerializeToString()).decode()
            },
        ),
    )
    assert (result["type"], result["step_id"]) in (
        (FlowResultType.FORM, "pair"),
        (FlowResultType.MENU, "no_adapter"),
    )
    return result


async def _answer(
    hass: HomeAssistant, flow_id: str, data: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Submit a step and follow its progress to the next dialog, as the UI does."""
    flows = hass.config_entries.flow
    result = await flows.async_configure(flow_id, data)
    while result["type"] in (
        FlowResultType.SHOW_PROGRESS,
        FlowResultType.SHOW_PROGRESS_DONE,
    ):
        if result["type"] is FlowResultType.SHOW_PROGRESS:
            # The dialog moves on when the flow's progress task ends.
            task = flows._progress[flow_id].async_get_progress_task()
            assert task is not None
            async with asyncio.timeout(10):
                await asyncio.wait({task})
        result = await flows.async_configure(flow_id)
    return result


async def _code_form(
    hass: HomeAssistant, simulator: RunningSimulator, window: PairingWindow
) -> str:
    """Confirm Pairing mode and wait for the robot to ask for its code."""
    first = await _discover(hass, simulator)
    assert first["type"] is FlowResultType.FORM
    flow_id = first["flow_id"]
    form = await _answer(hass, flow_id, {})
    assert (form["type"], form["step_id"]) == (FlowResultType.FORM, "pairing_code")
    assert window.asked
    return flow_id


async def _unload(hass: HomeAssistant) -> None:
    for entry in hass.config_entries.async_entries(DOMAIN):
        assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_the_code_shown_pairs_the_robot(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
) -> None:
    flow_id = await _code_form(hass, simulator, window)

    # A code that is not six digits stays in the dialog; the robot waits on.
    malformed = await _answer(hass, flow_id, {"passkey": "42137"})
    assert malformed["errors"] == {"passkey": "invalid_passkey"}
    created = await _answer(hass, flow_id, {"passkey": CODE})

    assert created["type"] is FlowResultType.CREATE_ENTRY
    assert created["title"] == robot.name
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    credential = HermesCredential.from_storage(entry.data[CONF_HERMES_CREDENTIAL])
    # The entry holds the one credential the robot issued, pinned to its TLS
    # identity, and the robot accepts it.
    assert robot.credentials == {credential.bearer_header()}
    assert entry.data[CONF_SERIAL_NUMBER] == robot.serial_number
    assert entry.data[CONF_CERTIFICATE_FINGERPRINT] == simulator.certificate.fingerprint
    assert entry.data[CONF_PAIRING_METHOD] == "bluetooth"
    assert entry.data[CONF_BLUETOOTH_ADDRESS] == ADDRESS
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert window.attempts == 1
    await _unload(hass)


@pytest.mark.parametrize(
    ("enter", "error"),
    [
        pytest.param("000000", "pairing_code_rejected", id="rejected"),
        pytest.param(None, "pairing_code_expired", id="expired"),
    ],
)
async def test_a_refused_or_expired_code_issues_nothing(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
    enter: str | None,
    error: str,
) -> None:
    flow_id = await _code_form(hass, simulator, window)

    if enter is None:
        window.expire()
        result = await _answer(hass, flow_id)
    else:
        result = await _answer(hass, flow_id, {"passkey": enter})

    # The Pair dialog says why and can start a fresh bond; nothing was saved.
    assert (result["type"], result["step_id"]) == (FlowResultType.FORM, "pair")
    assert result["errors"] == {"base": error}
    assert window.attempts == 1
    assert robot.credentials == set()
    assert hass.config_entries.async_entries(DOMAIN) == []
    hass.config_entries.flow.async_abort(flow_id)


async def test_closing_the_dialog_releases_the_robot(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
) -> None:
    flow_id = await _code_form(hass, simulator, window)

    hass.config_entries.flow.async_abort(flow_id)
    # Fails, rather than hangs, if closing stops ending the agent's request.
    await asyncio.wait_for(window.released.wait(), 5)
    await hass.async_block_till_done()

    assert robot.credentials == set()
    assert hass.config_entries.flow.async_progress_by_handler(DOMAIN) == []
    assert hass.config_entries.async_entries(DOMAIN) == []


async def test_without_an_adapter_a_pairing_from_elsewhere_is_checked_live(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # CI has no Bluetooth adapter, and the locked environment cannot import
    # Home Assistant's Bluetooth integration; tests/test_bluetooth_pairing.py
    # covers the adapter check itself.
    monkeypatch.setattr(
        config_flow, "async_has_local_bluetooth_adapter", lambda _: False
    )
    menu = await _discover(hass, simulator)
    assert (menu["type"], menu["menu_options"]) == (
        FlowResultType.MENU,
        ["advanced_options"],
    )
    paste = await _answer(hass, menu["flow_id"], {"next_step_id": "advanced_options"})
    assert paste["step_id"] == "import_credential"
    flow_id = paste["flow_id"]

    malformed = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: "not base64!"})
    assert malformed["errors"] == {CONF_HERMES_CREDENTIAL: "malformed_credential"}
    # A well-formed credential this robot never issued is refused by it.
    stranger = SimulatedRobot().add_credential(str(uuid4())).to_storage()
    rejected = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: stranger})
    assert rejected["errors"] == {"base": "import_rejected"}
    # The paste field stays, so the user can paste again.
    assert CONF_HERMES_CREDENTIAL in rejected["data_schema"].schema
    assert hass.config_entries.async_entries(DOMAIN) == []

    issued = robot.add_credential(str(uuid4())).to_storage()
    created = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: issued})

    assert created["type"] is FlowResultType.CREATE_ENTRY
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    assert entry.data[CONF_HERMES_CREDENTIAL] == issued
    assert entry.data[CONF_PAIRING_METHOD] == "import"
    assert CONF_BLUETOOTH_ADDRESS not in entry.data
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    await _unload(hass)


SUFFIX = "-1a2b3c4d"
NAME = b"brave-otter"


async def test_newer_firmware_pairs_with_a_suffixed_user(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
) -> None:
    # Issue users the way the robots in report #607 do.
    window.issued_user_suffix, window.issued_user_name = SUFFIX, NAME
    flow_id = await _code_form(hass, simulator, window)

    created = await _answer(hass, flow_id, {"passkey": CODE})

    assert created["type"] is FlowResultType.CREATE_ENTRY
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    credential = HermesCredential.from_storage(entry.data[CONF_HERMES_CREDENTIAL])
    (requested,) = window.user_ids
    # The entry keeps the user as issued, and the robot accepts it.
    assert credential.issued_user_id == requested + SUFFIX
    assert robot.credentials == {credential.bearer_header()}
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    # Each session identifies the app by the UUID it asked for.
    assert user_data_app_ids(robot)
    assert set(user_data_app_ids(robot)) == {requested}
    await _unload(hass)


async def test_a_pasted_reply_from_newer_firmware_is_checked_live(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        config_flow, "async_has_local_bluetooth_adapter", lambda _: False
    )
    requested = str(uuid4())
    # The token characteristic's reply, pasted as the community tool reads it.
    reply = issue_token(robot, requested, suffix=SUFFIX, name=NAME)
    menu = await _discover(hass, simulator)
    assert (menu["type"], menu["menu_options"]) == (
        FlowResultType.MENU,
        ["advanced_options"],
    )
    form = await _answer(hass, menu["flow_id"], {"next_step_id": "advanced_options"})
    assert form["step_id"] == "import_credential"

    created = await _answer(
        hass, form["flow_id"], {CONF_HERMES_CREDENTIAL: b64encode(reply).decode()}
    )

    assert created["type"] is FlowResultType.CREATE_ENTRY
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    # The name field is dropped; the robot accepts what is stored.
    assert robot.credentials == {f"Bearer: {entry.data[CONF_HERMES_CREDENTIAL]}"}
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert user_data_app_ids(robot)
    assert set(user_data_app_ids(robot)) == {requested}
    await _unload(hass)


async def _reconfigure(
    hass: HomeAssistant, entry: MockConfigEntry, choice: str
) -> dict[str, Any]:
    """Open the entry's Reconfigure menu and choose ``choice``."""
    menu = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_RECONFIGURE, "entry_id": entry.entry_id}
    )
    form = await hass.config_entries.flow.async_configure(
        menu["flow_id"], {"next_step_id": choice}
    )
    assert form["type"] in (FlowResultType.FORM, FlowResultType.MENU)
    return form


async def test_reconfigure_pairs_again_and_keeps_the_pin(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
    config_entry: MockConfigEntry,
) -> None:
    config_entry.add_to_hass(hass)
    saved = dict(config_entry.data)
    pairing = await _reconfigure(hass, config_entry, "replace_local_access")
    assert (pairing["type"], pairing["step_id"]) == (
        FlowResultType.FORM,
        "reauth_confirm",
    )
    flow_id = pairing["flow_id"]

    code = await _answer(hass, flow_id, {})
    assert code["step_id"] == "pairing_code"
    result = await _answer(hass, flow_id, {"passkey": CODE})

    assert (result["type"], result["reason"]) == (
        FlowResultType.ABORT,
        "reauth_successful",
    )
    credential = HermesCredential.from_storage(
        config_entry.data[CONF_HERMES_CREDENTIAL]
    )
    # Only the pairing changes; the robot accepts the new one.
    assert credential.bearer_header() in robot.credentials
    assert dict(config_entry.data) == {
        **saved,
        CONF_HERMES_CREDENTIAL: credential.to_storage(),
        CONF_BLUETOOTH_ADDRESS: ADDRESS,
    }
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    await _unload(hass)


async def test_reauth_delivers_completion_before_reloading_the_entry(
    hass: HomeAssistant,
    robot: SimulatedRobot,
    window: PairingWindow,
    config_entry: MockConfigEntry,
) -> None:
    config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    saved = config_entry.data[CONF_HERMES_CREDENTIAL]
    flows = hass.config_entries.flow
    pairing = await flows.async_init(
        DOMAIN,
        context={"source": SOURCE_REAUTH, "entry_id": config_entry.entry_id},
        data=dict(config_entry.data),
    )
    flow_id = pairing["flow_id"]
    assert (await _answer(hass, flow_id, {}))["step_id"] == "pairing_code"

    events = async_capture_events(hass, EVENT_DATA_ENTRY_FLOW_PROGRESSED)
    verifying = await flows.async_configure(flow_id, {"passkey": CODE})
    assert verifying["progress_action"] == "verifying"
    await hass.async_block_till_done()

    # The frontend must be able to fetch the final result after the background
    # task fires the event. An early reload removes every pending reauth flow.
    assert any(event.data["flow_id"] == flow_id for event in events)
    assert config_entry.data[CONF_HERMES_CREDENTIAL] == saved
    assert (await flows.async_configure(flow_id))["reason"] == "reauth_successful"
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    assert config_entry.data[CONF_HERMES_CREDENTIAL] != saved
    assert f"Bearer: {config_entry.data[CONF_HERMES_CREDENTIAL]}" in robot.credentials
    assert not flows.async_progress_by_handler(DOMAIN)
    await _unload(hass)


async def test_reconfigure_without_an_adapter_checks_a_pasted_pairing(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    config_entry: MockConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        config_flow, "async_has_local_bluetooth_adapter", lambda _: False
    )
    config_entry.add_to_hass(hass)
    saved = dict(config_entry.data)
    pairing = await _reconfigure(hass, config_entry, "replace_local_access")
    assert (pairing["type"], pairing["step_id"], pairing["menu_options"]) == (
        FlowResultType.MENU,
        "no_adapter",
        ["advanced_options"],
    )
    paste = await _answer(
        hass, pairing["flow_id"], {"next_step_id": "advanced_options"}
    )
    assert paste["step_id"] == "import_credential"
    flow_id = paste["flow_id"]

    stranger = SimulatedRobot().add_credential(str(uuid4())).to_storage()
    rejected = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: stranger})
    assert rejected["errors"] == {"base": "import_rejected"}
    simulator.link.cut()
    issued = robot.add_credential(str(uuid4())).to_storage()
    offline = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: issued})
    assert offline["errors"] == {"base": "cannot_connect"}
    assert dict(config_entry.data) == saved
    simulator.link.restore()

    result = await _answer(hass, flow_id, {CONF_HERMES_CREDENTIAL: issued})

    assert result["reason"] == "reauth_successful"
    assert dict(config_entry.data) == {
        **saved,
        CONF_HERMES_CREDENTIAL: issued,
        CONF_PAIRING_METHOD: "import",
    }
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    await _unload(hass)


async def test_reconfigure_re_pins_a_reset_robot(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,
    config_entry: MockConfigEntry,
) -> None:
    # The robot was reset: it presents a new certificate and refuses the
    # pairing made before the reset.
    config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        config_entry,
        data={**config_entry.data, CONF_CERTIFICATE_FINGERPRINT: "00" * 32},
    )
    robot.credentials.clear()
    saved = dict(config_entry.data)
    recovery = await _reconfigure(hass, config_entry, "recover_identity")
    assert (recovery["type"], recovery["step_id"]) == (
        FlowResultType.FORM,
        "recover_identity",
    )
    flow_id = recovery["flow_id"]
    address = {
        config_flow.CONF_ROBOT_ADDRESS: {
            "host": simulator.host,
            "port": simulator.port,
        }
    }

    simulator.link.cut()
    offline = await _answer(hass, flow_id, address)
    assert offline["errors"] == {"base": "recover_cannot_connect"}
    assert dict(config_entry.data) == saved
    simulator.link.restore()
    code = await _answer(hass, flow_id, address)
    assert code["step_id"] == "pairing_code"
    result = await _answer(hass, flow_id, {"passkey": CODE})

    assert (result["type"], result["reason"]) == (
        FlowResultType.ABORT,
        "identity_recovered",
    )
    credential = HermesCredential.from_storage(
        config_entry.data[CONF_HERMES_CREDENTIAL]
    )
    assert robot.credentials == {credential.bearer_header()}
    assert (
        config_entry.data[CONF_CERTIFICATE_FINGERPRINT]
        == simulator.certificate.fingerprint
    )
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    await _unload(hass)
