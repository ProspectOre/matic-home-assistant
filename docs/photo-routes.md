# Saved photo trips

[Photo trips](photo-tours.md) · [Privacy](privacy.md) · [Automation blueprints](automation.md)

A saved trip is a named list of stops, saved for one robot on one floor. Save one
with **Save photo trip** (`matic_robot.save_photo_route`), which takes a `name`
and the same `stops` as any trip. Saving under a name that exists replaces that trip.
**Delete photo trip** (`matic_robot.delete_photo_route`) removes one by name or ID.
Both are for administrators only.

Each saved trip adds a button to the robot, such as
`button.matic_photo_route_morning_look`, for dashboards, automations and
assistants you expose it to. A person can press it again at once; an automation's press waits for
the cooldown. `matic_robot.run_photo_tour` also takes `route: Morning look`
in place of `stops`.

A saved trip never holds an AI question, its answers or your consent. A robot keeps
up to 20, and removing the robot erases them. A trip is refused
when the robot is on another floor or when one of its stops is gone from the map.
Matic Map can still delete one saved on another floor or an older map.

## Choose spots on the map

Open **Photos** in Matic Map.

1. Tap the map where the robot should go, or press **Choose a spot** and pick a
   room by name. No-photo rooms are shaded and refuse taps. Tapping a saved spot uses it.
2. Drag the arrow to point the camera, or press **Turn left** and **Turn right**.
   Tap elsewhere, or drag the pin, to move the spot. With a keyboard, the arrow
   keys move the pin 5 cm and turn the arrow. The cone shows direction only;
   walls and the camera's field of view affect the photo.
3. Press **Take photo**. The robot goes there, takes the photo, then docks.

**Add another spot** makes it a trip: the robot visits the spots in the order you
added them, and a line shows the way. **More options** changes the order and takes
2 to 4 photos around a spot.

**Save** keeps one spot with one photo as a saved spot. Several spots, or several
photos at one spot, are saved as a trip. Both are
listed on **Photos**, each with **Start**. Open one to change,
rename or delete it. An automation that uses a name needs the new one after a rename; an ID stays the same. A trip you did not save is kept there once as **Run again**.
The line joins the spots in order; the robot picks its own path between them.

A trip saved by an action can hold a room without an exact spot. It runs, and the robot picks the place. Open it and tap the map to choose one.

## Missed stops and failures

A stop the robot can't reach or photograph is listed in `missed` with its
`reason` and a plain-language `message`, and the trip goes on. If the robot is
still travelling, went back to its dock, or is parked somewhere the trip did not
send it, the trip ends there instead. A trip that misses every stop fails.

With `report_failures: true`, a robot whose trip could not finish is returned
with the photos it already took and `error`: a `reason` (for example
`photo_tour_low_battery`) and a `message`. The other robots still run, and the
action itself does not fail.

When a trip that set off ends, `matic_robot_photo_check_finished` fires once with
`entity_id`, `route` (the saved trip's name, or none), `photos`, `missed` and
`error` (the reason, or none). It never carries AI answers.
