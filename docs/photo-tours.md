# Photo trips

[Save a trip](photo-routes.md) · [Before and after a clean](before-after-photos.md) · [Photo alerts](automation.md#ready-to-import-blueprints) · [Privacy](privacy.md#photo-links-and-sharing)

Open **Matic Map > Photos**. **Take photo now** uses the robot’s current
position. To send it elsewhere, enable trips first.

## Set up privacy and safety

1. Open **Photo privacy** from Photos, Robot settings or the integration
   settings. Choose the rooms where Home Assistant must never take photos.
2. Review doorways. Exclusions check **where the robot stands**. It can
   still see into a private room through an open door. Avoid a full turn
   near that doorway. The Matic app has its own controls.
3. Turn on **Allow photo trips**. This also allows automations and assistants
   to request trips. Taking a single photo in place leaves this setting alone.

Exclusions apply to trips, saved spots and manual snapshots. With exclusions
set, an unknown room or missing map blocks snapshots. If a private room
disappears during remapping, review the list to resume photos.

Only one trip runs per robot. It needs at least 20% battery at the start
and between stops. It ends after 15 minutes. An upcoming clean, refill or
uncertain refill time can block a start. Trips yield to other navigation
or cleaning.

The default wait between trips is 15 minutes. Photos around a clean don’t
count. Reserve `skip_cooldown: true` for a trip someone explicitly requests.

## Take a photo

1. [Choose and aim a spot](photo-routes.md#choose-spots-on-the-map) or
   use **Add another spot** to visit several in order.
2. Choose **Take photo**. **Stop trip** ends the trip. Leaving Photos
   alone won’t stop the robot. A refused trip keeps your chosen spots.
3. Open a result as it arrives. **Compare** shows earlier photos from
   the same spot. A trip keeps its own album, including photos taken before
   a [missed stop](photo-routes.md#missed-stops-and-failures).

**Choose a spot** resumes a selection on the same robot and map after
switching tabs. **Run again** opens the last successful trip for review.
On a phone in landscape, use **Browse** to reach gallery filters.

## Saved spots

Administrators can save a spot in Photos or use `matic_robot.save_photo_viewpoint`.
Without coordinates it saves where the robot stands and faces. For a fixed
position, pass `x` and `y` in meters and `heading` in **degrees** counterclockwise
from the map’s x axis. `matic_robot.delete_photo_viewpoint` removes a spot by
name or ID. Removing the robot erases its saved spots.

Choose a permitted room at least 25 cm from stairs or a no-go zone. The
spot must be on the robot’s floor. Arrival requires the right room, a
position within 40 cm and a heading within 20 degrees when available.
The robot waits two seconds before taking a photo.

## Results and notifications

`matic_robot.run_photo_tour` returns up to 12 photos. Choose a room to let
the robot pick its position or use a saved spot. For a one-time position,
an administrator can pass one robot a room ID and `pose` with `x` and `y` in
meters, `heading` in **radians** and the current `map_session_key`.
For a precise position or spot, `look_around` requests two to four views
around a turn. That option has only been tested in simulation.

This example sends the first available preview. Its caption uses the room
reported for that photo, even if the robot missed the first stop.

```yaml
actions:
  - action: matic_robot.run_photo_tour
    target:
      entity_id: vacuum.matic
    data:
      stops:
        - viewpoint: Front door
        - room: Kitchen
    response_variable: tour
  - condition: template
    value_template: >-
      {{ tour.robots[0].photos | length > 0
         and tour.robots[0].photos[0].url is defined }}
  - action: notify.mobile_app_my_phone
    data:
      message: "Photo from {{ tour.robots[0].photos[0].room }}"
      data:
        image: "{{ tour.robots[0].photos[0].url }}"
```

- Results include `photo_id`, `captured_at` and `room`. Saved spots add
  `viewpoint` and `heading` in degrees.
- `url` defaults to a pixelated WebP. Set `full_resolution: true` to send
  the original. `preview_url` always gives a preview. **Anyone with either
  signed link can open it for 24 hours.** `map_url` opens Matic Map.
  Links in `matic_robot_photo_taken` require sign-in and **Latest photo** access.
- Without that access, a person’s result omits links and AI answers or
  errors, even for partial trips. Automations without a user can receive them.
- Photos and Activity use sharp thumbnails. [Storage limits](privacy.md#stored-data)
  apply to the Home Assistant copies. A write failure creates a Repair and
  the next read retries. **Delete photo** permanently deletes the photo from
  both Home Assistant and the robot. [Clear trip photos](clear-trip-photos.md)
  affects only the robot.

## Ask a question about a photo

Open a photo and choose **Ask AI**, or use **More options > Ask AI about
each photo** before a trip. Review the task before sharing. **The provider
receives the full image and question and may process them in the cloud.**
The panel keeps no consent or question for reuse. Answers disappear when
you leave Photos.

For automations pass `question` and `ai_task_entity_id` together. Choose
an AI Task that supports images. Each `analysis` has `problem`, `unclear`
and `summary`. On failure, `analysis_error` accompanies the photo and the
trip continues. Answers stay out of events, entities and logs. The temporary
copy used by the task is deleted.

The [alert blueprint](automation.md#ready-to-import-blueprints) offers
**Send home**, **Open photo** and **Send robot again**. The last can bypass
the wait between trips. Time-sensitive delivery uses high priority on Android.
[Assist and MCP](assistant-tools.md) can request one stop with `MaticTakePhoto`
or `MaticInvestigate`.

## Stops and errors

Arrival has a three-minute limit and a fresh photo has 40 seconds within
the trip deadline. An unconfirmed arrival, wrong room or old image gives
no photo. Start, Pause, Stop or Return to dock on the vacuum ends the trip.
Photos already taken stay available.

At the end or after an error, the trip requests docking only if the robot
is still parked where the trip left it. Check the robot’s status to confirm
arrival. A new task takes priority. Reloading or disabling the integration
ends the trip without a command. A robot parked at a stop normally docks
after its own ten-minute countdown.
