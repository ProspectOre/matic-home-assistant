# Robot command actions

[Action reference](actions.md) · [Cleaning guide](cleaning.md)

`vacuum.send_command` on a Matic vacuum takes the commands on this page, the
[queue changes](queue-changes.md) and `resume`, which continues a paused clean
as Matic Map's Resume does. For anything else use the vacuum's own actions or
the [Matic actions](actions.md); Clean (`matic_robot.clean`) cleans rooms or
the whole floor.

`start`, `clean_all`, `clean_rooms`, `clean_segments`, `pause`, `stop`, `dock`
and `return_home` still work but are deprecated and stop working in Matic 0.7.
The first use of each logs a warning naming its replacement: Clean
(`matic_robot.clean`), with `rooms` for some rooms, or `vacuum.pause`,
`vacuum.stop` and `vacuum.return_to_base`.

## Sink refill

`vacuum.send_command` with `command: sink_summon` sends the robot to the sink
location saved in the Matic app for the current floor. It waits there for up to
15 minutes for a water refill. Sent from the dock or while idle, it then docks.
During a clean, including a plan run, the robot keeps its task: Resume continues
the clean straight away, and otherwise it continues once the wait ends. A plan
docked between rooms holds no task, so a summon then ends the plan like any
other direct command. The floor must have a saved sink location.

A robot that runs out of water while mopping goes to the sink by itself. The
vacuum then shows paused, with `water_refill` set to `heading_to_sink` on the
way and `waiting_for_refill` at the sink; it is empty otherwise. A plan holds
the room and its clock until the robot is back. Refill the tank and close the
lid, and the clean carries on. Start is refused during the trip, because it
would replace the clean the robot is holding.

The vacuum also shows paused while the robot's lid is open during a clean, and
**Robot alert** says so. A plan holds the room and its clock until the lid is
closed, and the clean carries on by itself. Start is refused until then.

```yaml
actions:
  - action: vacuum.send_command
    target:
      entity_id: vacuum.matic
    data:
      command: sink_summon
```

## Go to room

**Go to room** (`matic_robot.go_to_room`) sends the robot to one `room`, by name
or room ID, without cleaning it. A name shared by two rooms is refused; use the
room ID. The same `vacuum.send_command` command is `go_to_room` with
`params: {room: Kitchen}`. In Matic Map, use **Choose rooms** to
pick one room and press **Go to room**.

Go to room follows the sink refill's rules: sent during a clean, the robot keeps
its task and the plan driving it, and from the dock or while idle it ends a plan
docked between rooms. It never marks a room as cleaned. Sent from the dock, the
robot reaches the room and waits there for 10 minutes before heading back on
its own; `stay_put` keeps it there, and **Send to dock** in Matic Map or
`vacuum.return_to_base` sends it back at once.

To send the robot to an exact spot, tap the floor in Matic Map and press **Go to
this spot**. The robot parks there facing the way it came, under the same rules.
Home Assistant refuses a spot outside its room, within 25 cm of a no-go zone or
stairs, or chosen on a map the robot has since replaced. The action behind it,
`matic_robot.go_to_spot`, takes map coordinates that change when the home is
mapped again, so use **Go to room** in automations.

```yaml
actions:
  - action: matic_robot.go_to_room
    target:
      entity_id: vacuum.matic
    data:
      room: Kitchen
```

While the robot drives there, the vacuum shows returning, because the robot
reports the same state as on its way home. The vacuum's `going_to` attribute
then says `room`, `spot`, `viewpoint`, `sink` or, during a photo trip,
`photo`, and Matic Map says **Going to the room**, **Going to the spot** or
**Taking photos**. `going_to` is empty for a trip the Matic app sent or a restart interrupted,
unless the robot reports a drive to the sink. On the way home, see [`returning_from`](returning-from.md).

## Clean a stain

To clean one spot, tap it in Matic Map, press **Clean a stain**, set the size
and choose **Dry stain** or **Wet spill**. A dry stain is vacuumed and mopped; a
wet spill is only mopped. Both ask for three mop passes. **Stop** ends it early.

It is a clean like any other, with these differences:

- It never replaces a clean or a plan that is running or paused. A running photo
  check gives way to it, as to any clean.
- The middle of the circle has to be inside its room, and the circle may not
  reach a no-go zone or stairs. A circle that crosses a wall covers the floor on
  both sides of it.
- If the robot gives the spot up and goes home, **Cleaning history** says
  **Ended without cleaning anything**. A clean stopped before it began can say
  the same: the robot records both alike.
- It doesn't count as a clean of the room. A room that already reached its daily
  clean limit refuses it.

The action behind it, `matic_robot.clean_stain`, takes `room`, `x`, `y`,
`radius` (0.15 to 1 m), `stain` (`dry` or `wet`) and `map_session_key`. Like
`go_to_spot`, its coordinates change when the home is mapped again, so
automations should clean a saved [custom area](cleaning.md) instead.

## Stay put and emotes

`vacuum.send_command` with `command: stay_put` tells the robot to stay where it
is rather than return to the dock. The Matic app sends it when you cancel the
robot's own countdown to dock after a task; on a real robot it cancelled that
countdown and the robot stayed put. Home Assistant's Stop always docks,
so stay put waits until that return has settled; use Pause to keep the robot
where it is. `command: emote` with `params: {kind: snap}` takes
a photo with the robot's camera, which then shows in the Matic app. The kinds
`nod`, `shake` and `pirouette` are the app's other emotes. The robot accepts
all of them; whether those three visibly move it is not confirmed yet.

```yaml
actions:
  - action: vacuum.send_command
    target:
      entity_id: vacuum.matic
    data:
      command: emote
      params:
        kind: snap
```

## Repeat the last clean

`vacuum.send_command` with `command: redo_last_clean` cleans the robot's most
recent finished clean again, like **Clean again** in the Matic app's history.
It starts only while the robot is docked or idle and, like any direct clean,
ends a plan docked between rooms. Tried on a real robot, it started the same
rooms as the previous clean within 10 seconds.

Matic's record of a clean names only the rooms of the last list it was sent.
After a skip or another queue change, Home Assistant starts its own run's rooms
instead, with their settings. A run with a custom area, or one saved before this
update, is refused, because Matic would repeat only a part of it.

A plan can span several robot sessions. To repeat only the session you
reviewed, pass its `repeat_target.id` from `/api/matic_robot/runs/{entry_id}`
as `params.expected_session_id`. If the session changed or is no longer
available, the command returns `redo_session_changed` without starting a
clean. Omit the parameter to repeat whichever session ended most recently.
