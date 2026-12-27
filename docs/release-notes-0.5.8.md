# Matic 0.5.8

A Matic that was already set up could stay unavailable after a Home Assistant
restart, even though the robot itself was working. This happened when the robot
refused the request Home Assistant sends at startup to ask which robot it is,
which has been seen on firmware v189.8.

Home Assistant now recognizes the robot from its saved pairing and carries on.
The robot keeps its name, and you don't need to pair it again. If a new robot
refuses the same request, setup continues with Bluetooth pairing.

This release also makes reconnecting after a dropped connection more reliable
and frees memory sooner while drawing the floor map.

The fix has been tested with a simulated robot. If your Matic still doesn't
come back after a restart on 0.5.8, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues)
with your firmware version.

Back up Home Assistant, update Matic to `v0.5.8` in HACS, and restart Home
Assistant. Home Assistant 2026.10 or later is required.
