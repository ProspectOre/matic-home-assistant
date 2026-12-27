# Floor hazards

[Documentation](README.md) · [Matic Map](map.md) · [Automations](automation.md)

While it cleans, the robot marks cords, cloth and pet waste on its own map. The
Matic app doesn't show them. Matic Map does, as yellow pins, and a plan's page
starts with **Pick up first** when some lie where it will clean, such as "2
cords in Living Room".

Home Assistant reads the marks after each clean, so a new pin appears a minute
or so after the clean ends. A pin goes once the robot marks that floor as clear. To hide one
sooner, tap it and choose **Picked up**; it stays hidden until the robot has seen
the floor clear there, and a cord found in the same place after that is a new pin.
The robot can be wrong or miss something, so a clear map doesn't promise a clear
floor.

To hear about new ones, use the [Floor hazard alert](automation.md) blueprint or
the [events and entities](automation-events.md#floor-hazards) behind it.
