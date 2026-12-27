# Clear trip photos off the robot

[Photo trips](photo-tours.md) · [Privacy](privacy.md) · [Working alongside the Matic app](coexistence.md)

Each photo a trip takes also stays on the robot, about 0.4 MB each, so regular trips slowly
fill its storage. Turn on **Clear trip photos off the robot** in **Photo privacy**
to have Home Assistant remove them. Matic Map suggests it when you first allow
trips; if you allowed them before, turn it on yourself.

- The robot keeps its 40 newest trip photos, for up to 14 days. Older ones are
  deleted from the robot, and so from the Matic app. It can't be undone.
- Only photos that Home Assistant has saved are deleted. Its copies stay for up to
  30 days; past 500 MB of photos the oldest go sooner. Star a photo to keep it: one
  starred before the robot is told to delete it stays on the robot too.
- Photos taken in the Matic app or with **Take photo** are never cleared.
- It happens while the robot is docked, up to 20 photos an hour.

## How a photo is cleared

Once an hour, while the robot is docked and no photo trip runs, Home Assistant
picks up to 20 photos past the limits, oldest first. It leaves out any whose saved
file no longer matches what the robot sent. It asks the robot to delete the rest,
then reads the robot's photos back: they count as cleared only when the robot lists
none of them and still lists every other photo it had.

If the robot doesn't confirm, or the connection drops after it was told, nothing changes in Home Assistant, the log says so,
and it tries again a day later. Asking twice deletes nothing more. A robot that
can't be reached beforehand is tried again an hour later. If the robot is away so
long that Home Assistant drops its own copy first, the photo stays on the robot,
and you can delete it in the Matic app.
