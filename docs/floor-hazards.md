# Floor hazards

[Documentation](README.md) · [Matic Map](map.md) · [Automations](automation.md)

While it cleans, the robot marks cords, cloth and pet waste on its own map. The
Matic app doesn't show them. Matic Map does, as 🔌, 👕 and 💩, and a plan's page
starts with **Pick up first** when some lie where it will clean, such as "2
cords in Living Room".

Home Assistant reads the marks after each clean, so a new one appears a minute
or so after the clean ends. Point at it, or tap it, to see what it is, its room
and when the robot first marked it. It goes away by itself once the robot marks
that floor as clear, so after you pick something up it stays until the robot has
cleaned there again.
The robot can be wrong or miss something, so a clear map doesn't promise a clear
floor.

To hear about new ones, use the [Floor hazard alert](automation.md) blueprint or
the [events and entities](automation-events.md#floor-hazards) behind it.
