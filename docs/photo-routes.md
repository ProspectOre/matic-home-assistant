# Photo routes

[Photo checks](photo-tours.md) · [Privacy](privacy.md) · [Automation blueprints](automation.md)

A route is a named list of stops, saved for one robot on one floor. Save one
with **Save photo route** (`matic_robot.save_photo_route`), which takes a `name`
and the same `stops` as a check. Saving under a name that exists replaces that route.
**Delete photo route** (`matic_robot.delete_photo_route`) removes one by name or ID.
Both are for administrators only.

Each route adds a button to the robot, such as
`button.matic_photo_route_morning_check`, for dashboards, automations and
assistants you expose it to. A person can press it again at once; an automation's press waits for
the cooldown. `matic_robot.run_photo_tour` also takes `route: Morning check`
in place of `stops`.

A route never holds an AI question, its answers or your consent. A robot keeps
up to 20 routes, and removing the robot erases them. A route is refused
when the robot is on another floor or when one of its stops is gone from the map.
Matic Map can still delete one saved on another floor or an older map.

## Build a route on the map

Open **Photos** in Matic Map and tap a room on the map, or choose **New photo check**.

1. Tap rooms in the order to visit. Each tap adds a numbered stop, and a line
   shows the way. Tapping a viewpoint adds that viewpoint. **Add every room**
   fills in the rest, nearest room next. No-photo rooms are shaded and refuse taps.
2. Tap a stop, on the map or in the list, to aim it. Tap the map to point the
   camera, or use **Camera direction**. **Move** puts the robot elsewhere in the
   room: tap the spot, or nudge it 5 cm with the arrow keys. The cone shows
   direction only; walls and the camera's field of view affect the photo.
   **Save as viewpoint** keeps the position for other checks.
3. Choose **Start check**, or **Save route** to keep it.

Saved routes are listed under **Photo routes** with their latest photo, each with
**Start** and an edit button for changing its stops, renaming or deleting it. A
check you did not save is kept there once as **Last check**, with **Run again**. The line joins the stops
in order; the robot picks its own path between them.

## Missed stops and failures

A stop the robot can't reach or photograph is listed in `missed` with its
`reason` and a plain-language `message`, and the check goes on. If the robot is
still travelling, went back to its dock, or is parked somewhere the check did not
send it, the check ends there instead. A check that misses every stop fails.

With `report_failures: true`, a robot whose check could not finish is returned
with the photos it already took and `error`: a `reason` (for example
`photo_tour_low_battery`) and a `message`. The other robots still run, and the
action itself does not fail.

When a check that set off ends, `matic_robot_photo_check_finished` fires once with
`entity_id`, `route` (the saved route's name, or none), `photos`, `missed` and
`error` (the reason, or none). It never carries AI answers.
